// Video generation worker job (worker process side of video-jobs.ts). A prompt and a model in, one video file in
// the project's import folder out; the worker never sees the document. The key is read here, in this process, by
// the provider; it is not in the params and not in the result.
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	ApiProvider,
	CAPABILITIES,
	type VideoGeneration,
} from "@fishcut/core/providers";
import { importName, prepareMediaImport } from "./import-file.ts";
import { MediaCache } from "./media-cache.ts";
import { recordSuccess } from "./provider-status.ts";
import {
	inProviderWorkDir,
	providerRun,
	workerProvider,
} from "./provider-work.ts";
import type { GeneratedVideo } from "./video-jobs.ts";
import type { WorkerJob } from "./worker.ts";

export const videoGenerateWorker: WorkerJob = {
	type: "video.generate",
	async run(params, ctx) {
		const { provider, model } = workerProvider<VideoGeneration>(
			params,
			CAPABILITIES.videoGeneration,
		);
		const importMedia = prepareMediaImport(String(params.project_dir), ctx);
		return inProviderWorkDir(ctx, "video-", async (workDir) => {
			const raw = join(workDir, "video.mp4");
			await provider.generate(
				{ model, prompt: String(params.prompt), out: raw },
				providerRun(ctx, workDir, {
					scale: 0.9,
					allowPaid: params.allow_paid === true,
				}),
			);
			const checked = await new MediaCache(
				join(ctx.dataDir, "cache", "media"),
			).get(raw);
			if (
				!checked.metadata.has_video ||
				!checked.metadata.duration_us ||
				!checked.metadata.width ||
				!checked.metadata.height
			)
				throw new Error(
					"bad_result: provider did not produce a video with a measured duration and dimensions",
				);
			const container = checked.metadata.container;
			const ext =
				container.includes("webm") || container.includes("matroska")
					? ".webm"
					: container.includes("mp4") || container.includes("mov")
						? ".mp4"
						: undefined;
			if (!ext)
				throw new Error("bad_result: provider must produce MP4 or WebM video");
			ctx.signal.throwIfAborted();
			const name = `${importName(String(params.name)).slice(0, 80)}${ext}`;
			const result: GeneratedVideo = await importMedia(raw, name);
			if (provider instanceof ApiProvider) recordSuccess(ctx.dataDir, model.id);
			ctx.progress(1, "video ready");
			return result as unknown as Json;
		});
	},
};
