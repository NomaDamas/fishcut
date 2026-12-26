import { describe, expect, test } from "bun:test";
import type { Json } from "../../kernel/index.ts";
import {
	VOICE_HISTORY_LIMIT,
	type VoiceRecord,
	voiceChainOf,
	voiceHistoryFor,
	voiceHistoryOf,
	voiceKey,
	voiceRecordOf,
	voicesMadeOf,
} from "./voice-record.ts";

const rec = (model: string, name: string): VoiceRecord => ({
	model,
	voice: { mode: "preset", name },
});
/** Provenance params as the document holds them: plain JSON. */
const json = (v: unknown) => v as { [key: string]: Json };
const params = (r: VoiceRecord, history: VoiceRecord[] = []) =>
	json({
		...r,
		...(history.length > 0 ? { voice_history: history } : {}),
		language: "ko",
		line_ids: ["l1"],
	});

describe("나레이션 목소리 기록", () => {
	test("reads the voice a narration was made with from its provenance params", () => {
		expect(
			voiceRecordOf({
				model: "supertonic-3",
				voice: { mode: "preset", name: "M1" },
				language: "ko",
			}),
		).toEqual(rec("supertonic-3", "M1"));
		expect(
			voiceRecordOf({
				model: "typecast-ssfm-v31",
				runs: "api",
				api_model: "ssfm-v31",
				voice: { mode: "preset", name: "tc_1" },
			}),
		).toEqual({
			model: "typecast-ssfm-v31",
			voice: { mode: "preset", name: "tc_1" },
			runs: "api",
			api_model: "ssfm-v31",
		});
		expect(
			voiceRecordOf({
				model: "qwen3-tts-base-1.7b",
				voice: { mode: "design", instruct: "낮고 느린 목소리" },
			}),
		).toEqual({
			model: "qwen3-tts-base-1.7b",
			voice: { mode: "design", instruct: "낮고 느린 목소리" },
		});
	});

	test("a missing or malformed record is nothing, never a throw", () => {
		expect(voiceRecordOf(undefined)).toBeUndefined();
		expect(voiceRecordOf({})).toBeUndefined();
		expect(voiceRecordOf({ model: "m" })).toBeUndefined();
		expect(voiceRecordOf({ model: "m", voice: "M1" })).toBeUndefined();
		expect(voiceRecordOf({ model: "m", voice: [] })).toBeUndefined();
		expect(
			voiceRecordOf({ model: "m", voice: { mode: "loud", name: "x" } }),
		).toBeUndefined();
		expect(
			voiceHistoryOf({
				voice_history: json([rec("a", "1"), "x", { model: "b" }, null]),
			}),
		).toEqual([rec("a", "1")]);
		expect(voiceHistoryOf({ voice_history: "none" })).toEqual([]);
	});

	test("two records are one voice when model, mode, name and instruction match", () => {
		expect(voiceKey(rec("m", "a"))).toBe(voiceKey(rec("m", "a")));
		expect(voiceKey(rec("m", "a"))).not.toBe(voiceKey(rec("m", "b")));
		expect(voiceKey(rec("m", "a"))).not.toBe(voiceKey(rec("n", "a")));
		expect(
			voiceKey({ model: "m", voice: { mode: "clone", name: "a" } }),
		).not.toBe(voiceKey(rec("m", "a")));
		// the API fields do not make another voice
		expect(voiceKey({ ...rec("m", "a"), runs: "api" })).toBe(
			voiceKey(rec("m", "a")),
		);
	});

	test("the voices behind a narration: its own first, then the earlier ones newest first, each once", () => {
		const own = rec("m", "z");
		expect(
			voicesMadeOf(
				params(own, [
					rec("m", "y"),
					rec("m", "z"),
					rec("m", "y"),
					rec("m", "x"),
				]),
			),
		).toEqual([own, rec("m", "y"), rec("m", "x")]);
		expect(voicesMadeOf(undefined)).toEqual([]);
	});

	test("the narration that replaces one remembers the old voice and what the old one remembered, minus its own", () => {
		const a = rec("m", "a");
		const b = rec("m", "b");
		const c = rec("m", "c");
		const behind = (next: VoiceRecord, previous: ReturnType<typeof params>) =>
			voiceHistoryFor(next, voiceChainOf(previous, true));
		// first re-make: a -> b
		expect(behind(b, params(a))).toEqual([a]);
		// b -> c keeps a behind b
		expect(behind(c, params(b, [a]))).toEqual([b, a]);
		// c -> a: a is the voice now, so it is not behind itself
		expect(behind(a, params(c, [b, a]))).toEqual([c, b]);
		// the same voice again (a fit from the cache) keeps the history as it was
		expect(behind(b, params(b, [a]))).toEqual([a]);
		// nothing before: nothing remembered
		expect(voiceHistoryFor(a, voiceChainOf(undefined, true))).toEqual([]);
	});

	test("a re-make that did not finish carries its chain on: the voice it was started for is not lost", () => {
		const a = rec("m", "a");
		const b = rec("m", "b");
		// a is made, then b behind it, then a is asked for again and fails: the placeholder was started for a
		const chain = voiceChainOf(params(b, [a]), true);
		expect(chain).toEqual([b, a]);
		// the placeholder keeps the whole chain, a included (the voice it was started for)
		const placeholder = json({ ...a, voice_history: chain });
		// a retry with b: a is behind it, b is not behind itself
		expect(voiceHistoryFor(b, voiceChainOf(placeholder, false))).toEqual([a]);
		// a retry with a: b is behind it
		expect(voiceHistoryFor(a, voiceChainOf(placeholder, false))).toEqual([b]);
		// the placeholder's own voice never counts as made by itself
		expect(voiceChainOf(json({ ...a }), false)).toEqual([]);
	});

	test("the history keeps the newest few and lets the oldest go", () => {
		const earlier = Array.from({ length: VOICE_HISTORY_LIMIT + 4 }, (_, i) =>
			rec("m", `v${i}`),
		);
		const next = rec("m", "now");
		const kept = voiceHistoryFor(
			next,
			voiceChainOf(params(rec("m", "was"), earlier), true),
		);
		expect(kept).toHaveLength(VOICE_HISTORY_LIMIT);
		expect(kept[0]).toEqual(rec("m", "was"));
		expect(kept.at(-1)).toEqual(earlier[VOICE_HISTORY_LIMIT - 2]);
	});
});
