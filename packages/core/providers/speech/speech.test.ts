// Speech provider layer: shared estimator (#825), reading dictionary (#829), alignment adapter (#748, #829),
// lead trim (#43), and the narration pipeline over fake local providers (cache, redo from fit #827).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import { ModelCatalog } from "../catalog.ts";
import { ProviderError } from "../provider.ts";
import { ElevenLabsProvider } from "../remote/elevenlabs.ts";
import {
	FAKE_ALIGN_MODEL,
	FAKE_TTS_MODEL,
	FakeAlignProvider,
	FakeTtsProvider,
} from "../test/fake-speech.ts";
import { NAMES_DICTIONARY } from "../test/reading-names.ts";
import { mapWords } from "./align-words.ts";
import { durationUs, parseSilences, trimClip, trimWindow } from "./audio.ts";
import {
	englishWordSyllables,
	estimateLineUs,
	estimateNarrationUs,
	estimateSyllables,
	SPEECH_RULES,
	tempoForRate,
} from "./estimate.ts";
import { alignNarration, synthesizeNarration } from "./pipeline.ts";
import {
	mergeReadings,
	READING_DICTIONARY,
	readingOf,
	readNumber,
	spokenText,
	spokenWords,
} from "./readings.ts";
import type { TextToSpeech } from "./types.ts";
import {
	loadVoiceFx,
	planVoiceFx,
	voiceFxProblems,
	weightExpr,
} from "./voice-fx.ts";

const root = mkdtempSync(join(tmpdir(), "fc-speech."));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
function dir(): string {
	const d = join(root, `w${n++}`);
	mkdirSync(d, { recursive: true });
	return d;
}

async function ffmpeg(args: string[]): Promise<void> {
	const p = Bun.spawn([FFMPEG, "-nostdin", "-y", "-v", "error", ...args], {
		stderr: "pipe",
	});
	if ((await p.exited) !== 0)
		throw new Error(await new Response(p.stderr).text());
}

describe("estimator (#825)", () => {
	test("Hangul syllables, English vowel groups, letter-spelled acronyms", () => {
		expect(estimateSyllables("터미널 한 줄로", "ko")).toBe(6);
		expect(englishWordSyllables("computer")).toBe(3);
		expect(englishWordSyllables("use")).toBe(1);
		expect(englishWordSyllables("ecosystem")).toBe(4);
		expect(englishWordSyllables("table")).toBe(2);
		expect(englishWordSyllables("played")).toBe(1);
		expect(englishWordSyllables("AI")).toBe(2);
		expect(englishWordSyllables("WWW")).toBe(9);
		// the previous counter counted 2 per Latin word; "the computer use ecosystem" is 1+3+1+4 = 9, not 8
		expect(estimateSyllables("the computer use ecosystem", "en")).toBe(9);
		expect(estimateSyllables("AI 에이전트 3개", "ko")).toBe(2 + 4 + 1 + 1);
	});

	test("line, narration and tempo use the same count", () => {
		const text = "오늘은 세 가지를 봅니다";
		const syl = estimateSyllables(text, "ko");
		expect(estimateLineUs(text, "ko", 10)).toBe(Math.round((syl / 10) * 1e6));
		expect(estimateNarrationUs([text, text], "ko", 10)).toBe(
			2 * Math.round((syl / 10) * 1e6) + SPEECH_RULES.gap_us,
		);
		// clips that already read at the target rate need tempo 1
		const lineUs = Math.round((syl / 8) * 1e6);
		const t = tempoForRate([text, text], [lineUs, lineUs], "ko", 8);
		expect(t).toBeCloseTo(
			(8 * (2 * lineUs + SPEECH_RULES.gap_us)) / 1e6 / (2 * syl),
			6,
		);
		expect(() => estimateSyllables("x", "fr")).toThrow("no speech rules");
	});
});

