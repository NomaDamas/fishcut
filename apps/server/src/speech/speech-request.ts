// Resolve script lines, voices, and rate before dispatching a speech job to its worker.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { programCliName } from "@fishcut/core/addons";
import type { ScriptLine } from "@fishcut/core/document";
import { defined, type Json, truthy } from "@fishcut/core/kernel";
import {
	ApiProvider,
	CAPABILITIES,
	languageRules,
	type ModelEntry,
	mergeReadings,
	type ProviderSet,
	presetPick,
	type ReadingDictionary,
	type ReadingOverrides,
	rateForModel,
	summarizeUnread,
	type Voice,
	type VoiceMode,
	type VoicePreset,
} from "@fishcut/core/providers";
import {
	findStyle,
	preferRegistered,
	type ResolvedStyleVoice,
	STYLES,
	type Style,
	styleOfDocument,
	styleVoice,
	type VoicePick,
} from "@fishcut/core/templates";
import { apiError, badParams, notFound } from "../errors.ts";
import {
	catalogModel,
	type P,
	requireJobProvider,
	str,
} from "../job-params.ts";
import type { Project } from "../project.ts";
import type { UserReadingStore } from "./user-readings.ts";
import {
	namedVoicePreset,
	type VoicePresetStore,
	voicePresetIds,
} from "./voice-presets.ts";

export function language(params: P, fallback = "ko"): string {
	const lang = str(params, "language") ?? fallback;
	try {
		languageRules(lang);
	} catch {
		throw badParams(`language "${lang}" has no speech rules (ko, en)`);
	}
	return lang;
}

export function pickModel(
	set: ProviderSet,
	capability: string,
	lang: string,
	id: string | undefined,
): { model: ModelEntry; provider: string } {
	const model = catalogModel(set, capability, lang, id);
	if (!model.languages.includes(lang))
		throw badParams(`model "${model.id}" does not speak ${lang}`);
	requireJobProvider(set, model.served_by, capability);
	// an API model without its key is refused before anything is placed or called; only the key's NAME is said
	const served = set.registry.get(model.served_by);
	if (served instanceof ApiProvider && !served.keyPresent())
		throw apiError(
			400,
			"key_missing",
			`model "${model.id}" needs ${served.keyName} (a keychain item of that name, or the environment variable; \`${programCliName()} keys\` lists the names)`,
		);
	return { model, provider: model.served_by };
}

export function scriptLines(
	project: Project,
	ids: Json | undefined,
): readonly ScriptLine[] {
	const all = project.doc.script.lines;
	let lines = all;
	if (ids !== undefined) {
		if (!Array.isArray(ids) || !ids.every((i) => typeof i === "string"))
			throw badParams("params.line_ids must be a list of line ids");
		const want = ids as string[];
		for (const id of want)
			if (!all.some((l) => l.id === id))
				throw notFound(`script line "${id}" does not exist`);
		lines = all.filter((l) => want.includes(l.id));
	}
	lines = lines.filter((l) => l.text.trim() !== "");
	if (lines.length === 0)
		throw apiError(
			422,
			"no_script",
			"the document has no script lines to speak",
			{ next: ["commands"] },
		);
	return lines;
}

/**
 * Is a clone voice registered on this machine? The voice store of the Qwen3-TTS clone provider (python/tts.py
 * voice_store): $TTS_VOICE_DIR or ~/.local/share/tts/voices, one folder per name with ref.wav and ref.txt. A style's
 * `voice.if_registered` (letterbox `voice_if_registered`) uses the clone only when this holds.
 */
export function cloneVoiceRegistered(
	name: string,
	store: string = process.env.TTS_VOICE_DIR ||
		join(homedir(), ".local/share/tts/voices"),
): boolean {
	if (!/^\w[\w.-]*$/.test(name)) return false;
	const dir = join(store.replace(/^~(?=\/|$)/, homedir()), name);
	return existsSync(join(dir, "ref.wav")) && existsSync(join(dir, "ref.txt"));
}

/** A voice pick and the speed it is spoken at: what a voice preset or a style gives a narration to start from. */
type Base = VoicePick & { readonly rate?: number };

/**
 * The preset or style pick the job's own fields start from. Its voice only fits its own model: a job that picks
 * another model starts from that model's defaults, and takes none of the pick's voice, instruction or rate.
 */
function usableBase(
	base: Base | undefined,
	model: string | undefined,
): Base | undefined {
	return base && (model === undefined || model === base.model)
		? base
		: undefined;
}

/** The voice preset a job names by id (a shared one, else one of mine), or a 400 that lists the ids. */
function lookupPreset(
	presets: VoicePresetStore,
	id: string,
	where: string,
): VoicePreset {
	const preset = namedVoicePreset(presets, id);
	if (!preset)
		throw badParams(
			`${where} "${id}" is not a voice preset (${voicePresetIds(presets).join(", ")})`,
		);
	return preset;
}

