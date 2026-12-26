// Render bundle 4 (goal capcut-render row 12): CapCut keyframes of a picture 조각 -> core keyframe columns and back.
// Each check states what CapCut shows (docs/capcut/field-map.md "키프레임") and compares it with what the core draws.
import { describe, expect, test } from "bun:test";
import type { Keyframe } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { clipColumn, evaluateKeyframes } from "../planner/keyframes.ts";
import {
	commonKeyframesOf,
	type KeyframeFrame,
	keyframeFrame,
	keyframesOf,
	sameColumns,
} from "./motion.ts";

/** A seeded generator, so a failing case can be replayed. */
function rng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s * 1664525 + 1013904223) >>> 0;
		return s / 2 ** 32;
	};
}

interface CapKey {
	time_offset: number;
	values: [number];
	curveType: string;
	left_control: { x: number; y: number };
	right_control: { x: number; y: number };
}

/**
 * CapCut's value at a source time, straight from the draft numbers: the move from one keyframe to the next is the
 * cubic bezier P0 = (t0, v0), P1 = P0 + right_control, P2 = P3 + left_control, P3 = (t1, v1) in the (time, value)
 * plane (a Line keyframe has no handle), held flat before the first and after the last keyframe.
 */
function capcutValue(keys: readonly CapKey[], u: number): number {
	const first = keys[0] as CapKey;
	const last = keys[keys.length - 1] as CapKey;
	if (u <= first.time_offset) return first.values[0];
	if (u >= last.time_offset) return last.values[0];
	let i = 0;
	while ((keys[i + 1] as CapKey).time_offset < u) i++;
	const a = keys[i] as CapKey;
	const b = keys[i + 1] as CapKey;
	const rc = a.curveType === "Line" ? { x: 0, y: 0 } : a.right_control;
	const lc = b.curveType === "Line" ? { x: 0, y: 0 } : b.left_control;
	const p = [
		[a.time_offset, a.values[0]],
		[a.time_offset + rc.x, a.values[0] + rc.y],
		[b.time_offset + lc.x, b.values[0] + lc.y],
		[b.time_offset, b.values[0]],
	] as const;
	const at = (s: number, k: 0 | 1) =>
		(1 - s) ** 3 * p[0][k] +
		3 * (1 - s) ** 2 * s * p[1][k] +
		3 * (1 - s) * s * s * p[2][k] +
		s ** 3 * p[3][k];
	let lo = 0;
	let hi = 1;
	for (let n = 0; n < 80; n++) {
		const mid = (lo + hi) / 2;
		if (at(mid, 0) < u) lo = mid;
		else hi = mid;
	}
	return at((lo + hi) / 2, 1);
}

const PROPS = [
	["KFTypePositionX", -2, 2],
	["KFTypePositionY", -2, 2],
	["KFTypeRotation", -360, 360],
	["KFTypeAlpha", 0, 1],
	["KFTypeScaleX", 0.1, 3],
] as const;
/** The handle shares CapCut's easing presets write. */
const SHARES = [0.66, 0.99, 0.528, 0.42, 0.382, 0.694, 0.732];

function randomKeys(
	r: () => number,
	lo: number,
	hi: number,
	from: number,
	to: number,
): CapKey[] {
	const n = 2 + Math.floor(r() * 4);
	const times = new Set<number>();
	while (times.size < n) times.add(Math.round(from + r() * (to - from)));
	const sorted = [...times].sort((a, b) => a - b);
	const keys: CapKey[] = sorted.map((t) => ({
		time_offset: t,
		values: [lo + r() * (hi - lo)],
		curveType: "Line",
		left_control: { x: 0, y: 0 },
		right_control: { x: 0, y: 0 },
	}));
	for (let i = 0; i + 1 < keys.length; i++) {
		if (r() < 0.4) continue;
		const a = keys[i] as CapKey;
		const b = keys[i + 1] as CapKey;
		const dt = b.time_offset - a.time_offset;
		const share = SHARES[Math.floor(r() * SHARES.length)] as number;
		const lean = r() < 0.3 ? (r() - 0.5) * 0.4 : 0;
		const dv = b.values[0] - a.values[0];
		a.curveType = "FreeCurveInOut";
		b.curveType = "FreeCurveInOut";
		a.right_control = { x: share * dt, y: lean * dv };
		b.left_control = { x: -share * dt, y: 0 };
	}
	return keys;
}

