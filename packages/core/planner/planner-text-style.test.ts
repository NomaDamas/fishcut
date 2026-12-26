// Text style fields the planner turns into draw ops: alignment (justify, vertical), the box's corners, shadow and
// glow. A fixed-width layouter (every character 10 px) keeps the expected positions countable.
import { describe, expect, test } from "bun:test";
import type { Props, VideoDocument } from "../document/index.ts";
import {
	WATERMARK_REPEAT_SPACING_DEFAULT,
	WATERMARK_REPEAT_TEXT_UNITS_MAX,
	WATERMARK_REPEAT_TILES_MAX,
} from "../kinds/index.ts";
import { FOUR_SPLIT, fourSplitDocument } from "../test/fixtures/four-split.ts";
import type { FillOp, TextOp } from "./plan.ts";
import { Planner } from "./planner.ts";
import { layoutBlock } from "./text-layout.ts";
import { repeatedCenters, type TextExtent, textExtent } from "./visual.ts";

const CHAR = 10;
const LAST = FOUR_SPLIT.frames - 1;

function captionDoc(props: Props, segment: Props = {}): VideoDocument {
	const doc = fourSplitDocument({ overlay: false });
	const W = doc.canvas.width;
	return {
		...doc,
		assets: doc.assets.map((a) =>
			a.id === "caption"
				? {
						...a,
						props: {
							...a.props,
							font_size: 10,
							line_height: 2,
							letter_spacing: 0,
							max_width: 60 / W,
							align: "left",
							...props,
						},
					}
				: a,
		),
		tracks: doc.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) =>
				s.id === "caption-1"
					? {
							...s,
							props: { ...s.props, text_in: "none", x: 0, y: 0, ...segment },
						}
					: s,
			),
		})),
	};
}

function plan(doc: VideoDocument): { text: TextOp; fills: FillOp[] } {
	const p = new Planner(doc, {
		text: (r) =>
			layoutBlock(r, (t) => CHAR * Array.from(t).length, {
				ascent: 8,
				descent: 2,
			}),
	});
	const ops = p.frame(LAST).ops.filter((o) => o.segment_id === "caption-1");
	const text = ops.find((o) => o.kind === "text");
	if (text?.kind !== "text") throw new Error("no text op");
	return {
		text,
		fills: ops.filter((o): o is FillOp => o.kind === "fill"),
	};
}

const xs = (op: TextOp) => op.glyphs.map((g) => g.x);

describe("text alignment", () => {
	test("justify spreads a wrapped line's extra width over its spaces; a paragraph's last line stays left", () => {
		// 60 px wide: "ab cd" (50) | "ef" (end of the paragraph) | "xy" (end of the text)
		const props = { text: "ab cd ef\nxy" };
		const left = plan(captionDoc(props)).text;
		const just = plan(captionDoc({ ...props, align: "justify" })).text;
		const dx = xs(just).map((x, i) => x - (xs(left)[i] ?? 0));
		expect(dx).toEqual([0, 0, 10, 10, 0, 0, 0, 0]);
	});

	test("justify spreads a line with no space between its glyphs", () => {
		// 100 px wide: "abcdefgh" (80) | "ij"
		const props = { text: "abcdefgh ij", max_width: 100 / 1080 };
		const left = plan(captionDoc(props)).text;
		const just = plan(captionDoc({ ...props, align: "justify" })).text;
		const dx = xs(just).map((x, i) => x - (xs(left)[i] ?? 0));
		expect(dx[0]).toBe(0);
		expect(dx[7]).toBeCloseTo(20, 9);
		expect(dx[3]).toBeCloseTo((20 * 3) / 7, 9);
		expect(dx.slice(8)).toEqual([0, 0]);
	});

	test("a justified line's box and under-line run the full wrap width", () => {
		const { fills } = plan(
			captionDoc({
				text: "ab cd ef",
				align: "justify",
				background: "#000000",
				background_pad_x: 0,
				background_pad_y: 0,
				underline: true,
			}),
		);
		const [box, first, second] = fills;
		expect(box?.dst.w).toBe(60);
		expect(first?.dst.w).toBe(60);
		expect(second?.dst.w).toBe(20);
	});

	test("vertical_align puts the block's top, middle or bottom at the position", () => {
		const props = { text: "ab cd ef" }; // two lines of 20 px: block height 40
		const middle = plan(captionDoc(props)).text.glyphs[0]?.y ?? 0;
		const top = plan(captionDoc({ ...props, vertical_align: "top" })).text
			.glyphs[0]?.y;
		const bottom = plan(captionDoc({ ...props, vertical_align: "bottom" })).text
			.glyphs[0]?.y;
		expect(top).toBe(middle + 20);
		expect(bottom).toBe(middle - 20);
	});
});

