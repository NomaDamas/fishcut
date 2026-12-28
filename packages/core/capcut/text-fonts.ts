// The font a CapCut text is read with, and the document that says so (#2712). A text entry names a font file; the
// document draws by `font_family` and `font_weight`, and its line height counts the font's own (text.ts). In a draft
// project those names always follow the entry's font file as this Mac has it: the import reads them (to-document.ts),
// a batch that changes the words or the file moves them (draft/draft-batch.ts), a project opened again catches up with
// fonts that came or went (`withTextFonts`). A name alone is never a font change CapCut can hold, so the writer asks
// which font the values were read with (`fontReadWith`) instead of taking a new name for an edit. Pure: where font
// files are read from is the caller's (font-files.ts).
import type { Asset, Props, VideoDocument } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { type FontFacts, projectFontFamily } from "./font-file.ts";
import { fontFileProps, type Obj } from "./mapping.ts";
import { entryOf, seedOf } from "./new-entries.ts";
import {
	type FontLookup,
	type FontName,
	parseContent,
	readText,
} from "./text.ts";

/** What a text without its own font file is drawn in: the `text` kind's defaults (kinds/builtin.ts). */
const DEFAULT_FONT: FontName = { family: "Pretendard", weight: 700 };

/** The font names a document has for a text. */
export function fontNameOf(props: Props): FontName {
	return {
		family:
			typeof props.font_family === "string"
				? props.font_family
				: DEFAULT_FONT.family,
		weight:
			typeof props.font_weight === "number"
				? props.font_weight
				: DEFAULT_FONT.weight,
	};
}

const nameOfFacts = (font: FontFacts | undefined): FontName =>
	font
		? { family: projectFontFamily(font), weight: font.weight }
		: DEFAULT_FONT;

export const sameFont = (a: FontName, b: FontName): boolean =>
	a.family === b.family && a.weight === b.weight;

export const isDefaultFont = (name: FontName): boolean =>
	sameFont(name, DEFAULT_FONT);

/** The CapCut entry a text asset was read from, or the one its seed makes; undefined for any other asset. */
function entryOfText(asset: Asset): Obj | undefined {
	if (asset.kind !== "text" || asset.capcut?.list !== "texts") return undefined;
	const seed = seedOf(asset);
	if (seed) return entryOf(seed);
	const { list: _list, ...entry } = asset.capcut;
	return entry;
}

/** The entry as a font finder reads it with the words and the font file the document has now. */
function entryNow(entry: Obj, props: Props): { entry: Obj; moved: boolean } {
	const file = props.font_file;
	const moved =
		typeof file === "string" && file !== fontFileProps(entry).font_file;
	const words =
		typeof props.text === "string" &&
		props.text !== parseContent(entry.content)?.text;
	if (!moved && !words) return { entry, moved };
	return {
		entry: {
			...entry,
			...(moved ? { font_path: file, font_resource_id: "" } : {}),
			...(words
				? { content: JSON.stringify({ text: props.text, styles: [] }) }
				: {}),
		},
		moved,
	};
}

/** The font of the entry as the document has it now; undefined = the default font draws it. */
function fontNow(
	entry: Obj,
	props: Props,
	fonts: FontLookup,
	named = fontNameOf(props),
): FontFacts | undefined {
	const now = entryNow(entry, props);
	return fonts(now.entry, now.moved ? undefined : named);
}

/**
 * The font names a CapCut text comes to when it was called `named` before its words or its font file changed; undefined
 * for any other asset. A text with other names than these got them by hand.
 */
export function textFontName(
	asset: Asset,
	named: FontName,
	fonts: FontLookup,
): FontName | undefined {
	const entry = entryOfText(asset);
	return entry && nameOfFacts(fontNow(entry, asset.props, fonts, named));
}

/**
 * The font the values in `props` were read with: the one of `entry` as it was read, of the entry with the words and the
 * font file set since, or one in between that the project keeps, whichever has the document's font names. `font` is
 * undefined for the default font. Undefined when none has them: the names were set by hand.
 */
export function fontReadWith(
	entry: Obj,
	props: Props,
	canvasWidth: number,
	fonts: FontLookup,
): { readonly font: FontFacts | undefined } | undefined {
	const named = fontNameOf(props);
	const fits = [
		fonts(entry, named),
		fontNow(entry, props, fonts),
		undefined,
		// an entry that names no file: only what the names themselves lead to
		fonts({}, named),
	].filter((font) => sameFont(nameOfFacts(font), named));
	// the default font's name is also the name of its own file: the line height tells which one the value counts
	const exact = fits.findIndex((font) => {
		const read = readText(entry, { canvasWidth, font });
		return !("refused" in read) && read.props.line_height === props.line_height;
	});
	return fits.length === 0 ? undefined : { font: fits[Math.max(0, exact)] };
}

/**
 * The props that make a CapCut text say the font its entry has on this Mac now, or undefined when it does. The values
 * that count the font's own line height keep what they mean in the draft: its `line_spacing` and box corners stay.
 */
export function textFontChange(
	asset: Asset,
	canvasWidth: number,
	fonts: FontLookup,
): { readonly [k: string]: Json } | undefined {
	const entry = entryOfText(asset);
	if (!entry) return undefined;
	const { props } = asset;
	const font = fontNow(entry, props, fonts);
	const was = fontReadWith(entry, props, canvasWidth, fonts);
	if (was && was.font === font) return undefined;
	const name = nameOfFacts(font);
	const before = readText(entry, { canvasWidth, font: was?.font });
	const after = readText(entry, { canvasWidth, font });
	if ("refused" in before || "refused" in after) return undefined;
	const change: { [k: string]: Json } = {};
	const named = fontNameOf(props);
	if (name.family !== named.family) change.font_family = name.family;
	if (name.weight !== named.weight) change.font_weight = name.weight;
	const has = props.line_height;
	const had = before.props.line_height as number;
	const have = after.props.line_height as number;
	if (typeof has === "number" && had !== have)
		change.line_height = has === had ? have : has + have - had;
	if (
		after.props.background_radius !== undefined &&
		props.background_radius === before.props.background_radius &&
		after.props.background_radius !== props.background_radius
	)
		change.background_radius = after.props.background_radius;
	return Object.keys(change).length > 0 ? change : undefined;
}

/** The document with every CapCut text saying the font its entry has on this Mac now; `doc` itself when all do. */
export function withTextFonts(
	doc: VideoDocument,
	fonts: FontLookup,
): VideoDocument {
	let changed = false;
	const assets = doc.assets.map((asset) => {
		const change = textFontChange(asset, doc.canvas.width, fonts);
		if (!change) return asset;
		changed = true;
		return { ...asset, props: { ...asset.props, ...change } };
	});
	return changed ? { ...doc, assets } : doc;
}
