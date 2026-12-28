// The editing pipeline of `./fishcut capcut <group> <verb> <draft>` (goal capcut-render row 15):
//   draft folder -(codec reader)-> core document -(core commands: the editor's own rules)-> new document
//   -(codec writer)-> draft files -> checks -> a NEW draft folder, or the same folder after a backup.
// The commands go into the daemon's history of the draft (history.ts, #1370): one undo history, the same one the
// screen keeps. The daemon writes the draft before its history takes the change, on the same path as a change made on
// the screen (packages/core/capcut/draft/draft-sync.ts, #1376); `capcut undo|redo` moves the history and the daemon writes the
// draft again. A dry run only previews with a local runner.
// Safety rules, in the order they act:
//   1. a setting CapCut cannot read must not land only in `fishcut.json` (CapCut ignores that file): such an edit is
//      refused (`needs_mapping`, with the row that maps it when there is one), never written as if it worked. The
//      daemon's commit guard judges with the same function (draft-judgement.ts); turning a leftover off is written;
//   2. a write goes to a new folder (`--out`), or replaces the draft itself only with `--in-place` (or, without any
//      flag, for drafts named fishcut-test-*), after a timestamped backup (in the draft's project in the data folder,
//      or in `--backup-dir`; never inside CapCut's draft folder) and only when CapCut does not have the draft open;
//   3. the written draft is read back and compared with what was meant to be written.
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
	DraftImportError,
	DraftNamespaceUnknown,
	DraftWriteUnsupported,
	draftToDocument,
	type ImportReport,
} from "@fishcut/core/capcut/document";
import {
	checkTarget,
	type DraftFolder,
	DraftReadError,
	DraftWriteRefused,
	leftoverOldFolders,
	readDraftFolder,
} from "@fishcut/core/capcut/draft-folder";
import {
	changedDraftFiles,
	draftBatchFor,
	draftIdOfNode,
	draftOfDocument,
	draftOpenStateSettled,
	indexerWait,
	judgeDraftWrite,
	mediaByStat,
	type SyncResult,
	thisMacCache,
	withDraftFiles,
} from "@fishcut/core/capcut/draft-sync";
import { capcutFonts } from "@fishcut/core/capcut/font-files";
import { defaultCacheRoots } from "@fishcut/core/capcut/lut-files";
import type { FontLookup } from "@fishcut/core/capcut/text";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
	diffDocuments,
} from "@fishcut/core/commands";
import type { Segment, Track, VideoDocument } from "@fishcut/core/document";
import { canonicalJson } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { CliFailure, capcutFailure, failure } from "../client.ts";
import {
	DraftHistory,
	type DraftWrite,
	type HistoryOptions,
} from "./history.ts";
import { formatTime } from "./units.ts";

const TEST_PREFIX = "fishcut-test-";
const NAMESPACE = "fishcut.json";

/** The preview runner (dry run, the needs_mapping check): the same commands and kinds as the daemon, which applies. */
export const runner = new CommandRunner(
	createDefaultKinds(),
	createDefaultCommands(),
);

/** A path as typed: `~` is the home folder, a relative path is against the current folder. */
export function userPath(input: string, cwd: string = process.cwd()): string {
	if (input === "~" || input.startsWith("~/"))
		return join(homedir(), input.slice(1));
	return isAbsolute(input) ? input : resolve(cwd, input);
}

export interface OpenedDraft {
	readonly root: string;
	readonly draft: DraftFolder;
	/** The document as the project file would hold it (through JSON, so -0 and key order are normal). */
	readonly doc: VideoDocument;
	/** What the import kept out of the document or draws differently (a missing file, a value the core does not follow). */
	readonly report: ImportReport;
}

/**
 * Warnings for the folders a stopped write left beside the draft (`leftoverOldFolders`): each command that opens
 * the draft adds them to its result, so they reach plain output and `--json` the same way as any other warning.
 */
export function leftoverWarnings(root: string): string[] {
	return leftoverOldFolders(root).map(
		(path) =>
			`${path} is what Fishcut set aside before a write that stopped half way (the draft, or the files that write was to change, as they were); Fishcut never deletes it. Check it, and delete it yourself if it is not needed`,
	);
}

