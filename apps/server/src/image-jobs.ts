// A caller selects a registered image model. The worker creates the file, and the daemon adds it
// to the project as one system history entry. Only API providers need a configured key.
import {
	ApiProvider,
	CAPABILITIES,
	type ProviderSet,
} from "@fishcut/core/providers";
import {
	IMAGE_PROMPT_MAX,
	ImageStyleError,
	imageStylePrompt,
} from "@fishcut/core/templates/image-style";
import { badParams } from "./errors.ts";
import { generatedAssetJob, generationRecipeHash } from "./generated-asset.ts";
import { generationPrompt, generationTarget } from "./generation-params.ts";
import type { ImportedMedia } from "./import-file.ts";
import { only } from "./job-params.ts";
import type { JobType } from "./jobs.ts";
import { enforceMaxCost, generationCost, maxCostParam } from "./paid-cost.ts";

export const IMAGE_LABEL = "이미지 생성";

/** What the worker answers (image-work.ts), plain data. */
export interface GeneratedImage extends ImportedMedia {
	/** The agent session that drew the image (Codex), when the provider reports one. */
	readonly session?: string;
}

export function imageGenerateJob(set: ProviderSet): JobType {
	return {
		type: "image.generate",
		description:
			"Generate an image asset from a prompt using the named local or API model. API providers require their configured key. Required params are prompt and model. Optional params are name, image_style (an ID from `templates image-styles` used to compose the prompt), and max_cost_usd (the spending limit for this call).",
		prepare(project, params) {
			only(params, ["prompt", "model", "name", "image_style", "max_cost_usd"]);
			const scene = generationPrompt(params, IMAGE_PROMPT_MAX);
			const imageStyle = params.image_style;
			if (
				imageStyle !== undefined &&
				(typeof imageStyle !== "string" || imageStyle === "")
			)
				throw badParams("params.image_style must be an image style id");
			// "자동" (no image_style) sends the prompt as it is; a style sends the composed prompt, which is what the
			// provenance and the recipe hash keep (the exact text the model got)
			let prompt = scene;
			if (imageStyle !== undefined)
				try {
					prompt = imageStylePrompt(imageStyle, scene);
				} catch (error) {
					if (error instanceof ImageStyleError) throw badParams(error.message);
					throw error;
				}
			const { name, model, provider } = generationTarget(
				set,
				params,
				CAPABILITIES.imageGeneration,
				"Generated image",
			);
			const limit = (provider as { maxPrompt?: number }).maxPrompt;
			if (limit !== undefined && prompt.length > limit)
				throw badParams(
					`model "${model.id}" takes at most ${limit} characters of prompt (this one is ${prompt.length}, with the image style)`,
				);
			// an image model is named on purpose and has no confirmation step (the CLI contract), so `max_cost_usd` is the
			// one check before the call: one image, priced by the catalog
			const cost = generationCost(set, model, "image");
			enforceMaxCost(cost, maxCostParam(params));
			const recipeHash = generationRecipeHash(model, prompt, {
				options: model.params.discovery_options ?? {},
			});
			return generatedAssetJob<GeneratedImage>(
				project.dir,
				{
					kind: "image",
					label: IMAGE_LABEL,
					name,
					prompt,
					model,
					api: provider instanceof ApiProvider,
					cost,
				},
				(file) => ({
					recipeHash,
					params: {
						prompt,
						...(file.session ? { session: file.session } : {}),
						...(imageStyle !== undefined
							? { image_style: imageStyle, scene_prompt: scene }
							: {}),
					},
					props: {
						width: file.metadata.width ?? 1,
						height: file.metadata.height ?? file.metadata.width ?? 1,
						...(file.metadata.has_alpha ? { has_alpha: true } : {}),
					},
				}),
			);
		},
	};
}

export function imageJobTypes(set: ProviderSet): JobType[] {
	return [imageGenerateJob(set)];
}
