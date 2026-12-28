// 내 목소리 프리셋 (glossary, #1675): voice presets a person saved on this machine, next to the repository's shared ones
// (`packages/core/providers/speech/voice-presets.json`). One JSON file per preset in the daemon data folder,
// `<data>/voice-presets/<id>.json`, the same store pattern as 내 프리셋 for text styles (my-presets.ts), so the screen, the
// CLI and the narration job (`speech.synthesize` with `{"preset": "<id>"}`) read one store. A person's own clone voice
// belongs here, never in the repository file. Nothing here is written into the repository or into a project.
//   GET    /api/voice-presets        {shared: [...], mine: [...]}, mine oldest first
//   POST   /api/voice-presets        {label, language, model, voice?, voice_mode?, rate?, instruct?, id?}: saves (an existing
//                                    id is replaced); `rate` left out is what a model without a preset gets (rateForModel)
//   DELETE /api/voice-presets/:id    removes one of mine; refused while it is a channel's 기본 목소리 (#2290)
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { defined } from "@fishcut/core/kernel";
import {
	findSharedVoicePreset,
	rateForModel,
	SHARED_VOICE_PRESETS,
	type SharedVoicePreset,
	type VoicePreset,
	voicePresetFieldProblems,
} from "@fishcut/core/providers";
import { apiError, badParams, notFound } from "../errors.ts";
import { savedPresets, writePreset } from "../my-presets.ts";

export const VOICE_PRESET_SCHEMA = "fishcut.voice-preset";
/** Ids of 내 목소리 프리셋 start with this, so they never take a shared preset's id. */
export const VOICE_PRESET_PREFIX = "my.";
const ID = /^my\.[a-z0-9][a-z0-9-]{0,63}$/;
const FIELDS = [
	"id",
	"label",
	"language",
	"model",
	"voice",
	"voice_mode",
	"rate",
	"instruct",
];

export interface DeviceVoicePreset extends VoicePreset {
	readonly schema: typeof VOICE_PRESET_SCHEMA;
	readonly saved_at: string;
}

/** The part of a model-list row the store checks a body against (the daemon's `GET /api/models`). */
export interface ModelRow {
	readonly id: string;
	readonly capability: string;
	readonly languages: readonly string[];
	readonly voice_mode: string | null;
	readonly voices: readonly { readonly id: string }[];
}

type Body = { readonly [key: string]: unknown };

/** What a body says wrong about its model and voice, by the model list; empty when it fits. */
function modelProblems(models: readonly ModelRow[], p: Body): string[] {
	const model = models.find((m) => m.id === p.model);
	if (model?.capability !== "text_to_speech")
		return [`model "${String(p.model)}" is not a text_to_speech model`];
	if (!model.languages.includes(String(p.language)))
		return [`model "${model.id}" does not speak ${String(p.language)}`];
	const mode = p.voice_mode ?? model.voice_mode ?? "preset";
	if (
		mode === "preset" &&
		typeof p.voice === "string" &&
		model.voices.length > 0 &&
		!model.voices.some((v) => v.id === p.voice)
	)
		return [
			`voice "${p.voice}" is not a voice of ${model.id} (${model.voices.map((v) => v.id).join(", ")})`,
		];
	return [];
}

export class VoicePresetStore {
	readonly dir: string;

	constructor(dataDir: string) {
		this.dir = join(dataDir, "voice-presets");
	}

	list(): DeviceVoicePreset[] {
		return savedPresets<DeviceVoicePreset>(
			this.dir,
			VOICE_PRESET_SCHEMA,
			(p) => voicePresetFieldProblems(p, true).length === 0,
		);
	}

	/** One preset of mine by id; undefined when there is none. */
	get(id: string): DeviceVoicePreset | undefined {
		return this.list().find((p) => p.id === id);
	}

