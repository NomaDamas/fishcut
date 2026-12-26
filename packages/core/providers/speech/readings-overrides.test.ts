// A person's readings over the dictionary and the spans the editor annotates (#2168).
import { describe, expect, test } from "bun:test";
import { NAMES_DICTIONARY } from "../test/reading-names.ts";
import {
	checkReadingOverrides,
	mergeReadings,
	READING_DICTIONARY,
	readingLayerOf,
	readingSpans,
	spokenText,
} from "./readings.ts";

/** The text as the spans read it: each stretch replaced by its spoken form. */
function applySpans(text: string, language: string, dict = READING_DICTIONARY) {
	let out = "";
	let at = 0;
	for (const s of readingSpans(text, language, dict)) {
		out += text.slice(at, s.start) + s.spoken;
		at = s.end;
	}
	return out + text.slice(at);
}

describe("readingSpans: where a text is read differently (#2168)", () => {
	test("names the stretches that differ, with the spoken form the synthesis uses", () => {
		const spans = readingSpans("API 2~3배 빨라요", "ko", NAMES_DICTIONARY);
		expect(spans.map((s) => [s.written, s.spoken])).toEqual([
			["API", "에이피아이"],
			["2~3배", "두세 배"],
		]);
		const gpu = readingSpans("GPU 24시간을 돌려요", "ko");
		expect(gpu.find((s) => s.written === "24시간")?.spoken).toBe("이십사 시간");
		// the particle stays out of the stretch
		expect(gpu.some((s) => s.written.includes("을"))).toBe(false);
	});

	test("a text with nothing to read differently has no spans", () => {
		expect(readingSpans("안녕하세요 여러분", "ko")).toEqual([]);
	});

	test("the spans give spokenText exactly (readings.json, and with the former name entries as a fixture)", () => {
		const parts = [
			"API",
			"GPU",
			"Claude Code",
			"Codex를",
			"2~3배",
			"24시간",
			"3개",
			"20명",
			"99%",
			"https://fishcut.dev/a",
			"안녕",
			"제3장",
			"1,500원",
			"2.5배",
			"3개월",
			"abc",
		];
		// every pair and triple of parts, joined by each glue: a fixed, repeatable sweep
		let n = 0;
		for (const dict of [READING_DICTIONARY, NAMES_DICTIONARY])
			for (const glue of [" ", "  ", ", "])
				for (const a of parts)
					for (const b of parts)
						for (const c of ["", parts[(n++ * 7) % parts.length] as string]) {
							const text = [a, b, c].filter(Boolean).join(glue);
							for (const lang of ["ko", "en"])
								expect(applySpans(text, lang, dict), text).toBe(
									spokenText(text, lang, dict),
								);
						}
	});
});

describe("mergeReadings: a person's readings win (#2168)", () => {
	const lang = "ko";
	test("a project reading changes the spoken text and a lower layer's entry is shadowed", () => {
		// a lower layer reads Codex as 코덱스 (the former entry, as a fixture)
		expect(spokenText("Codex를 써요", lang, NAMES_DICTIONARY)).toContain(
			"코덱스",
		);
		const dict = mergeReadings(
			lang,
			{ project: [{ written: "codex", spoken: "코드엑스" }] },
			NAMES_DICTIONARY,
		);
		expect(spokenText("Codex를 써요", lang, dict)).toBe("코드엑스를 써요");
		expect(
			dict.entries.filter(
				(r) =>
					r.written.toLowerCase() === "codex" &&
					r.language === lang &&
					r.status === "ok",
			).length,
		).toBe(1);
	});

	test("the project beats the user's dictionary", () => {
		const dict = mergeReadings(lang, {
			user: [{ written: "Foo", spoken: "푸" }],
			project: [{ written: "foo", spoken: "포" }],
		});
		expect(spokenText("Foo 좋아", lang, dict)).toBe("포 좋아");
		expect(
			readingLayerOf("Foo", lang, {
				user: [{ written: "Foo", spoken: "푸" }],
				project: [{ written: "foo", spoken: "포" }],
			}),
		).toBe("project");
	});

	test("an override of a number stretch applies before a particle (2~3배, 24시간을)", () => {
		const dict = mergeReadings(lang, {
			project: [
				{ written: "2~3배", spoken: "이삼 배" },
				{ written: "24시간", spoken: "하루" },
			],
		});
		expect(spokenText("API 2~3배 빨라요", lang, dict)).toBe(
			`${spokenText("API", lang)} 이삼 배 빨라요`,
		);
		expect(spokenText("GPU 24시간을 돌려요", lang, dict)).toContain(
			"하루을 돌려요",
		);
		// the annotation follows the override
		const spans = readingSpans("GPU 24시간을 돌려요", lang, dict);
		expect(spans.find((s) => s.written === "24시간")?.spoken).toBe("하루");
	});

	test("an override changes only its language's entries and leaves the base dictionary alone", () => {
		const before = READING_DICTIONARY.entries.length;
		mergeReadings("en", { user: [{ written: "Cua", spoken: "Cuah" }] });
		expect(READING_DICTIONARY.entries.length).toBe(before);
		expect(mergeReadings("ko", {})).toBe(READING_DICTIONARY);
		expect(
			spokenText(
				"Cua",
				"ko",
				mergeReadings("en", { user: [{ written: "Cua", spoken: "Cuah" }] }),
			),
		).toBe(spokenText("Cua", "ko"));
	});

	test("the spans give spokenText exactly with overrides", () => {
		const dict = mergeReadings("ko", {
			user: [{ written: "GPU", spoken: "지피유" }],
			project: [{ written: "24시간", spoken: "하루" }],
		});
		for (const text of [
			"GPU 24시간을 돌려요",
			"API 2~3배 GPU 24시간",
			"Claude Code로 GPU를",
		])
			expect(applySpans(text, "ko", dict)).toBe(spokenText(text, "ko", dict));
	});
});

describe("checkReadingOverrides", () => {
	test("accepts a list of written and spoken, trims, and refuses a repeat or a stray key", () => {
		expect(
			checkReadingOverrides([{ written: " GPU ", spoken: "지피유" }], "r"),
		).toEqual({
			ok: true,
			list: [{ written: "GPU", spoken: "지피유" }],
		});
		expect(
			checkReadingOverrides(
				[
					{ written: "a", spoken: "에이" },
					{ written: "A", spoken: "에" },
				],
				"r",
			).ok,
		).toBe(false);
		expect(
			checkReadingOverrides([{ written: "a", spoken: "에이", x: 1 }], "r").ok,
		).toBe(false);
		expect(
			checkReadingOverrides([{ written: "", spoken: "에이" }], "r").ok,
		).toBe(false);
		expect(checkReadingOverrides({}, "r").ok).toBe(false);
	});
});
