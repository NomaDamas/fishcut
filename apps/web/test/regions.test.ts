// F6 and Shift+F6 walk the editor's regions (#1739, pages/editor/lib/regions.ts): which press is the walk, which region
// a step lands on (folded ones skipped, the ends wrap), and that the key table lists both keys. The keys on a screen
// with a real daemon and real focus are the `region-keys` step of edit-keys.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import {
	nextRegion,
	REGIONS,
	type RegionKeyEvent,
	regionStepOf,
} from "../src/pages/editor/lib/regions.ts";
import { keyBelongsToField, MODAL_DIALOG } from "../src/shared/lib/keys.ts";
import { SHORTCUTS } from "../src/shared/lib/shortcuts.ts";

const press = (over: Partial<RegionKeyEvent>): RegionKeyEvent => ({
	key: "F6",
	metaKey: false,
	ctrlKey: false,
	altKey: false,
	shiftKey: false,
	...over,
});

describe("which press is the region walk", () => {
	test("F6 steps forward, Shift+F6 backward, any other press is none", () => {
		expect(regionStepOf(press({}))).toBe(1);
		expect(regionStepOf(press({ shiftKey: true }))).toBe(-1);
		expect(regionStepOf(press({ key: "F5" }))).toBeNull();
		expect(regionStepOf(press({ key: "Tab" }))).toBeNull();
		expect(regionStepOf(press({ key: "6" }))).toBeNull();
	});

	test("with Cmd, Ctrl or Alt it is another key (Ctrl+F6 is the system's)", () => {
		for (const mod of ["metaKey", "ctrlKey", "altKey"] as const) {
			expect(regionStepOf(press({ [mod]: true }))).toBeNull();
			expect(regionStepOf(press({ [mod]: true, shiftKey: true }))).toBeNull();
		}
	});
});

describe("which region a step lands on", () => {
	const all = [true, true, true, true, true, true];

	test("the regions are the toolbar, the left panel, the preview, the inspector, the timeline and the AI column, in that order", () => {
		expect(REGIONS.map((r) => r.id)).toEqual([
			"toolbar",
			"left",
			"preview",
			"inspector",
			"timeline",
			"assistant",
		]);
		expect(REGIONS.map((r) => r.name)).toEqual([
			"툴바",
			"왼쪽 패널",
			"미리보기",
			"속성",
			"타임라인",
			"AI 작업실",
		]);
	});

	test("F6 goes to the next region and wraps from the AI column to the toolbar, Shift+F6 the other way", () => {
		expect(nextRegion(all, 0, 1)).toBe(1);
		expect(nextRegion(all, 3, 1)).toBe(4);
		expect(nextRegion(all, 4, 1)).toBe(5);
		expect(nextRegion(all, 5, 1)).toBe(0);
		expect(nextRegion(all, 4, -1)).toBe(3);
		expect(nextRegion(all, 0, -1)).toBe(5);
	});

	test("a folded region is skipped in both directions", () => {
		// the inspector and the left panel folded
		const shown = [true, false, true, false, true];
		expect(nextRegion(shown, 0, 1)).toBe(2);
		expect(nextRegion(shown, 2, 1)).toBe(4);
		expect(nextRegion(shown, 4, 1)).toBe(0);
		expect(nextRegion(shown, 4, -1)).toBe(2);
		expect(nextRegion(shown, 2, -1)).toBe(0);
		expect(nextRegion(shown, 0, -1)).toBe(4);
	});

	test("from a focus outside every region the ends are the way in: before the first for F6, after the last for Shift+F6", () => {
		expect(nextRegion(all, -1, 1)).toBe(0);
		expect(nextRegion(all, all.length, -1)).toBe(5);
		// the three fold buttons sit inside the toolbar (0): F6 from one gets the left panel, Shift+F6 wraps to the AI column
		expect(nextRegion(all, 0, 1)).toBe(1);
		expect(nextRegion(all, 0, -1)).toBe(5);
		// with the first one folded
		expect(nextRegion([false, true, true, true, true], -1, 1)).toBe(1);
	});

	test("the one region left shown keeps the walk on it, and none shown gives none", () => {
		expect(nextRegion([false, false, true, false, false], 2, 1)).toBe(2);
		expect(nextRegion([false, false, true, false, false], 2, -1)).toBe(2);
		expect(nextRegion([false, false, true, false, false], -1, 1)).toBe(2);
		expect(nextRegion([false, false, false, false, false], 1, 1)).toBeNull();
	});
});

