// Model catalog: models are data. Each entry names the capability it offers and the provider class that
// serves it (`served_by`). The shipped list is models.json; extra modules may add entries at run time.
import type { Json } from "../kernel/index.ts";
import { type ModelPrice, priceProblem } from "./cost.ts";
import shipped from "./models.json" with { type: "json" };

export interface ModelEntry {
	/** UI capability metadata, outside params so it does not invalidate audio caches. */
	readonly supports_instruct?: boolean;
	readonly id: string;
	readonly capability: string;
	/** Provider id (ProviderRegistry) that runs this model. */
	readonly served_by: string;
	readonly label: string;
	readonly description?: string;
	/** Language codes the model handles ("ko", "en"). */
	readonly languages: readonly string[];
	/** Languages this model is the default for, within its capability. */
	readonly default_for: readonly string[];
	readonly license?: string;
	/** Hugging Face repos the model needs locally (for availability checks). */
	readonly weights?: readonly string[];
	/** Provider-specific plain fields (repo, voice mode, ...). Part of the speech clip cache key. */
	readonly params: { readonly [key: string]: Json };
	/**
	 * Named voices a person can pick (text_to_speech with preset voices). Outside `params` so the list can grow
	 * without changing the clip cache key. Models without a fixed list (clone voices) leave it out.
	 */
	readonly voices?: readonly VoiceEntry[];
	/**
	 * What one call costs (an API model that bills; 예상 금액, `cost.ts`). Absent means the price is not known and the
	 * estimate says so; a price is only written from the service's official pricing page.
	 */
	readonly price?: ModelPrice;
}

export interface VoiceEntry {
	/** The value of the speech job's `voice` param. */
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	/** Languages the voice is made for (a hint for the list, not a limit). */
	readonly languages?: readonly string[];
	/** The service has a free sample of this voice (미리듣기, `GET /api/providers/:id/voices/:voice/preview`). */
	readonly preview?: boolean;
}

/** Whether a model of the daemon's list can be used now; what each one means is in listing.ts. */
export type ModelState =
	| "configured"
	| "key_missing"
	| "missing"
	| "unsupported";

/** What the screen needs to offer a model in a list (the daemon's `GET /api/models`). */
export interface ModelSummary {
	readonly supports_instruct?: boolean;
	/** Explicit catalog display policy; false hides historic models from new choices only. */
	readonly discovery_latest?: boolean;
	readonly provider_model_id?: string;
	readonly id: string;
	readonly capability: string;
	readonly label: string;
	readonly description?: string;
	readonly languages: readonly string[];
	readonly default_for: readonly string[];
	/** preset, clone or design (text_to_speech), when the model says. */
	readonly voice_mode: string | null;
	/** Voice used when none is picked, per language. */
	readonly default_voice: { readonly [language: string]: string };
	readonly voices: readonly VoiceEntry[];
	/** What one call costs, when the catalog knows (예상 금액: `estimate` in `cost.ts`); absent means unknown. */
	readonly price?: ModelPrice;
	/** AI 영상 편집 ids a `video_ai_edit` model serves (`params.edits`); absent when it names none. */
	readonly edits?: readonly string[];
	/** Only in the daemon's list (listing.ts): where it runs, its state and the key it needs, by name. */
	readonly runs?: "local" | "api" | null;
	readonly provider?: string;
	readonly state?: ModelState;
	readonly key_name?: string | null;
	readonly last_success_at?: string | null;
}

export function modelSummary(m: ModelEntry): ModelSummary {
	const mode = m.params.voice_mode;
	const defaults = m.params.default_voice;
	return {
		id: m.id,
		supports_instruct: m.supports_instruct === true,
		...(typeof m.params.api_model === "string"
			? { provider_model_id: m.params.api_model }
			: {}),
		...(typeof m.params.discovery_latest === "boolean"
			? { discovery_latest: m.params.discovery_latest }
			: {}),
		capability: m.capability,
		label: m.label,
		...(m.description ? { description: m.description } : {}),
		languages: m.languages,
		default_for: m.default_for,
		voice_mode: typeof mode === "string" ? mode : null,
		default_voice:
			typeof defaults === "object" &&
			defaults !== null &&
			!Array.isArray(defaults)
				? (Object.fromEntries(
						Object.entries(defaults).filter(([, v]) => typeof v === "string"),
					) as { [language: string]: string })
				: {},
		voices: m.voices ?? [],
		...(m.price ? { price: m.price } : {}),
		...(Array.isArray(m.params.edits)
			? {
					edits: m.params.edits.filter(
						(e): e is string => typeof e === "string",
					),
				}
			: {}),
	};
}

