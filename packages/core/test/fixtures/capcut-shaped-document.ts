// A synthetic CapCut-shaped document (#1298): a draft as the CapCut codec would import it. Every node keeps CapCut's
// own fields in its `capcut` field, ids are CapCut-style uppercase UUIDs, a sticker the core cannot draw is a `capcut`
// 조각, and fields CapCut may add later sit next to the known ones. All names and values are made up for the tests;
// nothing comes from a real draft.

import type {
	CapcutFields,
	Props,
	VideoDocument,
} from "../../document/types.ts";
import { DOCUMENT_VERSION } from "../../document/types.ts";
import { kinds } from "./sample-document.ts";

/** The kind's defaults under `given`, as the codec fills the props it does not map. */
function segmentProps(kind: string, given: Props = {}): Props {
	return { ...kinds.get(kind)?.segmentDefaults(), ...given };
}

function assetProps(kind: string, given: Props = {}): Props {
	return { ...kinds.get(kind)?.assetDefaults(), ...given };
}

export const CAPCUT_DOC_ID = "00000000-0000-4000-8000-0000000000d0";
export const FAKE_SHA = "c".repeat(64);

/** Ids: tracks, 조각 and assets in CapCut's uppercase UUID form. */
export const CC = {
	mainTrack: "0000000A-0000-4000-8000-000000000001",
	textTrack: "0000000A-0000-4000-8000-000000000002",
	stickerTrack: "0000000A-0000-4000-8000-000000000003",
	audioTrack: "0000000A-0000-4000-8000-000000000004",
	clipA: "0000000B-0000-4000-8000-000000000001",
	clipB: "0000000B-0000-4000-8000-000000000002",
	caption: "0000000B-0000-4000-8000-000000000003",
	sticker: "0000000B-0000-4000-8000-000000000004",
	music: "0000000B-0000-4000-8000-000000000005",
	clipAAsset: "0000000C-0000-4000-8000-000000000001",
	clipBAsset: "0000000C-0000-4000-8000-000000000002",
	captionAsset: "0000000C-0000-4000-8000-000000000003",
	stickerAsset: "0000000C-0000-4000-8000-000000000004",
	musicAsset: "0000000C-0000-4000-8000-000000000005",
} as const;

/** CapCut's per-조각 fields as they look in a draft (fake values; `fake_future_*` stands for a field CapCut adds later). */
function segmentFields(
	n: number,
	start: number,
	duration: number,
	source: { readonly start: number; readonly duration: number } | null,
): CapcutFields {
	return {
		clip: {
			alpha: 1.0,
			flip: { horizontal: false, vertical: false },
			rotation: 0.0,
			rotation3d: [],
			scale: { x: 1.0, y: 1.0 },
			transform: { x: 0.0, y: -0.20833333333333337 },
		},
		enable_lut: true,
		enable_color_wheels: true,
		hdr_settings: n % 2 === 0 ? { intensity: 1.0, mode: 1, nits: 1000 } : null,
		render_index: n,
		track_render_index: n,
		target_timerange: { start, duration },
		source_timerange: source,
		render_timerange: { start: 0, duration: 0 },
		speed: 1.0,
		volume: 1.0,
		visible: true,
		source: "segmentsourcenormal",
		group_id: "",
		responsive_layout: {
			enable: false,
			horizontal_pos_layout: 0,
			size_layout: 0,
			target_follow: "",
			vertical_pos_layout: 0,
		},
		owned_entries: [
			{ list: "speeds", value: { id: `FAKE-SPEED-${n}`, mode: 0, speed: 1.0 } },
			{
				list: "canvases",
				value: { id: `FAKE-CANVAS-${n}`, type: "canvas_color", blur: 0.0 },
			},
		],
		fake_future_segment_field: { nested: [1, 2.5, "x", null, true] },
	};
}

