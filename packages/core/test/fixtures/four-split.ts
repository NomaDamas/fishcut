// The compositor bench scene (F1) as a current document: four 540x960 clips in the quadrants (each starting at a
// different source frame and looping, so clips 2-4 are two segments each), a 540x540 VP9-alpha clip in the
// middle and a Korean caption whose glyphs rise in one after another. The bench (scripts/proof/bench/
// compositor) plans and draws this document; the planner tests measure its frame budget.
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "../../document/build.ts";
import type { Segment, Track, VideoDocument } from "../../document/types.ts";
import { createDefaultKinds } from "../../kinds/index.ts";
import { frameStartUs } from "../../planner/time.ts";

export const FOUR_SPLIT = {
	width: 1080,
	height: 1920,
	fps: { num: 30, den: 1 },
	/** Output length in frames (2 s, the length of every bench fixture). */
	frames: 60,
	clips: ["clip-a", "clip-b", "clip-c", "clip-d"] as const,
	overlay: "overlay",
	/** Source frame each clip shows at output frame 0. */
	starts: [0, 7, 14, 21],
	caption:
		"네 칸 화면 위에 글자가 하나씩 떠오르는 자막, 한글 줄바꿈과 자간 시험",
	font: { family: "Pretendard", weight: 600, size: 64 },
	/** Caption box: left edge, first baseline, width, line height, letter spacing (px). */
	captionBox: {
		x: 90,
		y: 1560,
		maxWidth: 900,
		lineHeight: 84,
		letterSpacing: -1,
	},
	/** Caption lines with the Pretendard HarfBuzz layout (the box's vertical centre depends on it). */
	captionLines: 3,
	/** First baseline below the block top for Pretendard SemiBold 64px in an 84px line (F1 measured). */
	captionBaseline: 65,
};

const SHA = "0".repeat(64);

export interface FourSplitOptions {
	/** The animated caption (default on). */
	text?: boolean;
	/** The alpha clip (default on). */
	overlay?: boolean;
}

export function fourSplitDocument(o: FourSplitOptions = {}): VideoDocument {
	const kinds = createDefaultKinds();
	const F = FOUR_SPLIT;
	const fps = F.fps;
	const end = frameStartUs(F.frames, fps);
	const W = F.width;
	const H = F.height;
	const assets = [
		...F.clips.map((id) =>
			createAsset(kinds, {
				id,
				kind: "video",
				source: { root: "bench", path: `${id}.mp4`, sha256: SHA },
				props: {
					duration_us: end,
					width: 540,
					height: 960,
					has_audio: false,
				},
			}),
		),
	];
	const tracks: Track[] = [];
	const quad = [
		[-0.5, -0.5],
		[0.5, -0.5],
		[-0.5, 0.5],
		[0.5, 0.5],
	];
	F.clips.forEach((id, i) => {
		const start = frameStartUs(F.starts[i] ?? 0, fps);
		const [x, y] = quad[i] as [number, number];
		const place = { x, y, scale_x: 0.5, scale_y: 0.5 };
		const first = end - start;
		const segments: Segment[] = [
			createSegment(kinds, {
				id: `${id}-1`,
				kind: "video",
				asset_id: id,
				at_us: 0,
				duration_us: first,
				source: { in_us: start, out_us: end },
				props: place,
			}),
		];
		if (start > 0)
			segments.push(
				createSegment(kinds, {
					id: `${id}-2`,
					kind: "video",
					asset_id: id,
					at_us: first,
					duration_us: start,
					source: { in_us: 0, out_us: start },
					props: place,
				}),
			);
		tracks.push(
			createTrack({ id: `trk-${id}`, type: "visual", layer: i, segments }),
		);
	});
	if (o.overlay !== false) {
		assets.push(
			createAsset(kinds, {
				id: F.overlay,
				kind: "video",
				source: { root: "bench", path: `${F.overlay}.webm`, sha256: SHA },
				props: {
					duration_us: end,
					width: 540,
					height: 540,
					has_alpha: true,
					has_audio: false,
				},
			}),
		);
		tracks.push(
			createTrack({
				id: "trk-overlay",
				type: "visual",
				layer: 10,
				segments: [
					createSegment(kinds, {
						id: "overlay-1",
						kind: "video",
						asset_id: F.overlay,
						at_us: 0,
						duration_us: end,
						// 540 / (1080 fit of a square in 1080x1920) = 0.5
						props: { scale_x: 0.5, scale_y: 0.5 },
					}),
				],
			}),
		);
	}
	if (o.text !== false) {
		const b = F.captionBox;
		const size = F.font.size;
		assets.push(
			createAsset(kinds, {
				id: "caption",
				kind: "text",
				props: {
					text: F.caption,
					font_family: F.font.family,
					font_weight: F.font.weight,
					font_size: size,
					color: "#ffffff",
					align: "left",
					line_height: b.lineHeight / size,
					letter_spacing: b.letterSpacing / size,
					max_width: b.maxWidth / W,
				},
			}),
		);
		// Centre of the block whose left edge is b.x and whose first baseline is b.y.
		const top = b.y - F.captionBaseline;
		const cy = top + (F.captionLines * b.lineHeight) / 2;
		const at = frameStartUs(2, fps);
		tracks.push(
			createTrack({
				id: "trk-caption",
				type: "visual",
				layer: 20,
				segments: [
					createSegment(kinds, {
						id: "caption-1",
						kind: "text",
						asset_id: "caption",
						at_us: at,
						duration_us: end - at,
						props: {
							x: ((b.x + b.maxWidth / 2) / W) * 2 - 1,
							y: (cy / H) * 2 - 1,
							text_in: "rise",
							text_in_stagger_us: frameStartUs(1, fps),
							text_in_duration_us: frameStartUs(8, fps),
							text_in_rise: 24 / size,
						},
					}),
				],
			}),
		);
	}
	return {
		...createDocument({
			name: "four-split bench",
			id: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
			canvas: { width: W, height: H, fps },
		}),
		assets,
		tracks,
	};
}
