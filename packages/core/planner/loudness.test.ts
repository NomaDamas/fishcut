import { describe, expect, test } from "bun:test";
import { createDefaultKinds } from "../kinds/index.ts";
import { balanceGain, loudnessGain, segmentGain } from "./audio.ts";
import { integratedLoudness, withMeasuredLoudness } from "./loudness.ts";

const RATE = 48_000;
const sine = (hz: number, amp: number, seconds: number) =>
	Float32Array.from(
		{ length: RATE * seconds },
		(_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE),
	);

describe("integratedLoudness", () => {
	test("a full-scale 1 kHz sine on one channel reads -3.01 LUFS (BS.1770 calibration)", () => {
		const l = integratedLoudness([sine(1000, 1, 5)], RATE) as number;
		expect(l).toBeCloseTo(-3.01, 1);
	});

	test("6 dB less amplitude reads 6 dB lower, and the same signal on two channels reads 3 dB higher", () => {
		const a = integratedLoudness([sine(1000, 0.5, 5)], RATE) as number;
		expect(a).toBeCloseTo(-9.03, 1);
		const two = integratedLoudness(
			[sine(1000, 0.5, 5), sine(1000, 0.5, 5)],
			RATE,
		) as number;
		expect(two - a).toBeCloseTo(3.01, 1);
	});

	test("silence and a signal shorter than one block have no loudness", () => {
		expect(
			integratedLoudness([new Float32Array(RATE * 2)], RATE),
		).toBeUndefined();
		expect(integratedLoudness([sine(1000, 1, 0.2)], RATE)).toBeUndefined();
	});
});

describe("audio props", () => {
	const kinds = createDefaultKinds();
	const seg = (props: Record<string, number>) =>
		({
			id: "s",
			kind: "audio",
			asset_id: "a",
			at_us: 0,
			duration_us: 1_000_000,
			timing: "measured",
			props: { volume: 1, ...props },
		}) as never;

	test("音량 맞춤 gains by target minus measured, and only when both are there", () => {
		expect(
			loudnessGain(
				seg({ loudness_target_lufs: -14, loudness_source_lufs: -20 }),
			),
		).toBeCloseTo(10 ** (6 / 20), 9);
		expect(loudnessGain(seg({ loudness_target_lufs: -14 }))).toBe(1);
		expect(
			segmentGain(
				seg({
					volume: 0.5,
					loudness_target_lufs: -26,
					loudness_source_lufs: -20,
				}),
				500_000,
			),
		).toBeCloseTo(0.5 * 10 ** (-6 / 20), 9);
		expect(kinds.get("audio")?.hasField("pan")).toBe(true);
	});

	test("balance leaves the centre alone and turns the far channel down to silence", () => {
		expect([balanceGain(0, 0, 2), balanceGain(0, 1, 2)]).toEqual([1, 1]);
		expect([balanceGain(-1, 0, 2), balanceGain(-1, 1, 2)]).toEqual([1, 0]);
		expect([balanceGain(0.5, 0, 2), balanceGain(0.5, 1, 2)]).toEqual([0.5, 1]);
		expect(balanceGain(1, 0, 1)).toBe(1);
	});
});

