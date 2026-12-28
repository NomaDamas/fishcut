// 속도, 곡선 속도, 조정, 혼합 모드 and 키프레임 곡선 commands (#1160). Each is one command, so one history entry.
import { describe, expect, test } from "bun:test";
import {
	deepFreeze,
	findSegment,
	parseDocument,
	type Segment,
	serializeDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { History } from "../history/index.ts";
import type { Json } from "../kernel/index.ts";
import { averageSpeed, sourceTime, sourceTimeExact } from "../planner/index.ts";
import { EASING_PRESET_NAMES, EASING_PRESETS } from "../planner/keyframes.ts";
import { kinds, sampleDocument } from "../test/fixtures/sample-document.ts";
import {
	type Actor,
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const start = (): VideoDocument => deepFreeze(sampleDocument());

function ok(
	doc: VideoDocument,
	input: Command | Command[],
	actor: Actor = "human",
) {
	const r = runner.apply(doc, input, { actor });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r;
}

function code(doc: VideoDocument, input: Command): string | undefined {
	const r = runner.apply(doc, input);
	expect(r.ok).toBe(false);
	return r.errors[0]?.code;
}

function seg(doc: VideoDocument, id: string): Segment {
	const found = findSegment(doc, id);
	if (!found) throw new Error(`no ${id}`);
	return found.segment;
}

/** The sample's main track with the magnet on (seg_clip_a 0-2 s, seg_clip_b 2-4 s). */
function magnetDoc(): VideoDocument {
	return ok(start(), {
		type: "track.set_main",
		params: { track_id: "trk_main" },
	}).doc;
}

describe("속도: segment.set_speed", () => {
	// covers(command): segment-speed
	test("2x halves the length, keeps the asset range, stretches keyframes and stores keep_pitch false", () => {
		let doc = ok(start(), {
			type: "keyframe.set",
			params: {
				segment_id: "seg_clip_a",
				prop: "opacity",
				at_us: 2_000_000,
				value: 0.5,
			},
		}).doc;
		const r = ok(doc, {
			type: "segment.set_speed",
			params: { segment_id: "seg_clip_a", speed: 2, keep_pitch: false },
		});
		doc = r.doc;
		const a = seg(doc, "seg_clip_a");
		expect(a.duration_us).toBe(1_000_000);
		expect(a.source).toEqual({ in_us: 1_000_000, out_us: 3_000_000 });
		expect(a.keyframes?.opacity?.map((k) => k.at_us)).toEqual([1_000_000]);
		expect(a.props.keep_pitch).toBe(false);
		expect(sourceTime(a, 500_000)).toBe(2_000_000);
		expect(a.edited).toMatchObject({
			duration_us: true,
			"props.keep_pitch": true,
		});
		// keep_pitch true goes back to the absent default
		doc = ok(doc, {
			type: "segment.set_speed",
			params: { segment_id: "seg_clip_a", speed: 2, keep_pitch: true },
		}).doc;
		expect("keep_pitch" in seg(doc, "seg_clip_a").props).toBe(false);
		// keep_pitch alone keeps the length and a speed curve
		const curved = ok(doc, {
			type: "segment.set_speed_curve",
			params: {
				segment_id: "seg_clip_a",
				points: [
					{ x: 0, speed: 1 },
					{ x: 1, speed: 3 },
				],
			},
		}).doc;
		const pitched = ok(curved, {
			type: "segment.set_speed",
			params: { segment_id: "seg_clip_a", keep_pitch: false },
		}).doc;
		expect(seg(pitched, "seg_clip_a").keyframes?.speed).toEqual(
			seg(curved, "seg_clip_a").keyframes?.speed,
		);
		expect(seg(pitched, "seg_clip_a").props.keep_pitch).toBe(false);
		expect(
			code(doc, {
				type: "segment.set_speed",
				params: { segment_id: "seg_clip_a" },
			}),
		).toBe("bad_params");
		// without the magnet the next segment stays where it was
		expect(seg(doc, "seg_clip_b").at_us).toBe(2_000_000);
	});

	// covers(command): segment-speed
	test("on the magnet main track the segments after it follow the new length", () => {
		const doc = ok(magnetDoc(), {
			type: "segment.set_speed",
			params: { segment_id: "seg_clip_a", speed: 0.5 },
		}).doc;
		expect(seg(doc, "seg_clip_a").duration_us).toBe(4_000_000);
		expect(seg(doc, "seg_clip_b").at_us).toBe(4_000_000);
	});

	test("the same speed is no change; out of range, a text segment and the speed column are refused", () => {
		const doc = start();
		const same = runner.apply(doc, {
			type: "segment.set_speed",
			params: { segment_id: "seg_clip_a", speed: 1 },
		});
		expect(same.ok && same.doc).toBe(doc);
		expect(
			code(doc, {
				type: "segment.set_speed",
				params: { segment_id: "seg_clip_a", speed: 101 },
			}),
		).toBe("bad_params");
		expect(
			code(doc, {
				type: "segment.set_speed",
				params: { segment_id: "seg_title", speed: 2 },
			}),
		).toBe("bad_params");
		expect(
			code(doc, {
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "speed",
					at_us: 0,
					value: 2,
				},
			}),
		).toBe("bad_params");
	});
});

describe("곡선 속도: segment.set_speed_curve", () => {
	// covers(command): segment-speed-curve
	test("a 1x -> 3x ramp: length = range / mean speed, the whole range plays, the source moves faster later", () => {
		let doc = ok(start(), {
			type: "segment.set_speed_curve",
			params: {
				segment_id: "seg_clip_a",
				points: [
					{ x: 0, speed: 1 },
					{ x: 1, speed: 3 },
				],
			},
		}).doc;
		const a = seg(doc, "seg_clip_a");
		// range 2 s, mean speed 2 -> 1 s
		expect(a.duration_us).toBe(1_000_000);
		expect(a.keyframes?.speed?.map((k) => [k.at_us, k.value])).toEqual([
			[0, 1],
			[1_000_000, 3],
		]);
		expect(sourceTime(a, 0)).toBe(1_000_000);
		expect(sourceTime(a, 1_000_000)).toBe(3_000_000);
		// the integral of 1 -> 2 over the first half is 0.75 of the total 2: 1 s + 2 s * 0.375
		expect(Math.abs(sourceTime(a, 500_000) - 1_750_000)).toBeLessThan(1_000);
		// null removes the curve and keeps the length (constant speed)
		doc = ok(doc, {
			type: "segment.set_speed_curve",
			params: { segment_id: "seg_clip_a", points: null },
		}).doc;
		expect(seg(doc, "seg_clip_a").keyframes).toBeUndefined();
		expect(seg(doc, "seg_clip_a").duration_us).toBe(1_000_000);
	});

	// covers(command): segment-speed-curve
	test("split and trim of a curved segment keep playing the same source moments", () => {
		const curved = ok(start(), {
			type: "segment.set_speed_curve",
			params: {
				segment_id: "seg_clip_a",
				points: [
					{ x: 0, speed: 0.5 },
					{ x: 0.5, speed: 4, easing: "ease_in_out" },
					{ x: 1, speed: 1 },
				],
			},
		}).doc;
		const whole = seg(curved, "seg_clip_a");
		const cut = Math.round(whole.duration_us * 0.4);
		const split = ok(curved, {
			type: "segment.split",
			params: { segment_id: "seg_clip_a", at_us: cut, new_id: "seg_r" },
		}).doc;
		const left = seg(split, "seg_clip_a");
		const right = seg(split, "seg_r");
		expect(left.source?.out_us).toBe(sourceTime(whole, cut));
		expect(right.source?.in_us).toBe(sourceTime(whole, cut));
		for (const t of [0, 0.25, 0.5, 0.9].map((f) => Math.round(f * cut)))
			expect(Math.abs(sourceTime(left, t) - sourceTime(whole, t))).toBeLessThan(
				3_000,
			);
		const rest = right.duration_us;
		for (const t of [0.1, 0.5, 0.8].map((f) => Math.round(f * rest)))
			expect(
				Math.abs(sourceTime(right, t) - sourceTime(whole, cut + t)),
			).toBeLessThan(3_000);
		const trimmed = ok(curved, {
			type: "segment.trim",
			params: { segment_id: "seg_clip_a", edge: "end", to_us: cut },
		}).doc;
		expect(seg(trimmed, "seg_clip_a").source?.out_us).toBe(
			sourceTime(whole, cut),
		);
	});

	test("points must rise inside 0..1 with speeds in range", () => {
		const doc = start();
		for (const points of [
			[{ x: 0, speed: 1 }],
			[
				{ x: 0.5, speed: 1 },
				{ x: 0.5, speed: 2 },
			],
			[
				{ x: 0, speed: 1 },
				{ x: 1, speed: 0.01 },
			],
		])
			expect(
				code(doc, {
					type: "segment.set_speed_curve",
					params: { segment_id: "seg_clip_a", points },
				}),
			).toBe("bad_params");
	});
});

describe("혼합 모드 and 조정", () => {
	// covers(command): segment-blend
	test("set_blend stores a blend mode on video and text; null goes back to normal; unknown names fail", () => {
		let doc = ok(start(), [
			{
				type: "segment.set_blend",
				params: { segment_id: "seg_clip_a", props: { blend: "screen" } },
			},
			{
				type: "segment.set_blend",
				params: { segment_id: "seg_title", props: { blend: "multiply" } },
			},
		]).doc;
		expect(seg(doc, "seg_clip_a").props.blend).toBe("screen");
		expect(seg(doc, "seg_title").props.blend).toBe("multiply");
		doc = ok(doc, {
			type: "segment.set_blend",
			params: { segment_id: "seg_clip_a", props: { blend: null } },
		}).doc;
		expect("blend" in seg(doc, "seg_clip_a").props).toBe(false);
		expect(
			code(doc, {
				type: "segment.set_blend",
				params: { segment_id: "seg_clip_a", props: { blend: "add" } },
			}),
		).toBe("bad_value");
		expect(
			code(doc, {
				type: "segment.set_blend",
				params: { segment_id: "seg_voice", props: { blend: "screen" } },
			}),
		).toBe("bad_params");
	});

	// covers(command): segment-adjust
	test("set_adjust stores colour adjustments in -1..1 that take keyframes; audio has none", () => {
		let doc = ok(start(), {
			type: "segment.set_adjust",
			params: {
				segment_id: "seg_clip_a",
				props: { brightness: 0.2, temperature: -0.5, shadows: 0.3 },
			},
		}).doc;
		expect(seg(doc, "seg_clip_a").props).toMatchObject({
			brightness: 0.2,
			temperature: -0.5,
			shadows: 0.3,
		});
		doc = ok(doc, {
			type: "keyframe.set",
			params: {
				segment_id: "seg_clip_a",
				prop: "saturation",
				at_us: 0,
				value: -1,
			},
		}).doc;
		expect(seg(doc, "seg_clip_a").keyframes?.saturation?.[0]?.value).toBe(-1);
		expect(
			code(doc, {
				type: "segment.set_adjust",
				params: { segment_id: "seg_clip_a", props: { contrast: 2 } },
			}),
		).toBe("out_of_range");
		expect(
			code(doc, {
				type: "segment.set_adjust",
				params: { segment_id: "seg_voice", props: { brightness: 0.1 } },
			}),
		).toBe("bad_params");
		expect(
			code(doc, {
				type: "segment.set_adjust",
				params: { segment_id: "seg_clip_a", props: { blend: "screen" } },
			}),
		).toBe("bad_params");
	});
});

describe("키프레임 곡선: keyframe.move and keyframe.set_easing", () => {
	const twoKeys = (): VideoDocument =>
		ok(start(), [
			{
				type: "keyframe.set",
				params: { segment_id: "seg_clip_a", prop: "x", at_us: 0, value: 0 },
			},
			{
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "x",
					at_us: 1_000_000,
					value: 1,
				},
			},
		]).doc;

	// covers(command): keyframe-easing, keyframe-value-graph
	test("set_easing writes a preset's curve or a custom bezier; linear drops the bezier", () => {
		let doc = ok(twoKeys(), {
			type: "keyframe.set_easing",
			params: {
				segment_id: "seg_clip_a",
				prop: "x",
				at_us: 0,
				easing: "ease_in",
			},
		}).doc;
		expect(seg(doc, "seg_clip_a").keyframes?.x?.[0]).toEqual({
			at_us: 0,
			value: 0,
			interp: "bezier",
			bezier: [0.42, 0, 1, 1],
		});
		doc = ok(doc, {
			type: "keyframe.set_easing",
			params: {
				segment_id: "seg_clip_a",
				prop: "x",
				at_us: 0,
				easing: "custom",
				bezier: [0.1, 0.8, 0.2, 1],
			},
		}).doc;
		expect(seg(doc, "seg_clip_a").keyframes?.x?.[0]?.bezier).toEqual([
			0.1, 0.8, 0.2, 1,
		]);
		doc = ok(doc, {
			type: "keyframe.set_easing",
			params: {
				segment_id: "seg_clip_a",
				prop: "x",
				at_us: 0,
				easing: "linear",
			},
		}).doc;
		expect(seg(doc, "seg_clip_a").keyframes?.x?.[0]).toEqual({
			at_us: 0,
			value: 0,
			interp: "linear",
		});
		expect(
			code(doc, {
				type: "keyframe.set_easing",
				params: {
					segment_id: "seg_clip_a",
					prop: "x",
					at_us: 0,
					easing: "custom",
					bezier: [1.5, 0, 0, 1],
				},
			}),
		).toBe("bad_keyframe");
		expect(
			code(doc, {
				type: "keyframe.set_easing",
				params: {
					segment_id: "seg_clip_a",
					prop: "x",
					at_us: 5,
					easing: "hold",
				},
			}),
		).toBe("not_found");
	});

	// covers(command): keyframe-easing
	test("move takes a keyframe to a new time; onto another keyframe it replaces it; outside the segment fails", () => {
		let doc = ok(twoKeys(), {
			type: "keyframe.move",
			params: {
				segment_id: "seg_clip_a",
				prop: "x",
				at_us: 1_000_000,
				to_us: 1_500_000,
			},
		}).doc;
		expect(seg(doc, "seg_clip_a").keyframes?.x?.map((k) => k.at_us)).toEqual([
			0, 1_500_000,
		]);
		doc = ok(doc, {
			type: "keyframe.move",
			params: {
				segment_id: "seg_clip_a",
				prop: "x",
				at_us: 1_500_000,
				to_us: 0,
			},
		}).doc;
		expect(
			seg(doc, "seg_clip_a").keyframes?.x?.map((k) => [k.at_us, k.value]),
		).toEqual([[0, 1]]);
		expect(
			code(doc, {
				type: "keyframe.move",
				params: {
					segment_id: "seg_clip_a",
					prop: "x",
					at_us: 0,
					to_us: 3_000_000,
				},
			}),
		).toBe("bad_params");
	});
});

