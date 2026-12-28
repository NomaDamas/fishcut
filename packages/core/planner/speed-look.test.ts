// 속도, 음높이 유지, 곡선 속도, 조정 and 혼합 모드 in the planner and the one mix point (#1160).
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import { adjustPixels } from "../compositor/index.ts";
import {
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { audioDocument, RATE, sine } from "../test/fixtures/audio-document.ts";
import { sampleDocument } from "../test/fixtures/sample-document.ts";
import {
	EASING_PRESETS,
	easingOf,
	evaluateKeyframes,
	Planner,
	renderMix,
	SPEED_EFFECTS,
	sourceTime,
	speedEffectStrength,
} from "./index.ts";

const kinds = createDefaultKinds();

function withSegment(
	doc: VideoDocument,
	id: string,
	change: (s: Segment) => Segment,
): VideoDocument {
	const next = {
		...doc,
		tracks: doc.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => (s.id === id ? change(s) : s)),
		})),
	};
	expect(validateDocument(next, kinds)).toEqual([]);
	return next;
}

/** Frequency of the louder channel 0 over [from, to) samples, from zero crossings. */
function hz(ch: Float32Array, from: number, to: number): number {
	let crossings = 0;
	for (let i = from + 1; i < to; i++)
		if ((ch[i - 1] as number) < 0 !== (ch[i] as number) < 0) crossings++;
	return crossings / 2 / ((to - from) / RATE);
}

describe("음높이 유지 and 속도 in the mix", () => {
	const tone = sine(10, 440, 0.25);
	// 1 s of source in 0.5 s: speed 2
	const fast = (props?: { keep_pitch: boolean }) => {
		const doc = audioDocument([
			{ id: "a", at_us: 0, duration_us: 500_000, ...(props ? { props } : {}) },
		]);
		return withSegment(doc, "a", (s) => ({
			...s,
			source: { in_us: 0, out_us: 1_000_000 },
		}));
	};
	const lookup = () => tone;

	// covers(command): segment-speed
	test("by default a 2x voice keeps its pitch; keep_pitch false lets the pitch follow the speed", () => {
		const kept = new Planner(fast());
		expect(kept.audioBlock(0, 512).voices[0]).toMatchObject({
			speed: 2,
			keep_pitch: true,
		});
		const keptOut = renderMix(
			kept,
			lookup,
			{ from: 0, to: RATE / 2 },
			{ channels: 1 },
		);
		expect(
			Math.abs(hz(keptOut[0] as Float32Array, 2400, 21_600) - 440),
		).toBeLessThan(30);
		const follows = new Planner(fast({ keep_pitch: false }));
		expect(follows.audioBlock(0, 512).voices[0]?.keep_pitch).toBeUndefined();
		const followsOut = renderMix(
			follows,
			lookup,
			{ from: 0, to: RATE / 2 },
			{ channels: 1 },
		);
		expect(
			Math.abs(hz(followsOut[0] as Float32Array, 2400, 21_600) - 880),
		).toBeLessThan(10);
	});

	test("at speed 1 a pitch-keeping voice is the plain voice (no flag, the same samples)", () => {
		const doc = audioDocument([{ id: "a", at_us: 0, duration_us: 500_000 }]);
		const p = new Planner(doc);
		expect(p.audioBlock(0, 512).voices[0]?.keep_pitch).toBeUndefined();
	});

	test("the pitch-keeping mix is the same in blocks of any size and after a seek (preview = export)", () => {
		const doc = fast();
		const whole = renderMix(
			new Planner(doc),
			lookup,
			{ from: 0, to: 12_000 },
			{ channels: 1 },
		);
		const small = renderMix(
			new Planner(doc),
			lookup,
			{ from: 0, to: 12_000 },
			{
				channels: 1,
				block: 128,
			},
		);
		const sought = renderMix(
			new Planner(doc),
			lookup,
			{ from: 6000, to: 12_000 },
			{ channels: 1 },
		);
		const w = whole[0] as Float32Array;
		for (const i of [100, 3000, 7777, 11_000]) {
			expect(small[0]?.[i]).toBeCloseTo(w[i] as number, 6);
		}
		// the limiter restarts on a seek; this tone stays under its ceiling, so samples agree
		expect(sought[0]?.[2000]).toBeCloseTo(w[8000] as number, 6);
	});

	// covers(command): segment-speed-curve
	test("a speed curve plays as short pieces of rising speed that follow the curve's source time", () => {
		const doc = withSegment(
			audioDocument([{ id: "a", at_us: 0, duration_us: 1_000_000 }]),
			"a",
			(s) => ({
				...s,
				source: { in_us: 0, out_us: 2_000_000 },
				keyframes: {
					speed: [
						{ at_us: 0, value: 1, interp: "linear" },
						{ at_us: 1_000_000, value: 3, interp: "linear" },
					],
				},
			}),
		);
		const seg = doc.tracks[0]?.segments[0] as Segment;
		const voices = new Planner(doc).audioBlock(24_000, 1024).voices;
		// pieces end on the 128-sample grid of the timeline, even when a block starts between two grid points
		expect(voices.map((v) => v.to - v.from)).toEqual([
			64, 128, 128, 128, 128, 128, 128, 128, 64,
		]);
		const speeds = voices.map((v) => v.speed);
		expect([...speeds].sort((a, b) => a - b)).toEqual(speeds);
		// halfway the curve's speed is 2 (source speed 2 x range 2 s / integral 2 s)
		expect(speeds[0]).toBeCloseTo(2, 1);
		expect(voices[0]?.source_us).toBeCloseTo(sourceTime(seg, 500_000), -1);
		expect(voices.every((v) => v.keep_pitch)).toBe(true);
	});
});

