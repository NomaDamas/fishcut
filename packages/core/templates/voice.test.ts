// Script style voice defaults (#866): per-language picks, speakers, effects, and that every shipped style names
// models and voices the catalog has.
import { describe, expect, test } from "bun:test";
import {
	CAPABILITIES,
	ModelCatalog,
	voiceFxProblems,
} from "../providers/index.ts";
import { findStyle, STYLES, type StyleVoice, styleVoice } from "./index.ts";

describe("style voice (#866)", () => {
	test("dev-demo: Supertonic M1 in Korean, Qwen ryan with the approved instruction in English", () => {
		const style = findStyle("dev-demo");
		if (!style) throw new Error("dev-demo missing");
		expect(styleVoice(style)).toEqual({
			model: "supertonic-3",
			voice: "M1",
			rate: 8.5,
			speakers: {},
		});
		const en = styleVoice(style, "en");
		expect(en).toMatchObject({
			model: "qwen3-tts-customvoice-1.7b",
			voice: "ryan",
			rate: 5.5,
		});
		expect(en.instruct).toContain("professional educational narrator");
		// a language the style does not name: catalog defaults, the style's rate
		expect(styleVoice(style, "ja")).toEqual({ rate: 8.5, speakers: {} });
	});

	test("speakers: one pick for every language unless by_language replaces it; effects pass through", () => {
		const voice: StyleVoice = {
			rate: 5.4,
			model: "supertonic-3",
			voice: "M1",
			speakers: {
				aiden: {
					model: "qwen3-tts-customvoice-1.7b",
					voice: "aiden",
					instruct: "relaxed",
					caption_color: "#FFFFFF",
				},
				clawd: {
					model: "qwen3-tts-customvoice-1.7b",
					voice: "ryan",
					instruct: "dry",
					by_language: { ko: { model: "supertonic-3", voice: "M1" } },
				},
			},
			fx: { preset: "megaphone+room" },
		};
		const ko = styleVoice({ language: "ko", voice }, "ko");
		expect(ko.speakers).toEqual({
			aiden: {
				model: "qwen3-tts-customvoice-1.7b",
				voice: "aiden",
				instruct: "relaxed",
			},
			clawd: { model: "supertonic-3", voice: "M1" },
		});
		expect(ko.fx).toEqual({ preset: "megaphone+room" });
		expect(styleVoice({ language: "ko", voice }, "en").speakers.clawd).toEqual({
			model: "qwen3-tts-customvoice-1.7b",
			voice: "ryan",
			instruct: "dry",
		});
	});

	test("every shipped style names catalog models, their voices and real effects", () => {
		const catalog = ModelCatalog.shipped();
		for (const style of STYLES) {
			const languages = [
				style.language,
				...Object.keys(style.voice.by_language ?? {}),
			];
			for (const lang of languages) {
				const v = styleVoice(style, lang);
				for (const p of [v, ...Object.values(v.speakers)]) {
					const m = catalog.pick(CAPABILITIES.textToSpeech, lang, p.model);
					expect(m, `${style.id} ${lang} ${p.model}`).toBeDefined();
					expect(m?.languages).toContain(lang);
					if (p.voice && m?.voices?.length)
						expect(m.voices.map((x) => x.id)).toContain(p.voice);
				}
				expect(voiceFxProblems(v.fx)).toEqual([]);
			}
		}
	});
});
