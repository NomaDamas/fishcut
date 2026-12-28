// Worker process for heavy jobs. The daemon starts one `bun worker.ts` per job so hashing, probing, encoding and
// provider calls never block the process that owns the documents. Rendering reads a snapshot. Only the daemon
// applies a worker's result to the live project.
//
// Protocol: one JSON line on stdin `{job_id, type, params, data_dir, asset_workspace?}`. NDJSON on stdout:
//   {"event":"progress","fraction":0.5,"message":"..."}   any number of times
//   {"event":"result","result":{...}}                      once on success
//   {"event":"error","message":"...","failure":{...}}      once on failure: the job record's `error` string, and the same
//                                                           failure as an `ErrorBody` (code, retryable, details; #2222)
// The exit code is 0 after a result, 1 after an error.
// Cancel: the daemon sends SIGTERM. The job's `ctx.signal` aborts; the worker reports
// {"event":"error","message":"cancelled"} once the job has stopped its own children, within its cancellation grace period.
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import { failureOf, failureText } from "@fishcut/core/protocol/failure";
import { PUBLISH_REQUEST_TIMEOUT_MS } from "@fishcut/core/publishing";
import { AUDIO_GENERATION_WORKERS } from "./audio-generation-work.ts";
import { audioSearchFetchWorker } from "./audio-search-work.ts";
import { BGM_WORKER_JOBS } from "./bgm-work.ts";
import {
	captionsGenerateWorker,
	captionsTranslateWorker,
} from "./captions-work.ts";
import { COMPOSITION_FRAME_WORKER_JOBS } from "./composition-frame-work.ts";
import {
	compositionBuildWorkerJob,
	compositionWorkerJob,
} from "./composition-work.ts";
import { cutsSuggestWorker } from "./cuts-work.ts";
import { defaultSoundWorker } from "./default-sounds-work.ts";
import { audioForecastWorkerJob } from "./export/audio-forecast-job.ts";
import { exportWorkerJob } from "./export/export-job.ts";
import { framesWorkerJob } from "./export/frames-job.ts";
import { posterWorkerJob } from "./export/poster-job.ts";
import { imageGenerateWorker } from "./image-work.ts";
import type { AssetWorkspace } from "./import-file.ts";
import { manimWorkerJob } from "./manim-work.ts";
import { MediaCache } from "./media-cache.ts";
import { MUSIC_WORKER_JOBS } from "./music-work.ts";
import { PUBLISH_WORKER_JOBS } from "./publishing/publishing-work.ts";
import { REFERENCE_PREVIZ_WORKER_JOBS } from "./reference-previz-work.ts";
import { REFERENCE_SFX_WORKER_JOBS } from "./reference-sfx-work.ts";
import { REFERENCE_WORKER_JOBS } from "./reference-work.ts";
import { videoRestyleWorker } from "./restyle-work.ts";
import { segmentMediaWorker } from "./segment-media-work.ts";
import { sfxLevelWorkerJob } from "./sfx-level-job.ts";
import { SPEECH_WORKER_JOBS } from "./speech/speech-work.ts";
import { STAGE3D_WORKER_JOBS } from "./stage3d-work.ts";
import { starterInstallWorker } from "./starter-sounds-work.ts";
import { VIDEO_EDIT_WORKER_JOBS } from "./video-edit-work.ts";
import { videoGenerateWorker } from "./video-work.ts";
import { visualSearchFetchWorker } from "./visual-search-work.ts";

/** How long a cancelled job may take to stop its children before the worker exits anyway. */
const CANCEL_GRACE_MS = 5000;

/** A publishing worker can be saving a replacement token, including through a keychain child process. */
export function workerCancellation(type: string) {
	const rotating = type === "publish.upload" || type === "publish.metrics";
	return {
		signalGroup: !rotating,
		graceMs: rotating
			? PUBLISH_REQUEST_TIMEOUT_MS + CANCEL_GRACE_MS
			: CANCEL_GRACE_MS,
	};
}

export interface WorkerContext {
	readonly dataDir: string;
	readonly assetWorkspace?: AssetWorkspace;
	readonly jobId: string;
	/** Aborts on cancel (SIGTERM). Jobs that start processes kill them on abort. */
	readonly signal: AbortSignal;
	progress(fraction: number, message?: string): void;
	/** A fact the job record shows (a process left behind, a file left in the work folder). */
	notice(message: string): void;
}

