// A 복합 조각 document and the flat document it must look and sound like (#1368). Plainly fake: two video files, a
// sound file and a text in an inner timeline; the outer 조각 plays inner 0.5 s .. 3.5 s at speed 2, at half size and
// moved right, at 0.8 opacity and half volume. The flat document places the same inner 조각 on the outer time with the
// placement composed by hand, so the planner's nesting can be checked against plain 조각 (planner/compound.test.ts,
// apps/server/test/export-compound.test.ts).
import {
	type Asset,
	COMPOUND_KIND,
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type Props,
	type Segment,
	type Track,
	type VideoDocument,
} from "../../document/index.ts";
import { createDefaultKinds } from "../../kinds/index.ts";

const kinds = createDefaultKinds();

export const COMPOUND_CANVAS = {
	width: 640,
	height: 360,
	fps: { num: 30, den: 1 },
} as const;

/** File names of the made-up media, by asset id (the render test makes them with the pinned ffmpeg). */
export const COMPOUND_MEDIA = {
	"asset-inner-a": "inner-a.mp4",
	"asset-inner-b": "inner-b.mp4",
	"asset-inner-sound": "inner-sound.wav",
} as const;

const SHA = "c".repeat(64);
const file = (id: keyof typeof COMPOUND_MEDIA) => ({
	root: "project",
	path: `media/${COMPOUND_MEDIA[id]}`,
	sha256: SHA,
});

function mediaAssets(): Asset[] {
	return [
		createAsset(kinds, {
			id: "asset-inner-a",
			kind: "video",
			source: file("asset-inner-a"),
			props: { duration_us: 6_000_000, width: 640, height: 360 },
		}),
		createAsset(kinds, {
			id: "asset-inner-b",
			kind: "video",
			source: file("asset-inner-b"),
			props: { duration_us: 6_000_000, width: 640, height: 360 },
		}),
		createAsset(kinds, {
			id: "asset-inner-sound",
			kind: "audio",
			source: file("asset-inner-sound"),
			props: { duration_us: 6_000_000 },
		}),
		createAsset(kinds, {
			id: "asset-inner-text",
			kind: "text",
			props: { text: "FAKE", font_size: 48, color: "#FFEE00" },
		}),
	];
}

const seg = (
	id: string,
	kind: string,
	asset_id: string,
	at_us: number,
	duration_us: number,
	source?: { in_us: number; out_us: number },
	props: Props = {},
): Segment =>
	createSegment(kinds, {
		id,
		kind,
		asset_id,
		at_us,
		duration_us,
		...(source ? { source } : {}),
		props,
	});

/** The outer 조각's placement and sound, which the flat document composes by hand. */
const OUTER: Props = { x: 0.5, scale_x: 0.5, scale_y: 0.5, opacity: 0.8 };
const OUTER_VOLUME = 0.5;

/** The compound document: one main-track compound 조각 over a grey backdrop strip. */
export function compoundDocument(
	outer: { props?: Props; source?: { in_us: number; out_us: number } } = {},
): VideoDocument {
	const inner: Track[] = [
		createTrack({
			id: "inner-video",
			type: "visual",
			layer: 0,
			main: { magnet: true },
			segments: [
				seg("inner-a", "video", "asset-inner-a", 0, 2_000_000, {
					in_us: 0,
					out_us: 2_000_000,
				}),
				seg("inner-b", "video", "asset-inner-b", 2_000_000, 2_000_000, {
					in_us: 1_000_000,
					out_us: 3_000_000,
				}),
			],
		}),
		createTrack({
			id: "inner-text",
			type: "visual",
			layer: 1,
			segments: [
				seg("inner-t", "text", "asset-inner-text", 1_000_000, 2_000_000),
			],
		}),
		createTrack({
			id: "inner-sound",
			type: "audio",
			segments: [
				seg("inner-s", "audio", "asset-inner-sound", 0, 4_000_000, {
					in_us: 0,
					out_us: 4_000_000,
				}),
			],
		}),
	];
	const compound: Asset = {
		...createAsset(kinds, {
			id: "asset-compound",
			kind: COMPOUND_KIND,
			props: { duration_us: 4_000_000, width: 640, height: 360 },
		}),
		timeline: { tracks: inner },
	};
	const doc = createDocument({
		name: "fake-compound",
		id: "5eed0000-0000-4000-8000-00000000c0c0",
		canvas: COMPOUND_CANVAS,
	});
	return {
		...doc,
		assets: [...mediaAssets(), compound],
		tracks: [
			createTrack({
				id: "outer-main",
				type: "visual",
				layer: 0,
				main: { magnet: true },
				segments: [
					seg(
						"outer",
						COMPOUND_KIND,
						"asset-compound",
						0,
						1_500_000,
						outer.source ?? { in_us: 500_000, out_us: 3_500_000 },
						{ ...OUTER, volume: OUTER_VOLUME, ...(outer.props ?? {}) },
					),
				],
			}),
		],
	};
}

/**
 * The flat document the compound one must equal: the inner 조각 on the outer time (inner t = 0.5 s + 2 x outer t), the
 * placement composed (inner canvas = canvas, so x = 0.5 + 0.5 x inner x and scale 0.5 x inner scale), opacity and
 * volume multiplied.
 */
export function flatDocument(): VideoDocument {
	const doc = compoundDocument();
	const place = { ...OUTER };
	return {
		...doc,
		assets: mediaAssets(),
		tracks: [
			createTrack({
				id: "flat-video",
				type: "visual",
				layer: 0,
				segments: [
					seg(
						"flat-a",
						"video",
						"asset-inner-a",
						0,
						750_000,
						{ in_us: 500_000, out_us: 2_000_000 },
						{ ...place, volume: OUTER_VOLUME },
					),
					seg(
						"flat-b",
						"video",
						"asset-inner-b",
						750_000,
						750_000,
						{ in_us: 1_000_000, out_us: 2_500_000 },
						{ ...place, volume: OUTER_VOLUME },
					),
				],
			}),
			createTrack({
				id: "flat-text",
				type: "visual",
				layer: 1,
				segments: [
					seg(
						"flat-t",
						"text",
						"asset-inner-text",
						250_000,
						1_000_000,
						undefined,
						place,
					),
				],
			}),
			createTrack({
				id: "flat-sound",
				type: "audio",
				segments: [
					seg(
						"flat-s",
						"audio",
						"asset-inner-sound",
						0,
						1_500_000,
						{ in_us: 500_000, out_us: 3_500_000 },
						{ volume: OUTER_VOLUME },
					),
				],
			}),
		],
	};
}
