// Where a media file of a CapCut draft Fishcut writes must be (goal capcut-render, #1294). CapCut for Mac is sandboxed:
// without a file picker it reads only ~/Movies, which holds its draft folders. A draft that names a file anywhere else
// opens with "미디어 연결" and "파일에 액세스할 수 없음" on every 조각. So a file Fishcut puts into a draft it writes is
// copied into the draft's own folder (`media_dir` of readable-media.json) and named the way CapCut names a file in a
// draft folder: `##_draftpath_placeholder_<id>_##/<path inside the draft>`. The `id` is the one every CapCut draft of
// this install carries. The rule applies only to a draft Fishcut writes; a draft the user made is read, never rewritten
// (AC-1 changed=0). Data (placeholder id, folder, readable roots): readable-media.json, the one copy Python reads too.
// Node only: not exported from index.ts.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import {
	basename,
	extname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import rules from "./readable-media.json" with { type: "json" };

export const PLACEHOLDER_ID: string = rules.placeholder_id;
/** The folder inside a draft where Fishcut keeps the media it copied in. */
export const MEDIA_DIR: string = rules.media_dir;
/** Tests set this (a `:` list of folders) because they cannot write under the real ~/Movies. */
export const READABLE_ROOTS_ENV = "FISHCUT_CAPCUT_READABLE_ROOTS";

/** How a file inside a draft is written in the draft: CapCut's own placeholder form. */
export function draftPath(relInDraft: string): string {
	return `##_draftpath_placeholder_${PLACEHOLDER_ID}_##/${relInDraft}`;
}

/**
 * Where a copied media file goes inside the draft: `<dir>/<name>-<first 8 of sha256><ext>`, the name made safe, `dir`
 * MEDIA_DIR unless the CLI names one of CapCut's own folders (a recording, a speech). The hash keeps two files of one
 * name apart and lets the same file land on the same copy.
 */
export function mediaCopyRel(
	fileName: string,
	sha256: string,
	dir: string = MEDIA_DIR,
): string {
	const ext = extname(fileName);
	const stem = basename(fileName, ext).replace(/[^A-Za-z0-9._-]/g, "_");
	return `${dir}/${stem}-${sha256.slice(0, 8)}${ext.toLowerCase()}`;
}

/** The folders CapCut reads without a file picker, absolute (`~` is the home folder). */
export function readableRoots(home: string = homedir()): string[] {
	const own = process.env[READABLE_ROOTS_ENV];
	const list = own
		? own.split(":").filter((x) => x !== "")
		: rules.readable_roots;
	return list.map((r) => (r.startsWith("~") ? join(home, r.slice(1)) : r));
}

function real(p: string): string {
	const abs = resolve(p);
	try {
		return realpathSync(abs);
	} catch {
		return abs;
	}
}

function within(root: string, file: string): boolean {
	const rel = relative(real(root), file);
	return (
		rel !== "" &&
		rel !== ".." &&
		!rel.startsWith(`..${sep}`) &&
		!isAbsolute(rel)
	);
}

/** Whether CapCut reads `file` (an absolute path) with no file picker: under a readable root, by its real path. */
export function capcutCanRead(
	file: string,
	roots: readonly string[] = readableRoots(),
): boolean {
	const f = real(file);
	return roots.some((r) => existsSync(r) && within(r, f));
}

/**
 * Whether a media file Fishcut adds to a draft must be copied into the draft: not when it already is in the draft
 * folder or sits where CapCut reads. `draftRoot` is the folder the draft is written to.
 */
export function mustCopyIn(
	file: string,
	draftRoot: string,
	roots?: readonly string[],
): boolean {
	const f = real(file);
	if (within(draftRoot, f)) return false;
	return !capcutCanRead(f, roots);
}
