// The turn and the shown size of a picture stream as ffprobe reports it (#1882). Streams are written the way ffprobe
// prints them: the Display Matrix `rotation` counts counterclockwise, the old `rotate` tag clockwise.
import { describe, expect, test } from "bun:test";
import { displayRotation, shownSize } from "./rotation.ts";

const matrix = (rotation: number) => ({
	side_data_list: [
		{ side_data_type: "DOVI configuration record" },
		{ side_data_type: "Display Matrix", rotation },
		{ side_data_type: "Ambient viewing environment" },
	],
});

describe("displayRotation", () => {
	test("turns the matrix's counterclockwise degrees into clockwise ones", () => {
		expect(displayRotation(matrix(-90))).toBe(90); // a phone held upright
		expect(displayRotation(matrix(90))).toBe(270); // the iPhone sample of #1882
		expect(displayRotation(matrix(180))).toBe(180);
		expect(displayRotation(matrix(-180))).toBe(180);
		expect(displayRotation(matrix(0))).toBe(0);
	});

	test("reads an old rotate tag as clockwise when there is no matrix", () => {
		expect(displayRotation({ tags: { rotate: "90" } })).toBe(90);
		expect(displayRotation({ tags: { rotate: "-90" } })).toBe(270);
		expect(displayRotation({ tags: { rotate: "270" } })).toBe(270);
	});

	test("the matrix wins over the tag, and a stream with neither is upright", () => {
		expect(displayRotation({ ...matrix(-90), tags: { rotate: "180" } })).toBe(
			90,
		);
		expect(displayRotation({})).toBe(0);
		expect(displayRotation({ tags: {} })).toBe(0);
		expect(displayRotation({ tags: { rotate: "sideways" } })).toBe(0);
	});
});

describe("shownSize", () => {
	const coded = { width: 3840, height: 2160 };

	// cb099ede4, 660e31321 (#1882): the same orientation can be reported as a clockwise tag or a counterclockwise display matrix.
	test("equivalent turns keep the displayed dimensions for different stream shapes", () => {
		for (const [width, height] of [
			[640, 480],
			[1080, 1920],
			[321, 321],
		] as const) {
			for (let quarter = -8; quarter <= 8; quarter++) {
				const rotation = quarter * 90;
				const expected =
					Math.abs(quarter % 2) === 1
						? { width: height, height: width }
						: { width, height };
				const tag = { width, height, tags: { rotate: String(rotation) } };
				expect(shownSize(tag), `tag ${rotation}`).toEqual(expected);
				expect(
					shownSize({ ...tag, tags: { rotate: "0" }, ...matrix(-rotation) }),
					`matrix ${-rotation}`,
				).toEqual(expected);
			}
		}
	});
	test("swaps the stored size for a quarter turn, either way", () => {
		expect(shownSize({ ...coded, ...matrix(90) })).toEqual({
			width: 2160,
			height: 3840,
		});
		expect(shownSize({ ...coded, ...matrix(-90) })).toEqual({
			width: 2160,
			height: 3840,
		});
		expect(shownSize({ ...coded, tags: { rotate: "90" } })).toEqual({
			width: 2160,
			height: 3840,
		});
	});

	test("keeps the stored size with no turn or a half turn", () => {
		expect(shownSize(coded)).toEqual(coded);
		expect(shownSize({ ...coded, ...matrix(0) })).toEqual(coded);
		expect(shownSize({ ...coded, ...matrix(180) })).toEqual(coded);
	});

	test("is undefined when the stream has no size", () => {
		expect(shownSize({ ...matrix(90) })).toBeUndefined();
		expect(shownSize({ width: 1920, ...matrix(90) })).toBeUndefined();
	});
});
