// 나레이션 목소리 기록 (glossary): the voice a narration was made with, read from its asset's 출처 기록
// (`provenance.params`), and the voices made before it. Pure data, no input or output: the daemon writes
// `voice_history` when a narration is made again in place (`speech.synthesize` with `segment_id`) and the editor
// reads it to show the voice now and the ones the person can go back to. A re-made narration drops the old asset
// from the pool, so this chain is the only place the earlier voices stay.
import { type Json, truthy } from "../../kernel/index.ts";
import type { Voice, VoiceMode } from "./types.ts";

export interface VoiceRecord {
	/** Catalog id of the model that spoke. */
	readonly model: string;
	readonly voice: Voice;
	/** `api` for a service model (paid); absent for a local one. */
	readonly runs?: "api";
	/** The service's own model name (an API model only). */
	readonly api_model?: string;
}

/**
 * What gave a narration its voice (glossary 목소리를 고르는 순서, #2290): it was named for this video, it is the default
 * voice of the channel the video goes to, the script style's, or the model list's default for the language. A narration
 * keeps it as `voice_from`; one made before #2290 has none.
 */
export const VOICE_FROM = ["video", "channel", "style", "model"] as const;
export type VoiceFrom = (typeof VOICE_FROM)[number];

/** How many earlier voices a narration remembers. The newest come first and the oldest fall off. */
export const VOICE_HISTORY_LIMIT = 8;

const MODES: readonly string[] = ["preset", "clone", "design"];

const text = (v: Json | undefined): string | undefined =>
	typeof v === "string" && v !== "" ? v : undefined;

type Fields = { readonly [key: string]: Json };

const fieldsOf = (v: Json | undefined): Fields | undefined =>
	typeof v === "object" && v !== null && !Array.isArray(v)
		? (v as Fields)
		: undefined;

function recordOf(value: Json | undefined): VoiceRecord | undefined {
	const fields = fieldsOf(value);
	const voice = fieldsOf(fields?.voice);
	const model = text(fields?.model);
	const mode = text(voice?.mode);
	if (!fields || !voice || !model || !mode || !MODES.includes(mode))
		return undefined;
	const name = text(voice.name);
	const instruct = text(voice.instruct);
	const apiModel = text(fields.api_model);
	return {
		model,
		voice: {
			mode: mode as VoiceMode,
			...truthy({ name, instruct }),
		},
		...(fields.runs === "api" ? { runs: "api" as const } : {}),
		...(apiModel ? { api_model: apiModel } : {}),
	};
}

/** The voice a narration asset was made with: its provenance `params` read as one record. */
export function voiceRecordOf(
	params: { readonly [key: string]: Json } | undefined,
): VoiceRecord | undefined {
	return params ? recordOf(params) : undefined;
}

/** What gave a narration its voice, read from its asset's provenance `params`. */
export function voiceFromOf(
	params: { readonly [key: string]: Json } | undefined,
): VoiceFrom | undefined {
	return VOICE_FROM.find((from) => from === params?.voice_from);
}

/** Two records name the same voice when model, mode, name and instruction all match. */
export function voiceKey(r: VoiceRecord): string {
	return [
		r.model,
		r.voice.mode,
		r.voice.name ?? "",
		r.voice.instruct ?? "",
	].join("\u0000");
}

/** Each voice once, in order, leaving out the one named by `skip`. */
function distinct(
	records: readonly VoiceRecord[],
	skip?: VoiceRecord,
): VoiceRecord[] {
	const seen = new Set<string>(skip ? [voiceKey(skip)] : []);
	const out: VoiceRecord[] = [];
	for (const r of records) {
		const key = voiceKey(r);
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(r);
	}
	return out;
}

/** The earlier voices a narration's params remember (`voice_history`), as written. */
export function voiceHistoryOf(
	params: { readonly [key: string]: Json } | undefined,
): VoiceRecord[] {
	const list = params?.voice_history;
	if (!Array.isArray(list)) return [];
	return list.flatMap((x) => {
		const r = recordOf(x);
		return r ? [r] : [];
	});
}

/**
 * Every voice a narration stands on: its own first, then the earlier ones newest first, each voice once. This is
 * the list the editor shows as "voices this project has used".
 */
export function voicesMadeOf(
	params: { readonly [key: string]: Json } | undefined,
): VoiceRecord[] {
	const own = voiceRecordOf(params);
	return distinct([...(own ? [own] : []), ...voiceHistoryOf(params)]);
}

/**
 * The voices that stand behind a narration which takes the place of `previous` (the params of the asset it
 * replaces), newest first. A made narration (`made`) stands on its own voice and what it remembered. A placeholder
 * (a re-make that has not finished, or failed) was never spoken: only the chain it carried counts, and that chain
 * keeps every voice, even the one the placeholder was started for, so a retry with another voice loses none.
 */
export function voiceChainOf(
	previous: { readonly [key: string]: Json } | undefined,
	made: boolean,
): VoiceRecord[] {
	const before = made ? voicesMadeOf(previous) : voiceHistoryOf(previous);
	return distinct(before).slice(0, VOICE_HISTORY_LIMIT);
}

/** `voice_history` of a narration made with `next`: the chain behind it, without `next` itself. */
export function voiceHistoryFor(
	next: VoiceRecord,
	chain: readonly VoiceRecord[],
): VoiceRecord[] {
	return distinct(chain, next).slice(0, VOICE_HISTORY_LIMIT);
}
