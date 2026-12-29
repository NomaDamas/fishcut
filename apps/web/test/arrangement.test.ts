// The editor's two arrangements (#2471, pages/editor/lib/arrangement.ts): which one a video opens in, the pick kept on
// this device, and the tall arrangement's preview width (lib/panes.ts). The layout on a screen is judged in
// editor-arrangements.e2e.test.ts.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
	ARRANGEMENT_KEY,
	arrangementOf,
	readArrangementPick,
	writeArrangementPick,
} from "../src/pages/editor/lib/arrangement.ts";
import {
	besideLayout,
	PLAYER_MIN,
	tallPreviewLimits,
	tallPreviewWidth,
} from "../src/pages/editor/lib/panes.ts";

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };

const kept = new Map<string, string>();
const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", {
	configurable: true,
	value: {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => void kept.set(k, v),
		removeItem: (k: string) => void kept.delete(k),
	},
});
afterAll(() => {
	// as it was: a stand-in left behind is read-only for the test files after this one
	if (before) Object.defineProperty(globalThis, "localStorage", before);
	else Reflect.deleteProperty(globalThis, "localStorage");
});
beforeEach(() => kept.clear());

describe("which arrangement a video opens in", () => {
	test("with nothing picked a landscape or square canvas is 가로 and a portrait one 세로", () => {
		expect(arrangementOf(null, WIDE)).toBe("wide");
		expect(arrangementOf(null, { width: 1080, height: 1080 })).toBe("wide");
		expect(arrangementOf(null, { width: 1081, height: 1080 })).toBe("wide");
		expect(arrangementOf(null, TALL)).toBe("tall");
		expect(arrangementOf(null, { width: 1080, height: 1081 })).toBe("tall");
	});

	test("a pick holds for every video, whatever its ratio", () => {
		for (const canvas of [WIDE, TALL]) {
			expect(arrangementOf("wide", canvas)).toBe("wide");
			expect(arrangementOf("tall", canvas)).toBe("tall");
		}
	});

	test("the pick is kept on this device, and following the ratio again forgets it", () => {
		expect(readArrangementPick()).toBeNull();
		writeArrangementPick("tall");
		expect(kept.get(ARRANGEMENT_KEY)).toBe("tall");
		expect(readArrangementPick()).toBe("tall");
		writeArrangementPick(null);
		expect(kept.has(ARRANGEMENT_KEY)).toBe(false);
		expect(readArrangementPick()).toBeNull();
	});

	test("a kept value that is not an arrangement follows the ratio", () => {
		kept.set(ARRANGEMENT_KEY, "sideways");
		expect(readArrangementPick()).toBeNull();
	});
});

describe("how wide the tall arrangement's preview column is by default", () => {
	// the column is the head (42), the area (the picture and 12px each side) and the playbar (44, or 69 once it wraps)
	test("just wide enough for the picture at the column's full height", () => {
		// 1440x900: 840 of column, a playbar on one line, a 9:16 picture 730 tall
		expect(tallPreviewWidth(840, 9 / 16)).toBe(Math.ceil((730 * 9) / 16) + 24);
		expect(tallPreviewWidth(1000, 16 / 9)).toBe(Math.ceil((890 * 16) / 9) + 24);
	});

	test("a column too narrow for the playbar on one line leaves the picture the shorter area", () => {
		// 750 of column: one line would ask for 384, under the 399 the playbar needs, so it wraps and the picture is 615 tall
		expect(tallPreviewWidth(750, 9 / 16)).toBe(Math.ceil((615 * 9) / 16) + 24);
	});

	test("never narrower than the preview column's minimum", () => {
		expect(tallPreviewWidth(540, 9 / 16)).toBe(PLAYER_MIN);
		expect(tallPreviewWidth(0, 9 / 16)).toBe(PLAYER_MIN);
	});

	test("dragged, it leaves the columns beside it their minimums", () => {
		expect(tallPreviewLimits(1412, 280 + 300)).toEqual({
			min: PLAYER_MIN,
			max: 1412 - 280 - 300,
		});
		expect(tallPreviewLimits(500, 580)).toEqual({
			min: PLAYER_MIN,
			max: PLAYER_MIN,
		});
	});
});

