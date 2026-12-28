// styledEntry: a text entry's look in CapCut's units (all values plainly fake). It edits no draft; the CLI reads
// the core values of the result and sends them as text.set_style (#1370).
import { describe, expect, test } from "bun:test";
import { entryOf, textSeed } from "./new-entries.ts";
import { parseContent, readText } from "./text.ts";
import { styledEntry, TextStyleError } from "./text-edit.ts";

const base = entryOf(textSeed("text", "Fake words"));
// biome-ignore lint/suspicious/noExplicitAny: the test reads whatever the parsed style range holds
type Style = Record<string, any>;
const stylesOf = (m: Record<string, unknown>) =>
	(parseContent(m.content) as unknown as { styles: Style[] }).styles;

describe("styledEntry", () => {
	test("size and colour reach the entry and every style range, and read back", () => {
		const m = styledEntry(base, { size: 20, color: "#FF0000" });
		expect(m.font_size).toBe(20);
		expect(m.text_color).toBe("#ff0000");
		expect(stylesOf(m)[0]?.size).toBe(20);
		expect(stylesOf(m)[0]?.fill.content.solid.color).toEqual([1, 0, 0]);
		const read = readText(m, { canvasWidth: 1080, font: undefined });
		if ("refused" in read) throw new Error(read.refused);
		expect(read.props.color).toBe("#FF0000");
	});

	test("outline, box and shadow switch their check_flag bits and none removes them", () => {
		const on = styledEntry(base, {
			outlineColor: "#000000",
			outlineWidth: 0.08,
			background: "#112233",
			shadow: "#000000",
		});
		expect(on.check_flag).toBe(7 + 8 + 16 + 32);
		expect(on.background_style).toBe(1);
		expect(on.has_shadow).toBe(true);
		const off = styledEntry(on, {
			outlineColor: "none",
			background: "none",
			shadow: "none",
		});
		expect(off.check_flag).toBe(7);
		expect(off.background_style).toBe(0);
		expect(off.has_shadow).toBe(false);
	});

	test("align, italic, underline, spacing", () => {
		const m = styledEntry(base, {
			align: "left",
			italic: true,
			underline: true,
			letterSpacing: 0.1,
			lineSpacing: 0.3,
		});
		expect(m.alignment).toBe(0);
		expect(m.italic_degree).toBe(10);
		expect(m.underline).toBe(true);
		expect(m.letter_spacing).toBe(0.1);
		expect(m.line_spacing).toBe(0.3);
	});

	test("the input is not changed; fields that are not set stay", () => {
		const before = JSON.stringify(base);
		const m = styledEntry(base, { align: "right" });
		expect(JSON.stringify(base)).toBe(before);
		expect(m.alignment).toBe(2);
		expect(JSON.stringify({ ...m, alignment: base.alignment })).toBe(before);
	});

	test("the seed's float size keeps its spelling through a style change (#1716)", () => {
		expect(base.content).toContain('"size": 15.0');
		expect(styledEntry(base, { color: "#FF0000" }).content).toContain(
			'"size": 15.0',
		);
		expect(styledEntry(base, { size: 20 }).content).toContain('"size": 20.0');
	});

	// #1716 (ea131bee0): untouched numeric tokens retain the spelling CapCut originally serialized.
	test("every generated size lexeme survives a colour-only edit", () => {
		for (let size = 1; size < 35; size += 3) {
			for (const suffix of [".0", ".00", "e0"]) {
				const token = `${size}${suffix}`;
				const input = {
					...base,
					content: String(base.content).replace(
						'"size": 15.0',
						`"size": ${token}`,
					),
				};
				const output = styledEntry(input, { color: "#123456" });
				expect(output.content).toContain(`"size": ${token}`);
				expect(stylesOf(output)[0]?.size).toBe(size);
			}
		}
	});

	test("bad input is refused", () => {
		expect(() => styledEntry(base, {})).toThrow(/at least one/);
		expect(() => styledEntry(base, { size: 0 })).toThrow(TextStyleError);
		expect(() => styledEntry(base, { color: "red" })).toThrow(/#RRGGBB/);
		expect(() => styledEntry({ ...base, content: "{" }, { size: 5 })).toThrow(
			/not readable/,
		);
	});
});
