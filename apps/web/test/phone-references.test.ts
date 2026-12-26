// The words of a phone's 레퍼런스 찾기 (#2717): what the field's text is, why a platform cannot be searched, the line under a
// card, the name of a new video, and the line that carries a brought reference into a prompt.
import { describe, expect, test } from "bun:test";
import { splitRequest, withRequestReference } from "@fishcut/core/agent";
import type { ProviderState } from "../src/pages/projects/lib/discover.ts";
import {
	cardLine,
	commaWords,
	dayWords,
	fieldText,
	projectNameOf,
	providerLine,
} from "../src/pages/projects/lib/phone-references.ts";
import { referenceSuggestions } from "../src/widgets/ai-dock/lib/starters.ts";
import { plainWords } from "../src/widgets/ai-dock/lib/video-status.ts";

describe("what the field's text is", () => {
	test("words are a search", () => {
		for (const text of ["아침 루틴", "#여행", "*", "3.5/4", "v1.2 update"])
			expect(fieldText(` ${text} `)).toEqual({ kind: "search", query: text });
		expect(fieldText("   ")).toEqual({ kind: "empty" });
	});

	test("a video's link is a video, also as it is copied without its scheme", () => {
		for (const url of [
			"https://www.youtube.com/shorts/abcdefghijk",
			"https://youtu.be/abcdefghijk",
			"https://www.instagram.com/reel/Fixture_1/",
			"https://www.tiktok.com/@fixture/video/7000000000000000001",
		])
			expect(fieldText(url)).toEqual({ kind: "video", url });
		expect(fieldText("youtube.com/shorts/abcdefghijk")).toEqual({
			kind: "video",
			url: "https://youtube.com/shorts/abcdefghijk",
		});
	});

	test("any other link is one that cannot be brought, not a search", () => {
		for (const text of [
			"https://example.com/watch?v=abcdefghijk",
			"https://vm.tiktok.com/abc123",
			"https://www.youtube.com/@fixture",
			"www.example.com",
			"example.com/a",
		])
			expect(fieldText(text)).toEqual({ kind: "unsupported" });
	});
});

const provider = (over: Partial<ProviderState> = {}): ProviderState => ({
	id: "youtube-data-api",
	name: "YouTube Data API",
	available: true,
	state: "ready",
	key_name: null,
	retry_at: null,
	...over,
});

test("why a platform cannot be searched, and what to do on the Mac", () => {
	expect(providerLine("youtube", provider(), true)).toBeNull();
	expect(
		providerLine(
			"youtube",
			provider({ available: false, state: "key_missing" }),
			true,
		),
	).toBe("YouTube Data API 키가 없습니다. Mac의 설정에서 넣으세요.");
	expect(
		providerLine(
			"youtube",
			provider({
				available: false,
				state: "cooldown",
				retry_at: "2026-12-23T03:00:00.000Z",
			}),
			true,
		),
	).toContain("부터 다시 찾을 수 있습니다.");
	expect(providerLine("instagram", undefined, true)).toContain(
		"Instagram이 연결되지 않았습니다.",
	);
	expect(
		providerLine(
			"tiktok",
			provider({ available: false, state: "unavailable" }),
			true,
		),
	).toContain("TikTok 인기 영상 검색이 연결되지 않았습니다.");
	// before the providers are read nothing is said to be missing
	expect(providerLine("instagram", undefined, false)).toBeNull();
});

test("the line under a card says only what is known, with commas", () => {
	const now = new Date(2026, 11, 23, 12);
	const metrics = (views: number | null) => ({
		views,
		likes: null,
		comments: null,
		outlier: null,
		outlier_definition: null,
		observed_at: null,
	});
	const at = new Date(2026, 11, 9, 12).toISOString();
	expect(cardLine({ metrics: metrics(820_000), published_at: at }, now)).toBe(
		"82만 회, 12월 9일",
	);
	expect(cardLine({ metrics: metrics(null), published_at: at }, now)).toBe(
		"12월 9일",
	);
	expect(cardLine({ metrics: metrics(0), published_at: null }, now)).toBe(
		"0 회",
	);
	expect(dayWords(new Date(2025, 10, 23).toISOString(), now)).toBe(
		"2025. 11. 23.",
	);
	expect(dayWords("not a time", now)).toBeNull();
	expect(commaWords("팔로우함 · 새 영상 3개")).toBe("팔로우함, 새 영상 3개");
});

test("a new video is named after the candidate, within what a name can hold", () => {
	expect(projectNameOf(" 아침/루틴 \\ 정리\n하기 ")).toBe(
		"아침 루틴 정리 하기",
	);
	expect(projectNameOf(" / ")).toBeUndefined();
	expect(projectNameOf("가".repeat(200))).toBe("가".repeat(128));
	// a picture character is two code units: it goes whole or not at all
	const cut = projectNameOf(`${"a".repeat(127)}😀😀`);
	expect(cut).toBe("a".repeat(127));
	expect(projectNameOf(`${"a".repeat(126)}😀b`)).toBe(`${"a".repeat(126)}😀`);
});

describe("the reference line of a prompt", () => {
	const sent = withRequestReference("구성과 컷 길이를\n분석해 줘", "asset_1");

	test("names the asset alone, and comes apart from the words again", () => {
		expect(sent).toBe(
			"구성과 컷 길이를\n분석해 줘\n레퍼런스 (에셋 ID: asset_1)",
		);
		expect(splitRequest(sent)).toEqual({
			text: "구성과 컷 길이를\n분석해 줘",
			files: [],
			reference: "asset_1",
		});
		expect(splitRequest("레퍼런스 이야기")).toEqual({
			text: "레퍼런스 이야기",
			files: [],
		});
	});

	test("stays out of the words a list shows", () => {
		expect(plainWords(sent)).toBe("구성과 컷 길이를 분석해 줘");
	});
});

test("the whole requests about a reference: the captions one only for a video with footage", () => {
	expect(referenceSuggestions(true)).toEqual([
		"구성과 컷 길이를 분석해 줘",
		"이 자막 모양으로 바꿔 줘",
	]);
	expect(referenceSuggestions(false)).toEqual(["구성과 컷 길이를 분석해 줘"]);
});
