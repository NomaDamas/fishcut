// 목소리 프리셋 (#1675): the shared presets file is well formed and agrees with the model catalog and the planning
// estimate, and the lookups the narration job leans on give one answer.
import { describe, expect, test } from "bun:test";
import { CAPABILITIES, ModelCatalog } from "../index.ts";
import {
	estimateLineUs,
	estimateNarrationUs,
	estimateRate,
	SPEECH_RULES,
} from "./estimate.ts";
import {
	findSharedVoicePreset,
	presetPick,
	rateForModel,
	SHARED_VOICE_PRESETS,
	sharedPresetFor,
	voicePresetFieldProblems,
} from "./voice-presets.ts";

const catalog = ModelCatalog.shipped();

describe("the shared voice presets file", () => {
	test("every preset has an id, a label, fields in range and a source that names the decision", () => {
		expect(SHARED_VOICE_PRESETS.length).toBeGreaterThan(0);
		const ids = new Set<string>();
		for (const p of SHARED_VOICE_PRESETS) {
			expect(p.id, p.id).toMatch(/^[a-z]+(-[a-z0-9]+)+$/);
			// 내 목소리 프리셋 ids start with "my.": a shared id can never be one of them
			expect(p.id.startsWith("my.")).toBe(false);
			expect(ids.has(p.id), `duplicate id ${p.id}`).toBe(false);
			ids.add(p.id);
			expect(p.label.trim(), p.id).not.toBe("");
			expect(voicePresetFieldProblems(p, true), p.id).toEqual([]);
			expect(p.source, p.id).toContain("docs/decisions.md");
		}
	});

	test("each preset names a catalog model that speaks its language and has its voice", () => {
		for (const p of SHARED_VOICE_PRESETS) {
			const m = catalog.pick(CAPABILITIES.textToSpeech, p.language, p.model);
			expect(m, `${p.id}: ${p.model}`).toBeDefined();
			expect(m?.languages, p.id).toContain(p.language);
			if (p.voice && m?.voices?.length)
				expect(
					m.voices.map((v) => v.id),
					p.id,
				).toContain(p.voice);
		}
	});

	test("one preset per model and language, so a model changed by params finds its rate in one place", () => {
		const pairs = SHARED_VOICE_PRESETS.map((p) => `${p.model}|${p.language}`);
		expect(new Set(pairs).size).toBe(pairs.length);
	});

	test("no registered clone and no designed voice is shared: a person's own voice lives in the device presets", () => {
		for (const p of SHARED_VOICE_PRESETS) {
			expect(p.voice_mode ?? "preset", p.id).toBe("preset");
			const m = catalog.pick(CAPABILITIES.textToSpeech, p.language, p.model);
			expect(m?.params.voice_mode, p.id).not.toBe("clone");
		}
	});

	test("the Korean default is Supertonic 3 M1 at 8.5 and the English default is ryan at 5.5 with the approved instruction", () => {
		expect(findSharedVoicePreset("ko-supertonic-m1")).toMatchObject({
			language: "ko",
			model: "supertonic-3",
			voice: "M1",
			rate: 8.5,
		});
		const en = findSharedVoicePreset("en-ryan-narrator");
		expect(en).toMatchObject({
			language: "en",
			model: "qwen3-tts-customvoice-1.7b",
			voice: "ryan",
			rate: 5.5,
		});
		expect(en?.instruct).toContain("professional educational narrator");
	});
});

