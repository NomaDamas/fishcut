// The one seed builder (#1554): seedFromAsset's seeds, a frozen frame and a picture sticker the way the CLI built them
// by hand before, the start-time conditions of the daemon's jobs, and a job's caption look with a change (#1716). All
// values plainly fake.
import { describe, expect, test } from "bun:test";
import {
	type Asset,
	createDocument,
	type Segment,
	type VideoDocument,
} from "../document/index.ts";
import { seedFromAsset } from "./new-entries.ts";
import { draftPath } from "./readable-media.ts";
import {
	draftCaptionLookChange,
	draftSubtitleLook,
	freezeRefusal,
	resultKindRefusal,
	resultPlaceRefusal,
	resultTrackRefusal,
	seedFor,
	stickerResourceId,
} from "./seed-for.ts";
import { TextStyleError } from "./text-edit.ts";

const SHA = "ab12cd34".padEnd(64, "0");
const picture: Asset = {
	id: "asset_fake_frame",
	kind: "image",
	name: "fake-frame.png",
	source: { root: "project", path: "media/fake-frame.png", sha256: SHA },
	props: { width: 1080, height: 1920 } as Asset["props"],
};

describe("seedFor (#1554)", () => {
	test("without a frozen frame or a sticker it is seedFromAsset", () => {
		expect(seedFor(picture)).toEqual(
			seedFromAsset(picture) as ReturnType<typeof seedFor>,
		);
	});

	test("a frozen frame: the photo seed `capcut segment freeze` wrote by hand, keys in the same order", () => {
		const freeze = {
			source_entry_id: "FAKE-ENTRY",
			source_path: "/fake/clip.mp4",
			timestamp_us: 500_000,
		};
		const seed = seedFor(picture, {
			path: draftPath("fake_500000-sdr709.png"),
			name: "Freeze",
			freeze,
		});
		// the literal the CLI built in asset.ts before this builder
		const byHand = {
			entry: "photo",
			path: draftPath("fake_500000-sdr709.png"),
			name: "Freeze",
			width: 1080,
			height: 1920,
			duration_us: 0,
			has_audio: false,
			freeze,
		};
		expect(JSON.stringify(seed)).toBe(JSON.stringify(byHand));
	});

	test("a picture sticker: the seed `capcut sticker add` wrote by hand", () => {
		const path = "/fake/draft/Resources/fishcut-stickers/badge-00000000.png";
		const seed = seedFor(
			{ ...picture, name: "badge", source: undefined },
			{ path, sticker: {} },
		);
		expect(JSON.stringify(seed)).toBe(
			JSON.stringify({
				entry: "sticker",
				path,
				name: "badge",
				// md5 of the path, first 15 hex digits, as a decimal number
				resource_id: "155942842927895262",
			}),
		);
		expect(stickerResourceId(path)).toBe("155942842927895262");
	});

	test("only a picture can be a frozen frame or a sticker", () => {
		const video: Asset = {
			...picture,
			kind: "video",
			props: { width: 1, height: 1, duration_us: 1_000_000 } as Asset["props"],
		};
		expect(seedFor(video, { sticker: {} })).toEqual({
			refused: "asset asset_fake_frame: only a picture can be a sticker",
		});
		expect(
			seedFor(video, {
				freeze: { source_entry_id: "x", source_path: "x", timestamp_us: 0 },
			}),
		).toEqual({
			refused: "asset asset_fake_frame: only a picture can be a frozen frame",
		});
	});
});

