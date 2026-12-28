// `capcut caption generate` (#1716): the 자동 자막 job (`captions.generate`, apps/server/src/captions-jobs.ts) on the
// draft's draft project. The daemon hears the recorded sound the draft plays (or the tracks of --track), puts what is
// said in as CapCut captions and writes the draft once, at the job's end: one history entry (`capcut undo` takes it
// back), with this command's backup (the job start's `capcut` field, as an edit's apply carries it). The look flags are
// `capcut caption add|style`'s, in CapCut's units; the codec turns them into the job's core values
// (`draftCaptionLookChange`). There is no dry run: the words come from the transcriber.
import { draftCaptionLookChange } from "@fishcut/core/capcut/seed-for";
import { TextStyleError } from "@fishcut/core/capcut/text-edit";
import type { VideoDocument } from "@fishcut/core/document";
import { defined, type Json, truthy } from "@fishcut/core/kernel";
import {
	type EndedJob,
	jobFailure,
	jobStatus,
	capcutUsage as usage,
} from "../client.ts";
import type { EditValues } from "./commands.ts";
import {
	describeFetchedChanges,
	draftFailure,
	type EditFlags,
	type EditResult,
	findTrack,
	inShownOrder,
	openDraft,
	planWrite,
	preflight,
	writeOf,
} from "./engine.ts";
import { DraftHistory } from "./history.ts";
import { opt, parseNumber } from "./units.ts";

/** What the job reported, beside the edit's own facts. */
export interface GenerateJob {
	readonly id: string;
	readonly model: string;
	readonly language: string;
	/** Files heard (one per file, however many entries name it), files whose pauses were measured, and starts of words
	 * on the timeline moved to a pause's end (#1716). */
	readonly files: number;
	readonly pauses_measured: number;
	readonly starts_moved: number;
	readonly heard_words: number;
	readonly captions: number;
	readonly removed: number;
	readonly notes: readonly string[];
}

export type GenerateResult = EditResult & { readonly job: GenerateJob };

/** The look flags as the job's `look` (core values), or undefined without any. */
function lookOf(
	v: EditValues,
	canvas: VideoDocument["canvas"],
): Json | undefined {
	const size = opt(v.size, "--size", parseNumber);
	const outlineWidth = opt(v["outline-width"], "--outline-width", parseNumber);
	const x = opt(v.x, "--x", parseNumber);
	const y = opt(v.y, "--y", parseNumber);
	const given = defined({
		size,
		color: v.color,
		outlineColor: v["outline-color"],
		outlineWidth,
		x,
		y,
	});
	if (Object.keys(given).length === 0) return undefined;
	try {
		return draftCaptionLookChange(canvas, given) as unknown as Json;
	} catch (e) {
		if (e instanceof TextStyleError)
			return usage(`capcut caption generate: ${e.message}`);
		throw e;
	}
}

export async function runCaptionGenerate(
	draftInput: string,
	v: EditValues,
	flags: EditFlags,
): Promise<GenerateResult> {
	if (flags.dryRun)
		usage(
			"capcut caption generate has no --dry-run: its words come from the transcriber (the job writes the draft once; capcut undo takes it back)",
		);
	const cwd = flags.cwd ?? process.cwd();
	const opened = openDraft(draftInput, cwd);
	const { root, draft } = opened;
	const { mode, target } = planWrite(root, flags);
	// every flag is read before anything starts: a typo never costs a transcription
	let maxChars: number | undefined;
	if (v["max-chars"] !== undefined) {
		maxChars = parseNumber(v["max-chars"], "--max-chars");
		if (!(Number.isInteger(maxChars) && maxChars >= 1))
			usage("--max-chars takes a whole number of characters, 1 or more");
	}
	const refs =
		v.track === undefined
			? undefined
			: v.track
					.split(",")
					.map((r) => r.trim())
					.filter((r) => r !== "");
	if (refs?.length === 0)
		usage("--track takes one or more track ids or @N, joined by commas");
	const look = lookOf(v, opened.doc.canvas);
	preflight(root, draft, mode, flags);
	let history: DraftHistory;
	try {
		history = await DraftHistory.open(
			target as string,
			draft,
			flags.history ?? {},
		);
	} catch (e) {
		throw draftFailure(e);
	}
	try {
		const before = await history.doc();
		const trackIds = refs
			? inShownOrder(opened.doc, () =>
					refs.map((ref) => findTrack(before, ref).id),
				)
			: undefined;
		const params: { [key: string]: Json } = {
			...defined({ model: v.model, language: v.language }),
			...truthy({ replace: v.replace }),
			...(trackIds ? { track_ids: [...new Set(trackIds)] } : {}),
			...defined({ max_chars: maxChars, look }),
		};
		const base = `/api/projects/${encodeURIComponent(history.projectId)}`;
		const started = await history.client.requestOk("POST", `${base}/jobs`, {
			type: "captions.generate",
			params,
			capcut: writeOf(mode, flags) as unknown as Json,
		});
		const id = (started.job as { id: string }).id;
		const job = (await jobStatus(history.client, id, true)).job as EndedJob & {
			notes?: string[];
			result: {
				model: string;
				language: string;
				files: number;
				pauses_measured: number;
				starts_moved: number;
				heard_words: number;
				captions: number;
				removed: number;
				entry: unknown;
				draft?: {
					target: string;
					backup: string | null;
					files: string[];
					verified: boolean;
					warnings: string[];
				};
			} | null;
		};
		if (job.status !== "done" || !job.result)
			throw jobFailure(
				"job_failed",
				job,
				`capcut caption generate: the 자동 자막 job ${id} ${job.status}${job.error ? `: ${job.error}` : ""}; the draft was not written`,
				{ next: ["job-status", id] },
			);
		const r = job.result;
		const written = r.draft;
		const after = await history.doc();
		const notes = job.notes ?? [];
		return {
			ok: true,
			command: "capcut caption generate",
			draft: root,
			dry_run: false,
			changed: r.entry !== null && written !== undefined,
			mode: r.entry !== null ? mode : "none",
			target: written?.target ?? null,
			backup: written?.backup ?? null,
			changes: describeFetchedChanges(before, after),
			files: written?.files ?? [],
			verified: written?.verified ?? false,
			warnings: [...(written?.warnings ?? []), ...notes],
			history: { project: history.dir, started: history.restarted },
			job: {
				id,
				model: r.model,
				language: r.language,
				files: r.files,
				pauses_measured: r.pauses_measured,
				starts_moved: r.starts_moved,
				heard_words: r.heard_words,
				captions: r.captions,
				removed: r.removed,
				notes,
			},
		};
	} catch (e) {
		throw draftFailure(e);
	}
}
