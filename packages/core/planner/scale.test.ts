// scalePlan (#2207): every length of a plan follows the pixel grid, nothing else changes, and the same size is not touched.
import { describe, expect, test } from "bun:test";
import { fourSplitDocument } from "../test/fixtures/four-split.ts";
import { layoutBlock } from "./index.ts";
import type { DrawOp, FramePlan, Matrix } from "./plan.ts";
import { Planner } from "./planner.ts";
import { scaleFont, scalePlan } from "./scale.ts";

const FPS = { num: 30, den: 1 };

const mask = {
	shape: "rectangle",
	cx: 31,
	cy: 37,
	w: 41,
	h: 43,
	rotation: 17,
	feather: 5,
	round: 7,
	invert: true,
	in_frame: true,
	text: "Aa",
	font: "800 43px Pretendard",
} as const;

/** One op of every kind with every optional field a plan can carry, each number its own prime so a mix-up shows. */
function maximal(): FramePlan {
	const rect = { x: 3, y: 5, w: 11, h: 13 };
	const matrix: Matrix = [0.8, 0.6, -0.6, 0.8, 17, 19];
	const base = {
		layer: 2,
		segment_id: "seg",
		opacity: 0.5,
		matrix,
		world_clip: { x: 23, y: 29, w: 31, h: 37 },
		world_clip_matrix: [1, 0.2, -0.2, 1, 41, 43] as Matrix,
		inner_clips: [
			{
				rect: { x: 47, y: 53, w: 59, h: 61 },
				matrix: [1, 0, 0, 1, 67, 71] as Matrix,
			},
		],
		blend: "multiply" as const,
	};
	const ops: DrawOp[] = [
		{
			...base,
			kind: "video",
			source: "a",
			source_us: 1000,
			frame: 3,
			dst: rect,
			alpha: true,
			clip: { x: 73, y: 79, w: 83, h: 89 },
			adjust: { blur: 3, brightness: 0.2, sharpen: 0.4, seed: 5 },
			mask,
			chroma: { r: 0, g: 255, b: 0, strength: 0.5, edge: 0.3 },
			samples: [
				{
					frame: 2,
					source_us: 500,
					dst: { x: 97, y: 101, w: 103, h: 107 },
					matrix: [1, 0, 0, 1, 109, 113],
					clip: { x: 127, y: 131, w: 137, h: 139 },
				},
			],
			blur: 6,
			backdropBounds: { x: 149, y: 151, w: 157, h: 163 },
		},
		{
			...base,
			kind: "text",
			font: "700 64px Pretendard",
			color: "#fff",
			stroke: { color: "#000", width: 3 },
			shadow: { color: "#0008", blur: 4, dx: 2, dy: 3 },
			glow: { color: "#ff0", blur: 6 },
			glyphs: [{ text: "가", x: 167, y: 173, opacity: 0.5 }],
			mask,
		},
		{
			...base,
			kind: "fill",
			dst: rect,
			color: "#222",
			radius: 8,
			mask,
		},
		{ ...base, kind: "adjust-layer", adjust: { blur: 2, contrast: 0.1 } },
	];
	return {
		width: 180,
		height: 320,
		frame: 7,
		time_us: 1234,
		fps: FPS,
		background: "#000",
		ops,
	};
}

/** Every number of a value with its path. */
function numbers(v: unknown, path = ""): [string, number][] {
	if (typeof v === "number") return [[path, v]];
	if (Array.isArray(v)) return v.flatMap((x, i) => numbers(x, `${path}[${i}]`));
	if (v && typeof v === "object")
		return Object.entries(v).flatMap(([k, x]) => numbers(x, `${path}.${k}`));
	return [];
}

/** The numbers that are not lengths of the plan's pixel grid: they stay when the grid changes. */
const STAYS =
	/\.(layer|opacity|frame|time_us|source_us|rotation|num|den|r|g|b|strength|edge|brightness|contrast|sharpen|seed)$|\.matrix\[[0-3]\]$|\.world_clip_matrix\[[0-3]\]$|\.inner_clips\[\d+\]\.matrix\[[0-3]\]$|\.samples\[\d+\]\.matrix\[[0-3]\]$/;