describe("readings (#829, #866)", () => {
	// 5dfc0d4c3 (#1649): separators only change the written form, including before decimals.
	test("grouping a numeral in threes preserves how every Korean unit is spoken", () => {
		const rules = READING_DICTIONARY.numbers.ko;
		if (!rules) throw new Error("Korean number dictionary missing");
		let seed = 2115;
		for (let i = 0; i < 80; i++) {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			const n = seed + 1000;
			const fraction = i % 2 ? `.${i % 10}` : "";
			const units = [
				...rules.units.map((u) => u.unit),
				...(rules.native_counters?.counters ?? []),
			];
			for (const unit of units) {
				const grouped = n.toLocaleString("en-US") + fraction + unit;
				expect(spokenText(grouped, "ko"), grouped).toBe(
					spokenText(String(n) + fraction + unit, "ko"),
				);
			}
		}
	});

	// 8ecea8ecf (#1942): every native pair has the same pronunciation across counters, particles and spacing.
	test("native range readings preserve the surrounding sentence for every declared pair and counter", () => {
		const native = READING_DICTIONARY.numbers.ko?.native_ranges;
		if (!native) throw new Error("native Korean range dictionary missing");
		for (const [pair, phrase] of Object.entries(native.pairs)) {
			for (const counter of native.counters) {
				for (const gap of ["", " ", "  "]) {
					for (const tail of ["", "를", "나"]) {
						const text = `약 ${pair.replace("~", `${gap}~${gap}`)}${gap}${counter}${tail}`;
						expect(spokenText(text, "ko"), text).toBe(
							`약 ${phrase} ${counter}${tail}`,
						);
					}
				}
			}
		}
	});

	// c60c6da60, 2036d5f30, 5dfc0d4c3 (#1649): verified names survive case changes, Korean particles and longer neighbours.
	test("names in Korean narration are pronounced as whole names in mixed text", () => {
		for (const [name, reading] of Object.entries({
			RAG: "래그",
			AutoRAG: "오토래그",
			NIPA: "나이파",
			Qwen: "큐웬",
			NeurIPS: "뉴립스",
		})) {
			for (const spelling of [name, name.toUpperCase(), name.toLowerCase()]) {
				for (const particle of ["는", "를", "와"]) {
					const text = `${spelling + particle} x${spelling} ${spelling}s`;
					expect(spokenText(text, "ko", NAMES_DICTIONARY), text).toBe(
						`${reading + particle} x${spelling} ${spelling}s`,
					);
				}
			}
		}
	});

	test("verified readings replace whole words; avoided ones never do", () => {
		expect(spokenText("Cua Driver and Cuatro", "en")).toBe(
			"Kua Driver and Cuatro",
		);
		expect(readingOf("Cua", "en")).toBe("Kua");
		expect(spokenText("Cua", "ko")).toBe("Cua");
	});

	test("건 and 곳 follow a Sino-Korean number; Anthropic and a report title are read (#1996)", () => {
		expect(spokenText("고객 기업 58곳과 인터뷰 66건", "ko")).toBe(
			"고객 기업 오십팔 곳과 인터뷰 육십육 건",
		);
		expect(
			spokenText(
				"Anthropic이 Working with AI라는 보고서를 냈음",
				"ko",
				NAMES_DICTIONARY,
			),
		).toBe("앤트로픽이 워킹 위드 에이아이라는 보고서를 냈음");
	});

	test("one Korean dictionary: names (the former entries as a fixture), Codex (#1004) and numbers with units", () => {
		const spoken = (text: string, language: string) =>
			spokenText(text, language, NAMES_DICTIONARY);
		expect(spoken("Claude Code와 Codex API 3만원", "ko")).toBe(
			"클로드 코드와 코덱스 에이피아이 삼만원",
		);
		// the previous test_tts.py
		expect(spoken("Claude Code와 AI를 4주 동안 배웁니다.", "ko")).toBe(
			"클로드 코드와 에이아이를 사 주 동안 배웁니다.",
		);
		// PR #1004 test_tts.py: names next to particles; a longer English word is left alone
		expect(spoken("Claude, Codex한테 맡겨 줘.", "ko")).toBe(
			"클로드, 코덱스한테 맡겨 줘.",
		);
		expect(spoken("codex는 되고 Codexes는 그대로.", "ko")).toBe(
			"코덱스는 되고 Codexes는 그대로.",
		);
		// PR #1004 and the previous test_heard_check.py rows
		expect(spoken("Claude와 Codex를 씁니다.", "ko")).toBe(
			"클로드와 코덱스를 씁니다.",
		);
		expect(spoken("ChatGPT와 OpenAI API", "ko")).toBe(
			"챗지피티와 오픈에이아이 에이피아이",
		);
		expect(spoken("HTML과 PDF", "ko")).toBe("에이치티엠엘과 피디에프");
		expect(spoken("macOS와 OS", "ko")).toBe("macOS와 오에스");
		expect(spoken("Claude   Code", "ko")).toBe("클로드 코드");
		// numbers: only before a unit; decimals; % and 퍼센트; big sections
		expect(spoken("70% 할인, 2.5초, 12명", "ko")).toBe(
			"칠십 퍼센트 할인, 이 점 오 초, 열두 명",
		);
		expect(spoken("1위 105억 2970000원", "ko")).toBe(
			"일위 백오억 이백구십칠만원",
		);
		expect(spoken("GPT-5 버전 3", "ko")).toBe("GPT-5 버전 3");
		// thousands separators: proper three-digit groups are one number, lists are not
		expect(spoken("현금 1,500만 원, 스타 6,200개, 12,345,678원", "ko")).toBe(
			"현금 천오백만 원, 스타 육천이백 개, 천이백삼십사만오천육백칠십팔원",
		);
		expect(spoken("1,500.5퍼센트", "ko")).toBe("천오백 점 오 퍼센트");
		expect(spoken("3, 4개와 1,2,3개, 1234,567원", "ko")).toBe(
			"3, 네 개와 1,2,세 개, 1234,오백육십칠원",
		);
		expect(spoken("자세한 건 https://fishcut.dev/docs 참고", "ko")).toBe(
			"자세한 건 링크 참고",
		);
		// English text is not touched by Korean rules
		expect(spoken("Claude Code costs 3만원", "en")).toBe(
			"Claude Code costs 3만원",
		);
	});

	test("a ~ range before a native-numeral counter is read with native numerals (#1942)", () => {
		expect(spokenText("효과가 2~3배 빨라요", "ko")).toBe(
			"효과가 두세 배 빨라요",
		);
		expect(spokenText("1~2명, 3~4개, 5~6번", "ko")).toBe(
			"한두 명, 서너 개, 대여섯 번",
		);
		expect(spokenText("4~5개 6~7명 7~8번 8~9마리", "ko")).toBe(
			"네다섯 개 예닐곱 명 일고여덟 번 여덟아홉 마리",
		);
		// spacing, particles and the other counters of the set
		expect(spokenText("2 ~ 3배를, 1~2시간 뒤, 3~4가지", "ko")).toBe(
			"두세 배를, 한두 시간 뒤, 서너 가지",
		);
		// Sino-Korean units keep the previous reading (only the end number is read)
		expect(spokenText("2~3초와 2~3%", "ko")).toBe("2~삼 초와 2~삼 퍼센트");
		// "개월" and "달러" are other units: the counter rule leaves them to the previous reading
		expect(spokenText("2~3개월과 1~2달러", "ko")).toBe("2~삼 개월과 1~2달러");
		// not a range of two neighbours, longer or decimal numbers, a single number, a bare unit-less range
		expect(spokenText("2~4개", "ko")).toBe("2~네 개");
		expect(spokenText("12~13개와 1.5~2배와 2~3.5배", "ko")).toBe(
			"12~열세 개와 1.5~2배와 2~3.5배",
		);
		expect(spokenText("3배, 3개, 3명", "ko")).toBe("3배, 세 개, 세 명");
		expect(spokenText("2~3 정도", "ko")).toBe("2~3 정도");
		// English text is not touched
		expect(spokenText("2~3배", "en")).toBe("2~3배");
	});

	// #1946: reading-dictionary.md reads 시간, 편, 문제, 개, 명, 가지, 마리, 장, 권 with native numerals up to 스물.
	test("a counter takes native numerals up to 스물 and Sino-Korean numerals above (#1946)", () => {
		for (const [text, spoken] of [
			["4편 중 3편", "네 편 중 세 편"],
			["1시간", "한 시간"],
			["10시간", "열 시간"],
			["13시간", "열세 시간"],
			["24시간", "이십사 시간"],
			["3개", "세 개"],
			["7개씩", "일곱 개씩"],
			["12명", "열두 명"],
			["20명", "스무 명"],
			["21명", "이십일 명"],
			["80명", "팔십 명"],
			["20개", "스무 개"],
			["78개", "칠십팔 개"],
			["56개", "오십육 개"],
			["123개", "백이십삼 개"],
			["3가지", "세 가지"],
			["2마리", "두 마리"],
			["5문제", "다섯 문제"],
			["4장", "네 장"],
			["2권", "두 권"],
			["2시간 30분", "두 시간 삼십 분"],
			["3개를, 3 개가, 3개.", "세 개를, 세 개가, 세 개."],
			["3개입니다", "세 개입니다"],
			["3개임", "세 개임"],
			["4편인데", "네 편인데"],
			["3명이서", "세 명이서"],
			["3시간동안", "세 시간동안"],
			["4편중 3편", "네 편중 세 편"],
		] as const)
			expect(spokenText(text, "ko"), text).toBe(spoken);
	});

	test("every counter reads every number from 1 to 99 without a gap (#1946)", () => {
		const rules = READING_DICTIONARY.numbers.ko;
		const native = rules?.native_counters;
		if (!rules || !native) throw new Error("native counters missing");
		expect(native.numerals).toHaveLength(21);
		expect(new Set(native.numerals.slice(1)).size).toBe(20);
		for (const counter of native.counters)
			for (let n = 1; n <= 99; n++) {
				const text = `${n}${counter}`;
				const spoken = spokenText(text, "ko");
				expect(spoken, text).not.toMatch(/\d|undefined/u);
				expect(spoken.endsWith(` ${counter}`), text).toBe(true);
				// native up to 스물, the Sino-Korean reading above (한 수 안에서 섞지 않는다)
				expect(spoken, text).toBe(
					`${n <= 20 ? native.numerals[n] : readNumber(String(n), rules)} ${counter}`,
				);
			}
	});

	test("a counter keeps the Sino-Korean reading for 0, decimals and numbers with separators (#1946)", () => {
		expect(spokenText("0개", "ko")).toBe("영 개");
		expect(spokenText("1.5시간", "ko")).toBe("일 점 오 시간");
		expect(spokenText("2.5명", "ko")).toBe("이 점 오 명");
		expect(spokenText("1,500개와 6,200명", "ko")).toBe(
			"천오백 개와 육천이백 명",
		);
		expect(spokenText("05개", "ko")).toBe("오 개");
	});

	test("a counter that begins another word, or an ordinal, is not read as a count (#1946)", () => {
		// 개월 and 개국 are other units: the unit rule reads them as before (Sino-Korean)
		expect(spokenText("3개월과 3개국", "ko")).toBe("삼 개월과 삼 개국");
		expect(spokenText("3개월간 3명예", "ko")).toBe("삼 개월간 삼 명예");
		// counters that were not read before stay as written when a word follows
		for (const text of [
			"3편집",
			"3장관",
			"3권한",
			"3시간표",
			"3마리오",
			"2 장점",
		])
			expect(spokenText(text, "ko"), text).toBe(text);
		// "제" makes a number an ordinal: 제3장 is the third chapter, not "three sheets"
		expect(spokenText("제3장과 제12권", "ko")).toBe("제3장과 제12권");
		expect(spokenText("문제3개", "ko")).toBe("문제세 개");
		// an ASCII letter or digit next to the unit means it is not a unit
		expect(spokenText("1대1, 3개a, 3개2", "ko")).toBe("1대1, 3개a, 3개2");
		// 시각 (3시), 배수 (3배) and 대 are not counters of this rule
		expect(spokenText("3시에 3배", "ko")).toBe("3시에 3배");
		expect(spokenText("3대 학회, 20대, 10대", "ko")).toBe(
			"3대 학회, 20대, 10대",
		);
		// a range keeps its pair reading, and Sino-Korean units still read the Sino number
		expect(spokenText("2~3배, 2~3시간, 3~4편", "ko")).toBe(
			"두세 배, 두세 시간, 3~네 편",
		);
		expect(spokenText("3초 3분 3일 3주 3건 3곳 3%", "ko")).toBe(
			"삼 초 삼 분 삼 일 삼 주 삼 건 삼 곳 삼 퍼센트",
		);
		expect(spokenText("3 counts of 10 items", "en")).toBe(
			"3 counts of 10 items",
		);
	});

	test("every particle and ending in the dictionary keeps a counter native (#1946)", () => {
		const native = READING_DICTIONARY.numbers.ko?.native_counters;
		if (!native) throw new Error("native counters missing");
		for (const counter of native.counters)
			for (const tail of native.followed_by)
				expect(spokenText(`3${counter}${tail}`, "ko")).toBe(
					`세 ${counter}${tail}`,
				);
	});

	test("NeurIPS is read as its Korean name (#1946)", () => {
		const spokenNames = (text: string, language: string) =>
			spokenText(text, language, NAMES_DICTIONARY);
		expect(spokenNames("NeurIPS에 4편 중 3편이 채택됐다", "ko")).toBe(
			"뉴립스에 네 편 중 세 편이 채택됐다",
		);
		expect(spokenNames("neurips와 NEURIPS", "ko")).toBe("뉴립스와 뉴립스");
		expect(spokenNames("NeurIPSX", "ko")).toBe("NeurIPSX");
	});

	test("normalization keeps every spoken character when a phrase changes the number of words", () => {
		const dict = {
			...READING_DICTIONARY,
			entries: [
				{
					written: "old name",
					spoken: "𐐀𐐁",
					language: "en",
					status: "ok" as const,
				},
			],
		};
		expect(
			spokenWords(["a", "old", "name", "old", "name", "z"], "en", dict),
		).toEqual(["a", "𐐀", "𐐁", "𐐀", "𐐁", "z"]);
		const words = [
			"Claude",
			"Code와",
			"AutoRAG",
			"Agent",
			"2",
			"~",
			"3",
			"배",
			"30",
			"만원",
			"4",
			"편",
			"중",
			"3편이",
		];
		const squeeze = (text: string) => text.replace(/\s+/gu, "");
		const parts = spokenWords(words, "ko", NAMES_DICTIONARY);
		expect(parts).toHaveLength(words.length);
		expect(squeeze(parts.join(""))).toBe(
			squeeze(spokenText(words.join(" "), "ko", NAMES_DICTIONARY)),
		);
	});
	test("phrase readings keep their original word ids and time spans on both sides of alignment", () => {
		for (const [written, spoken] of [
			[
				["Claude", "Code와"],
				["클로드", "코드와"],
			],
			[
				["AutoRAG", "Agent"],
				["오토래그", "에이전트"],
			],
		] as const) {
			const lines = [
				{ id: "l", words: written.map((text, i) => ({ id: `w${i}`, text })) },
			];
			for (const transcript of [spoken, written]) {
				const heard = transcript.map((text, i) => ({
					text,
					start_us: i * 100000,
					end_us: (i + 1) * 100000,
				}));
				const result = mapWords(lines, heard, {
					language: "ko",
					readings: NAMES_DICTIONARY,
				});
				expect(result.matched_ratio).toBe(1);
				expect(result.words).toEqual(
					heard.map((w, i) => ({
						word_id: `w${i}`,
						start_us: w.start_us,
						end_us: w.end_us,
						matched: true,
					})),
				);
			}
			const grouped = mapWords(
				lines,
				[{ text: spoken.join(" "), start_us: 0, end_us: 200000 }],
				{ language: "ko", readings: NAMES_DICTIONARY },
			);
			expect(grouped.matched_ratio).toBe(1);
			expect(grouped.words.every((w) => w.matched)).toBe(true);
		}
	});

	test("reads the same spelling as a phrase only inside the spoken line", () => {
		for (const tokens of [
			["AutoRAG", "Agent"],
			["2", "~", "3", "배"],
		]) {
			const lines = tokens.map((text, i) => ({
				id: `l${i}`,
				words: [{ text, id: `w${i}` }],
			}));
			const transcript = tokens.map((text, i) => ({
				text,
				start_us: i * 100000,
				end_us: (i + 1) * 100000,
			}));
			expect(
				mapWords(lines, transcript, {
					language: "ko",
					readings: NAMES_DICTIONARY,
				}).matched_ratio,
			).toBe(1);
		}
	});
	test("ASR sentence punctuation preserves same-line phrase readings and separate-line word times", () => {
		for (const lineWords of [
			[["AutoRAG"], ["Agent"]],
			[["AutoRAG", "Agent"]],
			[["AutoRAG", "."], ["Agent"]],
		]) {
			const lines = lineWords.map((tokens, i) => ({
				id: `l${i}`,
				words: tokens.map((text) => ({ id: text, text })),
			}));
			for (const end of ["Agent.", "Agent?”", "Agent。"]) {
				const res = mapWords(
					lines,
					[
						{ text: "…", start_us: 0, end_us: 10000 },
						{ text: "AutoRAG", start_us: 10000, end_us: 400000 },
						{ text: end, start_us: 400000, end_us: 1000000 },
					],
					{ language: "ko", readings: NAMES_DICTIONARY },
				);
				expect(res.matched_ratio).toBe(1);
				expect(res.words.filter((w) => w.word_id !== ".")).toEqual([
					{
						word_id: "AutoRAG",
						start_us: 10000,
						end_us: 400000,
						matched: true,
					},
					{
						word_id: "Agent",
						start_us: 400000,
						end_us: 1000000,
						matched: true,
					},
				]);
			}
		}
	});
	test("a decimal separator is significant when finding an ASR line break", () => {
		const lines = ["1.5", "원"].map((text, i) => ({
			id: `l${i}`,
			words: [{ text, id: `w${i}` }],
		}));
		const heard = ["15", "원."].map((text, i) => ({
			text,
			start_us: i * 100000,
			end_us: (i + 1) * 100000,
		}));
		// The transcript says fifteen won. Treating 15 as the spelling of 1.5 would mark both words matched.
		const res = mapWords(lines, heard, { language: "ko", minMatchedRatio: 0 });
		expect(res.matched_ratio).toBe(1 / 3);
		expect(res.words.map((w) => w.matched)).toEqual([false, true]);
	});
	test("alignment matches heard English or digits against the spoken script", () => {
		const lines = [
			{
				id: "r1",
				words: [
					{ id: "r1.w1", text: "Codex" },
					{ id: "r1.w2", text: "API는" },
					{ id: "r1.w3", text: "3만원" },
				],
			},
		];
		const heard = [
			{ text: "코덱스", start_us: 0, end_us: 400_000 },
			{ text: "API는", start_us: 450_000, end_us: 900_000 },
			{ text: "삼만원", start_us: 950_000, end_us: 1_400_000 },
		];
		const r = mapWords(lines, heard, {
			language: "ko",
			readings: NAMES_DICTIONARY,
		});
		expect(r.matched_ratio).toBe(1);
		expect(r.words.map((w) => w.matched)).toEqual([true, true, true]);
		expect(r.words[2]?.start_us).toBe(950_000);
	});
});