describe("속도 효과: segment.set_speed_effect", () => {
	// covers(command): segment-speed-effect
	test("an effect sets its ramp (the length follows) and its id; a new speed or curve takes it away; null clears both", () => {
		const r = ok(start(), {
			type: "segment.set_speed_effect",
			params: { segment_id: "seg_clip_a", effect: "blur_shake" },
		});
		let a = seg(r.doc, "seg_clip_a");
		expect(a.props.speed_effect).toBe("blur_shake");
		expect(a.keyframes?.speed?.map((k) => k.value)).toEqual([1, 1, 4, 1, 1]);
		expect(a.duration_us).toBeLessThan(2_000_000);
		expect(a.source).toEqual({ in_us: 1_000_000, out_us: 3_000_000 });
		// null: the curve and the effect go, the length stays
		const off = ok(r.doc, {
			type: "segment.set_speed_effect",
			params: { segment_id: "seg_clip_a", effect: null },
		}).doc;
		a = seg(off, "seg_clip_a");
		expect(a.props.speed_effect).toBeUndefined();
		expect(a.keyframes?.speed).toBeUndefined();
		expect(a.duration_us).toBe(seg(r.doc, "seg_clip_a").duration_us);
		// a constant speed or a hand-made curve replaces the effect's curve, so the effect goes too
		for (const change of [
			{
				type: "segment.set_speed",
				params: { segment_id: "seg_clip_a", speed: 2 },
			},
			{
				type: "segment.set_speed_curve",
				params: {
					segment_id: "seg_clip_a",
					points: [
						{ x: 0, speed: 1 },
						{ x: 1, speed: 2 },
					],
				},
			},
		] as Command[])
			expect(
				seg(ok(r.doc, change).doc, "seg_clip_a").props.speed_effect,
			).toBeUndefined();
		expect(
			code(start(), {
				type: "segment.set_speed_effect",
				params: { segment_id: "seg_clip_a", effect: "sparkle" },
			}),
		).toBe("bad_params");
	});

	test("the one-sided 조정 (sharpen, clarity, grain, fade) refuse values under 0", () => {
		const ok1 = ok(start(), {
			type: "segment.set_adjust",
			params: {
				segment_id: "seg_clip_a",
				props: { grain: 0.4, vignette: -0.3 },
			},
		}).doc;
		expect(seg(ok1, "seg_clip_a").props).toMatchObject({
			grain: 0.4,
			vignette: -0.3,
		});
		expect(
			code(start(), {
				type: "segment.set_adjust",
				params: { segment_id: "seg_clip_a", props: { grain: -0.2 } },
			}),
		).toBeDefined();
	});
});

