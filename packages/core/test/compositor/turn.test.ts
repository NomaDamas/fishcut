import { describe, expect, test } from "bun:test";
import { quarterTurns, turnedSize, turnFrame } from "../../compositor/turn.ts";

describe("turning a decoded picture upright", () => {
	test("degrees become clockwise quarter turns", () => {
		expect([0, 90, 180, 270, 360, -90].map(quarterTurns)).toEqual([
			0, 1, 2, 3, 0, 3,
		]);
	});

	// #947, d9589d023. Rotated phone clips keep their upright dimensions after any full turns.
	test("display size is periodic and turning an upright picture back restores the coded dimensions", () => {
		for (let turns = -9; turns <= 9; turns++) {
			for (const w of [18, 480, 1080, 1920]) {
				for (const h of [32, 640, 1080, 2160]) {
					const rotation = quarterTurns(turns * 90);
					const upright = turnedSize(w, h, rotation);
					expect(upright).toEqual(turns % 2 === 0 ? [w, h] : [h, w]);
					expect(turnedSize(...upright, quarterTurns(-90 * turns))).toEqual([
						w,
						h,
					]);
					expect(quarterTurns(90 * turns + 360)).toBe(rotation);
				}
			}
		}
	});

	test("an odd turn swaps the size", () => {
		expect(turnedSize(3840, 2160, 1)).toEqual([2160, 3840]);
		expect(turnedSize(3840, 2160, 2)).toEqual([3840, 2160]);
		expect(turnedSize(3840, 2160, 3)).toEqual([2160, 3840]);
	});

	test("turnFrame draws the frame around the middle of a canvas of the turned size", () => {
		const calls: unknown[][] = [];
		const made: { w: number; h: number }[] = [];
		const out = turnFrame(
			{ displayWidth: 320, displayHeight: 180 },
			1,
			(w, h) => {
				made.push({ w, h });
				return {
					width: w,
					height: h,
					getContext: () => ({
						translate: (...a: number[]) => calls.push(["translate", ...a]),
						rotate: (a: number) => calls.push(["rotate", a]),
						drawImage: (_i: unknown, ...a: number[]) =>
							calls.push(["draw", ...a]),
					}),
				};
			},
		);
		expect(made).toEqual([{ w: 180, h: 320 }]);
		expect(out.width).toBe(180);
		expect(calls).toEqual([
			["translate", 90, 160],
			["rotate", Math.PI / 2],
			["draw", -160, -90],
		]);
	});
});
