// The timeline's track height rule and its view preference (#947 R7, CapCut식): one table gives every row its
// height by kind and step, and the step and the names toggle are kept with the editor's view settings on this
// device. Neither is a document field or a command: the document and its hash stay the same.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hashDocument } from "@fishcut/core/document";
import {
	HEAD_WIDTH,
	HEAD_WIDTH_ICONS,
	headWidth,
} from "../src/widgets/timeline/lib/scale.ts";
import {
	MIN_ROW,
	nearestStep,
	rowHeight,
	TRACK_HEIGHT_STEPS,
	TRACK_HEIGHTS,
	trackClass,
} from "../src/widgets/timeline/lib/track-height.ts";
import {
	readTimelineView,
	SNAP_KEY,
	setSnap,
	setTrackHeight,
	setTrackNames,
	TRACK_HEIGHT_KEY,
	TRACK_NAMES_KEY,
	timelineView,
	toggleSnap,
} from "../src/widgets/timeline/model/view.ts";
import { fixtureDocument } from "./fixture-project.ts";

/** A localStorage stand-in for bun (the page has the real one). */
function fakeStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
		removeItem: (k: string) => void map.delete(k),
		map,
	};
}

let storage: ReturnType<typeof fakeStorage>;
beforeEach(() => {
	storage = fakeStorage();
	(globalThis as { localStorage?: unknown }).localStorage = storage;
});
afterEach(() => {
	delete (globalThis as { localStorage?: unknown }).localStorage;
	timelineView.set({
		trackHeight: "default",
		trackNames: true,
		waveSize: 30,
		snap: true,
	});
});

