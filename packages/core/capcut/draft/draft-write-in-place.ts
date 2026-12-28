// Writing a CapCut draft folder in place, file by file (#1839). Node only: not exported from index.ts.
//
// The first write of a history makes a whole copy of the draft (the start backup) and writes a new folder that takes
// the old one's place (`writeDraftFolder`). Every write after it has a partial backup (draft-backup.ts) that names what
// the write changes: the files it replaces or removes and the files it adds. Those writes need not touch the rest of
// the draft. A draft with tens of thousands of cache files (`matting/`) paid for copying all of them into a new folder
// and for removing the old folder, about 4.5 s of a 4.5 s edit, to change two files.
//
// What this does, in the order it does it:
//   1. Every file the write changes goes to a staging folder beside the draft (`stagingPath(target, "writing", run)`,
//      not inside it: nothing that reads the draft sees it, and a write killed here leaves only that folder). A failure
//      here removes the staging folder and the draft was never touched.
//   2. Each staged file is renamed over its place in the draft, one rename per file, so a reader sees the old file or
//      the new one, never a part of one. The order puts the main timeline first among the JSON files: raw files first
//      (media copied into the draft, which nothing refers to yet), then the main timeline, the other JSON files, the
//      root `draft_info.json` that mirrors the timeline, and last what the write removes.
//   3. The check (`verifyWrittenDraft`) reads the draft back.
//   4. A failure in step 2 or 3 puts every changed file back from the partial backup the caller made
//      (`restoreFromBackup`) and removes what the write added. If that fails too, `DraftWriteBrokeOff` names the
//      backup: the draft may then be written in part, and the backup is how it goes back.
//
// What it does not do: it is not atomic across files. The folder swap was: the new draft took the old one's place in one
// rename. A process killed between two renames of step 2 leaves some files new and some old, and nothing here puts them
// back (a later write that "repaired" it could overwrite what CapCut saved). Because the timeline is the first JSON file
// in place, a write killed before it has changed only raw files that nothing refers to, and the draft still matches
// `link.json`; one killed after it holds a timeline that `link.json` does not name, which the next write refuses as
// `draft_changed`. When the write has no timeline in it (only the meta file or `fishcut.json` changes) a kill in
// between cannot be seen that way. The partial backup is complete in every case and `restoreDraft` puts the draft back
// from it.
import { randomUUID } from "node:crypto";
import {
	constants,
	copyFileSync,
	lstatSync,
	mkdirSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	DraftBackupError,
	type PartialBackupPlan,
	restoreFromBackup,
	writePartialBackup,
} from "./draft-backup.ts";
import {
	checkTarget,
	type DraftFile,
	type DraftFolder,
	DraftWriteRefused,
	DraftWriteUnverified,
	draftFileText,
	removeDeadStaging,
	stagingPath,
	type WriteResult,
} from "./draft-folder.ts";
import { draftPathParts } from "./draft-path.ts";

/**
 * The write broke off after it had changed files and the draft could not be put back: it may be written in part. The
 * folder `backup` holds the files as they were (the partial backup the caller made, or, for a write without a backup,
 * the folder the write set aside beside the draft: `.<name>.fishcut-aside-<pid>-<id>`); `restoreDraft` puts them back.
 */
export class DraftWriteBrokeOff extends Error {
	constructor(
		/** What broke the write. */
		readonly why: string,
		/** Why the draft could not be put back. */
		readonly restoreWhy: string,
		/** The partial backup, or the folder set aside, that holds the files as they were before the write. */
		readonly backup: string,
	) {
		super(
			`the write broke off (${why}) and the draft could not be put back (${restoreWhy})`,
		);
	}
}

export interface InPlaceOptions {
	/**
	 * Reads the written draft back once every file is in place. A failure puts the draft back and throws
	 * `DraftWriteUnverified`.
	 */
	check?: (target: string) => { ok: true } | { ok: false; why: string };
	/**
	 * A seam for tests: called before each file is staged (`stage`) and before each is put in place or removed
	 * (`swap`), and before the check (`check`, path of the draft). An error it throws is the failure of that step.
	 */
	onStep?: (step: "stage" | "swap" | "check", path: string) => void;
}

