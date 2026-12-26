// The AC-3 sample frames: evenly spread frames plus the first frames where a visual segment comes in, so a
// one-frame-late export shows up even in a short that holds still between cuts.
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	type Segment,
	type Track,
} from "../../../packages/core/document/index.ts";
import { changeFrames, changeTimes, sampleTimes } from "../lib/export-check.ts";

const seg = (id: string, at: number): Segment => ({
	id,
	kind: "text",
	asset_id: "m",
	at_us: at,
	duration_us: 500_000,
	timing: "measured",
	props: {},
});
const track = (
	id: string,
	segments: Segment[],
	extra: Partial<Track> = {},
): Track => ({
	id,
	type: "visual",
	name: id,
	layer: 0,
	muted: false,
	hidden: false,
	locked: false,
	segments,
	...extra,
});

describe("AC-3 sample frames", () => {
	test("changeTimes: the frame before and the first frame of each segment start, spread, no frame 0, no hidden track", () => {
		const doc = {
			...createDocument({ name: "t" }),
			tracks: [
				track("a", [seg("s0", 0), seg("s1", 1_000_000), seg("s2", 2_010_000)]),
				track("h", [seg("s3", 1_500_000)], { hidden: true, layer: 1 }),
			],
		};
		// 1.0 s -> frame 30, 2.01 s -> frame 61 (the first frame starting at or after it); and the frames before
		expect(changeTimes(doc, 90, 30, 6)).toEqual(
			[29, 30, 60, 61].map((k) => Math.round(((k - 0.5) / 30) * 1e4) / 1e4),
		);
		expect(changeTimes(doc, 90, 30, 1)).toHaveLength(2);
		// the same frames as indices (AC-9 reads frames by index)
		expect(changeFrames(doc, 90, 30, 6)).toEqual([29, 30, 60, 61]);
		expect(sampleTimes(90, 30, 3)).toHaveLength(3);
	});
});

// cddd88245 (#947): the selected frames must expose a one-frame shift in either direction on an otherwise still scene.
test("a one-frame early or late cut changes at least one sampled frame", () => {
	for (const fps of [24, 25, 30, 60, 30000 / 1001]) {
		const frames = 160;
		for (let cut = 2; cut < frames - 2; cut += 7) {
			const at = Math.floor(((cut - 0.25) * 1_000_000) / fps);
			const doc = {
				...createDocument({ name: "single cut" }),
				tracks: [track("visual", [seg("caption", at)])],
			};
			const probes = changeFrames(doc, frames, fps, 1);
			for (const shifted of [cut - 1, cut + 1]) {
				const detectable = probes.some(
					(frame) => frame >= cut !== frame >= shifted,
				);
				expect(detectable, JSON.stringify({ fps, cut, shifted, probes })).toBe(
					true,
				);
			}
		}
	}
});