describe("keyframe.set on an existing keyframe", () => {
	// #1160, a5c7f7fec. Editing a value leaves the interpolation and its control points unchanged at every time.
	test("value-only keyframe edits preserve every easing preset and custom handle pair", () => {
		for (const easing of [...EASING_PRESET_NAMES, "custom"] as const) {
			for (const at_us of [1, 100_003, 499_999]) {
				const key = { segment_id: "seg_clip_a", prop: "opacity", at_us };
				const custom = [0.14, 0.85, 0.73, 0.95] as const;
				const before = ok(start(), [
					{ type: "keyframe.set", params: { ...key, value: 0.1 } },
					{
						type: "keyframe.set_easing",
						params: {
							...key,
							easing,
							...(easing === "custom" ? { bezier: custom } : {}),
						},
					},
				]).doc;
				const expected =
					easing === "custom"
						? { interp: "bezier" as const, bezier: custom }
						: EASING_PRESETS[easing];
				let doc = before;
				for (const value of [0.2, 0.7, 0.35]) {
					doc = ok(doc, {
						type: "keyframe.set",
						params: { ...key, value },
					}).doc;
					expect(seg(doc, "seg_clip_a").keyframes?.opacity).toEqual([
						{ at_us, value, ...expected },
					]);
				}
			}
		}
	});

	// covers(command): keyframes, keyframe-copy-delete
	test("a new value keeps the keyframe's curve; naming an interp replaces it (a pasted copy names its own)", () => {
		let doc = ok(start(), [
			{
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "opacity",
					at_us: 0,
					value: 0,
				},
			},
			{
				type: "keyframe.set_easing",
				params: {
					segment_id: "seg_clip_a",
					prop: "opacity",
					at_us: 0,
					easing: "back_out",
				},
			},
		]).doc;
		doc = ok(doc, {
			type: "keyframe.set",
			params: {
				segment_id: "seg_clip_a",
				prop: "opacity",
				at_us: 0,
				value: 0.5,
			},
		}).doc;
		const k = seg(doc, "seg_clip_a").keyframes?.opacity?.[0];
		expect(k).toMatchObject({
			value: 0.5,
			interp: "bezier",
			bezier: [0.34, 1.56, 0.64, 1],
		});
		doc = ok(doc, {
			type: "keyframe.set",
			params: {
				segment_id: "seg_clip_a",
				prop: "opacity",
				at_us: 0,
				value: 0.5,
				interp: "linear",
			},
		}).doc;
		expect(seg(doc, "seg_clip_a").keyframes?.opacity?.[0]).toEqual({
			at_us: 0,
			value: 0.5,
			interp: "linear",
		});
		// 삭제: the last keyframe of a column takes the column away
		doc = ok(doc, {
			type: "keyframe.remove",
			params: { segment_id: "seg_clip_a", prop: "opacity", at_us: 0 },
		}).doc;
		expect(seg(doc, "seg_clip_a").keyframes?.opacity).toBeUndefined();
	});
});