export function openDraft(input: string, cwd?: string): OpenedDraft {
	const root = userPath(input, cwd);
	let draft: DraftFolder;
	try {
		draft = readDraftFolder(root);
	} catch (e) {
		if (e instanceof DraftReadError)
			throw capcutFailure("not_found", e.message);
		throw e;
	}
	try {
		const { doc, report } = draftToDocument(draft, {
			media: mediaByStat,
			cache: thisMacCache(),
			fonts: capcutFonts().lookup,
		});
		return {
			root: draft.root,
			draft,
			doc: JSON.parse(JSON.stringify(doc)) as VideoDocument,
			report,
		};
	} catch (e) {
		if (e instanceof DraftImportError)
			throw capcutFailure("bad_request", e.message);
		throw e;
	}
}

/**
 * The id a node has in the draft: CapCut's own, or the uppercase UUID the writer derives for a node the core made
 * (from-document.ts `outId`). `capcut show` reads the draft, so a ref typed from it is this id.
 */
export const draftIdOf = draftIdOfNode;

/** The segment whose id is `ref` (any case), or the one whose id starts with `ref` (8 or more characters). */
export function findSegment(
	doc: VideoDocument,
	ref: string,
	flag = "--segment",
): { track: Track; segment: Segment } {
	const want = ref.trim().toLowerCase();
	const all: { track: Track; segment: Segment; draftId: string }[] = [];
	for (const track of doc.tracks)
		for (const segment of track.segments)
			all.push({
				track,
				segment,
				draftId: draftIdOf(doc, segment.id, "seg").toLowerCase(),
			});
	const exact = all.filter(
		(x) => x.segment.id.toLowerCase() === want || x.draftId === want,
	);
	if (exact.length === 1) return exact[0] as (typeof all)[number];
	const prefix =
		want.length >= 8 ? all.filter((x) => x.draftId.startsWith(want)) : [];
	if (prefix.length === 1) return prefix[0] as (typeof all)[number];
	if (prefix.length > 1)
		throw failure(
			"usage",
			`${flag} "${ref}" matches ${prefix.length} 조각: ${prefix.map((x) => x.draftId.toUpperCase()).join(", ")}`,
			{ next: ["capcut", "show"] },
		);
	throw failure(
		"not_found",
		`${flag} "${ref}" is not a 조각 of this draft (the id, or its first 8 or more characters; list them with capcut show)`,
		{ next: ["capcut", "show"] },
	);
}

/** A track by id (any case, or a unique prefix of 8+ characters) or by `@N`, its place in the list (0 = first). */
/**
 * The track ids in the order `capcut show` lists them (the draft on disk), while an edit is planned: `@N` means the
 * N-th of those, also when the history document keeps its tracks in another order (a track the core made is last in
 * the document but where CapCut puts it in the draft).
 */
let shownOrder: readonly string[] | undefined;

/** Runs `fn` with `@N` meaning the N-th track of `shown`, the draft as `capcut show` lists it (`findTrack`). */
export function inShownOrder<T>(shown: VideoDocument, fn: () => T): T {
	shownOrder = shown.tracks.map((t) => t.id);
	try {
		return fn();
	} finally {
		shownOrder = undefined;
	}
}

export function findTrack(
	doc: VideoDocument,
	ref: string,
	flag = "--track",
): Track {
	const at = /^@(\d+)$/.exec(ref.trim());
	if (at) {
		const n = Number(at[1]);
		const shown = shownOrder?.[n]?.toLowerCase();
		const t =
			shown === undefined
				? doc.tracks[n]
				: doc.tracks.find(
						(x) => draftIdOf(doc, x.id, "track").toLowerCase() === shown,
					);
		if (t) return t;
	} else {
		const want = ref.trim().toLowerCase();
		const idOf = (t: Track) => draftIdOf(doc, t.id, "track").toLowerCase();
		const exact = doc.tracks.filter(
			(t) => t.id.toLowerCase() === want || idOf(t) === want,
		);
		if (exact.length === 1) return exact[0] as Track;
		const prefix =
			want.length >= 8
				? doc.tracks.filter((t) => idOf(t).startsWith(want))
				: [];
		if (prefix.length === 1) return prefix[0] as Track;
	}
	throw failure(
		"not_found",
		`${flag} "${ref}" is not a track of this draft (an id, its first 8 or more characters, or @N; list them with capcut show)`,
		{ next: ["capcut", "show"] },
	);
}

