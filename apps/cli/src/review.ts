// `notes` (glossary 노트, #680) and `review` (검토 루프, #778). Notes are document data: every change here is a
// note.* command sent through the daemon's apply, one history entry each, like any edit. The review loop runs
// in this process (packages/core/review) with the daemon as its target and an outside program as the reviewer.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Command, CommandError } from "@fishcut/core/commands";
import {
	type Note,
	referenceNotes,
	timelineNotes,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	MAX_REVIEW_ROUNDS,
	type ReviewInput,
	type ReviewReport,
	type ReviewTarget,
	runReviewLoop,
} from "@fishcut/core/review";
import { type Answer, type DaemonClient, failure } from "./client.ts";

/** What a subcommand prints: the JSON value for --json and the human text. */
export interface Output {
	readonly value: { readonly [key: string]: unknown };
	readonly human: string;
	readonly code?: number;
}

export interface NoteOptions {
	readonly text?: string;
	readonly at?: string;
	/** End of a span note in seconds (glossary 구간 노트); `none` on `notes set` makes it a note at one time. */
	readonly end?: string;
	readonly segment?: string;
	readonly line?: string;
	/** The reference whose notes to list or on whose time to add one (glossary 레퍼런스). */
	readonly reference?: string;
	readonly entry?: string;
	readonly all?: boolean;
	readonly actor?: string;
	readonly group?: string;
}

const DONE: { readonly [sub: string]: string } = {
	add: "added",
	set: "changed",
	resolve: "resolved",
	reopen: "reopened",
};

const seconds = (us: number) => `${(us / 1e6).toFixed(2)}s`;

export function noteLine(n: Note): string {
	const anchor = n.anchor
		? ` @${n.anchor.segment_id ? `segment ${n.anchor.segment_id}` : `line ${n.anchor.line_id}`}`
		: n.reference_id
			? ` @reference ${n.reference_id}`
			: "";
	const resolved = n.resolution
		? ` -> ${n.resolution.by}${n.resolution.text ? `: ${n.resolution.text}` : ""}${n.resolution.entry_id ? ` (entry ${n.resolution.entry_id})` : ""}`
		: "";
	const time =
		n.end_us === undefined
			? seconds(n.at_us).padStart(8)
			: `${seconds(n.at_us)}-${seconds(n.end_us)}`;
	return `${n.id} ${time} [${n.status}] ${n.text} (${n.author}${anchor})${resolved}`;
}

/** Seconds from an option as whole µs; a usage error when it is not a number >= 0. */
export function secondsToUs(value: string, option: string): number {
	const s = Number(value);
	if (value.trim() === "" || !Number.isFinite(s) || s < 0)
		throw failure("usage", `${option} must be seconds >= 0, not ${value}`);
	return Math.round(s * 1e6);
}

async function readDoc(
	client: DaemonClient,
	base: string,
): Promise<VideoDocument> {
	const a = await client.requestOk("GET", base);
	return a.doc as VideoDocument;
}

/**
 * `notes [list] [--all] [--reference R]`, `notes add`, `notes set <id>`, `notes resolve|reopen|delete <id>`. The list is the
 * timeline's notes; with --reference it is that reference's notes, on its own time.
 */
