import { expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import {
	createDocument,
	createSegment,
	type Segment,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import {
	curveMean,
	localTimeAtSource,
	sourceClockSlice,
	sourceTime,
	sourceTimeExact,
} from "./speed.ts";
import { frameStartUs } from "./time.ts";

test("a hold discontinuity contributes the exact time at each speed", () => {
	const keys = [
		{ at_us: 0, value: 0.1, interp: "hold" },
		{ at_us: 413000, value: 4, interp: "hold" },
		{ at_us: 1000000, value: 4, interp: "linear" },
	] as const;
	expect(curveMean(keys, 1000000)).toBeCloseTo(0.413 * 0.1 + 0.587 * 4, 12);
});

test("splitting a ten-minute source with a speed jump and asymmetric easing preserves the source clock", () => {
	const fps = { num: 30, den: 1 };
	const runner = new CommandRunner(
		createDefaultKinds(),
		createDefaultCommands(),
	);
	const duration = 600000000;
	const input = runner.apply(createDocument({ name: "speed" }), [
		{ type: "track.add", params: { id: "t", type: "visual" } },
		{
			type: "segment.add",
			params: {
				track_id: "t",
				id: "s",
				at_us: 0,
				duration_us: duration,
				asset: {
					id: "a",
					kind: "video",
					source: {
						root: "project",
						path: "media/a.mp4",
						sha256: "a".repeat(64),
					},
					props: { duration_us: duration, width: 640, height: 360 },
				},
			},
		},
		{
			type: "segment.set_speed_curve",
			params: {
				segment_id: "s",
				points: [
					{ x: 0, speed: 0.1, easing: "hold" },
					{ x: 0.317, speed: 8, easing: "ease_in" },
					{ x: 0.733, speed: 0.25, easing: "ease_out" },
					{ x: 1, speed: 4 },
				],
			},
		},
	]);
	if (!input.ok) throw new Error(JSON.stringify(input.errors));
	const original = input.doc.tracks[0]?.segments[0] as Segment;
	const cut = Math.round(original.duration_us * 0.337);
	const result = runner.apply(input.doc, [
		{
			type: "segment.split",
			params: { segment_id: "s", at_us: cut, new_id: "right" },
		},
	]);
	if (!result.ok) throw new Error(JSON.stringify(result.errors));
	const [left, right] = result.doc.tracks[0]?.segments ?? [];
	if (!left || !right) throw new Error("missing split halves");
	for (let i = 0; ; i++) {
		const t = frameStartUs(i, fps);
		if (t >= original.duration_us) break;
		const piece = t < cut ? left : right;
		expect(sourceTime(piece, t - piece.at_us)).toBe(sourceTime(original, t));
		expect(sourceTimeExact(piece, t - piece.at_us + 0.25)).toBe(
			sourceTimeExact(original, t + 0.25),
		);
	}
});

test("an easing overshoot below zero freezes the source until speed is positive again", () => {
	const segment = createSegment(createDefaultKinds(), {
		id: "freeze",
		asset_id: "asset",
		kind: "video",
		at_us: 0,
		duration_us: 1000000,
		source: { in_us: 0, out_us: 5000000 },
	});
	const curved: Segment = {
		...segment,
		keyframes: {
			speed: [
				{
					at_us: 0,
					value: 0.1,
					interp: "bezier",
					bezier: [0.36, 0, 0.66, -0.56],
				},
				{ at_us: 1000000, value: 8, interp: "linear" },
			],
		},
	};
	let previous = 0;
	for (let t = 0; t <= 1000000; t += 1000) {
		const at = sourceTime(curved, t);
		expect(at).toBeGreaterThanOrEqual(previous);
		previous = at;
	}
	expect(sourceTime(curved, 137000)).toBe(sourceTime(curved, 501000));
	expect(sourceTime(curved, 800000)).toBeGreaterThan(
		sourceTime(curved, 501000),
	);
	expect(previous).toBe(5000000);
});

test("all integer instants and quarter-microsecond sample instants survive repeated slicing and outward trims", () => {
	const base = createSegment(createDefaultKinds(), {
		id: "s",
		kind: "video",
		asset_id: "src",
		at_us: 0,
		duration_us: 4096,
		source: { in_us: 10000, out_us: 16431 },
	});
	const keyframes: NonNullable<Segment["keyframes"]> = {
		speed: [
			{ at_us: 0, value: 0.2, interp: "hold" },
			{
				at_us: 722,
				value: 0.8,
				interp: "bezier",
				bezier: [0.3, 0.1, 0.9, 0.7],
			},
			{ at_us: 2077, value: 14, interp: "bezier", bezier: [0.4, 0, 1, 1] },
			{ at_us: 4000, value: 0.5, interp: "linear" },
		],
	};
	const slice = (s: Segment, from: number, to: number): Segment => {
		const clock = sourceClockSlice(s, from);
		return {
			...s,
			at_us: s.at_us + from,
			duration_us: to - from,
			source: { in_us: sourceTime(s, from), out_us: sourceTime(s, to) },
			...(clock ? { source_clock: clock } : {}),
		};
	};
	for (const original of [
		base,
		{ ...base, keyframes },
		{ ...base, source: { in_us: 10000, out_us: 14096 } },
	]) {
		const first = slice(original, 541, 3900);
		const nested = slice(first, 137, 2100);
		const extended = slice(first, -601, 3700);
		for (const piece of [first, nested, extended]) {
			for (let t = 0; t <= piece.duration_us; t++) {
				const sourceLocal = piece.at_us - original.at_us + t;
				expect(sourceTime(piece, t)).toBe(sourceTime(original, sourceLocal));
				expect(sourceTimeExact(piece, t + 0.25)).toBe(
					sourceTimeExact(original, sourceLocal + 0.25),
				);
			}
			const wanted = sourceTimeExact(piece, 800);
			expect(localTimeAtSource(piece, wanted)).toBeCloseTo(800, 9);
			expect(localTimeAtSource(piece, -1)).toBe(0);
			expect(localTimeAtSource(piece, 1e9)).toBe(piece.duration_us);
		}
	}
	expect(
		sourceClockSlice({ ...base, source: { in_us: 10000, out_us: 14096 } }, 100),
	).toBeUndefined();
	expect(() =>
		sourceClockSlice(
			{
				...base,
				source_clock: {
					source: { in_us: 10000, out_us: 16431 },
					duration_us: 4096,
					offset_us: Number.MAX_SAFE_INTEGER,
				},
			},
			1,
		),
	).toThrow(RangeError);
});
