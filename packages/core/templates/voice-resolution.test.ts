// Script styles name shared voice presets instead of repeating a model, voice, rate and instruction (#1675). Moving
// the values must not move what a narration is made with: every shipped style x language (ko, en and ja, a language
// no style names) resolves to the values the styles gave before, held in voice-resolution.before-presets.json.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SHARED_VOICE_PRESETS } from "../providers/speech/voice-presets.ts";
import { STYLES, styleVoice } from "./index.ts";
import { expandStyleVoice, type StyleVoiceSource } from "./voice.ts";
import before from "./voice-resolution.before-presets.json" with {
	type: "json",
};

const LANGUAGES = ["ko", "en", "ja"];

/**
 * What was changed on purpose since the snapshot.
 * - The English narration rate went from 7.4 to 6.0 (7.4 measured 264 wpm on a real video; docs/decisions.md 2026-11-24,
 *   #1675) and then to 5.5 (6.0 still sounded fast on that video; docs/decisions.md 2026-11-25, #1722). Every 7.4 in the
 *   snapshot is a `rate` that came from en-ryan-narrator, so the expected values are the snapshot with those rates at 5.5.
 * - A style prefers no clone voice of the machine any more (`if_registered`, #2290; docs/decisions.md 2026-12-27): a
 *   person's own voice is the 기본 목소리 of a channel. Every style is what the snapshot calls `unregistered`.
 */
const ENGLISH_RATE_BEFORE = 7.4;
const ENGLISH_RATE_NOW = 5.5;
const expectedNow = <T>(snapshot: T): T =>
	JSON.parse(JSON.stringify(snapshot), (key, value) =>
		key === "rate" && value === ENGLISH_RATE_BEFORE ? ENGLISH_RATE_NOW : value,
	);

describe("style voices resolve as they did before the presets", () => {
	test("the snapshot covers every shipped style", () => {
		expect(Object.keys(before.styles).sort()).toEqual(
			STYLES.map((s) => s.id).sort(),
		);
	});

	test("the only value the snapshot lets move is a `rate` of 7.4, the English preset's", () => {
		const text = JSON.stringify(before.styles);
		expect(text.match(/7\.4/g)?.length).toBe(
			text.match(/"rate":7\.4/g)?.length,
		);
		expect(JSON.stringify(expectedNow(before.styles))).not.toContain("7.4");
	});

	// f719cf3de (#1722): the full style/language matrix retains the approved English narration rate.
	test("every style x language: pick, rate, speakers (each language) and effects are identical", () => {
		for (const style of STYLES) {
			const expected = (
				expectedNow(before.styles) as {
					[id: string]: {
						rate: number;
						languages: {
							[lang: string]: { unregistered: unknown };
						};
					};
				}
			)[style.id];
			expect(expected, style.id).toBeDefined();
			// the flat top-level rate that the planner and the screen read straight from the style
			expect(style.voice.rate, `${style.id} rate`).toBe(
				expected?.rate as number,
			);
			for (const lang of LANGUAGES)
				expect(styleVoice(style, lang), `${style.id} ${lang}`).toEqual(
					expected?.languages[lang]?.unregistered as never,
				);
		}
	});

	test("hey-claude: the speakers and the dialogue rate keep their own values beside the presets", () => {
		const style = STYLES.find((s) => s.id === "hey-claude");
		if (!style) throw new Error("hey-claude missing");
		const ko = styleVoice(style, "ko");
		expect(ko.rate).toBe(5.4);
		expect(ko.model).toBe("supertonic-3");
		expect(ko.speakers.clawd).toEqual({ model: "supertonic-3", voice: "M1" });
		expect(ko.speakers.aiden).toMatchObject({
			model: "qwen3-tts-customvoice-1.7b",
			voice: "aiden",
		});
		const en = styleVoice(style, "en");
		expect(en.rate).toBe(5.5);
		expect(en.speakers.clawd).toMatchObject({
			model: "qwen3-tts-customvoice-1.7b",
			voice: "ryan",
			instruct: "Dry, sarcastic and slightly wounded, deadpan, understated.",
		});
		expect(en.speakers.codey?.voice).toBe("dylan");
	});

	test("no style and no shared preset names a clone: a person's own voice is on their computer only", () => {
		for (const style of STYLES)
			for (const lang of LANGUAGES) {
				const v = styleVoice(style, lang);
				for (const pick of [v, ...Object.values(v.speakers)])
					expect(pick.voice_mode, `${style.id} ${lang}`).not.toBe("clone");
			}
		for (const p of SHARED_VOICE_PRESETS)
			expect(p.voice_mode, p.id).not.toBe("clone");
	});
});

