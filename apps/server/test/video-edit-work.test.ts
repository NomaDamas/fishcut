// 영상 처리's ffmpeg arguments (#1169): the filter of each kind from the one list (protocol/video-edits.ts), and
// 광학 흐름 stretching the range to the segment's length with the in-between frames at the document's rate and the
// sound slowed by atempo steps. The job end to end is apps/cli/test/picture-look.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { VIDEO_PROCESSES } from "@fishcut/core/protocol/video-edits";
import { atempoChain, processArgs } from "../src/video-edit-work.ts";

const base = {
	media: "/p/clip.mp4",
	in_us: 500_000,
	out_us: 1_500_000,
	speed: 1,
	fps: "30/1",
	out: "/t/out.mp4",
};
const vf = (argv: string[]) => argv[argv.indexOf("-vf") + 1];

describe("video.process arguments", () => {
	test("each kind runs its filter over the range, re-encoded once", () => {
		for (const p of VIDEO_PROCESSES.filter((x) => !x.slowed)) {
			const argv = processArgs({ ...base, process: p.id });
			expect(vf(argv)).toBe(p.filter);
			expect(argv.slice(argv.indexOf("-ss"), argv.indexOf("-ss") + 4)).toEqual([
				"-ss",
				"0.500000",
				"-t",
				"1.000000",
			]);
			expect(argv).not.toContain("-af");
			expect(argv.filter((a) => a === "-t").length).toBe(1);
		}
		expect(() => processArgs({ ...base, process: "nope" })).toThrow();
	});

	test("광학 흐름 at 0.25x stretches the range and makes frames at the document rate; the sound follows", () => {
		const argv = processArgs({ ...base, process: "optical_flow", speed: 0.25 });
		expect(vf(argv)).toContain("setpts=PTS/0.25,minterpolate=fps=30/1:");
		expect(vf(argv)).toEndWith(",fps=30/1:start_time=0,trim=end_frame=120");
		expect(argv[argv.indexOf("-af") + 1]).toBe(
			"atrim=start=0:end=1.000000,asetpts=PTS-STARTPTS,atempo=0.5,atempo=0.500000,apad,atrim=duration=4.000000",
		);

		expect(atempoChain(0.3)).toEqual(["atempo=0.5", "atempo=0.600000"]);
		expect(atempoChain(3)).toEqual(["atempo=2", "atempo=1.500000"]);
		expect(atempoChain(1)).toEqual([]);
	});
});

function runMedia(argv: string[]): Buffer {
	const result = Bun.spawnSync(argv);
	expect(result.exitCode, result.stderr.toString()).toBe(0);
	return result.stdout;
}

