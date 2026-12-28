import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import { run, ToolError } from "../lib/exec.ts";
import { evenTimes, frameDiff, pixelMetrics } from "../lib/frame-diff.ts";
import { checkExpectations, probeMedia } from "../lib/probe.ts";
import { truePeakDbtp } from "../lib/true-peak.ts";
import {
	cleanTemps,
	MAKE_SAMPLE,
	PROOF_DIR,
	SAMPLE,
	sh,
	tempDir,
} from "./helpers.ts";

setDefaultTimeout(60_000);
afterAll(cleanTemps);

async function ffmpeg(...args: string[]): Promise<void> {
	const r = await run([FFMPEG, "-hide_banner", "-v", "error", "-y", ...args]);
	if (r.code !== 0) throw new Error(`ffmpeg ${args.join(" ")}: ${r.stderr}`);
}

const lib = (name: string) => join(PROOF_DIR, "lib", name);

describe("probe (ffprobe summary)", () => {
	test("reports size, duration, frame rate and the audio stream of the committed sample", async () => {
		const s = await probeMedia(SAMPLE);
		expect([s.width, s.height]).toEqual([180, 320]);
		expect(s.fps).toBe(30);
		expect(s.durationSec).toBeCloseTo(1, 1);
		expect(s.hasVideo && s.hasAudio).toBe(true);
		expect([s.audioCodec, s.sampleRate, s.channels]).toEqual([
			"flac",
			48000,
			1,
		]);
		expect(
			checkExpectations(s, { size: "180x320", audio: true, durationSec: 1 }),
		).toEqual([]);
	});

	test("an mp4 with AAC reports both stream durations; a video without audio says so", async () => {
		const dir = tempDir();
		const mp4 = join(dir, "a.mp4");
		await ffmpeg(
			"-f",
			"lavfi",
			"-i",
			"testsrc2=size=160x90:rate=30:duration=1",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:duration=1",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			"-c:a",
			"aac",
			mp4,
		);
		const s = await probeMedia(mp4);
		expect(s.audioCodec).toBe("aac");
		expect(s.videoDurationSec).not.toBeNull();
		expect(s.audioDurationSec).not.toBeNull();
		expect(s.frameCount).toBe(30);

		const silent = join(dir, "v.mp4");
		await ffmpeg(
			"-f",
			"lavfi",
			"-i",
			"testsrc2=size=160x90:rate=30:duration=1",
			"-an",
			silent,
		);
		const v = await probeMedia(silent);
		expect(v.hasAudio).toBe(false);
		expect(checkExpectations(v, { audio: true })).toEqual(["no audio stream"]);
	});

	test("the duration expectation is one frame wide by default and counts in frames", async () => {
		const s = await probeMedia(SAMPLE);
		expect(checkExpectations(s, { durationSec: 1.03 })).toEqual([]);
		expect(checkExpectations(s, { durationSec: 1.05 })).toHaveLength(1);
		expect(
			checkExpectations(s, { durationSec: 1.05, withinFrames: 2 }),
		).toEqual([]);
		expect(checkExpectations(s, { size: "1080x1920" })).toEqual([
			"size is 180x320, expected 1080x1920",
		]);
	});

	test("the CLI exits 0 on a match, 1 on a miss with the reason on stderr, 2 on a missing file", async () => {
		const ok = await sh([
			"bun",
			lib("probe.ts"),
			SAMPLE,
			"--size",
			"180x320",
			"--audio",
		]);
		expect(ok.code).toBe(0);
		expect(JSON.parse(ok.stdout).width).toBe(180);
		const miss = await sh([
			"bun",
			lib("probe.ts"),
			SAMPLE,
			"--size",
			"1080x1920",
		]);
		expect(miss.code).toBe(1);
		expect(miss.stderr).toContain("expected 1080x1920");
		const gone = await sh([
			"bun",
			lib("probe.ts"),
			join(tempDir(), "nope.mp4"),
		]);
		expect(gone.code).toBe(2);
	});
});

describe("true peak", () => {
	test("a tone at half of full scale measures -6.02 dBTP", async () => {
		expect(await truePeakDbtp(SAMPLE)).toBeCloseTo(-6.02, 1);
	});

	test("full scale is above -1 dBTP and the CLI exits 1 against --max -1", async () => {
		const dir = tempDir();
		const loud = join(dir, "loud.wav");
		await ffmpeg(
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:duration=1,volume=8",
			"-c:a",
			"pcm_s16le",
			loud,
		);
		expect(await truePeakDbtp(loud)).toBeGreaterThan(-1);
		const r = await sh(["bun", lib("true-peak.ts"), loud, "--max", "-1"]);
		expect(r.code).toBe(1);
		expect(r.stderr).toContain("above the limit -1");
		const ok = await sh(["bun", lib("true-peak.ts"), SAMPLE, "--max", "-1"]);
		expect(ok.code).toBe(0);
		expect(JSON.parse(ok.stdout).truePeakDbtp).toBeCloseTo(-6.02, 1);
	});

	test("silence is -Infinity and a file without audio is an error", async () => {
		const dir = tempDir();
		const quiet = join(dir, "quiet.wav");
		await ffmpeg(
			"-f",
			"lavfi",
			"-i",
			"anullsrc=r=48000:cl=mono",
			"-t",
			"1",
			quiet,
		);
		expect(await truePeakDbtp(quiet)).toBe(Number.NEGATIVE_INFINITY);
		const silent = join(dir, "v.mp4");
		await ffmpeg(
			"-f",
			"lavfi",
			"-i",
			"testsrc2=size=160x90:rate=30:duration=1",
			"-an",
			silent,
		);
		await expect(truePeakDbtp(silent)).rejects.toThrow(ToolError);
	});
});

