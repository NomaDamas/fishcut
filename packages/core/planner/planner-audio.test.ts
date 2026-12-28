import { describe, expect, test } from "bun:test";
import { validateDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import {
	audioDocument,
	RATE,
	sine,
	type Voice,
} from "../test/fixtures/audio-document.ts";
import {
	AudioMixer,
	type PcmBuffer,
	Planner,
	renderMix,
	TruePeakLimiter,
	truePeakDb,
} from "./index.ts";

const kinds = createDefaultKinds();

function setup(voices: Voice[], pcm: Record<string, PcmBuffer>) {
	const doc = audioDocument(voices);
	expect(validateDocument(doc, kinds)).toEqual([]);
	const planner = new Planner(doc);
	const lookup = (id: string) => pcm[id.replace(/-pcm$/, "")];
	return { planner, lookup };
}

describe("audio plan", () => {
	test("a quiet voice passes the mix unchanged and lands on its timeline samples", () => {
		const tone = sine(10, 440, 0.25);
		// Starts at 0.1 s = sample 4800, not on a block edge; reads the source from 1 s.
		const { planner, lookup } = setup(
			[{ id: "a", at_us: 100_000, duration_us: 500_000, in_us: 1_000_000 }],
			{ a: tone },
		);
		const out = renderMix(planner, lookup, { from: 0, to: RATE });
		const ch = out[0] as Float32Array;
		const src = tone.channels[0] as Float32Array;
		expect(ch[4799]).toBe(0);
		for (const i of [4800, 4801, 10_000, 28_799])
			expect(ch[i]).toBeCloseTo(src[i - 4800 + RATE] as number, 6);
		expect(ch[28_800]).toBe(0);
	});

	test("volume, fade in and fade out are planned as exact linear ramps", () => {
		const dc: PcmBuffer = {
			sample_rate: RATE,
			channels: [new Float32Array(RATE * 10).fill(0.5)],
		};
		const { planner, lookup } = setup(
			[
				{
					id: "a",
					at_us: 0,
					duration_us: 1_000_000,
					props: { volume: 0.5, fade_in_us: 200_000, fade_out_us: 400_000 },
				},
			],
			{ a: dc },
		);
		const block = planner.audioBlock(0, 512);
		expect(block.voices[0]).toMatchObject({ from: 0, to: 512, gain_from: 0 });
		const out = renderMix(
			planner,
			lookup,
			{ from: 0, to: RATE },
			{ channels: 1 },
		);
		const ch = out[0] as Float32Array;
		const at = (t: number) => ch[Math.round((t * RATE) / 1_000_000)] as number;
		expect(at(100_000)).toBeCloseTo(0.25 * 0.5, 5); // halfway into the fade in
		expect(at(400_000)).toBeCloseTo(0.25, 5); // full volume 0.5 of 0.5
		expect(at(800_000)).toBeCloseTo(0.25 * 0.5, 5); // halfway through the fade out
		expect(at(999_970)).toBeLessThan(0.001);
	});

	test("keyframed volume: linear between keyframes, a hold steps", () => {
		const dc: PcmBuffer = {
			sample_rate: RATE,
			channels: [new Float32Array(RATE * 10).fill(0.4)],
		};
		const { planner, lookup } = setup(
			[
				{
					id: "a",
					at_us: 0,
					duration_us: 1_000_000,
					volume: [
						{ at_us: 0, value: 0, interp: "linear" },
						{ at_us: 500_000, value: 1, interp: "hold" },
						{ at_us: 750_000, value: 0.25, interp: "linear" },
					],
				},
			],
			{ a: dc },
		);
		const ch = renderMix(
			planner,
			lookup,
			{ from: 0, to: RATE },
			{ channels: 1 },
		)[0] as Float32Array;
		const at = (t: number) => ch[Math.round((t * RATE) / 1_000_000)] as number;
		expect(at(250_000)).toBeCloseTo(0.2, 5);
		expect(at(600_000)).toBeCloseTo(0.4, 5);
		expect(at(749_000)).toBeCloseTo(0.4, 5);
		expect(at(760_000)).toBeCloseTo(0.1, 5);
	});

	test("muted tracks are silent; speed comes from the source range", () => {
		const tone = sine(10, 100, 0.25);
		const { planner } = setup(
			[{ id: "a", at_us: 0, duration_us: 500_000, muted: true }],
			{ a: tone },
		);
		expect(planner.audioBlock(0, 512).voices).toEqual([]);
		const fast = audioDocument([{ id: "b", at_us: 0, duration_us: 500_000 }]);
		const seg = fast.tracks[0]?.segments[0];
		if (!seg) throw new Error("no segment");
		const doubled = {
			...fast,
			tracks: fast.tracks.map((t) => ({
				...t,
				segments: [{ ...seg, source: { in_us: 0, out_us: 1_000_000 } }],
			})),
		};
		expect(new Planner(doubled).audioBlock(4800, 512).voices[0]).toMatchObject({
			speed: 2,
			source_us: 200_000,
		});
	});
});

describe("one mix point with a -1 dBTP true-peak limiter (#390)", () => {
	// Hot fixture: two tracks of a quarter-rate sine at 45° phase. Samples sit at 0.707 of the waveform peak, so
	// the true peak (between samples) is 3 dB above the sample peak; both tracks together reach +5.6 dBTP.
	const hot = sine(10, RATE / 4, 0.95, Math.PI / 4);
	const hot2 = sine(10, RATE / 4, 0.95, Math.PI / 4);
	const voices: Voice[] = [
		{ id: "a", at_us: 0, duration_us: 3_000_000 },
		{
			id: "b",
			at_us: 1_000_000,
			duration_us: 2_000_000,
			props: { volume: 1.0 },
		},
	];

	test("input over 0 dBTP comes out at or below -1 dBTP, and the limiter only acts where needed", () => {
		const { planner, lookup } = setup(voices, { a: hot, b: hot2 });
		const raw = (() => {
			const block = planner.audioBlock(0, 3 * RATE);
			const sum = new Float32Array(3 * RATE);
			for (const v of block.voices) {
				const src = (v.source === "a-pcm" ? hot : hot2)
					.channels[0] as Float32Array;
				for (let i = v.from; i < v.to; i++)
					sum[i] =
						(sum[i] as number) +
						(src[
							i - v.from + Math.round((v.source_us * RATE) / 1e6)
						] as number);
			}
			return sum;
		})();
		const input = truePeakDb([raw]);
		const out = renderMix(planner, lookup, { from: 0, to: 3 * RATE });
		const output = truePeakDb(out);
		console.log(
			`hot fixture: input ${input.toFixed(2)} dBTP -> output ${output.toFixed(2)} dBTP`,
		);
		expect(input).toBeGreaterThan(5);
		expect(output).toBeLessThanOrEqual(-1);
		// The single voice part (0.95 at 45°: true peak -0.45 dBTP) is limited only by the needed ~0.6 dB, not more.
		const firstSecond = truePeakDb(
			(out as Float32Array[]).map((c) => c.slice(RATE / 10, (RATE * 9) / 10)),
		);
		expect(firstSecond).toBeGreaterThan(-2);
	});

	// covers(command): preview-playback, preview-seek
	test("preview (block reads after a seek) and export (renderMix) produce the same samples", () => {
		const { planner, lookup } = setup(voices, { a: hot, b: hot2 });
		const from = 40_000;
		const exportPcm = renderMix(planner, lookup, { from, to: from + RATE });
		const mixer = new AudioMixer(planner, lookup);
		mixer.seek(from);
		const parts: Float32Array[][] = [];
		for (let n = 0; n < RATE; n += 128)
			parts.push(mixer.read(Math.min(128, RATE - n)));
		for (let c = 0; c < 2; c++) {
			const joined = new Float32Array(RATE);
			let o = 0;
			for (const p of parts) {
				joined.set(p[c] as Float32Array, o);
				o += (p[c] as Float32Array).length;
			}
			expect(Array.from(joined)).toEqual(Array.from(exportPcm[c] ?? []));
		}
	});

	test("the limiter's gain never exceeds the gain the next true peak needs (impulse over a quiet bed)", () => {
		const n = 4800;
		const x = new Float32Array(n).fill(0.1);
		x[2400] = 3; // +9.5 dBFS spike
		const lim = new TruePeakLimiter(1, RATE);
		const out = [new Float32Array(n + lim.delay)];
		const padded = new Float32Array(n + lim.delay);
		padded.set(x);
		lim.process([padded], out, 0, padded.length);
		const aligned = (out[0] as Float32Array).slice(lim.delay);
		expect(truePeakDb([aligned])).toBeLessThanOrEqual(-1);
		// Far from the spike the bed is untouched.
		expect(aligned[100]).toBeCloseTo(0.1, 6);
		expect(aligned[2000]).toBeCloseTo(0.1, 6);
		// After the spike the gain comes back (release), it does not stay down.
		expect(aligned[4700] as number).toBeGreaterThan(aligned[2500] as number);
	});
});