const MODEL_ID = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

function check(entry: unknown, where: string): ModelEntry {
	const e = entry as Partial<ModelEntry> | null;
	const bad = (why: string) => new Error(`model catalog ${where}: ${why}`);
	if (typeof e !== "object" || e === null) throw bad("not an object");
	if (typeof e.id !== "string" || !MODEL_ID.test(e.id))
		throw bad(`id must match ${MODEL_ID.source}`);
	for (const key of ["capability", "served_by", "label"] as const)
		if (typeof e[key] !== "string" || e[key] === "")
			throw bad(`${e.id}.${key} must be a non-empty string`);
	for (const key of ["languages", "default_for"] as const)
		if (
			!Array.isArray(e[key]) ||
			!(e[key] as unknown[]).every((v) => typeof v === "string")
		)
			throw bad(`${e.id}.${key} must be a list of language codes`);
	if (
		!(e.default_for as string[]).every((l) =>
			(e.languages as string[]).includes(l),
		)
	)
		throw bad(`${e.id}.default_for names a language not in languages`);
	if (
		e.supports_instruct !== undefined &&
		typeof e.supports_instruct !== "boolean"
	)
		throw bad(`${e.id}.supports_instruct must be boolean`);
	if (typeof e.params !== "object" || e.params === null)
		throw bad(`${e.id}.params must be an object`);
	if (e.price !== undefined) {
		const problem = priceProblem(e.price);
		if (problem) throw bad(`${e.id}.price ${problem}`);
	}
	if (e.voices !== undefined) {
		if (!Array.isArray(e.voices))
			throw bad(`${e.id}.voices must be a list of {id, label}`);
		const seen = new Set<string>();
		for (const v of e.voices as unknown[]) {
			const voice = v as Partial<VoiceEntry> | null;
			if (
				typeof voice !== "object" ||
				voice === null ||
				typeof voice.id !== "string" ||
				voice.id === "" ||
				typeof voice.label !== "string" ||
				voice.label === ""
			)
				throw bad(`${e.id}.voices entries need a non-empty id and label`);
			if (seen.has(voice.id))
				throw bad(`${e.id}.voices names "${voice.id}" twice`);
			seen.add(voice.id);
		}
	}
	return e as ModelEntry;
}

export class ModelCatalog {
	readonly #models = new Map<string, ModelEntry>();

	constructor(entries: readonly unknown[] = []) {
		entries.forEach((e, i) => {
			this.add(check(e, `models[${i}]`));
		});
	}

	/** The catalog shipped in models.json. */
	static shipped(): ModelCatalog {
		return new ModelCatalog(shipped.models);
	}

	add(entry: ModelEntry): this {
		const e = check(entry, entry?.id ?? "?");
		if (this.#models.has(e.id))
			throw new Error(`model "${e.id}" is already in the catalog`);
		for (const lang of e.default_for) {
			const other = this.defaultFor(e.capability, lang);
			if (other)
				throw new Error(
					`model "${e.id}" and "${other.id}" are both the ${e.capability} default for ${lang}`,
				);
		}
		this.#models.set(e.id, e);
		return this;
	}

	get(id: string): ModelEntry | undefined {
		return this.#models.get(id);
	}

	list(): ModelEntry[] {
		return [...this.#models.values()];
	}

	forCapability(capability: string): ModelEntry[] {
		return this.list().filter((m) => m.capability === capability);
	}

	defaultFor(capability: string, language: string): ModelEntry | undefined {
		return this.forCapability(capability).find((m) =>
			m.default_for.includes(language),
		);
	}

	/** The named model, or the capability default for the language. Undefined when neither exists. */
	pick(
		capability: string,
		language: string,
		id?: string,
	): ModelEntry | undefined {
		if (id !== undefined) {
			const m = this.get(id);
			return m?.capability === capability ? m : undefined;
		}
		return this.defaultFor(capability, language);
	}

	describe(): Json {
		return this.list() as unknown as Json;
	}
}
