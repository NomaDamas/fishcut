import { expect, test } from "bun:test";
import {
	ceilToFrameGrid,
	floorToFrameGrid,
	snapToFrameGrid,
} from "./frame-grid.ts";

test("strict bounds on CapCut's already-floored microsecond grid are idempotent", () => {
	for (const fps of [
		{ num: 30, den: 1 },
		{ num: 30000, den: 1001 },
	]) {
		const grid = (k: number) => Math.floor((k * 1000000 * fps.den) / fps.num);
		for (let k = 1; k < 120; k++) {
			const t = grid(k);
			expect(floorToFrameGrid(t, fps)).toBe(t);
			expect(ceilToFrameGrid(t, fps)).toBe(t);
			expect(ceilToFrameGrid(t + 1, fps)).toBe(grid(k + 1));
			expect(floorToFrameGrid(t - 1, fps)).toBe(grid(k - 1));
		}
	}
	expect(floorToFrameGrid(8800000 / 1.1, { num: 30, den: 1 })).toBe(8000000);
});

test("an unrepresentable next stored boundary reports an error", () => {
	const fps = { num: 24000, den: 1001 };
	expect(() =>
		snapToFrameGrid(Number.MAX_SAFE_INTEGER, { num: 24, den: 1 }),
	).toThrow(RangeError);
	expect(() => ceilToFrameGrid(Number.MAX_SAFE_INTEGER, fps)).toThrow(
		RangeError,
	);
	expect(floorToFrameGrid(Number.MAX_SAFE_INTEGER, fps)).toBe(9007199254720333);
});
