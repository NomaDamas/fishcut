// Worker side of video-edit-jobs.ts: a video file and its asset range in, one video file in the project's import
// folder out. The worker never sees the document. 영상 처리 runs ffmpeg here (a separate program); 자동 배경 제거 and
// AI 영상 편집 call the provider the daemon picked.

import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Json } from "@fishcut/core/kernel";
import { frameCount } from "@fishcut/core/planner";
import { videoProcess } from "@fishcut/core/protocol/video-edits";
import {
	ApiProvider,
	type BackgroundRemoval,
	CAPABILITIES,
	loadProviders,
	safeExternalTail,
	type VideoAiEdit,
} from "@fishcut/core/providers";
import { importName, prepareMediaImport } from "./import-file.ts";
import { recordSuccess } from "./provider-status.ts";
import { inWorkDir, providerFailure, providerRun } from "./provider-work.ts";
import type { WorkerContext, WorkerJob } from "./worker.ts";

const seconds = (us: number) => (us / 1e6).toFixed(6);

/** `atempo` steps for a tempo change (each step must stay within 0.5..2). */
export function atempoChain(tempo: number): string[] {
	const out: string[] = [];
	let t = tempo;
	while (t < 0.5) {
		out.push("atempo=0.5");
		t /= 0.5;
	}
	while (t > 2) {
		out.push("atempo=2");
		t /= 2;
	}
	if (Math.abs(t - 1) > 1e-6) out.push(`atempo=${t.toFixed(6)}`);
	return out;
}

/** The ffmpeg arguments of one 영상 처리 run (exported for the tests). */
export function processArgs(p: {
	media: string;
	in_us: number;
	out_us: number;
	process: string;
	speed: number;
	fps: string;
	out: string;
}): string[] {
	const process = videoProcess(p.process);
	if (!process) throw new Error(`unknown process "${p.process}"`);
	const span = seconds(p.out_us - p.in_us);
	let video: string = process.filter;
	const audio: string[] = [];
	if (process.slowed) {
		const lengthUs = Math.round((p.out_us - p.in_us) / p.speed);
		const [num, den] = p.fps.split("/");
		const frames = frameCount(lengthUs, {
			num: Number(num),
			den: Number(den ?? 1),
		});
		// Seek to the preceding keyframe. Its negative timestamps let the interpolator sample time zero even
		// when the chosen range lies between source frames. Clone the last included picture for its lookahead.
		video = [
			`trim=end=${span}`,
			"tpad=stop_mode=clone:stop=-1",
			`settb=AVTB,setpts=PTS/${p.speed}`,
			video.replace("minterpolate=", `minterpolate=fps=${p.fps}:`),
			`fps=${p.fps}:start_time=0`,
			`trim=end_frame=${frames}`,
		].join(",");
		audio.push(
			`atrim=start=0:end=${span}`,
			"asetpts=PTS-STARTPTS",
			...atempoChain(p.speed),
			"apad",
			`atrim=duration=${seconds(lengthUs)}`,
		);
	}
	return [
		FFMPEG,
		"-nostdin",
		"-v",
		"error",
		"-y",
		...(process.slowed ? ["-noaccurate_seek"] : []),
		"-ss",
		seconds(p.in_us),
		...(process.slowed ? [] : ["-t", span]),
		"-i",
		p.media,
		"-map",
		"0:v:0",
		"-map",
		"0:a:0?",
		"-vf",
		video,
		...(audio.length > 0 ? ["-af", audio.join(",")] : []),
		"-c:v",
		"libx264",
		"-preset",
		"medium",
		"-crf",
		"16",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
		"-b:a",
		"192k",
		"-progress",
		"pipe:1",
		"-nostats",
		p.out,
	];
}