describe("a field lets F6 go (#1739)", () => {
	/** A stand-in for a focused element: only what keyBelongsToField reads. */
	const el = (
		tagName: string,
		type?: string,
		over: Record<string, unknown> = {},
	) =>
		({
			tagName,
			isContentEditable: false,
			getAttribute: (name: string) => (name === "type" ? (type ?? null) : null),
			...over,
		}) as unknown as EventTarget;
	const f6 = (target: EventTarget | null, isComposing = false) =>
		keyBelongsToField({ key: "F6", target, isComposing });

	test("a text field, a textarea, a select, a slider and a button do not keep it", () => {
		for (const t of [
			el("INPUT", "text"),
			el("INPUT", "number"),
			el("TEXTAREA"),
			el("SELECT"),
			el("INPUT", "range"),
			el("BUTTON"),
		])
			expect(f6(t)).toBe(false);
		// the same fields keep every typing key
		expect(keyBelongsToField({ key: "s", target: el("INPUT", "text") })).toBe(
			true,
		);
	});

	test("a row inside a list does not keep it", () => {
		const closest = (sel: string) => (sel === '[role="listbox"]' ? {} : null);
		expect(f6(el("DIV", undefined, { closest }))).toBe(false);
	});

	test("a menu, a modal window, a text edited in place and an IME composition keep it", () => {
		const inside = (match: string) =>
			el("INPUT", "text", {
				closest: (sel: string) =>
					sel.split(/,\s*/).includes(match) ? {} : null,
			});
		expect(f6(inside('[role="menu"]'))).toBe(true);
		expect(f6(inside('[aria-modal="true"]'))).toBe(true);
		expect(f6(el("DIV", undefined, { isContentEditable: true }))).toBe(true);
		expect(f6(el("INPUT", "text"), true)).toBe(true);
	});

	// #2523: the page is asked, not the target, and before F6 is let go
	test("an open modal window keeps it wherever the focus is", () => {
		const before = Object.getOwnPropertyDescriptor(globalThis, "document");
		Object.defineProperty(globalThis, "document", {
			configurable: true,
			value: {
				querySelector: (sel: string) => (sel === MODAL_DIALOG ? {} : null),
			},
		});
		try {
			expect(f6(el("BODY"))).toBe(true);
			expect(f6(el("BUTTON"))).toBe(true);
			expect(keyBelongsToField({ key: "Delete", target: el("BODY") })).toBe(
				true,
			);
		} finally {
			if (before) Object.defineProperty(globalThis, "document", before);
			else Reflect.deleteProperty(globalThis, "document");
		}
		expect(f6(el("BODY"))).toBe(false);
	});
});

describe("the key table lists the walk", () => {
	test("F6 and Shift+F6 are rows of their own, in the 앱 group", () => {
		const rows = (key: string) => SHORTCUTS.filter((s) => s.keys.includes(key));
		expect(rows("F6")).toHaveLength(1);
		expect(rows("⇧F6")).toHaveLength(1);
		expect(rows("F6")[0]?.group).toBe("앱");
		expect(rows("⇧F6")[0]?.group).toBe("앱");
		expect(rows("F6")[0]?.does).toBe("다음 영역으로 건너뛰기");
		expect(rows("⇧F6")[0]?.does).toBe("이전 영역으로 건너뛰기");
	});
});
