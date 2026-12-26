// 자동 자막 worker job (worker process side of captions-jobs.ts). Media files and a language in, each file's heard
// words with their times (on the file's own clock) and the pauses measured in it out; the worker never sees the
// document. The provider is the alignment capability used as a plain transcriber (no expected text), as in
// cuts-work.ts. The pauses (`recordedPauses`, rules.json `recorded_onset`, #1716) are left out for a file ffmpeg cannot
// measure, with a notice: its words then keep the provider's times. `captions.translate`: lines and two languages in,
// one translated line per line out (capability translation).
import { basename } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	type Alignment,
	CAPABILITIES,
	checkTranslation,
	recordedPauses,
	type Span,
	type Translation,
} from "@fishcut/core/providers";
import {
	inProviderWorkDir,
	providerRun,
	workerProvider,
} from "./provider-work.ts";
import type { WorkerJob } from "./worker.ts";

export const captionsGenerateWorker: WorkerJob = {
	type: "captions.generate",
	async run(params, ctx) {
		const { provider: aligner, model } = workerProvider<Alignment>(
			params,
			CAPABILITIES.alignment,
		);
		const media = (params.media as Json[]).map(String);
		const heard: { file: string; words: Json; pauses?: Json }[] = [];
		for (const [i, file] of media.entries())
			await inProviderWorkDir(ctx, "captions-", async (workDir) => {
				const r = await aligner.align(
					{ model, audio: file, language: String(params.language) },
					{
						workDir,
						progress: (f, m) => ctx.progress((i + f) / media.length, m),
						signal: ctx.signal,
						notice: (m) => ctx.notice(m),
					},
				);
				let pauses: Span[] | undefined;
				try {
					pauses = await recordedPauses(file);
				} catch (error) {
					ctx.notice(
						`${basename(file)}: pauses not measured (${(error as Error).message}); its words keep the times the provider gave`,
					);
				}
				heard.push({
					file,
					words: r.words as unknown as Json,
					...(pauses ? { pauses: pauses as unknown as Json } : {}),
				});
			});
		return { heard } as unknown as Json;
	},
};

export const captionsTranslateWorker: WorkerJob = {
	type: "captions.translate",
	async run(params, ctx) {
		const { provider: translator, model } = workerProvider<Translation>(
			params,
			CAPABILITIES.translation,
		);
		return inProviderWorkDir(ctx, "translate-", async (workDir) => {
			const request = {
				model,
				texts: (params.texts as Json[]).map(String),
				to: String(params.to),
				...(typeof params.from === "string" ? { from: params.from } : {}),
			};
			const answer = await translator.translate(
				request,
				providerRun(ctx, workDir),
			);
			return { texts: [...checkTranslation(request, answer).texts] };
		});
	},
};