describe("frame diff", () => {
	test("pixelMetrics: identical is capped at 100 dB, one off-by-one channel is exact", () => {
		const a = new Uint8Array([10, 20, 30, 40, 50, 60]);
		expect(pixelMetrics(a, a)).toEqual({ psnr: 100, meanAbs: 0, maxAbs: 0 });
		const b = new Uint8Array([11, 20, 30, 40, 50, 60]);
		const m = pixelMetrics(a, b);
		expect(m.maxAbs).toBe(1);
		expect(m.meanAbs).toBeCloseTo(1 / 6, 6);
		expect(m.psnr).toBeCloseTo(10 * Math.log10((255 * 255) / (1 / 6)), 6);
	});

	test("the same file twice is identical at every timestamp", async () => {
		const r = await frameDiff(SAMPLE, SAMPLE, [0.1, 0.5, 0.9]);
		expect(r.frames).toHaveLength(3);
		expect(r.summary).toMatchObject({
			minPsnr: 100,
			minSsim: 1,
			maxMeanAbs: 0,
			maxAbs: 0,
		});
	});

	test("a render shifted by 2 px or by one frame is far from the sample; an image can stand in for a video", async () => {
		const dir = tempDir();
		const shifted = join(dir, "shift-px.mkv");
		const late = join(dir, "shift-time.mkv");
		expect((await sh(["bash", MAKE_SAMPLE, "shift-px", shifted])).code).toBe(0);
		expect((await sh(["bash", MAKE_SAMPLE, "shift-time", late])).code).toBe(0);
		expect(
			(await frameDiff(SAMPLE, shifted, [0.5])).summary.minPsnr,
		).toBeLessThan(20);
		expect((await frameDiff(SAMPLE, late, [0.5])).summary.minPsnr).toBeLessThan(
			25,
		);

		const png = join(dir, "f.png");
		await ffmpeg("-ss", "0.5", "-i", SAMPLE, "-frames:v", "1", png);
		const same = await frameDiff(png, SAMPLE, [0.5]);
		expect(same.summary.minPsnr).toBeGreaterThan(60);
	});

	test("SSIM is the same on every run, also with several runs at once (one frame pair, not whichever ffmpeg had read)", async () => {
		const reference = join(tempDir(), "lossless.mkv");
		expect((await sh(["bash", MAKE_SAMPLE, "lossless", reference])).code).toBe(
			0,
		);
		const runs = await Promise.all(
			Array.from({ length: 8 }, () => frameDiff(reference, SAMPLE, [0.1, 0.5])),
		);
		const first = JSON.stringify(runs[0]?.frames);
		for (const r of runs) expect(JSON.stringify(r.frames)).toBe(first);
	});

	test("RGB inputs (FFV1 gbrp, as lossless renders are stored) get an SSIM too", async () => {
		const dir = tempDir();
		const rgb = join(dir, "rgb.mkv");
		await ffmpeg("-i", SAMPLE, "-an", "-c:v", "ffv1", "-pix_fmt", "gbrp", rgb);
		// 404201719 (#959): every selected frame of an RGB lossless export has a defined, perfect self-SSIM.
		const times = [0.1, 0.25, 0.5, 0.75];
		const self = await frameDiff(rgb, rgb, times);
		expect(self.frames.map((f) => f.ssim)).toEqual(times.map(() => 1));
		expect(self.summary.minSsim).toBe(1);
		const vsYuv = await frameDiff(rgb, SAMPLE, [0.5]);
		expect(vsYuv.summary.minSsim).toBeGreaterThan(0.99);
	});

	test("a size mismatch and a timestamp past the end are errors, not numbers", async () => {
		const dir = tempDir();
		const small = join(dir, "small.mkv");
		await ffmpeg(
			"-f",
			"lavfi",
			"-i",
			"testsrc2=size=90x160:rate=30:duration=1",
			small,
		);
		await expect(frameDiff(SAMPLE, small, [0.5])).rejects.toThrow(
			"size mismatch",
		);
		await expect(frameDiff(SAMPLE, SAMPLE, [5])).rejects.toThrow("no frame");
	});

	test("evenTimes spreads timestamps over the duration without touching the end", () => {
		expect(evenTimes(2, 4)).toEqual([0.25, 0.75, 1.25, 1.75]);
	});

	test("the CLI fails on a threshold the pair misses", async () => {
		const ok = await sh([
			"bun",
			lib("frame-diff.ts"),
			SAMPLE,
			SAMPLE,
			"--count",
			"3",
			"--min-psnr",
			"99",
			"--min-ssim",
			"0.999",
		]);
		expect(ok.code).toBe(0);
		const dir = tempDir();
		const shifted = join(dir, "shift-px.mkv");
		await sh(["bash", MAKE_SAMPLE, "shift-px", shifted]);
		const bad = await sh([
			"bun",
			lib("frame-diff.ts"),
			SAMPLE,
			shifted,
			"--at",
			"0.5",
			"--min-psnr",
			"30",
		]);
		expect(bad.code).toBe(1);
		expect(bad.stderr).toContain("below 30 dB");
	});
});