describe("text effects", () => {
	test("a grid repeat produces staggered watermark tiles with a cap", () => {
		const doc = captionDoc(
			{ text: "ab", color: "#FFFFFF" },
			{ repeat_mode: "grid", repeat_spacing: 240, repeat_angle: 18 },
		);
		const p = new Planner(doc, {
			text: (r) =>
				layoutBlock(r, (t) => CHAR * Array.from(t).length, {
					ascent: 8,
					descent: 2,
				}),
		});
		const texts = p
			.frame(LAST)
			.ops.filter(
				(o): o is TextOp => o.segment_id === "caption-1" && o.kind === "text",
			);
		expect(texts.length).toBeGreaterThan(1);
		expect(texts.length).toBeLessThanOrEqual(WATERMARK_REPEAT_TILES_MAX);
		expect(texts.some((op) => op.matrix !== undefined)).toBe(true);
	});

	// #1253, 9f64e344d. Increasing the work per tile changes the allowed count independently of the tile geometry.
	test("text tiles stay within both the glyph and tile budgets as text length and scale vary", () => {
		for (const letters of [6, 37, 128, 299]) {
			for (const scale of [0.001, 0.02, 0.1]) {
				const doc = captionDoc(
					{ text: "가".repeat(letters) },
					{
						repeat_mode: "grid",
						repeat_spacing: 12,
						scale_x: scale,
						scale_y: scale,
					},
				);
				const planner = new Planner(doc, {
					text: (r) =>
						layoutBlock(r, (t) => CHAR * Array.from(t).length, {
							ascent: 8,
							descent: 2,
						}),
				});
				const tiles = planner
					.frame(LAST)
					.ops.filter(
						(o): o is TextOp =>
							o.kind === "text" && o.segment_id === "caption-1",
					);
				const glyphCount = tiles.reduce((sum, t) => sum + t.glyphs.length, 0);
				expect(tiles.length).toBeGreaterThan(0);
				expect(tiles.length).toBeLessThanOrEqual(WATERMARK_REPEAT_TILES_MAX);
				expect(glyphCount).toBe(tiles.length * letters);
				expect(
					glyphCount,
					JSON.stringify({ letters, scale }),
				).toBeLessThanOrEqual(WATERMARK_REPEAT_TEXT_UNITS_MAX);
			}
		}
	});

	test("a long text shrunk to nothing on a big canvas stays under the glyph cap and still covers the canvas (#1253)", () => {
		const W = 8000;
		const H = 8000;
		const text = "가나다라마바사아자차카타파하".repeat(30); // 420 glyphs over 70 lines
		const base = captionDoc(
			{ text, color: "#FFFFFF", underline: true, background: "#000000" },
			{
				repeat_mode: "grid",
				repeat_spacing: 12,
				repeat_angle: -32,
				scale_x: 0.001,
				scale_y: 0.001,
			},
		);
		const doc = { ...base, canvas: { ...base.canvas, width: W, height: H } };
		const p = new Planner(doc, {
			text: (r) =>
				layoutBlock(r, (t) => CHAR * Array.from(t).length, {
					ascent: 8,
					descent: 2,
				}),
		});
		const ops = p.frame(LAST).ops.filter((o) => o.segment_id === "caption-1");
		const texts = ops.filter((o): o is TextOp => o.kind === "text");
		const glyphs = texts.reduce((n, t) => n + t.glyphs.length, 0);
		expect(texts.length).toBeGreaterThan(1);
		expect(glyphs).toBeLessThanOrEqual(WATERMARK_REPEAT_TEXT_UNITS_MAX);
		expect(ops.length).toBeLessThanOrEqual(WATERMARK_REPEAT_TEXT_UNITS_MAX);
		// a sparser grid over the whole canvas, not one cut off after the first rows
		const ys = texts.map((t) => t.matrix?.[5] ?? 0);
		expect(Math.min(...ys)).toBeLessThan(H * 0.15);
		expect(Math.max(...ys)).toBeGreaterThan(H * 0.85);
	});

	test("under the caps the grid is exactly the spacing's (#1253)", () => {
		// the grid before the caps, as #1226 planned it
		const uncapped = (
			cx: number,
			cy: number,
			spacing: number,
			tileW: number,
			tileH: number,
			width: number,
			height: number,
			angle: number,
		) => {
			const safe = Math.max(12, spacing || WATERMARK_REPEAT_SPACING_DEFAULT);
			const stepX = Math.max(12, tileW + safe);
			const stepY = Math.max(12, tileH + safe);
			const rows = Math.ceil(height / stepY) + 2;
			const cols = Math.ceil(width / stepX) + 2;
			const r = (angle * Math.PI) / 180;
			const out: { cx: number; cy: number; angle: number }[] = [];
			for (let row = -rows; row <= rows; row++)
				for (let col = -cols; col <= cols; col++) {
					const x =
						cx + col * stepX + (Math.abs(row) % 2 === 1 ? stepX / 2 : 0);
					const y = cy + row * stepY;
					const ox = x - width / 2;
					const oy = y - height / 2;
					const px = width / 2 + ox * Math.cos(r) - oy * Math.sin(r);
					const py = height / 2 + ox * Math.sin(r) + oy * Math.cos(r);
					if (
						px < -tileW / 2 ||
						px > width + tileW / 2 ||
						py < -tileH / 2 ||
						py > height + tileH / 2
					)
						continue;
					out.push({ cx: px, cy: py, angle });
				}
			return out;
		};
		const cases: Parameters<typeof uncapped>[] = [
			[540, 960, 96, 230, 70, 1080, 1920, -32],
			[300, 700, 72, 194, 97, 1080, 1920, 0],
			[540, 960, 420, 400, 120, 1080, 1920, 18],
			[960, 540, 30, 60, 20, 1920, 1080, -45],
			[540, 960, 0, 120, 60, 1080, 1920, -32], // no spacing: the default
			// the review of #1254: the area guess is over 2,000 but the spacing's own grid is under it
			[2340.6, 1011.0, 25.3, 2.2, 26.1, 3840, 1080, 92.3],
			// 1,999 tiles, one under the cap
			[540, 960, 19, 8, 20, 1080, 1920, -32],
		];
		// #1253, cc6c5e651 and 9f64e344d. Vary the budget around the exact count so the same grid
		// crosses the sparsening boundary by one tile. With enough budget every center must stay put.
		for (const angle of [-90, -32, 0, 17, 83]) {
			for (let size = 1; size <= 7; size++) {
				const width = 180 + 33 * size;
				const height = 320 + 19 * size;
				const args: Parameters<typeof uncapped> = [
					width / 2 + size,
					height / 2,
					12 + size,
					2 + size,
					5 + size * 2,
					width,
					height,
					angle,
				];
				const expected = uncapped(...args);
				expect(expected.length).toBeGreaterThan(4);
				for (const delta of [-1, 0, 1]) {
					const budget = expected.length + delta;
					const actual = repeatedCenters(...args, budget);
					if (delta >= 0) {
						expect(actual, JSON.stringify({ args, budget })).toEqual(expected);
					} else {
						expect(actual.length).toBeLessThanOrEqual(budget);
						// The capped grid still paints the bottom as well as the top.
						const ys = actual.map((p) => p.cy);
						expect(Math.min(...ys)).toBeLessThan(height * 0.25);
						expect(Math.max(...ys)).toBeGreaterThan(height * 0.75);
					}
				}
			}
		}
		for (const args of cases) {
			const want = uncapped(...args);
			expect(want.length).toBeLessThanOrEqual(WATERMARK_REPEAT_TILES_MAX);
			expect(want.length).toBeGreaterThan(0);
			expect(repeatedCenters(...args)).toEqual(want);
		}
	});

	test("a repeated tile is the text at the segment's scale: neighbours in a row sit tile width × scale + spacing apart", () => {
		const step = (scale: number) => {
			const doc = captionDoc(
				{ text: "ab", color: "#FFFFFF" },
				{
					repeat_mode: "grid",
					repeat_spacing: 30,
					repeat_angle: 0,
					scale_x: scale,
					scale_y: scale,
				},
			);
			const p = new Planner(doc, {
				text: (r) =>
					layoutBlock(r, (t) => CHAR * Array.from(t).length, {
						ascent: 8,
						descent: 2,
					}),
			});
			const texts = p
				.frame(LAST)
				.ops.filter(
					(o): o is TextOp => o.segment_id === "caption-1" && o.kind === "text",
				);
			const y0 = texts[0]?.glyphs[0]?.y;
			const row = texts
				.filter((t) => t.glyphs[0]?.y === y0)
				.map((t) => t.glyphs[0]?.x ?? 0)
				.sort((a, b) => a - b);
			return (row[1] ?? 0) - (row[0] ?? 0);
		};
		// "ab" is 20 px wide
		expect(step(1)).toBeCloseTo(20 + 30, 6);
		expect(step(3)).toBeCloseTo(60 + 30, 6);
	});

	test("the box shows while a fade hides every glyph; only the text op goes (review of #1226)", () => {
		const doc = captionDoc({ text: "ab", background: "#000000" });
		const fading = {
			...doc,
			tracks: doc.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) =>
					s.id === "caption-1"
						? {
								...s,
								at_us: 100_000,
								props: {
									...s.props,
									text_in: "fade",
									text_in_duration_us: 2_000_000,
									text_in_stagger_us: 0,
								},
							}
						: s,
				),
			})),
		};
		const seg = fading.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === "caption-1");
		const p = new Planner(fading, {
			text: (r) =>
				layoutBlock(r, (t) => CHAR * Array.from(t).length, {
					ascent: 8,
					descent: 2,
				}),
		});
		const first = Math.ceil(((seg?.at_us ?? 0) * 30) / 1_000_000);
		const ops = p.frame(first).ops.filter((o) => o.segment_id === "caption-1");
		expect(ops.map((o) => o.kind)).toEqual(["fill"]);
	});

	test("a shadow's angle (Y up) and distance become canvas offsets, scaled with the segment", () => {
		const { text } = plan(
			captionDoc(
				{
					text: "ab",
					shadow_color: "#00000080",
					shadow_blur: 3,
					shadow_distance: 10,
					shadow_angle: -45,
				},
				{ scale_x: 2, scale_y: 2 },
			),
		);
		expect(text.shadow?.color).toBe("#00000080");
		expect(text.shadow?.blur).toBeCloseTo(6, 9);
		expect(text.shadow?.dx).toBeCloseTo(20 * Math.SQRT1_2, 9);
		expect(text.shadow?.dy).toBeCloseTo(20 * Math.SQRT1_2, 9);
	});

	test("unset shadow and glow values follow the font size", () => {
		const { text } = plan(
			captionDoc({
				text: "ab",
				shadow_color: "#000000",
				glow_color: "#FFEE00",
			}),
		);
		expect(text.shadow?.blur).toBeCloseTo(0.8, 9);
		expect(text.shadow?.dx).toBeCloseTo(0.6 * Math.SQRT1_2, 9);
		expect(text.glow).toEqual({ color: "#FFEE00", blur: 1.5 });
	});

	test("no colour, no effect; a box radius goes on the box", () => {
		const plain = plan(captionDoc({ text: "ab", background: "#000000" }));
		expect(plain.text.shadow).toBeUndefined();
		expect(plain.text.glow).toBeUndefined();
		expect(plain.fills[0]?.radius).toBeUndefined();
		const round = plan(
			captionDoc({ text: "ab", background: "#000000", background_radius: 12 }),
		);
		expect(round.fills[0]?.radius).toBe(12);
	});
});