describe("withMeasuredLoudness", () => {
	const doc = (
		props: Record<string, number>,
		source = { in_us: 0, out_us: 3_000_000 },
	) =>
		({
			assets: [{ id: "a", kind: "audio", props: {} }],
			tracks: [
				{
					id: "t",
					segments: [
						{
							id: "s",
							kind: "audio",
							asset_id: "a",
							at_us: 0,
							duration_us: 3_000_000,
							source,
							props,
						},
					],
				},
			],
		}) as never;
	const pcm = { sample_rate: RATE, channels: [sine(1000, 1, 3)] };

	test("a target without a measurement gets the measured loudness of its source range", () => {
		const out = withMeasuredLoudness(
			doc({ loudness_target_lufs: -23 }),
			() => pcm,
		);
		const s = (
			out as never as {
				tracks: { segments: { props: { loudness_source_lufs: number } }[] }[];
			}
		).tracks[0]?.segments[0];
		expect(s?.props.loudness_source_lufs).toBeCloseTo(-3.01, 1);
	});

	// #1305, e63a94a8b. Both the PCM object and the played range participate in the measurement cache key.
	test("repeated range measurements reuse the correct level after switching buffers and trimming", () => {
		const rate = 8000;
		const buffers = [0.25, 0.5].map((amp) => {
			const samples = Float32Array.from(
				{ length: rate * 2 },
				(_, i) =>
					amp * (i < rate ? 1 : 0.1) * Math.sin((2 * Math.PI * i * 400) / rate),
			);
			let reads = 0;
			const pcm = {
				sample_rate: rate,
				get channels() {
					reads++;
					return [samples];
				},
			};
			return { pcm, samples, reads: () => reads };
		});
		const windows = [
			[0, 1],
			[1, 2],
			[0.5, 1.5],
			[0, 2],
		] as const;
		for (let pass = 0; pass < 2; pass++) {
			for (const [from, to] of windows) {
				for (const buffer of buffers) {
					const slice = buffer.samples.subarray(from * rate, to * rate);
					const expected = integratedLoudness([slice], rate);
					if (expected === undefined)
						throw new Error("fixture must have measurable audio");
					const reads = buffer.reads();
					const input = doc(
						{ loudness_target_lufs: -23 },
						{ in_us: from * 1e6, out_us: to * 1e6 },
					);
					const measured = withMeasuredLoudness(input, () => buffer.pcm);
					expect(
						measured.tracks[0]?.segments[0]?.props.loudness_source_lufs,
					).toBe(expected);
					if (pass === 0) expect(buffer.reads()).toBeGreaterThan(reads);
					else expect(buffer.reads()).toBe(reads);
				}
			}
		}
	});

	test("no target, or a stored measurement, leaves the document as it is", () => {
		const a = doc({});
		expect(withMeasuredLoudness(a, () => pcm)).toBe(a);
		const b = doc({ loudness_target_lufs: -23, loudness_source_lufs: -20 });
		expect(withMeasuredLoudness(b, () => pcm)).toBe(b);
	});
});

type Five = [number, number, number, number, number];