const entry = (type: string, keys: CapKey[]) => ({
	id: `fake-${type}`,
	material_id: "",
	property_type: type,
	keyframe_list: keys as unknown as Json,
});

describe("CapCut keyframes on a picture 조각 (render bundle 4)", () => {
	test("300 random keyframe lists: the core column draws CapCut's value at every 조각 time", () => {
		const r = rng(1306);
		let checked = 0;
		for (let c = 0; c < 300; c++) {
			const [type, lo, hi] = PROPS[c % PROPS.length] as (typeof PROPS)[number];
			const speed = [1, 2, 0.5, 4, 1.5][c % 5] as number;
			const start = Math.round(r() * 5_000_000);
			const duration = 500_000 + Math.round(r() * 4_000_000);
			const flip = c % 7 === 0;
			// keyframes may sit before and after the 조각's part of the source
			const keys = randomKeys(
				r,
				lo,
				hi,
				start - 1_000_000,
				start + duration * speed + 1_000_000,
			);
			const frame: KeyframeFrame = {
				duration,
				source: { start, speed },
				verticalFlip: flip,
			};
			const read = keyframesOf([entry(type, keys)], frame);
			expect(read.notes).toEqual([]);
			const prop = {
				KFTypePositionX: "x",
				KFTypePositionY: "y",
				KFTypeRotation: "rotation",
				KFTypeAlpha: "opacity",
				KFTypeScaleX: "scale_x",
			}[type];
			const col = read.columns[prop] as Keyframe[];
			expect(col[0]?.at_us).toBeGreaterThanOrEqual(0);
			expect(col[col.length - 1]?.at_us).toBeLessThanOrEqual(duration);
			if (type === "KFTypeScaleX") expect(read.columns.scale_y).toEqual(col);
			for (let k = 0; k <= 20; k++) {
				const t = Math.round((duration * k) / 20);
				const want = capcutValue(keys, start + t * speed);
				const core =
					type === "KFTypePositionY"
						? -want
						: type === "KFTypeRotation" && flip
							? want + 180
							: want;
				// a µs of rounding at the 조각 edge moves a steep value a little
				const tol = 1e-4 * Math.max(1, Math.abs(hi - lo) / 2);
				expect(Math.abs(evaluateKeyframes(col, t) - core)).toBeLessThanOrEqual(
					tol + 1e-9 * Math.abs(core),
				);
				checked++;
			}
		}
		expect(checked).toBe(300 * 21);
	});

	test("the source time rule: probe-kf-source-time reaches 0.5 one second into the 조각", () => {
		// source start 2 s, speed 2: time_offset 2 s and 4 s are 조각 times 0 and 1 s
		const keys = [
			{ time_offset: 2_000_000, values: [0], curveType: "Line" },
			{ time_offset: 4_000_000, values: [0.5], curveType: "Line" },
		];
		const read = keyframesOf(
			[
				{
					property_type: "KFTypePositionX",
					keyframe_list: keys as unknown as Json,
				},
			],
			keyframeFrame({
				clip: undefined,
				crop: undefined,
				duration: 4_000_000,
				source: { start: 2_000_000, duration: 8_000_000 },
			}),
		);
		expect(read.columns.x).toEqual([
			{ at_us: 0, value: 0, interp: "linear" },
			{ at_us: 1_000_000, value: 0.5, interp: "linear" },
		]);
	});

	test("a FreeCurve move becomes the core bezier of the same curve; a handle past its span is cut into parts", () => {
		const keys = [
			{
				time_offset: 0,
				values: [1],
				curveType: "FreeCurveInOut",
				right_control: { x: 660_000, y: 0 },
				left_control: { x: 0, y: 0 },
			},
			{
				time_offset: 1_000_000,
				values: [3],
				curveType: "FreeCurveInOut",
				left_control: { x: -660_000, y: 0 },
				right_control: { x: 1_045_000, y: 0.5 },
			},
			{
				time_offset: 2_000_000,
				values: [4],
				curveType: "FreeCurveInOut",
				// right handle 1.045 of the span, left handle 0.741 back
				left_control: { x: -741_000, y: 0 },
				right_control: { x: 0, y: 0 },
			},
		];
		const read = keyframesOf(
			[
				{
					property_type: "KFTypeScaleX",
					keyframe_list: keys as unknown as Json,
				},
			],
			{ duration: 2_000_000, verticalFlip: false },
		);
		const col = read.columns.scale_x as Keyframe[];
		// the 0.66 preset is one core keyframe with the same handles
		expect(col[0]).toEqual({
			at_us: 0,
			value: 1,
			interp: "bezier",
			bezier: [0.66, 0, 0.34, 1],
		});
		// a handle past the next keyframe (1.045 of the span) is drawn by a few keyframes
		expect(col.length).toBeGreaterThan(3);
		expect(col[col.length - 1]).toEqual({
			at_us: 2_000_000,
			value: 4,
			interp: "linear",
		});
		for (let t = 0; t <= 2_000_000; t += 10_000)
			expect(
				Math.abs(evaluateKeyframes(col, t) - capcutValue(keys as never, t)),
			).toBeLessThan(1e-5);
	});

	test("what the core cannot hold stays in the draft with a note", () => {
		const line = [
			{ time_offset: 0, values: [0], curveType: "Line" },
			{ time_offset: 1_000_000, values: [0.5], curveType: "Line" },
		] as unknown as Json;
		const f = { duration: 1_000_000, verticalFlip: false };
		expect(
			keyframesOf(
				[{ property_type: "KFTypeSaturation", keyframe_list: line }],
				f,
			).notes,
		).toEqual(["keyframes of KFTypeSaturation are not drawn yet"]);
		expect(
			keyframesOf(
				[{ property_type: "KFTypePositionX", keyframe_list: line }],
				keyframeFrame({
					clip: undefined,
					crop: { upper_left_x: 0.5, lower_left_x: 0.5 },
					duration: 1_000_000,
				}),
			).notes,
		).toEqual([
			"keyframes of KFTypePositionX are not drawn (a cropped picture)",
		]);
		const huge = [
			{ time_offset: 0, values: [0], curveType: "Line" },
			{ time_offset: 1_000_000, values: [500], curveType: "Line" },
		] as unknown as Json;
		const read = keyframesOf(
			[{ property_type: "KFTypeScaleX", keyframe_list: huge }],
			f,
		);
		expect(read.columns).toEqual({});
		expect(read.notes).toEqual([
			"keyframes of KFTypeScaleX are not drawn (a value out of range)",
		]);
	});
});

