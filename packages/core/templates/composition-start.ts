// Starting a frame's HyperFrames composition in a project (node only, not part of the browser bundle): the frame's
// starter folder (packages/core/templates/compositions/<frame>, `Frame.composition.starter`) is copied with the
// Pretendard fonts the export also reads (LIBRARY_FONTS, packages/core/library) and the GSAP file the pinned HyperFrames ships (the caller finds it: `pinnedGsap` in
// providers/visual/hyperframes.ts), and the
// {{TITLE}} / {{ID}} marks of the starter are filled. The daemon's `composition.start` job calls this in its worker;
// the clip is made later by `composition.render` (apps/server/README.md "HyperFrames 컴포지션").
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { PROGRAM_ROOT } from "../program-root.ts";
import type { Frame } from "./catalog.ts";

/** The Pretendard files the starters' @font-face rules name (assets/fonts/). */
export const STARTER_FONTS = [
	"Pretendard-Regular.otf",
	"Pretendard-SemiBold.otf",
	"Pretendard-ExtraBold.otf",
] as const;

/** Absolute starter folder of a frame with a composition. */
export function starterDir(frame: Frame): string {
	if (!frame.composition)
		throw new Error(`frame "${frame.id}" has no composition`);
	return resolve(PROGRAM_ROOT, frame.composition.starter);
}

function listFiles(root: string, dir = root): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir).sort()) {
		const path = join(dir, name);
		const st = statSync(path);
		if (st.isDirectory()) out.push(...listFiles(root, path));
		else if (st.isFile()) out.push(relative(root, path));
	}
	return out;
}

const escapeHtml = (s: string) =>
	s
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");

/** A JSON string's inside (the marks sit inside quotes in the starters' JSON files). */
const escapeJson = (s: string) => JSON.stringify(s).slice(1, -1);

export interface StartedComposition {
	/** Files written, relative to `dest`. */
	readonly files: readonly string[];
	readonly gsap: string;
}

/**
 * Copies the frame's starter into `dest` (which must not exist yet), adds assets/fonts/ and
 * assets/vendor/gsap.min.js, and fills {{TITLE}} (the video title) and {{ID}} (a folder-safe id) in the .html and
 * .json files. Throws before writing anything when a source is missing.
 */
export function startComposition(o: {
	frame: Frame;
	dest: string;
	title: string;
	id: string;
	fontsDir: string;
	gsapFile: string;
}): StartedComposition {
	const src = starterDir(o.frame);
	if (!existsSync(src))
		throw new Error(`the starter of frame "${o.frame.id}" is missing (${src})`);
	if (existsSync(o.dest)) throw new Error(`${o.dest} already exists`);
	const fonts = STARTER_FONTS.map((f) => join(o.fontsDir, f));
	const missing = fonts.filter((f) => !existsSync(f));
	if (missing.length > 0)
		throw new Error(`fonts missing: ${missing.join(", ")}`);
	if (!existsSync(o.gsapFile))
		throw new Error(`GSAP file missing: ${o.gsapFile}`);
	const files: string[] = [];
	for (const rel of listFiles(src)) {
		const to = join(o.dest, rel);
		mkdirSync(dirname(to), { recursive: true });
		if (rel.endsWith(".html") || rel.endsWith(".json")) {
			const esc = rel.endsWith(".html") ? escapeHtml : escapeJson;
			const text = readFileSync(join(src, rel), "utf8")
				.replaceAll("{{TITLE}}", esc(o.title))
				.replaceAll("{{ID}}", esc(o.id));
			writeFileSync(to, text);
		} else copyFileSync(join(src, rel), to);
		files.push(rel);
	}
	mkdirSync(join(o.dest, "assets/fonts"), { recursive: true });
	for (const f of fonts) {
		const rel = join("assets/fonts", f.slice(f.lastIndexOf("/") + 1));
		copyFileSync(f, join(o.dest, rel));
		files.push(rel);
	}
	mkdirSync(join(o.dest, "assets/vendor"), { recursive: true });
	copyFileSync(o.gsapFile, join(o.dest, "assets/vendor/gsap.min.js"));
	files.push("assets/vendor/gsap.min.js");
	return { files: files.sort(), gsap: o.gsapFile };
}

/**
 * A reference HyperFrames composition as the current document uses it (the HyperFrames frames, row 13, and opening a reference project,
 * row 17): the subtitles and the sound are the document's, so the composition's own caption groups
 * (`window.TL.captions` in data/timeline.js) are emptied and its `<audio id="mix">` is dropped; a root without
 * `data-fps` gets `fps` (the reference passed `-f 60` on the command line for product-stage). Edits the folder in place and
 * returns the `src` of the dropped mix, if there was one (relative to the folder).
 */
export function fitReferenceComposition(
	dir: string,
	entry: string,
	fps: number,
): string | null {
	const timeline = join(dir, "data/timeline.js");
	if (existsSync(timeline)) {
		const text = readFileSync(timeline, "utf8");
		const start = text.indexOf("{");
		const end = text.lastIndexOf("}");
		const tl = JSON.parse(text.slice(start, end + 1)) as {
			captions?: { lines?: unknown[] };
		};
		if (tl.captions) {
			tl.captions = { ...tl.captions, lines: [] };
			writeFileSync(
				timeline,
				`${text.slice(0, start)}${JSON.stringify(tl)}${text.slice(end + 1)}`,
			);
		}
	}
	const file = join(dir, entry);
	const before = readFileSync(file, "utf8");
	const mix = referenceMixSource(before);
	let html = before.replace(
		/[ \t]*<audio\b[^>]*\bid="mix"[^>]*>\s*<\/audio>\n?/g,
		"",
	);
	if (fps !== 30 && !/data-composition-id="[^"]*"[^>]*data-fps=/.test(html))
		html = html.replace(
			/(<[^>]*\bdata-composition-id="[^"]*")/,
			`$1 data-fps="${fps}"`,
		);
	writeFileSync(file, html);
	return mix;
}

/** The `src` of a reference composition's `<audio id="mix">` (its narration, music and effects in one file), if any. */
export function referenceMixSource(html: string): string | null {
	const tag = /<audio\b[^>]*\bid="mix"[^>]*>/.exec(html)?.[0];
	return tag ? (/\bsrc="([^"]+)"/.exec(tag)?.[1] ?? null) : null;
}