/** A named preset must be for the narration's language and may not be mixed with another model. */
function checkPreset(
	preset: VoicePreset,
	lang: string,
	model: string | undefined,
	where: string,
): void {
	if (preset.language !== lang)
		throw badParams(
			`${where} "${preset.id}" is a ${preset.language} preset and the narration is ${lang} (give language: "${preset.language}" or pick a ${lang} preset)`,
		);
	if (model !== undefined && model !== preset.model)
		throw badParams(
			`${where} "${preset.id}" speaks with ${preset.model}, not ${model} (drop the model, or pick another preset)`,
		);
}

/** The narration voice the params ask for, with the preset's or the style's pick filling what they leave out. */
function narratorPick(params: P, base: Base | undefined): VoicePick {
	const model = str(params, "model");
	const voice = str(params, "voice");
	const voiceMode = str(params, "voice_mode");
	const instruct = str(params, "instruct");
	const s = usableBase(base, model);
	const sameVoice = voice === undefined || voice === s?.voice;
	return defined({
		model: model ?? s?.model,
		voice: voice ?? s?.voice,
		voice_mode: (voiceMode ?? s?.voice_mode) as VoicePick["voice_mode"],
		instruct: instruct ?? (sameVoice ? s?.instruct : undefined),
	});
}

/** Model, provider and voice of one pick, checked against the catalog (where = the param path for errors). */
export function resolveVoice(
	set: ProviderSet,
	lang: string,
	p: VoicePick,
	where: string,
): { model: ModelEntry; provider: string; voice: Voice } {
	const { model, provider } = pickModel(
		set,
		CAPABILITIES.textToSpeech,
		lang,
		p.model,
	);
	const modeDefault = model.params.voice_mode;
	const mode = (p.voice_mode ??
		(typeof modeDefault === "string" ? modeDefault : "preset")) as VoiceMode;
	if (!["preset", "clone", "design"].includes(mode))
		throw badParams(`${where}.voice_mode must be preset, clone or design`);
	// an API model lists the modes it speaks with (params.voice_modes); a mode outside it is refused before any call
	const modes = model.params.voice_modes;
	if (Array.isArray(modes) && !modes.includes(mode))
		throw badParams(
			`${where}.voice_mode "${mode}" is not one ${model.id} speaks with (${modes.join(", ")})`,
		);
	const defaults = (model.params.default_voice ?? {}) as {
		[l: string]: string;
	};
	const name = p.voice ?? defaults[lang];
	if (mode !== "design" && !name)
		throw badParams(`${where}.voice is required for ${model.id}`);
	if (mode === "design" && !p.instruct)
		throw badParams(`a design voice needs ${where}.instruct`);
	if (
		mode === "preset" &&
		name &&
		model.voices &&
		model.voices.length > 0 &&
		!model.voices.some((v) => v.id === name)
	)
		throw badParams(
			`${where}.voice "${name}" is not a voice of ${model.id} (${model.voices.map((v) => v.id).join(", ")})`,
		);
	const voice: Voice = {
		mode,
		...truthy({ name: mode !== "design" && name, instruct: p.instruct }),
	};
	return { model, provider, voice };
}

export interface SpeakerSetup {
	readonly provider: string;
	readonly model: string;
	readonly voice: Voice;
}

/** Voices of the speakers the lines name: the style's, replaced by id with params.speakers. */
export function speakerVoices(
	set: ProviderSet,
	lang: string,
	fromStyle: { readonly [speaker: string]: VoicePick },
	given: Json | undefined,
	lines: readonly ScriptLine[],
	presets: VoicePresetStore,
): { [speaker: string]: SpeakerSetup } {
	if (
		given !== undefined &&
		(typeof given !== "object" || given === null || Array.isArray(given))
	)
		throw badParams(
			"params.speakers must map speaker ids to {preset?, model?, voice?, voice_mode?, instruct?}",
		);
	const picks: { [speaker: string]: VoicePick } = { ...fromStyle };
	for (const [id, v] of Object.entries(given ?? {})) {
		if (typeof v !== "object" || v === null || Array.isArray(v))
			throw badParams(`params.speakers.${id} must be an object`);
		for (const key of Object.keys(v))
			if (!["preset", "model", "voice", "voice_mode", "instruct"].includes(key))
				throw badParams(`params.speakers.${id} has unknown field "${key}"`);
		const { preset: presetId, ...own } = v as VoicePick & { preset?: string };
		if (presetId === undefined) {
			picks[id] = own;
			continue;
		}
		// a preset gives the speaker's pick; the fields beside it replace the preset's one by one
		const at = `params.speakers.${id}.preset`;
		const preset = lookupPreset(presets, String(presetId), at);
		checkPreset(preset, lang, own.model, at);
		picks[id] = { ...presetPick(preset), ...own };
	}
	const out: { [speaker: string]: SpeakerSetup } = {};
	const used = new Set(
		lines.map((l) => l.speaker).filter((s) => s !== undefined),
	);
	for (const id of [...used].sort()) {
		const p = picks[id as string];
		if (!p) continue; // a speaker without a voice speaks with the narration voice
		const r = resolveVoice(set, lang, p, `speakers.${id}`);
		out[id as string] = {
			provider: r.provider,
			model: r.model.id,
			voice: r.voice,
		};
	}
	return out;
}

