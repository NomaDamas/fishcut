// The number of a card of 레퍼런스 찾기 and who saw it (#2660). An outside observation says so itself.
import { describe, expect, test } from "bun:test";
import {
	dayText,
	isWriting,
	reactionHint,
	reactionText,
} from "../src/pages/references/lib/card.ts";

const seen = {
	count: 1_360_000,
	unit: "views" as const,
	observed_at: "2026-03-05T09:30:00",
	external: false,
	source: "youtube-data-api",
};

describe("the number of a card", () => {
	test("is short on the card, and a post says what it counted", () => {
		expect(reactionText(seen)).toBe("136만회");
		expect(reactionText({ ...seen, unit: "upvotes", count: 512 })).toBe(
			"추천 512",
		);
		expect(reactionText({ ...seen, unit: "likes", count: 12_000 })).toBe(
			"좋아요 1.2만",
		);
		// as 지표 and 영상 분석 say the same video's count: never 「4.4천회」
		expect(reactionText({ ...seen, count: 4_435 })).toBe("4,435회");
		expect(reactionText({ ...seen, count: 1_040_000 })).toBe("104만회");
	});

	test("the hint has the exact count, the service and when it was seen", () => {
		const hint = reactionHint(seen);
		expect(hint).toStartWith("조회 1,360,000\nYouTube, ");
		expect(hint).toEndWith("에 본 숫자");
		expect(hint).not.toContain("외부 관측");
		expect(reactionHint({ ...seen, source: "youtube-channel-feed" })).toContain(
			"YouTube 피드",
		);
	});

	test("an outside observation is said to be one, with its source", () => {
		expect(
			reactionHint({ ...seen, external: true, source: "fixture source" }),
		).toContain("\n외부 관측(fixture source), ");
	});
});

test("the day has its year only for another year, and nothing when unknown", () => {
	const now = new Date("2026-12-01T00:00:00");
	expect(dayText("2026-11-27T12:00:00", now)).toBe("11. 27.");
	expect(dayText("2025-01-02T12:00:00", now)).toBe("2025. 1. 2.");
	expect(dayText(null, now)).toBe("");
	expect(dayText("", now)).toBe("");
});

test("posts of the three writing services are writings", () => {
	expect(
		["x", "reddit", "linkedin"].map((platform) => isWriting({ platform })),
	).toEqual([true, true, true]);
	expect(
		["youtube", "instagram", "tiktok", null].map((platform) =>
			isWriting({ platform }),
		),
	).toEqual([false, false, false, false]);
});