test("splitting inside an eased speed ramp keeps its source positions and continuous audio boundaries", () => {
	const id = "seg_clip_b";
	const doc = ok(start(), {
		type: "segment.set_speed_curve",
		params: {
			segment_id: id,
			points: [
				{ x: 0, speed: 0.1, easing: "cubic_in" },
				{ x: 1, speed: 4 },
			],
		},
	}).doc;
	const original = seg(doc, id);
	const splitOffset = Math.floor(original.duration_us / 2);
	const cut = original.at_us + splitOffset;
	const divided = ok(doc, {
		type: "segment.split",
		params: { segment_id: id, at_us: cut, new_id: "right" },
	}).doc;
	const left = seg(divided, id);
	const right = seg(divided, "right");
	const trimmedDoc = ok(doc, {
		type: "segment.trim",
		params: { segment_id: id, edge: "start", to_us: cut },
	}).doc;
	const trimmed = seg(trimmedDoc, id);
	expect(left.source?.out_us).toBe(right.source?.in_us);
	expect(sourceTime(right, right.duration_us)).toBe(
		sourceTime(original, original.duration_us),
	);
	const at = (t: number) =>
		t < splitOffset ? sourceTime(left, t) : sourceTime(right, t - splitOffset);
	// The original cut was 126,320 µs early here. The retained clock gives the original integer and sub-sample time.
	expect(Math.abs(at(1_668_367) - sourceTime(original, 1_668_367))).toBe(0);
	let worstUs = 0;
	for (let i = 0; i <= 10_000; i++) {
		const t = Math.round((i * original.duration_us) / 10_000);
		const expected = sourceTime(original, t);
		worstUs = Math.max(worstUs, Math.abs(at(t) - expected));
		if (t >= splitOffset)
			worstUs = Math.max(
				worstUs,
				Math.abs(sourceTime(trimmed, t - splitOffset) - expected),
			);
	}
	expect(worstUs).toBe(0);
	// Pick each timeline frame in this fixture (30 fps); the restored curve selects the same source frame.
	for (let frame = 0; frame * 1_000_000 < original.duration_us * 30; frame++) {
		const t = Math.floor((frame * 1_000_000) / 30);
		expect(Math.floor((at(t) * 30) / 1_000_000)).toBe(
			Math.floor((sourceTime(original, t) * 30) / 1_000_000),
		);
	}
	const twice = ok(divided, {
		type: "segment.split",
		params: {
			segment_id: "right",
			at_us: cut + Math.floor(right.duration_us / 2),
			new_id: "tail",
		},
	}).doc;
	const recovered = parseDocument(serializeDocument(twice), { kinds });
	if (!recovered.ok) throw new Error(JSON.stringify(recovered.errors));
	const parts = [id, "right", "tail"].map((name) => seg(recovered.doc, name));
	for (const part of parts) {
		for (const local of [
			0,
			0.25,
			Math.floor(part.duration_us / 2),
			part.duration_us,
		]) {
			expect(sourceTimeExact(part, local)).toBe(
				sourceTimeExact(original, part.at_us - original.at_us + local),
			);
		}
	}
	const restoredStart = seg(
		ok(trimmedDoc, {
			type: "segment.trim",
			params: { segment_id: id, edge: "start", to_us: original.at_us },
		}).doc,
		id,
	);
	expect(restoredStart.keyframes?.speed).toEqual(original.keyframes?.speed);
	expect(sourceTime(restoredStart, splitOffset)).toBe(
		sourceTime(original, splitOffset),
	);
	const ranges = parts.map((part) => {
		if (!part.source) throw new Error("expected timed video");
		return part.source;
	});
	expect(ranges[0]?.out_us).toBe(ranges[1]?.in_us);
	expect(ranges[1]?.out_us).toBe(ranges[2]?.in_us);
	expect(
		ranges.reduce((sum, range) => sum + range.out_us - range.in_us, 0),
	).toBe(sourceTime(original, original.duration_us) - sourceTime(original, 0));
});

