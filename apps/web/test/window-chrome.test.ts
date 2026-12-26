// The window head's numbers (#2166): one file, packages/core/window-chrome.json, gives the macOS window buttons their place
// (apps/desktop/main.cjs, `trafficLightPosition`) and the page its head height and where its content starts after them
// (apps/web/build.ts writes the CSS variables --win-head-h and --win-lead). The sidebar toggle, the editor's head, the settings
// screen's 돌아가기 all read those two variables.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import chrome from "../../../packages/core/window-chrome.json" with {
	type: "json",
};
import { windowChromeCss } from "../build.ts";

const SRC = join(import.meta.dir, "../src");
const GAP = 12;

describe("window chrome (#2166)", () => {
	test("the window buttons are centred in the head and the content starts a gap after them", () => {
		// the three buttons, measured on macOS 26 and later: 14px wide, 9px apart
		expect(chrome.lights.size).toBe(14);
		expect(chrome.lights.width).toBe(3 * chrome.lights.size + 2 * 9);
		expect(chrome.lights.y * 2 + chrome.lights.size).toBe(chrome.head_height);
		expect(chrome.lead).toBe(chrome.lights.x + chrome.lights.width + GAP);
		for (const n of [
			chrome.head_height,
			chrome.lead,
			chrome.lights.x,
			chrome.lights.y,
		])
			expect(Number.isInteger(n)).toBe(true);
	});

	test("the page gets the same numbers as CSS variables, written by the build", () => {
		// in window points: divided by the page's zoom, which the window buttons do not follow
		expect(windowChromeCss()).toBe(
			`:root{--win-head-h:calc(${chrome.head_height}px / var(--win-zoom, 1));--win-lead:calc(${chrome.lead}px / var(--win-zoom, 1))}\n`,
		);
	});

	test("no stylesheet keeps a copy of them", () => {
		const css = (name: string) => readFileSync(join(SRC, name), "utf8");
		const all = [
			"shared/ui/tokens.css",
			"app/styles/start-window.css",
			"app/styles/editor-shell.css",
			"app/styles/workspace.css",
		].map(css);
		for (const text of all) {
			expect(text).not.toMatch(/--win-head-h:\s*\d/);
			expect(text).not.toMatch(/--win-lead:\s*\d/);
			expect(text).not.toContain(`${chrome.lead}px`);
		}
		const main = readFileSync(
			join(import.meta.dir, "../../desktop/main.cjs"),
			"utf8",
		);
		expect(main).not.toMatch(/trafficLightPosition:\s*\{/);
	});
});
