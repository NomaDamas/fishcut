// `publish review` as the person reads it in a terminal (#1695): the words keep their line breaks, one terminal line per
// line of the words, and nothing in them can move the cursor or pass for a line of the review.
import { expect, test } from "bun:test";
import { review } from "@fishcut/core/publishing";
import { reviewText } from "../src/publish.ts";

const channel = {
	id: "ch-instagram",
	platform: "instagram" as const,
	name: "Reels",
	account: { id: "acct-1", title: "Account One" },
	createdAt: "2026-11-25T00:00:00.000Z",
};
const file = { name: "short.mp4", bytes: 1234, sha256: "ab".repeat(32) };
const request = (description: string) => ({
	channel,
	copy: { title: "A short", description, tags: [], pinnedComment: "" },
	privacy: "private" as const,
	madeForKids: false,
	containsSyntheticMedia: false,
	isAiGenerated: true,
});

test("the caption's line breaks, the public privacy and the AI label reach the terminal as written", () => {
	const r = review(
		request("- A: https://a.example\n- B: https://b.example"),
		file,
	);
	const text = reviewText({ lines: [...r.lines], problems: [...r.problems] });
	const rows = text.split("\n");
	const at = rows.indexOf("caption:");
	expect(rows.slice(at, at + 5)).toEqual([
		"caption:",
		"  A short",
		"  ",
		"  - A: https://a.example",
		"  - B: https://b.example",
	]);
	expect(rows).toContain(
		"privacy: public (Instagram has no private or scheduled reels)",
	);
	expect(rows).toContain("ai generated: yes");
});

// fca56deaf: plain review output must reproduce all preview fields and multiline copy for each supported platform.
test("the terminal preserves the approved review's rows for every platform and generated multiline caption", () => {
	for (const platform of ["youtube", "instagram", "tiktok"] as const) {
		for (const lines of [
			["First line"],
			["첫 줄", "둘째 줄"],
			["One", "", "Two", "Three"],
		]) {
			for (const isAiGenerated of [false, true]) {
				const base = request(lines.join("\n"));
				const result = review(
					{ ...base, channel: { ...channel, platform }, isAiGenerated },
					file,
				);
				const shown = reviewText({
					lines: [...result.lines],
					problems: [...result.problems],
				});
				const rows = shown.split("\n");
				expect(rows.slice(0, result.lines.length)).toEqual([...result.lines]);
				expect(rows[result.lines.length]).toBe("no problems found");
			}
		}
	}
});

test("an escape sequence in the words is printed as spaces and the lines around it stay separate", () => {
	const r = review(request("one\u001b[2J\u001b]0;x\u0007\ntwo\rthree"), file);
	const text = reviewText({ lines: [...r.lines], problems: [...r.problems] });
	// biome-ignore lint/suspicious/noControlCharactersInRegex: the test looks for exactly these
	expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)).toBe(false);
	const rows = text.split("\n");
	const at = rows.indexOf("caption:");
	expect(rows.slice(at + 3, at + 6)).toEqual([
		"  one [2J ]0;x ",
		"  two",
		"  three",
	]);
});
