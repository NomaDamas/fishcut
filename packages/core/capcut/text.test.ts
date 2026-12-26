// The text rules (text.ts) on plainly fake materials with CapCut's default numbers.
import { describe, expect, test } from "bun:test";
import type { Json } from "../kernel/index.ts";
import type { FontFacts } from "./font-file.ts";
import {
	alphaOfByte,
	emPx,
	lineHeightOf,
	lineSpacingOf,
	parseContent,
	pyJson,
	readText,
	runsOf,
	TEXT_RULES,
	writeText,
} from "./text.ts";

type Obj = { [k: string]: Json };

const FONT: FontFacts = {
	family: "Fake Sans",
	weight: 900,
	italic: false,
	unitsPerEm: 1000,
	ascent: 0.95,
	descent: 0.24,
	lineGap: 0,
	extension: "otf",
	covers: () => true,
};

function material(over: Obj = {}, styleOver: Obj = {}): Obj {
	const content = JSON.stringify({
		text: "Fake words",
		styles: [
			{
				fill: {
					content: { solid: { color: [1, 1, 1] }, render_type: "solid" },
				},
				range: [0, 10],
				size: 13,
				font: { path: "/fake/Fake-Black.otf", id: "" },
				...styleOver,
			},
		],
	});
	return {
		type: "text",
		content,
		font_size: 13,
		text_color: "#ffffff",
		alignment: 1,
		letter_spacing: 0,
		line_spacing: 0.02,
		line_max_width: 0.82,
		fixed_width: -1,
		check_flag: 7,
		background_style: 0,
		text_alpha: 1,
		global_alpha: 1,
		border_width: 0.08,
		has_shadow: false,
		...over,
	};
}

const portrait = { canvasWidth: 1080, font: FONT };

describe("text size", () => {
	test("size 20 on 1080 wide is the measured 104.7 px em within 2%", () => {
		expect(emPx(20, 1080)).toBeGreaterThan(104.7 * 0.98);
		expect(emPx(20, 1080)).toBeLessThan(104.7 * 1.02);
	});
	test("landscape 1920: size 7 is the measured 67.4 px em within 2%", () => {
		expect(emPx(7, 1920)).toBeGreaterThan(67.4 * 0.98);
		expect(emPx(7, 1920)).toBeLessThan(67.4 * 1.02);
	});
	test("the line pitch of line_spacing 0.32 on a 1.19 em font is the measured 1.58 em within 3%", () => {
		const lh = lineHeightOf(0.32, { ...FONT, ascent: 0.95, descent: 0.243 });
		expect(lh).toBeGreaterThan(1.58 * 0.97);
		expect(lh).toBeLessThan(1.58 * 1.03);
	});
	test("lineSpacingOf inverts lineHeightOf", () => {
		expect(lineSpacingOf(lineHeightOf(0.32, FONT), FONT)).toBeCloseTo(0.32, 9);
	});
});

describe("readText", () => {
	test("the words, size, colour, alignment and font of a plain text", () => {
		const r = readText(material(), portrait);
		if ("refused" in r) throw new Error(r.refused);
		expect(r.props.text).toBe("Fake words");
		expect(r.props.font_size).toBeCloseTo(emPx(13, 1080), 9);
		expect(r.props.color).toBe("#FFFFFF");
		expect(r.props.align).toBe("center");
		expect(r.props.font_family).toBe("FakeSans");
		expect(r.props.font_weight).toBe(900);
		expect(r.props.max_width).toBe(TEXT_RULES.wrapWidth);
		expect(r.props.stroke_width).toBeUndefined();
		expect(r.props.background).toBeUndefined();
		expect(r.notes).toEqual([]);
	});

	test("without a font file there is no family and the default line height", () => {
		const r = readText(material(), { canvasWidth: 1080, font: undefined });
		if ("refused" in r) throw new Error(r.refused);
		expect(r.props.font_family).toBeUndefined();
		expect(r.props.line_height).toBeCloseTo(
			TEXT_RULES.naturalLineHeight + TEXT_RULES.lineSpacingGain * 0.02,
			9,
		);
	});

	test("check_flag bits switch the outline, the box and the shadow on", () => {
		const stroke = {
			strokes: [
				{
					width: 0.08,
					mode: 0,
					content: { solid: { color: [0, 0, 0] }, render_type: "solid" },
				},
			],
		};
		const off = readText(material({}, stroke), portrait);
		if ("refused" in off) throw new Error(off.refused);
		expect(off.props.stroke_width).toBeUndefined();
		const on = readText(
			material(
				{
					check_flag: 7 + 8 + 16 + 32,
					has_shadow: true,
					shadow_color: "#112233",
					shadow_alpha: 0.5,
					background_style: 1,
					background_color: "#000000",
					background_alpha: 1,
					background_width: 0.14,
					background_height: 0.14,
					background_round_radius: 0.04,
				},
				stroke,
			),
			portrait,
		);
		if ("refused" in on) throw new Error(on.refused);
		const em = emPx(13, 1080);
		expect(on.props.stroke_color).toBe("#000000");
		expect(on.props.stroke_width).toBeCloseTo(
			0.08 * TEXT_RULES.strokeEmPerUnit * em,
			9,
		);
		expect(on.props.background).toBe("#000000");
		expect(on.props.background_pad_x).toBeCloseTo(0.41 * em, 0);
		expect(on.props.background_radius).toBeGreaterThan(0);
		expect(on.props.shadow_color).toBe("#11223380");
		expect(on.props.shadow_angle).toBe(-45);
	});

	test("what the core cannot draw is noted, and the first style range is drawn", () => {
		const m = material({
			typesetting: 1,
			text_curve: { a: 1 },
			check_flag: 7 + 64,
			fixed_width: 400,
		});
		const content = JSON.parse(m.content as string) as {
			styles: Obj[];
		};
		content.styles.push({ range: [4, 10], size: 20 });
		m.content = JSON.stringify(content);
		const r = readText(m, portrait);
		if ("refused" in r) throw new Error(r.refused);
		expect(r.notes.join("|")).toContain("style ranges that differ");
		expect(r.notes.join("|")).toContain("vertical typesetting");
		expect(r.notes.join("|")).toContain("glow");
		expect(r.notes.join("|")).toContain("path");
		expect(r.notes.join("|")).toContain("fixed text box");
	});

	test("an unreadable content is refused", () => {
		expect("refused" in readText({ content: "not json" }, portrait)).toBe(true);
	});

	test("runsOf reads the style ranges", () => {
		const c = parseContent(material().content);
		expect(runsOf(c as { styles: Obj[] })[0]).toMatchObject({
			start: 0,
			end: 10,
			size: 13,
			color: "#FFFFFF",
		});
	});
});