// 5121feb05 / #1991. At 30 source frames per second the luma of frame n is exactly 16 + 3n.
// A fractional seek must keep the original time origin and the last selected picture. File duration alone
// would miss a nonzero first PTS, a frozen tail or a track that finishes early beside longer audio.
test("optical flow puts the selected source pictures on every project frame, from time zero", () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-flow-range-"));
	try {
		const media = join(dir, "source.mp4");
		runMedia([
			FFMPEG,
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"nullsrc=size=64x64:rate=30:duration=2,geq=lum='16+3*N':cb=128:cr=128",
			"-c:v",
			"libx264",
			"-crf",
			"0",
			"-g",
			"15",
			"-bf",
			"0",
			media,
		]);
		const cases = [
			{ start: 0, span: 750_000, duration: 1_500_000 }, // original 0.5x example
			{ start: 200_000, span: 500_000, duration: 1_000_000 },
			{ start: 250_000, span: 750_000, duration: 1_500_000 },
			{ start: 250_000, span: 750_000, duration: 1_000_000 },
			{ start: 599_000, span: 300_000, duration: 600_000 }, // non-integral frame count
			{ start: 708_000, span: 5_000, duration: 200_000 }, // entirely between source frames
			{ start: 1_487_000, span: 513_000, duration: 700_001 }, // ends at EOF
		];
		for (const { start, span, duration } of cases) {
			for (const [num, den] of [
				[24, 1],
				[30, 1],
				[30_000, 1001],
			] as const) {
				const fps = `${num}/${den}`;
				const describe = `source ${start} + ${span} us in ${duration} us at ${fps}`;
				const out = join(dir, "retimed.mp4");
				runMedia(
					processArgs({
						...base,
						process: "optical_flow",
						media,
						out,
						in_us: start,
						out_us: start + span,
						speed: span / duration,
						fps,
					}),
				);
				const probe = runMedia([
					FFPROBE,
					"-v",
					"error",
					"-select_streams",
					"v:0",
					"-show_frames",
					"-show_entries",
					"frame=best_effort_timestamp_time",
					"-of",
					"json",
					out,
				]);
				const frames: { best_effort_timestamp_time: string }[] = JSON.parse(
					probe.toString(),
				).frames;
				const count = Math.ceil((duration * num) / (1_000_000 * den));
				expect(frames.length, describe).toBe(count);
				const decode = runMedia([
					FFMPEG,
					"-v",
					"error",
					"-i",
					out,
					"-vf",
					"crop=2:2:0:0",
					"-f",
					"rawvideo",
					"-pix_fmt",
					"yuv420p",
					"-fps_mode",
					"passthrough",
					"pipe:1",
				]);
				expect(decode.length, describe).toBe(count * 6);
				const lastSourceFrame =
					Math.ceil(((start + span) * 30) / 1_000_000) - 1;
				for (const [i, frame] of frames.entries()) {
					const t = (i * den) / num;
					expect(
						Number(frame.best_effort_timestamp_time),
						describe,
					).toBeCloseTo(t, 5);
					const sourceFrame = Math.min(
						lastSourceFrame,
						(start / 1_000_000 + (t * span) / duration) * 30,
					);
					const expectedLuma = 16 + 3 * sourceFrame;
					// Motion interpolation and the final H.264 encode quantize the ramp to integer luma.
					expect(
						Math.abs(Number(decode[i * 6]) - expectedLuma),
						`${describe}, frame ${i}`,
					).toBeLessThanOrEqual(2);
				}
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, 30_000);

test("optical flow retimes the audio from the selected range without including the preceding keyframe's sound", () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-flow-audio-"));
	try {
		const media = join(dir, "audio-range.mp4");
		runMedia([
			FFMPEG,
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=size=64x64:rate=30:duration=2",
			"-f",
			"lavfi",
			"-i",
			"aevalsrc='if(between(t,0.25,0.75),0.5*sin(2*PI*440*t),0)':s=48000:d=2",
			"-c:v",
			"libx264",
			"-g",
			"60",
			"-c:a",
			"aac",
			media,
		]);
		for (const [start, audible] of [
			[251_000, true],
			[751_000, false],
		] as const) {
			for (const speed of [0.5, 0.75]) {
				const out = join(dir, "retimed.mp4");
				runMedia(
					processArgs({
						...base,
						media,
						out,
						process: "optical_flow",
						in_us: start,
						out_us: start + 300_000,
						speed,
					}),
				);
				const probe = runMedia([
					FFPROBE,
					"-v",
					"error",
					"-select_streams",
					"a:0",
					"-show_entries",
					"stream=start_time,duration",
					"-of",
					"json",
					out,
				]);
				const [audio] = JSON.parse(probe.toString()).streams;
				expect(Number(audio.start_time)).toBe(0);
				expect(Number(audio.duration)).toBeCloseTo(0.3 / speed, 3);
				const samples = runMedia([
					FFMPEG,
					"-v",
					"error",
					"-i",
					out,
					"-ss",
					"0.1",
					"-t",
					"0.15",
					"-vn",
					"-ar",
					"48000",
					"-ac",
					"1",
					"-f",
					"s16le",
					"pipe:1",
				]);
				expect(samples.length).toBe(7200 * 2);
				let peak = 0;
				for (let i = 0; i < samples.length; i += 2)
					peak = Math.max(peak, Math.abs(samples.readInt16LE(i)));
				if (audible) expect(peak).toBeGreaterThan(10_000);
				else expect(peak).toBeLessThan(100);
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
