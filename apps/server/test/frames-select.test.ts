// Which frames `frames.render` draws: pure choices on synthetic documents, no renderer.
import { expect, test } from "bun:test";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { frameFileName, sheetLayout } from "../src/export/frames-report.ts";
import {
	FrameSelectError,
	pickFrames,
	screenTrack,
} from "../src/export/frames-select.ts";

const kinds = createDefaultKinds();
const asset = createAsset(kinds, {
	id: "asset_img",
	kind: "image",
	source: { root: "project", path: "a.png", sha256: "a".repeat(64) },
	props: { width: 64, height: 64 },
});

const segment = (id: string, at: number, duration: number) =>
	createSegment(kinds, {
		id,
		kind: "image",
		asset_id: "asset_img",
		at_us: at,
		duration_us: duration,
	});

function doc(
	tracks: ReturnType<typeof createTrack>[],
	extra: Partial<VideoDocument> = {},
): VideoDocument {
	return {
		...createDocument({
			name: "pick",
			id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
		}),
		canvas: { width: 64, height: 64, fps: { num: 30, den: 1 } },
		assets: [asset],
		tracks,
		...extra,
	};
}

const base = createTrack({
	id: "trk_base",
	type: "visual",
	layer: 0,
	segments: [segment("a", 0, 1_000_000), segment("b", 1_000_000, 2_000_000)],
});
const over = createTrack({
	id: "trk_over",
	type: "visual",
	layer: 1,
	segments: [segment("o", 500_000, 500_000)],
});

test("segments: first frame, the middle of each screen segment, last frame, each frame once and in time order", () => {
	const picked = pickFrames(doc([over, base]), { segments: true });
	expect(picked.map((p) => p.frame)).toEqual([0, 15, 60, 89]);
	expect(picked.map((p) => p.time_us)).toEqual([
		0, 500_000, 2_000_000, 2_966_667,
	]);
	expect(picked[1]?.picks).toEqual([{ kind: "segment", segment_id: "a" }]);
	expect(picked[0]?.picks).toEqual([{ kind: "first" }]);
	expect(picked[3]?.picks).toEqual([{ kind: "last" }]);
});

test("the screen track is the frame's, else the main track, else the lowest visual track with segments", () => {
	expect(screenTrack(doc([over, base]))?.id).toBe("trk_base");
	const main = { ...over, main: { magnet: false } };
	expect(screenTrack(doc([main, base]))?.id).toBe("trk_over");
	const framed = createTrack({
		id: "trk_screen",
		type: "visual",
		layer: 5,
		segments: [segment("s", 0, 1_000_000)],
	});
	expect(screenTrack(doc([base, framed], { frame: "letterbox" }))?.id).toBe(
		"trk_screen",
	);
	// the frame's screen track with no 조각 yet does not hide the rest of the document
	const empty = { ...framed, segments: [] };
	expect(screenTrack(doc([base, empty], { frame: "letterbox" }))?.id).toBe(
		"trk_base",
	);
	expect(screenTrack(doc([]))).toBeUndefined();
});

test("at: the frame holding the time, the end is the last frame, past the end is refused, same frame once", () => {
	const d = doc([base]);
	const picked = pickFrames(d, { at_us: [3_000_000, 100_000, 110_000] });
	expect(picked.map((p) => p.frame)).toEqual([3, 89]);
	expect(picked[0]?.picks).toEqual([
		{ kind: "at", time_us: 100_000 },
		{ kind: "at", time_us: 110_000 },
	]);
	expect(() => pickFrames(d, { at_us: [3_000_001] })).toThrow(FrameSelectError);
});

test("every: a grid from 0 and the last frame; a grid of too many frames is refused", () => {
	const d = doc([base]);
	expect(pickFrames(d, { every_us: 1_000_000 }).map((p) => p.frame)).toEqual([
		0, 30, 60, 89,
	]);
	const long = doc([
		createTrack({
			id: "t",
			type: "visual",
			layer: 0,
			segments: [segment("s", 0, 5_000_000)],
		}),
	]);
	expect(() => pickFrames(long, { every_us: 1 })).toThrow(/more than/);
});

test("a dense grid keeps the same frames and all the same times as individual requests", () => {
	const d = doc([base]);
	const step = 5000;
	const times = Array.from({ length: 600 }, (_, i) => i * step);
	const manual = pickFrames(d, { at_us: times });
	const grid = pickFrames(d, { every_us: step });
	expect(grid.map((p) => p.frame)).toEqual(manual.map((p) => p.frame));
	for (const [i, row] of grid.entries()) {
		const actual = row.picks.flatMap((p) =>
			p.kind === "every"
				? Array.from(
						{ length: p.count ?? 1 },
						(_, j) => p.time_us + j * (p.step_us ?? 0),
					)
				: [],
		);
		expect(actual).toEqual(
			manual[i]?.picks.flatMap((p) => (p.kind === "at" ? [p.time_us] : [])) ??
				[],
		);
	}
	expect(pickFrames(d, { every_us: 1 })).toHaveLength(90);
	expect(pickFrames(d, { every_us: 25_000 })[0]?.picks).toEqual([
		{ kind: "every", time_us: 0 },
		{ kind: "every", time_us: 25_000 },
	]);
});

test("a document with no picture track refuses segments; an empty document has nothing to pick", () => {
	const sound = createAsset(kinds, {
		id: "asset_snd",
		kind: "audio",
		source: { root: "project", path: "a.wav", sha256: "b".repeat(64) },
		props: { duration_us: 1_000_000 },
	});
	const audioOnly = {
		...doc([
			createTrack({
				id: "trk_a",
				type: "audio",
				segments: [
					createSegment(kinds, {
						id: "snd",
						kind: "audio",
						asset_id: "asset_snd",
						at_us: 0,
						duration_us: 1_000_000,
					}),
				],
			}),
		]),
		assets: [sound],
	};
	expect(() => pickFrames(audioOnly, { segments: true })).toThrow(
		/no screen track/,
	);
	expect(pickFrames(doc([]), { segments: true })).toEqual([]);
});

test("file names carry the place and the time; the sheet grid fits the longest side and the sheet width", () => {
	expect(frameFileName(0, 0)).toBe("001-0.000s.png");
	expect(frameFileName(11, 2_966_667)).toBe("012-2.967s.png");
	expect(sheetLayout(1080, 1920, 30)).toEqual({
		columns: 6,
		rows: 5,
		thumbWidth: 270,
		thumbHeight: 480,
	});
	expect(sheetLayout(1920, 1080, 3)).toEqual({
		columns: 3,
		rows: 1,
		thumbWidth: 480,
		thumbHeight: 270,
	});
	expect(sheetLayout(64, 64, 1)).toMatchObject({
		columns: 1,
		rows: 1,
		thumbWidth: 64,
	});
});
