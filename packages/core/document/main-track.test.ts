// The main track mark in the document (#1094, docs/editor-structure.md 3) and the magnet's placement rule
// (4.1, 4.2): at most one main track, visual only, video and pictures only; gaps are not a document error.
import { describe, expect, test } from "bun:test";
import { kinds, sampleDocument } from "../test/fixtures/sample-document.ts";
import {
	createAsset,
	createSegment,
	isPinned,
	magnetStarts,
	mainTrackOf,
	type Track,
	type VideoDocument,
	validateDocument,
} from "./index.ts";

const withTracks = (
	doc: VideoDocument,
	change: (t: Track) => Track,
): VideoDocument => ({ ...doc, tracks: doc.tracks.map(change) });

const mark =
	(id: string, magnet = true) =>
	(t: Track): Track =>
		t.id === id ? { ...t, main: { magnet } } : t;

const codes = (doc: unknown) =>
	validateDocument(doc, kinds).map((e) => `${e.code} ${e.path}`);

describe("the main track mark (#1094)", () => {
	test("one visual track of video and pictures may be the main track; gaps are allowed", () => {
		const doc = withTracks(sampleDocument(), mark("trk_main"));
		expect(codes(doc)).toEqual([]);
		expect(mainTrackOf(doc)?.id).toBe("trk_main");
		expect(mainTrackOf(sampleDocument())).toBeUndefined();
		const gapped = withTracks(doc, (t) =>
			t.id === "trk_main"
				? {
						...t,
						segments: t.segments.map((s) =>
							s.id === "seg_clip_b" ? { ...s, at_us: 5_000_000 } : s,
						),
					}
				: t,
		);
		expect(codes(gapped)).toEqual([]);
	});

	test("two main tracks, an audio main track, a bad mark, and a text on the main track are errors", () => {
		const base = sampleDocument();
		expect(
			codes(withTracks(withTracks(base, mark("trk_main")), mark("trk_text"))),
		).toEqual(["duplicate_main tracks[1].main"]);
		expect(codes(withTracks(base, mark("trk_voice")))).toEqual([
			"bad_main tracks[2].main",
		]);
		expect(codes(withTracks(base, mark("trk_text")))).toEqual([
			"kind_not_on_main tracks[1].segments[0].kind",
		]);
		const bad = withTracks(base, (t) =>
			t.id === "trk_main"
				? ({ ...t, main: { magnet: "on", ripple: true } } as unknown as Track)
				: t,
		);
		expect(codes(bad)).toEqual([
			"unknown_field tracks[0].main.ripple",
			"bad_type tracks[0].main.magnet",
		]);
	});

	test("a placeholder for a video or a picture may hold its place on the main track; one for a sound may not", () => {
		const base = sampleDocument();
		const placeholder = (forKind: string) =>
			createAsset(kinds, {
				id: `asset_wait_${forKind}`,
				kind: "placeholder",
				props: { for_kind: forKind, label: "making" },
				provenance: {
					provider: "fake",
					recipe_hash: "c".repeat(64),
					params: {},
				},
			});
		const video = placeholder("video");
		const doc = {
			...withTracks(base, (t) =>
				t.id === "trk_main"
					? {
							...t,
							main: { magnet: true },
							segments: [
								...t.segments,
								createSegment(kinds, {
									id: "seg_wait",
									kind: "video",
									asset_id: video.id,
									at_us: 4_000_000,
									duration_us: 1_000_000,
									source: { in_us: 0, out_us: 1_000_000 },
								}),
							],
						}
					: t,
			),
			assets: [...base.assets, video],
		};
		expect(codes(doc)).toEqual([]);
		const kind = kinds.get("placeholder");
		expect(kind?.acceptsMainTrack(video)).toBe(true);
		expect(kind?.acceptsMainTrack(placeholder("image"))).toBe(true);
		expect(kind?.acceptsMainTrack(placeholder("audio"))).toBe(false);
		expect(kinds.get("image")?.acceptsMainTrack(video)).toBe(true);
		for (const k of ["text", "solid", "audio", "reference"])
			expect(kinds.get(k)?.acceptsMainTrack(video)).toBe(false);
	});
});

describe("where the magnet puts segments (magnetStarts)", () => {
	const seg = (id: string, at: number, dur: number, pinned = false) => ({
		id,
		at_us: at,
		duration_us: dur,
		...(pinned ? { anchors: { start: {} } } : {}),
	});

	test("the first at 0, each right after the one before, in time order; a packed track moves nothing", () => {
		expect(magnetStarts([seg("a", 0, 10), seg("b", 10, 5)]).size).toBe(0);
		expect([
			...magnetStarts([seg("b", 30, 5), seg("a", 4, 10)]).entries(),
		]).toEqual([
			["a", 0],
			["b", 10],
		]);
		expect(magnetStarts([]).size).toBe(0);
	});

	test("a segment bound to words stays and starts the next stretch; the gap before it stays", () => {
		const track = [
			seg("a", 2, 3),
			seg("pin", 20, 10, true),
			seg("b", 40, 5),
			seg("c", 50, 5),
		];
		expect(isPinned(track[1] as never)).toBe(true);
		expect(isPinned(track[0] as never)).toBe(false);
		expect([...magnetStarts(track).entries()]).toEqual([
			["a", 0],
			["b", 30],
			["c", 35],
		]);
		expect(magnetStarts([seg("pin", 7, 3, true), seg("x", 10, 2)]).size).toBe(
			0,
		);
	});
});