describe("alignment of counters (#1946)", () => {
	const lines = [
		{
			id: "l",
			words: ["NeurIPS에", "4편", "중", "3편이", "채택됐다"].map((text, i) => ({
				id: `w${i}`,
				text,
			})),
		},
	];
	const timed = (texts: string[]) =>
		texts.map((text, i) => ({
			text,
			start_us: i * 100_000,
			end_us: (i + 1) * 100_000,
		}));

	test("the spoken words and the written digits both match a script with counters", () => {
		for (const heard of [
			["뉴립스에", "네", "편", "중", "세", "편이", "채택됐다"],
			["NeurIPS에", "4편", "중", "3편이", "채택됐다"],
		]) {
			const r = mapWords(lines, timed(heard), {
				language: "ko",
				readings: NAMES_DICTIONARY,
			});
			expect(r.matched_ratio, heard.join(" ")).toBe(1);
			expect(r.words.map((w) => w.matched)).toEqual([
				true,
				true,
				true,
				true,
				true,
			]);
		}
	});

	test("a Sino-Korean reading of the count is not the spoken script", () => {
		const r = mapWords(
			lines,
			timed(["뉴립스에", "사", "편", "중", "삼", "편이", "채택됐다"]),
			{ language: "ko", minMatchedRatio: 0 },
		);
		expect(r.matched_ratio).toBeLessThan(1);
	});
});