describe("start-time conditions (#1554)", () => {
	const clip: Segment = {
		id: "seg_fake_clip",
		kind: "video",
		asset_id: "asset_fake_clip",
		at_us: 1_000_000,
		duration_us: 2_000_000,
		source: { in_us: 0, out_us: 2_000_000 },
		props: {},
	} as unknown as Segment;
	const docWith = (asset: Partial<Asset>): VideoDocument => ({
		...createDocument({ name: "fake" }),
		assets: [
			{
				id: "asset_fake_clip",
				kind: "video",
				props: {},
				...asset,
			} as Asset,
		],
	});

	test("a frame of a video 조각 whose asset has its file entry can be frozen", () => {
		const doc = docWith({ capcut: { list: "videos", path: "/fake/clip.mp4" } });
		expect(freezeRefusal(doc, clip, 1_000_000)).toBeUndefined();
		expect(freezeRefusal(doc, clip, 2_999_999)).toBeUndefined();
	});

	test("outside the 조각, another kind or no file entry: refused with the reason", () => {
		const doc = docWith({ capcut: { list: "videos", path: "/fake/clip.mp4" } });
		expect(freezeRefusal(doc, clip, 3_000_000)).toBe(
			"3000000 us is outside the 조각 (1000000-3000000 us)",
		);
		expect(
			freezeRefusal(doc, { ...clip, kind: "audio" } as Segment, 1_000_000),
		).toBe(
			"the 조각 seg_fake_clip is audio: only a video 조각 has frames to freeze",
		);
		expect(freezeRefusal(docWith({}), clip, 1_000_000)).toBe(
			"the 조각 seg_fake_clip has no video file entry",
		);
	});

	test("a job's result kind: the kinds seedFromAsset makes", () => {
		for (const kind of ["video", "image", "audio", "text"])
			expect(resultKindRefusal(kind as Asset["kind"])).toBeUndefined();
		expect(resultKindRefusal("placeholder" as Asset["kind"])).toBe(
			"a result of kind placeholder has no CapCut entry Fishcut can make (new video, image, audio and text are made)",
		);
	});

	test("a job's result track: a video track the draft holds with 조각 of its own, or a track of another type", () => {
		const track = (
			id: string,
			type: string,
			capcutType: string | undefined,
			kinds: string[],
		) => ({
			id,
			type,
			...(capcutType ? { capcut: { type: capcutType } } : {}),
			segments: kinds.map((kind, i) => ({
				...clip,
				id: `seg_${id}_${i}`,
				kind,
			})),
		});
		const doc = {
			...createDocument({ name: "fake" }),
			tracks: [
				track("trk_video", "visual", "video", ["video", "placeholder"]),
				track("trk_waiting", "visual", "video", ["placeholder"]),
				track("trk_text", "visual", "text", ["text"]),
				track("trk_sound", "audio", "audio", ["audio"]),
				track("trk_mine", "visual", undefined, ["image"]),
			],
		} as unknown as VideoDocument;
		const refused = (why: string) =>
			`a job whose result goes on a picture track the draft does not hold cannot start in a draft project yet (${why}): where CapCut puts a new picture track among the others is not settled. A job that takes track_id can be aimed at a video track that already has 조각`;
		expect(resultTrackRefusal(doc, "trk_video", undefined)).toBeUndefined();
		expect(resultTrackRefusal(doc, "trk_sound", undefined)).toBeUndefined();
		expect(resultTrackRefusal(doc, "trk_new_sound", "audio")).toBeUndefined();
		expect(resultTrackRefusal(doc, "trk_new", "visual")).toBe(
			refused("the job makes a new picture track"),
		);
		expect(resultTrackRefusal(doc, "trk_waiting", undefined)).toBe(
			refused("track trk_waiting has no 조각 of its own in CapCut's draft"),
		);
		expect(resultTrackRefusal(doc, "trk_mine", undefined)).toBe(
			refused(
				"track trk_mine was made in Fishcut, and its CapCut track type is not known until the draft is imported again",
			),
		);
		expect(resultTrackRefusal(doc, "trk_text", undefined)).toBe(
			refused("track trk_text is not a video track in CapCut's draft"),
		);
	});
});