test("a sliced media clock survives save, move, copy, subslice and undo; source or speed edits establish a new clock", () => {
	const id = "seg_clip_b";
	const original = ok(start(), {
		type: "segment.set_source",
		params: { segment_id: id, in_us: 0, out_us: 100000, duration_us: 1000000 },
	}).doc;
	const segment = seg(original, id);
	const history = new History(runner, original);
	const meta = { actor: "human", label: "slice" } as const;
	const offset = 333333;
	expect(
		history.apply(
			{
				type: "segment.split",
				params: {
					segment_id: id,
					at_us: segment.at_us + offset,
					new_id: "piece",
				},
			},
			meta,
		).ok,
	).toBe(true);
	const piece = seg(history.doc, "piece");
	expect(piece.source_clock?.offset_us).toBe(offset);
	history.undo();
	expect(history.doc).toBe(original);
	history.redo();
	const loaded = parseDocument(serializeDocument(history.doc), { kinds });
	if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
	const moved = ok(loaded.doc, {
		type: "segment.move",
		params: { segment_id: "piece", at_us: 6000000 },
	}).doc;
	const placed = seg(moved, "piece");
	const copied = ok(moved, {
		type: "segment.paste",
		params: {
			segment: {
				kind: placed.kind,
				asset_id: placed.asset_id,
				duration_us: placed.duration_us,
				source: placed.source as unknown as Json,
				source_clock: placed.source_clock as unknown as Json,
			},
			id: "copy",
			to: "overlay",
			at_us: 0,
		},
	}).doc;
	const trimmed = ok(copied, {
		type: "segment.trim",
		params: { segment_id: "copy", edge: "start", to_us: 1234 },
	}).doc;
	const shortened = seg(trimmed, "copy");
	expect(shortened.source_clock?.offset_us).toBe(offset + 1234);
	for (const local of [0, 0.5, 17, 1024.25, 33333, 177777]) {
		expect(sourceTimeExact(placed, local)).toBe(
			sourceTimeExact(segment, offset + local),
		);
		expect(sourceTimeExact(shortened, local)).toBe(
			sourceTimeExact(segment, offset + 1234 + local),
		);
	}
	const newRange = seg(
		ok(trimmed, {
			type: "segment.set_source",
			params: {
				segment_id: "copy",
				in_us: 40000,
				out_us: 80000,
				duration_us: 40000,
			},
		}).doc,
		"copy",
	);
	expect(newRange.source_clock).toBeUndefined();
	expect(sourceTime(newRange, 55)).toBe(40055);
	const newSpeed = seg(
		ok(trimmed, {
			type: "segment.set_speed",
			params: { segment_id: "copy", speed: 2 },
		}).doc,
		"copy",
	);
	expect(newSpeed.source_clock).toBeUndefined();
	expect(sourceTime(newSpeed, 100)).toBe((shortened.source?.in_us ?? 0) + 200);
});

