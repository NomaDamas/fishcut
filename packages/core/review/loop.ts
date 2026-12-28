// The review loop (glossary 검토 루프, #778): a reviewer reads the document and its open notes and proposes a
// batch of commands; the loop checks the batch with a dry run and applies it only when asked, at most
// MAX_REVIEW_ROUNDS times, and ends with one stop reason. The document changes only through the target's apply
// (the daemon's atomic batch), so a rejected batch leaves it as it was. The reviewer never sees frames: it reads
// the document JSON only, and a claim about how a frame looks is not something it can make.
import type { Command, CommandError } from "../commands/index.ts";
import {
	hashDocument,
	type Note,
	timelineNotes,
	type VideoDocument,
} from "../document/index.ts";

/** At most three rounds (#778: "최대 3회"). */
export const MAX_REVIEW_ROUNDS = 3;

/**
 * - fixed: the reviewer said the draft is done (after its last batch, or with nothing left to change)
 * - no_change: the reviewer proposed nothing, or a batch that changes nothing, while not done
 * - round_limit: MAX_REVIEW_ROUNDS rounds applied and the reviewer had not said done
 * - error: the reviewer failed or answered badly, or a batch was rejected (the document stays as it was)
 * - dry_run: apply was not asked; the first proposal was checked and nothing changed
 */
export type StopReason =
	| "fixed"
	| "no_change"
	| "round_limit"
	| "error"
	| "dry_run";

export interface NoteResolve {
	readonly note_id: string;
	readonly text?: string;
}

/** What a reviewer answers for one round. */
export interface ReviewProposal {
	/** The fix as one atomic batch (empty: nothing to change). */
	readonly commands: readonly Command[];
	/** Open notes this batch fixes; the loop resolves them with the entry id of the applied batch. */
	readonly resolve?: readonly NoteResolve[];
	/** true when the draft needs nothing more after this batch. */
	readonly done?: boolean;
	/** One line on what the reviewer found, for the report. */
	readonly summary?: string;
}

export interface RoundRecord {
	readonly round: number;
	readonly summary?: string;
	readonly commands: readonly Command[];
	readonly resolve: readonly NoteResolve[];
	readonly done: boolean;
	readonly dry_run?: {
		readonly ok: boolean;
		readonly changed_ids: readonly string[];
		readonly errors: readonly CommandError[];
	};
	readonly applied?: {
		readonly entry_id: string | null;
		readonly resolve_entry_id: string | null;
	};
	readonly error?: string;
}

/** What the reviewer receives each round. Plain JSON. */
export interface ReviewInput {
	readonly round: number;
	readonly max_rounds: number;
	readonly document: VideoDocument;
	readonly open_notes: readonly Note[];
	readonly previous: readonly RoundRecord[];
}

export interface Reviewer {
	review(input: ReviewInput): Promise<ReviewProposal>;
}

export interface TargetResult {
	readonly ok: boolean;
	readonly changed_ids: readonly string[];
	readonly errors: readonly CommandError[];
	/** History entry the apply made. */
	readonly entry_id?: string | null;
}

/** Where the loop reads and edits the document (the daemon for the CLI, a CommandRunner in tests). */
export interface ReviewTarget {
	read(): Promise<VideoDocument>;
	dryRun(commands: readonly Command[]): Promise<TargetResult>;
	apply(commands: readonly Command[], label: string): Promise<TargetResult>;
}

export interface ReviewReport {
	readonly stop_reason: StopReason;
	readonly message: string;
	readonly rounds: readonly RoundRecord[];
	readonly applied: boolean;
	readonly document_hash_before: string;
	readonly document_hash_after: string;
}

export interface ReviewOptions {
	readonly reviewer: Reviewer;
	readonly target: ReviewTarget;
	/** Apply the batches. Without it the loop stops after the first dry run (stop reason dry_run). */
	readonly apply: boolean;
	/** 1..MAX_REVIEW_ROUNDS, default MAX_REVIEW_ROUNDS. */
	readonly maxRounds?: number;
}

