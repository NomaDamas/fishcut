// The tab row's badge dots (#1737): which badged tabs the row hides, on which side.
import { expect, test } from "bun:test";
import { hiddenBadges } from "../src/shared/lib/tool-tab-edges.ts";

const visible = { left: 32, right: 352 };
const tab = (name: string, left: number, width = 15) => ({
	name,
	left,
	right: left + width,
});

test("a badge inside the visible span is hidden on no side", () => {
	expect(hiddenBadges(visible, [tab("검토", 300)])).toEqual({
		before: [],
		after: [],
	});
});

test("a badge past the end is hidden at the end, one before the start at the start", () => {
	expect(
		hiddenBadges(visible, [tab("앞", 10), tab("뒤", 400), tab("가운데", 100)]),
	).toEqual({ before: ["앞"], after: ["뒤"] });
});

test("a badge cut by an edge counts as hidden", () => {
	expect(hiddenBadges(visible, [tab("검토", 345)]).after).toEqual(["검토"]);
	expect(hiddenBadges(visible, [tab("검토", 25)]).before).toEqual(["검토"]);
});

test("a pixel of slack is not a cut", () => {
	expect(hiddenBadges(visible, [tab("검토", 337.5, 15)])).toEqual({
		before: [],
		after: [],
	});
});
