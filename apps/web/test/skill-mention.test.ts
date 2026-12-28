import { expect, test } from "bun:test";
import {
	insertSkill,
	skillPickerTakesKey,
	skillPrefix,
} from "../src/widgets/ai-dock/model/skill-mention.ts";

test("only a standalone skill prefix ending at the cursor opens suggestions", () => {
	for (const text of ["@", "👋\n@letter-", "첫 장면에 @상품", "(@한글"]) {
		const start = text.lastIndexOf("@");
		expect(skillPrefix(`${text} 계속`, text.length, text.length)).toEqual({
			start,
			end: text.length,
			query: text.slice(start + 1),
		});
	}
	for (const text of [
		"mail@example",
		"@done ",
		"https://example/@link",
		"@name.com",
	]) {
		expect(skillPrefix(text, text.length, text.length)).toBeUndefined();
	}
	expect(skillPrefix("@selected", 1, 9)).toBeUndefined();
});

test("inserting a skill preserves both sides of the draft and positions the cursor", () => {
	expect(insertSkill("앞뒤", { start: 1, end: 1 }, "연습")).toEqual({
		draft: "앞 @연습 뒤",
		caret: 6,
	});
	expect(insertSkill("🎥 @le 다음", { start: 3, end: 6 }, "letterbox")).toEqual(
		{ draft: "🎥 @letterbox 다음", caret: 14 },
	);
	expect(insertSkill("교체", { start: 0, end: 2 }, "tips")).toEqual({
		draft: "@tips ",
		caret: 6,
	});
	expect(
		insertSkill("첫 줄\n둘째 줄", { start: 4, end: 4 }, "tips").draft,
	).toBe("첫 줄\n@tips 둘째 줄");
});

test("an unmatched @handle leaves Enter and Tab to the composer, never submits from picker search", () => {
	const prompt = "계정 @instagram";
	expect(skillPrefix(prompt, prompt.length, prompt.length)?.query).toBe(
		"instagram",
	);
	for (const key of ["Enter", "Tab", "ArrowUp", "ArrowDown"]) {
		expect(skillPickerTakesKey(key, true, false)).toBe(false);
		expect(skillPickerTakesKey(key, true, true)).toBe(true);
	}
	expect(skillPickerTakesKey("Enter", false, false)).toBe(true);
	expect(skillPickerTakesKey("Tab", false, false)).toBe(false);
	expect(skillPickerTakesKey("Escape", true, false)).toBe(true);
});