const LINES = [
	{
		id: "l1",
		text: "터미널 한 줄로",
		words: [
			{ id: "l1.w1", text: "터미널" },
			{ id: "l1.w2", text: "한" },
			{ id: "l1.w3", text: "줄로" },
		],
	},
	{
		id: "l2",
		text: "에이아이 세 개",
		words: [
			{ id: "l2.w1", text: "에이아이" },
			{ id: "l2.w2", text: "세" },
			{ id: "l2.w3", text: "개" },
		],
	},
];

describe("alignment adapter", () => {
	const heard = [
		{ text: "터미널", start_us: 0, end_us: 600_000 },
		{ text: "한", start_us: 650_000, end_us: 800_000 },
		{ text: "줄로", start_us: 820_000, end_us: 1_100_000 },
		{ text: "AI", start_us: 1_200_000, end_us: 1_500_000 },
		{ text: "5개가", start_us: 1_550_000, end_us: 2_000_000 },
	];

	test("maps heard words onto script words; unmatched ones are interpolated and flagged", () => {
		const r = mapWords(LINES, heard, {
			language: "ko",
			readings: NAMES_DICTIONARY,
		});
		expect(r.words.map((w) => w.word_id)).toEqual(
			LINES.flatMap((l) => l.words.map((w) => w.id)),
		);
		const byId = Object.fromEntries(r.words.map((w) => [w.word_id, w]));
		expect(byId["l1.w2"]).toMatchObject({
			start_us: 650_000,
			end_us: 800_000,
			matched: true,
		});
		// heard "AI" goes through the reading dictionary too (#866): 에이아이 matches
		expect(byId["l2.w1"]?.matched).toBe(true);
		// "개" inside "5개가" (read 다섯 개가); the script says 세, so "세" stays unmatched and is interpolated
		expect(byId["l2.w3"]?.matched).toBe(true);
		expect(
			r.flags.filter((f) => f.code === "unmatched").map((f) => f.word_id),
		).toEqual(["l2.w2"]);
		for (let i = 1; i < r.words.length; i++)
			expect(r.words[i]?.start_us).toBeGreaterThanOrEqual(
				r.words[i - 1]?.start_us as number,
			);
	});

	test("#748: a line's first word does not start in leading silence", () => {
		const r = mapWords(LINES, heard, {
			language: "ko",
			silences: [{ start_us: 0, end_us: 300_000 }],
			lineOnsets: { l1: 310_000, l2: 1_250_000 },
		});
		const byId = Object.fromEntries(r.words.map((w) => [w.word_id, w]));
		expect(byId["l1.w1"]?.start_us).toBe(310_000);
		expect(byId["l2.w1"]?.start_us).toBe(1_250_000);
		expect(r.flags.map((f) => f.code)).toContain("start_moved_out_of_silence");
		expect(r.flags.map((f) => f.code)).toContain("start_moved_to_line_onset");
	});

	test("a line onset at or after the recognized first word's end cannot resolve its timing", () => {
		for (const onset of [300000, 400000]) {
			expect(() =>
				mapWords(
					[{ id: "l", words: [{ id: "w", text: "hello" }] }],
					[{ text: "hello", start_us: 0, end_us: 300000 }],
					{ language: "en", lineOnsets: { l: onset } },
				),
			).toThrow(expect.objectContaining({ code: "timing_unresolved" }));
		}
	});

	test("recovers only an early recognition prefix using the measured onset and flags the interpolated word", () => {
		const tokens = ["hi", "all", "now"];
		const lines = [
			{ id: "l", words: tokens.map((text, i) => ({ id: `w${i}`, text })) },
		];
		const transcript = tokens.map((text, i) => ({
			text,
			start_us: i * 100000,
			end_us: (i + 1) * 100000,
		}));
		const r = mapWords(lines, transcript, {
			language: "en",
			lineOnsets: { l: 100000 },
		});
		expect(r.words.map((w) => [w.start_us, w.end_us])).toEqual([
			[100000, 140000],
			[140000, 200000],
			[200000, 300000],
		]);
		expect(r.flags.map((f) => [f.word_id, f.code])).toEqual([
			["w0", "timing_interpolated"],
			["w1", "timing_interpolated"],
		]);
	});
	test("#829: a long pause inside one script word is flagged", () => {
		const lines = [
			{
				id: "c",
				words: [
					{ id: "c.w1", text: "Kua" },
					{ id: "c.w2", text: "Driver" },
				],
			},
		];
		const r = mapWords(
			lines,
			[
				{ text: "Ku", start_us: 0, end_us: 200_000 },
				{ text: "a", start_us: 660_000, end_us: 800_000 },
				{ text: "Driver", start_us: 1_070_000, end_us: 1_500_000 },
			],
			{ language: "en" },
		);
		expect(r.flags).toEqual([
			expect.objectContaining({ word_id: "c.w1", code: "long_pause_in_word" }),
		]);
	});

	test("too little heard fails as timing_unresolved", () => {
		expect(() =>
			mapWords(LINES, [{ text: "전혀다른말", start_us: 0, end_us: 1 }], {
				language: "ko",
			}),
		).toThrow(ProviderError);
	});
});