describe("core keyframe columns -> CapCut common_keyframes", () => {
	const frame: KeyframeFrame = {
		duration: 3_000_000,
		source: { start: 1_000_000, speed: 2 },
		verticalFlip: true,
	};

	test("300 random columns write and read back to the same columns", () => {
		const r = rng(12);
		for (let c = 0; c < 300; c++) {
			const n = 1 + Math.floor(r() * 4);
			const times = new Set<number>();
			while (times.size < n) times.add(Math.round(r() * 3_000_000));
			const at = [...times].sort((a, b) => a - b);
			const col = (lo: number, hi: number): Keyframe[] =>
				at.map((t, i) =>
					i + 1 < at.length && r() < 0.5
						? {
								at_us: t,
								value: lo + r() * (hi - lo),
								interp: "bezier",
								bezier: [r(), r() - 0.5, r(), 1 + r() - 0.5],
							}
						: { at_us: t, value: lo + r() * (hi - lo), interp: "linear" },
				);
			const scale = col(0.2, 3);
			const columns = {
				x: col(-1, 1),
				y: col(-1, 1),
				rotation: col(-90, 90),
				opacity: col(0, 1),
				scale_x: scale,
				scale_y: c % 2 === 0 ? scale : col(0.2, 3),
			};
			const written = commonKeyframesOf(columns, [], frame, `seg-${c}`);
			if (typeof written === "string") throw new Error(written);
			const types = written.map(
				(e) => (e as { property_type: string }).property_type,
			);
			// a locked ratio is ScaleX alone, two moving scales are ScaleX and ScaleY
			expect(types.includes("KFTypeScaleY")).toBe(c % 2 === 1);
			const back = keyframesOf(written, frame);
			expect(back.notes).toEqual([]);
			expect(sameColumns(back.columns, columns, 1)).toBe(true);
		}
	});

	test("an untouched property keeps its entry, a kept keyframe keeps its id, the y and flip rules invert", () => {
		const base = [
			{
				id: "fake-sat",
				property_type: "KFTypeSaturation",
				keyframe_list: [{ id: "fake-k0", time_offset: 0, values: [0.3] }],
			},
			{
				id: "fake-y",
				material_id: "",
				property_type: "KFTypePositionY",
				keyframe_list: [
					{
						id: "fake-k1",
						curveType: "Line",
						time_offset: 1_000_000,
						left_control: { x: 0, y: 0 },
						right_control: { x: 0, y: 0 },
						values: [0.25],
						string_value: "",
						graphID: "",
					},
				],
			},
		] as unknown as Json[];
		const w = commonKeyframesOf(
			{
				y: [
					{ at_us: 0, value: -0.25, interp: "linear" },
					{ at_us: 1_000_000, value: 0.5, interp: "linear" },
				],
				rotation: [{ at_us: 0, value: 270, interp: "linear" }],
			},
			base,
			frame,
			"seg",
		) as unknown as {
			id: string;
			property_type: string;
			keyframe_list: CapKey[];
		}[];
		expect(w.map((e) => e.property_type)).toEqual([
			"KFTypeSaturation",
			"KFTypePositionY",
			"KFTypeRotation",
		]);
		expect(w[0]).toBe(base[0] as never);
		const y = w[1]?.keyframe_list ?? [];
		expect(w[1]?.id).toBe("fake-y");
		expect(y.map((k) => [k.time_offset, k.values[0]])).toEqual([
			[1_000_000, 0.25],
			[3_000_000, -0.5],
		]);
		expect((y[0] as unknown as { id: string }).id).toBe("fake-k1");
		// flipped vertically: the core's 270 is CapCut's 90
		expect(w[2]?.keyframe_list[0]?.values).toEqual([90]);
	});

	test("what CapCut cannot spell is refused with the reason", () => {
		expect(
			commonKeyframesOf(
				{
					x: [
						{ at_us: 0, value: 0, interp: "hold" },
						{ at_us: 1, value: 1, interp: "linear" },
					],
				},
				[],
				frame,
				"seg",
			),
		).toMatch(/hold/);
		expect(
			commonKeyframesOf(
				{ scale_x: [{ at_us: 0, value: 1, interp: "linear" }] },
				[],
				frame,
				"seg",
			),
		).toMatch(/both scale_x and scale_y/);
		expect(
			commonKeyframesOf(
				{ x: [{ at_us: 0, value: 1, interp: "linear" }] },
				[],
				{ ...frame, blocked: "a cropped picture" },
				"seg",
			),
		).toMatch(/cropped/);
	});
});