export async function runNotes(
	args: readonly string[],
	o: NoteOptions,
	client: DaemonClient,
	base: string,
): Promise<Output> {
	const [sub = "list", id] = args;
	if (sub === "list") {
		const doc = await readDoc(client, base);
		if (
			o.reference !== undefined &&
			!doc.assets.some((m) => m.id === o.reference)
		)
			throw failure(
				"not_found",
				`no reference "${o.reference}" in the project`,
				{
					next: ["reference", "list"],
				},
			);
		const notes = (
			o.reference !== undefined
				? referenceNotes(doc, o.reference)
				: [...timelineNotes(doc)].sort((a, b) => a.at_us - b.at_us)
		).filter((n) => o.all || n.status === "open");
		return {
			value: {
				ok: true,
				...(o.reference !== undefined ? { reference_id: o.reference } : {}),
				notes,
			},
			human:
				notes.map(noteLine).join("\n") ||
				(o.all ? "no notes" : "no open notes"),
		};
	}
	let command: Command;
	let label: string;
	if (sub === "add") {
		if (!o.text || o.at === undefined)
			throw failure("usage", "notes add needs --text and --at <seconds>", {
				next: ["notes", "--help"],
			});
		command = {
			type: "note.add",
			params: {
				text: o.text,
				at_us: secondsToUs(o.at, "--at"),
				...(o.end !== undefined ? { end_us: secondsToUs(o.end, "--end") } : {}),
				...(o.segment ? { segment_id: o.segment } : {}),
				...(o.line ? { line_id: o.line } : {}),
				...(o.reference ? { reference_id: o.reference } : {}),
			},
		};
		label = o.end !== undefined ? "구간 노트 남기기" : "노트 남기기";
	} else if (sub === "set") {
		if (!id)
			throw failure("usage", "notes set needs a note id", { next: ["notes"] });
		if (o.text === undefined && o.at === undefined && o.end === undefined)
			throw failure(
				"usage",
				"notes set needs --text, --at <seconds> or --end <seconds|none>",
				{ next: ["notes", "--help"] },
			);
		command = {
			type: "note.set",
			params: {
				note_id: id,
				...(o.text !== undefined ? { text: o.text } : {}),
				...(o.at !== undefined ? { at_us: secondsToUs(o.at, "--at") } : {}),
				...(o.end !== undefined
					? { end_us: o.end === "none" ? null : secondsToUs(o.end, "--end") }
					: {}),
			},
		};
		label = "노트 고치기";
	} else if (sub === "resolve" || sub === "reopen" || sub === "delete") {
		if (!id)
			throw failure("usage", `notes ${sub} needs a note id`, {
				next: ["notes"],
			});
		command = {
			type: `note.${sub}`,
			params: {
				note_id: id,
				...(sub === "resolve" && o.text ? { text: o.text } : {}),
				...(sub === "resolve" && o.entry ? { entry_id: o.entry } : {}),
			},
		};
		label =
			sub === "resolve"
				? "노트 해결"
				: sub === "reopen"
					? "노트 다시 열기"
					: "노트 지우기";
	} else
		throw failure(
			"usage",
			`notes takes list, add, set, resolve, reopen or delete, not ${sub}`,
			{ next: ["--help"] },
		);
	const a = await client.requestOk("POST", `${base}/apply`, {
		commands: [command],
		actor: o.actor ?? "ai",
		label,
		...(o.group ? { group: o.group } : {}),
	});
	const doc = await readDoc(client, base);
	const changed = (a.changed_ids as string[]).find((c) =>
		(doc.notes ?? []).some((n) => n.id === c),
	);
	const note = (doc.notes ?? []).find((n) => n.id === (changed ?? id));
	return {
		value: { ...a, ...(note ? { note } : {}) },
		human: note
			? `${DONE[sub] ?? sub} ${noteLine(note)} (revision ${String(a.revision)})`
			: `deleted note ${id} (revision ${String(a.revision)})`,
	};
}

export interface ReviewCliOptions {
	readonly reviewer?: string;
	readonly apply: boolean;
	readonly rounds?: string;
	readonly report?: string;
	readonly group?: string;
	readonly cwd: string;
}

/** Runs `sh -c <command>` with the input JSON on stdin and parses stdout as the answer. */
function commandReviewer(command: string, cwd: string) {
	return {
		review: (input: ReviewInput) =>
			new Promise<unknown>((done, fail) => {
				const child = spawn("sh", ["-c", command], {
					cwd,
					stdio: ["pipe", "pipe", "pipe"],
				});
				let out = "";
				let err = "";
				const timer = setTimeout(() => {
					child.kill("SIGKILL");
					fail(new Error("the reviewer ran longer than 300 s"));
				}, 300_000);
				child.stdout.on("data", (d) => {
					out += d;
				});
				child.stderr.on("data", (d) => {
					err += d;
				});
				child.on("error", (e) => {
					clearTimeout(timer);
					fail(e);
				});
				child.on("close", (code) => {
					clearTimeout(timer);
					if (code !== 0)
						return fail(
							new Error(
								`the reviewer exited ${code}: ${err.trim().split("\n").slice(-3).join(" / ")}`,
							),
						);
					try {
						done(JSON.parse(out));
					} catch {
						fail(
							new Error(
								`the reviewer's stdout is not one JSON object: ${out.slice(0, 200)}`,
							),
						);
					}
				});
				child.stdin.on("error", () => {});
				child.stdin.end(JSON.stringify(input));
			}),
	} as { review(input: ReviewInput): Promise<never> };
}