describe("lead trim (#43)", () => {
	test("window keeps a pre-roll before the onset and the tail keep", () => {
		const w = trimWindow(
			[{ start_us: 0, end_us: 400_000 }],
			[{ start_us: 1_500_000, end_us: 2_000_000 }],
			2_000_000,
		);
		expect(w).toEqual({
			from_us: 400_000 - SPEECH_RULES.lead_trim.keep_us,
			to_us: 1_500_000 + SPEECH_RULES.tail_trim.keep_us,
			onset_us: 400_000,
		});
		expect(
			parseSilences(
				"silence_start: 0\nsilence_end: 0.25 | d\nsilence_start: 1.5\n",
				2e6,
			),
		).toEqual([
			{ start_us: 0, end_us: 250_000 },
			{ start_us: 1_500_000, end_us: 2_000_000 },
		]);
	});

	test("a weak first sound survives and a start blip does not stop the trim", async () => {
		const d = dir();
		// 10 ms blip at -30 dBFS, silence to 0.5 s, 80 ms weak sound at -46 dBFS, 1 s tone, 0.3 s silence
		const src = join(d, "clip.wav");
		await ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"aevalsrc='if(lt(t,0.01),0.03*sin(2*PI*900*t),if(between(t,0.5,0.58),0.005*sin(2*PI*300*t),if(between(t,0.58,1.58),0.3*sin(2*PI*440*t),0)))':s=24000:d=1.88",
			"-c:a",
			"pcm_s16le",
			src,
		]);
		const t = await trimClip(src, join(d, "out.wav"));
		// onset at the weak sound (the previous -40 dB start trim would have started at the tone, 0.58 s)
		expect(t.window.onset_us).toBeGreaterThan(450_000);
		expect(t.window.onset_us).toBeLessThan(520_000);
		expect(t.window.from_us).toBe(
			t.window.onset_us - SPEECH_RULES.lead_trim.keep_us,
		);
		expect(t.duration_us).toBeLessThan(1_700_000);
	});
});

