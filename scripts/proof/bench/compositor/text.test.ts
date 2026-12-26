import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { layoutText } from "../../../../packages/core/planner/index.ts";
import {
	centroidShift,
	firstBaseline,
	loadHbFont,
	type TextReference,
} from "./text.ts";

const ROOT = join(import.meta.dir, "../../../..");

describe("first baseline like Chrome's line box", () => {
	test("ascent and descent are rounded, the half-leading is floored", () => {
		// Pretendard SemiBold at 64 px: ascent 60.9 -> 61, descent 15.4 -> 15, (84 - 76) / 2 = 4.
		expect(firstBaseline({ ascent: 60.9, descent: 15.44 }, 84)).toBe(65);
		// At 56 px in a 76 px line the half-leading is 4.5 and Chrome puts the baseline at 57.
		expect(firstBaseline({ ascent: 53.3, descent: 13.51 }, 76)).toBe(57);
	});
});

describe("glyph ink centroids (layout read from pixels)", () => {
	const w = 40;
	const h = 20;
	const ref: TextReference = {
		baseline: 15,
		rect: { x: 0, y: 0, w, h },
		glyphs: [
			{ index: 0, text: "가", x: 0, line: 0 },
			{ index: 1, text: "나", x: 20, line: 0 },
		],
	};
	function image(boxes: [number, number][]) {
		const rgb = new Uint8Array(w * h * 3).fill(255);
		for (const [x0, y0] of boxes)
			for (let y = y0; y < y0 + 6; y++)
				for (let x = x0; x < x0 + 6; x++)
					rgb.fill(0, (y * w + x) * 3, (y * w + x) * 3 + 3);
		return rgb;
	}

	test("the same picture is 0 px; a glyph moved by 2 px is 2 px; a missing glyph is Infinity", () => {
		const a = image([
			[5, 5],
			[25, 5],
		]);
		expect(centroidShift(ref, 20, a, a)).toBe(0);
		expect(
			centroidShift(
				ref,
				20,
				a,
				image([
					[5, 5],
					[27, 5],
				]),
			),
		).toBe(2);
		expect(centroidShift(ref, 20, a, image([[5, 5]]))).toBe(
			Number.POSITIVE_INFINITY,
		);
	});
});

describe("HarfBuzz planner measurement", () => {
	test("pen positions keep the kerning across a space, where prefix measuring loses it", async () => {
		const font = await loadHbFont(
			join(ROOT, "packages/core/library/fonts/Pretendard-SemiBold.otf"),
		);
		const m = font.measure(64);
		// Pretendard kerns comma + space: the pair is narrower than the two glyphs measured apart.
		expect(m(", ")).toBeLessThan(m(",") + m(" ") - 1);
		const l = layoutText(
			"막, 한",
			{ x: 0, y: 0, maxWidth: 1000, lineHeight: 84, letterSpacing: 0 },
			m,
		);
		const han = l.glyphs.find((g) => g.text === "한");
		expect(han?.x).toBeCloseTo(m("막, "), 6);
		expect(han?.x).toBeLessThan(m("막,") + m(" ") - 1);
	});
});