describe("writeText", () => {
	const base = (m: Obj) => {
		const r = readText(m, portrait);
		if ("refused" in r) throw new Error(r.refused);
		return r.props;
	};

	test("unchanged props give back the very same material", () => {
		const m = material();
		const w = writeText(m, base(m), { ...base(m) }, portrait);
		expect(w.material).toBe(m);
		expect(w.unsupported).toEqual([]);
	});

	test("a new size and colour reach the material and every style range", () => {
		const m = material();
		const props = { ...base(m), font_size: emPx(20, 1080), color: "#FF0000" };
		const w = writeText(m, base(m), props, portrait);
		expect(w.material.font_size).toBeCloseTo(20, 9);
		expect(w.material.text_color).toBe("#ff0000");
		const c = JSON.parse(w.material.content as string);
		expect(c.styles[0].size).toBeCloseTo(20, 9);
		expect(c.styles[0].fill.content.solid.color).toEqual([1, 0, 0]);
		expect(c.text).toBe("Fake words");
		// reading the written material gives the new props back
		const back = readText(w.material, portrait);
		if ("refused" in back) throw new Error(back.refused);
		expect(back.props.font_size).toBeCloseTo(emPx(20, 1080), 6);
		expect(back.props.color).toBe("#FF0000");
	});

	test("an outline, a box and a shadow turn their check_flag bits on and read back", () => {
		const m = material();
		const em = emPx(13, 1080);
		const props = {
			...base(m),
			stroke_color: "#000000",
			stroke_width: 0.08 * TEXT_RULES.strokeEmPerUnit * em,
			background: "#112233",
			background_pad_x: 0.41 * em,
			background_pad_y: 0.41 * em,
			shadow_color: "#000000",
			shadow_distance: 0.06 * em,
			shadow_blur: 0.08 * em,
			shadow_angle: -45,
		};
		const w = writeText(m, base(m), props, portrait);
		expect(w.unsupported).toEqual([]);
		expect(w.material.check_flag).toBe(7 + 8 + 16 + 32);
		const back = readText(w.material, portrait);
		if ("refused" in back) throw new Error(back.refused);
		expect(back.props.stroke_width).toBeCloseTo(props.stroke_width, 6);
		expect(back.props.background).toBe("#112233");
		expect(back.props.shadow_distance).toBeCloseTo(0.06 * em, 6);
	});

	test("a font or wrap change is reported, not written", () => {
		const m = material();
		const w = writeText(
			m,
			base(m),
			{ ...base(m), font_family: "Other" },
			portrait,
		);
		expect(w.unsupported.join()).toContain("font");
	});
});

