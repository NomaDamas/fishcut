// Standalone text-to-video job. The selected registered provider writes media; the daemon adds one library asset.
import { CAPABILITIES, type ProviderSet } from "@fishcut/core/providers";
import { generatedAssetJob, generationRecipeHash } from "./generated-asset.ts";
import { prepareConfirmedGeneration } from "./generation-params.ts";
import type { ImportedMedia } from "./import-file.ts";
import type { JobType } from "./jobs.ts";

export const VIDEO_LABEL = "영상 생성";

/** What the worker answers (video-work.ts), plain data. */
export type GeneratedVideo = ImportedMedia;

export function videoGenerateJob(set: ProviderSet): JobType {
	return {
		type: "video.generate",
		description:
			"Generate a video asset from a prompt with a selected model (prompt, model, name?, confirm_paid?, max_cost_usd?)",
		prepare(project, params) {
			const generation = prepareConfirmedGeneration(
				set,
				params,
				CAPABILITIES.videoGeneration,
				"Generated video",
			);
			const { model, prompt } = generation;
			const recipeHash = generationRecipeHash(model, prompt, {
				options: model.params.discovery_options ?? {},
			});
			return generatedAssetJob<GeneratedVideo>(
				project.dir,
				{
					kind: "video",
					label: VIDEO_LABEL,
					...generation,
				},
				(file) => ({
					recipeHash,
					params: { prompt },
					props: {
						duration_us: file.metadata.duration_us ?? 0,
						has_audio: file.metadata.has_audio,
						width: file.metadata.width ?? 1,
						height: file.metadata.height ?? file.metadata.width ?? 1,
						...(file.metadata.has_alpha ? { has_alpha: true } : {}),
					},
				}),
			);
		},
	};
}

export function videoJobTypes(set: ProviderSet): JobType[] {
	return [videoGenerateJob(set)];
}