function isObject(value: unknown): value is { [key: string]: unknown } {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A reviewer answer is untrusted JSON: check its shape before anything runs. */
export function readProposal(value: unknown): ReviewProposal {
	if (!isObject(value)) throw new Error("the answer must be a JSON object");
	for (const key of Object.keys(value))
		if (!["commands", "resolve", "done", "summary"].includes(key))
			throw new Error(`unknown field "${key}" in the answer`);
	const commands = value.commands ?? [];
	if (!Array.isArray(commands) || !commands.every(isObject))
		throw new Error('"commands" must be an array of {type, params}');
	const resolve = value.resolve ?? [];
	if (
		!Array.isArray(resolve) ||
		!resolve.every(
			(r) =>
				isObject(r) &&
				typeof r.note_id === "string" &&
				(r.text === undefined || typeof r.text === "string"),
		)
	)
		throw new Error('"resolve" must be an array of {note_id, text?}');
	if (value.done !== undefined && typeof value.done !== "boolean")
		throw new Error('"done" must be true or false');
	if (value.summary !== undefined && typeof value.summary !== "string")
		throw new Error('"summary" must be a string');
	return {
		commands: commands as unknown as Command[],
		resolve: resolve as NoteResolve[],
		...(value.done !== undefined ? { done: value.done as boolean } : {}),
		...(value.summary !== undefined
			? { summary: value.summary as string }
			: {}),
	};
}

function resolveCommands(
	list: readonly NoteResolve[],
	entryId: string | null | undefined,
	round: number,
): Command[] {
	return list.map((r) => ({
		type: "note.resolve",
		params: {
			note_id: r.note_id,
			text: r.text ?? `검토 루프 ${round}회차에서 고침`,
			...(entryId ? { entry_id: entryId } : {}),
		},
	}));
}

function describeErrors(errors: readonly CommandError[]): string {
	return errors
		.slice(0, 3)
		.map((e) => `[${e.index}] ${e.path} ${e.code}: ${e.message}`)
		.join("; ");
}

export async function runReviewLoop(
	options: ReviewOptions,
): Promise<ReviewReport> {
	const max = Math.min(
		MAX_REVIEW_ROUNDS,
		Math.max(1, Math.floor(options.maxRounds ?? MAX_REVIEW_ROUNDS)),
	);
	const { reviewer, target } = options;
	const rounds: RoundRecord[] = [];
	const start = await target.read();
	const before = hashDocument(start);
	const finish = async (
		stop_reason: StopReason,
		message: string,
	): Promise<ReviewReport> => ({
		stop_reason,
		message,
		rounds,
		applied: rounds.some((r) => r.applied !== undefined),
		document_hash_before: before,
		document_hash_after: hashDocument(await target.read()),
	});

	for (let round = 1; round <= max; round++) {
		const doc = round === 1 ? start : await target.read();
		let proposal: ReviewProposal;
		try {
			proposal = readProposal(
				await reviewer.review({
					round,
					max_rounds: max,
					document: doc,
					open_notes: timelineNotes(doc).filter((n) => n.status === "open"),
					previous: rounds,
				}),
			);
		} catch (error) {
			const message = `round ${round}: the reviewer failed: ${error instanceof Error ? error.message : String(error)}`;
			rounds.push({
				round,
				commands: [],
				resolve: [],
				done: false,
				error: message,
			});
			return finish("error", message);
		}
		const resolve = proposal.resolve ?? [];
		const record = {
			round,
			...(proposal.summary !== undefined ? { summary: proposal.summary } : {}),
			commands: proposal.commands,
			resolve,
			done: proposal.done === true,
		};
		if (proposal.commands.length === 0 && resolve.length === 0) {
			rounds.push(record);
			return proposal.done
				? finish(
						"fixed",
						`round ${round}: the reviewer found nothing left to fix`,
					)
				: finish(
						"no_change",
						`round ${round}: the reviewer proposed nothing but did not say done`,
					);
		}
		// one dry run for the whole round (fix + resolves): a batch that would fail stops before anything applies
		const dry = await target.dryRun([
			...proposal.commands,
			...resolveCommands(resolve, null, round),
		]);
		const checked = {
			...record,
			dry_run: {
				ok: dry.ok,
				changed_ids: dry.changed_ids,
				errors: dry.errors,
			},
		};
		if (!dry.ok) {
			const message = `round ${round}: the batch was rejected, nothing applied: ${describeErrors(dry.errors)}`;
			rounds.push({ ...checked, error: message });
			return finish("error", message);
		}
		if (dry.changed_ids.length === 0) {
			rounds.push(checked);
			return finish(
				"no_change",
				`round ${round}: the batch would change nothing`,
			);
		}
		if (!options.apply) {
			rounds.push(checked);
			return finish(
				"dry_run",
				`round ${round}: checked with a dry run (${dry.changed_ids.length} node(s) would change); run again with apply to make the change`,
			);
		}
		let entryId: string | null = null;
		if (proposal.commands.length > 0) {
			const applied = await target.apply(
				proposal.commands,
				`검토 루프 ${round}회차`,
			);
			if (!applied.ok) {
				const message = `round ${round}: the batch was rejected when applied, nothing applied: ${describeErrors(applied.errors)}`;
				rounds.push({ ...checked, error: message });
				return finish("error", message);
			}
			entryId = applied.entry_id ?? null;
		}
		let resolveEntry: string | null = null;
		if (resolve.length > 0) {
			const resolved = await target.apply(
				resolveCommands(resolve, entryId, round),
				`검토 루프 ${round}회차 노트 해결`,
			);
			if (!resolved.ok) {
				const message = `round ${round}: the fix applied but resolving its notes was rejected: ${describeErrors(resolved.errors)}`;
				rounds.push({
					...checked,
					applied: { entry_id: entryId, resolve_entry_id: null },
					error: message,
				});
				return finish("error", message);
			}
			resolveEntry = resolved.entry_id ?? null;
		}
		rounds.push({
			...checked,
			applied: { entry_id: entryId, resolve_entry_id: resolveEntry },
		});
		if (proposal.done)
			return finish(
				"fixed",
				`round ${round}: applied the reviewer's last batch`,
			);
	}
	return finish(
		"round_limit",
		`stopped after ${max} round(s) without the reviewer saying done`,
	);
}