describe("track heights (CapCut식)", () => {
	// covers(command): timeline-track-height
	test("main tall, audio medium, every other picture track thin, at each step", () => {
		expect(trackClass({ type: "visual", main: { magnet: true } })).toBe("main");
		expect(trackClass({ type: "audio" })).toBe("audio");
		expect(trackClass({ type: "visual" })).toBe("thin");
		expect(TRACK_HEIGHT_STEPS.map((s) => s.label)).toEqual([
			"낮게",
			"기본",
			"높게",
		]);
		for (const { id } of TRACK_HEIGHT_STEPS) {
			const h = TRACK_HEIGHTS[id];
			expect(h.main).toBeGreaterThan(h.audio);
			expect(h.audio).toBeGreaterThan(h.thin);
			// the thin rows were lifted to hold a 24px head button (#1739), so the main track is no longer about two and a
			// half of them: it is still the tallest and more than one and a half
			expect(h.main / h.thin).toBeGreaterThanOrEqual(1.5);
			expect(h.main / h.thin).toBeLessThanOrEqual(2.7);
		}
		for (const cls of ["main", "audio", "thin"] as const)
			expect(rowHeight(cls, "low")).toBeLessThan(rowHeight(cls, "default"));
		for (const cls of ["main", "audio", "thin"] as const)
			expect(rowHeight(cls, "high")).toBeGreaterThan(rowHeight(cls, "default"));
	});

	test("a row-edge drag snaps to the nearest step of the row's kind; names off narrows the head column", () => {
		expect(nearestStep("thin", rowHeight("thin", "default"))).toBe("default");
		expect(nearestStep("thin", 29)).toBe("high");
		expect(nearestStep("thin", 19)).toBe("low");
		expect(nearestStep("main", 200)).toBe("high");
		expect(nearestStep("main", 0)).toBe("low");
		expect(nearestStep("audio", rowHeight("audio", "default") + 4)).toBe(
			"default",
		);
		// a tie keeps the lower step
		const mid = (rowHeight("thin", "low") + rowHeight("thin", "default")) / 2;
		expect(nearestStep("thin", mid)).toBe("low");
		expect(headWidth(true)).toBe(HEAD_WIDTH);
		expect(headWidth(false)).toBe(HEAD_WIDTH_ICONS);
		expect(HEAD_WIDTH_ICONS).toBeLessThan(HEAD_WIDTH);
	});

	test("no row is shorter than the room a 24px head button needs, and the steps of a class stay three heights (#1739)", () => {
		// the editor's control height (--ctl in tokens.css, the first value: the start window and the settings window
		// have their own) plus the row's 1px divider is the floor; the one definition of the 24 is the token
		const tokens = readFileSync(
			join(import.meta.dir, "../src/shared/ui/tokens.css"),
			"utf8",
		);
		const ctl = Number(/--ctl:\s*(\d+)px/.exec(tokens)?.[1]);
		expect(ctl).toBe(24);
		expect(MIN_ROW).toBe(ctl + 1);
		for (const { id } of TRACK_HEIGHT_STEPS)
			for (const cls of ["main", "overlay", "audio", "thin"] as const)
				expect(rowHeight(cls, id)).toBeGreaterThanOrEqual(MIN_ROW);
		expect(rowHeight("thin", "low")).toBe(MIN_ROW);
		for (const cls of ["main", "overlay", "audio", "thin"] as const) {
			const [a, b, c] = TRACK_HEIGHT_STEPS.map((x) => rowHeight(cls, x.id));
			expect(new Set([a, b, c]).size).toBe(3);
			// so a drag on that kind's row edge can land on each step
			expect(nearestStep(cls, a as number)).toBe("low");
			expect(nearestStep(cls, b as number)).toBe("default");
			expect(nearestStep(cls, c as number)).toBe("high");
		}
	});

	// covers(command): timeline-track-height
	test("the step and the names toggle are view settings on this device, not the document", () => {
		const doc = fixtureDocument("0".repeat(64), 1);
		const hash = hashDocument(doc);
		expect(readTimelineView()).toEqual({
			trackHeight: "default",
			trackNames: true,
			waveSize: 30,
			snap: true,
		});
		setTrackHeight("high");
		setTrackNames(false);
		expect(storage.map.get(TRACK_HEIGHT_KEY)).toBe("high");
		expect(storage.map.get(TRACK_NAMES_KEY)).toBe("off");
		expect(timelineView.get()).toEqual({
			trackHeight: "high",
			trackNames: false,
			waveSize: 30,
			snap: true,
		});
		// a new page reads the same
		expect(readTimelineView()).toEqual({
			trackHeight: "high",
			trackNames: false,
			waveSize: 30,
			snap: true,
		});
		// a value it does not know falls back to 기본
		storage.map.set(TRACK_HEIGHT_KEY, "huge");
		expect(readTimelineView().trackHeight).toBe("default");
		setTrackHeight("default");
		setTrackNames(true);
		expect(storage.map.size).toBe(0);
		expect(hashDocument(doc)).toBe(hash);
	});
	test("자동 스냅 is on at first, kept as off on this device, and never touches the document (#1720)", () => {
		const doc = fixtureDocument("0".repeat(64), 1);
		const hash = hashDocument(doc);
		expect(readTimelineView().snap).toBe(true);
		setSnap(false);
		expect(storage.map.get(SNAP_KEY)).toBe("off");
		expect(timelineView.get().snap).toBe(false);
		// a new page reads the same
		expect(readTimelineView().snap).toBe(false);
		// the N key and the button turn it back on, and the stored value goes (on is the way it starts)
		toggleSnap();
		expect(timelineView.get().snap).toBe(true);
		expect(storage.map.size).toBe(0);
		expect(hashDocument(doc)).toBe(hash);
	});
});

// b2db12402: audio stays below picture overlays in all three modes, including after a drag to any integer row height.
test("row resizing preserves the main, overlay, audio and thin hierarchy at every reachable pixel", () => {
	for (const cls of ["main", "overlay", "audio", "thin"] as const) {
		for (let px = 0; px <= 160; px++) {
			const step = nearestStep(cls, px);
			const ordered = ["thin", "audio", "overlay", "main"] as const;
			const heights = ordered.map((k) => rowHeight(k, step));
			expect(heights, String(px)).toEqual([...heights].sort((a, b) => a - b));
			expect(new Set(heights).size).toBe(4);
			const distance = Math.abs(px - rowHeight(cls, step));
			for (const { id } of TRACK_HEIGHT_STEPS)
				expect(distance).toBeLessThanOrEqual(Math.abs(px - rowHeight(cls, id)));
		}
	}
});
