// The editor's pane ranges (#1663, pages/editor/lib/panes.ts) and the clamp and kept size they go through
// (shared/lib/pane-size.ts). The page's real layout is judged in panes.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	EDITOR_AI_PANE,
	editorAiLimits,
	PANES,
	PLAYER_MIN,
	paneVars,
	sideLimits,
	timelineLimits,
} from "../src/pages/editor/lib/panes.ts";
import {
	clampSize,
	readPaneSize,
	writePaneSize,
} from "../src/shared/lib/pane-size.ts";

describe("a pane's size is brought into its range", () => {
	test("below the minimum is the minimum, above the maximum is the maximum, and the size is whole pixels", () => {
		const limits = { min: 200, max: 500 };
		expect(clampSize(50, limits)).toBe(200);
		expect(clampSize(900, limits)).toBe(500);
		expect(clampSize(320.6, limits)).toBe(321);
		expect(clampSize(200, limits)).toBe(200);
		expect(clampSize(500, limits)).toBe(500);
	});

	test("a maximum below the minimum gives the minimum, so a small window never turns the range inside out", () => {
		expect(clampSize(300, { min: 280, max: 100 })).toBe(280);
		expect(clampSize(10, { min: 280, max: 100 })).toBe(280);
	});
});

describe("how wide a side panel may be", () => {
	test("a share of the row, and what the canvas minimum and the other panel leave", () => {
		// a wide window: the share is the limit
		const wide = sideLimits("left", 2000, 268);
		expect(wide.min).toBe(PANES.left.min);
		expect(wide.max).toBe(2000 * PANES.left.maxShare);
		// the other panel takes room: the canvas keeps its minimum
		const crowded = sideLimits("right", 1600, 800);
		expect(crowded.max).toBe(1600 - 800 - PLAYER_MIN);
		expect(1600 - 800 - crowded.max).toBe(PLAYER_MIN);
	});

	test("the other panel folded away (0) gives the room back", () => {
		expect(sideLimits("left", 1600, 0).max).toBeGreaterThan(
			sideLimits("left", 1600, 268).max - 1,
		);
		expect(sideLimits("right", 1000, 0).max).toBe(
			Math.min(1000 * PANES.right.maxShare, 1000 - PLAYER_MIN),
		);
	});

	test("a window too small for the minimums gives the minimum, never less", () => {
		for (const side of ["left", "right"] as const)
			expect(sideLimits(side, 500, 400).max).toBe(PANES[side].min);
	});

	test("the default panels (styles.css) are inside their ranges at every window from the smallest desktop window (960) up: the canvas keeps its minimum while the left panel gives way inside its range", () => {
		const css = readFileSync(
			join(import.meta.dir, "../src/app/styles/editor-shell.css"),
			"utf8",
		);
		const tokens = readFileSync(
			join(import.meta.dir, "../src/shared/ui/tokens.css"),
			"utf8",
		);
		/** clamp(<least>px, <share><unit>, <most>px), the default a custom property is given */
		const clampOf = (name: string, unit: string) => {
			const found = new RegExp(
				`--${name}:\\s*clamp\\((\\d+)px,\\s*(\\d+(?:\\.\\d+)?)${unit},\\s*(\\d+)px\\)`,
			).exec(css);
			const [least, share, most] = [1, 2, 3].map((i) => Number(found?.[i]));
			return {
				least: least as number,
				share: share as number,
				most: most as number,
				at: (of: number) =>
					Math.min(
						most as number,
						Math.max(least as number, (of * (share as number)) / 100),
					),
			};
		};
		// both defaults follow the room of the grid (#2498), not the window: the AI 작업실 takes its width from both
		const left = clampOf("left-width", "%");
		const right = clampOf("right-width", "%");
		const gap = Number(/--pane-gap:\s*(\d+)px/.exec(tokens)?.[1]);
		const margin = Number(/--pane-margin:\s*(\d+)px/.exec(tokens)?.[1]);
		for (const d of [left, right]) {
			expect(d.least).toBeGreaterThan(0);
			expect(d.share).toBeGreaterThan(0);
			expect(d.most).toBeGreaterThan(d.least);
		}
		expect(gap).toBeGreaterThan(0);
		expect(margin).toBeGreaterThan(0);
		expect(left.least).toBeGreaterThanOrEqual(PANES.left.min);
		expect(right.least).toBeGreaterThanOrEqual(PANES.right.min);
		// the smallest desktop window gives the least, a wide one the most: the default does grow with the window
		expect(right.at(960 - 2 * margin)).toBe(right.least);
		expect(right.at(1920 - 2 * margin)).toBe(right.most);
		expect(left.at(960 - 2 * margin)).toBe(left.least);
		expect(left.at(1440 - 2 * margin)).toBe(left.most);
		for (const win of [960, 1024, 1280, 1440, 1680, 1920, 2560]) {
			// the AI 작업실 takes its default width from the window where it is a column (from 1200px)
			const ai = Math.min(
				Math.max((win * 23) / 100, EDITOR_AI_PANE.min),
				editorAiLimits(win).max,
			);
			for (const taken of win >= 1200 ? [0, ai] : [0]) {
				const grid = win - taken - 2 * margin;
				const inspector = right.at(grid);
				// the room the three columns share: the two gaps between them come off (#1728)
				const room = grid - 2 * gap;
				// the inspector keeps its default; the left panel takes what the canvas's minimum leaves, as the grid gives it
				expect(inspector).toBeLessThanOrEqual(
					sideLimits("right", room, PANES.left.min).max,
				);
				const leftNow = Math.min(left.at(grid), room - inspector - PLAYER_MIN);
				expect(leftNow).toBeGreaterThanOrEqual(PANES.left.min);
				expect(leftNow).toBeLessThanOrEqual(
					sideLimits("left", room, inspector).max,
				);
				expect(room - leftNow - inspector).toBeGreaterThanOrEqual(PLAYER_MIN);
			}
		}
	});
});

