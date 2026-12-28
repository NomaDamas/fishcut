// A small valid document used by the tests: one video, one text, one narration, one script line.

import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "../../document/build.ts";
import type { VideoDocument } from "../../document/types.ts";
import { createDefaultKinds } from "../../kinds/index.ts";

export const kinds = createDefaultKinds();
export const SHA = "a".repeat(64);
export const PROJECT_ID = "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f";

export function sampleDocument(): VideoDocument {
	const clip = createAsset(kinds, {
		id: "asset_clip",
		kind: "video",
		source: {
			root: "project",
			path: "media/clip.mp4",
			sha256: SHA,
			bytes: 1024,
		},
		props: { duration_us: 10_000_000, width: 1920, height: 1080 },
	});
	const title = createAsset(kinds, {
		id: "asset_title",
		kind: "text",
		props: { text: "안녕하세요", style_preset: "dev-demo.title" },
	});
	const voice = createAsset(kinds, {
		id: "asset_voice",
		kind: "audio",
		source: { root: "project", path: "audio/voice.wav", sha256: SHA },
		props: { duration_us: 4_000_000 },
		provenance: {
			provider: "tts.qwen3",
			recipe_hash: "b".repeat(64),
			params: { voice: "aiden" },
		},
	});
	const base = createDocument({ name: "sample", id: PROJECT_ID });
	return {
		...base,
		assets: [clip, title, voice],
		script: {
			lines: [
				{
					id: "line_1",
					text: "안녕하세요 여러분",
					words: [
						{ id: "w_1", text: "안녕하세요", start_us: 0, end_us: 900_000 },
						{ id: "w_2", text: "여러분", start_us: 900_000, end_us: 1_500_000 },
					],
				},
			],
		},
		tracks: [
			createTrack({
				id: "trk_main",
				type: "visual",
				name: "main",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "seg_clip_a",
						kind: "video",
						asset_id: "asset_clip",
						at_us: 0,
						duration_us: 2_000_000,
						source: { in_us: 1_000_000, out_us: 3_000_000 },
					}),
					createSegment(kinds, {
						id: "seg_clip_b",
						kind: "video",
						asset_id: "asset_clip",
						at_us: 2_000_000,
						duration_us: 2_000_000,
						source: { in_us: 5_000_000, out_us: 7_000_000 },
					}),
				],
			}),
			createTrack({
				id: "trk_text",
				type: "visual",
				name: "captions",
				layer: 10,
				segments: [
					{
						...createSegment(kinds, {
							id: "seg_title",
							kind: "text",
							asset_id: "asset_title",
							at_us: 0,
							duration_us: 1_500_000,
							props: { y: -0.6 },
						}),
						anchors: {
							start: { word_id: "w_1", edge: "start", offset_us: 0 },
							end: { word_id: "w_2", edge: "end", offset_us: 0 },
						},
						keyframes: {
							opacity: [
								{
									at_us: 0,
									value: 0,
									interp: "bezier",
									bezier: [0.4, 0, 0.2, 1],
								},
								{ at_us: 300_000, value: 1, interp: "hold" },
							],
						},
						edited: { "props.y": true },
					},
				],
			}),
			createTrack({
				id: "trk_voice",
				type: "audio",
				name: "narration",
				segments: [
					createSegment(kinds, {
						id: "seg_voice",
						kind: "audio",
						asset_id: "asset_voice",
						at_us: 0,
						duration_us: 4_000_000,
						timing: "measured",
						props: { fade_out_us: 200_000 },
					}),
				],
			}),
		],
		slots: [
			{
				id: "slot_title",
				instruction: "One-line hook, at most 12 characters",
				required: true,
				targets: [{ segment_id: "seg_title", field: "asset" }],
			},
		],
	};
}