describe("how the references and the video share the preview in 같이 보기 (#2543, #2991)", () => {
	const TALL = 9 / 16;
	const WIDE = 16 / 9;
	// of 1000: the head, the playbar on one line, the space over and under, and the names
	const room = 1000 - 42 - 44 - 14 - 26;
	/** The parts of the room the references (all columns) and the video take. */
	const parts = (vars: Record<string, string>) => ({
		columns: Number(vars["--beside-columns"]),
		references: Number(vars["--beside-references"]),
		video: Number(vars["--beside-video"]),
	});

	test("in one row the room goes to all of them alike, over bars of one height", () => {
		// 40 more for the bar and the time under a reference
		const one = besideLayout(1000, TALL, [TALL], false);
		expect(one.width).toBe(Math.ceil((room - 40) * 2 * TALL) + 10 + 24);
		expect(parts(one.vars)).toEqual({ columns: 1, references: 1, video: 1 });
		expect(one.vars["--beside-video-foot"]).toBe("40px");
		const three = besideLayout(1000, TALL, [TALL, TALL, TALL], false);
		expect(parts(three.vars)).toEqual({ columns: 3, references: 3, video: 1 });
		// a tall reference beside a wide video
		expect(besideLayout(1000, WIDE, [TALL], false).width).toBe(
			Math.ceil((room - 40) * (WIDE + TALL)) + 10 + 24,
		);
	});

	test("stacked, two take one column and three take two, and the video keeps the column's height", () => {
		// each of two rows 8 apart, with a name and a bar of its own
		const small = ((room + 26 - 8) / 2 - 26 - 40) * TALL;
		const two = besideLayout(1000, TALL, [TALL, TALL], true);
		expect(two.width).toBe(Math.ceil(room * TALL + small) + 10 + 24);
		expect(parts(two.vars)).toEqual({
			columns: 1,
			references: small,
			video: room * TALL,
		});
		expect(two.vars["--beside-video-foot"]).toBe("0px");
		const three = besideLayout(1000, TALL, [TALL, TALL, TALL], true);
		expect(three.width).toBe(Math.ceil(room * TALL + 2 * small) + 20 + 24);
		expect(parts(three.vars)).toMatchObject({
			columns: 2,
			references: 2 * small,
		});
	});

	test("stacked, a wide reference is no more than half as wide as the video", () => {
		const { vars } = besideLayout(1000, TALL, [TALL, WIDE], true);
		expect(parts(vars)).toEqual({
			columns: 1,
			references: (room * TALL) / 2,
			video: room * TALL,
		});
		expect(vars["--beside-references-max"]).toBe(`${(room * TALL) / 2}px`);
	});

	test("stacked beside a wide video, a tall reference has a third of the video's width, up to what fills its height", () => {
		const small = ((room + 26 - 8) / 2 - 26 - 40) * TALL;
		const two = besideLayout(1000, WIDE, [TALL, TALL], true);
		expect(two.width).toBe(Math.ceil(room * WIDE + small) + 10 + 24);
		expect(parts(two.vars)).toEqual({
			columns: 1,
			references: (room * WIDE) / 3,
			video: room * WIDE,
		});
		expect(two.vars["--beside-references-max"]).toBe(`${small}px`);
		const three = besideLayout(1000, WIDE, [TALL, TALL, TALL], true);
		expect(parts(three.vars).references).toBe((2 * room * WIDE) / 3);
		expect(three.vars["--beside-references-max"]).toBe(`${2 * small + 10}px`);
		// in a row nothing holds them back
		expect(
			besideLayout(1000, WIDE, [TALL], false).vars["--beside-references-max"],
		).toBe("none");
	});

	test("no height yet asks for the minimum", () => {
		expect(besideLayout(0, TALL, [TALL, TALL], true).width).toBe(PLAYER_MIN);
	});
});