describe("narration pipeline over fake local providers", () => {
	const catalog = new ModelCatalog([FAKE_TTS_MODEL, FAKE_ALIGN_MODEL]);
	const tts = new FakeTtsProvider();
	const model = catalog.get("fake-tts-model");
	const cache = join(root, "cache");
	if (!model) throw new Error("fake model missing");

	// #79, 34b2fdb0d: changing the voice must regenerate all spoken lines. A cached clip for another voice cannot fill a fit-only request.
	test("switching among voices regenerates exactly the missing voice and line combinations", async () => {
		const cacheDir = dir();
		const provider = new FakeTtsProvider();
		const seen = new Set<string>();
		for (const voiceName of ["one", "two", "one", "three", "two"]) {
			const opts = {
				providerId: provider.id,
				tts: provider,
				model,
				voice: { mode: "preset" as const, name: voiceName },
				language: "ko",
				rate: 8,
				lines: [
					{ id: "first", text: "하나 둘" },
					{ id: "last", text: "다른 줄" },
				],
				cacheDir,
				out: join(dir(), "generated.wav"),
			};
			const known = seen.has(voiceName);
			const calls = provider.calls;
			if (!known) {
				await expect(
					synthesizeNarration({ ...opts, from: "fit" }, { workDir: dir() }),
				).rejects.toMatchObject({ code: "cache_miss" });
				expect(provider.calls).toBe(calls);
			}
			const result = await synthesizeNarration(opts, { workDir: dir() });
			expect(result.lines.map((line) => line.cached)).toEqual([known, known]);
			expect(result.synthesized).toBe(known ? 0 : 2);
			expect(provider.calls - calls).toBe(known ? 0 : 1);
			seen.add(voiceName);
		}
	}, 30_000);

	test("synthesize, cache, fit to the rate, then redo from fit without synthesis (#827)", async () => {
		const out = join(dir(), "narration.wav");
		const base = {
			providerId: tts.id,
			tts,
			model,
			voice: { mode: "preset" as const, name: "x" },
			language: "ko",
			lines: LINES,
			cacheDir: cache,
		};
		const seen: number[] = [];
		const a = await synthesizeNarration(
			{ ...base, rate: 8, out },
			{ workDir: dir(), progress: (f) => seen.push(f) },
		);
		expect(existsSync(out)).toBe(true);
		expect(a.synthesized).toBe(2);
		expect(a.lines.map((l) => l.line_id)).toEqual(["l1", "l2"]);
		expect(a.lines[0]?.onset_us).toBeGreaterThan(
			a.lines[0]?.start_us as number,
		);
		expect(a.lines[1]?.start_us).toBeGreaterThan(a.lines[0]?.end_us as number);
		expect(Math.abs(a.duration_us - (await durationUs(out)))).toBeLessThan(
			1000,
		);
		expect(seen.at(-1)).toBe(1);
		// #825: the measured rate (shared counter) lands on the requested one except for the kept pre/post-roll
		expect(a.rate).toBeGreaterThan(6);
		expect(a.rate).toBeLessThan(8.5);

		const calls = tts.calls;
		const b = await synthesizeNarration(
			{ ...base, rate: 10, out: join(dir(), "n2.wav"), from: "fit" },
			{ workDir: dir() },
		);
		expect(tts.calls).toBe(calls);
		expect(b.synthesized).toBe(0);
		expect(b.tempo).toBeGreaterThan(a.tempo);
		expect(b.duration_us).toBeLessThan(a.duration_us);

		const miss = await synthesizeNarration(
			{
				...base,
				rate: 8,
				out: join(dir(), "n3.wav"),
				from: "fit",
				lines: [{ id: "x", text: "새 줄" }],
			},
			{ workDir: dir() },
		).catch((e) => e);
		expect(miss.code).toBe("cache_miss");

		// alignment over the same audio: first words start at the measured line onsets (#748)
		const al = await alignNarration(
			{
				aligner: new FakeAlignProvider(),
				model: catalog.get("fake-align-model") as NonNullable<
					ReturnType<typeof catalog.get>
				>,
				audio: out,
				language: "ko",
				lines: LINES,
				lineOnsets: Object.fromEntries(
					a.lines.map((l) => [l.line_id, l.onset_us]),
				),
			},
			{ workDir: dir() },
		);
		expect(al.words).toHaveLength(6);
		expect(al.words[0]?.start_us).toBeGreaterThanOrEqual(
			a.lines[0]?.onset_us as number,
		);
		expect(
			al.flags.some(
				(f) => f.word_id === "l1.w1" && f.code.startsWith("start_moved"),
			),
		).toBe(true);
	});

	test("a reading a person sets is spoken, and only the line it changes is synthesized again (#2168)", async () => {
		const lines = [
			{ id: "r1", text: "API 2~3배 빨라요" },
			{ id: "r2", text: "GPU 24시간을 돌려요" },
		];
		const base = {
			providerId: tts.id,
			tts,
			model,
			voice: { mode: "preset" as const, name: "x" },
			language: "ko",
			rate: 8,
			lines,
			cacheDir: join(dir(), "readings-cache"),
		};
		const first = await synthesizeNarration(
			{ ...base, out: join(dir(), "r1.wav") },
			{ workDir: dir() },
		);
		expect(first.synthesized).toBe(2);
		const calls = tts.calls;
		// the project reads 24시간 as 하루: line r2's spoken text changes, line r1's does not
		const readings = mergeReadings("ko", {
			project: [{ written: "24시간", spoken: "하루" }],
		});
		expect(spokenText(lines[1]?.text ?? "", "ko", readings)).not.toBe(
			spokenText(lines[1]?.text ?? "", "ko"),
		);
		const second = await synthesizeNarration(
			{ ...base, readings, out: join(dir(), "r2.wav") },
			{ workDir: dir() },
		);
		expect(second.synthesized).toBe(1);
		expect(second.lines.map((l) => l.cached)).toEqual([true, false]);
		expect(tts.calls).toBe(calls + 1);
		// the same readings again: nothing is synthesized
		const third = await synthesizeNarration(
			{ ...base, readings, out: join(dir(), "r3.wav") },
			{ workDir: dir() },
		);
		expect(third.synthesized).toBe(0);
		// back to the plain dictionary: the first clips are still there
		const fourth = await synthesizeNarration(
			{ ...base, out: join(dir(), "r4.wav") },
			{ workDir: dir() },
		);
		expect(fourth.synthesized).toBe(0);
	});

	test("a name the former dictionary read is the same clip as the video's own reading of it (#2193)", async () => {
		const lines = [{ id: "n1", text: "Claude Code와 Codex API 3만원" }];
		const base = {
			providerId: tts.id,
			tts,
			model,
			voice: { mode: "preset" as const, name: "x" },
			language: "ko",
			rate: 8,
			lines,
			cacheDir: join(dir(), "names-cache"),
		};
		// before #2193 the names came from readings.json (the fixture holds those entries)
		const before = await synthesizeNarration(
			{ ...base, readings: NAMES_DICTIONARY, out: join(dir(), "n1.wav") },
			{ workDir: dir() },
		);
		expect(before.synthesized).toBe(1);
		const calls = tts.calls;
		// now the video holds the same Korean: the spoken text is the same, so the clip key is the same and nothing is made again
		const readings = mergeReadings("ko", {
			project: [
				{ written: "Claude Code", spoken: "클로드 코드" },
				{ written: "Codex", spoken: "코덱스" },
				{ written: "API", spoken: "에이피아이" },
			],
		});
		const text = lines[0]?.text ?? "";
		expect(spokenText(text, "ko", readings)).toBe(
			spokenText(text, "ko", NAMES_DICTIONARY),
		);
		const after = await synthesizeNarration(
			{ ...base, readings, out: join(dir(), "n2.wav") },
			{ workDir: dir() },
		);
		expect(after.synthesized).toBe(0);
		expect(after.lines.map((l) => l.cached)).toEqual([true]);
		expect(tts.calls).toBe(calls);
		// readings.json alone no longer reads the names (the job refuses them first, `reading_missing`); the capital
		// abbreviation API it spells by its letters, as the former entry did
		expect(spokenText(text, "ko")).toBe(
			"Claude Code와 Codex 에이피아이 삼만원",
		);
	});

	test("a repeated line is synthesized once and a failed paid batch retains completed clips on retry", async () => {
		const calls: string[] = [];
		let refuseLast = true;
		const pcm = new Int16Array(12000);
		for (let i = 0; i < pcm.length; i++)
			pcm[i] = Math.round(12000 * Math.sin(i / 6));
		const remote = new ElevenLabsProvider({
			keys: () => "fixture",
			baseUrl: "http://127.0.0.1",
			fetch: (async (_input, init) => {
				const { text } = JSON.parse(String(init?.body));
				calls.push(text);
				return text === "finish" && refuseLast
					? new Response(null, { status: 400 })
					: new Response(pcm.buffer);
			}) as typeof fetch,
		});
		const options = {
			providerId: remote.id,
			tts: remote,
			model: { ...model, params: { api_model: "test" } },
			voice: { mode: "preset" as const, name: "speaker" },
			language: "en",
			rate: 6,
			lines: [
				{ id: "a", text: "again" },
				{ id: "b", text: "again" },
				{ id: "c", text: "finish" },
			],
			cacheDir: dir(),
			out: join(dir(), "speech.wav"),
		};
		const context = () => ({ workDir: dir(), allowPaid: true });
		await expect(
			synthesizeNarration(options, context()),
		).rejects.toBeInstanceOf(ProviderError);
		expect(calls).toEqual(["again", "finish"]);
		refuseLast = false;
		const result = await synthesizeNarration(options, context());
		expect(calls).toEqual(["again", "finish", "finish"]);
		expect(result.synthesized).toBe(1);
		expect(result.lines.map((l) => [l.line_id, l.cached])).toEqual([
			["a", true],
			["b", true],
			["c", false],
		]);
	});

	test("two lines with one cold cache key are synthesized once and both keep their spans", async () => {
		const requests: string[][] = [];
		const recording: TextToSpeech = {
			synthesize(req, ctx) {
				requests.push(req.lines.map((line) => line.text));
				return tts.synthesize(req, ctx);
			},
		};
		const result = await synthesizeNarration(
			{
				providerId: tts.id,
				tts: recording,
				model,
				voice: { mode: "preset", name: "x" },
				language: "ko",
				rate: 8,
				lines: [
					{ id: "a", text: "안녕" },
					{ id: "b", text: "안녕" },
				],
				cacheDir: dir(),
				out: join(dir(), "repeat.wav"),
			},
			{ workDir: dir() },
		);
		expect(requests).toEqual([["안녕"]]);
		expect(result.synthesized).toBe(1);
		expect(result.lines.map((l) => [l.line_id, l.cached])).toEqual([
			["a", false],
			["b", true],
		]);
		expect(result.lines[1]?.start_us).toBeGreaterThan(
			result.lines[0]?.end_us as number,
		);
	});

	test("a line's speaker picks its voice; same text, other speaker = other clip (#866)", async () => {
		const calls: { voice: string | undefined; lines: number }[] = [];
		const recording = (): TextToSpeech => ({
			synthesize: (req, ctx) => {
				calls.push({ voice: req.voice.name, lines: req.lines.length });
				return tts.synthesize(req, ctx);
			},
		});
		const narrator = recording();
		const setup = (voice: string, t: TextToSpeech) => ({
			providerId: tts.id,
			tts: t,
			model,
			voice: { mode: "preset" as const, name: voice },
		});
		const r = await synthesizeNarration(
			{
				...setup("x", narrator),
				speakers: { clawd: setup("y", recording()) },
				language: "ko",
				rate: 8,
				lines: [
					{ id: "s1", text: "화자 시험 한 줄" },
					{ id: "s2", text: "화자 시험 한 줄", speaker: "clawd" },
					{ id: "s3", text: "화자 시험 두 줄", speaker: "aiden" },
				],
				cacheDir: join(root, "speaker-cache"),
				out: join(dir(), "speakers.wav"),
			},
			{ workDir: dir() },
		);
		expect(r.synthesized).toBe(3);
		// one provider call per voice setup; an unlisted speaker speaks with the narration voice
		expect(calls).toEqual([
			{ voice: "x", lines: 2 },
			{ voice: "y", lines: 1 },
		]);
		expect(r.lines.map((l) => [l.line_id, l.voice.name, l.speaker])).toEqual([
			["s1", "x", undefined],
			["s2", "y", "clawd"],
			["s3", "x", "aiden"],
		]);
	});

	test("voice effects run on the joined narration; raw clips stay dry (#866)", async () => {
		const base = {
			providerId: tts.id,
			tts,
			model,
			voice: { mode: "preset" as const, name: "x" },
			language: "ko",
			rate: 8,
			lines: LINES,
			cacheDir: cache,
		};
		const dry = await synthesizeNarration(
			{ ...base, out: join(dir(), "dry.wav") },
			{ workDir: dir() },
		);
		const calls = tts.calls;
		const wet = await synthesizeNarration(
			{
				...base,
				fx: { lines: { l2: "megaphone+room" } },
				out: join(dir(), "wet.wav"),
			},
			{ workDir: dir() },
		);
		expect(tts.calls).toBe(calls); // the effect did not re-synthesize
		expect(wet.synthesized).toBe(0);
		expect(wet.fx?.regions.map((r) => [r.preset, r.lines])).toEqual([
			["megaphone+room", ["l2"]],
		]);
		expect(wet.fx?.regions[0]?.start_us).toBeGreaterThan(
			wet.lines[0]?.end_us as number,
		);
		expect(Math.abs(wet.duration_us - dry.duration_us)).toBeLessThan(1000);
		expect(wet.sha256).not.toBe(dry.sha256);
		expect(wet.sample_rate).toBe(48000);
		expect(wet.channels).toBe(1);
	});

	test("a failing provider run surfaces as provider_failed", async () => {
		const e = await synthesizeNarration(
			{
				providerId: tts.id,
				tts,
				model,
				voice: { mode: "preset", name: "x" },
				language: "ko",
				rate: 8,
				lines: [{ id: "f", text: "FAIL7 이 줄" }],
				cacheDir: cache,
				out: join(dir(), "f.wav"),
			},
			{ workDir: dir() },
		).catch((err) => err);
		expect(e.code).toBe("provider_failed");
		expect(e.message).toContain("fake tts refuses");
	});
});