describe("scalePlan", () => {
	test("the plan's own size gives the same plan back", () => {
		const plan = maximal();
		expect(scalePlan(plan, plan.width, plan.height)).toBe(plan);
	});

	test("2x: every length of every op kind doubles and nothing else moves", () => {
		const plan = maximal();
		const scaled = scalePlan(plan, 360, 640);
		expect(scaled.width).toBe(360);
		expect(scaled.height).toBe(640);
		expect(scaled.frame).toBe(plan.frame);
		expect(scaled.time_us).toBe(plan.time_us);
		expect(scaled.background).toBe(plan.background);
		expect(scaled.ops.map((o) => o.kind)).toEqual(plan.ops.map((o) => o.kind));
		const before = new Map(numbers(plan.ops, "ops"));
		const after = new Map(numbers(scaled.ops, "ops"));
		expect([...after.keys()]).toEqual([...before.keys()]);
		for (const [path, v] of before) {
			const got = after.get(path) as number;
			if (STAYS.test(path)) expect([path, got]).toEqual([path, v]);
			else expect([path, got]).toEqual([path, v * 2]);
		}
	});

	test("the fonts, strings and flags of the ops stay except the font size", () => {
		const plan = maximal();
		const scaled = scalePlan(plan, 360, 640);
		const text = scaled.ops[1] as Extract<DrawOp, { kind: "text" }>;
		expect(text.font).toBe("700 128px Pretendard");
		expect(text.mask?.font).toBe("800 86px Pretendard");
		expect(text.mask?.invert).toBe(true);
		expect(text.mask?.text).toBe("Aa");
		expect(text.color).toBe("#fff");
		expect(text.shadow?.color).toBe("#0008");
		expect(text.glyphs[0]?.text).toBe("가");
		const video = scaled.ops[0] as Extract<DrawOp, { kind: "video" }>;
		expect(video.blend).toBe("multiply");
		expect(video.alpha).toBe(true);
		expect(video.source).toBe("a");
	});

	test("the input plan is not changed", () => {
		const plan = maximal();
		const copy = structuredClone(plan);
		scalePlan(plan, 540, 960);
		expect(plan).toEqual(copy);
	});

	test("a different factor per axis keeps a turn a turn: S M S^-1, lengths by the mean factor", () => {
		const plan = maximal();
		const scaled = scalePlan(plan, 360, 960); // x2, y3
		const o = plan.ops[0] as Extract<DrawOp, { kind: "video" }>;
		const s = scaled.ops[0] as Extract<DrawOp, { kind: "video" }>;
		const [a, b, c, d, e, f] = o.matrix as Matrix;
		expect(s.matrix).toEqual([a, b * 1.5, c / 1.5, d, e * 2, f * 3]);
		// a point of the plan through M, then onto the grid, is the grid point through M'
		const p = [7, 11] as const;
		const through = (m: Matrix, x: number, y: number) => [
			m[0] * x + m[2] * y + m[4],
			m[1] * x + m[3] * y + m[5],
		];
		const want = through(o.matrix as Matrix, p[0], p[1]);
		const got = through(s.matrix as Matrix, p[0] * 2, p[1] * 3);
		expect(got[0]).toBeCloseTo((want[0] as number) * 2, 9);
		expect(got[1]).toBeCloseTo((want[1] as number) * 3, 9);
		expect(s.dst).toEqual({ x: 6, y: 15, w: 22, h: 39 });
		const k = Math.sqrt(6);
		expect(s.blur).toBeCloseTo((o.blur as number) * k, 9);
		const t = scaled.ops[1] as Extract<DrawOp, { kind: "text" }>;
		expect(t.stroke?.width).toBeCloseTo(3 * k, 9);
		expect(t.shadow?.dx).toBe(4);
		expect(t.shadow?.dy).toBe(9);
		expect(t.glyphs[0]).toEqual({
			text: "가",
			x: 167 * 2,
			y: 173 * 3,
			opacity: 0.5,
		});
	});

	test("a plan from the planner (text, clips, alpha overlay) scales with the same op list", () => {
		const planner = new Planner(fourSplitDocument(), {
			text: (r) =>
				layoutBlock(r, (t) => 64 * Array.from(t).length, {
					ascent: 61,
					descent: 15,
				}),
		});
		const plan = planner.frame(45);
		const scaled = scalePlan(plan, plan.width * 2, plan.height * 2);
		expect(scaled.ops.length).toBe(plan.ops.length);
		const before = numbers(plan.ops, "ops");
		const after = new Map(numbers(scaled.ops, "ops"));
		for (const [path, v] of before)
			expect(after.get(path)).toBe(STAYS.test(path) ? v : v * 2);
		const text = scaled.ops.find((o) => o.kind === "text");
		expect(text && "font" in text ? text.font : "").toBe(
			"600 128px Pretendard",
		);
	});
});

describe("scaleFont", () => {
	test("changes the size of a CSS font shorthand and nothing else", () => {
		expect(scaleFont("700 64px Pretendard", 2)).toBe("700 128px Pretendard");
		expect(scaleFont("italic 600 33.3px 'Noto Sans KR', sans-serif", 1.5)).toBe(
			"italic 600 49.95px 'Noto Sans KR', sans-serif",
		);
		expect(scaleFont("700 64px Pretendard", 1)).toBe("700 64px Pretendard");
		expect(scaleFont("bold Pretendard", 2)).toBe("bold Pretendard");
	});
});