	/** Saves a preset; `models` (the model list) makes it refuse a model or voice this machine's catalog does not have. */
	save(body: Body, models?: readonly ModelRow[]): DeviceVoicePreset {
		for (const key of Object.keys(body))
			if (!FIELDS.includes(key)) throw badParams(`unknown field "${key}"`);
		const label = typeof body.label === "string" ? body.label.trim() : "";
		if (label === "" || label.length > 40)
			throw badParams("label must be 1 to 40 characters");
		// the model and voice are only worth checking against the list once the fields themselves are well formed
		const fields = voicePresetFieldProblems(body, false);
		const problems =
			fields.length === 0 && models ? modelProblems(models, body) : fields;
		if (problems.length > 0) throw badParams(problems.join("; "));
		const id =
			body.id === undefined
				? `${VOICE_PRESET_PREFIX}${crypto.randomUUID().slice(0, 8)}`
				: String(body.id);
		if (findSharedVoicePreset(id))
			throw apiError(409, "conflict", `"${id}" is a shared voice preset`);
		if (!ID.test(id))
			throw badParams(
				`id must look like ${VOICE_PRESET_PREFIX}<lowercase letters, digits, ->`,
			);
		const language = body.language as string;
		const model = body.model as string;
		const preset: DeviceVoicePreset = {
			schema: VOICE_PRESET_SCHEMA,
			id,
			label,
			saved_at: new Date().toISOString(),
			language,
			model,
			...defined({
				voice: body.voice as string | undefined,
				voice_mode: body.voice_mode as VoicePreset["voice_mode"],
			}),
			rate: (body.rate as number | undefined) ?? rateForModel(model, language),
			...defined({ instruct: body.instruct as string | undefined }),
		};
		writePreset(this.dir, preset);
		return preset;
	}

	remove(id: string): void {
		if (findSharedVoicePreset(id))
			throw apiError(
				409,
				"conflict",
				`"${id}" is a shared voice preset (a repository file), not one of mine`,
			);
		const file = join(this.dir, `${id}.json`);
		if (!ID.test(id) || !existsSync(file))
			throw notFound(`no 내 목소리 프리셋 "${id}"`);
		rmSync(file);
	}
}

/** The voice preset a job names by id: a shared one, else one of mine. Undefined when there is neither. */
export function namedVoicePreset(
	store: VoicePresetStore,
	id: string,
): VoicePreset | undefined {
	return findSharedVoicePreset(id) ?? store.get(id);
}

/** Every id a job may name, for the error text of an unknown one. */
export function voicePresetIds(store: VoicePresetStore): string[] {
	return [
		...SHARED_VOICE_PRESETS.map((p) => p.id),
		...store.list().map((p) => p.id),
	];
}

/** Answers the voice preset routes; undefined when the path is not one of them. */
export async function voicePresetRoute(
	method: string,
	parts: readonly string[],
	body: () => Promise<Body>,
	store: VoicePresetStore,
	models: () => readonly ModelRow[],
	/** The names of the channels whose 기본 목소리 this preset is. */
	usedBy: (id: string) => readonly string[],
): Promise<{ [key: string]: unknown } | undefined> {
	if (parts[0] !== "api" || parts[1] !== "voice-presets") return undefined;
	if (method === "GET" && parts.length === 2)
		return {
			shared: SHARED_VOICE_PRESETS as readonly SharedVoicePreset[],
			mine: store.list(),
		};
	if (method === "POST" && parts.length === 2)
		return { preset: store.save(await body(), models()) };
	if (method === "DELETE" && parts.length === 3 && parts[2]) {
		const id = decodeURIComponent(parts[2]);
		const channels = usedBy(id);
		// removed all the same, the next video of that channel would be read by another voice and nobody would be told
		if (channels.length > 0)
			throw apiError(
				409,
				"voice_preset_in_use",
				`"${id}" is the default voice of ${channels.map((c) => `"${c}"`).join(", ")}; choose another for the channel first (publish defaults)`,
				{ next: ["publish", "channels"] },
			);
		store.remove(id);
		return { removed: id, mine: store.list() };
	}
	return undefined;
}