export function capcutShapedDocument(): VideoDocument {
	return {
		schema: "fishcut.video-document",
		version: DOCUMENT_VERSION,
		id: CAPCUT_DOC_ID,
		name: "fishcut-test-capcut-shaped",
		canvas: { width: 1080, height: 1920, fps: { num: 30, den: 1 } },
		tracks: [
			{
				id: CC.mainTrack,
				type: "visual",
				name: "",
				layer: 0,
				muted: false,
				hidden: false,
				locked: false,
				main: { magnet: true },
				segments: [
					{
						id: CC.clipA,
						kind: "video",
						asset_id: CC.clipAAsset,
						at_us: 0,
						duration_us: 3_000_000,
						source: { in_us: 1_000_000, out_us: 4_000_000 },
						timing: "measured",
						props: segmentProps("video"),
						capcut: segmentFields(0, 0, 3_000_000, {
							start: 1_000_000,
							duration: 3_000_000,
						}),
					},
					{
						id: CC.clipB,
						kind: "video",
						asset_id: CC.clipBAsset,
						at_us: 3_000_000,
						duration_us: 2_000_000,
						source: { in_us: 0, out_us: 2_000_000 },
						timing: "measured",
						props: segmentProps("video"),
						capcut: segmentFields(1, 3_000_000, 2_000_000, {
							start: 0,
							duration: 2_000_000,
						}),
					},
				],
				capcut: {
					type: "video",
					flag: 0,
					attribute: 0,
					is_default_name: true,
					fake_future_track_field: "kept",
				},
			},
			{
				id: CC.textTrack,
				type: "visual",
				name: "",
				layer: 1,
				muted: false,
				hidden: false,
				locked: false,
				segments: [
					{
						id: CC.caption,
						kind: "text",
						asset_id: CC.captionAsset,
						at_us: 500_000,
						duration_us: 2_000_000,
						timing: "measured",
						props: segmentProps("text"),
						capcut: {
							...segmentFields(2, 500_000, 2_000_000, null),
							speed: 1.0,
						},
					},
				],
				capcut: { type: "text", flag: 0, attribute: 0, is_default_name: true },
			},
			{
				id: CC.stickerTrack,
				type: "visual",
				name: "",
				layer: 2,
				muted: false,
				hidden: false,
				locked: false,
				segments: [
					{
						id: CC.sticker,
						kind: "capcut",
						asset_id: CC.stickerAsset,
						at_us: 1_000_000,
						duration_us: 1_500_000,
						timing: "measured",
						props: segmentProps("capcut"),
						capcut: {
							...segmentFields(3, 1_000_000, 1_500_000, null),
						},
					},
				],
				capcut: {
					type: "sticker",
					flag: 0,
					attribute: 0,
					is_default_name: true,
				},
			},
			{
				id: CC.audioTrack,
				type: "audio",
				name: "",
				muted: false,
				hidden: false,
				locked: false,
				segments: [
					{
						id: CC.music,
						kind: "audio",
						asset_id: CC.musicAsset,
						at_us: 0,
						duration_us: 5_000_000,
						source: { in_us: 0, out_us: 5_000_000 },
						timing: "measured",
						props: segmentProps("audio"),
						capcut: {
							...segmentFields(4, 0, 5_000_000, {
								start: 0,
								duration: 5_000_000,
							}),
							clip: null,
							volume: 0.5011872336272722,
						},
					},
				],
				capcut: { type: "audio", flag: 0, attribute: 0, is_default_name: true },
			},
		],
		assets: [
			{
				id: CC.clipAAsset,
				kind: "video",
				name: "clip-a.mp4",
				source: { root: "project", path: "media/clip-a.mp4", sha256: FAKE_SHA },
				props: assetProps("video", {
					duration_us: 8_000_000,
					width: 1080,
					height: 1920,
				}),
				capcut: {
					type: "video",
					path: "/fake-home/Movies/clip-a.mp4",
					duration: 8_000_000,
					width: 1080,
					height: 1920,
					crop: {
						lower_left_x: 0.0,
						lower_left_y: 1.0,
						upper_right_x: 1.0,
						upper_right_y: 0.0,
					},
					check_flag: 62978047,
					category_name: "local",
				},
			},
			{
				id: CC.clipBAsset,
				kind: "video",
				name: "clip-a.mp4",
				source: { root: "project", path: "media/clip-a.mp4", sha256: FAKE_SHA },
				props: assetProps("video", {
					duration_us: 8_000_000,
					width: 1080,
					height: 1920,
				}),
				capcut: {
					type: "video",
					path: "/fake-home/Movies/clip-a.mp4",
					duration: 8_000_000,
					check_flag: 62978047,
				},
			},
			{
				id: CC.captionAsset,
				kind: "text",
				props: assetProps("text", { text: "가짜 자막" }),
				capcut: {
					type: "subtitle",
					// CapCut keeps the styled text as JSON inside a string; the codec writes this original back
					content:
						'{"styles":[{"fill":{"content":{"solid":{"color":[1,1,1]}}},"range":[0,5]}],"text":"가짜 자막"}',
					words: { end_time: [], start_time: [], text: [] },
				},
			},
			{
				id: CC.stickerAsset,
				kind: "capcut",
				props: {},
				capcut: {
					list: "stickers",
					type: "sticker",
					resource_id: "fake-resource-0001",
					path: "/fake-home/Movies/CapCut/User Data/Cache/fake-sticker",
				},
			},
			{
				id: CC.musicAsset,
				kind: "audio",
				name: "fake-music.mp3",
				source: {
					root: "project",
					path: "media/fake-music.mp3",
					sha256: FAKE_SHA,
				},
				props: assetProps("audio", { duration_us: 9_000_000 }),
				capcut: { type: "music", name: "fake-music", duration: 9_000_000 },
			},
		],
		slots: [],
		script: { lines: [] },
		capcut: {
			id: "0000000D-0000-4000-8000-000000000001",
			version: 360000,
			new_version: "193.0.0",
			name: "",
			fps: 30.0,
			canvas_config: { ratio: "9:16", background: null },
			platform: { app_version: "0.0.0-fake", os: "mac" },
			config: { maintrack_adsorb: true, subtitle_sync: true },
			lists_order: { speeds: ["FAKE-SPEED-0", "FAKE-SPEED-1"] },
			shared_entries: { canvases: [] },
			keyframe_graph_list: [],
			fake_future_draft_field: { deep: { deeper: [{ k: "v" }] } },
		},
	};
}
