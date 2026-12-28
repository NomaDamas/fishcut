// Standalone music and sound-effect jobs share an audio asset result without changing the timeline.
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	type AudioGenerationCapability,
	CAPABILITIES,
	type ProviderSet,
} from "@fishcut/core/providers";
import { generatedAssetJob, generationRecipeHash } from "./generated-asset.ts";
import { prepareConfirmedGeneration } from "./generation-params.ts";
import type { ImportedMedia } from "./import-file.ts";
import type { JobType } from "./jobs.ts";
import { type FileGuard, guardHolds } from "./media-cache.ts";
import type { Project } from "./project.ts";

/** What the worker answers (audio-generation-work.ts), plain data. */
export interface GeneratedAudio extends ImportedMedia {
	readonly created: boolean;
	readonly guard: FileGuard;
	readonly generation_params?: { readonly [key: string]: Json };
}

/** Only unreferenced files reserved by this job with unchanged identity/bytes may be discarded. */
export function discardGeneratedAudio(project: Project, raw: Json): void {
	const got = raw as unknown as GeneratedAudio;
	if (!got.created || !/^media\/imported\/[^/]+$/.test(got.path)) return;
	if (
		project.doc.assets.some(
			(a) => a.source?.root === "project" && a.source.path === got.path,
		)
	)
		return;
	const file = join(project.dir, got.path);
	if (guardHolds(file, got.guard)) rmSync(file);
}

function audioGenerateJob(
	set: ProviderSet,
	type: string,
	capability: AudioGenerationCapability,
	label: string,
): JobType {
	return {
		type,
		description:
			"Generate an audio asset from a prompt with a selected model (prompt, model, name?, confirm_paid?, max_cost_usd?)",
		prepare(project, params) {
			const generation = prepareConfirmedGeneration(
				set,
				params,
				capability,
				label,
			);
			const { model, prompt } = generation;
			return {
				discard: discardGeneratedAudio,
				...generatedAssetJob<GeneratedAudio>(
					project.dir,
					{
						kind: "audio",
						label,
						...generation,
					},
					(file) => ({
						recipeHash: generationRecipeHash(model, prompt, {
							params: file.generation_params ?? model.params,
						}),
						params: {
							...(file.generation_params
								? { generation_params: file.generation_params }
								: {}),
							prompt,
						},
						props: { duration_us: file.metadata.duration_us ?? 0 },
					}),
				),
			};
		},
	};
}

export function audioGenerationJobTypes(set: ProviderSet): JobType[] {
	return [
		audioGenerateJob(
			set,
			"music.generate",
			CAPABILITIES.musicGeneration,
			"생성한 음악",
		),
		audioGenerateJob(
			set,
			"sound_effect.generate",
			CAPABILITIES.soundEffectGeneration,
			"생성한 효과음",
		),
	];
}
