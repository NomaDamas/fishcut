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
	PLAYER_MIN,
	tallPairWidth,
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

	test("the two pictures of 같이 보기 stand at one height in a column just wide enough for both (#2543)", () => {
		// 1000 tall, less the head, the padding, the playbar, the names (32) and the row under them (78)
		const tall = 1000 - 42 - 24 - 44 - 32 - 78;
		expect(tallPairWidth(1000, 9 / 16, 9 / 16)).toBe(
			Math.ceil(tall * (18 / 16)) + 48,
		);
		// a wide video beside a tall reference
		expect(tallPairWidth(1000, 16 / 9, 9 / 16)).toBe(
			Math.ceil(tall * (16 / 9 + 9 / 16)) + 48,
		);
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