function batchErrors(answer: Answer): readonly CommandError[] {
	if (answer.ok) return [];
	const details = answer.error.details;
	if (Array.isArray(details)) return details as unknown as CommandError[];
	return [
		{
			index: -1,
			type: "",
			path: "",
			code: "conflict",
			message: `${answer.error.code}: ${answer.error.message}`,
		},
	];
}

/** The daemon as the loop's target: one project, every apply one history entry in the loop's group. */
function daemonTarget(
	client: DaemonClient,
	base: string,
	group: string,
): ReviewTarget {
	return {
		read: () => readDoc(client, base),
		dryRun: async (commands) => {
			const a = await client.request("POST", `${base}/apply`, {
				commands,
				actor: "ai",
				label: "검토 루프",
				group,
				dry_run: true,
			});
			return a.ok
				? { ok: true, changed_ids: a.changed_ids as string[], errors: [] }
				: { ok: false, changed_ids: [], errors: batchErrors(a) };
		},
		apply: async (commands, label) => {
			const a = await client.request("POST", `${base}/apply`, {
				commands,
				actor: "ai",
				label,
				group,
			});
			return a.ok
				? {
						ok: true,
						changed_ids: a.changed_ids as string[],
						errors: [],
						entry_id: (a.entry as { id?: string } | null)?.id ?? null,
					}
				: { ok: false, changed_ids: [], errors: batchErrors(a) };
		},
	};
}

/** `review --reviewer <command> [--apply] [--rounds N] [--report F]`. Exit 1 when the loop stops on error. */
export async function runReview(
	o: ReviewCliOptions,
	client: DaemonClient,
	base: string,
): Promise<Output> {
	if (!o.reviewer)
		throw failure(
			"usage",
			"review needs --reviewer <command>: a program that reads the round's input JSON on stdin and prints {commands, resolve?, done?, summary?}",
			{ next: ["--help"] },
		);
	let maxRounds = MAX_REVIEW_ROUNDS;
	if (o.rounds !== undefined) {
		maxRounds = Number(o.rounds);
		if (
			!Number.isInteger(maxRounds) ||
			maxRounds < 1 ||
			maxRounds > MAX_REVIEW_ROUNDS
		)
			throw failure(
				"usage",
				`--rounds must be 1..${MAX_REVIEW_ROUNDS}, not ${o.rounds}`,
			);
	}
	const group = o.group ?? `review-${Date.now().toString(36)}`;
	const report: ReviewReport = await runReviewLoop({
		reviewer: commandReviewer(o.reviewer, o.cwd),
		target: daemonTarget(client, base, group),
		apply: o.apply,
		maxRounds,
	});
	const value = { ok: true, group, ...report };
	if (o.report)
		writeFileSync(
			resolve(o.cwd, o.report),
			`${JSON.stringify(value, null, 2)}\n`,
		);
	const lines = [
		`review: ${report.stop_reason} after ${report.rounds.length} round(s) - ${report.message}`,
		...report.rounds.map(
			(r) =>
				`  round ${r.round}: ${r.summary ?? ""} ${r.commands.length} command(s)${r.resolve.length ? `, resolves ${r.resolve.map((x) => x.note_id).join(", ")}` : ""}${r.applied ? ` applied (entry ${r.applied.entry_id ?? "-"})` : r.dry_run ? ` dry run ${r.dry_run.ok ? "ok" : "rejected"}` : ""}${r.error ? ` error: ${r.error}` : ""}`,
		),
		`  document ${report.document_hash_before.slice(0, 12)} -> ${report.document_hash_after.slice(0, 12)}`,
	];
	return {
		value,
		human: lines.join("\n"),
		code: report.stop_reason === "error" ? 1 : 0,
	};
}
