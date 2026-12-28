// Colour curves and colour wheels (features `color-curves`, `color-wheels`): the commands, the plan values and the
// compositor's pixel functions against the formulas of the local CapCut effects (worked out by hand in the comments).
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import {
	adjustPixels,
	curveFunction,
	curvesPixel,
	logWheelPixel,
	logWheelSetup,
	primaryWheelPixel,
} from "../compositor/index.ts";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { parseCurvePoints } from "../kinds/index.ts";
import { kinds, SHA } from "../test/fixtures/sample-document.ts";
import { Planner, type VideoOp } from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const INVERT = "0,1 0.33,0.67 0.67,0.33 1,0";
const STRAIGHT = "0,0 0.33,0.33 0.67,0.67 1,1";

function oneClip(): VideoDocument {
	const m = createAsset(kinds, {
		id: "m",
		kind: "video",
		source: { root: "project", path: "a.mp4", sha256: SHA },
		props: { duration_us: 10_000_000, width: 1080, height: 1080 },
	});
	const s: Segment = createSegment(kinds, {
		id: "s",
		kind: "video",
		asset_id: "m",
		at_us: 0,
		duration_us: 2_000_000,
		source: { in_us: 0, out_us: 2_000_000 },
		props: {},
	});
	return {
		...createDocument({
			name: "one",
			id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
		}),
		assets: [m],
		tracks: [createTrack({ id: "t", type: "visual", layer: 0, segments: [s] })],
	};
}
const seg = (doc: VideoDocument) => doc.tracks[0]?.segments[0] as Segment;
function apply(
	doc: VideoDocument,
	type: string,
	props: Record<string, unknown>,
) {
	return runner.apply(
		doc,
		{ type, params: { segment_id: "s", props } as never },
		{ actor: "human" },
	);
}
function ok(doc: VideoDocument, type: string, props: Record<string, unknown>) {
	const r = apply(doc, type, props);
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}
const near = (a: number, b: number, d = 1e-3) => Math.abs(a - b) <= d;
const nearAll = (a: readonly number[], b: readonly number[], d = 1e-3) =>
	a.every((v, i) => near(v, b[i] as number, d));

describe("curve text", () => {
	test("a chain of 3n+1 pairs with rising anchors is read; anything else is not", () => {
		expect(parseCurvePoints(STRAIGHT)).toEqual([
			0, 0, 0.33, 0.33, 0.67, 0.67, 1, 1,
		]);
		expect(parseCurvePoints("0,0 1,1")).toBeUndefined();
		expect(parseCurvePoints("0,0 0.3,0.3 0.6,0.6 1,1 1,1")).toBeUndefined();
		expect(parseCurvePoints("0,0 0.3,0.3 0.6,0.6 x,1")).toBeUndefined();
		expect(parseCurvePoints("0.5,0 0.3,0.3 0.6,0.6 0.2,1")).toBeUndefined();
	});
});

describe("curves pixel", () => {
	test("a straight line leaves a value, a straight inverse inverts it, ends continue straight", () => {
		const id = curveFunction(parseCurvePoints(STRAIGHT) as number[]);
		const inv = curveFunction(parseCurvePoints(INVERT) as number[]);
		for (const x of [0, 0.2, 0.5, 0.9, 1]) {
			expect(near(id(x), x, 2e-3)).toBe(true);
			expect(near(inv(x), 1 - x, 2e-3)).toBe(true);
		}
		expect(near(inv(1.1), -0.1, 2e-3)).toBe(true);
	});
	test("red, green and blue move by their own curve; luma adds the change it asks for on top", () => {
		const inv = curveFunction(parseCurvePoints(INVERT) as number[]);
		// red inverted: (0.4, 0.5, 0.6) -> (0.6, 0.5, 0.6)
		expect(
			nearAll(curvesPixel([0.4, 0.5, 0.6], { r: inv }), [0.6, 0.5, 0.6], 2e-3),
		).toBe(true);
		// luma inverted on a grey 0.3: luma becomes 0.7, so every channel +0.4
		expect(
			nearAll(curvesPixel([0.3, 0.3, 0.3], { y: inv }), [0.7, 0.7, 0.7], 2e-3),
		).toBe(true);
	});
});

describe("primary wheels", () => {
	const grey2 = (v: number) => [v, v, v] as [number, number, number];
	test("all at rest leaves the pixel", () => {
		expect(
			nearAll(primaryWheelPixel([0.2, 0.5, 0.7], {}), [0.2, 0.5, 0.7], 1e-9),
		).toBe(true);
	});
	test("red gain 0.5 doubles red (gain 1 + 0.5^2 * 4 = 2) and the luma wheel keeps the luma", () => {
		// red 0.2 -> 0.4, luma 0.2 -> 0.24252, minus that 0.04252 from every channel
		expect(
			nearAll(
				primaryWheelPixel(grey2(0.2), { wheel_gain_r: 0.5 }),
				[0.35748, 0.15748, 0.15748],
			),
		).toBe(true);
	});
	test("green gamma 1 (gamma 0.2) lifts green and the luma wheel keeps the luma", () => {
		// 0.5^0.2 = 0.870551, luma 0.765014, keep -0.265014
		expect(
			nearAll(
				primaryWheelPixel(grey2(0.5), { wheel_gamma_g: 1 }),
				[0.234986, 0.605537, 0.234986],
			),
		).toBe(true);
	});
	test("red offset 0.1 adds 0.1 to red", () => {
		expect(
			nearAll(
				primaryWheelPixel(grey2(0.5), { wheel_offset_r: 0.1 }),
				[0.6, 0.5, 0.5],
			),
		).toBe(true);
	});
	test("saturation offset -1 takes the colour to grey", () => {
		const [r, g, b] = primaryWheelPixel([0.8, 0.2, 0.2], {
			wheel_offset_s: -1,
		});
		expect(near(r, g, 1e-9) && near(g, b, 1e-9)).toBe(true);
	});
});