// ---- facts and changes ------------------------------------------------------------------------------------------

export interface SegmentFacts {
	track: string;
	kind: string;
	at_us: number;
	duration_us: number;
	source_in_us?: number;
	source_out_us?: number;
	speed?: number;
	volume?: number;
	fade_in_us?: number;
	fade_out_us?: number;
	keep_pitch?: boolean;
	pan?: number;
	loudness_target_lufs?: number;
	loudness_source_lufs?: number;
	text?: string;
	name?: string;
	/** The other numeric props of the segment (opacity, scale, rotation, position ...): what a look edit changes. */
	props?: Record<string, number>;
}

/** Numeric props that have their own fact above. */
const FACT_PROPS = new Set([
	"volume",
	"fade_in_us",
	"fade_out_us",
	"pan",
	"loudness_target_lufs",
	"loudness_source_lufs",
]);

export function segmentFacts(
	doc: VideoDocument,
	track: Track,
	s: Segment,
): SegmentFacts {
	const asset = doc.assets.find((a) => a.id === s.asset_id);
	const facts: SegmentFacts = {
		track: track.id,
		kind: s.kind,
		at_us: s.at_us,
		duration_us: s.duration_us,
	};
	if (s.source) {
		facts.source_in_us = s.source.in_us;
		facts.source_out_us = s.source.out_us;
		if (s.duration_us > 0)
			facts.speed = (s.source.out_us - s.source.in_us) / s.duration_us;
	}
	const volume = s.props.volume;
	if (typeof volume === "number") facts.volume = volume;
	for (const k of [
		"fade_in_us",
		"fade_out_us",
		"pan",
		"loudness_target_lufs",
		"loudness_source_lufs",
	] as const) {
		const v = s.props[k];
		if (typeof v === "number") facts[k] = v;
	}
	if (s.props.keep_pitch === false) facts.keep_pitch = false;
	const look: Record<string, number> = {};
	for (const [k, v] of Object.entries(s.props))
		if (typeof v === "number" && !FACT_PROPS.has(k)) look[k] = v;
	if (Object.keys(look).length > 0) facts.props = look;
	const text = asset?.props.text;
	if (typeof text === "string") facts.text = text;
	if (asset?.name) facts.name = asset.name;
	return facts;
}

export interface Change {
	readonly node: "segment" | "track" | "canvas" | "name";
	readonly id: string;
	readonly change: "add" | "update" | "remove" | "move";
	readonly before?: unknown;
	readonly after?: unknown;
}

function segmentIndex(doc: VideoDocument): Map<string, SegmentFacts> {
	const m = new Map<string, SegmentFacts>();
	for (const t of doc.tracks)
		for (const s of t.segments) m.set(s.id, segmentFacts(doc, t, s));
	return m;
}

/** What the edit changed, node by node (reference comparison of the core diff, then the facts of each node). */
export function describeChanges(a: VideoDocument, b: VideoDocument): Change[] {
	const out: Change[] = [];
	const before = segmentIndex(a);
	const after = segmentIndex(b);
	const diff = diffDocuments(a, b);
	for (const [id, change] of Object.entries(diff)) {
		if (before.has(id) || after.has(id)) {
			out.push({
				node: "segment",
				id,
				change,
				...(before.has(id) ? { before: before.get(id) } : {}),
				...(after.has(id) ? { after: after.get(id) } : {}),
			});
			continue;
		}
		const ta = a.tracks.find((t) => t.id === id);
		const tb = b.tracks.find((t) => t.id === id);
		if (ta || tb) {
			const head = (t: Track | undefined) =>
				t === undefined
					? undefined
					: {
							name: t.name ?? null,
							main: t.main ? { magnet: t.main.magnet } : null,
						};
			out.push({
				node: "track",
				id,
				change,
				before: head(ta),
				after: head(tb),
			});
		}
	}
	if (JSON.stringify(a.canvas) !== JSON.stringify(b.canvas))
		out.push({
			node: "canvas",
			id: "canvas",
			change: "update",
			before: a.canvas,
			after: b.canvas,
		});
	if (a.name !== b.name)
		out.push({
			node: "name",
			id: "name",
			change: "update",
			before: a.name,
			after: b.name,
		});
	return out;
}

