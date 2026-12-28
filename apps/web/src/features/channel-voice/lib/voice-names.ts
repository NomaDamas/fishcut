// The names the screen gives to voices (#2290). A narration keeps the model and the voice it was read with, a channel
// keeps a voice preset, and a script style names a model and a voice: a person must see one name for one voice in all of
// them, so everything is named by the voice preset that speaks with it, else by its model and voice.
import type { ModelSummary } from "@fishcut/core/providers";
import type { VoiceRecord } from "@fishcut/core/providers/voice-record";
import type { VoicePresetRow } from "@/shared/api";

/** The id prefix of 내 목소리 프리셋 (apps/server/src/speech/voice-presets.ts). */
const MINE = "my.";
export const isMine = (id: string): boolean => id.startsWith(MINE);

/** The voice presets of this computer, as the daemon lists them. */
export interface VoicePresets {
	shared: VoicePresetRow[];
	mine: VoicePresetRow[];
}

/** All of them, the person's own first; of one language when it is given. */
export function presetList(
	presets: VoicePresets | null,
	language?: string,
): VoicePresetRow[] {
	return [...(presets?.mine ?? []), ...(presets?.shared ?? [])].filter(
		(p) => language === undefined || p.language === language,
	);
}

export const presetById = (
	presets: VoicePresets | null,
	id: string | null | undefined,
): VoicePresetRow | undefined => presetList(presets).find((p) => p.id === id);

/** The preset that speaks with this very voice in `language`; of several, the one at `rate`. */
export function presetOf(
	presets: VoicePresets | null,
	language: string,
	{ model, voice }: Pick<VoiceRecord, "model" | "voice">,
	rate?: number,
): VoicePresetRow | undefined {
	const same = presetList(presets, language).filter(
		(p) =>
			p.model === model &&
			(p.voice ?? "") === (voice.name ?? "") &&
			(p.voice_mode === undefined || p.voice_mode === voice.mode) &&
			(p.instruct ?? "") === (voice.instruct ?? ""),
	);
	return same.find((p) => p.rate === rate) ?? same[0];
}

/** A voice as one short name: the model's label and the voice (a clone or a designed one says so). */
export function recordLabel(
	models: readonly ModelSummary[] | null,
	r: Pick<VoiceRecord, "model" | "voice">,
): string {
	const model = models?.find((m) => m.id === r.model)?.label ?? r.model;
	const voice =
		r.voice.mode === "design"
			? "설계한 목소리"
			: r.voice.mode === "clone"
				? `${r.voice.name ?? ""} (복제)`
				: (r.voice.name ?? "");
	return [model, voice].filter(Boolean).join(", ");
}

/** The name of a voice in `language`: its preset's, else the model and the voice. */
export const voiceName = (
	presets: VoicePresets | null,
	models: readonly ModelSummary[] | null,
	language: string,
	r: Pick<VoiceRecord, "model" | "voice">,
	rate?: number,
): string =>
	presetOf(presets, language, r, rate)?.label ?? recordLabel(models, r);

/** "8.5" syllables a second, as every list of voices says a speed. */
export const speed = (rate: number): string => `초당 ${rate}음절`;

const LANGUAGES = new Intl.DisplayNames(["ko"], { type: "language" });
/** 한국어, 영어. */
export const languageName = (tag: string): string => LANGUAGES.of(tag) ?? tag;