/**
 * Whether the write of `out` over `donor` may be made in place from `plan`, the partial backup plan of that write:
 * nothing the write does is outside what the plan names. Every raw file `out` has that the plan does not name must be
 * the draft's own file (the source the draft was read with), and the empty folders must be the same, because the file
 * writes below make folders only for the files they put in. A write that fails it is made the old way, from a whole
 * backup.
 */
export function draftInPlaceWritable(
	donor: DraftFolder,
	out: DraftFolder,
	plan: PartialBackupPlan,
): boolean {
	const dirs = new Set(donor.emptyDirs ?? []);
	const outDirs = out.emptyDirs ?? [];
	if (dirs.size !== outDirs.length || outDirs.some((d) => !dirs.has(d)))
		return false;
	const named = new Set([...plan.files, ...plan.created]);
	const own = new Map<string, string>();
	for (const f of donor.files) if (f.kind === "raw") own.set(f.path, f.source);
	for (const f of out.files)
		if (f.kind === "raw" && !named.has(f.path) && own.get(f.path) !== f.source)
			return false;
	return true;
}

/** Where a file goes in the order of the swap (step 2): lower first. */
function swapRank(
	path: string,
	file: DraftFile | undefined,
	out: DraftFolder,
): number {
	if (file === undefined) return 4;
	if (file.kind === "raw") return 0;
	if (path === out.timelinePath) return 1;
	if (path === "draft_info.json") return 3;
	return 2;
}

/** Refuses a path whose folders in the draft are not plain folders (a link would send a rename somewhere else). */
function checkPlainPath(target: string, path: string): void {
	const parts = draftPathParts(path);
	if (parts === undefined)
		throw new DraftWriteRefused(`unsafe file path in the draft: ${path}`);
	let at = target;
	for (const part of parts.slice(0, -1)) {
		at = join(at, part);
		const st = lstatSync(at, { throwIfNoEntry: false });
		if (st === undefined) return;
		if (!st.isDirectory())
			throw new DraftWriteRefused(
				`${at} is not a plain folder of the draft (a link or a file), so ${path} is not written in place`,
			);
	}
	const st = lstatSync(join(target, path), { throwIfNoEntry: false });
	if (st !== undefined && !st.isFile())
		throw new DraftWriteRefused(
			`${join(target, path)} is not a plain file, so it is not written in place`,
		);
}

/**
 * Writes the files `plan` names (the ones of `out` among them; a name `out` does not have is removed) into the draft
 * `target` in place, as described at the top of this file. `backup` is the partial backup of the draft made from the same
 * `plan` just before (it must hold what the plan says); it is how the draft goes back when the write fails after it has
 * begun to change files. Without one (a write that makes no backup, #1856) the write sets the files it will change aside
 * first, in a folder of the same shape beside the draft (`stagingPath(target, "aside", run)`), and puts them back from
 * it the same way; the folder goes when the write succeeds or the draft is back, and stays (it may be the only copy of
 * those files, `leftoverOldFolders` reports it) when the draft could not be put back. The caller holds the edit lock and has
 * checked that CapCut does not have the draft open. Throws `DraftWriteRefused` (a path that is no plain path, a folder
 * that is a link, the files could not be set aside; nothing written), `DraftWriteUnverified` (the check failed; the draft
 * is put back), `DraftWriteBrokeOff` (a failure after the first change and the draft could not be put back), or the error
 * of the failing step (the draft is as it was).
 */
