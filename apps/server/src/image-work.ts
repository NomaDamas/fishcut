// Image generation worker job (worker process side of image-jobs.ts). A prompt and a model in, one image file in
// the project's import folder out; the worker never sees the document. The key is read here, in this process, by
// the provider; it is not in the params and not in the result.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	ApiProvider,
	CAPABILITIES,
	type ImageGeneration,
	imageExtension,
} from "@fishcut/core/providers";
import type { GeneratedImage } from "./image-jobs.ts";
import { importName, prepareMediaImport } from "./import-file.ts";
import { recordSuccess } from "./provider-status.ts";
import {
	inProviderWorkDir,
	providerRun,
	workerProvider,
} from "./provider-work.ts";
import type { WorkerJob } from "./worker.ts";

export const imageGenerateWorker: WorkerJob = {
	type: "image.generate",
	async run(params, ctx) {
		const { provider, model } = workerProvider<ImageGeneration>(
			params,
			CAPABILITIES.imageGeneration,
		);
		const importMedia = prepareMediaImport(String(params.project_dir), ctx);
		return inProviderWorkDir(ctx, "image-", async (workDir) => {
			const raw = join(workDir, "image.bin");
			const { session } = await provider.generate(
				{ model, prompt: String(params.prompt), out: raw },
				providerRun(ctx, workDir, {
					scale: 0.9,
					allowPaid: params.allow_paid === true,
				}),
			);
			const ext = imageExtension(readFileSync(raw).subarray(0, 16));
			if (!ext)
				throw new Error(
					"bad_result: the service did not send a PNG, JPEG or WebP image",
				);
			const name = `${importName(String(params.name)).slice(0, 80)}${ext}`;
			const media = await importMedia(raw, name);
			if (provider instanceof ApiProvider) recordSuccess(ctx.dataDir, model.id);
			ctx.progress(1, "image ready");
			const result: GeneratedImage = session ? { ...media, session } : media;
			return result as unknown as Json;
		});
	},
};