/**
 * describeChanges for two documents fetched from the daemon one after the other (`capcut undo|redo`, `capcut caption
 * generate`; #1807). Two fetches share no object, so the core diff's reference comparison marks every segment as an
 * update. A segment update is kept only when the segment itself or the facts listed for it (which carry its asset's
 * words) differ, which is what an edit's own reference diff lists. Adds, removes and moves stay as they are, and so
 * does a track update: the core diff compares a track's own fields by value.
 */
export function describeFetchedChanges(
	a: VideoDocument,
	b: VideoDocument,
): Change[] {
	const segmentsOf = (doc: VideoDocument): Map<string, Segment> => {
		const m = new Map<string, Segment>();
		for (const t of doc.tracks) for (const s of t.segments) m.set(s.id, s);
		return m;
	};
	const was = segmentsOf(a);
	const now = segmentsOf(b);
	return describeChanges(a, b).filter(
		(c) =>
			c.node !== "segment" ||
			c.change !== "update" ||
			canonicalJson(c.before) !== canonicalJson(c.after) ||
			canonicalJson(was.get(c.id) ?? null) !==
				canonicalJson(now.get(c.id) ?? null),
	);
}

export function changeLine(c: Change): string {
	const propDiff = (): string => {
		if (c.node !== "segment") return "";
		const a = (c.before as Partial<SegmentFacts> | undefined)?.props ?? {};
		const b = (c.after as Partial<SegmentFacts> | undefined)?.props ?? {};
		return [...new Set([...Object.keys(a), ...Object.keys(b)])]
			.sort()
			.filter((k) => a[k] !== b[k])
			.map((k) => ` ${k} ${a[k] ?? "-"} -> ${b[k] ?? "-"}`)
			.join(";");
	};
	const f = (x: unknown): string => {
		if (x === undefined) return "-";
		if (c.node === "segment") {
			const s = x as Partial<SegmentFacts>;
			return [
				`at=${formatTime(s.at_us ?? 0)}`,
				`dur=${formatTime(s.duration_us ?? 0)}`,
				s.speed !== undefined ? `speed=${Number(s.speed.toFixed(6))}x` : "",
				s.volume !== undefined ? `volume=${Number(s.volume.toFixed(6))}` : "",
				s.text !== undefined ? `text=${JSON.stringify(s.text)}` : "",
			]
				.filter(Boolean)
				.join(" ");
		}
		return JSON.stringify(x);
	};
	const props = propDiff();
	return `${c.change.padEnd(6)} ${c.node} ${c.id}: ${f(c.before)} -> ${f(c.after)}${props === "" ? "" : ` [${props.trim()}]`}`;
}

// ---- the edit ---------------------------------------------------------------------------------------------------

export interface EditFlags {
	readonly out?: string | undefined;
	readonly inPlace: boolean;
	readonly dryRun: boolean;
	readonly backupDir?: string | undefined;
	readonly cwd?: string;
	/** Where the daemon that keeps the history is (`--data-dir`, `--socket`; default: the CLI's own). */
	readonly history?: HistoryOptions;
}

export interface EditPlan {
	/** The command name, for messages. */
	readonly name: string;
	readonly commands: readonly Command[];
	/** Row of the goal that maps this edit to CapCut's fields, when the mapping does not exist yet. */
	readonly needsMapping?: string;
	/** Anything the person should know about the result. */
	readonly warnings?: readonly string[];
	/** Files the written draft holds beside CapCut's JSON (a copied clip, a sticker image, a frame): path in the draft -> file. */
	readonly files?: readonly { readonly rel: string; readonly source: string }[];
}

/** What a command needs to know to make its plan, besides the document. */
export interface PlanContext {
	/** The draft the edit reads. */
	readonly root: string;
	readonly draft: DraftFolder;
	/** The folder the edit writes (null for a dry run without one). */
	readonly target: string | null;
	/** The draft's own id (`##_draftpath_placeholder_<id>_##` paths). */
	readonly draftId: string;
	/** The font finder the document was read with. */
	readonly fonts: FontLookup;
}

