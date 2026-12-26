// AI 화풍 worker job (worker process side of restyle-jobs.ts). A video file, its asset range and a prompt in, one
// video file in the project's import folder out; the worker never sees the document.
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	ApiProvider,
	CAPABILITIES,
	type VideoRestyle,
} from "@fishcut/core/providers";
import { importName, prepareMediaImport } from "./import-file.ts";
import { recordSuccess } from "./provider-status.ts";
import {
	inProviderWorkDir,
	providerRun,
	workerProvider,
} from "./provider-work.ts";
import type { RestyledVideo } from "./restyle-jobs.ts";
import type { WorkerJob } from "./worker.ts";

export const videoRestyleWorker: WorkerJob = {
	type: "video.restyle",
	async run(params, ctx) {
		const { provider, model } = workerProvider<VideoRestyle>(
			params,
			CAPABILITIES.videoRestyle,
		);
		const importMedia = prepareMediaImport(String(params.project_dir), ctx);
		return inProviderWorkDir(ctx, "restyle-", async (workDir) => {
			const raw = join(workDir, "restyled.mp4");
			await provider.restyle(
				{
					model,
					input: String(params.media),
					range: {
						in_us: Number(params.in_us),
						out_us: Number(params.out_us),
					},
					prompt: String(params.prompt),
					out: raw,
				},
				providerRun(ctx, workDir, {
					scale: 0.9,
					allowPaid: params.allow_paid === true,
				}),
			);
			const name = `${importName(String(params.name)).slice(0, 80)}.mp4`;
			const result: RestyledVideo = await importMedia(raw, name);
			if (provider instanceof ApiProvider) recordSuccess(ctx.dataDir, model.id);
			ctx.progress(1, "restyled video ready");
			return result as unknown as Json;
		});
	},
};
