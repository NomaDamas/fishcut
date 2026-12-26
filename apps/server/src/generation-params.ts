import { programCliName } from "@fishcut/core/addons";
import {
	ApiProvider,
	type AudioGenerationCapability,
	CAPABILITIES,
	type ProviderSet,
} from "@fishcut/core/providers";
import { apiError, badParams } from "./errors.ts";
import { only, type P, requireJobProvider } from "./job-params.ts";
import {
	enforceMaxCost,
	generationCost,
	maxCostParam,
	paidConfirmationRequired,
} from "./paid-cost.ts";

type ConfirmableCapability =
	| typeof CAPABILITIES.videoGeneration
	| AudioGenerationCapability;

export function generationPrompt(params: P, limit: number): string {
	const prompt = params.prompt;
	if (typeof prompt !== "string" || !prompt.trim() || prompt.length > limit)
		throw badParams(`params.prompt must be 1..${limit} characters`);
	return prompt;
}

/** Validate the explicit model ID and asset name before looking up its provider. */
export function generationTarget(
	set: ProviderSet,
	params: P,
	capability: typeof CAPABILITIES.imageGeneration | ConfirmableCapability,
	defaultName: string,
) {
	const modelId = params.model;
	if (typeof modelId !== "string" || modelId === "")
		throw badParams(
			"params.model is required: an API model is never a default",
		);
	const name = params.name ?? defaultName;
	// Image jobs have always accepted all-space asset names.
	if (
		typeof name !== "string" ||
		(capability === CAPABILITIES.imageGeneration
			? name === ""
			: !name.trim()) ||
		name.length > 100
	)
		throw badParams("params.name must be 1..100 characters");
	const model = set.catalog.get(modelId);
	if (!model || model.capability !== capability)
		throw apiError(
			400,
			"unknown_model",
			`"${modelId}" is not an ${capability} model in the catalog`,
		);
	requireJobProvider(set, model.served_by, capability);
	const provider = set.registry.get(model.served_by);
	if (provider instanceof ApiProvider && !provider.keyPresent())
		throw apiError(
			400,
			"key_missing",
			`model "${model.id}" needs ${provider.keyName} (a keychain item of that name, or the environment variable; \`${programCliName()} keys\` lists the names)`,
		);
	return { name, model, provider };
}

/** Video, music and sound effects require explicit confirmation for a paid model. */
export function prepareConfirmedGeneration(
	set: ProviderSet,
	params: P,
	capability: ConfirmableCapability,
	defaultName: string,
) {
	only(params, ["prompt", "model", "name", "confirm_paid", "max_cost_usd"]);
	const prompt = generationPrompt(params, 4000);
	const { name, model, provider } = generationTarget(
		set,
		params,
		capability,
		defaultName,
	);
	if (
		params.confirm_paid !== undefined &&
		typeof params.confirm_paid !== "boolean"
	)
		throw badParams("params.confirm_paid must be boolean");
	const cost = generationCost(
		set,
		model,
		capability === CAPABILITIES.videoGeneration ? "video" : "audio",
	);
	const maxCost = maxCostParam(params);
	const api = provider instanceof ApiProvider;
	if (api && provider.paid) {
		if (params.confirm_paid !== true)
			throw paidConfirmationRequired(
				"Confirm this paid generation with params.confirm_paid=true",
				cost,
				maxCost,
			);
		enforceMaxCost(cost, maxCost);
	}
	return { name, prompt, model, api, cost };
}