export interface EditResult {
	readonly ok: true;
	readonly command: string;
	readonly draft: string;
	readonly dry_run: boolean;
	readonly changed: boolean;
	readonly mode: "new" | "in-place" | "none";
	readonly target: string | null;
	readonly backup: string | null;
	/**
	 * What `backup` holds: the draft whole (`full`), or only the files this edit changes (`partial`, the draft project's
	 * backups after a history's first write, #1717). Not there when there is no backup.
	 */
	readonly backup_kind?: "full" | "partial";
	readonly changes: readonly Change[];
	/** Files of the draft whose content changes (CapCut's own files, then `fishcut.json` when Fishcut-only values go in). */
	readonly files: readonly string[];
	readonly verified: boolean;
	readonly warnings: readonly string[];
	/** The Fishcut history the edit went into: its draft project, and whether it started with this edit. */
	readonly history?: { readonly project: string; readonly started: boolean };
}

function modeOf(root: string, flags: EditFlags): "new" | "in-place" | "none" {
	if (flags.out !== undefined && flags.inPlace)
		throw capcutFailure("usage", "give --out or --in-place, not both");
	if (flags.out !== undefined) return "new";
	if (flags.inPlace) return "in-place";
	if (basename(root).startsWith(TEST_PREFIX)) return "in-place";
	if (flags.dryRun) return "none";
	throw capcutFailure(
		"usage",
		`an edit does not overwrite a draft unless you say so: give --out <new draft folder>, or --in-place (backs the draft up first, refuses while CapCut has it open). Only ${TEST_PREFIX}* drafts are edited in place without a flag`,
	);
}

/** What every result of an edit says first. */
interface EditBase {
	readonly ok: true;
	readonly command: string;
	readonly draft: string;
	readonly dry_run: boolean;
	readonly warnings: string[];
}

/** An edit that writes nothing: a dry run, or `none` (a dry run without --out or --in-place). */
export interface UnwrittenArgs {
	readonly root: string;
	readonly draft: DraftFolder;
	readonly mode: "new" | "in-place" | "none";
	readonly flags: EditFlags;
	readonly base: EditBase;
	readonly changes: readonly Change[];
	readonly files: readonly string[];
}

/** Where a write goes: the new folder, or the draft itself. `none` is a dry run without a target. */
export function writeTarget(
	root: string,
	mode: "new" | "in-place" | "none",
	flags: EditFlags,
): string | null {
	if (mode === "none") return null;
	return mode === "new" ? userPath(flags.out as string, flags.cwd) : root;
}

/** The write mode the flags ask for (the safety rules of the module header) and the folder it writes. */
export function planWrite(
	root: string,
	flags: EditFlags,
): { mode: "new" | "in-place" | "none"; target: string | null } {
	const mode = modeOf(root, flags);
	return { mode, target: writeTarget(root, mode, flags) };
}

/**
 * Refuses an in-place write to a draft CapCut has open, or one nobody could check (`lsof` gave no answer). Indexers of
 * macOS that hold the draft for a moment are waited for (`draftOpenStateSettled`); one that still holds it after the
 * wait is refused as a retry, not as CapCut having the draft open (#1513).
 */
function refuseOpen(root: string): void {
	const state = draftOpenStateSettled(root);
	if (state.indexersOnly)
		throw capcutFailure(
			"conflict",
			`only a macOS indexer (Spotlight) has the draft open (${state.reasons.join("; ")}) and it did not let go in ${indexerWait().waitMs / 1000}s, so nothing was written; try again in a moment, or write a copy with --out`,
			{ retryable: true },
		);
	if (state.unchecked)
		throw capcutFailure(
			"conflict",
			"Fishcut could not check whether CapCut has the draft open (lsof gave no answer), so nothing was written; try again, or write a copy with --out",
			{ retryable: true },
		);
	if (state.open)
		throw capcutFailure(
			"conflict",
			`refusing to edit a draft CapCut has open: ${state.reasons.join("; ")}. Close the draft in CapCut, or write a copy with --out`,
		);
}

/**
 * What can refuse a write, checked before anything goes into the history: the target (`--out` over an existing folder,
 * a draft folder name), and for an in-place write a draft CapCut has open.
 */
export function preflight(
	root: string,
	draft: DraftFolder,
	mode: "new" | "in-place" | "none",
	flags: EditFlags,
): void {
	if (mode === "none") return;
	checkWrite(root, draft, mode, flags);
	if (mode === "in-place") {
		refuseOpen(root);
	}
}