describe("how wide the AI 작업실 may be", () => {
	test("from 300px to 520px, and no wider than what the editor's narrowest columns leave", () => {
		expect(editorAiLimits(1200)).toEqual({ min: 300, max: 340 });
		expect(editorAiLimits(1440)).toEqual({ min: 300, max: 520 });
		// the arrow keys and a drag cannot take the preview under its minimum in a narrow window
		expect(editorAiLimits(1000)).toEqual({ min: 300, max: 300 });
		expect(EDITOR_AI_PANE.storageKey).toBe("fishcut.editor-ai-width");
	});
});

describe("how tall the timeline may be", () => {
	test("a share of the window, never below its minimum", () => {
		expect(timelineLimits(1000)).toEqual({
			min: PANES.timeline.min,
			max: 1000 * PANES.timeline.maxShare,
		});
		expect(clampSize(5000, timelineLimits(1000))).toBe(750);
		expect(clampSize(10, timelineLimits(1000))).toBe(160);
		// a very short window: the minimum wins
		expect(clampSize(300, timelineLimits(100))).toBe(PANES.timeline.min);
	});
});

describe("what the stylesheet reads", () => {
	test("the limits of the row of panels come from the same numbers", () => {
		expect(paneVars()).toEqual({
			"--player-min": `${PLAYER_MIN}px`,
			"--left-min": `${PANES.left.min}px`,
			"--left-max": `${PANES.left.maxShare * 100}%`,
			"--right-min": `${PANES.right.min}px`,
			"--right-max": `${PANES.right.maxShare * 100}%`,
			"--timeline-max": `${PANES.timeline.maxShare * 100}dvh`,
		});
	});

	test("each pane keeps its size under its own key", () => {
		const keys = Object.values(PANES).map((p) => p.storageKey);
		expect(new Set(keys).size).toBe(keys.length);
		expect(PANES.timeline.storageKey).toBe("fishcut.timeline-height");
	});
});

describe("the kept size", () => {
	test("without storage a pane has nothing kept and keeping does not throw", () => {
		// bun test has no localStorage: the editor still works, it just keeps nothing
		expect(readPaneSize("fishcut.left-width")).toBeNull();
		expect(() => writePaneSize("fishcut.left-width", 400)).not.toThrow();
		expect(() => writePaneSize("fishcut.left-width", null)).not.toThrow();
	});
});
