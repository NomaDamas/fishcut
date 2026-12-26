// The font names of a CapCut text follow the font its entry has (#2712), on fake entries and a fake font finder.
import { describe, expect, test } from "bun:test";
import type { Asset, Props, VideoDocument } from "../document/index.ts";
import type { FontFacts } from "./font-file.ts";
import { textSeed } from "./new-entries.ts";
import {
	type FontLookup,
	lineHeightOf,
	parseContent,
	readText,
} from "./text.ts";
import { fontReadWith, textFontChange, withTextFonts } from "./text-fonts.ts";

const face = (family: string, weight: number, ascent: number): FontFacts => ({
	family,
	weight,
	italic: false,
	unitsPerEm: 1000,
	ascent,
	descent: 0.2,
	lineGap: 0,
	extension: "ttf",
	covers: (cp) => cp < 0x80,
});
const FILES: { [path: string]: FontFacts } = {
	"/fake/A.ttf": face("Fake A", 450, 0.8),
	"/fake/B.ttf": face("Fake B", 700, 1.2),
	// the default font's own names, with a line height that is not quite the one used when no file is known
	"/fake/Default.ttf": face("Pretendard", 700, 0.9934),
};
const fonts: FontLookup = (m, named) => {
	const font =
		FILES[String(m.font_path)] ??
		// what a project keeps: every font by its names
		Object.values(FILES).find(
			(f) =>
				f.family.replace(" ", "") === named?.family &&
				f.weight === named.weight,
		);
	const text = parseContent(m.content)?.text ?? "";
	return font && [...text].every((c) => font.covers(c.codePointAt(0) as number))
		? font
		: undefined;
};
const none: FontLookup = () => undefined;

const entry = (path: string, text = "fake") => ({
	font_path: path,
	line_spacing: 0.1,
	background_style: 1,
	background_color: "#000000",
	background_round_radius: 0.2,
	check_flag: 23,
	content: JSON.stringify({ text, styles: [{ range: [0, 4], size: 6 }] }),
});
/** The asset an import with `lookup` makes of the entry, with `props` set since. */
function asset(path: string, lookup: FontLookup, props: Props = {}): Asset {
	const e = entry(path);
	const read = readText(e, { canvasWidth: 1080, font: lookup(e) });
	if ("refused" in read) throw new Error(read.refused);
	return {
		id: "a",
		kind: "text",
		props: {
			font_family: "Pretendard",
			font_weight: 700,
			...read.props,
			font_file: path,
			...props,
		},
		capcut: { list: "texts", ...e },
	} as unknown as Asset;
}
const after = (a: Asset, lookup = fonts): Props => ({
	...a.props,
	...textFontChange(a, 1080, lookup),
});

describe("textFontChange", () => {
	test("a text read with its font, or whose font is nowhere, needs nothing", () => {
		expect(
			textFontChange(asset("/fake/A.ttf", fonts), 1080, fonts),
		).toBeUndefined();
		expect(
			textFontChange(asset("/fake/A.ttf", none), 1080, none),
		).toBeUndefined();
	});

	test("a text read without its font becomes the one read with it, whichever file the font is", () => {
		for (const path of Object.keys(FILES))
			expect(after(asset(path, none))).toEqual(asset(path, fonts).props);
	});

	test("a line height set by hand keeps the spacing it stood for", () => {
		const spacing = 0.4;
		const set = lineHeightOf(spacing, undefined);
		const now = after(asset("/fake/A.ttf", none, { line_height: set }));
		expect(now.line_height).toBeCloseTo(
			lineHeightOf(spacing, FILES["/fake/A.ttf"]),
			12,
		);
	});

	test("words the font has no glyph for, and back; another file, and back", () => {
		const start = asset("/fake/A.ttf", fonts);
		const said = { ...start, props: after(withProps(start, { text: "가" })) };
		expect(said.props).toMatchObject({
			font_family: "Pretendard",
			font_weight: 700,
		});
		expect(after(withProps(said, { text: "fake" }))).toEqual(start.props);
		const moved = {
			...start,
			props: after(withProps(start, { font_file: "/fake/B.ttf" })),
		};
		expect(moved.props).toMatchObject({
			font_family: "FakeB",
			font_weight: 700,
		});
		expect(after(withProps(moved, { font_file: "/fake/A.ttf" }))).toEqual(
			start.props,
		);
	});

	test("a new text not in a draft yet is read through its seed", () => {
		const seed = textSeed("text", "fake", { font_path: "/fake/A.ttf" });
		const fresh = {
			id: "a",
			kind: "text",
			props: { text: "fake", line_height: lineHeightOf(0.02, undefined) },
			capcut: { list: "texts", new_entry: seed },
		} as unknown as Asset;
		expect(textFontChange(fresh, 1080, fonts)).toMatchObject({
			font_family: "FakeA",
			font_weight: 450,
		});
	});

	test("an emoji sticker and a text of Fishcut's own are not CapCut texts", () => {
		const a = asset("/fake/A.ttf", none);
		for (const capcut of [undefined, { ...a.capcut, list: "stickers" }])
			expect(
				textFontChange({ ...a, capcut } as unknown as Asset, 1080, fonts),
			).toBeUndefined();
	});
});

const withProps = (a: Asset, props: Props): Asset => ({
	...a,
	props: { ...a.props, ...props },
});

test("fontReadWith: names set by hand are no reading of the entry", () => {
	const props = { ...asset("/fake/A.ttf", fonts).props, font_family: "Other" };
	expect(
		fontReadWith(entry("/fake/A.ttf"), props, 1080, fonts),
	).toBeUndefined();
});

test("withTextFonts gives the document itself when every text says its font", () => {
	const doc = (a: Asset) =>
		({ canvas: { width: 1080 }, assets: [a] }) as unknown as VideoDocument;
	const old = doc(asset("/fake/A.ttf", none));
	const now = withTextFonts(old, fonts);
	expect(now).not.toBe(old);
	expect(now.assets[0]?.props.font_family).toBe("FakeA");
	expect(withTextFonts(now, fonts)).toBe(now);
});
