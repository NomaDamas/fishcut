// Worker side of segment-media-jobs.ts (#1168): ffmpeg makes the 정지 화면 picture and the 거꾸로 재생 file, and
// finds the cut changes for 편집점으로 나누기. A file and times in, a project-relative file or times out; the worker never
// sees the document. ffmpeg runs as a separate program (never linked).

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	autoReversible,
	reverseSourceRefusal,
} from "@fishcut/core/capcut/native-reverse";
import { FFMPEG, FFPROBE, reverseVideoFile } from "@fishcut/core/ffmpeg";
import { runCapture } from "@fishcut/core/ffmpeg/audio";
import type { Json } from "@fishcut/core/kernel";
import { safeExternalTail } from "@fishcut/core/providers";
import type { P } from "./job-params.ts";
import { type CachedMedia, hasAlpha, MediaCache } from "./media-cache.ts";
import type { WorkerContext, WorkerJob } from "./worker.ts";

/** A file the worker made in the project folder, hashed and probed. */
export interface MadeFile {
	readonly path: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly metadata: CachedMedia["metadata"];
}

const seconds = (us: number) => (us / 1_000_000).toFixed(6);

async function ffmpeg(args: string[], ctx: WorkerContext): Promise<string> {
	const proc = Bun.spawn([FFMPEG, "-hide_banner", "-nostdin", "-y", ...args], {
		stdout: "ignore",
		stderr: "pipe",
		stdin: "ignore",
	});
	const abort = () => proc.kill("SIGTERM");
	ctx.signal.addEventListener("abort", abort, { once: true });
	const err = await new Response(proc.stderr).text();
	const code = await proc.exited;
	ctx.signal.removeEventListener("abort", abort);
	if (ctx.signal.aborted) throw new Error("cancelled");
	if (code !== 0)
		throw new Error(`ffmpeg failed (${code}): ${safeExternalTail(err)}`);
	return err;
}

async function made(
	projectDir: string,
	rel: string,
	ctx: WorkerContext,
): Promise<Json> {
	const cache = new MediaCache(join(ctx.dataDir, "cache", "media"));
	const { sha256, bytes, metadata } = await cache.get(join(projectDir, rel));
	return {
		path: rel,
		sha256,
		bytes,
		metadata,
	} satisfies MadeFile as unknown as Json;
}

async function freeze(params: P, ctx: WorkerContext) {
	const projectDir = String(params.project_dir);
	const rel = String(params.out);
	const out = join(projectDir, rel);
	mkdirSync(dirname(out), { recursive: true });
	ctx.progress(0.1, "frame");
	await ffmpeg(
		[
			"-v",
			"error",
			"-ss",
			seconds(Number(params.source_us)),
			"-i",
			String(params.file),
			"-frames:v",
			"1",
			"-update",
			"1",
			out,
		],
		ctx,
	);
	ctx.progress(0.9, "hash");
	return made(projectDir, rel, ctx);
}

/**
 * Why the file cannot be reversed the way CapCut stores it (#1554): the CLI's conditions on the file
 * (`reverseSourceRefusal`) and what the pinned ffmpeg can make (`autoReversible`). Asked before anything is made.
 */
async function nativeRefusal(
	file: string,
	native: P,
): Promise<string | undefined> {
	const { code, stdout, stderr } = await runCapture([
		FFPROBE,
		"-v",
		"error",
		"-print_format",
		"json",
		"-show_streams",
		"-show_format",
		file,
	]);
	if (code !== 0)
		return `ffprobe cannot read the file (exit ${code}${stderr.trim() ? `: ${safeExternalTail(stderr)}` : ""})`;
	const info = JSON.parse(new TextDecoder().decode(stdout)) as {
		format?: { duration?: string };
		streams?: {
			codec_type?: string;
			pix_fmt?: string;
			tags?: { alpha_mode?: string; ALPHA_MODE?: string };
			color_transfer?: string;
			nb_frames?: string;
			r_frame_rate?: string;
		}[];
	};
	const streams = info.streams ?? [];
	const video = streams.find((s) => s.codec_type === "video");
	if (!video) return "the file has no video stream";
	const why = reverseSourceRefusal(
		{
			hasAudio: streams.some((s) => s.codec_type === "audio"),
			hasAlpha: hasAlpha(video),
			frames: Number(video.nb_frames),
			frameRate: video.r_frame_rate,
			durationUs: Math.round(Number(info.format?.duration) * 1_000_000),
		},
		Number(native.duration_us),
		Number(native.slack_us),
	);
	if (why !== undefined) return why;
	return autoReversible(video)
		? undefined
		: "automatic reverse supports 8-bit SDR yuv420p only";
}

async function reverse(params: P, ctx: WorkerContext) {
	const projectDir = String(params.project_dir);
	const rel = String(params.out);
	const out = join(projectDir, rel);
	const native = params.native as P | undefined;
	if (native) {
		const why = await nativeRefusal(String(params.file), native);
		if (why !== undefined)
			throw new Error(
				`CapCut's draft cannot take this edit yet: 거꾸로 재생: ${why}`,
			);
	}
	await reverseVideoFile(
		{
			file: String(params.file),
			out,
			inUs: Number(params.in_us),
			outUs: Number(params.out_us),
			hasAudio: params.has_audio === true,
			scratch: join(ctx.dataDir, "tmp"),
			progress: (fraction, detail) => ctx.progress(fraction, detail),
		},
		(argv) => ffmpeg(argv, ctx),
	);
	ctx.progress(0.95, "hash");
	return made(projectDir, rel, ctx);
}

/** Source times (µs, the file's clock) where a frame's scene score is above the threshold, inside [in, out). */
async function scenes(params: P, ctx: WorkerContext) {
	const inUs = Number(params.in_us);
	const outUs = Number(params.out_us);
	ctx.progress(0.1, "scenes");
	const log = await ffmpeg(
		[
			"-ss",
			seconds(inUs),
			"-t",
			seconds(outUs - inUs),
			"-i",
			String(params.file),
			"-map",
			"0:v:0",
			"-vf",
			`select='gt(scene,${Number(params.threshold)})',showinfo`,
			"-f",
			"null",
			"-",
		],
		ctx,
	);
	const times: number[] = [];
	for (const m of log.matchAll(
		/\[Parsed_showinfo[^\]]*\][^\n]*?pts_time:\s*([0-9.]+)/g,
	))
		times.push(inUs + Math.round(Number(m[1]) * 1_000_000));
	return { times_us: times } as unknown as Json;
}

export const segmentMediaWorker: WorkerJob[] = [
	{ type: "media.freeze_frame", run: freeze },
	{
		type: "media.reverse",
		run: (p, ctx) => (p.op === "none" ? Promise.resolve({}) : reverse(p, ctx)),
	},
	{ type: "media.split_cuts", run: scenes },
];
