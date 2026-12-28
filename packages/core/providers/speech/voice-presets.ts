// 목소리 프리셋 (glossary, #1675): a named bundle of language, model, voice, speed and speaking instruction. The shared
// presets are the repository's `voice-presets.json` (this file reads it and answers lookups); a person's own are the
// 내 목소리 프리셋 in the daemon data folder (apps/server/src/speech/voice-presets.ts), which have the same fields.
// The rate a narration is made at is decided in the narration job (`narratorRequest`, apps/server/src/speech/speech-request.ts)
// in this order (the rule is written in .agents/skills/fishcut/references/voice-and-timing.md 1절):
//   1. the job's own `rate`
//   2. the rate of the preset or style pick the voice came from, when the job did not change its model
//   3. the shared preset of the narrator's model and language (`rateForModel` below)
//   4. the language's planning estimate (rules.json `estimate_rate`)
import { estimateRate, languageRules } from "./estimate.ts";
import type { VoiceMode } from "./types.ts";
import presetData from "./voice-presets.json" with { type: "json" };

/** The fields every voice preset has, shared or on a device. */
export interface VoicePreset {
	readonly id: string;
	/** One line for lists. */
	readonly label: string;
	/** The language the rate counts syllables of (a model may speak several, a preset is for one). */
	readonly language: string;
	/** Model id in packages/core/providers/models.json. */
	readonly model: string;
	/** Preset or registered (clone) voice name; a designed voice has none. */
	readonly voice?: string;
	readonly voice_mode?: VoiceMode;
	/** Syllables per second (the language's own syllable count, estimate.ts). */
	readonly rate: number;
	/** Speaking instruction (Qwen3-TTS presets and designed voices). */
	readonly instruct?: string;
}

/** A preset of the repository: it also cites where the decision is written. */
export interface SharedVoicePreset extends VoicePreset {
	/** Where the values were decided (docs/decisions.md date and heading). */
	readonly source: string;
}

/** What a voice preset gives the narration job besides the rate. */
export interface PresetPick {
	readonly model: string;
	readonly voice?: string;
	readonly voice_mode?: VoiceMode;
	readonly instruct?: string;
}

export const SHARED_VOICE_PRESETS =
	presetData.presets as readonly SharedVoicePreset[];

export const VOICE_MODES: readonly VoiceMode[] = ["preset", "clone", "design"];
/** The longest rate a job accepts (speech-request.ts says the same: syllables per second in (0, 30]). */
export const VOICE_RATE_MAX = 30;
/** The longest speaking instruction a preset keeps. */
export const VOICE_INSTRUCT_MAX = 1000;

export function findSharedVoicePreset(
	id: string,
): SharedVoicePreset | undefined {
	return SHARED_VOICE_PRESETS.find((p) => p.id === id);
}

/** The shared preset of a model in a language (the file keeps one per pair), if there is one. */
export function sharedPresetFor(
	model: string,
	language: string,
): SharedVoicePreset | undefined {
	return SHARED_VOICE_PRESETS.find(
		(p) => p.model === model && p.language === language,
	);
}

/**
 * The rate for a model that no preset or style picked the voice of: its shared preset's rate in the language, else
 * the language's planning estimate. A style's or another model's rate is never borrowed (a model that speaks faster
 * natively and one that is sped up afterwards do not share a rate, #1675).
 */
export function rateForModel(model: string, language: string): number {
	return sharedPresetFor(model, language)?.rate ?? estimateRate(language);
}

/** The model, voice, mode and instruction of a preset (`rate` and the id stay out). */
export function presetPick(p: VoicePreset): PresetPick {
	return {
		model: p.model,
		...(p.voice !== undefined ? { voice: p.voice } : {}),
		...(p.voice_mode !== undefined ? { voice_mode: p.voice_mode } : {}),
		...(p.instruct !== undefined ? { instruct: p.instruct } : {}),
	};
}

/**
 * Problems of the fields a voice preset body carries, one line each (empty when it is fine): the language has speech
 * rules, the model is named, the voice mode and rate are in range. `rate` may be left out by a caller that takes the
 * default (`rateForModel`); pass `rateRequired` for a stored preset. Whether the model exists in this machine's
 * catalog and has the voice is the caller's check (the shared file is checked in voice-presets.test.ts, a device preset
 * by the daemon against its model list).
 */
export function voicePresetFieldProblems(
	body: object,
	rateRequired: boolean,
): string[] {
	const p = body as { readonly [key: string]: unknown };
	const problems: string[] = [];
	const text = (key: string, max: number) => {
		const v = p[key];
		if (v === undefined) return;
		if (typeof v !== "string" || v.trim() === "" || v.length > max)
			problems.push(`${key} must be a text of 1 to ${max} characters`);
	};
	if (typeof p.language !== "string") problems.push("language must be a text");
	else {
		try {
			languageRules(p.language);
		} catch {
			problems.push(`language "${p.language}" has no speech rules (ko, en)`);
		}
	}
	if (typeof p.model !== "string" || p.model === "")
		problems.push("model must be a model id");
	text("voice", 200);
	text("instruct", VOICE_INSTRUCT_MAX);
	if (
		p.voice_mode !== undefined &&
		!VOICE_MODES.includes(p.voice_mode as VoiceMode)
	)
		problems.push(`voice_mode must be one of ${VOICE_MODES.join(", ")}`);
	if (p.rate === undefined) {
		if (rateRequired) problems.push("rate is required");
	} else if (
		typeof p.rate !== "number" ||
		!(p.rate > 0) ||
		p.rate > VOICE_RATE_MAX
	)
		problems.push(
			`rate must be syllables per second in (0, ${VOICE_RATE_MAX}]`,
		);
	if (p.voice_mode === "design") {
		if (p.instruct === undefined)
			problems.push("a design voice needs an instruct");
	} else if (typeof p.voice !== "string" || p.voice === "")
		problems.push("voice is required unless voice_mode is design");
	return problems;
}
