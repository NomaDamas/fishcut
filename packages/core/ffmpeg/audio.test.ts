// The ebur128 reading and the decode that the export and `capcut loudness` share. The signals are sines whose level is
// known: a 1 kHz-ish sine with the same samples on both channels reads about its peak in dBFS (K-weighting adds 0.7 dB
// at 1 kHz and the two channels add 3 dB, against -0.7 for the BS.1770 offset), so every expected value below comes from
// the amplitude, not from a second run of the meter.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	decodePcm,
	hasAudioStream,
	measureBlocks,
	measureFile,
	parseEbur128,
	parseIntegratedLoudness,
	SAMPLE_RATE,
} from "./audio.ts";
import { FFMPEG } from "./index.ts";

const temp = mkdtempSync(join(tmpdir(), "fc-audio-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** Planar stereo blocks of a sine (both channels the same), one second each. */
function* tone(
	seconds: number,
	amp: number,
	hz = 984.375,
): Generator<Float32Array[]> {
	for (let s = 0; s < seconds; s++) {
		const ch = new Float32Array(SAMPLE_RATE);
		for (let i = 0; i < ch.length; i++)
			ch[i] =
				amp *
				Math.sin((2 * Math.PI * hz * (s * SAMPLE_RATE + i)) / SAMPLE_RATE);
		yield [ch, ch.slice()];
	}
}

const SUMMARY = `[Parsed_ebur128_0 @ 0x1] t: 0.0999792  TARGET:-23 LUFS    M:-120.7 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU  FTPK: -41.1 -41.1 dBFS  TPK: -41.1 -41.1 dBFS
[Parsed_ebur128_0 @ 0x1] t: 0.399979   TARGET:-23 LUFS    M: -41.1 S:-120.7     I: -41.1 LUFS       LRA:   0.0 LU  FTPK: -41.1 -41.1 dBFS  TPK: -41.1 -41.1 dBFS
[Parsed_ebur128_0 @ 0x1] t: 0.499979   TARGET:-23 LUFS    M: -38.2 S:-120.7     I: -41.1 LUFS       LRA:   0.0 LU  FTPK: -41.1 -41.1 dBFS  TPK: -41.1 -41.1 dBFS
[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -41.1 LUFS
    Threshold: -51.1 LUFS

  Loudness range:
    LRA:         3.4 LU
    Threshold:   0.0 LUFS
    LRA low:     0.0 LUFS
    LRA high:    0.0 LUFS

  True peak:
    Peak:      -36.5 dBFS
`;

describe("parseEbur128", () => {
	test("reads the summary and the highest momentary value, not the -120.7 floor", () => {
		expect(parseEbur128(SUMMARY)).toEqual({
			integrated_lufs: -41.1,
			loudness_range_lu: 3.4,
			true_peak_dbtp: -36.5,
			momentary_max_lufs: -38.2,
		});
	});

	test("silence: -inf readings are null, and the gate floor stays as ffmpeg prints it", () => {
		const silent = `[Parsed_ebur128_0 @ 0x1] t: 0.1  TARGET:-23 LUFS    M:-120.7 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU  FTPK: -inf -inf dBFS  TPK: -inf -inf dBFS
  Integrated loudness:
    I:         -70.0 LUFS
  Loudness range:
    LRA:         0.0 LU
  True peak:
    Peak:      -inf dBFS
`;
		expect(parseEbur128(silent)).toEqual({
			integrated_lufs: -70,
			loudness_range_lu: 0,
			true_peak_dbtp: null,
			momentary_max_lufs: null,
		});
	});

	test("the integrated line alone, as the export reads it", () => {
		expect(parseIntegratedLoudness("I: -16.4 LUFS\nLRA: 3.1 LU\n")).toBe(-16.4);
		expect(parseIntegratedLoudness("I: -inf LUFS\n")).toBeNull();
	});
});

describe("measureBlocks and measureFile", () => {
	test("a -20 dBFS sine reads -20 LUFS, -20 dBTP, a range of 0 and a momentary maximum of -20", async () => {
		const m = await measureBlocks(tone(4, 0.1), SAMPLE_RATE, {
			momentary: true,
		});
		expect(m.integrated_lufs).toBeCloseTo(-20, 0);
		expect(m.true_peak_dbtp).toBeCloseTo(-20, 0);
		expect(m.momentary_max_lufs).toBeCloseTo(-20, 0);
		expect(m.loudness_range_lu).toBeCloseTo(0, 0);
	});

	test("without `momentary` there is no momentary reading", async () => {
		const m = await measureBlocks(tone(2, 0.1));
		expect(m.integrated_lufs).toBeCloseTo(-20, 0);
		expect(m.momentary_max_lufs).toBeNull();
	});

	test("6 dB less amplitude reads 6 dB lower", async () => {
		const loud = await measureBlocks(tone(3, 0.2));
		const quiet = await measureBlocks(tone(3, 0.1));
		expect(
			(loud.integrated_lufs as number) - (quiet.integrated_lufs as number),
		).toBeCloseTo(6.02, 1);
	});

	test("digital silence has no true peak and no loudness", async () => {
		const silence = (function* () {
			yield [
				new Float32Array(SAMPLE_RATE * 2),
				new Float32Array(SAMPLE_RATE * 2),
			];
		})();
		const m = await measureBlocks(silence, SAMPLE_RATE, { momentary: true });
		expect(m.true_peak_dbtp).toBeNull();
		expect(m.momentary_max_lufs).toBeNull();
		expect(m.integrated_lufs).toBe(-70);
	});

	test("a file reads the same as the same samples sent as blocks, and decodePcm returns those samples", async () => {
		const file = join(temp, "tone.wav");
		const made = Bun.spawnSync([
			FFMPEG,
			"-hide_banner",
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"aevalsrc=0.1*sin(2*PI*984.375*t)|0.1*sin(2*PI*984.375*t):s=48000:d=3",
			"-c:a",
			"pcm_f32le",
			file,
		]);
		expect(made.exitCode).toBe(0);
		const fromFile = await measureFile(file, { momentary: true });
		const fromBlocks = await measureBlocks(tone(3, 0.1), SAMPLE_RATE, {
			momentary: true,
		});
		for (const key of [
			"integrated_lufs",
			"true_peak_dbtp",
			"momentary_max_lufs",
		] as const)
			expect(fromFile[key]).toBeCloseTo(fromBlocks[key] as number, 1);
		expect(await hasAudioStream(file)).toBe(true);
		const pcm = await decodePcm(file);
		expect(pcm.sample_rate).toBe(SAMPLE_RATE);
		expect(pcm.channels).toHaveLength(2);
		expect(pcm.channels[0]?.length).toBe(3 * SAMPLE_RATE);
		expect(Math.max(...(pcm.channels[0] as Float32Array))).toBeCloseTo(0.1, 2);
	});

	test("a file with no audio stream says so, and measuring it fails with ffmpeg's words", async () => {
		const file = join(temp, "silent.mp4");
		const made = Bun.spawnSync([
			FFMPEG,
			"-hide_banner",
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"color=black:size=64x64:rate=10:d=1",
			"-pix_fmt",
			"yuv420p",
			file,
		]);
		expect(made.exitCode).toBe(0);
		expect(await hasAudioStream(file)).toBe(false);
		await expect(measureFile(file)).rejects.toThrow(/loudness/);
	});
});