describe("lookups", () => {
	test("sharedPresetFor finds a preset by model and language only", () => {
		expect(sharedPresetFor("supertonic-3", "ko")?.id).toBe("ko-supertonic-m1");
		expect(sharedPresetFor("qwen3-tts-customvoice-1.7b", "en")?.id).toBe(
			"en-ryan-narrator",
		);
		// the same model in the other language has none: its rate is the language's estimate
		expect(sharedPresetFor("qwen3-tts-customvoice-1.7b", "ko")).toBeUndefined();
		expect(sharedPresetFor("supertonic-3", "en")).toBeUndefined();
	});

	test("rateForModel: the model's shared preset, else the language's planning estimate, never another model's rate", () => {
		expect(rateForModel("supertonic-3", "ko")).toBe(8.5);
		expect(rateForModel("qwen3-tts-customvoice-1.7b", "en")).toBe(5.5);
		expect(rateForModel("qwen3-tts-base-1.7b", "ko")).toBe(estimateRate("ko"));
		expect(rateForModel("typecast-ssfm-v31", "en")).toBe(estimateRate("en"));
		expect(rateForModel("no-such-model", "ko")).toBe(estimateRate("ko"));
	});

	test("presetPick carries the model, voice, mode and instruction, not the rate or the id", () => {
		const en = findSharedVoicePreset("en-ryan-narrator");
		if (!en) throw new Error("en-ryan-narrator missing");
		expect(presetPick(en)).toEqual({
			model: en.model,
			voice: "ryan",
			instruct: en.instruct as string,
		});
		expect(presetPick({ ...en, voice_mode: "clone" }).voice_mode).toBe("clone");
	});
});

describe("the planning estimate (rules.json estimate_rate)", () => {
	test("Korean is 8.5, so the plan and the synthesis agree (it was 7.6, #1675)", () => {
		expect(estimateRate("ko")).toBe(8.5);
		expect(estimateRate("en")).toBe(5.5);
		// 17 Hangul syllables at 8.5 syllables per second are two seconds
		expect(estimateLineUs("가".repeat(17), "ko")).toBe(2_000_000);
		expect(estimateNarrationUs(["가".repeat(17), "나".repeat(17)], "ko")).toBe(
			2_000_000 * 2 + SPEECH_RULES.gap_us,
		);
		expect(Object.keys(SPEECH_RULES.languages.ko)).not.toContain(
			"default_rate",
		);
	});

	test("each language's estimate is the rate of the shared preset of its default model", () => {
		for (const language of Object.keys(SPEECH_RULES.languages)) {
			const model = catalog.pick(CAPABILITIES.textToSpeech, language);
			if (!model) throw new Error(`no default TTS model for ${language}`);
			expect(
				sharedPresetFor(model.id, language)?.rate,
				`${language}: ${model.id}`,
			).toBe(estimateRate(language));
		}
	});
});

describe("voicePresetFieldProblems", () => {
	const ok = {
		language: "ko",
		model: "supertonic-3",
		voice: "M1",
		rate: 8.5,
	};

	test("a well formed body has no problem; a missing rate is fine unless it is required", () => {
		expect(voicePresetFieldProblems(ok, true)).toEqual([]);
		const { rate: _rate, ...noRate } = ok;
		expect(voicePresetFieldProblems(noRate, false)).toEqual([]);
		expect(voicePresetFieldProblems(noRate, true)).toEqual([
			"rate is required",
		]);
	});

	test("it names what is wrong", () => {
		const problems = (body: object) => voicePresetFieldProblems(body, false);
		expect(problems({ ...ok, language: "ja" })[0]).toContain("ja");
		expect(problems({ ...ok, language: 3 })[0]).toContain("language");
		expect(problems({ ...ok, model: "" })[0]).toContain("model");
		expect(problems({ ...ok, rate: 0 })[0]).toContain("rate");
		expect(problems({ ...ok, rate: 31 })[0]).toContain("rate");
		expect(problems({ ...ok, rate: "8" })[0]).toContain("rate");
		expect(problems({ ...ok, voice_mode: "other" })[0]).toContain("voice_mode");
		expect(problems({ ...ok, voice: undefined })[0]).toContain("voice");
		expect(problems({ ...ok, instruct: "x".repeat(1001) })[0]).toContain(
			"instruct",
		);
		// a designed voice has no name but needs its instruction
		expect(
			problems({ ...ok, voice: undefined, voice_mode: "design" })[0],
		).toContain("instruct");
		expect(
			problems({
				...ok,
				voice: undefined,
				voice_mode: "design",
				instruct: "a calm woman",
			}),
		).toEqual([]);
	});
});
