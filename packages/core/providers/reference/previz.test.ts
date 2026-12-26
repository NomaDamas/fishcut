import { describe, expect, test } from "bun:test";
import type { RecordShot } from "./analysis-record.ts";
import {
	PREVIZ_RULES,
	previzFps,
	previzFrames,
	previzMotion,
	selectPrevizShots,
} from "./previz.ts";

type Over = {
	framing?: Partial<RecordShot["framing"]>;
	camera?: Partial<RecordShot["camera"]>;
	start_us?: number;
	end_us?: number;
	id?: string;
	index?: number;
};

function shot(o: Over = {}): RecordShot {
	return {
		id: o.id ?? "shot_001",
		index: o.index ?? 1,
		start_us: o.start_us ?? 0,
		end_us: o.end_us ?? 1_000_000,
		framing: {
			shot_size: "medium shot",
			camera_angle: null,
			subject: "focus",
			position: "centred",
			center: { x: 0.5, y: 0.5 },
			face: null,
			...o.framing,
		},
		camera: {
			support: "fixed",
			motion: "static",
			move: null,
			shake: null,
			zoom_per_s: 0,
			pan_px_per_s: 0,
			pan_dir_deg: 0,
			rot_deg_per_s: 0,
			...o.camera,
		},
		production: {
			kind: "live_action",
			confidence: null,
			origin: null,
			decided_by: null,
			role: null,
		},
	};
}

const cam = (c: Partial<RecordShot["camera"]>) => ({ ...shot().camera, ...c });

describe("what the camera does", () => {
	test("a static shot does not move", () => {
		const m = previzMotion(cam({}), 0.5);
		expect(m).toEqual({
			kind: "static",
			handheld: false,
			amount: null,
			dir: null,
		});
	});

	test("subject motion inside a static frame is not a camera move; a tiny pan speed without a label is noise", () => {
		expect(
			previzMotion(
				cam({ motion: "static_with_subject_motion", pan_px_per_s: 0.9 }),
				1,
			).kind,
		).toBe("static");
	});

	test("a pan moves the camera against the way the picture drifts", () => {
		const right = previzMotion(
			cam({
				support: "moving",
				motion: "smooth_move",
				move: "pan / track",
				pan_px_per_s: 40,
				pan_dir_deg: 0,
			}),
			1,
		);
		expect(right.kind).toBe("pan");
		expect(right.dir?.[0]).toBeLessThan(0);
		// the picture drifts down (90 deg): the camera rises
		const down = previzMotion(
			cam({
				motion: "smooth_move",
				move: "pan / track",
				pan_px_per_s: 40,
				pan_dir_deg: 90,
			}),
			1,
		);
		expect(down.dir?.[1]).toBeGreaterThan(0);
	});

	test("pan size grows with the measured speed from a floor and stops at the ceiling (480 px analysis width)", () => {
		const m = (px: number, secs: number) =>
			previzMotion(
				cam({
					motion: "smooth_move",
					move: "pan",
					pan_px_per_s: px,
					pan_dir_deg: 0,
				}),
				secs,
			);
		expect(m(1, 0.4).amount).toBe(PREVIZ_RULES.motion.pan.floor_frame_share);
		expect(m(240, 1).amount).toBeCloseTo(0.5, 5);
		expect(m(100000, 1).amount).toBe(PREVIZ_RULES.motion.pan.ceil_frame_share);
		expect(m(120, 1).amount).toBeCloseTo(0.25, 5);
	});

	test("push-in and pull-out: the label first, the sign of the zoom when there is none", () => {
		expect(
			previzMotion(
				cam({ motion: "smooth_move", move: "push-in", zoom_per_s: 0.02 }),
				1,
			).kind,
		).toBe("push-in");
		expect(
			previzMotion(
				cam({ motion: "smooth_move", move: "pull-out", zoom_per_s: -0.02 }),
				1,
			).kind,
		).toBe("pull-out");
		const unlabelled = previzMotion(
			cam({ motion: "smooth_move", zoom_per_s: -0.4 }),
			1,
		);
		expect(unlabelled.kind).toBe("pull-out");
		expect(unlabelled.amount).toBeCloseTo(0.4, 5);
	});

	test("a handheld shot is handheld whatever its move", () => {
		expect(
			previzMotion(cam({ support: "handheld", motion: "handheld_like" }), 1)
				.handheld,
		).toBe(true);
	});
});

describe("durations", () => {
	test("frames are the rounded edges' difference, so neighbours tile without drift", () => {
		const edges = [0, 366_667, 800_000, 1_233_333, 1_700_000];
		let sum = 0;
		for (let i = 1; i < edges.length; i++)
			sum += previzFrames(edges[i - 1] as number, edges[i] as number, 30);
		expect(sum).toBe(Math.round((1_700_000 * 30) / 1e6));
	});

	test("a shot lasts its length within one frame, and never less than one frame", () => {
		for (const [a, b] of [
			[0, 430_000],
			[1_000_000, 1_370_000],
			[5_000_000, 6_100_000],
		] as const)
			expect(
				Math.abs(previzFrames(a, b, 30) / 30 - (b - a) / 1e6),
			).toBeLessThanOrEqual(1 / 30);
		expect(previzFrames(0, 1000, 30)).toBe(1);
		expect(previzFrames(0, 1_000_000, 24)).toBe(24);
	});

	test("the frame rate: the asked one, else the source's, else the rules' default", () => {
		expect(previzFps(24, 30)).toBe(24);
		expect(previzFps(undefined, 25)).toBe(25);
		expect(previzFps(undefined, null)).toBe(PREVIZ_RULES.output.default_fps);
	});
});

describe("shot selection", () => {
	const shots = [1, 2, 3, 4].map((i) =>
		shot({
			id: `shot_00${i}`,
			index: i,
			start_us: (i - 1) * 500_000,
			end_us: i * 500_000,
		}),
	);

	test("selects by id, index and range, in shot order, and rejects an unknown shot", () => {
		expect(
			selectPrevizShots(shots, ["shot_003", "1"]).map((s) => s.id),
		).toEqual(["shot_001", "shot_003"]);
		expect(selectPrevizShots(shots, ["2-4"]).map((s) => s.id)).toEqual([
			"shot_002",
			"shot_003",
			"shot_004",
		]);
		expect(selectPrevizShots(shots, [])).toEqual([]);
		expect(() => selectPrevizShots(shots, ["shot_099"])).toThrow(/no shot/);
		expect(() => selectPrevizShots(shots, ["9"])).toThrow(/no shot/);
	});

	test("a range wider than the record is refused before any loop runs", () => {
		const t0 = performance.now();
		for (const bad of ["1-999999999", "0-3", "3-999999999", "999999999-1"])
			expect(() => selectPrevizShots(shots, [bad])).toThrow(/outside the/);
		expect(performance.now() - t0).toBeLessThan(50);
		expect(selectPrevizShots(shots, ["4-2"]).map((s) => s.id)).toEqual([
			"shot_002",
			"shot_003",
			"shot_004",
		]);
		expect(selectPrevizShots(shots, ["1-4", "2"]).length).toBe(4);
	});
});
