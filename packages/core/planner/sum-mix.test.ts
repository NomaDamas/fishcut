// `sumMix` (the mix before the limiter), `onlyVoices` (a part of a plan) and `mixPlanner` (the planner the export and
// `capcut loudness` mix with): the same blocks as the preview's mixer, read without its limiter.
import { describe, expect, test } from "bun:test";
import { audioDocument, sine } from "../test/fixtures/audio-document.ts";
import {
	onlyVoices,
	type PcmBuffer,
	renderMix,
	sumMix,
	truePeakDb,
} from "./audio.ts";
import { mixPlanner } from "./loudness.ts";
import { Planner } from "./planner.ts";

const RATE = 48_000;

function collect(chunks: Iterable<Float32Array[]>): Float32Array[] {
	const parts = [...chunks];
	return [0, 1].map((c) => {
		const out = new Float32Array(
			parts.reduce((n, p) => n + (p[c]?.length ?? 0), 0),
		);
		let at = 0;
		for (const p of parts) {
			out.set(p[c] as Float32Array, at);
			at += p[c]?.length ?? 0;
		}
		return out;
	});
}

function setup(amp: number) {
	const doc = audioDocument([
		{ id: "a", at_us: 0, duration_us: 1_000_000 },
		{ id: "b", at_us: 500_000, duration_us: 1_000_000, props: { volume: 0.5 } },
	]);
	const sources = new Map<string, PcmBuffer>([
		["a-pcm", sine(2, 1000, amp)],
		["b-pcm", sine(2, 1000, amp)],
	]);
	return {
		doc,
		planner: new Planner(doc),
		pcm: (id: string) => sources.get(id),
	};
}

describe("sumMix", () => {
	test("under the limiter's ceiling it is the mixer's own output", () => {
		const { planner, pcm } = setup(0.2);
		const to = Math.round(1.6 * RATE);
		const sum = collect(sumMix(planner, pcm, { from: 0, to }));
		const limited = renderMix(planner, pcm, { from: 0, to });
		for (let c = 0; c < 2; c++) {
			expect(sum[c]?.length).toBe(to);
			let worst = 0;
			for (let i = 0; i < to; i++)
				worst = Math.max(
					worst,
					Math.abs(
						((sum[c] as Float32Array)[i] as number) -
							((limited[c] as Float32Array)[i] as number),
					),
				);
			expect(worst).toBeLessThan(1e-6);
		}
	});

	test("over the ceiling it keeps the sum the limiter would hold down", () => {
		const { planner, pcm } = setup(0.9);
		const to = Math.round(1.6 * RATE);
		const sum = collect(sumMix(planner, pcm, { from: 0, to }));
		const limited = renderMix(planner, pcm, { from: 0, to });
		// a (0.9) and b (0.45) in phase for 0.5 s: 1.35 -> +2.6 dBFS
		expect(truePeakDb(sum)).toBeGreaterThan(2.4);
		expect(truePeakDb(limited)).toBeLessThan(-1.7);
	});

	test("chunks cover the range: the last one is short, and a range can start anywhere", () => {
		const { planner, pcm } = setup(0.2);
		const chunks = [
			...sumMix(planner, pcm, { from: 1000, to: 1000 + 2500 }, { chunk: 1000 }),
		];
		expect(chunks.map((c) => c[0]?.length)).toEqual([1000, 1000, 500]);
		const whole = collect(sumMix(planner, pcm, { from: 0, to: 4000 }));
		const part = collect(chunks);
		for (let i = 0; i < 2500; i++)
			expect(part[0]?.[i]).toBeCloseTo(whole[0]?.[1000 + i] as number, 6);
	});
});

describe("a pitch-kept stretch", () => {
	// `capcut loudness` tells its reader that the mixer's stretch (overlapping windows) reads a stretched 조각 low: this
	// pins the figure it quotes. A 440 Hz sine is not whole periods per window, so the windows cancel part of it.
	test("reads about 3 dB below the source for a 440 Hz sine at 1.05x (the figure the loudness note quotes)", () => {
		const flat = audioDocument([{ id: "a", at_us: 0, duration_us: 3_000_000 }]);
		const doc = {
			...flat,
			tracks: flat.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) => ({
					...s,
					source: { in_us: 0, out_us: 3_150_000 },
				})),
			})),
		};
		const sources = new Map<string, PcmBuffer>([["a-pcm", sine(4, 440, 0.5)]]);
		const out = collect(
			sumMix(new Planner(doc), (id) => sources.get(id), {
				from: Math.round(0.5 * RATE),
				to: Math.round(2.5 * RATE),
			}),
		)[0] as Float32Array;
		const rms = Math.sqrt(out.reduce((a, v) => a + v * v, 0) / out.length);
		const source = 0.5 / Math.SQRT2;
		const delta = 20 * Math.log10(rms / source);
		expect(delta).toBeGreaterThan(-4);
		expect(delta).toBeLessThan(-2);
	});
});

describe("onlyVoices", () => {
	test("keeps the voices of the 조각 asked for, and mixing them gives that 조각 alone", () => {
		const { planner, pcm } = setup(0.2);
		const only = onlyVoices(planner, (v) => v.segment_id === "b");
		const plan = only.audioBlock(Math.round(0.75 * RATE), 512, RATE);
		expect(plan.voices.map((v) => v.segment_id)).toEqual(["b"]);
		const alone = collect(
			sumMix(only, pcm, { from: 0, to: Math.round(1.6 * RATE) }),
		);
		// b plays 0.5-1.5 s at volume 0.5 of a 0.2 sine: peak 0.1; before it starts there is nothing
		expect(truePeakDb(alone)).toBeCloseTo(-20, 0);
		expect(
			Math.max(...(alone[0] as Float32Array).subarray(0, 24_000).map(Math.abs)),
		).toBe(0);
	});
});

describe("mixPlanner", () => {
	test("returns the base planner when no 조각 needs settling", () => {
		const { doc, planner, pcm } = setup(0.2);
		expect(mixPlanner(doc, pcm, {}, planner)).toBe(planner);
	});

	test("measures a 조각 with a 음량 맞춤 target and no measurement before planning", () => {
		const doc = audioDocument([
			{
				id: "a",
				at_us: 0,
				duration_us: 2_000_000,
				props: { loudness_target_lufs: -26 },
			},
		]);
		const planner = new Planner(doc);
		const sources = new Map<string, PcmBuffer>([["a-pcm", sine(3, 1000, 0.1)]]);
		const pcm = (id: string) => sources.get(id);
		const settled = mixPlanner(doc, pcm, {}, planner);
		expect(settled).not.toBe(planner);
		// the 0.1 sine reads -20 LUFS; the target -26 LUFS halves it
		const peak = truePeakDb(
			collect(sumMix(settled, pcm, { from: 0, to: RATE })),
		);
		expect(peak).toBeCloseTo(-26, 0);
	});
});
