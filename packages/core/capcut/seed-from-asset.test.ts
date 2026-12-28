// The seed of an asset that reaches a draft project without CapCut fields (#1482): made from the document alone, the
// same seeds `capcut asset add` and `capcut text add` make. All values plainly fake.
import { describe, expect, test } from "bun:test";
import type { Asset } from "../document/index.ts";
import { SUBTITLE_PRESET_ID } from "../templates/captions.ts";
import { PHOTO_DURATION_US, seedFromAsset, textSeed } from "./new-entries.ts";
import { draftPath, MEDIA_DIR, mediaCopyRel } from "./readable-media.ts";

const SHA = "ab12cd34".padEnd(64, "0");

/** An asset the way the screen's import answer gives it. */
const imported = (kind: string, file: string, props: object): Asset => ({
	id: "asset_fake",
	kind,
	name: file,
	source: { root: "project", path: `media/imported/${file}`, sha256: SHA },
	props: props as Asset["props"],
});

describe("seedFromAsset (#1482)", () => {
	test("an asset with CapCut fields needs none", () => {
		expect(
			seedFromAsset({
				...imported("video", "a.mp4", {}),
				capcut: { list: "videos" },
			}),
		).toBeUndefined();
	});

	test("a video: a picture seed whose file is its copy in the draft, named as `capcut asset add` names it", () => {
		const seed = seedFromAsset(
			imported("video", "My Clip.MP4", {
				duration_us: 4_000_000,
				width: 1920,
				height: 1080,
				has_audio: true,
				has_alpha: false,
			}),
		);
		expect(mediaCopyRel("My Clip.MP4", SHA)).toBe(
			`${MEDIA_DIR}/My_Clip-ab12cd34.mp4`,
		);
		expect(seed).toEqual({
			entry: "video",
			path: draftPath(`${MEDIA_DIR}/My_Clip-ab12cd34.mp4`),
			name: "My Clip.MP4",
			width: 1920,
			height: 1080,
			duration_us: 4_000_000,
			has_audio: true,
		});
	});

	test("an image: a photo seed with CapCut's picture length", () => {
		expect(
			seedFromAsset(
				imported("image", "p.png", { width: 10, height: 20, has_alpha: true }),
			),
		).toEqual({
			entry: "photo",
			path: draftPath(`${MEDIA_DIR}/p-ab12cd34.png`),
			name: "p.png",
			width: 10,
			height: 20,
			duration_us: PHOTO_DURATION_US,
			has_audio: false,
		});
	});

	test("an audio file: extract_music, what CapCut writes for an imported file", () => {
		expect(
			seedFromAsset(imported("audio", "s.mp3", { duration_us: 3_000_000 })),
		).toEqual({
			entry: "audio",
			type: "extract_music",
			path: draftPath(`${MEDIA_DIR}/s-ab12cd34.mp3`),
			name: "s.mp3",
			duration_us: 3_000_000,
		});
	});

	test("a text: CapCut's default text; with the caption preset, a caption", () => {
		const text: Asset = {
			id: "asset_t",
			kind: "text",
			props: { text: "가짜 글자" },
		};
		expect(seedFromAsset(text)).toEqual(
			textSeed("text", "가짜 글자", { group: "asset_t" }),
		);
		const caption = seedFromAsset({
			...text,
			props: { text: "가짜 자막", style_preset: SUBTITLE_PRESET_ID },
		});
		expect(caption).toEqual(
			textSeed("subtitle", "가짜 자막", { group: "asset_t" }),
		);
	});

	test("the CLI's own choices are options of the same builder", () => {
		const video = imported("video", "v.mp4", {
			duration_us: 1_000_000,
			width: 16,
			height: 9,
			has_audio: false,
		});
		// a file CapCut reads where it lies: only the path differs from the copy
		const inPlace = seedFromAsset(video, {
			path: "/fake-home/Movies/v.mp4",
		});
		expect(inPlace as object).toEqual({
			...(seedFromAsset(video) as object),
			path: "/fake-home/Movies/v.mp4",
		});
		// a recording: CapCut's own folder and audio type
		expect(
			seedFromAsset(imported("audio", "r.m4a", { duration_us: 5 }), {
				path: draftPath("audio_record/r-ab12cd34.m4a"),
				audioType: "record",
			}),
		).toMatchObject({
			type: "record",
			path: draftPath("audio_record/r-ab12cd34.m4a"),
		});
		// a caption with the CLI's size, colour and font (CapCut units)
		const look = { size: 8, color: "#FF0000", font_path: "/fake/font.ttf" };
		expect(
			seedFromAsset(
				{ id: "asset_c", kind: "text", props: { text: "가짜" } },
				{ text: { entry: "subtitle", ...look, group: "g" } },
			),
		).toEqual(textSeed("subtitle", "가짜", { ...look, group: "g" }));
	});

	test("what the document does not hold enough for is refused, with the reason", () => {
		for (const [asset, says] of [
			[
				{ id: "a1", kind: "solid", props: { color: "#FFFFFF" } },
				"kind solid has no CapCut entry",
			],
			[
				{
					id: "a2",
					kind: "video",
					props: { width: 1, height: 1, duration_us: 1 },
				},
				"without its file",
			],
			[
				imported("video", "v.mp4", { duration_us: 1 }),
				"without its measured size",
			],
			[
				imported("video", "v.mp4", { width: 1, height: 1 }),
				"without its measured length",
			],
			[imported("audio", "s.mp3", {}), "without its measured length"],
			[{ id: "a3", kind: "text", props: {} }, "without its words"],
		] as [Asset, string][]) {
			const r = seedFromAsset(asset);
			expect(
				r !== undefined && "refused" in r ? r.refused : "seeded",
			).toContain(says);
		}
	});
});
