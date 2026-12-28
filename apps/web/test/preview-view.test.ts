// The pure rules of 보기 (#2499) and of the 안내선 (#2595): which press is which key, what the device keeps, which line a
// dragged 조각 goes to, and where the 눈금자 has its marks. The lines' own places are core's (commands/guides.test.ts); the
// screen is preview-view.e2e.test.ts and guides.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { gridFits, type VideoDocument } from "@fishcut/core/document";
import {
	boxEdges,
	nearestStop,
	ownGrid,
	parseGuideView,
	snapStops,
} from "../src/features/guides/index.ts";
import { SHORTCUTS } from "../src/shared/lib/shortcuts.ts";
import {
	choosePreviewApp,
	parsePreviewView,
	previewKeyOf,
	previewView,
	togglePreviewApp,
} from "../src/widgets/preview/model/preview-view.ts";
import { rulerMarks } from "../src/widgets/preview/ui/Rulers.tsx";

describe("the keys", () => {
	const key = (code: string, init: Partial<KeyboardEvent> = {}) =>
		previewKeyOf({
			code,
			metaKey: false,
			ctrlKey: false,
			altKey: false,
			shiftKey: false,
			...init,
		} as KeyboardEvent);

	test("⌘' is the 격자 and ⌘; the 플랫폼 화면, with Cmd or Ctrl and nothing else; ⇧R the 눈금자", () => {
		expect(key("Quote", { metaKey: true })).toBe("grid");
		expect(key("Semicolon", { ctrlKey: true })).toBe("app");
		expect(key("KeyR", { shiftKey: true })).toBe("ruler");
		expect(key("Quote")).toBeNull();
		expect(key("Quote", { metaKey: true, shiftKey: true })).toBeNull();
		expect(key("Semicolon", { metaKey: true, altKey: true })).toBeNull();
		expect(key("Comma", { metaKey: true })).toBeNull();
		expect(key("KeyR")).toBeNull();
		// ⇧⌘R is the browser's reload
		expect(key("KeyR", { shiftKey: true, metaKey: true })).toBeNull();
	});

	test("each is a row of the settings' list", () => {
		for (const [keys, does] of [
			["⌘'", "격자 켜고 끄기"],
			["⌘;", "플랫폼 화면 켜고 끄기"],
			["⇧R", "눈금자 켜고 끄기"],
		] as const)
			expect(SHORTCUTS.find((s) => s.keys.includes(keys))?.does).toBe(does);
	});
});

describe("what the device keeps", () => {
	test("영상만 at first, and for anything unreadable", () => {
		const first = { app: null, lastApp: "tiktok", zone: false } as const;
		for (const saved of [null, "", "{", "7", "null", '{"app":"x"}'])
			expect(parsePreviewView(saved), String(saved)).toEqual(first);
		// what #2499 saved, with the grid this device had then
		expect(
			parsePreviewView(
				'{"app":"youtube","lastApp":"youtube","zone":true,"grid":"center","lastGrid":"center"}',
			),
		).toEqual({ app: "youtube", lastApp: "youtube", zone: true });
	});

	test("a key turns the last picked app off and back on", () => {
		choosePreviewApp("instagram");
		togglePreviewApp();
		expect(previewView.get().app).toBeNull();
		togglePreviewApp();
		expect(previewView.get().app).toBe("instagram");
		choosePreviewApp(null);
		expect(previewView.get().lastApp).toBe("instagram");
	});

	test("the 눈금자 is off, the lines show, pull and can be grabbed at first; the last grid #2499 kept is where ⌘' starts", () => {
		const first = {
			ruler: false,
			guides: true,
			locked: false,
			snap: true,
			grid: true,
			lastGrid: "thirds",
		} as const;
		for (const saved of [null, "", "{", "7", "null", '{"ruler":1}'])
			expect(parseGuideView(saved), String(saved)).toEqual(first);
		const before = '{"app":"tiktok","grid":"square","lastGrid":"square"}';
		expect(parseGuideView(null, before).lastGrid).toBe("square");
		expect(
			parseGuideView('{"ruler":true,"lastGrid":"center"}', before),
		).toEqual({ ...first, ruler: true, lastGrid: "center" });
	});
});

describe("붙기", () => {
	const canvas = { width: 1080, height: 1920, fps: { num: 30, den: 1 } };
	const lines: Pick<VideoDocument, "canvas" | "guides" | "grid"> = {
		canvas,
		guides: [
			{ id: "a", axis: "x", at: 100 },
			{ id: "b", axis: "x", at: 540 },
			{ id: "c", axis: "y", at: 288 },
		],
		grid: {
			kind: "cells",
			columns: 3,
			rows: 1,
			gap: 0,
			margin: { top: 0, right: 0, bottom: 0, left: 0 },
		},
	};
	const view = parseGuideView(null);
	const at = (stops: readonly { at: number }[]) => stops.map((s) => s.at);

	test("only the lines this device shows pull, and nothing with it off; the picture's middle always does", () => {
		expect(at(snapStops(lines, view).x)).toEqual([100, 540, 540, 360, 720]);
		expect(at(snapStops(lines, { ...view, guides: false }).x)).toEqual([
			540, 360, 720,
		]);
		expect(at(snapStops(lines, { ...view, grid: false }).y)).toEqual([
			288, 960,
		]);
		expect(snapStops(lines, { ...view, snap: false })).toEqual({
			x: [],
			y: [],
		});
	});

	test("an edge or the middle goes to the nearest line in reach, a placed one before the middle at the same place", () => {
		const { x, y } = snapStops(lines, view);
		const box = { x: 93, y: 700, w: 400, h: 200 };
		expect(boxEdges(box, "x")).toEqual([93, 293, 493]);
		expect(nearestStop(boxEdges(box, "x"), x, 10)).toMatchObject({
			by: 7,
			stop: { guide: "a" },
		});
		expect(nearestStop(boxEdges(box, "x"), x, 6)).toBeUndefined();
		expect(nearestStop(boxEdges(box, "y"), y, 10)).toBeUndefined();
		// the middle is 4 px off 540, where a placed line and the picture's middle both are
		expect(nearestStop(boxEdges({ ...box, x: 336 }, "x"), x, 10)).toMatchObject(
			{ by: 4, stop: { kind: "guide", guide: "b" } },
		);
	});
});

describe("눈금자", () => {
	test("numbers stand far enough apart to read at any size, from the picture's edge to its end", () => {
		for (const side of [540, 1080, 1920, 3840])
			for (const k of [0.1, 0.25, 0.4, 1, 2]) {
				const marks = rulerMarks(side, k);
				const numbered = marks.filter((m) => m.numbered).map((m) => m.at);
				expect(numbered[0]).toBe(0);
				expect(numbered.at(-1)).toBeLessThanOrEqual(side);
				const step = (numbered[1] ?? side) - 0;
				if (numbered.length > 1) expect(step * k).toBeGreaterThanOrEqual(44);
				expect(marks.length).toBeLessThan(500);
			}
		expect(rulerMarks(1080, 0)).toEqual([]);
	});
});

test("직접 starts from a grid that has room on every canvas", () => {
	for (const [width, height] of [
		[1080, 1920],
		[1920, 1080],
		[1080, 1080],
		[160, 90],
		[3840, 1600],
	] as const) {
		const grid = ownGrid({ width, height });
		expect(gridFits(grid, { width, height }), `${width}x${height}`).toBe(true);
	}
});