/** The target of a write checked as the write would check it (`--out` over an existing folder, a draft folder name). */
function checkWrite(
	root: string,
	draft: DraftFolder,
	mode: "new" | "in-place",
	flags: EditFlags,
): string {
	const target = writeTarget(root, mode, flags) as string;
	try {
		checkTarget(
			draft,
			target,
			mode === "new" ? { relocateMeta: true } : { inPlace: true },
		);
	} catch (e) {
		if (e instanceof DraftWriteRefused)
			throw capcutFailure("conflict", e.message);
		throw e;
	}
	return target;
}

/**
 * The result of an edit that writes nothing (a dry run): the target is checked as the write would check it, and
 * nothing else is touched. Every write goes through the daemon (`applyEdit`, `capcut cover set`).
 */
export function unwrittenResult(args: UnwrittenArgs): EditResult {
	const { root, draft, mode, flags, base, changes, files } = args;
	const unwritten = (target: string | null): EditResult => ({
		...base,
		changed: true,
		mode,
		target,
		backup: null,
		changes,
		files,
		verified: false,
	});
	if (mode === "none") return unwritten(null);
	if (!flags.dryRun)
		throw new Error(`unwrittenResult is for a dry run, not a ${mode} write`);
	return unwritten(checkWrite(root, draft, mode, flags));
}

/** The codec writer, with every refusal as the CLI's error. */
function writeOut(
	doc: VideoDocument,
	draft: DraftFolder,
	name: string,
	projectDir: string | undefined,
): DraftFolder {
	try {
		return draftOfDocument(doc, draft, undefined, projectDir);
	} catch (e) {
		if (e instanceof DraftWriteUnsupported)
			throw capcutFailure(
				"needs_mapping",
				`${name}: CapCut's draft cannot take this edit yet: ${e.causes.join("; ")}`,
			);
		if (e instanceof DraftNamespaceUnknown)
			throw capcutFailure("conflict", e.message, { retryable: false });
		throw e;
	}
}

/**
 * The one path of every edit (#1370): the draft's document -> the plan's core commands (the editor's own rules:
 * overlap, magnet, ripple) -> the daemon's history -> the codec writer -> the draft, written by the daemon.
 * The entry is a gesture of the daemon: it is committed only after the draft is written, and a refused write cancels
 * it (nothing to redo). A dry run computes the same result and touches neither the history nor the draft.
 * `planOf` gets the document the history holds (the draft as Fishcut last wrote it).
 */
