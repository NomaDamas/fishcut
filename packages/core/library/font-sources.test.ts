// The online font list (packages/core/library/font-sources.json): the 눈누 49 and Google Fonts 52 of the existing watermark
// tool, each complete enough for the inspector to show its name, official link and condition, and for the daemon
// to download it by id alone.
import { describe, expect, test } from "bun:test";
import {
	FONT_PROVIDER_NAMES,
	FONT_SOURCES,
	fontSource,
	nearestWeight,
} from "./font-sources.ts";

// the hosts the daemon allows for 눈누 files (apps/server/src/export/font-import.ts)
const NOONNU_HOSTS = ["cdn.jsdelivr.net", "hangeul.pstatic.net"];

describe("font sources", () => {
	test("눈누 49 and Google Fonts 52, ids and families unique", () => {
		expect(FONT_SOURCES.filter((s) => s.provider === "noonnu")).toHaveLength(
			49,
		);
		expect(FONT_SOURCES.filter((s) => s.provider === "google")).toHaveLength(
			52,
		);
		expect(new Set(FONT_SOURCES.map((s) => s.id)).size).toBe(
			FONT_SOURCES.length,
		);
		expect(new Set(FONT_SOURCES.map((s) => s.family)).size).toBe(
			FONT_SOURCES.length,
		);
	});

	test("each entry has a name, an https page, a one-line condition and weights in hundreds", () => {
		for (const s of FONT_SOURCES) {
			expect(s.name).not.toBe("");
			expect(FONT_PROVIDER_NAMES[s.provider]).toBeTruthy();
			expect(s.page).toMatch(/^https:\/\//);
			expect(s.condition).not.toBe("");
			expect(s.condition).not.toContain("\n");
			expect(s.weights.length).toBeGreaterThan(0);
			for (const w of s.weights) {
				expect(w % 100).toBe(0);
				expect(w).toBeGreaterThanOrEqual(100);
				expect(w).toBeLessThanOrEqual(900);
			}
			// a family becomes a file name (`<Family>-<Style>.ttf`)
			expect(s.family).not.toMatch(/[\\/]|\.\.|-[A-Za-z]+$/);
		}
	});

	test("a 눈누 entry is one file on the CDN; a Google Fonts entry has no file (the css2 API serves it)", () => {
		for (const s of FONT_SOURCES)
			if (s.provider === "noonnu") {
				expect(s.weights).toHaveLength(1);
				expect(NOONNU_HOSTS).toContain(new URL(s.file ?? "").hostname);
				expect(s.page).toMatch(/^https:\/\/noonnu\.cc\/font_page\/\d+$/);
			} else {
				expect(s.file).toBeUndefined();
				expect(s.page).toStartWith("https://fonts.google.com/specimen/");
			}
	});

	test("nearestWeight picks a served weight, heavier on a tie", () => {
		const noto = fontSource("google-noto-sans-kr");
		const nanum = fontSource("google-nanum-gothic");
		const black = fontSource("google-black-han-sans");
		if (!noto || !nanum || !black) throw new Error("catalog entry missing");
		expect(nearestWeight(noto, 700)).toBe(700);
		expect(nearestWeight(nanum, 550)).toBe(700);
		expect(nearestWeight(nanum, 600)).toBe(700);
		expect(nearestWeight(black, 700)).toBe(400);
	});
});
