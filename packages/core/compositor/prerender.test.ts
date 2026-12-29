import { expect, test } from "bun:test";
import type { FramePlan, VideoOp } from "../planner/plan.ts";
import { pictureRequests } from "./draw.ts";
import { prerenderIdentity, removeFullyCoveredClips } from "./prerender.ts";

const video = (over: Partial<VideoOp> = {}): VideoOp => ({
	kind: "video" as const,
	layer: 0,
	segment_id: "clip-a",
	opacity: 1,
	source: "asset-a",
	source_us: 0,
	frame: 0,
	alpha: false,
	dst: { x: 0, y: 0, w: 320, h: 180 },
	...over,
});

const frame = (ops: FramePlan["ops"]): FramePlan => ({
	width: 320,
	height: 180,
	frame: 0,
	time_us: 0,
	fps: { num: 30, den: 1 },
	background: "#000000",
	ops,
});

test("prerender identity separates clip, effect, keyframe, global and coverage changes", () => {
	const base = frame([
		video(),
		{
			kind: "fill",
			layer: 1,
			segment_id: "cover",
			opacity: 1,
			dst: { x: 0, y: 0, w: 320, h: 180 },
			color: "#ffffff",
		},
	]);
	const identity = prerenderIdentity(base);
	expect(identity.clip_fingerprint).toBeString();
	expect(identity.effect_fingerprint).toBeString();
	expect(identity.keyframe_fingerprint).toBeString();
	expect(identity.global_settings_fingerprint).toBeString();
	expect(identity.coverage_fingerprint).toBeString();
	expect(prerenderIdentity(frame([video({ source_us: 1 })]))).not.toEqual(
		identity,
	);
	expect(
		prerenderIdentity(
			frame([
				video({ adjust: { brightness: 0.2 } }),
				...(base.ops.slice(1) as FramePlan["ops"]),
			]),
		),
	).not.toEqual(identity);
});

test("fully opaque canvas cover removes only clips before it", () => {
	const covered = frame([
		video(),
		{
			kind: "fill",
			layer: 1,
			segment_id: "cover",
			opacity: 1,
			dst: { x: 0, y: 0, w: 320, h: 180 },
			color: "#ffffff",
		},
	]);
	const result = removeFullyCoveredClips(covered);
	expect(result.removed_segment_ids).toEqual(["clip-a"]);
	expect(result.plan.ops.map((op) => op.segment_id)).toEqual(["cover"]);
	expect(pictureRequests(covered)).toEqual([]);
});

test("the last full cover also removes an intervening clip", () => {
	const result = removeFullyCoveredClips(
		frame([
			video({ segment_id: "under" }),
			{
				kind: "fill",
				layer: 1,
				segment_id: "first-cover",
				opacity: 1,
				dst: { x: 0, y: 0, w: 320, h: 180 },
				color: "#ffffff",
			},
			video({ segment_id: "between" }),
			{
				kind: "fill",
				layer: 2,
				segment_id: "last-cover",
				opacity: 1,
				dst: { x: 0, y: 0, w: 320, h: 180 },
				color: "#000000",
			},
		]),
	);
	expect(result.removed_segment_ids).toEqual(["under", "between"]);
});

test("partial, translucent and transformed covers preserve clips", () => {
	for (const fill of [
		{ x: 0, y: 0, w: 319, h: 180 },
		{ x: 0, y: 0, w: 320, h: 180, opacity: 0.5 },
	]) {
		const result = removeFullyCoveredClips(
			frame([
				video(),
				{
					kind: "fill",
					layer: 1,
					segment_id: "cover",
					opacity: fill.opacity ?? 1,
					dst: { x: fill.x, y: fill.y, w: fill.w, h: fill.h },
					color: "#ffffff",
					...(fill.opacity === undefined
						? { matrix: [1, 0, 0, 1, 1, 0] as const }
						: {}),
				},
			]),
		);
		expect(result.removed_segment_ids).toEqual([]);
	}
});