// textExtent (#2302): the rectangle a text segment draws in, from the same request, box and panel code as text.plan
describe("textExtent", () => {
	const layout = (r: Parameters<typeof layoutBlock>[0]) =>
		layoutBlock(r, (t) => CHAR * Array.from(t).length, {
			ascent: 8,
			descent: 2,
		});
	function extent(doc: VideoDocument): TextExtent | undefined {
		const segment = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === "caption-1");
		const asset = doc.assets.find((a) => a.id === "caption");
		if (!segment || !asset) throw new Error("no caption");
		return textExtent({ doc, segment, asset, local: 0, layout });
	}
	/** The box of a fill op's rectangle after its own matrix, as the compositor would draw it. */
	function drawn(fill: FillOp): TextExtent {
		const { x, y, w, h } = fill.dst;
		const m = fill.matrix ?? [1, 0, 0, 1, 0, 0];
		const pts = [
			[x, y],
			[x + w, y],
			[x, y + h],
			[x + w, y + h],
		].map(([px, py]) => [
			m[0] * (px as number) + m[2] * (py as number) + m[4],
			m[1] * (px as number) + m[3] * (py as number) + m[5],
		]);
		const X = pts.map((p) => p[0] as number);
		const Y = pts.map((p) => p[1] as number);
		return {
			left: Math.min(...X),
			right: Math.max(...X),
			top: Math.min(...Y),
			bottom: Math.max(...Y),
		};
	}
	const panel = {
		background: "#000000",
		background_pad_x: 4,
		background_pad_y: 3,
	};

	test("with a background panel the extent is the panel the planner draws, for every alignment", () => {
		for (const align of ["left", "center", "right", "justify"]) {
			const doc = captionDoc({ text: "ab cd ef\nxy", align, ...panel });
			const e = extent(doc);
			const fill = plan(doc).fills[0];
			if (!e || !fill) throw new Error("no extent or panel");
			expect(e).toEqual(drawn(fill));
		}
	});

	test("the panel and the extent follow the segment's scale and rotation", () => {
		const moves: Props[] = [
			{ scale_x: 2, scale_y: 1.5 },
			{ rotation: 90 },
			{ rotation: 30, scale_x: 0.5, x: 0.2, y: -0.1 },
		];
		for (const seg of moves) {
			const doc = captionDoc({ text: "ab cd", ...panel }, seg);
			const e = extent(doc);
			const fill = plan(doc).fills[0];
			if (!e || !fill) throw new Error("no extent or panel");
			const want = drawn(fill);
			for (const side of ["left", "right", "top", "bottom"] as const)
				expect(e[side]).toBeCloseTo(want[side], 9);
		}
	});

	test("without a panel the extent is the widest line and the block height, grown by half the outline", () => {
		// "ab cd" is 50 px wide at 10 px a character and one 20 px line; the wrap box is 60 px, centred on the canvas
		const doc = captionDoc({
			text: "ab cd",
			stroke_width: 6,
			stroke_color: "#000000",
		});
		const cx = doc.canvas.width / 2;
		const cy = doc.canvas.height / 2;
		expect(extent(doc)).toEqual({
			left: cx - 30 - 3,
			right: cx - 30 + 50 + 3,
			top: cy - 10 - 3,
			bottom: cy + 10 + 3,
		});
		// no stroke colour, no outline: the width alone does not widen the box
		expect(extent(captionDoc({ text: "ab cd", stroke_width: 6 }))?.left).toBe(
			cx - 30,
		);
		// a centred line sits in the middle of the wrap box
		expect(extent(captionDoc({ text: "ab cd", align: "center" }))).toEqual({
			left: cx - 25,
			right: cx + 25,
			top: cy - 10,
			bottom: cy + 10,
		});
	});

	test("a text that draws nothing has no extent", () => {
		expect(extent(captionDoc({ text: "" }))).toBeUndefined();
		expect(extent(captionDoc({ text: "ab" }, { opacity: 0 }))).toBeUndefined();
	});
});
