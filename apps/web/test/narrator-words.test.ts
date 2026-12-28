// What the screen says about the voice that reads a narration (#2290): one name for one voice, why that voice reads,
// what the narration that is there was read with, and the voices to pick from. Which voice reads is the daemon's rule
// (`apps/server/test/channel-voice.test.ts`); here its answers are given.
import { describe, expect, test } from "bun:test";
import { ModelCatalog, modelSummary } from "@fishcut/core/providers";
import { type VoicePresets, voiceName } from "../src/features/channel-voice";
import type {
	NarrationVoiceAnswer,
	VideoChannel,
	VoicePresetRow,
} from "../src/shared/api";
import {
	BY_RULE,
	FROM_SETTINGS,
	madeWords,
	ruleVoiceName,
	ruleWords,
	voiceChoices,
} from "../src/widgets/short-steps/lib/narrator.ts";

const models = ModelCatalog.shipped()
	.list()
	.map(modelSummary)
	.map((m) =>
		m.id === "elevenlabs-multilingual-v2" ? { ...m, runs: "api" as const } : m,
	);

const preset = (
	p: Partial<VoicePresetRow> & Pick<VoicePresetRow, "id" | "label">,
): VoicePresetRow => ({
	language: "ko",
	model: "qwen3-tts-base-1.7b",
	voice: "mine",
	voice_mode: "clone",
	rate: 7.6,
	...p,
});
const mine = preset({ id: "my.voice", label: "내 목소리" });
const paid = preset({
	id: "my.paid",
	label: "유료 해설",
	model: "elevenlabs-multilingual-v2",
	voice: "voice-1",
	voice_mode: undefined,
	rate: 6,
});
const english = preset({ id: "my.en", label: "영어 해설", language: "en" });
const shared = preset({
	id: "ko-supertonic-m1",
	label: "한국어 기본",
	model: "supertonic-3",
	voice: "M1",
	voice_mode: undefined,
	rate: 8.5,
});
const presets: VoicePresets = {
	mine: [mine, paid, english],
	shared: [shared],
};

const channel = (voice: string | null): VideoChannel => ({
	id: "ch_1",
	platform: "youtube",
	name: "두부랩 한국",
	voice_preset: voice,
});
const rule = (r: Partial<NarrationVoiceAnswer>): NarrationVoiceAnswer => ({
	language: "ko",
	voice_from: "style",
	preset: null,
	model: "supertonic-3",
	voice: { mode: "preset", name: "M1" },
	rate: 8.5,
	paid: false,
	channel: null,
	...r,
});
const byChannel = rule({
	voice_from: "channel",
	preset: { id: mine.id, label: mine.label },
	model: mine.model,
	voice: { mode: "clone", name: "mine" },
	rate: 7.6,
	channel: { id: "ch_1", unused: null },
});

describe("one name for one voice", () => {
	const name = (model: string, voice: object, rate?: number) =>
		voiceName(presets, models, "ko", { model, voice: voice as never }, rate);

	test("the preset that speaks with it, else its model and voice", () => {
		expect(name("supertonic-3", { mode: "preset", name: "M1" })).toBe(
			"한국어 기본",
		);
		expect(name("supertonic-3", { mode: "preset", name: "M2" })).toBe(
			"Supertonic 3, M2",
		);
		expect(name("qwen3-tts-base-1.7b", { mode: "clone", name: "mine" })).toBe(
			"내 목소리",
		);
		// a preset of another language, or with an instruction this voice was not given, is another voice
		expect(
			voiceName(presets, models, "en", {
				model: "supertonic-3",
				voice: { mode: "preset", name: "M1" },
			}),
		).toBe("Supertonic 3, M1");
		expect(
			name("supertonic-3", { mode: "preset", name: "M1", instruct: "낮게" }),
		).toBe("Supertonic 3, M1");
	});

	test("of two presets with the same voice, the one at that speed", () => {
		const slow = preset({ id: "my.slow", label: "느린 내 목소리", rate: 5 });
		const both = { mine: [mine, slow], shared: [] };
		const of = (rate?: number) =>
			voiceName(
				both,
				models,
				"ko",
				{ model: mine.model, voice: { mode: "clone", name: "mine" } },
				rate,
			);
		expect(of(5)).toBe("느린 내 목소리");
		expect(of(7.6)).toBe("내 목소리");
		// a speed of neither is still that voice
		expect(of(6)).toBe("내 목소리");
	});
});

