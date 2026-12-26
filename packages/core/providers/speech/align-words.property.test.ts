import { expect, test } from "bun:test";
import { NAMES_DICTIONARY } from "../test/reading-names.ts";
import { mapWords } from "./align-words.ts";

// V1 TTS regressions cb13595f7 (#548) and 13d5a55df (#554). Word splitting by the
// transcriber must not change a script word's timing on the same spoken character clock.
test("script times survive merged or split readings of digits and English and stay inside the heard line", () => {
	const words = [
		{ id: "w1", text: "API" },
		{ id: "w2", text: "입력" },
		{ id: "w3", text: "3만원" },
	];
	const readings = ["에이피아이", "입력", "삼만원"];
	const letters = [...readings.join("")];
	for (let chunkSize = 1; chunkSize <= letters.length; chunkSize++) {
		for (const duration of [301, 7_121, 55_547]) {
			const start = 9_999;
			const heard = [];
			for (let i = 0; i < letters.length; i += chunkSize) {
				const chunk = letters.slice(i, i + chunkSize);
				heard.push({
					text: chunk.join(""),
					start_us: start + i * duration,
					end_us: start + (i + chunk.length) * duration,
				});
			}
			const aligned = mapWords([{ id: "line", words }], heard, {
				language: "ko",
				readings: NAMES_DICTIONARY,
			});
			let at = start;
			for (const [index, reading] of readings.entries()) {
				const word = aligned.words[index];
				const end = at + [...reading].length * duration;
				expect(
					word,
					JSON.stringify({ chunkSize, duration, index }),
				).toMatchObject({
					word_id: words[index]?.id,
					matched: true,
					start_us: at,
					end_us: end,
				});
				at = end;
			}
			expect(at).toBe(start + letters.length * duration);
		}
	}
});

// 383e08390: Korean amounts written in groups or as a full number should follow the same heard amount.
test("Korean currency spellings cover the same spoken amount and preserve each written word's boundaries", () => {
	for (const [coefficient, high] of [
		[2, "이만"],
		[3, "삼만"],
		[2_000, "이천만"],
	] as const) {
		for (const [remainder, low] of [
			[0, "원"],
			[4_000, "사천원"],
			[5_000, "오천원"],
		] as const) {
			const amount = coefficient * 10_000 + remainder;
			const writtenHigh = coefficient.toLocaleString("en-US");
			const forms = [
				[`${amount}원`],
				[`${amount.toLocaleString("en-US")}원`],
				remainder === 0
					? [`${writtenHigh}만원`]
					: [`${writtenHigh}만`, `${remainder.toLocaleString("en-US")}원`],
			];
			const heard = [
				{ text: high, start_us: 100_000, end_us: 270_000 },
				{ text: low, start_us: 270_000, end_us: 620_000 },
			];
			for (const form of forms) {
				const words = form.map((text, i) => ({ id: `w${i}`, text }));
				const result = mapWords([{ id: "line", words }], heard, {
					language: "ko",
				});
				const expected =
					form.length === 1
						? [
								{
									word_id: "w0",
									start_us: 100_000,
									end_us: 620_000,
									matched: true,
								},
							]
						: heard.map(({ start_us, end_us }, i) => ({
								word_id: `w${i}`,
								start_us,
								end_us,
								matched: true,
							}));
				expect(result.matched_ratio, form.join(" ")).toBe(1);
				expect(result.words, form.join(" ")).toEqual(expected);
			}
		}
	}
});
