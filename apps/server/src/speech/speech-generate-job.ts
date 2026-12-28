// Standalone speech belongs to the media library, without changing the script or timeline.
import { join } from "node:path";
import { newId } from "@fishcut/core/document";
import { type Json, truthy } from "@fishcut/core/kernel";
import {
	ApiProvider,
	callCounts,
	languageRules,
	type NarrationResult,
	type ProviderSet,
	rateForModel,
} from "@fishcut/core/providers";
import { badParams } from "../errors.ts";
import { jsonHash } from "../generated-asset.ts";
import { only, requireModelFiles, str } from "../job-params.ts";
import type { JobType } from "../jobs.ts";
import {
	enforceMaxCost,
	jobCost,
	maxCostParam,
	paidConfirmationRequired,
} from "../paid-cost.ts";
import { resolveVoice } from "./speech-request.ts";

export function speechGenerateJob(set: ProviderSet): JobType {
	return {
		type: "speech.generate",
		description:
			"Generate a speech audio asset from text without a script (text, model, name?, language?, voice?, voice_mode?, instruct?, confirm_paid?, max_cost_usd?)",
		prepare(project, params) {
			only(params, [
				"text",
				"model",
				"name",
				"language",
				"voice",
				"voice_mode",
				"instruct",
				"confirm_paid",
				"max_cost_usd",
			]);
			const text = params.text;
			if (typeof text !== "string" || !text.trim() || text.length > 4000)
				throw badParams("params.text must be 1..4000 characters");
			const modelId = params.model;
			if (typeof modelId !== "string" || !modelId)
				throw badParams("params.model is required");
			const name = params.name ?? "Generated speech";
			if (typeof name !== "string" || !name.trim() || name.length > 100)
				throw badParams("params.name must be 1..100 characters");
			const lang = params.language ?? project.doc.language ?? "ko";
			if (typeof lang !== "string")
				throw badParams("params.language must be a string");
			try {
				languageRules(lang);
			} catch {
				throw badParams("language must be ko or en");
			}
			const voiceId = str(params, "voice");
			const voiceMode = str(params, "voice_mode");
			const instruct = str(params, "instruct");
			if (
				params.confirm_paid !== undefined &&
				typeof params.confirm_paid !== "boolean"
			)
				throw badParams("params.confirm_paid must be boolean");
			const { model, provider, voice } = resolveVoice(
				set,
				lang,
				{
					model: modelId,
					...truthy({
						voice: voiceId,
						voice_mode: voiceMode as "preset" | "clone" | "design" | undefined,
						instruct,
					}),
				},
				"params",
			);
			requireModelFiles(set, model);
			const served = set.registry.get(provider);
			const paid = served instanceof ApiProvider && served.paid;
			// the characters this job sends (the spoken form the provider is given, as the clip cache keys it): the price counts them
			const cost = jobCost(set, [
				{ model, counts: callCounts({ kind: "speech", text, language: lang }) },
			]);
			const maxCost = maxCostParam(params);
			if (paid && params.confirm_paid !== true)
				throw paidConfirmationRequired(
					"Confirm this paid generation with params.confirm_paid=true",
					cost,
					maxCost,
				);
			if (paid) enforceMaxCost(cost, maxCost);
			const rate = rateForModel(model.id, lang);
			const recipe = {
				model: model.id,
				provider,
				voice,
				language: lang,
				text,
				rate,
			};
			const recipeHash = jsonHash(recipe);
			const rel = `media/speech/${newId("speech")}.wav`;
			return {
				worker: {
					provider,
					model: model.id,
					voice: voice as unknown as Json,
					language: lang,
					rate,
					lines: [{ id: "speech", text }],
					out: join(project.dir, rel),
					allow_paid: paid,
				},
				finish(target, raw, job) {
					const result = raw as unknown as NarrationResult;
					const assetId = newId("asset");
					const applied = target.apply({
						actor: "system",
						label: "음성 생성",
						commands: [
							{
								type: "asset.add",
								params: {
									id: assetId,
									kind: "audio",
									name,
									source: {
										root: "project",
										path: rel,
										sha256: result.sha256,
										bytes: result.bytes,
									},
									provenance: {
										provider,
										recipe_hash: recipeHash,
										params: {
											...recipe,
											voice: voice as unknown as Json,
											runs: served?.runs ?? "local",
										},
										job_id: job.id,
									},
									props: {
										duration_us: result.duration_us,
										sample_rate: result.sample_rate,
										channels: result.channels,
									},
								},
							},
						],
					});
					if (!applied.ok)
						throw new Error(
							`speech asset rejected: ${applied.errors.map((e) => e.code).join(", ")}`,
						);
					return {
						asset_id: assetId,
						path: rel,
						model: model.id,
						provider,
						duration_us: result.duration_us,
						bytes: result.bytes,
						...truthy({ estimate: cost as unknown as Json }),
					};
				},
			};
		},
	};
}
