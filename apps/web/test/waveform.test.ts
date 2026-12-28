// Unit tests of the timeline waveform math (#1005) and the inspector's grouped keyframe toggle: which file span each
// pixel of a clip reads (trim, speed, any zoom), the clip's gain on top (fades, volume), the dB height scale, and
// the locked scale's ◆ adding or removing both axes together.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type Segment,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { toggleKeyframes } from "../src/features/edit/index.ts";
import type { Peaks } from "../src/shared/lib/peaks.ts";
import {
	DB_RANGE,
	heightOf,
	waveColumns,
} from "../src/widgets/timeline/lib/waveform.ts";

const kinds = createDefaultKinds();

function audioSegment(
	props: Segment["props"] = {},
	source = { in_us: 0, out_us: 2_000_000 },
	duration_us = 2_000_000,
): Segment {
	return createSegment(kinds, {
		id: "a",
		kind: "audio",
		asset_id: "m",
		at_us: 0,
		duration_us,
		source,
		props,
	});
}

/** 4 s of file at 100 peaks/s: silent the first second, full scale the second, half after. */
const peaks: Peaks = {
	rate: 100,
	values: Uint8Array.from({ length: 400 }, (_, i) =>
		i < 100 ? 0 : i < 200 ? 255 : 128,
	),
};

describe("waveColumns", () => {
	test("each pixel reads the file span under it; silence is 0, full scale is 1", () => {
		// 10 px per second: pixel 5 is 0.5..0.6 s (silent), pixel 15 is 1.5..1.6 s (full)
		const cols = waveColumns(audioSegment(), peaks, 10, 0, 20);
		expect(cols[5]).toBe(0);
		expect(cols[15]).toBe(1);
	});

	test("a trimmed clip reads from its source in point, and a faster clip covers more of the file", () => {
		const trimmed = audioSegment({}, { in_us: 1_000_000, out_us: 3_000_000 });
		expect(waveColumns(trimmed, peaks, 10, 0, 1)[0]).toBe(1); // file 1.0 s
		expect(waveColumns(trimmed, peaks, 10, 15, 1)[0]).toBeCloseTo(
			heightOf(128 / 255),
			5,
		); // file 2.5 s
		// 2x: 1 s of timeline is 2 s of file, so timeline 0.6 s is file 1.2 s
		const fast = audioSegment({}, { in_us: 0, out_us: 4_000_000 }, 2_000_000);
		expect(waveColumns(fast, peaks, 10, 6, 1)[0]).toBe(1);
	});

	test("zoomed past one bucket per pixel the shape stays smooth; zoomed out a pixel takes the loudest bucket", () => {
		const fine = waveColumns(audioSegment(), peaks, 2000, 1990, 20); // around 1.0 s
		for (let i = 1; i < fine.length; i++)
			expect((fine[i] ?? 0) >= (fine[i - 1] ?? 0)).toBe(true);
		// 1 px per second: pixel 0 is file 0..1 s plus the first bucket of the loud second
		const coarse = waveColumns(audioSegment(), peaks, 1, 1, 1);
		expect(coarse[0]).toBe(1);
	});

	test("the clip's gain shows: a fade in starts at 0, half volume is 6 dB lower", () => {
		const faded = audioSegment(
			{ fade_in_us: 2_000_000 },
			{ in_us: 1_000_000, out_us: 3_000_000 },
		);
		const cols = waveColumns(faded, peaks, 10, 0, 10);
		expect(cols[0]).toBeLessThan(cols[9] ?? 0);
		const half = waveColumns(
			audioSegment({ volume: 0.5 }, { in_us: 1_000_000, out_us: 3_000_000 }),
			peaks,
			10,
			0,
			1,
		);
		expect(half[0]).toBeCloseTo(1 - (20 * Math.log10(2)) / DB_RANGE, 5);
	});

	test("pixels past the clip's end are empty", () => {
		const cols = waveColumns(audioSegment(), peaks, 10, 18, 6);
		expect(cols[4]).toBe(0);
		expect(cols[5]).toBe(0);
	});
});

describe("heightOf", () => {
	test("dB scale over DB_RANGE: full scale 1, silence and below the range 0", () => {
		expect(heightOf(1)).toBe(1);
		expect(heightOf(0)).toBe(0);
		expect(heightOf(10 ** (-DB_RANGE / 20) / 2)).toBe(0);
		expect(heightOf(10 ** (-DB_RANGE / 40))).toBeCloseTo(0.5, 6);
		expect(heightOf(4)).toBe(1);
	});
});

describe("toggleKeyframes (the locked scale's ◆)", () => {
	const doc: VideoDocument = {
		...createDocument({
			name: "k",
			canvas: { width: 100, height: 100, fps: { num: 10, den: 1 } },
		}),
		assets: [
			createAsset(kinds, {
				id: "i",
				kind: "image",
				source: { root: "project", path: "a.png", sha256: "0".repeat(64) },
				props: { width: 10, height: 10 },
			}),
		],
		tracks: [
			createTrack({
				id: "v",
				type: "visual",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "s",
						kind: "image",
						asset_id: "i",
						at_us: 0,
						duration_us: 1_000_000,
						props: { scale_x: 2, scale_y: 2 },
					}),
				],
			}),
		],
	};
	const runner = new CommandRunner(kinds, createDefaultCommands());
	const seg = (d: VideoDocument) => d.tracks[0]?.segments[0] as Segment;
	const fallback = () => 1;

	test("adds both axes at the playhead, then removes both", () => {
		const on = runner.apply(
			doc,
			toggleKeyframes(doc, seg(doc), ["scale_x", "scale_y"], 500_000, fallback),
			{ actor: "human" },
		);
		expect(on.ok).toBe(true);
		expect(seg(on.doc).keyframes?.scale_x?.length).toBe(1);
		expect(seg(on.doc).keyframes?.scale_y?.length).toBe(1);
		const off = runner.apply(
			on.doc,
			toggleKeyframes(
				on.doc,
				seg(on.doc),
				["scale_x", "scale_y"],
				500_000,
				fallback,
			),
			{ actor: "human" },
		);
		expect(off.ok).toBe(true);
		expect(seg(off.doc).keyframes?.scale_x).toBeUndefined();
		expect(seg(off.doc).keyframes?.scale_y).toBeUndefined();
	});

	test("when only one axis has a keyframe there, the toggle removes it and adds none", () => {
		const one = runner.apply(
			doc,
			[
				{
					type: "keyframe.set",
					params: {
						segment_id: "s",
						prop: "scale_x",
						at_us: 500_000,
						value: 3,
					},
				},
			],
			{ actor: "human" },
		);
		const cmds = toggleKeyframes(
			one.doc,
			seg(one.doc),
			["scale_x", "scale_y"],
			500_000,
			fallback,
		);
		expect(cmds.map((c) => [c.type, c.params.prop])).toEqual([
			["keyframe.remove", "scale_x"],
		]);
	});
});