describe("clipColumn: a column cut to a span draws the same values there", () => {
	test("300 random columns and spans", () => {
		const r = rng(2611);
		for (let c = 0; c < 300; c++) {
			const n = 1 + Math.floor(r() * 5);
			const times = new Set<number>();
			while (times.size < n) times.add(Math.round(r() * 1_000_000));
			const col: Keyframe[] = [...times]
				.sort((a, b) => a - b)
				.map((t) => {
					const pick = r();
					return pick < 0.2
						? { at_us: t, value: r() * 10, interp: "hold" }
						: pick < 0.6
							? {
									at_us: t,
									value: r() * 10,
									interp: "bezier",
									bezier: [r(), r() * 2 - 0.5, r(), r() * 2 - 0.5],
								}
							: { at_us: t, value: r() * 10, interp: "linear" };
				});
			const a = Math.round(r() * 1_200_000) - 100_000;
			const b = a + 1 + Math.round(r() * 800_000);
			const cut = clipColumn(col, a, b);
			expect(cut.length).toBeGreaterThan(0);
			for (const k of cut) {
				expect(k.at_us).toBeGreaterThanOrEqual(0);
				expect(k.at_us).toBeLessThanOrEqual(b - a);
				if (k.bezier) {
					expect(k.bezier[0]).toBeGreaterThanOrEqual(0);
					expect(k.bezier[0]).toBeLessThanOrEqual(1);
					expect(k.bezier[2]).toBeGreaterThanOrEqual(0);
					expect(k.bezier[2]).toBeLessThanOrEqual(1);
				}
			}
			for (let k = 0; k <= 40; k++) {
				const t = Math.round(((b - a) * k) / 40);
				const want = evaluateKeyframes(col, a + t);
				expect(Math.abs(evaluateKeyframes(cut, t) - want)).toBeLessThan(1e-5);
			}
		}
	});
});