describe("조정 and 혼합 모드 on the draw ops", () => {
	// covers(command): segment-adjust, segment-blend
	test("a video op carries its blend and the adjustments at the instant (keyframes included)", () => {
		const doc = withSegment(sampleDocument(), "seg_clip_a", (s) => ({
			...s,
			props: { ...s.props, blend: "overlay", temperature: 0.4, contrast: 0 },
			keyframes: {
				brightness: [
					{ at_us: 0, value: 0, interp: "linear" },
					{ at_us: 2_000_000, value: 0.5, interp: "linear" },
				],
			},
		}));
		const planner = new Planner(doc);
		const plan = planner.frame(planner.frameAt(1_600_000));
		const op = plan.ops.find((o) => o.segment_id === "seg_clip_a");
		expect(op?.blend).toBe("overlay");
		// contrast 0 is unchanged, so it is left out
		expect(op?.adjust?.temperature).toBe(0.4);
		expect(op?.adjust && "contrast" in op.adjust).toBe(false);
		expect(op?.adjust?.brightness).toBeCloseTo(0.4, 1);
		// a segment without either has neither field (old documents plan as before)
		const b = planner
			.frame(planner.frameAt(2_500_000))
			.ops.find((o) => o.segment_id === "seg_clip_b");
		expect(b && ("blend" in b || "adjust" in b)).toBe(false);
	});
});

describe("키프레임 곡선 presets", () => {
	// covers(command): keyframe-easing
	test("each preset evaluates as its curve and easingOf names it back", () => {
		for (const [name, curve] of Object.entries(EASING_PRESETS)) {
			const column = [
				{ at_us: 0, value: 0, ...curve },
				{ at_us: 1000, value: 1, interp: "linear" as const },
			];
			expect(easingOf(column[0] as never) as string).toBe(name);
			const mid = evaluateKeyframes(column as never, 500);
			if (name === "hold") expect(mid).toBe(0);
			else if (name.endsWith("_in_out")) expect(mid).toBeCloseTo(0.5, 2);
			else if (name.endsWith("_in")) expect(mid).toBeLessThan(0.4);
			else if (name.endsWith("_out")) expect(mid).toBeGreaterThan(0.6);
			else expect(mid).toBeCloseTo(0.5, 2);
		}
		// 17 presets: linear, hold, the three eases and the twelve named families
		expect(Object.keys(EASING_PRESETS)).toHaveLength(17);
		// back goes past the ends: under the start early (in), over the end late (out)
		const back = (name: "back_in" | "back_out", at: number) =>
			evaluateKeyframes(
				[
					{ at_us: 0, value: 0, ...EASING_PRESETS[name] },
					{ at_us: 1000, value: 1, interp: "linear" },
				] as never,
				at,
			);
		expect(back("back_in", 200)).toBeLessThan(0);
		expect(back("back_out", 800)).toBeGreaterThan(1);
		expect(easingOf({ interp: "bezier", bezier: [0.1, 0.2, 0.3, 0.4] })).toBe(
			"custom",
		);
	});
});

