// Latin-letter words with no reading (#2193): the script keeps a name's original spelling, so a Korean line reaches the
// voice model with "Strategy" unless the video gave it a reading. `unreadWords` names those words before synthesis.
import { describe, expect, test } from "bun:test";
import { NAMES_DICTIONARY } from "../test/reading-names.ts";
import {
	mergeReadings,
	READING_DICTIONARY,
	readingSpans,
	spokenText,
	spokenWords,
	summarizeUnread,
	unreadWords,
} from "./readings.ts";

const written = (text: string, dict = READING_DICTIONARY, lang = "ko") =>
	unreadWords(text, lang, dict).map((w) => w.written);

describe("unreadWords (#2193)", () => {
	test("a name with no reading is named, with its place in the text", () => {
		const text = "Strategy의 Michael Saylor는 CoinDesk에서";
		expect(written(text)).toEqual(["Strategy", "Michael Saylor", "CoinDesk"]);
		for (const w of unreadWords(text, "ko"))
			expect(text.slice(w.start, w.end)).toBe(w.written);
	});

	test("a reading covers the name, a particle after it included", () => {
		const dict = mergeReadings("ko", {
			project: [
				{ written: "Strategy", spoken: "스트래티지" },
				{ written: "Michael Saylor", spoken: "마이클 세일러" },
			],
		});
		expect(written("Strategy의 Michael Saylor는 CoinDesk에서", dict)).toEqual([
			"CoinDesk",
		]);
		// the user's dictionary covers it too, and a layer's reading wins nothing here: any reading is a reading
		const user = mergeReadings("ko", {
			user: [{ written: "CoinDesk", spoken: "코인데스크" }],
		});
		expect(written("CoinDesk에서", user)).toEqual([]);
	});

	test("a reading of one word leaves its neighbours: AI-powered, Claude Code", () => {
		const ai = mergeReadings("ko", {
			project: [{ written: "AI", spoken: "에이아이" }],
		});
		expect(written("AI-powered 서비스", ai)).toEqual(["powered"]);
		const claude = mergeReadings("ko", {
			project: [{ written: "Claude", spoken: "클로드" }],
		});
		expect(written("Claude Code로", claude)).toEqual(["Code"]);
	});

	test("a word the voice may say as it is has its own text as the reading", () => {
		expect(written("Strategy를 써요")).toEqual(["Strategy"]);
		const kept = mergeReadings("ko", {
			project: [{ written: "Strategy", spoken: "Strategy" }],
		});
		expect(written("Strategy를 써요", kept)).toEqual([]);
		// the spoken text is unchanged: the voice model is given it as written
		expect(spokenText("Strategy를 써요", "ko", kept)).toBe("Strategy를 써요");
		// a capital abbreviation is spelled by its letters unless it has its own identity reading
		expect(spokenText("GPU를 써요", "ko")).toBe("지피유를 써요");
		const gpu = mergeReadings("ko", {
			project: [{ written: "GPU", spoken: "GPU" }],
		});
		expect(written("GPU를 써요", gpu)).toEqual([]);
		expect(spokenText("GPU를 써요", "ko", gpu)).toBe("GPU를 써요");
	});

	test("numbers with units, links and Korean text are not words", () => {
		expect(
			written("24시간을 70% 2~3배 https://fishcut.dev/docs 참고, 3만원, 12명"),
		).toEqual([]);
		expect(written("안녕하세요 여러분")).toEqual([]);
	});

	test("a number and its letters are one word; a lone number is none", () => {
		expect(written("4K와 GPT-5.6, H100과 3D, 3fps 10dB")).toEqual([
			"4K",
			"GPT-5.6",
			"H100",
			"3D",
			"3fps",
			"10dB",
		]);
		expect(written("버전 3.5와 2026년")).toEqual([]);
	});

	test("a decimal or thousands number in front stays with its letters, and a version stays with its name", () => {
		expect(written("0.5ms, 1,500Hz, 4.5fps")).toEqual([
			"0.5ms",
			"1,500Hz",
			"4.5fps",
		]);
		expect(written("Qwen3.5와 v1.2beta, Claude-3.5-Sonnet")).toEqual([
			"Qwen3.5",
			"v1.2beta",
			"Claude-3.5-Sonnet",
		]);
		// a reading of the whole word covers it, and what it says is what the voice model is given
		const dict = mergeReadings("ko", {
			project: [{ written: "0.5ms", spoken: "영 점 오 밀리초" }],
		});
		expect(written("0.5ms와 4.5fps", dict)).toEqual(["4.5fps"]);
		expect(spokenText("총 0.5ms를 쓴다", "ko", dict)).toBe(
			"총 영 점 오 밀리초를 쓴다",
		);
		expect(unreadWords("총 0.5ms", "ko", READING_DICTIONARY)[0]).toMatchObject({
			start: 2,
			end: 7,
			written: "0.5ms",
		});
	});

	test("a file name or an abbreviation with marks is one word", () => {
		expect(written("SKILL.md를 열고 e.g. 그림")).toEqual(["SKILL.md", "e.g"]);
	});

	test("only the languages the dictionary lists are checked", () => {
		expect(
			written("Strategy and Michael Saylor", READING_DICTIONARY, "en"),
		).toEqual([]);
		expect(
			unreadWords("Strategy", "ko", {
				...READING_DICTIONARY,
				latin_checked_languages: [],
			}),
		).toEqual([]);
	});

	test("an entry of the dictionary covers a word of its own language when its status is ok", () => {
		const entry = (language: string, status: "ok" | "avoid") => ({
			...READING_DICTIONARY,
			entries: [{ written: "Cua", language, spoken: "쿠아", status }],
		});
		expect(written("Cua", entry("ko", "ok"))).toEqual([]);
		expect(written("Cua", entry("ko", "avoid"))).toEqual(["Cua"]);
		expect(written("Cua", entry("en", "ok"))).toEqual(["Cua"]);
	});

	test("summarizeUnread lists each word once with its lines, in the order of first sight", () => {
		const lines = [
			{ id: "l1", text: "Strategy의 Michael Saylor" },
			{ id: "l2", text: "strategy가 또 CoinDesk에" },
			{ id: "l3", text: "한글만" },
		];
		expect(summarizeUnread(lines, "ko")).toEqual([
			{ written: "Strategy", lines: ["l1", "l2"] },
			{ written: "Michael Saylor", lines: ["l1"] },
			{ written: "CoinDesk", lines: ["l2"] },
		]);
		expect(summarizeUnread(lines, "en")).toEqual([]);
	});
});