describe("voice effect presets (#866)", () => {
	test("the shipped presets load; configs are checked like the previous implementation", () => {
		const catalog = loadVoiceFx();
		expect(Object.keys(catalog).sort()).toEqual(["megaphone", "radio", "room"]);
		expect(voiceFxProblems({ preset: "radio" }, ["l1"])).toEqual([]);
		expect(
			voiceFxProblems({ lines: { l1: "none", l2: "megaphone+room" } }, [
				"l1",
				"l2",
			]),
		).toEqual([]);
		expect(voiceFxProblems({ preset: "radios" }).join()).toContain(
			"is not a voice effect",
		);
		expect(voiceFxProblems({ preset: "room+room" }).join()).toContain(
			"is not a voice effect",
		);
		expect(
			voiceFxProblems({ lines: { l9: "radio" } }, ["l1"]).join(),
		).toContain('line "l9"');
		expect(voiceFxProblems({ mix: 1 }).join()).toContain("unknown keys mix");
	});

	test("regions: lines own the pause halves; same neighbours merge; none stays dry", () => {
		const lines = [
			{ id: "a", start_us: 0, end_us: 1_000_000 },
			{ id: "b", start_us: 1_200_000, end_us: 2_000_000 },
			{ id: "c", start_us: 2_100_000, end_us: 3_000_000 },
		];
		const r = planVoiceFx(
			{ preset: "radio", lines: { c: "none" } },
			lines,
			3_200_000,
		);
		expect(r).toHaveLength(1);
		expect(r[0]).toMatchObject({
			preset: "radio",
			start_s: 0,
			lines: ["a", "b"],
		});
		expect(r[0]?.end_s).toBeCloseTo(2.05, 6);
		expect(planVoiceFx(undefined, lines, 3_200_000)).toEqual([]);
		expect(weightExpr(r, 3.2)).toBe("clip((2.05-t)/0.03+0.5,0,1)");
	});
});
