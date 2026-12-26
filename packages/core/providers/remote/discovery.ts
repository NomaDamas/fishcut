import { createHash } from "node:crypto";
import type { ModelEntry } from "../catalog.ts";
import {
	catalogModel,
	identifier,
	label,
	object,
	rows,
} from "../discovery-metadata.ts";
import type { DiscoveredModel, ProviderOption } from "../discovery-types.ts";

export function remoteModel(
	base: ModelEntry,
	rawId: unknown,
	rawLabel: unknown,
	options: readonly ProviderOption[],
	languages: readonly string[] = base.languages,
	/** The catalog's models of this provider: the one for the same service model gives its price. */
	catalog: readonly ModelEntry[] = [],
): DiscoveredModel {
	const id = identifier(rawId);
	const entry = {
		...base,
		id: `discovered-${createHash("sha256").update(`${base.served_by}:${id}`).digest("hex").slice(0, 32)}`,
		label: label(rawLabel, id),
		description: undefined,
		languages,
		default_for: [],
		voices: undefined,
		// `base` only gives the starting fields: the entry's price is the catalog model's for this same service model, else none
		price: catalog.find((m) => m.params.api_model === id)?.price,
		params: { ...base.params, api_model: id },
	};
	return {
		...catalogModel(entry),
		provider_model_id: id,
		source: "live",
		entry,
		options,
	};
}
export function voiceOption(
	data: unknown,
	idField = "voice_id",
	labelField = "name",
	/** Keeps a sample address only when this says it may be read (a provider's `previewAddress`). */
	previewOk: (address: string) => boolean = () => false,
): ProviderOption {
	return {
		id: "voice",
		label: "목소리",
		type: "enum",
		executable: true,
		values: rows(data).map((v) => {
			const id = identifier(v[idField]);
			const metadata =
				v.languages ??
				v.verified_languages ??
				(v.labels && typeof v.labels === "object"
					? (v.labels as Record<string, unknown>).language
					: undefined);
			const source = Array.isArray(metadata)
				? metadata
				: typeof metadata === "string"
					? [metadata]
					: [];
			const languages = source
				.flatMap((x) =>
					typeof x === "string"
						? [x]
						: x && typeof x === "object" && typeof x.language === "string"
							? [x.language]
							: [],
				)
				.filter((x) => /^[a-zA-Z-]{2,16}$/.test(x));
			const preview = typeof v.preview_url === "string" ? v.preview_url : "";
			return {
				id,
				label: label(v[labelField], id),
				...(languages.length ? { languages } : {}),
				...(preview && preview.length <= 2048 && previewOk(preview)
					? { preview_url: preview }
					: {}),
			};
		}),
	};
}
const IMAGE_OPTIONS = new Set([
	"resolution",
	"aspect_ratio",
	"quality",
	"output_format",
]);
export function imageOptions(raw: unknown): ProviderOption[] {
	if (raw === undefined || raw === null) return [];
	return Object.entries(object(raw))
		.slice(0, 100)
		.flatMap(([id, value]) => {
			const v = object(value);
			if (v.type !== "enum" || !Array.isArray(v.values)) return [];
			const values = v.values
				.filter((x): x is string => typeof x === "string")
				.slice(0, 200)
				.map((x) => ({ id: identifier(x), label: x }));
			// The image writer accepts raster output only, not SVG or multipart responses.
			const filtered =
				id === "output_format"
					? values.filter((x) => ["png", "jpeg", "webp"].includes(x.id))
					: values;
			return [
				{
					id,
					label: id,
					type: "enum" as const,
					values: filtered,
					executable: IMAGE_OPTIONS.has(id),
				},
			];
		});
}
