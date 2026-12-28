// Whether a 분석 묶음 may be opened (#2539). rea-video keeps its state in the folder and trusts it: it opens the files
// of the folder by name, reads the ids in its JSON files back, and makes the names of the files it writes, globs and
// deletes from them (`<id>.task.json`, `<id>_reveal_1.50s.jpg`, `glob("<id>_*")`). A project from someone else can hold
// anything there. This is the one rule for the whole folder: no links, names spelled as rea-video spells them, only JSON
// that can be checked, and an id is a name and nothing more. Which video and pictures breakdown.json names is checked where they are opened (rea-video.ts).

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

/** A name that stays one name in a path and matches only itself in a glob. */
export const isPlainName = (name: string): boolean =>
	!/^\.|[/\\*?[\]\0]/.test(name);

/**
 * Whether `name` is on disk in `dir` in just this spelling. The Mac opens a file under other spellings too (capitals,
 * `\u017f` for `s`), so opening it does not tell.
 */
export const spelledOnDisk = (dir: string, name: string): boolean =>
	readdirSync(dir).includes(name);

/**
 * A name as rea-video writes it: ASCII, and no capital in the name of a folder or a JSON file (only VIDEO.md, M1.jpg
 * and voice_S1.wav have them). Any other spelling of `survey/survey.json` would be opened as that file by rea-video and
 * not be known for it here.
 */
const isReaName = (name: string, isFolder: boolean): boolean =>
	/^[\x20-\x7e]+$/.test(name) &&
	!(/[A-Z]/.test(name) && (isFolder || /\.json$/i.test(name)));

/** Free text can be a key too ("a film / drama clip"); such a key may still not lead out of a folder. */
const climbs = (name: string): boolean =>
	name.startsWith("/") || /(?:^|\/)\.\.(?:\/|$)/.test(name);

/** rea-video writes an id into a name whatever its type is; a number or null cannot hold a separator. */
const isId = (v: unknown): boolean =>
	typeof v === "string" ? isPlainName(v) : typeof v !== "object" || v === null;

/** Lists of ids: the rounds of a survey and its key-frame questions. */
const ID_LISTS = new Set(["rounds", "detail"]);

/**
 * True when every `id`, and every key or list entry rea-video uses as one, is a plain name. `keyed`: the keys here are
 * ids or parts of file names, as in the files of the survey and the moments and in the moments of breakdown.json.
 */
function idsArePlain(value: unknown, keyed: boolean, inIds = false): boolean {
	if (typeof value === "string") return !inIds || isPlainName(value);
	if (typeof value !== "object" || value === null) return true;
	if (Array.isArray(value))
		return value.every((v) => idsArePlain(v, keyed, inIds));
	return Object.entries(value).every(
		([key, v]) =>
			(keyed ? isPlainName(key) : !climbs(key)) &&
			(key !== "id" || isId(v)) &&
			idsArePlain(
				v,
				keyed || key === "moments",
				keyed && ID_LISTS.has(key) && Array.isArray(v),
			),
	);
}

/**
 * Why the 분석 묶음 in `dir` must not be opened, undefined when it may be (or is not there). `parts` limits the check to
 * those files and folders at its top.
 */
export function bundleFault(
	dir: string,
	parts?: readonly string[],
): string | undefined {
	const check = (path: string): string | undefined => {
		const file = join(dir, path);
		const found = lstatSync(file, { throwIfNoEntry: false });
		if (!found) return undefined;
		const name = path || "the folder itself";
		if (path && !isReaName(basename(path), found.isDirectory()))
			return `${name} is not a name rea-video writes`;
		if (found.isSymbolicLink()) return `${name} is a symbolic link`;
		if (found.isDirectory()) {
			for (const child of readdirSync(file)) {
				const fault = check(join(path, child));
				if (fault) return fault;
			}
			return undefined;
		}
		if (!found.isFile()) return `${name} is not an ordinary file`;
		if (!path.endsWith(".json")) return undefined;
		let value: unknown;
		try {
			value = JSON.parse(readFileSync(file, "utf8"));
		} catch {
			// Python reads more than JSON.parse does (NaN), so this may still be a file rea-video would follow
			return `${name} is not JSON that can be checked`;
		}
		return idsArePlain(value, /^(?:survey|moments)\//.test(path))
			? undefined
			: `${name} has an id that is not a plain name`;
	};
	if (!parts) return check("");
	const own = lstatSync(dir, { throwIfNoEntry: false });
	if (own && !own.isDirectory()) return check("");
	for (const part of parts) {
		if (!lstatSync(join(dir, part), { throwIfNoEntry: false })) continue;
		const fault = spelledOnDisk(dir, part)
			? check(part)
			: `${part} is spelled another way on disk`;
		if (fault) return fault;
	}
	return undefined;
}
