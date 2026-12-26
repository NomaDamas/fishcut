// Music recognition worker job (worker process side of music-jobs.ts). A file path and windows in, plain JSON
// out; the worker never sees the document. Providers are built the same way the daemon built them.
import type { Json } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	checkMusicSegments,
	defaultMusicSegments,
	durationUs,
	type MusicRecognition,
	modelWindowUs,
} from "@fishcut/core/providers";
import { inProviderWorkDir, workerProvider } from "./provider-work.ts";
import type { WorkerJob } from "./worker.ts";

export const recognizeWork: WorkerJob = {
	type: "music.recognize",
	async run(params, ctx) {
		const { provider, model } = workerProvider<MusicRecognition>(
			params,
			CAPABILITIES.musicRecognition,
		);
		const file = String(params.file);
		return inProviderWorkDir(ctx, "music-", async (workDir) => {
			const window = modelWindowUs(model);
			const segments =
				params.segments === null || params.segments === undefined
					? defaultMusicSegments(await durationUs(file), window)
					: checkMusicSegments(params.segments, window);
			const result = await provider.recognize(
				{ model, file, segments },
				{
					workDir,
					progress: (f, m) => ctx.progress(f, m),
					signal: ctx.signal,
				},
			);
			return result as unknown as Json;
		});
	},
};

export const MUSIC_WORKER_JOBS: readonly WorkerJob[] = [recognizeWork];
