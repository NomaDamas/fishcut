// Backups of a CapCut draft folder (#1480, #1717): the partial backup a draft project makes before every write after a
// history's first, and restoring a draft from a backup of either kind. Node only: not exported from index.ts.
//
// A full backup is a copy of the whole draft folder (`backupDraft` in draft-sync.ts): the start backup, `--backup-dir`,
// `cover set`, and a write of a draft project that holds no start backup yet. It has no manifest. A partial backup
// holds only the files its write replaces or removes, so a draft with tens of thousands of cache files (`matting/`, JSON
// ones too) costs a few:
//   <name>.fishcut-backup-<timestamp>[-k]-partial/
//     fishcut-backup.json   the manifest (`PartialBackupManifest`), written first so the folder is never taken for a full
//                           backup
//     <path>                each file the manifest names in `files`, at its path in the draft
// The files are those the write changes (`DraftPlan.files`: JSON files whose printed JSON differs, or that are gone) and
// any other file it replaces or removes. Nothing else of the draft is touched by the write, so putting them back, and
// removing what the write created, brings the draft back to just before that write. A draft that later writes changed
// further goes back one write at a time, the newest backup first.

import { randomUUID } from "node:crypto";
import {
	constants,
	copyFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { systemCause, withCause } from "../../protocol/failure.ts";
import { type DraftFolder, OPEN_MARKER, stagingPath } from "./draft-folder.ts";
import { draftPathParts } from "./draft-path.ts";

export const BACKUP_MANIFEST_FILE = "fishcut-backup.json";
/** The end of a partial backup's name: `<name>.fishcut-backup-<timestamp>[-k]-partial`. */
export const PARTIAL_BACKUP_SUFFIX = "-partial";
const MANIFEST_SCHEMA = "fishcut.capcut-draft-backup";

/** A backup that cannot be made or applied; nothing of the draft was changed (a restore that broke off says so). */
export class DraftBackupError extends Error {}

export interface PartialBackupManifest {
	readonly schema: typeof MANIFEST_SCHEMA;
	readonly kind: "partial";
	/** The draft folder this backup was made of (canonical path): a restore refuses another draft. */
	readonly draft: string;
	/** The files the backup holds (the files its write replaces or removes), relative to the draft. */
	readonly files: readonly string[];
	/**
	 * Files that did not exist in the draft when the backup was made and that the write adds (a file copied into the
	 * draft, a first `fishcut.json`). A restore removes them.
	 */
	readonly created: readonly string[];
	/** Folders that did not exist either, because of `created` files. A restore removes each that is empty. */
	readonly created_dirs: readonly string[];
}

/** What one write puts in a partial backup (`planPartialBackup`). */
export interface PartialBackupPlan {
	readonly files: readonly string[];
	readonly created: readonly string[];
	readonly createdDirs: readonly string[];
}

/** Every file under `root` (relative path -> size), without CapCut's open-draft marker (a backup never holds it). */
export function walkSizes(
	root: string,
	dir = root,
	out = new Map<string, number>(),
): Map<string, number> {
	for (const name of readdirSync(dir).sort()) {
		const abs = join(dir, name);
		const st = lstatSync(abs);
		if (st.isDirectory()) walkSizes(root, abs, out);
		else if (dir === root && name === OPEN_MARKER) continue;
		else out.set(relative(root, abs).split(sep).join("/"), st.size);
	}
	return out;
}

/** The folders above a path of the draft, shallowest first: `a/b/c.json` -> `a`, `a/b`. */
function foldersAbove(path: string): string[] {
	const parts = path.split("/");
	return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

/**
 * What the write of `out` over `donor` changes, for a partial backup. `changed`: the files of the draft the write
 * changes (`DraftPlan.files`, JSON files by their printed JSON). `files`: the JSON files of the draft among them, and any
 * other file `out` replaces (its source is another file) or does not have. A JSON file the write leaves as it is, as
 * the tens of thousands in a cache folder, is not held: the write prints it again byte for byte. `created`: files
 * `out` has that the draft does not. `createdDirs`: the folders those files need and the draft does not have.
 * Undefined when no partial backup can say it (a path that is not a plain path inside the draft, or one that is the
 * manifest's own name): the caller keeps the draft whole.
 */
export function planPartialBackup(
	donor: DraftFolder,
	out: DraftFolder,
	changed: readonly string[],
): PartialBackupPlan | undefined {
	const next = new Map(out.files.map((f) => [f.path, f]));
	const had = new Set(donor.files.map((f) => f.path));
	const touched = new Set(changed);
	const files = donor.files
		.filter((f) => {
			if (f.kind === "json") return touched.has(f.path);
			const o = next.get(f.path);
			return o?.kind !== "raw" || o.source !== f.source;
		})
		.map((f) => f.path);
	const created = out.files
		.map((f) => f.path)
		.filter((p) => !had.has(p))
		.sort();
	if (
		[...files, ...created].some(
			(p) => p === BACKUP_MANIFEST_FILE || draftPathParts(p) === undefined,
		)
	)
		return undefined;
	const folders = new Set<string>();
	for (const p of had) for (const d of foldersAbove(p)) folders.add(d);
	for (const d of donor.emptyDirs ?? []) {
		folders.add(d);
		for (const above of foldersAbove(d)) folders.add(above);
	}
	const createdDirs = [
		...new Set(created.flatMap(foldersAbove).filter((d) => !folders.has(d))),
	].sort();
	return { files, created, createdDirs };
}

/**
 * Makes the partial backup folder `dest` (it must not exist; its parent must) holding `plan.files` of the draft `root`,
 * the manifest first. Removes `dest` and throws `DraftBackupError` when it cannot make the copy it checked.
 */
export function writePartialBackup(
	root: string,
	plan: PartialBackupPlan,
	dest: string,
	draft: string,
): void {
	mkdirSync(dest);
	try {
		const manifest: PartialBackupManifest = {
			schema: MANIFEST_SCHEMA,
			kind: "partial",
			draft,
			files: plan.files,
			created: plan.created,
			created_dirs: plan.createdDirs,
		};
		writeFileSync(
			join(dest, BACKUP_MANIFEST_FILE),
			`${JSON.stringify(manifest, null, 2)}\n`,
		);
		for (const path of plan.files) copyChecked(root, dest, path);
	} catch (e) {
		rmSync(dest, { recursive: true, force: true });
		if (e instanceof DraftBackupError) throw e;
		throw new DraftBackupError(
			`could not back up the draft, nothing was changed: ${e instanceof Error ? e.message : String(e)}`,
		);
	}
}

/** Copies `path` from the folder `from` to the folder `to` (a clone where the volume has them) and checks its size. */
function copyChecked(from: string, to: string, path: string): void {
	const source = join(from, path);
	const dest = join(to, path);
	mkdirSync(dirname(dest), { recursive: true });
	copyFileSync(source, dest, constants.COPYFILE_FICLONE);
	if (statSync(source).size !== statSync(dest).size)
		throw new DraftBackupError(
			`the copy of ${path} does not match, nothing was changed`,
		);
}

function pathList(value: unknown, what: string): string[] {
	if (
		!Array.isArray(value) ||
		value.some((p) => typeof p !== "string" || draftPathParts(p) === undefined)
	)
		throw new DraftBackupError(
			`the backup's manifest has a ${what} that is not a list of plain paths inside the draft`,
		);
	if (new Set(value).size !== value.length)
		throw new DraftBackupError(
			`the backup's manifest names a path twice in ${what}`,
		);
	return value as string[];
}

/**
 * The manifest of a partial backup folder; undefined when the folder has none (a full backup). Throws
 * `DraftBackupError` for a manifest this code does not take: another schema or kind, or paths that are not plain paths.
 */
export function readBackupManifest(
	backup: string,
): PartialBackupManifest | undefined {
	const file = join(backup, BACKUP_MANIFEST_FILE);
	const st = lstatSync(file, { throwIfNoEntry: false });
	if (st === undefined) return undefined;
	let raw: Record<string, unknown>;
	try {
		if (!st.isFile()) throw new Error("not a file");
		raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		if (raw === null || typeof raw !== "object" || Array.isArray(raw))
			throw new Error("not an object");
	} catch (error) {
		throw new DraftBackupError(
			`the backup's manifest ${file} cannot be read as JSON (${systemCause(error) ?? (error as Error).message})`,
		);
	}
	if (raw.schema !== MANIFEST_SCHEMA || raw.kind !== "partial")
		throw new DraftBackupError(
			`the backup's manifest is not one this Fishcut takes (schema ${String(raw.schema)}, kind ${String(raw.kind)})`,
		);
	if (typeof raw.draft !== "string" || raw.draft === "")
		throw new DraftBackupError("the backup's manifest does not name its draft");
	const files = pathList(raw.files, "files");
	const created = pathList(raw.created, "created");
	const createdDirs = pathList(raw.created_dirs, "created_dirs");
	if (created.some((p) => files.includes(p)))
		throw new DraftBackupError(
			"the backup's manifest lists a file as both held and created",
		);
	return {
		schema: MANIFEST_SCHEMA,
		kind: "partial",
		draft: raw.draft,
		files,
		created,
		created_dirs: createdDirs,
	};
}

export interface RestoreResult {
	readonly kind: "full" | "partial";
	/** Files put back: all of a full backup, the held files of a partial one. */
	readonly restored: number;
	/** Files removed because the write that was undone had created them (partial). */
	readonly removed: number;
	/** Created folders that were not empty and stay (partial). */
	readonly kept: readonly string[];
}

/**
 * Puts the draft `target` (a canonical path) back as `backup` holds it: a full backup replaces the whole folder, a
 * partial one puts its files back and removes what its write created. Either way nothing of the draft is changed until
 * every copy is made and checked, the replaced files are kept aside until the last one is in place, and an error puts
 * them back. Running it again after a break converges on the same draft. Refuses a backup that is not of `target`: a
 * partial backup names its draft in the manifest; a full one holds nothing that says whose it is, so it counts only when
 * its name is the draft's and it lies in the `backups/` folder of the draft project that writes `target` (`projectDraft`
 * says which draft a project folder writes). The caller has checked that CapCut does not have the draft open
 * (`restoreDraft` in draft-sync.ts).
 */
export function restoreFromBackup(
	backup: string,
	target: string,
	projectDraft: (projectDir: string) => string | undefined,
): RestoreResult {
	const from = resolve(backup);
	if (!lstatSync(from, { throwIfNoEntry: false })?.isDirectory())
		throw new DraftBackupError(`not a backup folder: ${from}`);
	if (
		from === target ||
		from.startsWith(target + sep) ||
		target.startsWith(from + sep)
	)
		throw new DraftBackupError(
			`the backup folder and the draft must be apart: ${from}, ${target}`,
		);
	const manifest = readBackupManifest(from);
	if (manifest === undefined) return restoreFull(from, target, projectDraft);
	if (manifest.draft !== target)
		throw new DraftBackupError(
			`this backup was made of ${manifest.draft}, not of ${target}; nothing was changed. To use it for another folder, copy its files by hand (apps/cli/README.md, 「쓰기 안전」)`,
		);
	return restorePartial(from, manifest, target);
}

/** What `backupDraft` names a whole copy of a draft folder: `<draft name>.fishcut-backup-<timestamp>[-k][-start]`. */
const FULL_BACKUP_NAME =
	/^(.+)\.fishcut-backup-\d{8}-\d{6}(?:-\d+)?(?:-start)?$/;

/**
 * A whole backup is no draft of its own and holds nothing that names the draft it was made of, so a restore would put it
 * over any folder it is pointed at. It is taken as `target`'s only when it is named for `target` and lies in the
 * `backups/` folder of the draft project whose `link.json` names `target` (the project's start backup and ordinary
 * backups). A copy made elsewhere (`--backup-dir`) is the user's own and is put back by hand.
 */
function requireOwnWholeBackup(
	backup: string,
	target: string,
	projectDraft: (projectDir: string) => string | undefined,
): void {
	const named = FULL_BACKUP_NAME.exec(basename(backup));
	if (named === null || named[1] !== basename(target))
		throw new DraftBackupError(
			`${backup} is not named as a whole backup of ${basename(target)} (<name>.fishcut-backup-<time>[-start]); nothing was changed`,
		);
	const folder = dirname(backup);
	const owner =
		basename(folder) === "backups" ? projectDraft(dirname(folder)) : undefined;
	if (owner !== target)
		throw new DraftBackupError(
			`a whole backup holds nothing that says whose it is, so it counts as ${target}'s only inside the backups/ folder of the draft project that writes it, and ${backup} ${owner === undefined ? "is not in one" : `is in the project of ${owner}`}; nothing was changed. To use it for this draft, copy its files by hand (apps/cli/README.md, 「쓰기 안전」)`,
		);
}

function restoreFull(
	backup: string,
	target: string,
	projectDraft: (projectDir: string) => string | undefined,
): RestoreResult {
	if (!existsSync(join(backup, "draft_info.json")))
		throw new DraftBackupError(
			`not a draft backup (no draft_info.json): ${backup}`,
		);
	requireOwnWholeBackup(backup, target, projectDraft);
	const run = `${process.pid}-${randomUUID().slice(0, 8)}`;
	const tmp = stagingPath(target, "writing", run);
	mkdirSync(dirname(target), { recursive: true });
	try {
		// the open-draft marker is not copied, as a backup never holds it (#1503)
		cpSync(backup, tmp, {
			filter: (from) => from !== join(backup, OPEN_MARKER),
			recursive: true,
			errorOnExist: true,
			force: false,
			mode: constants.COPYFILE_FICLONE,
		});
		const a = walkSizes(backup);
		const b = walkSizes(tmp);
		if (a.size !== b.size || [...a].some(([k, v]) => b.get(k) !== v))
			throw new DraftBackupError(
				"the copy of the backup does not match it, nothing was changed",
			);
		if (existsSync(target)) {
			const old = stagingPath(target, "old", run);
			renameSync(target, old);
			try {
				renameSync(tmp, target);
			} catch (e) {
				renameSync(old, target);
				throw e;
			}
			rmSync(old, { recursive: true, force: true });
		} else renameSync(tmp, target);
		return { kind: "full", restored: a.size, removed: 0, kept: [] };
	} catch (e) {
		rmSync(tmp, { recursive: true, force: true });
		throw e;
	}
}

function restorePartial(
	backup: string,
	manifest: PartialBackupManifest,
	target: string,
): RestoreResult {
	if (!lstatSync(target, { throwIfNoEntry: false })?.isDirectory())
		throw new DraftBackupError(
			`the draft is not there: ${target}. A partial backup holds only some of its files; restore a full backup (a start backup) first`,
		);
	for (const path of manifest.files)
		if (!lstatSync(join(backup, path), { throwIfNoEntry: false })?.isFile())
			throw new DraftBackupError(
				`the backup is incomplete (${path} is not in it), nothing was changed`,
			);
	const run = `${process.pid}-${randomUUID().slice(0, 8)}`;
	const staged = stagingPath(target, "writing", run);
	// not "old": that name stands for a whole draft that a stopped write left, and this holds only the files replaced
	const old = stagingPath(target, "restored", run);
	const moved: { path: string; replaced: boolean }[] = [];
	try {
		mkdirSync(staged);
		for (const path of manifest.files) copyChecked(backup, staged, path);
		for (const path of manifest.files) {
			const dest = join(target, path);
			const replaced = lstatSync(dest, { throwIfNoEntry: false }) !== undefined;
			if (replaced) {
				mkdirSync(dirname(join(old, path)), { recursive: true });
				renameSync(dest, join(old, path));
			}
			moved.push({ path, replaced });
			mkdirSync(dirname(dest), { recursive: true });
			renameSync(join(staged, path), dest);
		}
	} catch (e) {
		try {
			for (const { path, replaced } of moved.reverse()) {
				const dest = join(target, path);
				if (replaced) renameSync(join(old, path), dest);
				else rmSync(dest, { force: true });
			}
		} catch (undo) {
			throw new DraftBackupError(
				`the restore broke off (${systemCause(e) ?? (e as Error).message}) and ${withCause("could not put every file back", undo)}; the files it replaced are in ${old}`,
			);
		}
		rmSync(staged, { recursive: true, force: true });
		rmSync(old, { recursive: true, force: true });
		throw e;
	}
	let removed = 0;
	for (const path of manifest.created)
		if (lstatSync(join(target, path), { throwIfNoEntry: false })) {
			rmSync(join(target, path), { force: true });
			removed++;
		}
	const kept: string[] = [];
	const deepestFirst = [...manifest.created_dirs].sort(
		(a, b) => b.split("/").length - a.split("/").length || a.localeCompare(b),
	);
	for (const dir of deepestFirst)
		try {
			rmdirSync(join(target, dir));
		} catch (e) {
			const code = (e as NodeJS.ErrnoException).code;
			if (code === "ENOTEMPTY" || code === "EEXIST") kept.push(dir);
			else if (code !== "ENOENT") throw e;
		}
	rmSync(staged, { recursive: true, force: true });
	rmSync(old, { recursive: true, force: true });
	return { kind: "partial", restored: manifest.files.length, removed, kept };
}
