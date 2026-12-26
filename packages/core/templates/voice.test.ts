// Script style voice defaults (#866): per-language picks, speakers, effects, and that every shipped style names
// models and voices the catalog has.
import { describe, expect, test } from "bun:test";
import {
	CAPABILITIES,
	ModelCatalog,
	voiceFxProblems,
} from "../providers/index.ts";
import {
	findStyle,
	preferRegistered,
	STYLES,
	type StyleVoice,
	styleVoice,
} from "./index.ts";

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
				const picks = [
					v,
					...Object.values(v.speakers),
					...(v.if_registered ? [v.if_registered] : []),
				];
				for (const p of picks) {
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

	test("if_registered (letterbox voice_if_registered, #1040): the clone when this machine has it, else the style's pick", () => {
		for (const id of ["fact-narration", "post-story", "twist-tale"]) {
			const style = findStyle(id);
			if (!style) throw new Error(`${id} missing`);
			const ko = styleVoice(style, "ko");
			expect(ko.if_registered).toEqual({
				model: "qwen3-tts-base-1.7b",
				voice: "aiden",
				voice_mode: "clone",
				rate: 8.5,
			});
			expect(preferRegistered(ko, (v) => v === "aiden")).toEqual({
				model: "qwen3-tts-base-1.7b",
				voice: "aiden",
				voice_mode: "clone",
				rate: 8.5,
				speakers: {},
			});
			expect(preferRegistered(ko, () => false)).toEqual({
				model: "supertonic-3",
				voice: "M1",
				rate: 8.5,
				speakers: {},
			});
		}
		// English and the styles without it: no clone to prefer
		const en = styleVoice(findStyle("fact-narration") as never, "en");
		expect(en.if_registered).toBeUndefined();
		expect(preferRegistered(en, () => true).voice).toBe("ryan");
		const tips = styleVoice(findStyle("tips") as never);
		expect(preferRegistered(tips, () => true)).toEqual({
			model: "supertonic-3",
			voice: "M1",
			rate: 8.5,
			speakers: {},
		});
	});
});
