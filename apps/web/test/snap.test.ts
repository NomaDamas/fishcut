// 자동 스냅 (#1720): the pure maths of the timeline's drag. What an edge sticks to, how near it must come (pixels, so
// the zoom decides the time), which edge and which target win, and where the drag lands once the edit has put the
// time on a frame. The drag itself on a screen is edit-keys.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { frameAtUs, frameStartUs } from "@fishcut/core/planner";
import { sampleDocument } from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	nearestStick,
	placedByCore,
	SNAP_THRESHOLD_PX,
	snapDrag,
	snapTargets,
} from "../src/widgets/timeline/lib/snap.ts";

const FPS = { num: 30, den: 1 };
/** The frame start of a time, as `snapToFrame` puts it. */
const toFrame = (us: number) =>
	frameStartUs(frameAtUs(Math.max(0, Math.round(us)), FPS), FPS);
const FRAME = 1_000_000 / 30;
/** 10 px at 160 px per second. */
const REACH_160 = (SNAP_THRESHOLD_PX / 160) * 1e6;

describe("what an edge sticks to", () => {
	test("0, the playhead and the start and end of every clip on every track but the dragged one", () => {
		const doc = sampleDocument();
		// seg_title (0-1.5 s, captions), the main track's a (0-2 s) and b (2-4 s) and the narration (0-4 s)
		expect(snapTargets(doc, "seg_title", 3_300_000)).toEqual([
			0, 2_000_000, 3_300_000, 4_000_000,
		]);
		expect(snapTargets(doc, "seg_clip_b", 0)).toEqual([
			0, 1_500_000, 2_000_000, 4_000_000,
		]);
	});

	test("the playhead is not a target where it stands on the dragged clip's own edge (a trim leaves it there)", () => {
		const doc = sampleDocument();
		const frame = frameStartUs(1, doc.canvas.fps);
		// seg_clip_b is 2-4 s; the playhead on its start, its end, or the last frame inside its end (an end trim's spot)
		for (const head of [2_000_000, 4_000_000, 4_000_000 - frame])
			expect(snapTargets(doc, "seg_clip_b", head)).toEqual([
				0, 1_500_000, 2_000_000, 4_000_000,
			]);
		// anywhere else, in the clip or out of it, it is one
		expect(snapTargets(doc, "seg_clip_b", 3_000_000)).toContain(3_000_000);
		expect(snapTargets(doc, "seg_clip_b", 4_000_000 - 2 * frame)).toContain(
			4_000_000 - 2 * frame,
		);
		expect(snapTargets(doc, "seg_clip_b", 3_300_000)).toContain(3_300_000);
	});

	test("the playhead on the clip's own edge stays a target where another clip has an edge at that time too", () => {
		const doc = sampleDocument();
		// seg_clip_a ends at 2 s where seg_clip_b starts: dragging b with the playhead at 2 s still has a's end
		expect(snapTargets(doc, "seg_clip_b", 2_000_000)).toContain(2_000_000);
		// and dragging seg_title (0-1.5 s) with the playhead on its own start, 0, still has 0
		expect(snapTargets(doc, "seg_title", 0)).toContain(0);
	});

	test("a locked or hidden track's clips are targets too", () => {
		const doc = sampleDocument();
		const closed = {
			...doc,
			tracks: doc.tracks.map((t) =>
				t.id === "trk_text" ? { ...t, locked: true, hidden: true } : t,
			),
		};
		expect(snapTargets(closed, "seg_clip_a", 0)).toContain(1_500_000);
	});
});

describe("how near an edge must come", () => {
	test("within the threshold in pixels it sticks, beyond it does not, exactly on it does", () => {
		expect(nearestStick([1_000_000], [1_050_000], 160)).toEqual({
			shift: 50_000,
			edge: 0,
			target: 1_050_000,
		});
		expect(
			nearestStick([1_000_000], [1_000_000 + REACH_160], 160),
		).not.toBeNull();
		expect(
			nearestStick([1_000_000], [1_000_000 + REACH_160 + 1], 160),
		).toBeNull();
	});

	test("the zoom decides the time: the same gap sticks zoomed out and not zoomed in", () => {
		expect(nearestStick([1_000_000], [1_150_000], 160)).toBeNull();
		expect(nearestStick([1_000_000], [1_150_000], 40)).not.toBeNull();
	});

	test("with no target, or none in reach, nothing sticks", () => {
		expect(nearestStick([1_000_000], [], 160)).toBeNull();
		expect(nearestStick([1_000_000], [5_000_000], 160)).toBeNull();
	});

	test("the nearest target wins, and of two edges the one nearer its target", () => {
		expect(nearestStick([1_000_000], [940_000, 1_030_000], 160)?.target).toBe(
			1_030_000,
		);
		expect(
			nearestStick([500_000, 1_300_000], [1_000_000, 1_310_000], 160),
		).toEqual({ shift: 10_000, edge: 1, target: 1_310_000 });
	});

	test("equal distances go to the first edge", () => {
		expect(
			nearestStick([1_000_000, 2_000_000], [990_000, 2_010_000], 160)?.edge,
		).toBe(0);
	});
});