async function runFfmpeg(
	argv: string[],
	lengthUs: number,
	ctx: WorkerContext,
): Promise<void> {
	const proc = Bun.spawn(argv, {
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const stop = () => proc.kill();
	ctx.signal.addEventListener("abort", stop, { once: true });
	const decoder = new TextDecoder();
	for await (const chunk of proc.stdout) {
		// the last out_time_us of the chunk is the newest position
		const m = [...decoder.decode(chunk).matchAll(/out_time_us=(\d+)/g)].at(-1);
		if (m)
			ctx.progress(
				0.05 + 0.85 * Math.min(1, Number(m[1]) / lengthUs),
				"처리 중",
			);
	}
	const code = await proc.exited;
	ctx.signal.removeEventListener("abort", stop);
	if (ctx.signal.aborted) throw new Error("cancelled: 영상 처리 was stopped");
	if (code !== 0) {
		const err = safeExternalTail(await new Response(proc.stderr).text());
		throw new Error(`ffmpeg exited ${code}: ${err}`);
	}
}

/** Puts the finished file in the project's import folder under the asset's name. */
async function intoProject(
	raw: string,
	ext: string,
	params: Parameters<WorkerJob["run"]>[0],
	ctx: WorkerContext,
): Promise<Json> {
	const importMedia = prepareMediaImport(String(params.project_dir), ctx);
	const name = `${importName(String(params.name)).slice(0, 80)}${ext}`;
	return (await importMedia(raw, name)) as unknown as Json;
}

export const videoProcessWorker: WorkerJob = {
	type: "video.process",
	async run(params, ctx) {
		return inWorkDir(ctx, "process-", async (dir) => {
			const raw = join(dir, "processed.mp4");
			const inUs = Number(params.in_us);
			const outUs = Number(params.out_us);
			const speed = Number(params.speed);
			const process = videoProcess(String(params.process));
			const lengthUs = process?.slowed ? (outUs - inUs) / speed : outUs - inUs;
			await runFfmpeg(
				processArgs({
					media: String(params.media),
					in_us: inUs,
					out_us: outUs,
					process: String(params.process),
					speed,
					fps: String(params.fps),
					out: raw,
				}),
				lengthUs,
				ctx,
			);
			const result = await intoProject(raw, ".mp4", params, ctx);
			ctx.progress(1, "처리한 영상 준비됨");
			return result;
		});
	},
};

/** 자동 배경 제거 and AI 영상 편집: the provider the daemon picked writes the file, then it is placed like an import. */
function providerWorker(type: string, ext: string): WorkerJob {
	return {
		type,
		async run(params, ctx) {
			const set = loadProviders();
			const model = set.catalog.get(String(params.model));
			if (!model)
				throw new Error(
					`model "${String(params.model)}" is not in the catalog`,
				);
			return inWorkDir(ctx, "video-edit-", async (dir) => {
				const raw = join(dir, `edited${ext}`);
				const run = providerRun(ctx, dir, {
					scale: 0.9,
					allowPaid: params.allow_paid === true,
				});
				const range = {
					in_us: Number(params.in_us),
					out_us: Number(params.out_us),
				};
				try {
					if (params.capability === CAPABILITIES.backgroundRemoval) {
						const p = set.registry.require<BackgroundRemoval>(
							String(params.provider),
							CAPABILITIES.backgroundRemoval,
						);
						const r = await p.removeBackground(
							{ model, input: String(params.media), range, out: raw },
							run,
						);
						if (r.empty_frames > 0)
							ctx.notice(
								`${r.empty_frames} of ${r.frames} frames had no foreground (fully transparent)`,
							);
					} else {
						const p = set.registry.require<VideoAiEdit>(
							String(params.provider),
							CAPABILITIES.videoAiEdit,
						);
						await p.edit(
							{
								model,
								edit: String(params.edit),
								options: (params.options ?? {}) as {
									[k: string]: string | number | boolean;
								},
								input: String(params.media),
								range,
								out: raw,
							},
							run,
						);
					}
				} catch (error) {
					providerFailure(error);
				}
				const result = await intoProject(raw, ext, params, ctx);
				if (set.registry.get(model.served_by) instanceof ApiProvider)
					recordSuccess(ctx.dataDir, model.id);
				ctx.progress(1, "영상 준비됨");
				return result;
			});
		},
	};
}

export const removeBackgroundWorker = providerWorker(
	"video.remove_background",
	".webm",
);
export const aiEditWorker = providerWorker("video.ai_edit", ".mp4");

export const VIDEO_EDIT_WORKER_JOBS: readonly WorkerJob[] = [
	videoProcessWorker,
	removeBackgroundWorker,
	aiEditWorker,
];