describe("resultPlaceRefusal: the result's kind on the track its placeholder sits on (#1554)", () => {
	const video = { id: "trk_video", type: "visual", capcut: { type: "video" } };
	const text = { id: "trk_text", type: "visual", capcut: { type: "text" } };
	const sound = { id: "trk_sound", type: "audio", capcut: { type: "audio" } };
	const mine = { id: "trk_mine", type: "visual" };
	const mySound = { id: "trk_my_sound", type: "audio" };

	test("as withNewEntries writes them: a sound on a sound track, a picture on CapCut's video track", () => {
		for (const [track, kind] of [
			[video, "video"],
			[video, "image"],
			[sound, "audio"],
			[mySound, "audio"],
			[text, "text"],
			[mine, "text"],
		] as const)
			expect(resultPlaceRefusal(track, kind)).toBeUndefined();
	});

	test("the other way round: refused, the track named", () => {
		expect(resultPlaceRefusal(video, "audio")).toBe(
			"track trk_video is not a sound track, and the result is a sound",
		);
		expect(resultPlaceRefusal(sound, "video")).toBe(
			"track trk_sound is a sound track, and the result is a picture",
		);
		expect(resultPlaceRefusal(text, "video")).toBe(
			"track trk_text is not a video track in CapCut's draft",
		);
		expect(resultPlaceRefusal(mine, "image")).toBe(
			"track trk_mine was made in Fishcut, and its CapCut track type is not known until the draft is imported again",
		);
		expect(resultPlaceRefusal(video, "text")).toBe(
			"track trk_video is not a text track in CapCut's draft",
		);
	});
});

describe("a job's caption look with a change (#1716)", () => {
	const canvas = { width: 1080, height: 1920, fps: { num: 30, den: 1 } };

	test("CapCut's units (capcut caption generate's flags) become core values; what the seed already has is left out", () => {
		expect(draftCaptionLookChange(canvas, {})).toEqual({});
		expect(
			draftCaptionLookChange(canvas, { size: 6, color: "#FFFFFF" }),
		).toEqual({});
		const change = draftCaptionLookChange(canvas, {
			size: 5,
			color: "#33CC66",
			outlineColor: "#000000",
			outlineWidth: 0.05,
			x: 0.1,
			y: -0.36,
		});
		// core y runs down: CapCut's -0.36 (below the middle) is 0.36
		expect(change).toMatchObject({
			color: "#33CC66",
			stroke_color: "#000000",
			x: 0.1,
			y: 0.36,
		});
		expect(change.font_size).toBeCloseTo(26.6436, 4);
		expect(change.stroke_width).toBeGreaterThan(0);
		expect(() =>
			draftCaptionLookChange(canvas, { outlineColor: "#000000" }),
		).toThrow(TextStyleError);
		expect(() => draftCaptionLookChange(canvas, { size: 500 })).toThrow(
			TextStyleError,
		);
	});

	test("the look takes the change through the codec: the change read back, and what follows from it (the box's padding)", () => {
		const base = draftSubtitleLook(canvas);
		const { capcut: _seed, ...same } = draftSubtitleLook(canvas, {});
		expect(same).toEqual({
			props: base.props,
			y: base.y,
			fontSize: base.fontSize,
			maxWidthPx: base.maxWidthPx,
		});
		const change = draftCaptionLookChange(canvas, {
			size: 5,
			color: "#33CC66",
			outlineColor: "#000000",
			outlineWidth: 0.05,
			y: -0.36,
		});
		const look = draftSubtitleLook(canvas, change);
		expect(look.props).toMatchObject({
			color: "#33CC66",
			stroke_color: "#000000",
			font_size: change.font_size,
			stroke_width: change.stroke_width,
		});
		expect(look.fontSize).toBe(change.font_size as number);
		expect(look.y).toBe(0.36);
		expect(look.x).toBeUndefined();
		// a smaller size, a smaller box around the words
		expect(Number(look.props.background_pad_x)).toBeLessThan(
			Number(base.props.background_pad_x),
		);
		// the seed stays CapCut's caption: the writer puts the change into it
		expect(look.capcut?.("하나", "asset_a")).toEqual(
			base.capcut?.("하나", "asset_a") as never,
		);
	});
});