describe("who places the clip", () => {
	const doc = sampleDocument();
	const track = (id: string) => doc.tracks.find((t) => t.id === id);
	const main = (over: { magnet: boolean; locked?: boolean }) => {
		const base = track("trk_main");
		if (!base) throw new Error("no main track");
		return {
			...base,
			main: { magnet: over.magnet },
			locked: over.locked ?? false,
		};
	};

	test("core places it on a main track while its magnet works, the pointer on any other", () => {
		expect(placedByCore(main({ magnet: true }))).toBe(true);
		expect(placedByCore(main({ magnet: false }))).toBe(false);
		expect(placedByCore(main({ magnet: true, locked: true }))).toBe(false);
		expect(placedByCore(track("trk_text"))).toBe(false);
		expect(placedByCore(undefined)).toBe(false);
	});
});

describe("where a drag lands", () => {
	const clip = { at_us: 500_000, duration_us: 800_000 };

	test("a move sticks the start to a target within reach, and the guide stands there", () => {
		const r = snapDrag({
			kind: "move",
			...clip,
			dt: 537_500,
			targets: [0, 1_000_000],
			pxPerSecond: 160,
			toFrame,
		});
		expect(r).toEqual({ to: 1_000_000, stuck: 1_000_000 });
	});

	test("a move may stick the end instead: the clip's start follows, the guide stands on the end", () => {
		const r = snapDrag({
			kind: "move",
			...clip,
			dt: 708_000,
			targets: [2_000_000],
			pxPerSecond: 160,
			toFrame,
		});
		expect(r).toEqual({ to: 1_200_000, stuck: 2_000_000 });
	});

	test("a clip that is not a whole number of frames long: the end sticks to within a frame and the guide reads the frame the edit used", () => {
		const duration_us = 850_000;
		const r = snapDrag({
			kind: "move",
			at_us: 0,
			duration_us,
			dt: 1_160_000,
			targets: [2_000_000],
			pxPerSecond: 160,
			toFrame,
		});
		expect(r.to).toBe(1_150_000);
		// the edit floors the start to its frame, so the end lands just short of the target
		expect(r.stuck).toBe(toFrame(1_150_000) + duration_us);
		expect(2_000_000 - (r.stuck ?? 0)).toBeGreaterThanOrEqual(0);
		expect(2_000_000 - (r.stuck ?? 0)).toBeLessThan(FRAME);
	});

	test("a trim sticks the edge it drags and no other", () => {
		const end = snapDrag({
			kind: "end",
			at_us: 0,
			duration_us: 1_000_000,
			dt: 1_010_000,
			targets: [2_000_000, 0],
			pxPerSecond: 160,
			toFrame,
		});
		expect(end).toEqual({ to: 2_000_000, stuck: 2_000_000 });
		// the same press as a move would stick the clip's end to the target, a start trim looks at the start only
		const input = {
			at_us: 1_000_000,
			duration_us: 1_000_000,
			dt: 5_000,
			targets: [2_005_000],
			pxPerSecond: 160,
			toFrame,
		};
		expect(snapDrag({ ...input, kind: "move" }).stuck).not.toBeNull();
		expect(snapDrag({ ...input, kind: "start" })).toEqual({
			to: 1_005_000,
			stuck: null,
		});
	});

	test("nothing in reach, or the targets withheld (자동 스냅 off, or core places the clip), leaves the pointer's own place", () => {
		const input = {
			kind: "move" as const,
			...clip,
			dt: 537_500,
			pxPerSecond: 160,
			toFrame,
		};
		expect(snapDrag({ ...input, targets: [] })).toEqual({
			to: 1_037_500,
			stuck: null,
		});
		expect(snapDrag({ ...input, targets: [3_000_000] })).toEqual({
			to: 1_037_500,
			stuck: null,
		});
	});
});
