// Frame difference between two videos or images at given timestamps.
// Per frame: PSNR (dB, capped at 100 for identical frames), SSIM (ffmpeg ssim filter, "All"), mean and max
// absolute RGB difference (0-255). The summary carries the worst case over the timestamps, which is what a
// tolerance has to hold for.
// Library: frameDiff(a, b, times). CLI: bun frame-diff.ts <a> <b> (--at 0,0.5,1 | --count N)
// [--min-psnr DB] [--min-ssim X]. Prints JSON; exits 1 when a given threshold is missed, 2 on a tool error.
import { parseArgs } from "node:util";
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import { lastLines, round, run, ToolError } from "./exec.ts";
import { probeMedia } from "./probe.ts";

export const PSNR_CAP_DB = 100;

export interface FrameMetrics {
	atSec: number;
	psnr: number;
	ssim: number;
	meanAbs: number;
	maxAbs: number;
}

export interface DiffSummary {
	minPsnr: number;
	meanPsnr: number;
	minSsim: number;
	meanSsim: number;
	maxMeanAbs: number;
	maxAbs: number;
}

export interface FrameDiffResult {
	a: string;
	b: string;
	width: number;
	height: number;
	frames: FrameMetrics[];
	summary: DiffSummary;
}

const IMAGE_EXT = /\.(png|jpe?g|bmp|webp|tiff?)$/i;

function seekArgs(path: string, atSec: number): string[] {
	return IMAGE_EXT.test(path) ? [] : ["-ss", String(atSec)];
}

/** One frame as raw RGB24 of `width` x `height`. `vf` is an optional ffmpeg filter chain that must give that size. */
export async function rawFrame(
	path: string,
	atSec: number,
	width: number,
	height: number,
	vf?: string,
): Promise<Uint8Array> {
	const r = await run([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		...seekArgs(path, atSec),
		"-i",
		path,
		...(vf ? ["-vf", vf] : []),
		"-frames:v",
		"1",
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgb24",
		"-",
	]);
	if (r.code !== 0)
		throw new ToolError(
			`ffmpeg failed reading ${path} at ${atSec}s: ${lastLines(r.stderr)}`,
		);
	if (r.stdout.length !== width * height * 3) {
		throw new ToolError(
			`no frame in ${path} at ${atSec}s (is the timestamp inside the video?)`,
		);
	}
	return r.stdout;
}

// `trim` keeps the filter to the one frame we mean: with -frames:v 1 alone ffmpeg may already have fed the filter a
// second frame pair, and how often that happens varies from run to run, which changes the mean.
async function ssimOf(a: string, b: string, atSec: number): Promise<number> {
	// Under load the SSIM summary line has gone missing from a run that read the frame (twice at the same AC-3
	// sample, never when repeated alone); try again before calling it a failure.
	let last = "";
	for (let attempt = 0; attempt < 3; attempt++) {
		const value = await ssimOnce(a, b, atSec);
		if (typeof value === "number") return value;
		last = value.error;
	}
	throw new ToolError(
		`ssim failed for ${a} vs ${b} at ${atSec}s (3 tries): ${last}`,
	);
}

async function ssimOnce(
	a: string,
	b: string,
	atSec: number,
): Promise<number | { error: string }> {
	const r = await run([
		FFMPEG,
		"-hide_banner",
		"-nostats",
		"-v",
		"info",
		...seekArgs(a, atSec),
		"-i",
		a,
		...seekArgs(b, atSec),
		"-i",
		b,
		"-frames:v",
		"1",
		"-lavfi",
		"[0:v]trim=end_frame=1[a];[1:v]trim=end_frame=1[b];[a][b]ssim",
		"-f",
		"null",
		"-",
	]);
	const m =
		// YUV inputs print Y/U/V planes, RGB (gbrp, e.g. lossless FFV1) inputs print R/G/B.
		/SSIM (?:[YUVRGB]:\S+ \(\S+\) ){3}All:(\d+(?:\.\d+)?)/.exec(r.stderr);
	if (r.code !== 0 || !m || m[1] === undefined)
		return { error: `exit ${r.code}: ${lastLines(r.stderr)}` };
	return Number(m[1]);
}

/** Pixel metrics of two equally sized RGB buffers. */
export function pixelMetrics(
	a: Uint8Array,
	b: Uint8Array,
): { psnr: number; meanAbs: number; maxAbs: number } {
	if (a.length !== b.length) throw new ToolError("frames differ in size");
	let sumSq = 0;
	let sumAbs = 0;
	let maxAbs = 0;
	for (let i = 0; i < a.length; i++) {
		const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
		sumSq += d * d;
		sumAbs += d;
		if (d > maxAbs) maxAbs = d;
	}
	const mse = sumSq / a.length;
	const psnr =
		mse === 0
			? PSNR_CAP_DB
			: Math.min(PSNR_CAP_DB, 10 * Math.log10((255 * 255) / mse));
	return { psnr, meanAbs: sumAbs / a.length, maxAbs };
}

