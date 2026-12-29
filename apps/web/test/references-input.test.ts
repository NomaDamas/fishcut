// What 레퍼런스 찾기's one input takes a text for (#2660): which button it shows, and why a link is not sent.
import { describe, expect, test } from "bun:test";
import { BROWSE_LIMITS } from "@fishcut/core/discovery/browse";
import {
	askLabel,
	ONE_LINK,
	readInput,
	sameWord,
} from "../src/pages/references/lib/input.ts";

const reason = (text: string) => {
	const read = readInput(text);
	return read.kind === "refused" ? read.reason : `not refused: ${read.kind}`;
};

describe("readInput", () => {
	test("a video link is kept, with or without its scheme", () => {
		for (const text of [
			"https://www.youtube.com/watch?v=abcdefghijk",
			"youtu.be/abcdefghijk",
			"https://www.youtube.com/shorts/abcdefghijk?si=fixture",
			"https://www.instagram.com/reel/Fixture_1/",
			"https://www.instagram.com/fixture_ig/reel/Fixture_1/",
		]) {
			const read = readInput(`  ${text}  `);
			expect([text, read.kind]).toEqual([text, "video"]);
			expect(askLabel(read)).toBe("담기");
		}
		expect(readInput("youtu.be/abcdefghijk")).toEqual({
			kind: "video",
			url: "https://youtu.be/abcdefghijk",
		});
	});

	test("a TikTok video link is a video link", () => {
		expect(
			readInput("https://www.tiktok.com/@fixture/video/7000000000000000001"),
		).toMatchObject({ kind: "video" });
	});

	test("an account link and a channel id are followed", () => {
		for (const text of [
			"https://www.instagram.com/fixture_ig/",
			"instagram.com/fixture_ig/reels/",
			"https://www.youtube.com/@fixturechannel",
			"https://www.tiktok.com/@fixture",
			`UC${"a".repeat(22)}`,
		]) {
			const read = readInput(text);
			expect([text, read.kind]).toEqual([text, "account"]);
			expect(askLabel(read)).toBe("팔로우");
		}
	});

	test("a link that cannot be kept is not sent, and says why", () => {
		expect(reason("https://x.com/someone/status/1000000000000000001")).toBe(
			"X 링크는 지금 담을 수 없습니다.",
		);
		expect(reason("https://www.reddit.com/r/example/comments/abc123/")).toBe(
			"Reddit 링크는 지금 담을 수 없습니다.",
		);
		expect(reason("linkedin.com/posts/fixture-1")).toBe(
			"LinkedIn 링크는 지금 담을 수 없습니다.",
		);
		expect(reason("https://www.instagram.com/p/Fixture/")).toContain(
			"릴스 주소",
		);
		expect(reason("https://vm.tiktok.com/Fixture/")).toContain("공유 링크");
		expect(reason("https://www.youtube.com/c/fixture")).toContain("채널 링크");
		expect(reason("https://example.com/watch")).toContain(
			"이 링크는 담을 수 없습니다.",
		);
	});

	test("a link among words is not searched", () => {
		expect(reason("이 영상 https://youtu.be/abcdefghijk")).toBe(ONE_LINK);
		expect(
			reason("https://youtu.be/abcdefghijk https://youtu.be/zzzzzzzzzzz"),
		).toBe(ONE_LINK);
	});

	test("anything else is words, also a domain that is no service", () => {
		for (const text of ["편집 자동화", "@fixture", "node.js", "#shorts"]) {
			const read = readInput(text);
			expect([text, read.kind]).toEqual([text, "words"]);
			expect(askLabel(read)).toBe("찾기");
		}
		expect(readInput("  ")).toEqual({ kind: "empty" });
		expect(askLabel(readInput(""))).toBe("찾기");
	});
});

test("words longer than the daemon takes are not sent, and say why", () => {
	expect(reason("가".repeat(BROWSE_LIMITS.text + 1))).toBe(
		"찾는 말은 200자까지입니다.",
	);
	expect(readInput(` ${"가".repeat(BROWSE_LIMITS.text)} `).kind).toBe("words");
});

test("a word differs from a kept one by more than case and spaces", () => {
	expect(sameWord("Cut  Edit", "cut edit")).toBe(true);
	expect(sameWord("편집".normalize("NFD"), "편집")).toBe(true);
	expect(sameWord("cut", "cuts")).toBe(false);
});