describe("style files hold presets, not copies", () => {
	const dir = join(import.meta.dir, "styles");
	const files = readdirSync(dir).filter((f) => f.endsWith(".json"));

	test("no style file repeats the instruction of a shared preset", () => {
		for (const file of files) {
			const text = readFileSync(join(dir, file), "utf8");
			for (const p of SHARED_VOICE_PRESETS)
				if (p.instruct)
					expect(text, `${file} / ${p.id}`).not.toContain(p.instruct);
		}
	});

	test("a style that speaks Supertonic M1 or ryan names the preset, so a rate has one place", () => {
		for (const file of files) {
			const voice = JSON.parse(readFileSync(join(dir, file), "utf8")).voice as {
				model?: string;
				voice?: string;
				by_language?: { [l: string]: { model?: string; voice?: string } };
			};
			const picks = [voice, ...Object.values(voice.by_language ?? {})];
			for (const p of picks) {
				const repeated = SHARED_VOICE_PRESETS.some(
					(s) => s.model === p.model && s.voice === p.voice,
				);
				expect(
					repeated,
					`${file} repeats a shared preset's model and voice`,
				).toBe(false);
			}
		}
	});
});

describe("expandStyleVoice", () => {
	test("a preset fills the model, voice, instruction and rate; the pick's own fields replace them one by one", () => {
		const v = expandStyleVoice(
			{
				preset: "en-ryan-narrator",
				rate: 6,
				instruct: "calm",
				by_language: { ko: { preset: "ko-supertonic-m1" } },
			},
			"en",
			"styles/x.json",
		);
		expect(v).toEqual({
			model: "qwen3-tts-customvoice-1.7b",
			voice: "ryan",
			instruct: "calm",
			rate: 6,
			by_language: {
				ko: { model: "supertonic-3", voice: "M1", rate: 8.5 },
			},
		});
	});

	test("a style without presets comes back as it is, and a speaker keeps no rate", () => {
		const plain: StyleVoiceSource = {
			rate: 8,
			model: "supertonic-3",
			voice: "M1",
			speakers: { a: { preset: "ko-supertonic-m1", caption_color: "#FFFFFF" } },
		};
		expect(expandStyleVoice(plain, "ko", "x")).toEqual({
			rate: 8,
			model: "supertonic-3",
			voice: "M1",
			speakers: {
				a: { model: "supertonic-3", voice: "M1", caption_color: "#FFFFFF" },
			},
		});
	});

	test("an unknown preset, a preset for another language and a missing rate throw and name the place", () => {
		expect(() =>
			expandStyleVoice({ preset: "nope" }, "ko", "styles/x.json"),
		).toThrow(/styles\/x\.json voice: unknown voice preset "nope"/);
		expect(() =>
			expandStyleVoice(
				{
					preset: "ko-supertonic-m1",
					by_language: { en: { preset: "ko-supertonic-m1" } },
				},
				"ko",
				"styles/x.json",
			),
		).toThrow(
			/by_language\.en: voice preset "ko-supertonic-m1" is for ko, not en/,
		);
		expect(() =>
			expandStyleVoice({ model: "supertonic-3" }, "ko", "styles/x.json"),
		).toThrow(/needs a rate or a voice preset/);
	});
});