describe("log wheels", () => {
	test("all at rest is the identity, whatever the range", () => {
		for (const range of [
			{},
			{ log_range_down: 0.2, log_range_up: 0.9 },
			{ log_range_down: 0.5, log_range_up: 0.52 },
		]) {
			const setup = logWheelSetup(range as { [k: string]: number });
			for (const v of [0, 0.1, 0.3, 0.45, 0.6, 0.8, 1])
				expect(nearAll(logWheelPixel([v, v, v], setup), [v, v, v], 1e-6)).toBe(
					true,
				);
		}
	});
	test("a positive shadow lifts black to range_down * shadow (0.333 * 0.5)", () => {
		const out = logWheelPixel([0, 0, 0], logWheelSetup({ log_shadow_r: 0.5 }));
		expect(nearAll(out, [0.1665, 0, 0], 1e-4)).toBe(true);
	});
	test("a negative highlight scales white to 1 + h + 0.55 * 0.5 (0.775 at h = -0.5)", () => {
		const out = logWheelPixel(
			[1, 1, 1],
			logWheelSetup({ log_highlight_g: -0.5 }),
		);
		expect(near(out[1], 0.775, 1e-4) && near(out[0], 1, 1e-4)).toBe(true);
	});
	test("the curve has no jump where the cubic joins meet the ranges", () => {
		const setup = logWheelSetup({
			log_shadow_r: -0.4,
			log_midtone_r: 0.3,
			log_highlight_r: 0.5,
			log_offset_r: 0.02,
		});
		let last = logWheelPixel([0, 0, 0], setup)[0];
		for (let x = 0.001; x <= 1; x += 0.001) {
			const y = logWheelPixel([x, x, x], setup)[0];
			expect(Math.abs(y - last)).toBeLessThan(0.02);
			last = y;
		}
	});
});

describe("adjustPixels and the plan", () => {
	test("curves then wheels run in adjustPixels on 8-bit pixels", () => {
		const px = {
			data: Uint8ClampedArray.from([100, 100, 100, 255, 7, 7, 7, 0]),
			width: 2,
			height: 1,
		};
		adjustPixels(px, { curves: { r: parseCurvePoints(INVERT) as number[] } });
		expect(Math.abs((px.data[0] as number) - 155)).toBeLessThanOrEqual(1);
		expect(px.data[1]).toBe(100);
		expect(px.data[4]).toBe(7); // a transparent pixel is left alone
	});
	test("segment.set_curves and segment.set_wheels set fields, null takes one off, bad input is refused", () => {
		const a = ok(oneClip(), "segment.set_curves", {
			curve_r: INVERT,
			curve_y: STRAIGHT,
		});
		expect(seg(a).props).toMatchObject({ curve_r: INVERT, curve_y: STRAIGHT });
		expect(seg(a).edited?.["props.curve_r"]).toBe(true);
		expect(
			seg(ok(a, "segment.set_curves", { curve_r: null })).props.curve_r,
		).toBeUndefined();
		const b = ok(oneClip(), "segment.set_wheels", {
			wheel_gain_r: 0.5,
			log_shadow_g: -0.2,
			log_range_up: 0.7,
		});
		expect(seg(b).props).toMatchObject({
			wheel_gain_r: 0.5,
			log_shadow_g: -0.2,
			log_range_up: 0.7,
		});
		expect(apply(oneClip(), "segment.set_wheels", { wheel_gain_r: 2 }).ok).toBe(
			false,
		);
		expect(apply(oneClip(), "segment.set_wheels", { curve_r: INVERT }).ok).toBe(
			false,
		);
		expect(
			apply(oneClip(), "segment.set_curves", { curve_r: "nonsense" }).ok,
		).toBe(false);
	});
	test("the plan carries valid curves and the non-zero wheel sliders, and nothing when there are none", () => {
		const doc = ok(
			ok(oneClip(), "segment.set_curves", { curve_r: INVERT }),
			"segment.set_wheels",
			{ wheel_gain_r: 0.5, wheel_lift_g: 0, log_midtone_b: 0.3 },
		);
		const op = new Planner(doc)
			.frame(15)
			.ops.find((o) => o.kind === "video") as VideoOp;
		expect(op.adjust?.curves).toEqual({
			r: [0, 1, 0.33, 0.67, 0.67, 0.33, 1, 0],
		});
		expect(op.adjust?.wheels).toEqual({
			wheel_gain_r: 0.5,
			log_midtone_b: 0.3,
		});
		const none = new Planner(oneClip())
			.frame(15)
			.ops.find((o) => o.kind === "video") as VideoOp;
		expect(none.adjust).toBeUndefined();
	});
});
