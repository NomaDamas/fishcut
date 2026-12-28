// The one line a template card shows (glossary 카드 문구, #1732): short, a name-like phrase, no internal id. The long
// `summary` stays the rule sentence the AI and the review read; the card never shows it.
import { describe, expect, test } from "bun:test";
import { FRAMES, STYLES } from "./index.ts";

/** "About 20 characters": the card is 178 px wide, so a longer line wraps to a third row. */
const CARD_LINE_MAX = 24;

describe("style card_summary", () => {
	test("every style has a card line of about 20 characters", () => {
		for (const style of STYLES) {
			expect(typeof style.card_summary, style.id).toBe("string");
			expect(style.card_summary.trim(), style.id).toBe(style.card_summary);
			expect(style.card_summary.length, style.id).toBeGreaterThanOrEqual(8);
			expect(style.card_summary.length, style.id).toBeLessThanOrEqual(
				CARD_LINE_MAX,
			);
		}
	});

	test("the card line is not the rule sentence and ends without a full stop", () => {
		for (const style of STYLES) {
			expect(style.card_summary, style.id).not.toBe(style.summary);
			expect(style.card_summary.length, style.id).toBeLessThan(
				style.summary.length,
			);
			expect(style.card_summary, style.id).not.toMatch(/[.!?]$/);
		}
	});

	test("no internal id: no frame id, style id or engine name", () => {
		const internal = [
			...FRAMES.map((f) => f.id),
			...STYLES.map((s) => s.id),
			"hyperframes",
			"manim",
			"canvas",
		];
		for (const style of STYLES) {
			const line = style.card_summary.toLowerCase();
			for (const id of internal)
				expect(line.includes(id.toLowerCase()), `${style.id}: ${id}`).toBe(
					false,
				);
		}
	});
});
