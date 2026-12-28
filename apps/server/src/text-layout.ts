// The layout table and fonts a page plans and draws text with. The page does not load the HarfBuzz WASM shaper:
// the daemon plans every frame with the export path's recording layouter (`export/render.ts` textTable, fonts
// from the project's `fonts/` then `packages/core/library/fonts`, `export/fonts.ts`) and hands the recorded blocks to the
// page, which plans with `tableLayouter(table)`. The page loads the same font files under the requested weights,
// so preview and export lay out and draw text alike.
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import type { VideoDocument } from "@fishcut/core/document";
import {
	Planner,
	type TextTable,
	textLayoutInputs,
} from "@fishcut/core/planner";
import { fontDirs, pickFont, scanFonts } from "./export/fonts.ts";
import { textTable } from "./export/render.ts";

export interface PageFont {
	family: string;
	/** The weight the document asks for; the page registers the picked file under it. */
	weight: number;
	/** Absolute path of the picked file (daemon side only). */
	file: string;
	version: string;
}

export interface PageText {
	table: TextTable;
	fonts: PageFont[];
}

interface LayoutCache {
	doc: VideoDocument;
	inputs: object[];
	result: PageText;
}

const cache = new WeakMap<{ readonly dir: string }, LayoutCache>();

/** A replaced or overwritten font invalidates a table even when its name and weight stay the same. */
export function fontVersion(file: string): string {
	try {
		const st = statSync(file, { bigint: true });
		return createHash("sha256")
			.update(
				[file, st.dev, st.ino, st.size, st.ctimeNs, st.mtimeNs].join("\0"),
			)
			.digest("hex");
	} catch {
		// An unreadable unused font must not prevent other families from being measured.
		return "";
	}
}

const same = <T>(a: readonly T[], b: readonly T[]) =>
	a.length === b.length && a.every((value, index) => value === b[index]);

export function pageText(
	project: { readonly dir: string },
	doc: VideoDocument,
): PageText {
	const previous = cache.get(project);
	const inputs =
		previous?.doc === doc ? previous.inputs : textLayoutInputs(doc);
	const dirs = fontDirs(project.dir);
	const available = inputs.length ? scanFonts(dirs) : [];
	if (
		previous &&
		same(inputs, previous.inputs) &&
		previous.result.fonts.every(
			({ family, weight, file, version }) =>
				version !== "" &&
				pickFont(available, family, weight)?.file === file &&
				fontVersion(file) === version,
		)
	) {
		previous.doc = doc;
		return previous.result;
	}
	// Snapshot before shaping: a replacement during the full pass cannot stamp old metrics as current.
	const versions = new Map(
		available.map(({ file }) => [file, fontVersion(file)]),
	);
	let result: PageText = { table: {}, fonts: [] };
	if (inputs.length) {
		const frames = Array.from({ length: new Planner(doc).frames }, (_, k) => k);
		const { table, fonts } = textTable(doc, dirs, frames);
		result = {
			table,
			fonts: fonts.map((f) => ({ ...f, version: versions.get(f.file) ?? "" })),
		};
	}
	cache.set(project, {
		doc,
		inputs,
		result,
	});
	return result;
}

/** URL of a page font (the route resolves family + weight again; no file path leaves the daemon). */
export function pageFontPath(projectId: string, f: PageFont): string {
	return `/api/projects/${encodeURIComponent(projectId)}/fonts/${encodeURIComponent(f.family)}/${f.weight}`;
}
