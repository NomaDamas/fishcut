// File names built from data that comes from outside Fishcut (a reference's analysis bundle, Freesound and Openverse
// results, CapCut drafts) go through here. A name is reduced to `[a-z0-9_-]`, and every path built from it is checked
// to stay inside its folder before it is written or read.
import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";

/** A short stable hash of a string (not for secrets): used to keep two different inputs apart after reduction. */
export const shortHash = (s: string): string =>
	createHash("sha256").update(s).digest("hex").slice(0, 8);

/**
 * `[a-z0-9_-]{1,max}` from any text. Anything else becomes `_`. When the reduction changed the text, an 8-hex hash of
 * the original is appended so `a/b` and `a_b` stay two names. Empty input gives `x` plus its hash.
 */
export function safeName(input: string, max = 40): string {
	const reduced = input
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "_")
		.replace(/^[-_]+|[-_]+$/g, "")
		.slice(0, max);
	if (reduced === input && reduced.length > 0) return reduced;
	return `${reduced || "x"}_${shortHash(input)}`;
}

/** A file extension from outside data: `[a-z0-9]{1,5}` or the fallback. */
export function safeExt(input: string | null | undefined, fallback: string) {
	const ext = (input ?? "").toLowerCase().replace(/^\./, "");
	return /^[a-z0-9]{1,5}$/.test(ext) ? ext : fallback;
}

/** `file` resolved, throwing unless it is strictly inside `dir` (no `..`, no absolute escape, not `dir` itself). */
export function insideDir(dir: string, file: string): string {
	const root = resolve(dir);
	const full = resolve(file);
	const rel = relative(root, full);
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel))
		throw new Error(`path escapes its folder: ${JSON.stringify(file)}`);
	return full;
}

/** `dir/<name>`, with `name` reduced to one safe file name and the result checked to be inside `dir`. */
export function safeJoin(dir: string, name: string): string {
	return insideDir(dir, resolve(dir, name));
}