export async function applyEdit(
	draftInput: string,
	planOf: EditPlan | ((doc: VideoDocument, at: PlanContext) => EditPlan),
	flags: EditFlags,
): Promise<EditResult> {
	const cwd = flags.cwd ?? process.cwd();
	const opened = openDraft(draftInput, cwd);
	const { root, draft } = opened;
	const mode = modeOf(root, flags);
	const target = writeTarget(root, mode, flags);
	const draftId =
		typeof opened.doc.capcut?.id === "string" ? opened.doc.capcut.id : "";
	const writes = target !== null && !flags.dryRun;
	// a write that would be refused is refused before the history is touched
	if (writes) preflight(root, draft, mode, flags);

	// the document: the history's when the edit writes, the draft's own for a dry run (nothing is recorded)
	let history: DraftHistory | undefined;
	let doc = opened.doc;
	if (writes) {
		try {
			// the daemon starts the draft's history (or starts it over) from the draft as it is now
			history = await DraftHistory.open(target, draft, flags.history ?? {});
		} catch (e) {
			throw draftFailure(e);
		}
		doc = await history.doc();
	} else if (target !== null)
		doc = DraftHistory.peek(target, draft, flags.history ?? {}) ?? doc;
	// the draft project keeps the fonts its texts use: the preview reads the same ones as the daemon
	const projectDir =
		history?.dir ??
		(target !== null
			? DraftHistory.dirOf(
					DraftHistory.endpoint(flags.history ?? {}).dataDir,
					target,
				)
			: undefined);
	try {
		return await planAndWrite();
	} catch (e) {
		throw draftFailure(e);
	}

	async function planAndWrite(): Promise<EditResult> {
		const plan = inShownOrder(opened.doc, () =>
			typeof planOf === "function"
				? planOf(doc, {
						root,
						draft,
						target,
						draftId,
						fonts: capcutFonts(undefined, projectDir).lookup,
					})
				: planOf,
		);
		const warnings = [...(plan.warnings ?? [])];
		const base = {
			ok: true as const,
			command: plan.name,
			draft: root,
			dry_run: flags.dryRun,
			warnings,
		};
		const historyFacts = history
			? { history: { project: history.dir, started: history.restarted } }
			: {};
		const unchanged: EditResult = { ...unchangedOf(base), ...historyFacts };
		// nothing to do (the values are already there): not an error, nothing is written or recorded
		if (plan.commands.length === 0) return unchanged;

		// the preview: the same commands and rules as the daemon, to refuse before anything is recorded
		const run = (commands: readonly Command[]) => {
			const r = runner.apply(doc, [...commands], { actor: "ai" });
			if (!r.ok) {
				const msg = r.errors
					.map((e) => `${e.path || e.type}: ${e.message}`)
					.join("; ");
				throw capcutFailure("bad_request", `${plan.name}: ${msg}`, {
					details: r.errors,
				});
			}
			return r.doc;
		};
		let commands: readonly Command[] = plan.commands;
		let edited = run(commands);
		if (edited === doc || JSON.stringify(edited) === JSON.stringify(doc))
			return unchanged;
		// the writer gets the id the draft itself gives (the history's own id only tells draft projects apart)
		const asDraft = (d: VideoDocument): VideoDocument => ({
			...d,
			id: opened.doc.id,
		});
		// new 조각 get the codec's seeds and the layers CapCut's fields give: the same batch the daemon makes of it
		const batch = draftBatchFor(doc, commands, {
			apply: (d, c) => {
				const r = runner.apply(d, [...c], { actor: "ai" });
				return r.ok ? r.doc : undefined;
			},
			donor: () => draft,
			documentId: opened.doc.id,
			...(projectDir !== undefined ? { projectDir } : {}),
		});
		if (batch.refused.length > 0)
			throw capcutFailure(
				"needs_mapping",
				`${plan.name}: CapCut's draft cannot take this edit yet: ${batch.refused.join("; ")}`,
			);
		commands = batch.commands;
		edited = run(commands);

		const changes = describeChanges(doc, edited);
		const preview = withDraftFiles(
			writeOut(asDraft(edited), draft, plan.name, projectDir),
			plan.files ?? [],
		);
		const files = [
			...new Set([
				...changedDraftFiles(draft, preview),
				...(plan.files ?? []).map((f) => f.rel),
			]),
		].sort();
		// the daemon's commit guard judges the write with the same function (draft-judgement.ts)
		const judged = judgeDraftWrite({
			donor: draft,
			out: preview,
			changed: files,
			reason: "change",
		});
		if (files.length === 0 || judged.refused !== undefined)
			throw capcutFailure(
				"needs_mapping",
				plan.needsMapping !== undefined
					? `${plan.name}: this edit is not mapped to CapCut's draft fields yet (${plan.needsMapping}); it would only land in ${NAMESPACE}, which CapCut ignores. Nothing was written`
					: `${plan.name}: ${judged.refused ?? `the edit would change only ${NAMESPACE} (Fishcut-only values CapCut ignores), not CapCut's own files. Nothing was written`}`,
			);
		warnings.push(...judged.warnings);
		if (!history)
			return unwrittenResult({
				root,
				draft,
				mode,
				flags,
				base,
				changes,
				files,
			});

		// the daemon writes the draft before its history takes the entry: a write the draft refuses leaves no entry
		const written = await history.apply(
			commands,
			plan.name,
			writeOf(mode, flags, plan.files),
		);
		return {
			...result(base, mode, written, changes, files),
			...historyFacts,
		};
	}
}

/**
 * How the daemon writes an edit into the draft: in place, a backup in the draft project's backups folder (pruned to
 * PROJECT_BACKUPS_KEPT, so CapCut's draft folder does not fill with copies), or exactly in `--backup-dir`; the plan's
 * files.
 */
export function writeOf(
	mode: "new" | "in-place" | "none",
	flags: EditFlags,
	files?: EditPlan["files"],
): DraftWrite {
	return {
		backup:
			mode !== "in-place"
				? "none"
				: flags.backupDir !== undefined
					? "next-to-draft"
					: "project",
		...(flags.backupDir !== undefined
			? { backup_dir: userPath(flags.backupDir, flags.cwd ?? process.cwd()) }
			: {}),
		...(files && files.length > 0 ? { files: [...files] } : {}),
		cache_roots: defaultCacheRoots(),
	};
}

