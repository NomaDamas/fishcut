// A script style's voice defaults (#866): which model and voice speak each language, the rate, the voice of each
// speaker and the voice effects. The style JSON (`voice`) is the one source; the narration job (speech.synthesize
// with `style`) reads it through styleVoice() and explicit job params win over it.
// A style names a shared voice preset (목소리 프리셋, #1675) instead of repeating its model, voice, rate and speaking
// instruction. `preset` is only in the style file (StyleVoiceSource): the registry data is expanded once when the
// styles load (withVoicePresets), so everything that reads `style.voice` sees the flat form (StyleVoice) it always had.
import { defined, truthy } from "../kernel/index.ts";
import type { VoiceFxConfig } from "../providers/speech/voice-fx.ts";
import {
	findSharedVoicePreset,
	presetPick,
	SHARED_VOICE_PRESETS,
} from "../providers/speech/voice-presets.ts";

/** A model and voice from the model catalog. Fields left out fall back to the catalog default of the language. */
export interface VoicePick {
	/** Model id in packages/core/providers/models.json. */
	readonly model?: string;
	/** Preset or registered (clone) voice name. */
	readonly voice?: string;
	readonly voice_mode?: "preset" | "clone" | "design";
	/** Speaking instruction (Qwen3-TTS presets and designed voices). */
	readonly instruct?: string;
}

/** A pick as a style file writes it: a shared voice preset id, whose fields the pick's own fields replace one by one. */
export interface VoicePickSource extends VoicePick {
	/** Id in packages/core/providers/speech/voice-presets.json; the preset must be for the language the pick is for. */
	readonly preset?: string;
}

/** A speaker's pick, as a style file writes it (`SpeakerVoiceSource`) or with its presets expanded (`SpeakerVoice`). */
type Speaker<Pick extends VoicePick> = Pick & {
	/** Per-language replacement of the whole pick (for example a Korean voice on another model). */
	readonly by_language?: { readonly [language: string]: Pick };
	/** Subtitle color of the speaker's lines (#RRGGBB). */
	readonly caption_color?: string;
};
export type SpeakerVoiceSource = Speaker<VoicePickSource>;
export type SpeakerVoice = Speaker<VoicePick>;

type NarratorVoice<Pick extends VoicePick> = Pick & {
	/** Another language: its own pick (replaces the whole top-level pick) and rate. */
	readonly by_language?: {
		readonly [language: string]: Pick & { readonly rate?: number };
	};
	/** Voices of the speakers a line can name (ScriptLine.speaker); other lines use the voice above. */
	readonly speakers?: { readonly [speaker: string]: Speaker<Pick> };
	/** Voice effects over the narration (voice-fx.json presets). */
	readonly fx?: VoiceFxConfig;
	/**
	 * By language, a registered clone voice that replaces the pick (and rate) when this machine has it, else the
	 * pick above holds (letterbox frame.json `voice_if_registered`: "aiden" when registered, else Supertonic M1).
	 */
	readonly if_registered?: {
		readonly [language: string]: Pick & { readonly rate?: number };
	};
};
/** `voice` of a style file, before its presets are expanded: `rate` may come from the preset. */
export type StyleVoiceSource = NarratorVoice<VoicePickSource> & {
	readonly rate?: number;
};
export type StyleVoice = NarratorVoice<VoicePick> & {
	/** Syllables per second of the style's language. */
	readonly rate: number;
};

/** The voice defaults of a style for one language, ready for the narration job. */
export interface ResolvedStyleVoice extends VoicePick {
	readonly rate: number;
	readonly speakers: { readonly [speaker: string]: VoicePick };
	readonly fx?: VoiceFxConfig;
	/** The language's registered clone voice to prefer (preferRegistered() decides). */
	readonly if_registered?: VoicePick & { readonly rate?: number };
}

const pick = ({ model, voice, voice_mode, instruct }: VoicePick): VoicePick =>
	defined({ model, voice, voice_mode, instruct });

/**
 * The style's voice for `language`. A `by_language` entry replaces the whole pick for that language (its rate
 * replaces the style rate); without one, the top-level pick holds only for the style's own language and another
 * language gets the catalog default. Speakers resolve the same way.
 */