describe("writing keeps what the core did not read or did not touch", () => {
	const key = (id: string, t: number, v: number) => ({
		id,
		curveType: "Line",
		time_offset: t,
		left_control: { x: 0, y: 0 },
		values: [v],
		graphID: "",
	});
	const entry = (id: string, type: string, keys: ReturnType<typeof key>[]) => ({
		id,
		material_id: "",
		property_type: type,
		keyframe_list: keys,
	});

	// #1306 (3b1f011c4): an unrepresentable opacity column must survive an edit to the position column.
	test("position changes preserve opaque alpha keyframes at generated out-of-range values", () => {
		const frame = keyframeFrame({
			clip: undefined,
			crop: undefined,
			duration: 3_000_000,
		});
		for (let step = 1; step <= 12; step++) {
			const alpha = entry("alpha", "KFTypeAlpha", [
				key("a1", step * 25_000, step % 2 ? -step / 10 : 1 + step / 10),
			]);
			const base = [entry("x", "KFTypePositionX", [key("x1", 0, 0.25)]), alpha];
			const columns = keyframesOf(base, frame).columns;
			expect(columns.opacity).toBeUndefined();
			const out = commonKeyframesOf(
				{
					x: [
						...(columns.x ?? []),
						{ at_us: 1_000_000, value: step / 20, interp: "linear" },
					],
				},
				base,
				frame,
				"seg",
			);
			expect(out).toContainEqual(alpha);
		}
	});

	test("a mapped property the reader did not take (a value out of range) stays when another column is edited", () => {
		const alpha = entry("fake-alpha", "KFTypeAlpha", [
			key("a1", 1_000_000, 0.5),
			key("a2", 2_000_000, 1.5),
		]);
		const base = [
			entry("fake-x", "KFTypePositionX", [key("x1", 0, 0.1)]),
			alpha,
		];
		const frame = keyframeFrame({
			clip: undefined,
			crop: undefined,
			duration: 3_000_000,
		});
		expect(keyframesOf(base, frame).columns.opacity).toBeUndefined();
		const x = keyframesOf(base, frame).columns.x as Keyframe[];
		const w = commonKeyframesOf(
			{ x: [...x, { at_us: 1_000_000, value: 0.3, interp: "linear" }] },
			base,
			frame,
			"seg",
		) as { property_type: string }[];
		expect(w.map((e) => e.property_type)).toEqual([
			"KFTypePositionX",
			"KFTypeAlpha",
		]);
		expect(w[1]).toEqual(alpha as never);
	});

	// #1306, 3b1f011c4. Removing a readable column drops only that native entry, with unrecognized entries retained verbatim.
	test("removing any subset of readable motion columns preserves the other native entries", () => {
		const named = [
			["x", "KFTypePositionX"],
			["y", "KFTypePositionY"],
			["opacity", "KFTypeAlpha"],
		] as const;
		const frame = keyframeFrame({
			clip: undefined,
			crop: undefined,
			duration: 3_000_000,
		});
		const known = named.map(([name, type]) =>
			entry(name, type, [
				key(`${name}-a`, 0, 0.25),
				key(`${name}-b`, 1000000, 0.75),
			]),
		);
		const opaque = entry("opaque", "NativeOnly", [
			key("original", 2000000, 71),
		]);
		const base = [opaque, ...known];
		const original = keyframesOf(base, frame).columns;
		expect(Object.keys(original).sort()).toEqual(
			named.map(([name]) => name).sort(),
		);
		for (let mask = 0; mask < 1 << named.length; mask++) {
			const edits = { ...original };
			for (const [i, [name]] of named.entries())
				if (!(mask & (1 << i))) delete edits[name];
			const actual = commonKeyframesOf(edits, base, frame, "seg");
			expect(actual, `mask ${mask}`).toEqual([
				opaque,
				...known.filter((_, i) => mask & (1 << i)),
			]);
		}
	});

	// #1306 (3b1f011c4): position keys that round to the timeline grid keep their source spelling on unrelated inserts.
	test("inserting at a representable time preserves neighboring keys one microsecond off their grid", () => {
		for (let speed = 2; speed <= 6; speed++) {
			const keys = [
				key("b1", speed * 100_000 + 1, 0.1),
				key("b2", speed * 600_000 + 1, 0.8),
			];
			const old = [entry("x", "KFTypePositionX", keys)];
			const frame = keyframeFrame({
				clip: undefined,
				crop: undefined,
				duration: 1_000_000,
				source: { start: 0, duration: speed * 1_000_000 },
			});
			const columns = keyframesOf(old, frame).columns;
			const x = [
				...(columns.x ?? []),
				{ at_us: 400_000, value: 0.4, interp: "linear" as const },
			].sort((a, b) => a.at_us - b.at_us);
			const out = commonKeyframesOf({ x }, old, frame, "seg") as {
				keyframe_list: { id: string; time_offset: number }[];
			}[];
			const saved = out[0]?.keyframe_list ?? [];
			expect(saved).toHaveLength(3);
			for (const k of keys) expect(saved.find((s) => s.id === k.id)).toEqual(k);
			expect(saved.some((k) => k.time_offset === speed * 400_000)).toBe(true);
		}
	});

	test("at speed 3 the untouched keyframes keep their time, id and keys byte for byte when one is added", () => {
		const keys = [
			key("b1", 100, 0.1),
			key("b2", 1_000_001, 0.2),
			key("b3", 7_000_000, 0.3),
		];
		const base = [entry("fake-x", "KFTypePositionX", keys)];
		const frame = keyframeFrame({
			clip: undefined,
			crop: undefined,
			duration: 2_500_000,
			source: { start: 0, duration: 7_500_000 },
		});
		const col = keyframesOf(base, frame).columns.x as Keyframe[];
		expect(col.length).toBe(3);
		const next = [
			...col,
			{ at_us: 1_500_000, value: 0.9, interp: "linear" as const },
		].sort((a, b) => a.at_us - b.at_us);
		const w = commonKeyframesOf({ x: next }, base, frame, "seg") as {
			keyframe_list: { id: string; time_offset: number }[];
		}[];
		const list = w[0]?.keyframe_list ?? [];
		expect(list.length).toBe(4);
		for (const k of keys)
			expect(list.find((o) => o.id === k.id)).toEqual(k as never);
		expect(list.find((o) => o.time_offset === 4_500_000)).toBeDefined();
	});
});