test("unrepresentable native ranges and speed keys are rejected without changing the project", () => {
	const doc = ok(start(), {
		type: "segment.set_source",
		params: {
			segment_id: "seg_clip_b",
			in_us: 0,
			out_us: 100000,
			duration_us: 1000000,
		},
	}).doc;
	const result = runner.apply(doc, {
		type: "segment.split",
		params: { segment_id: "seg_clip_b", at_us: 2000001, new_id: "right" },
	});
	expect(result.ok).toBe(false);
	expect(result.errors[0]?.message).toContain("empty rounded source range");
	expect(result.doc).toBe(doc);

	const undershoot = ok(start(), {
		type: "segment.set_speed_curve",
		params: {
			segment_id: "seg_clip_b",
			points: [
				{ x: 0, speed: 0.1, easing: "back_in" },
				{ x: 1, speed: 8 },
			],
		},
	}).doc;
	const curved = seg(undershoot, "seg_clip_b");
	const refused = runner.apply(undershoot, {
		type: "segment.split",
		params: {
			segment_id: curved.id,
			at_us: curved.at_us + Math.floor(curved.duration_us * 0.337),
			new_id: "right",
		},
	});
	expect(refused.errors[0]?.message).toContain(
		"outside the editable speed range",
	);
	expect(refused.doc).toBe(undershoot);
});

