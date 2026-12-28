// Cut suggestion worker job (worker process side of cuts-jobs.ts). A media file and a language in, the heard words
// with their times out; the worker never sees the document. The provider is the alignment capability used as a
// plain transcriber (no expected text).
import type { Json } from "@fishcut/core/kernel";
import { type Alignment, CAPABILITIES } from "@fishcut/core/providers";
import {
	inProviderWorkDir,
	providerRun,
	workerProvider,
} from "./provider-work.ts";
import type { WorkerJob } from "./worker.ts";

export const cutsSuggestWorker: WorkerJob = {
	type: "cuts.suggest",
	async run(params, ctx) {
		const { provider: aligner, model } = workerProvider<Alignment>(
			params,
			CAPABILITIES.alignment,
		);
		return inProviderWorkDir(ctx, "cuts-", async (workDir) => {
			const heard = await aligner.align(
				{
					model,
					audio: String(params.media),
					language: String(params.language),
				},
				providerRun(ctx, workDir),
			);
			return { words: heard.words } as unknown as Json;
		});
	},
};