describe("a capital abbreviation is spelled by its letters (#2193)", () => {
	const spoken = (text: string, dict = READING_DICTIONARY) =>
		spokenText(text, "ko", dict);

	test("each letter is its name, joined without a space; a particle after it stays", () => {
		expect(spoken("AI가 GPU로 HTML과 API를 TTS로")).toBe(
			"에이아이가 지피유로 에이치티엠엘과 에이피아이를 티티에스로",
		);
		expect(spoken("MCP, PDF, CTA, STT, OS")).toBe(
			"엠씨피, 피디에프, 씨티에이, 에스티티, 오에스",
		);
		expect(spoken("UI/UX와 CEO가")).toBe("유아이/유엑스와 씨이오가");
		// one capital letter is not an abbreviation (min_letters 2, the bound estimateSyllables uses): it needs a reading
		expect(spoken("Z세대와 A씨")).toBe("Z세대와 A씨");
		expect(written("Z세대와 A씨")).toEqual(["Z", "A"]);
		expect(written("AI가 GPU로 HTML과 API를 PDF/OS")).toEqual([]);
	});

	test("the letter table is data and names all 26 letters", () => {
		const letters = READING_DICTIONARY.acronyms?.ko?.letters ?? {};
		expect(Object.keys(letters).join("")).toBe("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
		expect(spoken("ABCDEFGHIJKLMNOPQRSTUVWXYZ".slice(0, 5))).toBe(
			"에이비씨디이",
		);
		expect(spoken("WX")).toBe("더블유엑스");
	});

	test("a run of up to five capitals is one; a longer one is a name in capitals", () => {
		expect(spoken("HTTPS")).toBe("에이치티티피에스");
		expect(written("HTTPS, NVIDIA, GRANTER")).toEqual(["NVIDIA", "GRANTER"]);
		expect(spoken("NVIDIA GPU")).toBe("NVIDIA 지피유");
	});

	test("a digit, a small letter, a version, a dotted name or an apostrophe keeps the word out of the rule", () => {
		expect(
			written("4K, H100, GPT4, SaaS, OpenAI, GPT-5, SKILL.md, AI's, ASP.NET"),
		).toEqual([
			"4K",
			"H100",
			"GPT4",
			"SaaS",
			"OpenAI",
			"GPT-5",
			"SKILL.md",
			"AI's",
			"ASP.NET",
		]);
		// the capitals inside a name are not an abbreviation of their own
		expect(spoken("AutoRAG와 CoinDesk")).toBe("AutoRAG와 CoinDesk");
		// a compound with a small-letter word is one name for a reading to give; a hyphen between capital words is not
		expect(spoken("AI-powered, K-pop, pre-AI, AI-ML")).toBe(
			"AI-powered, K-pop, pre-AI, 에이아이-엠엘",
		);
		expect(written("AI-powered, K-pop, pre-AI")).toEqual([
			"AI-powered",
			"K-pop",
			"pre-AI",
		]);
	});

	test("capitals said as words (RAG, NIPA, NASA) are not spelled and stay unread until a reading is given", () => {
		expect(spoken("RAG와 NIPA, NASA")).toBe("RAG와 NIPA, NASA");
		expect(written("RAG와 NIPA, NASA")).toEqual(["RAG", "NIPA", "NASA"]);
		const dict = mergeReadings("ko", {
			project: [{ written: "RAG", spoken: "래그" }],
			user: [{ written: "NIPA", spoken: "나이파" }],
		});
		expect(spoken("RAG와 NIPA", dict)).toBe("래그와 나이파");
		expect(written("RAG와 NIPA", dict)).toEqual([]);
	});

	test("a reading of the video or of the person is applied first and wins", () => {
		const dict = mergeReadings("ko", {
			project: [{ written: "AI", spoken: "아이" }],
			user: [{ written: "GPU", spoken: "그래픽 카드" }],
		});
		expect(spoken("AI와 GPU, API", dict)).toBe(
			"아이와 그래픽 카드, 에이피아이",
		);
		// a reading that says the abbreviation as it is (the identity reading) is not spelled
		const kept = mergeReadings("ko", {
			project: [{ written: "AI", spoken: "AI" }],
		});
		expect(spoken("AI와 GPU", kept)).toBe("AI와 지피유");
	});

	test("the editor marks the spelled abbreviation as a reading and the alignment sees the same text", () => {
		expect(
			readingSpans("AI가 좋다", "ko").map((r) => [r.written, r.spoken]),
		).toEqual([["AI", "에이아이"]]);
		expect(spokenWords(["AI가", "좋다"], "ko", READING_DICTIONARY)).toEqual([
			"에이아이가",
			"좋다",
		]);
	});

	test("the rule reads the nine abbreviations of the former dictionary exactly as its entries did, so earlier videos keep their clips", () => {
		for (const word of [
			"HTML",
			"API",
			"MCP",
			"PDF",
			"CTA",
			"TTS",
			"STT",
			"AI",
			"OS",
		]) {
			const line = `${word}를 쓰고 ${word}와 ${word}.`;
			expect(spoken(line), word).toBe(spokenText(line, "ko", NAMES_DICTIONARY));
		}
	});

	test("only the languages the dictionary spells are changed", () => {
		expect(spokenText("AI and GPU", "en")).toBe("AI and GPU");
	});
});

describe("a number with a storage unit is read with the number rules (#2193)", () => {
	const spoken = (text: string) => spokenText(text, "ko");

	test("KB, MB, GB, TB and PB follow the number, a space between them included", () => {
		expect(spoken("9.7GB")).toBe("구 점 칠 기가바이트");
		expect(spoken("30GB와 1,500GB")).toBe(
			"삼십 기가바이트와 천오백 기가바이트",
		);
		expect(spoken("512MB, 3 KB, 2TB, 1PB")).toBe(
			"오백십이 메가바이트, 삼 킬로바이트, 이 테라바이트, 일 페타바이트",
		);
		expect(written("9.7GB 30GB 512MB 2TB")).toEqual([]);
	});

	test("what is not a number with its unit is left to the other rules", () => {
		// no number: the capitals are spelled; another letter after the unit or a small letter is another word
		expect(spoken("GB 단위")).toBe("지비 단위");
		expect(written("3GBs 16gb")).toEqual(["3GBs", "16gb"]);
	});
});