/** The result of an edit that changes nothing. */
const unchangedOf = (base: EditBase): EditResult => ({
	...base,
	changed: false,
	mode: "none",
	target: null,
	backup: null,
	changes: [],
	files: [],
	verified: false,
});

/** The result of an edit the daemon wrote. */
function result(
	base: EditBase,
	mode: "new" | "in-place" | "none",
	written: SyncResult | undefined,
	changes: readonly Change[],
	files: readonly string[],
): EditResult {
	if (!written)
		throw failure(
			"internal",
			"the daemon kept the edit but did not say it wrote the draft (is it a Fishcut older than the CLI? ./fishcut stop, then try again)",
			{ next: ["stop"] },
		);
	return {
		...base,
		changed: true,
		mode,
		target: written.target,
		backup: written.backup,
		...(written.backup_kind !== undefined
			? { backup_kind: written.backup_kind }
			: {}),
		changes,
		files,
		verified: written.verified,
	};
}

/**
 * `capcut undo|redo <draft>`: moves the draft's Fishcut history one entry and writes the draft again (in place, after a
 * backup, like an in-place edit). Refused when the draft changed after Fishcut last wrote it, and with --dry-run (a
 * move of the history is not previewed).
 */
export async function moveHistory(
	way: "undo" | "redo",
	draftInput: string,
	flags: EditFlags,
): Promise<EditResult & { readonly moved: readonly string[] }> {
	const cwd = flags.cwd ?? process.cwd();
	if (flags.out !== undefined)
		throw capcutFailure(
			"usage",
			`capcut ${way} writes the draft whose history it is; --out does not apply`,
		);
	if (flags.dryRun)
		throw capcutFailure(
			"usage",
			`capcut ${way} has no --dry-run: it moves the history and writes the draft (./fishcut show --project <the draft's history project> lists the entries)`,
		);
	const opened = openDraft(draftInput, cwd);
	const { root, draft } = opened;
	const mode = modeOf(root, flags);
	preflight(root, draft, mode, flags);
	const history = await DraftHistory.existing(
		root,
		draft.timelinePath,
		flags.history ?? {},
	);
	try {
		const before = await history.doc();
		const base = {
			ok: true as const,
			command: `capcut ${way}`,
			draft: root,
			dry_run: false,
			warnings: [] as string[],
		};
		const historyFacts = {
			history: { project: history.dir, started: false },
		};
		const can = (await history.counts())[way === "undo" ? "undo" : "redo"];
		if (can === 0) return { ...unchangedOf(base), moved: [], ...historyFacts };
		const { moved, draft: written } = await history.move(
			way,
			writeOf(mode, flags),
		);
		const after = await history.doc();
		return {
			...result(
				base,
				mode,
				written,
				describeFetchedChanges(before, after),
				written?.files ?? [],
			),
			moved,
			...historyFacts,
		};
	} catch (e) {
		throw draftFailure(e);
	}
}

/** The daemon's refusal of a draft write (409 draft_*) as the CLI's failure: its message, the CLI's code. */
export function draftFailure(e: unknown): unknown {
	if (!(e instanceof CliFailure) || !e.error.code.startsWith("draft_"))
		return e;
	// the draft may be written in part (#1857): not a conflict to try again, and no command of the CLI puts it back
	// (the message names the backup and how), so there is no next command
	if (e.error.code === "draft_rollback_failed")
		return failure("draft_rollback_failed", e.error.message, {
			retryable: false,
		});
	const code =
		e.error.code === "draft_unsupported"
			? "needs_mapping"
			: e.error.code === "draft_unverified"
				? "internal"
				: e.error.code === "draft_missing"
					? "not_found"
					: "conflict";
	const given = e.error.details;
	return capcutFailure(code, e.error.message, {
		retryable: e.error.retryable,
		// the daemon's own code says which refusal it was: several of them are a `conflict` here
		details: {
			...(typeof given === "object" && given !== null && !Array.isArray(given)
				? given
				: {}),
			failure_code: e.error.code,
		},
	});
}