/** One kind of heavy work, run inside the worker process. Register new ones in WORKER_JOBS. */
export interface WorkerJob {
	readonly type: string;
	run(
		params: { readonly [key: string]: Json },
		ctx: WorkerContext,
	): Promise<Json>;
}

/** Sample job: sha256 + ffprobe metadata of one file, through the metadata cache. */
export const probeJob: WorkerJob = {
	type: "media.probe",
	async run(params, ctx) {
		const file = params.file;
		if (typeof file !== "string") throw new Error("params.file is required");
		const cache = new MediaCache(join(ctx.dataDir, "cache", "media"));
		let last = -1;
		const media = await cache.get(file, (f) => {
			const step = Math.floor(f * 10);
			if (step !== last) {
				last = step;
				ctx.progress(f * 0.9, "hashing");
			}
		});
		ctx.progress(1, media.cached ? "metadata from cache" : "probed");
		return media as unknown as Json;
	},
};

export const WORKER_JOBS: readonly WorkerJob[] = [
	probeJob,
	exportWorkerJob,
	framesWorkerJob,
	audioForecastWorkerJob,
	sfxLevelWorkerJob,
	posterWorkerJob,
	...SPEECH_WORKER_JOBS,
	...STAGE3D_WORKER_JOBS,
	compositionBuildWorkerJob,
	compositionWorkerJob,
	...COMPOSITION_FRAME_WORKER_JOBS,
	manimWorkerJob,
	...REFERENCE_WORKER_JOBS,
	...BGM_WORKER_JOBS,
	...REFERENCE_SFX_WORKER_JOBS,
	...REFERENCE_PREVIZ_WORKER_JOBS,
	...MUSIC_WORKER_JOBS,
	...PUBLISH_WORKER_JOBS,
	cutsSuggestWorker,
	captionsGenerateWorker,
	captionsTranslateWorker,
	imageGenerateWorker,
	videoGenerateWorker,
	...AUDIO_GENERATION_WORKERS,
	audioSearchFetchWorker,
	visualSearchFetchWorker,
	starterInstallWorker,
	defaultSoundWorker,
	videoRestyleWorker,
	...VIDEO_EDIT_WORKER_JOBS,
	...segmentMediaWorker,
];

function emit(line: object): void {
	process.stdout.write(`${JSON.stringify(line)}\n`);
}

let cancelling = false;

async function main(): Promise<void> {
	const input = (await new Response(Bun.stdin.stream()).text()).trim();
	const request = JSON.parse(input) as {
		job_id: string;
		type: string;
		params: { [key: string]: Json };
		data_dir: string;
		asset_workspace?: AssetWorkspace;
	};
	const job = WORKER_JOBS.find((j) => j.type === request.type);
	if (!job) throw new Error(`no worker for job type "${request.type}"`);
	if (process.env.FISHCUT_WORKER_DELAY_MS)
		await Bun.sleep(Number(process.env.FISHCUT_WORKER_DELAY_MS));
	const abort = new AbortController();
	process.on("SIGTERM", () => {
		cancelling = true;
		abort.abort();
		setTimeout(() => {
			emit({ event: "error", message: "cancelled" });
			process.exit(143);
		}, workerCancellation(job.type).graceMs).unref();
	});
	const result = await job.run(request.params, {
		dataDir: request.data_dir,
		assetWorkspace: request.asset_workspace,
		jobId: request.job_id,
		signal: abort.signal,
		notice: (message) => emit({ event: "notice", message }),
		progress: (fraction, message) =>
			emit({
				event: "progress",
				fraction,
				...(message ? { message } : {}),
			}),
	});
	emit({ event: "result", result });
}

if (import.meta.main) {
	main().then(
		() => process.exit(0),
		(error: unknown) => {
			const cancelled = cancelling;
			emit({
				event: "error",
				...(cancelled
					? { message: "cancelled" }
					: { message: failureText(error), failure: failureOf(error) }),
			});
			process.exit(cancelled ? 143 : 1);
		},
	);
}
