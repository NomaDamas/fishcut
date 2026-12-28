import type { ModelEntry } from "./catalog.ts";
import type { DiscoveredModel, ProviderOption } from "./discovery-types.ts";

export function modelOptions(model: ModelEntry): ProviderOption[] {
	return model.voices?.length
		? [
				{
					id: "voice",
					label: "목소리",
					type: "enum",
					executable: true,
					values: model.voices.map((v) => ({ ...v })),
				},
			]
		: [];
}
export function catalogModel(model: ModelEntry): DiscoveredModel {
	return {
		id: model.id,
		supports_instruct: model.supports_instruct === true,
		provider_model_id:
			typeof model.params.api_model === "string"
				? model.params.api_model
				: model.id,
		label: model.label,
		...(model.description ? { description: model.description } : {}),
		capability: model.capability,
		languages: model.languages,
		source: "catalog",
		supported: true,
		folder_configurable: false,
		downloadable: (model.weights?.length ?? 0) > 0,
		availability: "unknown",
		reason: null,
		options: modelOptions(model),
		entry: model,
	};
}
export function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("invalid metadata object");
	return value as Record<string, unknown>;
}
export function rows(value: unknown): Record<string, unknown>[] {
	if (!Array.isArray(value) || value.length > 10000)
		throw new Error("invalid metadata list");
	return value.map(object);
}
export function identifier(value: unknown): string {
	if (
		typeof value !== "string" ||
		!value ||
		value.length > 256 ||
		[...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
	)
		throw new Error("invalid metadata identifier");
	return value;
}
export function label(value: unknown, fallback: string): string {
	return typeof value === "string"
		? [...value]
				.filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
				.join("")
				.slice(0, 200) || fallback
		: fallback;
}