export function writeDraftInPlace(
	out: DraftFolder,
	target: string,
	plan: PartialBackupPlan,
	backup: string | undefined,
	options: InPlaceOptions = {},
): WriteResult {
	checkTarget(out, target, { inPlace: true });
	const have = new Map(out.files.map((f) => [f.path, f]));
	const paths = [...plan.files, ...plan.created]
		.map((path) => ({ path, file: have.get(path) }))
		.sort(
			(a, b) =>
				swapRank(a.path, a.file, out) - swapRank(b.path, b.file, out) ||
				a.path.localeCompare(b.path),
		);
	for (const { path } of paths) checkPlainPath(target, path);
	removeDeadStaging(target);
	const run = `${process.pid}-${randomUUID().slice(0, 8)}`;
	// where the draft goes back from: the caller's partial backup, or the files this write sets aside
	const aside =
		backup === undefined ? stagingPath(target, "aside", run) : undefined;
	const kept = backup ?? (aside as string);
	if (aside !== undefined) setAside(target, plan, aside);
	const staged = stagingPath(target, "writing", run);
	let changing = false;
	let bytes = 0;
	try {
		mkdirSync(staged);
		for (const { path, file } of paths) {
			if (file === undefined) continue;
			options.onStep?.("stage", path);
			const dest = join(staged, path);
			mkdirSync(dirname(dest), { recursive: true });
			const text = draftFileText(file, target, { inPlace: true });
			if (text !== undefined) {
				writeFileSync(dest, text, "utf8");
				bytes += Buffer.byteLength(text);
			} else if (file.kind === "raw") {
				// a copy-on-write clone where the volume has them, the plain copy where it has not (as `backupDraft` does)
				copyFileSync(file.source, dest, constants.COPYFILE_FICLONE);
				if (statSync(file.source).size !== statSync(dest).size)
					throw new DraftWriteRefused(
						`the copy of ${path} does not match its source, nothing was written`,
					);
				bytes += file.bytes;
			}
		}
		changing = true;
		for (const { path, file } of paths) {
			options.onStep?.("swap", path);
			const dest = join(target, path);
			if (file === undefined) {
				rmSync(dest, { force: true });
				removeEmptyFoldersAbove(target, path);
			} else {
				mkdirSync(dirname(dest), { recursive: true });
				renameSync(join(staged, path), dest);
			}
		}
		options.onStep?.("check", target);
		const checked = options.check?.(target) ?? { ok: true };
		if (!checked.ok) throw new DraftWriteUnverified(checked.why);
	} catch (e) {
		// a draft that cannot be put back keeps the set-aside files: `putBack` throws before they are discarded
		if (changing) putBack(target, kept, e);
		if (aside !== undefined) discard(aside);
		throw e;
	} finally {
		rmSync(staged, { recursive: true, force: true });
	}
	if (aside !== undefined) discard(aside);
	return { target, files: paths.length, bytes };
}

/** Sets the files `plan` names aside in `aside`, in the shape of a partial backup; nothing is written when it cannot. */
function setAside(
	target: string,
	plan: PartialBackupPlan,
	aside: string,
): void {
	try {
		writePartialBackup(target, plan, aside, target);
	} catch (e) {
		if (e instanceof DraftBackupError) throw new DraftWriteRefused(e.message);
		throw e;
	}
}

/** Removes the folder a write set aside once it is not needed; a folder that stays is reported like any left over. */
function discard(aside: string): void {
	try {
		rmSync(aside, { recursive: true, force: true });
	} catch {
		// reported by `leftoverOldFolders`; the write itself is done
	}
}

/** The folders above a removed file that it left empty go too: a new draft folder would not have them. */
function removeEmptyFoldersAbove(target: string, path: string): void {
	const parts = path.split("/").slice(0, -1);
	for (let i = parts.length; i > 0; i--)
		try {
			rmdirSync(join(target, ...parts.slice(0, i)));
		} catch {
			return;
		}
}

/** Puts every file of the partial backup (or the set-aside folder) back and removes what the write added; `DraftWriteBrokeOff` when it cannot. */
function putBack(target: string, backup: string, cause: unknown): void {
	try {
		restoreFromBackup(backup, target, () => undefined);
	} catch (e) {
		throw new DraftWriteBrokeOff(
			cause instanceof Error ? cause.message : String(cause),
			e instanceof Error ? e.message : String(e),
			backup,
		);
	}
}
