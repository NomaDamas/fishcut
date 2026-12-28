// The Korean spellings of names and abbreviations that readings.json carried until #2193 moved them to each video's own
// readings (`script.readings`). They are a test fixture only, not product data: the engine tests (whole-word matching,
// particles after an ASCII word, longest written form first, alignment against the heard Korean) need a dictionary that
// has such entries, and the pipeline tests need a Korean line that is fully read.
import {
	READING_DICTIONARY,
	type Reading,
	type ReadingDictionary,
} from "../speech/readings.ts";

const NAMES: readonly (readonly [written: string, spoken: string])[] = [
	["Claude Code", "클로드 코드"],
	["Claude", "클로드"],
	["Codex", "코덱스"],
	["ChatGPT", "챗지피티"],
	["OpenAI", "오픈에이아이"],
	["CapCut", "캡컷"],
	["YouTube", "유튜브"],
	["Remotion", "리모션"],
	["GRANTER", "그랜터"],
	["HTML", "에이치티엠엘"],
	["API", "에이피아이"],
	["MCP", "엠씨피"],
	["PDF", "피디에프"],
	["CTA", "씨티에이"],
	["TTS", "티티에스"],
	["STT", "에스티티"],
	["AI", "에이아이"],
	["Anthropic", "앤트로픽"],
	["Working with AI", "워킹 위드 에이아이"],
	["OS", "오에스"],
	["Qwen", "큐웬"],
	["AutoRAG Agent", "오토래그 에이전트"],
	["AutoRAG", "오토래그"],
	["RAG", "래그"],
	["NIPA", "나이파"],
	["NeurIPS", "뉴립스"],
];

export const NAME_READINGS: readonly Reading[] = NAMES.map(
	([written, spoken]) => ({
		written,
		language: "ko",
		spoken,
		status: "ok",
	}),
);

/** readings.json with the names above added, as the dictionary was before #2193. */
export const NAMES_DICTIONARY: ReadingDictionary = {
	...READING_DICTIONARY,
	entries: [...READING_DICTIONARY.entries, ...NAME_READINGS],
};