test("resubmitting a sliced range or constant speed keeps its exact source frame", () => {
	const id = "seg_clip_b";
	const parent = ok(start(), {
		type: "segment.set_source",
		params: {
			segment_id: id,
			in_us: 1000000,
			out_us: 5000001,
			duration_us: 3000000,
		},
	}).doc;
	const cut = ok(parent, {
		type: "segment.split",
		params: {
			segment_id: id,
			at_us: seg(parent, id).at_us + 700001,
			new_id: "tail",
		},
	}).doc;
	const child = seg(cut, id);
	const range = child.source;
	if (!range) throw new Error("expected timed fixture");
	expect(range).toEqual({ in_us: 1000000, out_us: 1933335 });
	const speed = averageSpeed(child);
	const reapplications: Command[] = [
		{ type: "segment.set_source", params: { segment_id: id, ...range } },
		{
			type: "segment.set_source",
			params: { segment_id: id, ...range, duration_us: child.duration_us },
		},
		{ type: "segment.set_speed", params: { segment_id: id, speed } },
		{
			type: "segment.set_speed",
			params: { segment_id: id, speed, keep_pitch: true },
		},
	];
	for (const command of reapplications) {
		const result = ok(cut, command);
		expect(result.doc).toBe(cut);
		expect(result.changed_ids).toEqual([]);
		expect(sourceTime(seg(result.doc, id), 350002)).toBe(1466669);
		expect(
			Math.floor((sourceTime(seg(result.doc, id), 400000) * 30) / 1000000),
		).toBe(45);
	}
	const pitch = seg(
		ok(cut, {
			type: "segment.set_speed",
			params: { segment_id: id, speed, keep_pitch: false },
		}).doc,
		id,
	);
	expect(pitch.props.keep_pitch).toBe(false);
	expect(pitch.source_clock).toBe(child.source_clock);
	const roundedRate = (range.out_us - range.in_us) / child.duration_us;
	expect(roundedRate).not.toBe(speed);
	const reset = seg(
		ok(cut, {
			type: "segment.set_speed",
			params: { segment_id: id, speed: roundedRate },
		}).doc,
		id,
	);
	expect(reset.duration_us).toBe(child.duration_us);
	expect(reset.source_clock).toBeUndefined();
	expect(Math.floor((sourceTime(reset, 400000) * 30) / 1000000)).toBe(46);
});

test("retaining an eased range and explicitly choosing a constant speed are distinct edits", () => {
	const id = "seg_clip_b";
	const curved = ok(start(), {
		type: "segment.set_speed_curve",
		params: {
			segment_id: id,
			points: [
				{ x: 0, speed: 1 },
				{ x: 1, speed: 3 },
			],
		},
	}).doc;
	const cut = ok(curved, {
		type: "segment.split",
		params: {
			segment_id: id,
			at_us: seg(curved, id).at_us + 400000,
			new_id: "tail",
		},
	}).doc;
	const child = seg(cut, id);
	expect(
		ok(cut, {
			type: "segment.set_source",
			params: { segment_id: id, ...child.source },
		}).doc,
	).toBe(cut);
	const flattened = seg(
		ok(cut, {
			type: "segment.set_speed",
			params: { segment_id: id, speed: averageSpeed(child) },
		}).doc,
		id,
	);
	expect(flattened.keyframes?.speed).toBeUndefined();
	expect(flattened.source_clock).toBeUndefined();
});