describe("조정 per pixel: tone, detail, grain and vignette", () => {
	/** A w x h RGBA picture, each pixel from f(x, y). */
	const picture = (
		w: number,
		h: number,
		f: (x: number, y: number) => number,
	) => {
		const data = new Uint8ClampedArray(w * h * 4);
		for (let y = 0; y < h; y++)
			for (let x = 0; x < w; x++) {
				const i = (y * w + x) * 4;
				const v = f(x, y);
				data.set([v, v, v, 255], i);
			}
		return { data, width: w, height: h };
	};
	const at = (
		p: { data: Uint8ClampedArray; width: number },
		x: number,
		y: number,
	) => p.data[(y * p.width + x) * 4] as number;

	// covers(command): segment-adjust
	test("whites and blacks move the levels, fade lifts black, vignette darkens the corners only", () => {
		const grey = (a: Parameters<typeof adjustPixels>[1], v: number) => {
			const p = picture(9, 9, () => v);
			adjustPixels(p, a);
			return p;
		};
		expect(at(grey({ whites: 0.5 }, 200), 4, 4)).toBeGreaterThan(200);
		expect(at(grey({ blacks: 0.5 }, 0), 4, 4)).toBe(0);
		expect(at(grey({ blacks: -0.5 }, 40), 4, 4)).toBeGreaterThan(40);
		expect(at(grey({ fade: 1 }, 0), 4, 4)).toBeGreaterThan(20);
		const v = grey({ vignette: 1 }, 200);
		expect(at(v, 4, 4)).toBe(200);
		expect(at(v, 0, 0)).toBeLessThan(100);
		expect(at(grey({ vignette: -0.5 }, 100), 0, 0)).toBeGreaterThan(100);
	});

	test("sharpen and clarity make an edge steeper; grain is the same for the same seed and differs per frame", () => {
		const edge = () => picture(40, 40, (x) => (x < 20 ? 80 : 160));
		const plain = edge();
		const sharp = edge();
		adjustPixels(sharp, { sharpen: 1 });
		expect(at(sharp, 19, 20)).toBeLessThan(at(plain, 19, 20));
		expect(at(sharp, 20, 20)).toBeGreaterThan(at(plain, 20, 20));
		const clear = edge();
		adjustPixels(clear, { clarity: 1 });
		expect(at(clear, 20, 20)).toBeGreaterThan(at(plain, 20, 20));
		const grain = (seed: number) => {
			const p = picture(16, 16, () => 128);
			adjustPixels(p, { grain: 1, seed });
			return Array.from(p.data);
		};
		expect(grain(3)).toEqual(grain(3));
		expect(grain(3)).not.toEqual(grain(4));
		expect(new Set(grain(3)).size).toBeGreaterThan(4);
	});

	test("the planner keeps one-sided values in 0..1 and gives grain the frame's seed", () => {
		const doc = withSegment(sampleDocument(), "seg_clip_a", (s) => ({
			...s,
			props: { ...s.props, grain: 0.5, whites: -0.25 },
		}));
		const planner = new Planner(doc);
		const a = planner
			.frame(planner.frameAt(1_500_000))
			.ops.find((o) => o.segment_id === "seg_clip_a");
		const b = planner
			.frame(planner.frameAt(1_600_000))
			.ops.find((o) => o.segment_id === "seg_clip_a");
		expect(a?.adjust).toMatchObject({ grain: 0.5, whites: -0.25 });
		expect(a?.adjust?.seed).not.toBe(b?.adjust?.seed);
	});
});

describe("속도 효과 on the draw ops", () => {
	// covers(command): segment-speed-effect
	test("the look follows how fast the segment runs: none at 1x, full at the ramp's top", () => {
		const runner = new CommandRunner(kinds, createDefaultCommands());
		// the picture alone: the sample's text needs a layouter this test has no use for
		const pictureOnly = () => {
			const d = sampleDocument();
			return {
				...d,
				slots: [],
				tracks: d.tracks.filter((t) => t.id !== "trk_text"),
			};
		};
		const r = runner.apply(pictureOnly(), {
			type: "segment.set_speed_effect",
			params: { segment_id: "seg_clip_a", effect: "flash" },
		});
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		const planner = new Planner(r.doc);
		const s = r.doc.tracks
			.flatMap((t) => t.segments)
			.find((x) => x.id === "seg_clip_a") as Segment;
		const D = s.duration_us;
		const top = SPEED_EFFECTS.flash.points.find((p) => p.x === 0.5);
		expect(top?.speed).toBe(4);
		expect(speedEffectStrength(s, 0.1 * D)).toBe(0);
		expect(speedEffectStrength(s, 0.5 * D)).toBeGreaterThan(0.95);
		const op = (t: number) =>
			planner
				.frame(planner.frameAt(s.at_us + t))
				.ops.find((o) => o.segment_id === "seg_clip_a");
		const flash = (t: number) =>
			planner
				.frame(planner.frameAt(s.at_us + t))
				.ops.find((o) => o.segment_id === "seg_clip_a" && o.kind === "fill");
		expect(op(0.1 * D)?.adjust).toBeUndefined();
		expect(flash(0.1 * D)).toBeUndefined();
		// 플래시: a white fill over the picture, as strong as the ramp is fast
		expect(flash(0.5 * D)).toMatchObject({ color: "#ffffff" });
		expect(flash(0.5 * D)?.opacity).toBeGreaterThan(0.8);
		// a zoom effect scales about the frame's middle; a blur effect blurs
		for (const [effect, check] of [
			[
				"retro_zoom",
				(o: ReturnType<typeof op>) =>
					expect(o?.matrix?.[0]).toBeGreaterThan(1.2),
			],
			[
				"fade_blur",
				(o: ReturnType<typeof op>) => {
					expect(o?.adjust?.blur).toBeGreaterThan(5);
					expect(o?.opacity).toBeLessThan(0.6);
				},
			],
		] as const) {
			const e = runner.apply(pictureOnly(), {
				type: "segment.set_speed_effect",
				params: { segment_id: "seg_clip_a", effect },
			});
			if (!e.ok) throw new Error(JSON.stringify(e.errors));
			const p = new Planner(e.doc);
			const seg = e.doc.tracks
				.flatMap((t) => t.segments)
				.find((x) => x.id === "seg_clip_a") as Segment;
			check(
				p
					.frame(p.frameAt(seg.at_us + seg.duration_us / 2))
					.ops.find((o) => o.segment_id === "seg_clip_a"),
			);
		}
	});
});
