import { describe, expect, test } from "bun:test";
import type { RecordShot } from "../providers/reference/analysis-record.ts";
import {
	HARNESS_RULES,
	type HarnessMeasure,
	harnessBlockBox,
	harnessCardSpec,
	harnessFieldBytes,
	harnessFilter,
	harnessFrames,
	harnessSampleUs,
	harnessStockQuery,
} from "./harness.ts";

const canvas = { width: 1080, height: 1920, fps: 30 };

function shot(over: {
	size?: string | null;
	center?: { x: number; y: number } | null;
	motion?: string | null;
	subject?: string | null;
}): RecordShot {
	return {
		id: "shot_001",
		index: 1,
		start_us: 0,
		end_us: 1_000_000,
		framing: {
			shot_size: over.size === undefined ? "medium shot" : over.size,
			camera_angle: null,
			subject: over.subject === undefined ? "focus" : over.subject,
			position: null,
			center: over.center === undefined ? { x: 0.5, y: 0.5 } : over.center,
			face: null,
		},
		camera: {
			support: null,
			motion: over.motion === undefined ? "static" : over.motion,
			move: null,
			shake: null,
			zoom_per_s: null,
			pan_px_per_s: null,
			pan_dir_deg: null,
			rot_deg_per_s: null,
		},
		production: {
			kind: "cg_3d",
			confidence: null,
			origin: null,
			decided_by: null,
			role: null,
		},
	} as RecordShot;
}

const cell = (v: number) => [v, v, v] as const;
const measure: HarnessMeasure = {
	field: Array.from({ length: HARNESS_RULES.field.rows }, () =>
		Array.from({ length: HARNESS_RULES.field.cols }, () => cell(240)),
	),
	subject: [200, 120, 130],
};

describe("harness card length", () => {
	test("exactly the cut on the frame grid, never shorter", () => {
		expect(harnessFrames(0, 1_000_000, 30)).toBe(30);
		expect(harnessFrames(0, 433_333, 30)).toBe(13);
		expect(harnessFrames(100_000, 100_001, 30)).toBe(1);
		const spec = harnessCardSpec({
			shot: shot({}),
			measure,
			start_us: 1_033_333,
			end_us: 1_466_666,
			canvas,
		});
		expect(spec.frames).toBe(13);
		expect(spec.duration_us).toBeGreaterThanOrEqual(1_466_666 - 1_033_333 - 1);
	});
	test("reads the frame in the middle of the cut", () => {
		expect(harnessSampleUs(1_000_000, 2_000_000)).toBe(1_500_000);
		expect(harnessSampleUs(10, 11)).toBe(10);
	});
});

describe("harness card layout", () => {
	test("block size follows the shot size, centre follows the analysis", () => {
		const close = harnessBlockBox(shot({ size: "close-up" }), canvas);
		const full = harnessBlockBox(shot({ size: "full shot" }), canvas);
		expect(close?.w).toBe(Math.round(1080 * 0.7));
		expect(full?.w).toBe(Math.round(1080 * 0.38));
		const left = harnessBlockBox(shot({ center: { x: 0.2, y: 0.3 } }), canvas);
		expect(left && left.x + left.w / 2).toBeLessThan(540);
		expect(left && left.y + left.h / 2).toBeLessThan(960);
	});
	test("the block stays inside the canvas", () => {
		const edge = harnessBlockBox(shot({ center: { x: 1, y: 1 } }), canvas);
		expect(edge && edge.x + edge.w).toBeLessThanOrEqual(1080);
		expect(edge && edge.y + edge.h).toBeLessThanOrEqual(1920);
		expect(harnessBlockBox(shot({ center: null }), canvas)).toBeNull();
	});
	test("an unknown shot size uses the default width", () => {
		expect(harnessBlockBox(shot({ size: "dutch" }), canvas)?.w).toBe(540);
	});
	test("camera motion sets the zoom, a static camera has none", () => {
		const z = (motion: string | null) =>
			harnessCardSpec({
				shot: shot({ motion }),
				measure,
				start_us: 0,
				end_us: 500_000,
				canvas,
			}).zoom;
		expect(z("static")).toBe(0);
		expect(z("smooth_move")).toBeGreaterThan(z("static_with_subject_motion"));
		expect(z("never-seen")).toBe(HARNESS_RULES.zoom_default);
	});
	test("no subject colour means no block", () => {
		const spec = harnessCardSpec({
			shot: shot({}),
			measure: { ...measure, subject: null },
			start_us: 0,
			end_us: 500_000,
			canvas,
		});
		expect(spec.block).toBeNull();
		expect(harnessFilter(spec)).not.toContain("drawbox");
	});
	test("a stock picture is looked up only for a nameable subject", () => {
		expect(harnessStockQuery(shot({ subject: "focus" }))).toBeNull();
		expect(harnessStockQuery(shot({ subject: null }))).toBeNull();
		expect(harnessStockQuery(shot({ subject: "Matcha" }))).toBe("matcha");
	});
});

describe("harness card drawing", () => {
	const spec = harnessCardSpec({
		shot: shot({ motion: "smooth_move" }),
		measure,
		start_us: 0,
		end_us: 400_000,
		canvas,
	});
	test("field bytes are rgb24 of the field size", () => {
		expect(harnessFieldBytes(spec).length).toBe(
			HARNESS_RULES.field.cols * HARNESS_RULES.field.rows * 3,
		);
	});
	test("the filter carries the block colour, the zoom and the frame count", () => {
		const f = harnessFilter(spec);
		expect(f).toContain("color=0xc87882@");
		expect(f).toContain(`d=${spec.frames}`);
		expect(f).toContain(`1+${HARNESS_RULES.zoom.smooth_move}*on`);
		expect(f).toContain("s=1080x1920");
	});
	test("no caption text is ever drawn", () => {
		expect(harnessFilter(spec)).not.toContain("drawtext");
	});
});
