// The planner's HarfBuzz layout against Chrome HTML text (the reference F1 measured, recorded in
// test/fixtures/korean-reference.json by scripts/proof/bench/compositor/make-text-reference.ts).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { FOUR_SPLIT, fourSplitDocument } from "../test/fixtures/four-split.ts";
import reference from "../test/fixtures/korean-reference.json";
import { createHarfBuzzLayouter } from "./harfbuzz.ts";
import {
	Planner,
	recordingLayouter,
	type TextTable,
	tableLayouter,
} from "./index.ts";

const ROOT = join(import.meta.dir, "../../..");
const FONT = join(ROOT, reference.font);
const layouter = createHarfBuzzLayouter([
	{
		family: "Pretendard",
		weight: 600,
		data: await Bun.file(FONT).arrayBuffer(),
	},
]);

/** Thresholds from AC-2 (scripts/proof/bench/compositor/bench.ts THRESHOLDS). */
const GLYPH_DX_PX = 0.5;
const BASELINE_PX = 0.5;

describe("Korean text layout (HarfBuzz WASM) matches Chrome HTML", () => {
	for (const { sample, baseline, glyphs } of reference.samples)
		test(`${sample.id}: same line breaks (keep-all), glyph x within ${GLYPH_DX_PX}px, first baseline within ${BASELINE_PX}px`, () => {
			const block = layouter({
				text: sample.text,
				family: "Pretendard",
				weight: 600,
				size: sample.size,
				lineHeight: sample.lineHeight,
				letterSpacing: sample.letterSpacing,
				maxWidth: sample.maxWidth,
			});
			expect(Math.abs(block.baseline - baseline)).toBeLessThanOrEqual(
				BASELINE_PX,
			);
			const byIndex = new Map(block.glyphs.map((g) => [g.index, g]));
			let maxDx = 0;
			for (const r of glyphs) {
				const g = byIndex.get(r.index);
				expect(g?.text).toBe(r.text);
				expect(g?.line).toBe(r.line);
				maxDx = Math.max(maxDx, Math.abs((g?.x ?? Number.NaN) - r.x));
			}
			expect(block.glyphs.length).toBe(glyphs.length);
			expect(maxDx).toBeLessThanOrEqual(GLYPH_DX_PX);
			console.log(
				`${sample.id}: lines ${block.lines.length}, max glyph dx ${maxDx.toFixed(3)} px`,
			);
		});

	test("a narrower box moves a line break (the comparison can fail)", () => {
		const s = reference.samples[0]?.sample;
		if (!s) throw new Error("no sample");
		const block = layouter({
			text: s.text,
			family: "Pretendard",
			weight: 600,
			size: s.size,
			lineHeight: s.lineHeight,
			letterSpacing: s.letterSpacing,
			maxWidth: s.maxWidth * 0.85,
		});
		const ref = reference.samples[0]?.glyphs ?? [];
		const mismatched = ref.filter(
			(r) => block.glyphs.find((g) => g.index === r.index)?.line !== r.line,
		);
		expect(mismatched.length).toBeGreaterThan(0);
	});
});

describe("text in frame plans", () => {
	test("the four-split caption: 3 lines, first baseline at y 1560, left edge at x 90 (the F1 scene)", () => {
		const p = new Planner(fourSplitDocument(), { text: layouter });
		const op = p
			.frame(FOUR_SPLIT.frames - 1)
			.ops.find((o) => o.kind === "text");
		if (op?.kind !== "text") throw new Error("no caption");
		const ys = [...new Set(op.glyphs.map((g) => Math.round(g.y * 1e6) / 1e6))];
		expect(ys.length).toBe(FOUR_SPLIT.captionLines);
		expect(op.glyphs[0]?.y).toBeCloseTo(FOUR_SPLIT.captionBox.y, 6);
		expect(op.glyphs[0]?.x).toBeCloseTo(FOUR_SPLIT.captionBox.x, 6);
		expect(ys[1]).toBeCloseTo(
			FOUR_SPLIT.captionBox.y + FOUR_SPLIT.captionBox.lineHeight,
			6,
		);
	});

	test("a recorded layout table replays the same plans without the shaper (page bundles)", () => {
		const table: TextTable = {};
		const live = new Planner(fourSplitDocument(), {
			text: recordingLayouter(layouter, table),
		});
		const plans = Array.from({ length: FOUR_SPLIT.frames }, (_, k) =>
			live.frame(k),
		);
		const replay = new Planner(fourSplitDocument(), {
			text: tableLayouter(JSON.parse(JSON.stringify(table))),
		});
		for (const [k, plan] of plans.entries())
			expect(replay.frame(k)).toEqual(plan);
	});
});