describe("writing a colour or an off switch is read back as written", () => {
	const base = (m: Obj) => {
		const r = readText(m, portrait);
		if ("refused" in r) throw new Error(r.refused);
		return r.props;
	};

	// #1306 (3b1f011c4): changing colour preserves the imported opacity and respects the material's ceiling.
	test("new colours round-trip at generated material alpha values and refuse opacity above that limit", () => {
		for (let byte = 16; byte <= 240; byte += 16) {
			const m = material({ global_alpha: byte / 255 });
			const props = base(m);
			const color = `#EE3311${byte.toString(16).padStart(2, "0").toUpperCase()}`;
			const changed = writeText(m, props, { ...props, color }, portrait);
			expect(changed.unsupported).toEqual([]);
			expect(base(changed.material).color).toBe(color);
			expect(
				writeText(m, props, { ...props, color: "#EE3311" }, portrait)
					.unsupported,
			).toContain("color");
		}
	});

	test("a new colour keeps the opacity the 조각 shows when global_alpha is not 1", () => {
		const m = material({ global_alpha: 0.5 });
		const props = base(m);
		expect(props.color).toBe("#FFFFFF80");
		const w = writeText(m, props, { ...props, color: "#FF000080" }, portrait);
		expect(w.unsupported).toEqual([]);
		expect(w.material.text_alpha).toBeCloseTo(1, 6);
		expect(base(w.material).color).toBe("#FF000080");
	});

	test("a wanted opacity above what global_alpha allows is refused, not written wrong", () => {
		const m = material({ global_alpha: 0.5 });
		const props = base(m);
		const w = writeText(m, props, { ...props, color: "#FF0000" }, portrait);
		expect(w.unsupported).toContain("color");
	});

	// #1306 (3b1f011c4): independently toggling emphasis must update the stored style range as well as the visible result.
	test("every combination of italic and underline can be cleared independently", () => {
		for (let before = 0; before < 4; before++) {
			const m = material(
				{},
				{ italic: Boolean(before & 1), underline: Boolean(before & 2) },
			);
			const props = base(m);
			for (let after = 0; after < 4; after++) {
				const next = { ...props };
				if (after & 1) next.italic = true;
				else delete next.italic;
				if (after & 2) next.underline = true;
				else delete next.underline;
				const w = writeText(m, props, next, portrait);
				expect(w.unsupported).toEqual([]);
				const back = base(w.material);
				expect(Boolean(back.italic)).toBe(Boolean(after & 1));
				expect(Boolean(back.underline)).toBe(Boolean(after & 2));
			}
		}
	});

	test("italic and underline set in a style range turn off in the range too", () => {
		const m = material({}, { italic: true, underline: true });
		const props = base(m);
		expect(props.italic).toBe(true);
		expect(props.underline).toBe(true);
		const { italic: _i, underline: _u, ...rest } = props;
		const w = writeText(m, props, rest, portrait);
		expect(w.unsupported).toEqual([]);
		const back = base(w.material);
		expect(back.italic).toBeUndefined();
		expect(back.underline).toBeUndefined();
	});
});

describe("alphaOfByte (#1370)", () => {
	test("an opacity given in CapCut's units comes back as given, not as byte / 255", () => {
		for (const v of [0, 0.1, 0.3, 0.5, 0.9, 1])
			expect(alphaOfByte(Math.round(v * 255))).toBe(v);
		// every byte maps to a value that is that byte again
		for (let b = 0; b <= 255; b++)
			expect(Math.round(alphaOfByte(b) * 255)).toBe(b);
	});
});

describe("content numbers keep the spelling they had (#1716)", () => {
	const base = (m: Obj) => {
		const r = readText(m, portrait);
		if ("refused" in r) throw new Error(r.refused);
		return r.props;
	};
	// CapCut's caption seed spells its size as a float (`"size": 6.0`); the helper's material spells it `13`
	const floatSize = (): Obj => {
		const m = material();
		return {
			...m,
			content: (m.content as string).replace('"size":13', '"size":13.0'),
		};
	};

	test("pyJson keeps a number's spelling where the old text had the same value, and floats stay floats", () => {
		const was = '{"a": 6.0, "b": [1, 2.5, 1e-7], "c": {"d": 3.0}}';
		expect(pyJson({ a: 6, b: [1, 2.5, 1e-7], c: { d: 5 } }, was)).toBe(
			'{"a": 6.0, "b": [1, 2.5, 1e-7], "c": {"d": 5.0}}',
		);
		// no old text, an old text that does not parse, a place the old text lacks: the plain spelling
		expect(pyJson({ a: 6 })).toBe('{"a": 6}');
		expect(pyJson({ a: 6 }, "{")).toBe('{"a": 6}');
		expect(pyJson({ e: 6 }, was)).toBe('{"e": 6}');
	});

	test("a new colour leaves a float size spelled `13.0`, not `13`", () => {
		const m = floatSize();
		const w = writeText(m, base(m), { ...base(m), color: "#FF0000" }, portrait);
		expect(w.unsupported).toEqual([]);
		expect(w.material.content).toContain('"size": 13.0');
		expect(w.material.content).toContain('"color": [1, 0, 0]');
	});

	test("a new size where the size was a float is a float too; an integer spelling stays an integer", () => {
		const m = floatSize();
		const w = writeText(
			m,
			base(m),
			{ ...base(m), font_size: emPx(20, 1080) },
			portrait,
		);
		expect(w.material.content).toContain('"size": 20.0');
		const plain = material();
		const v = writeText(
			plain,
			base(plain),
			{ ...base(plain), color: "#FF0000" },
			portrait,
		);
		expect(v.material.content).toContain('"size": 13');
		expect(v.material.content).not.toContain('"size": 13.0');
	});
});
