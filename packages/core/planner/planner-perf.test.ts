// Frame budget of the planner: time to plan one frame (segment lookup, keyframes, effects, cached text layout)
// on a 4,000-segment document and on the F1 four-split scene. 30 fps leaves 33.3 ms per frame for decode,
// plan and draw together; the bounds below are generous (they catch an accidental per-frame rebuild or
// re-layout, not machine noise). Numbers are printed for the record (README "측정").
import { expect, test } from "bun:test";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import {
	type Asset,
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { FOUR_SPLIT, fourSplitDocument } from "../test/fixtures/four-split.ts";
import { kinds, SHA } from "../test/fixtures/sample-document.ts";
import { createHarfBuzzLayouter } from "./harfbuzz.ts";
import { Planner, SegmentMap } from "./index.ts";

const TRACKS = 20;
const SEGMENTS = 200;
const SEG_US = 1_000_000;

const layouter = createHarfBuzzLayouter([
	{
		family: "Pretendard",
		weight: 600,
		data: await Bun.file(
			join(import.meta.dir, "../library/fonts/Pretendard-SemiBold.otf"),
		).arrayBuffer(),
	},
]);

/** 20 tracks x 200 one-second segments: 15 video tracks with keyframed x/opacity, 5 caption tracks. */
function bigDocument(): VideoDocument {
	const clip = createAsset(kinds, {
		id: "asset_long",
		kind: "video",
		source: { root: "project", path: "media/long.mp4", sha256: SHA },
		props: { duration_us: SEGMENTS * SEG_US, width: 1080, height: 1920 },
	});
	const texts: Asset[] = Array.from({ length: 40 }, (_, i) =>
		createAsset(kinds, {
			id: `txt_${i}`,
			kind: "text",
			props: {
				text: `자막 ${i}번, 한글 줄바꿈과 자간을 보는 문장`,
				font_weight: 600,
				font_size: 56,
			},
		}),
	);
	const tracks = Array.from({ length: TRACKS }, (_, t) => {
		const caption = t % 4 === 3;
		return createTrack({
			id: `trk_${t}`,
			type: "visual",
			layer: t,
			segments: Array.from({ length: SEGMENTS }, (_, s): Segment => {
				const base = createSegment(kinds, {
					id: `seg_${t}_${s}`,
					kind: caption ? "text" : "video",
					asset_id: caption ? `txt_${(t + s) % 40}` : "asset_long",
					at_us: s * SEG_US,
					duration_us: SEG_US,
					...(caption
						? {}
						: { source: { in_us: s * SEG_US, out_us: (s + 1) * SEG_US } }),
					props: caption
						? {
								y: 0.5,
								text_in: "rise",
								text_in_stagger_us: 30_000,
								text_in_duration_us: 250_000,
								text_in_rise: 0.3,
							}
						: { scale_x: 0.5, scale_y: 0.5 },
				});
				return caption
					? base
					: {
							...base,
							keyframes: {
								x: [
									{
										at_us: 0,
										value: -0.5,
										interp: "bezier",
										bezier: [0.4, 0, 0.2, 1],
									},
									{ at_us: 400_000, value: 0.5, interp: "linear" },
								],
								opacity: [
									{ at_us: 0, value: 0, interp: "linear" },
									{ at_us: 200_000, value: 1, interp: "hold" },
								],
							},
						};
			}),
		});
	});
	return {
		...createDocument({
			name: "big",
			id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
		}),
		assets: [clip, ...texts],
		tracks,
	};
}

function perFrameUs(p: Planner, frames: number[]): number {
	const t0 = performance.now();
	let ops = 0;
	for (const k of frames) ops += p.frame(k).ops.length;
	const us = ((performance.now() - t0) * 1000) / frames.length;
	expect(ops).toBeGreaterThan(0);
	return us;
}

test("frame budget: 4,000-segment document and the four-split scene", () => {
	const doc = bigDocument();
	expect(validateDocument(doc, kinds)).toEqual([]);
	const t0 = performance.now();
	const planner = new Planner(doc, { text: layouter });
	const buildMs = performance.now() - t0;
	const total = planner.frames;
	const seq = Array.from({ length: total }, (_, k) => k);
	// Cold: the first pass lays out each caption once (HarfBuzz) and caches it.
	const cold = perFrameUs(planner, seq);
	const warm = perFrameUs(planner, seq);
	const seekOrder = Array.from(
		{ length: 3000 },
		(_, i) => (i * 2654435761) % total,
	);
	const seek = perFrameUs(planner, seekOrder);
	const active = planner.frame(Math.floor(total / 2) + 10).ops.length;

	const four = new Planner(fourSplitDocument(), { text: layouter });
	const fourFrames = Array.from(
		{ length: 3000 },
		(_, i) => i % FOUR_SPLIT.frames,
	);
	const fourCold = perFrameUs(four, fourFrames.slice(0, FOUR_SPLIT.frames));
	const fourWarm = perFrameUs(four, fourFrames);
	const fourOps = four.frame(59).ops.length;

	// Incremental segment map vs a full rebuild, averaged over 200 trims of one segment (back and forth).
	const runner = new CommandRunner(kinds, createDefaultCommands());
	const edits = Array.from({ length: 2 }, (_, i) => {
		const r = runner.apply(
			doc,
			{
				type: "segment.trim",
				params: {
					segment_id: "seg_5_100",
					edge: "end",
					to_us: 100 * SEG_US + 400_000 + i * 200_000,
				},
			},
			{ actor: "human" },
		);
		expect(r.ok).toBe(true);
		return r;
	});
	const map = SegmentMap.build(doc);
	const ROUNDS = 200;
	const u0 = performance.now();
	for (let i = 0; i < ROUNDS; i++) {
		const r = edits[i % 2] as (typeof edits)[number];
		map.update(r.doc, r.changed_ids);
	}
	const updateUs = ((performance.now() - u0) * 1000) / ROUNDS;
	const f0 = performance.now();
	for (let i = 0; i < 20; i++) SegmentMap.build(doc);
	const fullMs = (performance.now() - f0) / 20;
	const budgetUs = 1e6 / 30;
	console.log(
		[
			`planner 4,000 segments (${TRACKS} tracks, ${active} ops per frame): build ${buildMs.toFixed(1)} ms;`,
			`per frame cold ${cold.toFixed(1)} µs, warm ${warm.toFixed(1)} µs, random seek ${seek.toFixed(1)} µs`,
			`(${((warm / budgetUs) * 100).toFixed(3)}% of 33.3 ms)`,
		].join(" "),
	);
	console.log(
		`planner four-split (${fourOps} ops, 29 glyphs): per frame cold ${fourCold.toFixed(1)} µs, warm ${fourWarm.toFixed(1)} µs (${((fourWarm / budgetUs) * 100).toFixed(3)}% of 33.3 ms)`,
	);
	console.log(
		`segment map after one trim: incremental ${updateUs.toFixed(1)} µs, full rebuild ${fullMs.toFixed(2)} ms`,
	);
	// Generous bounds: well under a frame.
	expect(warm).toBeLessThan(1000);
	expect(seek).toBeLessThan(1000);
	expect(fourWarm).toBeLessThan(1000);
	expect(cold).toBeLessThan(5000);
	expect(updateUs).toBeLessThan(fullMs * 1000);
});