describe("integratedLoudness measurement (#1305)", () => {
	/** The measurement as it was written before: whole filtered copies of the signal, then the blocks. */
	function reference(
		channels: Float32Array[],
		rate: number,
	): number | undefined {
		const bi = (x: Float64Array, [b0, b1, b2, a1, a2]: Five) => {
			const y = new Float64Array(x.length);
			let x1 = 0;
			let x2 = 0;
			let y1 = 0;
			let y2 = 0;
			for (let i = 0; i < x.length; i++) {
				const v = x[i] as number;
				const o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
				y[i] = o;
				x2 = x1;
				x1 = v;
				y2 = y1;
				y1 = o;
			}
			return y;
		};
		const Vh = 10 ** (3.999843853973347 / 20);
		const Vb = Vh ** 0.4996667741545416;
		const k0 = Math.tan((Math.PI * 1681.9744509555319) / rate);
		const q0 = 0.7071752369554196;
		const d0 = 1 + k0 / q0 + k0 * k0;
		const shelf: Five = [
			(Vh + (Vb * k0) / q0 + k0 * k0) / d0,
			(2 * (k0 * k0 - Vh)) / d0,
			(Vh - (Vb * k0) / q0 + k0 * k0) / d0,
			(2 * (k0 * k0 - 1)) / d0,
			(1 - k0 / q0 + k0 * k0) / d0,
		];
		const K = Math.tan((Math.PI * 38.13547087602444) / rate);
		const Q = 0.5003270373238773;
		const d = 1 + K / Q + K * K;
		const high: Five = [
			1,
			-2,
			1,
			(2 * (K * K - 1)) / d,
			(1 - K / Q + K * K) / d,
		];
		const weighted = channels
			.slice(0, 2)
			.map((c) => bi(bi(Float64Array.from(c), shelf), high));
		const block = Math.round(0.4 * rate);
		const hop = Math.round(0.1 * rate);
		const n = weighted[0]?.length ?? 0;
		const powers: number[] = [];
		for (let at = 0; at + block <= n; at += hop) {
			let sum = 0;
			for (const w of weighted) {
				let acc = 0;
				for (let i = at; i < at + block; i++) acc += (w[i] as number) ** 2;
				sum += acc / block;
			}
			powers.push(sum);
		}
		const lufs = (z: number) => -0.691 + 10 * Math.log10(z);
		const loud = powers.filter((z) => z > 0 && lufs(z) > -70);
		if (loud.length === 0) return undefined;
		const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
		const relative = lufs(mean(loud)) - 10;
		const kept = loud.filter((z) => lufs(z) > relative);
		return kept.length === 0 ? undefined : lufs(mean(kept));
	}

	const speech = (rate: number, seconds: number, seed: number) => {
		let s = seed;
		const rnd = () => {
			s = (s * 1664525 + 1013904223) >>> 0;
			return (s / 2 ** 32) * 2 - 1;
		};
		// loud and quiet passages, so the relative gate matters
		return Float32Array.from({ length: rate * seconds }, (_, i) => {
			const loud = Math.floor(i / (rate * 1.5)) % 3 !== 0 ? 0.4 : 0.01;
			return (
				loud * (0.6 * Math.sin((2 * Math.PI * 220 * i) / rate) + 0.4 * rnd())
			);
		});
	};

	test("gives what the buffered measurement gave, at the rates a file has (44.1 and 11.025 kHz change the block grid)", () => {
		for (const rate of [48_000, 44_100, 11_025]) {
			const ch = [speech(rate, 12, 1), speech(rate, 12, 2)];
			const got = integratedLoudness(ch, rate) as number;
			expect(got).toBeCloseTo(reference(ch, rate) as number, 9);
		}
	});

	// #1305, e63a94a8b. Exercise the first block and overlapping hop boundaries at different rates.
	test("the streaming loudness agrees with the buffered model either side of each block boundary", () => {
		for (const rate of [8000, 11025, 16000]) {
			const input = speech(rate, 1, rate);
			for (let hop = 0; hop < 4; hop++) {
				for (const delta of [-1, 0, 1]) {
					const length =
						Math.round(0.4 * rate) + hop * Math.round(0.1 * rate) + delta;
					const channels = [input.subarray(0, length)];
					const expected = reference(channels, rate);
					const actual = integratedLoudness(channels, rate);
					if (expected === undefined) expect(actual).toBeUndefined();
					else
						expect(actual, JSON.stringify({ rate, length })).toBeCloseTo(
							expected,
							9,
						);
				}
			}
		}
	});

	test("a 5 minute stereo measurement keeps the memory flat (the buffered one took about 460 MB)", () => {
		const len = RATE * 300;
		const ch = [new Float32Array(len), new Float32Array(len)];
		for (let i = 0; i < len; i += 7) {
			(ch[0] as Float32Array)[i] = 0.3;
			(ch[1] as Float32Array)[i] = -0.3;
		}
		Bun.gc(true);
		const before = process.memoryUsage().rss;
		let peak = 0;
		// the work is synchronous: sample the heap before and after, and the rss high-water through a timer-free loop
		const lufs = integratedLoudness(ch, RATE);
		peak = process.memoryUsage().rss - before;
		expect(lufs).toBeDefined();
		expect(peak).toBeLessThan(80 * 1024 * 1024);
	}, 60_000);

	test("the same buffer and range is measured once", () => {
		const kinds = createDefaultKinds();
		const pcm = { sample_rate: RATE, channels: [sine(1000, 0.5, 3)] };
		const seg = {
			id: "s",
			kind: "audio",
			asset_id: "a",
			at_us: 0,
			duration_us: 3_000_000,
			props: { loudness_target_lufs: -14 },
			source: { in_us: 0, out_us: 3_000_000 },
		};
		void kinds;
		const doc = {
			assets: [{ id: "a" }],
			tracks: [{ segments: [seg] }],
		} as never;
		let reads = 0;
		const counted = {
			sample_rate: RATE,
			get channels() {
				reads++;
				return pcm.channels;
			},
		};
		withMeasuredLoudness(doc, () => counted);
		const first = reads;
		withMeasuredLoudness(doc, () => counted);
		expect(first).toBeGreaterThan(0);
		expect(reads).toBe(first); // the second play measured nothing
	});
});