export function summarize(frames: FrameMetrics[]): DiffSummary {
	const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
	return {
		minPsnr: round(Math.min(...frames.map((f) => f.psnr)), 2),
		meanPsnr: round(mean(frames.map((f) => f.psnr)), 2),
		minSsim: round(Math.min(...frames.map((f) => f.ssim)), 4),
		meanSsim: round(mean(frames.map((f) => f.ssim)), 4),
		maxMeanAbs: round(Math.max(...frames.map((f) => f.meanAbs)), 3),
		maxAbs: Math.max(...frames.map((f) => f.maxAbs)),
	};
}

export async function frameDiff(
	a: string,
	b: string,
	times: number[],
): Promise<FrameDiffResult> {
	if (times.length === 0)
		throw new ToolError("frameDiff needs at least one timestamp");
	const [pa, pb] = await Promise.all([probeMedia(a), probeMedia(b)]);
	if (
		pa.width === null ||
		pb.width === null ||
		pa.height === null ||
		pb.height === null
	) {
		throw new ToolError("both inputs need a video stream or be images");
	}
	if (pa.width !== pb.width || pa.height !== pb.height) {
		throw new ToolError(
			`size mismatch: ${a} is ${pa.width}x${pa.height}, ${b} is ${pb.width}x${pb.height}`,
		);
	}
	const { width, height } = pa;
	const frames = await Promise.all(
		times.map(async (atSec): Promise<FrameMetrics> => {
			const [fa, fb, ssim] = await Promise.all([
				rawFrame(a, atSec, width, height),
				rawFrame(b, atSec, width, height),
				ssimOf(a, b, atSec),
			]);
			const px = pixelMetrics(fa, fb);
			return {
				atSec,
				psnr: round(px.psnr, 2),
				ssim: round(ssim, 4),
				meanAbs: round(px.meanAbs, 3),
				maxAbs: px.maxAbs,
			};
		}),
	);
	return { a, b, width, height, frames, summary: summarize(frames) };
}

/** `count` timestamps spread over the middle of a duration, never on the last frame. */
export function evenTimes(durationSec: number, count: number): number[] {
	return Array.from({ length: count }, (_, i) =>
		round(((i + 0.5) / count) * durationSec, 3),
	);
}

export function parseTimes(text: string): number[] {
	const times = text.split(",").map((t) => Number(t.trim()));
	if (times.some((t) => !Number.isFinite(t) || t < 0))
		throw new ToolError(`bad timestamp list: ${text}`);
	return times;
}

if (import.meta.main) {
	try {
		const { values, positionals } = parseArgs({
			args: Bun.argv.slice(2),
			allowPositionals: true,
			options: {
				at: { type: "string" },
				count: { type: "string" },
				"min-psnr": { type: "string" },
				"min-ssim": { type: "string" },
			},
		});
		const [a, b] = positionals;
		if (
			!a ||
			!b ||
			(values.at === undefined) === (values.count === undefined)
		) {
			throw new ToolError(
				"usage: frame-diff.ts <a> <b> (--at 0,0.5,1 | --count N) [--min-psnr DB] [--min-ssim X]",
			);
		}
		let times: number[];
		if (values.at !== undefined) {
			times = parseTimes(values.at);
		} else {
			const durations = [
				(await probeMedia(a)).durationSec,
				(await probeMedia(b)).durationSec,
			].filter((d): d is number => d !== null);
			if (durations.length === 0) {
				throw new ToolError("--count needs a video; use --at for images");
			}
			times = evenTimes(Math.min(...durations), Number(values.count));
		}
		const result = await frameDiff(a, b, times);
		console.log(JSON.stringify(result));
		const problems: string[] = [];
		if (
			values["min-psnr"] !== undefined &&
			result.summary.minPsnr < Number(values["min-psnr"])
		) {
			problems.push(
				`min PSNR ${result.summary.minPsnr} dB is below ${values["min-psnr"]} dB`,
			);
		}
		if (
			values["min-ssim"] !== undefined &&
			result.summary.minSsim < Number(values["min-ssim"])
		) {
			problems.push(
				`min SSIM ${result.summary.minSsim} is below ${values["min-ssim"]}`,
			);
		}
		for (const p of problems) console.error(p);
		process.exit(problems.length === 0 ? 0 : 1);
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exit(2);
	}
}