/**
 * What `speech.synthesize` and `speech.sample` ask the same way: the style (its voice is the default), the language,
 * the narrator's model and voice checked against the catalog, and the speed in syllables per second. The sample must
 * name the same voice and speed as the real run, since the cached raw clips are keyed by them.
 */
export function narratorRequest(
	set: ProviderSet,
	project: Project,
	params: P,
	presets: VoicePresetStore,
): {
	style: Style | undefined;
	lang: string;
	fromStyle: ResolvedStyleVoice | undefined;
	narrator: { model: ModelEntry; provider: string; voice: Voice };
	rate: number;
} {
	const styleId = str(params, "style");
	const style =
		styleId !== undefined
			? styleId === project.doc.style
				? styleOfDocument(project.doc)
				: (findStyle(styleId, project.doc.frame) ?? findStyle(styleId))
			: undefined;
	if (styleId !== undefined && !style)
		throw badParams(
			`unknown style "${styleId}" (${STYLES.map((s) => s.id).join(", ")})`,
		);
	const presetId = str(params, "preset");
	const preset =
		presetId !== undefined
			? lookupPreset(presets, presetId, "params.preset")
			: undefined;
	// the document's language (a language version, #682), then the named preset's, then the style's own
	const lang = language(
		params,
		project.doc.language ?? preset?.language ?? style?.language ?? "ko",
	);
	const modelParam = str(params, "model");
	if (preset) checkPreset(preset, lang, modelParam, "params.preset");
	const fromStyle = style
		? preferRegistered(styleVoice(style, lang), cloneVoiceRegistered)
		: undefined;
	// what the narrator's model, voice, instruction and rate start from: the named preset (it replaces the style's
	// pick; the style's speakers and effects stay), else the style's pick. The job's own fields replace either.
	const base: Base | undefined = preset
		? { ...presetPick(preset), rate: preset.rate }
		: fromStyle;
	const narrator = resolveVoice(
		set,
		lang,
		narratorPick(params, base),
		"params",
	);
	// the speed, voice-and-timing.md 1절: the job's `rate`, the base's when the job kept its model, the shared preset of
	// the narrator's model and language, the language's planning estimate
	const rate =
		params.rate ??
		usableBase(base, modelParam)?.rate ??
		rateForModel(narrator.model.id, lang);
	if (typeof rate !== "number" || !(rate > 0) || rate > 30)
		throw badParams("params.rate must be syllables per second (0..30]");
	return { style, lang, fromStyle, narrator, rate };
}

/**
 * The readings a person set that the speech of this project reads through (#2168): the project's own
 * (`script.readings`) and the user's dictionary for the language. Absent when there are none, so a plain narration's
 * recipe, provenance and file name stay as they were.
 */
export function readingsUsed(
	project: Project,
	user: UserReadingStore,
	language: string,
): ReadingOverrides | undefined {
	const mine = project.doc.script.readings ?? [];
	const all = user.of(language);
	if (mine.length === 0 && all.length === 0) return undefined;
	return {
		...(mine.length > 0 ? { project: mine } : {}),
		...(all.length > 0 ? { user: all } : {}),
	};
}

/** The dictionary of those readings over readings.json. */
export function readingDictionary(
	used: ReadingOverrides | undefined,
	language: string,
): ReadingDictionary | undefined {
	return used ? mergeReadings(language, used) : undefined;
}

/** How many unread words the message of `assertLinesRead` spells out; the rest is a count. */
const UNREAD_LISTED = 12;

/**
 * A line of a language that checks Latin letters (Korean) must not reach the voice model with a Latin-letter word that no
 * reading covers: the model spells it or says it as English (#2193). Stops the job before it changes anything, naming the
 * words, the lines and the command that sets a reading. Numbers, links, storage units and capital abbreviations (AI, GPU)
 * are read by the rules and are not words.
 */
export function assertLinesRead(
	lines: readonly ScriptLine[],
	language: string,
	dictionary: ReadingDictionary | undefined,
): void {
	const unread = summarizeUnread(lines, language, dictionary);
	if (unread.length === 0) return;
	const listed = unread
		.slice(0, UNREAD_LISTED)
		.map((u) => `${u.written} (${u.lines.join(", ")})`)
		.join("; ");
	const more =
		unread.length > UNREAD_LISTED
			? `; and ${unread.length - UNREAD_LISTED} more (readings lists all)`
			: "";
	throw apiError(
		422,
		"reading_missing",
		`${unread.length} Latin-letter word(s) have no reading, so the ${language} voice would be given them as letters: ${listed}${more}. Look up each name's official spelling in that language (the web, the subject's own site first) and set it as this video's reading (readings set "<written>" "<spoken>", the command script.set_reading), then run speech synthesize again. A word the voice may say as it is gets its own text as the reading (readings set iPhone iPhone).`,
		{
			next: ["readings"],
			details: {
				language,
				words: unread.map((u) => ({ written: u.written, lines: [...u.lines] })),
			},
		},
	);
}
