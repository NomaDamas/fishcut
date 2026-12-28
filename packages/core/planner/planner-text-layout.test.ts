import { describe, expect, test } from "bun:test";
import { breakLines, layoutText, type Measure } from "./text-layout.ts";

// Every character is 10 px wide; "AV" kerns by -3 px (a pair adjustment on the first glyph, as HarfBuzz does).
const mono: Measure = (t) => {
	const cs = Array.from(t);
	let w = cs.length * 10;
	for (let i = 0; i + 1 < cs.length; i++)
		if (cs[i] === "A" && cs[i + 1] === "V") w -= 3;
	return w;
};

const box = { x: 100, y: 50, maxWidth: 60, lineHeight: 20, letterSpacing: 0 };

describe("line breaks (word-break: keep-all)", () => {
	test("Korean words break only at spaces, never between syllables", () => {
		expect(breakLines("가나다 라마 바사아자", 60, mono, 0)).toEqual([
			"가나다 라마",
			"바사아자",
		]);
	});

	test("a word wider than the box stays whole on its own line (overflow)", () => {
		expect(breakLines("가 나다라마바사아자차 카", 60, mono, 0)).toEqual([
			"가",
			"나다라마바사아자차",
			"카",
		]);
	});

	test("letter spacing counts toward the width (after every character)", () => {
		// "가나 다라" is 50 px; with 3 px spacing it is 65 px and no longer fits in 60.
		expect(breakLines("가나 다라", 60, mono, 0)).toEqual(["가나 다라"]);
		expect(breakLines("가나 다라", 60, mono, 3)).toEqual(["가나", "다라"]);
	});

	test("an explicit newline starts a new line", () => {
		const l = layoutText("가나\n다라", box, mono);
		expect(l.lines).toEqual(["가나", "다라"]);
		expect(l.glyphs.map((g) => [g.index, g.line])).toEqual([
			[0, 0],
			[1, 0],
			[3, 1],
			[4, 1],
		]);
	});
});

describe("glyph positions", () => {
	test("pen x adds letter spacing per character; y steps by line height; spaces are not glyphs", () => {
		const l = layoutText(
			"가나 다라마 바",
			{ ...box, maxWidth: 50, letterSpacing: 2 },
			mono,
		);
		expect(l.lines).toEqual(["가나", "다라마", "바"]);
		expect(l.glyphs.map((g) => [g.text, g.x, g.y])).toEqual([
			["가", 100, 50],
			["나", 112, 50],
			["다", 100, 70],
			["라", 112, 70],
			["마", 124, 70],
			["바", 100, 90],
		]);
	});

	test("source indexes survive the spaces dropped at line breaks", () => {
		const text = "가나 다라마 바";
		const l = layoutText(text, box, mono);
		for (const g of l.glyphs) expect(text[g.index]).toBe(g.text);
	});

	test("kerning between a glyph and the next one moves the next glyph (whole-line shaping, not prefixes)", () => {
		// Measuring the prefix "A" would put V at 10; the line "AV" places V at 10 - 3 = 7.
		const l = layoutText("AV", { ...box, maxWidth: 200 }, mono);
		expect(l.glyphs.map((g) => g.x - box.x)).toEqual([0, 7]);
	});

	test("line widths leave out the hanging trailing space but keep letter spacing", () => {
		const l = layoutText("가나 다라마", { ...box, letterSpacing: 1 }, mono);
		expect(l.lines).toEqual(["가나", "다라마"]);
		expect(l.widths).toEqual([22, 33]);
	});
});