export function styleVoice(
	style: { readonly language: string; readonly voice: StyleVoice },
	language: string = style.language,
): ResolvedStyleVoice {
	const v = style.voice;
	const own = v.by_language?.[language];
	const base: VoicePick = own
		? pick(own)
		: language === style.language
			? pick(v)
			: {};
	const speakers: { [speaker: string]: VoicePick } = {};
	for (const [id, s] of Object.entries(v.speakers ?? {})) {
		const forLanguage = s.by_language?.[language];
		speakers[id] = pick(forLanguage ?? s);
	}
	const registered = v.if_registered?.[language];
	return {
		...base,
		rate: own?.rate ?? v.rate,
		speakers,
		...truthy({ fx: v.fx, if_registered: registered }),
	};
}

/**
 * The resolved voice with its `if_registered` clone applied when `registered(voice)` says this machine has that
 * voice (its pick and rate replace the narrator's); otherwise the style's own pick. Speakers and effects stay.
 */
export function preferRegistered(
	v: ResolvedStyleVoice,
	registered: (voice: string) => boolean,
): ResolvedStyleVoice {
	const { if_registered: clone, ...rest } = v;
	if (!clone?.voice || !registered(clone.voice)) return rest;
	return {
		...pick(clone),
		rate: clone.rate ?? v.rate,
		speakers: v.speakers,
		...(v.fx ? { fx: v.fx } : {}),
	};
}

/**
 * A pick with its preset filled in: the preset's model, voice, voice mode, instruction and rate, each replaced by the
 * pick's own field when it gives one. The preset must exist and be for `language`; both are data errors and throw
 * with the place (`where`) so a bad style file names itself.
 */
function expandPick(
	p: VoicePickSource & { readonly rate?: number },
	language: string,
	where: string,
): VoicePick & { rate?: number } {
	const own = { ...pick(p), ...defined({ rate: p.rate }) };
	if (p.preset === undefined) return own;
	const preset = findSharedVoicePreset(p.preset);
	if (!preset)
		throw new Error(
			`${where}: unknown voice preset "${p.preset}" (${SHARED_VOICE_PRESETS.map((x) => x.id).join(", ")})`,
		);
	if (preset.language !== language)
		throw new Error(
			`${where}: voice preset "${p.preset}" is for ${preset.language}, not ${language}`,
		);
	return { ...presetPick(preset), rate: preset.rate, ...own };
}

/** The pick of a speaker: a narration has one speed, so a speaker's rate (a preset's too) is not kept. */
function expandSpeakerPick(
	p: VoicePickSource,
	language: string,
	where: string,
) {
	const { rate: _rate, ...pick } = expandPick(p, language, where);
	return pick;
}

function expandEach<T, U>(
	entries: { readonly [key: string]: T } | undefined,
	expand: (entry: T, key: string) => U,
): { [key: string]: U } | undefined {
	return (
		entries &&
		Object.fromEntries(
			Object.entries(entries).map(([key, entry]) => [key, expand(entry, key)]),
		)
	);
}

/**
 * The flat voice of a style file: every `preset` (top level, `by_language`, `speakers` and their `by_language`,
 * `if_registered`) replaced by the preset's fields. A style without presets comes back as it is. The top level needs a
 * `rate`, from its own field or its preset.
 */
export function expandStyleVoice(
	source: StyleVoiceSource,
	language: string,
	where: string,
): StyleVoice {
	const top = expandPick(source, language, `${where} voice`);
	if (top.rate === undefined)
		throw new Error(`${where} voice: needs a rate or a voice preset`);
	const speakers = expandEach(source.speakers, (s, id) => {
		const at = `${where} voice.speakers.${id}`;
		return {
			...expandSpeakerPick(s, language, at),
			...defined({
				by_language: expandEach(s.by_language, (p, lang) =>
					expandSpeakerPick(p, lang, `${at}.by_language.${lang}`),
				),
				caption_color: s.caption_color,
			}),
		};
	});
	const perLanguage = (name: "by_language" | "if_registered") =>
		expandEach(source[name], (p, lang) =>
			expandPick(p, lang, `${where} voice.${name}.${lang}`),
		);
	return {
		...top,
		rate: top.rate,
		...truthy({
			by_language: perLanguage("by_language"),
			speakers,
			fx: source.fx,
			if_registered: perLanguage("if_registered"),
		}),
	};
}

/** A style with its voice presets expanded (the registry's raw styles go through this once, index.ts). */
export function withVoicePresets<
	S extends {
		readonly id: string;
		readonly language: string;
		readonly voice: StyleVoiceSource;
	},
>(style: S): S {
	return {
		...style,
		voice: expandStyleVoice(
			style.voice,
			style.language,
			`styles/${style.id}.json`,
		),
	};
}
