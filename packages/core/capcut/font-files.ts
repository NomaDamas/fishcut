// Where the fonts of a CapCut draft come from (goal capcut-render row 10). A text entry names its font by a file path
// (CapCut's app bundle, the app container's `Library/Fonts`, the cache) and, for downloaded fonts, a `font_resource_id`.
// Fonts are read only from this Mac's CapCut folders and the system font folders (`FISHCUT_CAPCUT_CACHE_ROOTS` replaces
// the CapCut ones, for tests), never from a path the draft invents; a file must be a plain sfnt font. The importer copies
// the fonts the document uses into the project's `fonts/` folder (the export reads them from there), named
// `<Family>-<Style>.<ttf|otf>`; CapCut's cache fonts are copied only into that user's own project, never into the
// repository or an output bundle. Node only (the daemon and the CLI).
import {
	constants,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import {
	type FontFacts,
	projectFontFamily,
	projectFontName,
	readFontFacts,
	styleWordOf,
} from "./font-file.ts";
import { defaultCacheRoots } from "./lut-files.ts";
import { type FontLookup, type FontName, parseContent } from "./text.ts";

const MAX_FONT_BYTES = 40 * 1024 * 1024;

function systemFontDirs(): string[] {
	return [
		"/Library/Fonts",
		"/System/Library/Fonts",
		join(homedir(), "Library/Fonts"),
	];
}

const real = (p: string): string | undefined => {
	try {
		return realpathSync(p);
	} catch {
		return undefined;
	}
};

const under = (file: string, dirs: readonly string[]) =>
	dirs.some((d) => {
		const r = real(d);
		return r !== undefined && (file === r || file.startsWith(r + sep));
	});

/** The file the font path of an entry means on this Mac: the path itself, or the same place under a CapCut root. */
function candidates(path: string, roots: readonly string[]): string[] {
	const out = [path];
	const marks: [string, string][] = [
		[".app/Contents/", "Contents"],
		["/Library/Fonts/", "Fonts"],
		["/User Data/", "User Data"],
	];
	for (const [marker, last] of marks) {
		const at = path.indexOf(marker);
		if (at < 0) continue;
		const rest = path.slice(at + marker.length);
		for (const root of roots) {
			const clean = root.replace(/\/+$/, "");
			if (clean.slice(clean.lastIndexOf("/") + 1) === last)
				out.push(`${clean}/${rest}`);
		}
	}
	return out;
}

function cachedFontById(
	id: string,
	roots: readonly string[],
): string | undefined {
	if (!/^[0-9A-Za-z_-]+$/.test(id)) return undefined;
	for (const root of roots) {
		const dir = join(root, "Cache/effect", id);
		if (!existsSync(dir)) continue;
		const found = readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter((e) => e.isFile() && /\.(ttf|otf)$/i.test(e.name))
			.map((e) => join(e.parentPath, e.name))
			.sort()[0];
		if (found) return found;
	}
	return undefined;
}

export interface FontResolution {
	/** The font file on this Mac. */
	readonly file: string;
	readonly facts: FontFacts;
}

export interface Fonts {
	/** For `draftToDocument` / `documentToDraft`. */
	readonly lookup: FontLookup;
	/** Where the font of a text entry is, or undefined (the text then draws in the default font). */
	resolve(entry: { [k: string]: unknown }): FontResolution | undefined;
	/**
	 * Copies every font that `lookup` found into `<project>/fonts/`. A file that is already there stays; with `replace`
	 * (a draft project, whose fonts are all the draft's) one of another size is an older font of that name and goes.
	 */
	copyInto(projectDir: string, o?: { readonly replace?: boolean }): string[];
}

/** What a file said when it was read, for as long as it is the same file: one font serves many texts and many edits. */
const factsRead = new Map<
	string,
	{ readonly stamp: string; readonly facts: FontFacts | undefined }
>();

/** The facts of a font file, or undefined when it is not a plain font of a sane size. */
function factsOf(file: string): FontFacts | undefined {
	try {
		const st = statSync(file);
		if (!st.isFile() || st.size > MAX_FONT_BYTES) return undefined;
		const stamp = `${st.size}-${st.mtimeMs}`;
		const known = factsRead.get(file);
		if (known?.stamp === stamp) return known.facts;
		const facts = readFontFacts(readFileSync(file));
		factsRead.set(file, { stamp, facts });
		return facts;
	} catch {
		return undefined;
	}
}

/** The font `projectDir` keeps under a document's font names (a copy `copyInto` made), or undefined. */
function keptFont(projectDir: string, named: FontName): FontFacts | undefined {
	// the names come from a document: only what projectFontName writes is a file name
	if (!/^[A-Za-z0-9_]+$/.test(named.family)) return undefined;
	for (const extension of ["ttf", "otf"]) {
		const file = `${named.family}-${styleWordOf(named.weight)}.${extension}`;
		const facts = factsOf(join(projectDir, "fonts", file));
		if (facts && projectFontFamily(facts) === named.family) return facts;
	}
	return undefined;
}

const sizeOf = (file: string): number | undefined =>
	existsSync(file) ? statSync(file).size : undefined;

/**
 * The font finder, with the roots that decide where fonts may be read from. `projectDir`: a draft project, whose
 * `fonts/` answers for a text whose file is gone from this Mac (CapCut emptied its cache), so it stays drawn as it was.
 */
export function capcutFonts(
	roots: readonly string[] = defaultCacheRoots(),
	projectDir?: string,
): Fonts {
	const allowed = [...roots, ...systemFontDirs()];
	const used = new Map<string, FontResolution>();
	const read = (file: string): FontResolution | undefined => {
		const r = real(file);
		if (r === undefined || !under(r, allowed)) return undefined;
		const facts = factsOf(r);
		return facts && { file: r, facts };
	};
	const resolve: Fonts["resolve"] = (m) => {
		const first = (path: string | undefined): FontResolution | undefined => {
			for (const c of path ? candidates(path, roots) : []) {
				const got = read(c);
				if (got) return got;
			}
			return undefined;
		};
		const id = typeof m.font_resource_id === "string" ? m.font_resource_id : "";
		return (
			first(typeof m.font_path === "string" ? m.font_path : undefined) ??
			first(id === "" ? undefined : cachedFontById(id, roots))
		);
	};
	return {
		resolve,
		lookup: (m, named) => {
			const got = resolve(m);
			const facts =
				got?.facts ??
				(named && projectDir !== undefined
					? keptFont(projectDir, named)
					: undefined);
			if (!facts) return undefined;
			// a font without a glyph for the words would lay the missing ones out at zero width; CapCut falls back
			// to a system font there, Fishcut to its default font for the whole text
			const text = parseContent(m.content)?.text ?? "";
			for (const ch of text)
				if (!facts.covers(ch.codePointAt(0) as number)) return undefined;
			if (got) used.set(projectFontName(facts), got);
			return facts;
		},
		copyInto(dir, o = {}) {
			const copied: string[] = [];
			for (const [name, got] of used) {
				const dest = join(dir, "fonts", name);
				const size = sizeOf(dest);
				if (size !== undefined && !(o.replace && size !== sizeOf(got.file)))
					continue;
				mkdirSync(join(dir, "fonts"), { recursive: true });
				// beside it first: nothing reads half a font. A clone where the disk can (APFS): no second copy of the bytes
				const part = `${dest}.${process.pid}.part`;
				copyFileSync(got.file, part, constants.COPYFILE_FICLONE);
				renameSync(part, dest);
				copied.push(name);
			}
			return copied;
		},
	};
}