describe("why this voice reads", () => {
	const words = (
		answer: NarrationVoiceAnswer,
		on: VideoChannel | undefined,
		channels = 1,
	) => ruleWords(answer, on, presets, channels > 0);

	test("the channel's 기본 목소리", () => {
		expect(words(byChannel, channel(mine.id))).toBe(
			"두부랩 한국의 기본 목소리입니다.",
		);
	});

	test("the channel's speaks another language", () => {
		const other = rule({ channel: { id: "ch_1", unused: "language" } });
		expect(words(other, channel(english.id))).toBe(
			"두부랩 한국의 기본 목소리는 영어라서 한국어 대본을 읽지 못합니다. 템플릿의 목소리로 읽습니다.",
		);
		// the presets are not read yet
		expect(ruleWords(other, channel(english.id), null, true)).toBe(
			"두부랩 한국의 기본 목소리는 다른 언어라서 한국어 대본을 읽지 못합니다. 템플릿의 목소리로 읽습니다.",
		);
	});

	test("the channel has none, no channel is picked, no channel is connected", () => {
		const unset = rule({ channel: { id: "ch_1", unused: "unset" } });
		expect(words(unset, channel(null))).toBe(
			"두부랩 한국에 정해 둔 목소리가 없어 템플릿의 목소리로 읽습니다.",
		);
		expect(words(rule({}), undefined)).toBe(
			"올릴 채널을 정하지 않아 템플릿의 목소리로 읽습니다.",
		);
		expect(words(rule({}), undefined, 0)).toBe("템플릿의 목소리입니다.");
	});

	test("a template without a voice for the language: the model list's default reads", () => {
		const model = rule({ voice_from: "model" });
		expect(words(model, undefined)).toBe(
			"올릴 채널을 정하지 않아 기본 모델의 목소리로 읽습니다.",
		);
		expect(words(model, undefined, 0)).toBe("기본 모델의 목소리입니다.");
	});
});

test("the narration that is there: whose voice, and whose a new one would have", () => {
	expect(madeWords("한국어 기본", "한국어 기본")).toBe(
		"한국어 기본 목소리로 만든 나레이션이 들어 있습니다.",
	);
	// a name that already says 목소리 does not say it twice
	expect(madeWords("내 목소리", "한국어 기본")).toBe(
		"만들어 둔 나레이션은 내 목소리입니다. 그대로 두거나 한국어 기본 목소리로 다시 만들 수 있습니다.",
	);
	// who reads next is not known (yet)
	expect(madeWords("내 목소리", undefined)).toBe(
		"내 목소리로 만든 나레이션이 들어 있습니다.",
	);
});

describe("the voices to pick from", () => {
	const listed = (
		o: Partial<Parameters<typeof voiceChoices>[0]> = {},
	): ReturnType<typeof voiceChoices> =>
		voiceChoices({
			rule: byChannel,
			channel: channel(mine.id),
			settings: undefined,
			presets,
			models,
			language: "ko",
			...o,
		});

	test("what the rule gives first, then the presets of the script's language, mine before the shared", () => {
		expect(listed()).toEqual([
			{
				value: BY_RULE,
				name: "채널의 기본",
				note: "두부랩 한국, 내 목소리",
				badge: undefined,
			},
			{
				value: "my.voice",
				name: "내 목소리",
				note: "내 목소리 프리셋, 초당 7.6음절",
				badge: undefined,
				above: "이 영상에만",
			},
			{
				value: "my.paid",
				name: "유료 해설",
				note: "내 목소리 프리셋, 초당 6음절",
				badge: "유료",
			},
			{
				value: "ko-supertonic-m1",
				name: "한국어 기본",
				note: "공용, 초당 8.5음절",
				badge: undefined,
			},
		]);
	});

	test("without a channel's voice the first one is the template's, or the model list's", () => {
		expect(listed({ rule: rule({}) })[0]).toMatchObject({
			name: "템플릿의 목소리",
			note: "한국어 기본",
		});
		expect(listed({ rule: rule({ voice_from: "model" }) })[0]).toMatchObject({
			name: "기본 모델의 목소리",
		});
		expect(ruleVoiceName(byChannel, presets, models)).toBe("내 목소리");
	});

	test("a rule that gives no voice still has its line, so a person can go back to it", () => {
		expect(listed({ rule: null })[0]).toEqual({
			value: BY_RULE,
			name: "채널의 기본",
			note: "두부랩 한국",
			badge: undefined,
		});
		expect(listed({ rule: null, channel: undefined })[0]).toMatchObject({
			name: "템플릿의 목소리",
			note: undefined,
		});
	});

	test("a voice from the settings that is no preset has a line of its own", () => {
		const list = listed({ settings: "Supertonic 3, F1" });
		expect(list[1]).toEqual({
			value: FROM_SETTINGS,
			name: "Supertonic 3, F1",
			note: "음성 설정에서 고른 목소리",
			above: "이 영상에만",
		});
		expect(list[2]).not.toHaveProperty("above");
	});

	test("a voice whose model is not here says what it lacks", () => {
		const lacking = models.map((m) =>
			m.id === "elevenlabs-multilingual-v2"
				? { ...m, state: "key_missing" as const }
				: m.id === "supertonic-3"
					? { ...m, state: "missing" as const }
					: m,
		);
		const notes = listed({ models: lacking }).map((o) => o.note);
		expect(notes).toContain("내 목소리 프리셋, 초당 6음절, 키 없음");
		expect(notes).toContain("공용, 초당 8.5음절, 모델 없음");
	});
});
