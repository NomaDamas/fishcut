// track.set_main (#1094, docs/editor-structure.md 3, 4): mark the main track, move or take off the mark, and turn
// the magnet on (it closes gaps; segments bound to words stay) or off (nothing moves). One command, one entry.
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	mainTrackOf,
	type Track,
	type VideoDocument,
} from "../document/index.ts";
import { History } from "../history/index.ts";
import type { Json } from "../kernel/index.ts";
import { findFrame, regionTransform } from "../templates/index.ts";
import { kinds, sampleDocument } from "../test/fixtures/sample-document.ts";
import {
	type Actor,
	type Command,
	CommandRunner,
	createDefaultCommands,
	mainInsertAt,
	nearestBoundary,
	widerGapBeforePinned,
} from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

const setMain = (
	doc: VideoDocument,
	params: { [key: string]: Json },
	actor: Actor = "human",
) =>
	runner.apply(
		doc,
		{ type: "track.set_main", params },
		{
			actor,
		},
	);

/** The sample with a gap on its video track (seg_clip_b moved from 2 s to 5 s). */
function gapped(): VideoDocument {
	const doc = sampleDocument();
	return {
		...doc,
		tracks: doc.tracks.map((t) =>
			t.id === "trk_main"
				? {
						...t,
						segments: t.segments.map((s) =>
							s.id === "seg_clip_b" ? { ...s, at_us: 5_000_000 } : s,
						),
					}
				: t,
		),
	};
}

const track = (doc: VideoDocument, id: string): Track => {
	const t = doc.tracks.find((x) => x.id === id);
	if (!t) throw new Error(`no track ${id}`);
	return t;
};
const starts = (doc: VideoDocument, id: string) =>
	track(doc, id).segments.map((s) => [s.id, s.at_us]);

describe("track.set_main (#1094)", () => {
	test("marking a track makes it the main track with the magnet on, and the magnet closes its gaps", () => {
		const doc = gapped();
		const r = setMain(doc, { track_id: "trk_main" });
		expect(r.ok).toBe(true);
		expect(mainTrackOf(r.doc)?.id).toBe("trk_main");
		expect(track(r.doc, "trk_main").main).toEqual({ magnet: true });
		expect(starts(r.doc, "trk_main")).toEqual([
			["seg_clip_a", 0],
			["seg_clip_b", 2_000_000],
		]);
		// a person's move is marked edited, like a drag; the AI's is not
		expect(track(r.doc, "trk_main").segments[1]?.edited).toEqual({
			at_us: true,
		});
		const ai = setMain(doc, { track_id: "trk_main" }, "ai");
		expect(track(ai.doc, "trk_main").segments[1]?.edited).toBeUndefined();
		expect(r.changed_ids).toEqual(
			expect.arrayContaining(["trk_main", "seg_clip_b"]),
		);
		expect(r.changed_ids).not.toContain("seg_clip_a");
	});

	// covers(command): main-track-magnet
	test("magnet false marks the track and moves nothing; turning it on later closes the gaps", () => {
		const off = setMain(gapped(), { track_id: "trk_main", magnet: false });
		expect(off.ok).toBe(true);
		expect(track(off.doc, "trk_main").main).toEqual({ magnet: false });
		expect(starts(off.doc, "trk_main")).toEqual(starts(gapped(), "trk_main"));
		const on = setMain(off.doc, { track_id: "trk_main", magnet: true });
		expect(starts(on.doc, "trk_main")).toEqual([
			["seg_clip_a", 0],
			["seg_clip_b", 2_000_000],
		]);
		// asking for what the document already has changes nothing
		expect(setMain(on.doc, { track_id: "trk_main" }).doc).toBe(on.doc);
		expect(setMain(on.doc, { track_id: "trk_main", magnet: true }).doc).toBe(
			on.doc,
		);
	});

	test("a segment bound to words stays where its words put it; the gap before it stays", () => {
		const doc = sampleDocument();
		const pinnedDoc: VideoDocument = {
			...doc,
			tracks: doc.tracks.map((t) =>
				t.id === "trk_main"
					? {
							...t,
							segments: t.segments.map((s) =>
								s.id === "seg_clip_b"
									? {
											...s,
											at_us: 5_000_000,
											anchors: {
												start: { word_id: "w_2", edge: "start", offset_us: 0 },
											},
										}
									: { ...s, at_us: 1_000_000 },
							),
						}
					: t,
			),
		};
		const r = setMain(pinnedDoc, { track_id: "trk_main" });
		expect(r.ok).toBe(true);
		expect(starts(r.doc, "trk_main")).toEqual([
			["seg_clip_a", 0],
			["seg_clip_b", 5_000_000],
		]);
	});

	test("one main track: marking another moves the mark; null takes it off", () => {
		const doc = sampleDocument();
		const second: Track = {
			id: "trk_b",
			type: "visual",
			name: "b",
			layer: 3,
			muted: false,
			hidden: false,
			locked: false,
			segments: [],
		};
		const two = { ...doc, tracks: [...doc.tracks, second] };
		const first = setMain(two, { track_id: "trk_main", magnet: false });
		const moved = setMain(first.doc, { track_id: "trk_b" });
		expect(moved.ok).toBe(true);
		expect(moved.doc.tracks.filter((t) => t.main).map((t) => t.id)).toEqual([
			"trk_b",
		]);
		expect(track(moved.doc, "trk_b").main).toEqual({ magnet: true });
		const none = setMain(moved.doc, { track_id: null });
		expect(none.ok).toBe(true);
		expect(mainTrackOf(none.doc)).toBeUndefined();
		expect(setMain(none.doc, { track_id: null }).doc).toBe(none.doc);
	});

	test("refused: an audio track, a track of text (document check), a locked track with gaps, bad params", () => {
		const doc = gapped();
		const refuse = (params: { [key: string]: Json }, code: string) => {
			const r = setMain(doc, params);
			expect(r.ok).toBe(false);
			expect(r.doc).toBe(doc);
			expect(String(r.errors[0]?.code)).toBe(code);
		};
		refuse({ track_id: "trk_voice" }, "bad_params");
		refuse({ track_id: "trk_text" }, "kind_not_on_main");
		refuse({ track_id: "nope" }, "not_found");
		refuse({}, "bad_params");
		refuse({ track_id: null, magnet: true }, "bad_params");
		refuse({ track_id: "trk_main", ripple: true }, "bad_params");
		const locked = {
			...doc,
			tracks: doc.tracks.map((t) =>
				t.id === "trk_main" ? { ...t, locked: true } : t,
			),
		};
		const r = setMain(locked, { track_id: "trk_main" });
		expect(r.ok).toBe(false);
		expect(r.errors[0]?.code).toBe("conflict");
		// a locked track without gaps, or with the magnet off, can be marked
		expect(setMain(locked, { track_id: "trk_main", magnet: false }).ok).toBe(
			true,
		);
	});

	test("one history entry; one undo takes the mark and the closed gaps back", () => {
		const doc = gapped();
		const history = new History(runner, doc);
		const r = history.apply(
			{ type: "track.set_main", params: { track_id: "trk_main" } },
			{ actor: "human", label: "메인 트랙" },
		);
		expect(r.ok).toBe(true);
		expect(history.canUndo).toBe(true);
		history.undo();
		expect(history.canUndo).toBe(false);
		expect(history.doc).toBe(doc);
	});
});

// segment.insert (#1094, docs/editor-structure.md 4, 5, 7, 10): the one insert the screen and the AI send.
describe("segment.insert (#1094)", () => {
	const SHA = "a".repeat(64);
	const video = (id: string, duration = 1_000_000) => ({
		id,
		kind: "video",
		source: { root: "project", path: `media/${id}.mp4`, sha256: SHA },
		props: { duration_us: duration, width: 1920, height: 1080 },
	});
	const picture = (id: string) => ({
		id,
		kind: "image",
		source: { root: "project", path: `media/${id}.png`, sha256: SHA },
		props: { width: 400, height: 300 },
	});
	const sound = (id: string) => ({
		id,
		kind: "audio",
		source: { root: "project", path: `media/${id}.wav`, sha256: SHA },
		props: { duration_us: 1_500_000 },
	});
	const text = (id: string) => ({ id, kind: "text", props: { text: "글자" } });
	const insert = (params: { [key: string]: Json }): Command => ({
		type: "segment.insert",
		params,
	});
	const apply = (
		doc: VideoDocument,
		commands: Command | Command[],
		actor: Actor = "human",
	) => runner.apply(doc, commands, { actor });
	const ok = (doc: VideoDocument, commands: Command | Command[]) => {
		const r = apply(doc, commands);
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		return r;
	};
	const trackOfSeg = (doc: VideoDocument, id: string) => {
		const t = doc.tracks.find((x) => x.segments.some((s) => s.id === id));
		if (!t) throw new Error(`no segment ${id}`);
		return t;
	};
	const segAt = (doc: VideoDocument, id: string) =>
		trackOfSeg(doc, id).segments.find((s) => s.id === id)?.at_us;
	const letterbox = () =>
		ok(
			createDocument({
				name: "letterbox",
				canvas: { width: 1080, height: 1920, fps: { num: 30, den: 1 } },
			}),
			{ type: "frame.apply", params: { frame: "letterbox" } },
		).doc;

	test("the nearest edge: 0 and every segment start and end; a tie takes the earlier one", () => {
		const main = track(sampleDocument(), "trk_main");
		expect(nearestBoundary(main, 900_000)).toBe(0);
		expect(nearestBoundary(main, 1_100_000)).toBe(2_000_000);
		expect(nearestBoundary(main, 1_000_000)).toBe(0);
		expect(nearestBoundary(main, 9_000_000)).toBe(4_000_000);
		expect(nearestBoundary({ ...main, segments: [] }, 5_000_000)).toBe(0);
	});

	test("on the main track it goes in at the nearest edge, never splitting a segment, and pushes the later ones by its length", () => {
		const doc = setMain(sampleDocument(), { track_id: "trk_main" }).doc;
		const r = ok(
			doc,
			insert({ asset: video("asset_new"), id: "seg_new", at_us: 1_100_000 }),
		);
		expect(starts(r.doc, "trk_main")).toEqual([
			["seg_clip_a", 0],
			["seg_new", 2_000_000],
			["seg_clip_b", 3_000_000],
		]);
		// the pushed segment is in changed_ids (the AI learns what moved) and a person's push marks it edited
		expect(r.changed_ids).toEqual(
			expect.arrayContaining(["seg_new", "asset_new", "seg_clip_b"]),
		);
		expect(r.changed_ids).not.toContain("seg_clip_a");
		expect(track(r.doc, "trk_main").segments[2]?.edited).toEqual({
			at_us: true,
		});
		// at the end: nothing moves
		const end = ok(
			doc,
			insert({ asset: picture("asset_pic"), id: "seg_pic", at_us: 9_000_000 }),
		);
		expect(segAt(end.doc, "seg_pic")).toBe(4_000_000);
		expect(end.changed_ids).not.toContain("seg_clip_b");
	});

	// covers(command): media-append-main
	test("several files in one batch line up on the main track one after another: one history entry, one undo", () => {
		const doc = setMain(sampleDocument(), { track_id: "trk_main" }).doc;
		const at = mainInsertAt(doc, kinds, 1_900_000);
		expect(at).toBe(2_000_000);
		const history = new History(runner, doc);
		const r = history.apply(
			[
				insert({ asset: video("asset_v1"), id: "seg_v1", at_us: at }),
				insert({
					asset: picture("asset_p1"),
					id: "seg_p1",
					at_us: at + 1_000_000,
				}),
				insert({
					asset: video("asset_v2"),
					id: "seg_v2",
					at_us: at + 4_000_000,
				}),
				insert({ asset: sound("asset_s1"), id: "seg_s1", at_us: 1_900_000 }),
			],
			{ actor: "human", label: "파일 넣기" },
		);
		expect(r.ok).toBe(true);
		expect(starts(history.doc, "trk_main")).toEqual([
			["seg_clip_a", 0],
			["seg_v1", 2_000_000],
			["seg_p1", 3_000_000],
			["seg_v2", 6_000_000],
			["seg_clip_b", 7_000_000],
		]);
		// the picture's default length is 3 s; sound goes on a free audio track at the time asked
		expect(trackOfSeg(history.doc, "seg_s1").type).toBe("audio");
		expect(segAt(history.doc, "seg_s1")).toBe(1_900_000);
		expect(history.canUndo).toBe(true);
		history.undo();
		expect(history.canUndo).toBe(false);
		expect(history.doc).toBe(doc);
	});

	test("a document without a main track: the first insert marks the lowest track of video and pictures, or makes one", () => {
		// the sample's video track holds only clips: it becomes the main track (magnet on, it has no gaps)
		const adopted = ok(
			sampleDocument(),
			insert({ asset: video("asset_new"), id: "seg_new", at_us: 4_100_000 }),
		);
		expect(mainTrackOf(adopted.doc)?.id).toBe("trk_main");
		expect(track(adopted.doc, "trk_main").main).toEqual({ magnet: true });
		expect(segAt(adopted.doc, "seg_new")).toBe(4_000_000);
		// an empty document: a new main track under everything, the segment at 0 whatever at_us says
		const blank = createDocument({ name: "blank" });
		const made = ok(blank, [
			insert({ asset: text("asset_t"), id: "seg_t", at_us: 0 }),
			insert({
				asset: video("asset_v"),
				id: "seg_v",
				at_us: 5_000_000,
				new_track_id: "trk_m",
			}),
		]);
		const main = mainTrackOf(made.doc);
		expect(main?.id).toBe("trk_m");
		expect(main?.main).toEqual({ magnet: true });
		expect(segAt(made.doc, "seg_v")).toBe(0);
		expect(main?.layer).toBeLessThan(trackOfSeg(made.doc, "seg_t").layer ?? 0);
		expect(mainInsertAt(blank, kinds, 5_000_000)).toBe(0);
	});

	test("text goes on a free overlay track, else a new one on top; a busy overlay track named by id gets one right above it", () => {
		const doc = setMain(sampleDocument(), { track_id: "trk_main" }).doc;
		// the sample's text track is free after 1.5 s
		const free = ok(
			doc,
			insert({ asset: text("asset_a"), id: "seg_a", at_us: 2_000_000 }),
		);
		expect(trackOfSeg(free.doc, "seg_a").id).toBe("trk_text");
		// busy at 0: a new overlay track above the others
		const top = ok(
			doc,
			insert({
				asset: text("asset_b"),
				id: "seg_b",
				at_us: 0,
				new_track_id: "trk_o",
			}),
		);
		expect(track(top.doc, "trk_o").layer).toBe(11);
		expect(top.changed_ids).toEqual(expect.arrayContaining(["trk_o", "seg_b"]));
		// named and busy: right above it, the tracks from there up move one layer up in the same command
		const below = ok(doc, [
			{
				type: "track.add",
				params: { id: "trk_low", type: "visual", layer: 5 },
			},
			insert({ asset: text("asset_c"), id: "seg_c", at_us: 0, to: "trk_low" }),
			insert({
				asset: text("asset_d"),
				id: "seg_d",
				at_us: 500_000,
				to: "trk_low",
				new_track_id: "trk_above",
			}),
		]);
		expect(trackOfSeg(below.doc, "seg_c").id).toBe("trk_low");
		expect(track(below.doc, "trk_above").layer).toBe(6);
		// a named overlay track with room takes the segment where it was asked
		const named = ok(
			doc,
			insert({
				asset: text("asset_e"),
				id: "seg_e",
				at_us: 7_000_000,
				to: "trk_text",
			}),
		);
		expect(segAt(named.doc, "seg_e")).toBe(7_000_000);
	});

	// covers(command): overlay-track-auto
	test("new_overlay always makes an overlay track above the others (a drop on the room above the tracks)", () => {
		const doc = setMain(sampleDocument(), { track_id: "trk_main" }).doc;
		const r = ok(doc, [
			insert({
				asset: text("asset_a"),
				id: "seg_a",
				at_us: 6_000_000,
				to: "new_overlay",
				new_track_id: "trk_n1",
			}),
			// the text track is free at 6 s, yet new_overlay does not use it
			insert({
				asset: picture("asset_b"),
				id: "seg_b",
				at_us: 6_000_000,
				to: "new_overlay",
				new_track_id: "trk_n2",
			}),
		]);
		expect(trackOfSeg(r.doc, "seg_a").id).toBe("trk_n1");
		expect(trackOfSeg(r.doc, "seg_b").id).toBe("trk_n2");
		expect(track(r.doc, "trk_n1").layer).toBe(11);
		expect(track(r.doc, "trk_n2").layer).toBe(12);
	});

	test("a segment bound to words stays; the insert fills the gap before it and is refused when the gap is too short", () => {
		const pinned = (at: number): VideoDocument => {
			const doc = sampleDocument();
			return setMain(
				{
					...doc,
					tracks: doc.tracks.map((t) =>
						t.id === "trk_main"
							? {
									...t,
									segments: t.segments.map((s) =>
										s.id === "seg_clip_b"
											? {
													...s,
													at_us: at,
													anchors: {
														start: {
															word_id: "w_2",
															edge: "start",
															offset_us: 0,
														},
													},
												}
											: s,
									),
								}
							: t,
					),
				},
				{ track_id: "trk_main" },
			).doc;
		};
		const room = ok(
			pinned(5_000_000),
			insert({ asset: video("asset_n"), id: "seg_n", at_us: 0 }),
		);
		expect(starts(room.doc, "trk_main")).toEqual([
			["seg_n", 0],
			["seg_clip_a", 1_000_000],
			["seg_clip_b", 5_000_000],
		]);
		const tight = apply(
			pinned(2_500_000),
			insert({ asset: video("asset_n"), id: "seg_n", at_us: 0 }),
		);
		expect(tight.ok).toBe(false);
		expect(tight.errors[0]?.code).toBe("conflict");
		expect(tight.errors[0]?.message).toContain('to: "overlay"');
		expect(tight.errors[0]?.message).toContain("segment.set_anchors");
	});

	test("with the magnet off the segment goes exactly where asked and an overlap is refused", () => {
		const doc = setMain(sampleDocument(), {
			track_id: "trk_main",
			magnet: false,
		}).doc;
		const exact = ok(
			doc,
			insert({ asset: video("asset_x"), id: "seg_x", at_us: 7_000_000 }),
		);
		expect(segAt(exact.doc, "seg_x")).toBe(7_000_000);
		expect(mainInsertAt(doc, kinds, 7_000_000)).toBe(7_000_000);
		const clash = apply(
			doc,
			insert({ asset: video("asset_y"), at_us: 1_000_000 }),
		);
		expect(clash.ok).toBe(false);
	});

	test("in a frame project video and pictures go on the frame's screen track (the main track), fitted to its screen region; text goes under the frame's upper tracks", () => {
		const doc = letterbox();
		const frame = findFrame("letterbox");
		if (!frame) throw new Error("no letterbox");
		const r = ok(doc, [
			insert({ asset: picture("asset_p"), id: "seg_p", at_us: 4_000_000 }),
			insert({
				asset: text("asset_t"),
				id: "seg_t",
				at_us: 0,
				new_track_id: "trk_o",
			}),
			insert({ asset: sound("asset_s"), id: "seg_s", at_us: 0 }),
		]);
		expect(trackOfSeg(r.doc, "seg_p").id).toBe("trk_screen");
		expect(segAt(r.doc, "seg_p")).toBe(0);
		const p = trackOfSeg(r.doc, "seg_p").segments[0]?.props;
		expect({
			x: p?.x,
			y: p?.y,
			scale_x: p?.scale_x,
			scale_y: p?.scale_y,
		}).toEqual(
			regionTransform(frame, frame.regions.screen, { width: 400, height: 300 }),
		);
		// the overlay track sits right above the screen track, below the title lines
		expect(track(r.doc, "trk_o").layer).toBe(11);
		expect(track(r.doc, "trk_title_1").layer).toBe(20);
		// sound skips the frame's narration, music and effect tracks
		expect(["trk_narration", "trk_bgm", "trk_sfx"]).not.toContain(
			trackOfSeg(r.doc, "seg_s").id,
		);
	});

	test("a new overlay track whose layer is taken moves the frame's upper tracks up and keeps their order", () => {
		const doc = letterbox();
		const order = (d: VideoDocument) =>
			d.tracks
				.filter((t) => t.type === "visual")
				.sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0))
				.map((t) => t.id);
		const r = ok(doc, [
			{
				type: "track.add",
				params: { id: "trk_hi", type: "visual", layer: 19 },
			},
			insert({ asset: text("asset_a"), id: "seg_a", at_us: 0, to: "trk_hi" }),
			insert({
				asset: text("asset_b"),
				id: "seg_b",
				at_us: 0,
				new_track_id: "trk_new",
			}),
		]);
		expect(track(r.doc, "trk_new").layer).toBe(20);
		expect(track(r.doc, "trk_title_1").layer).toBe(21);
		const before = order(doc);
		expect(order(r.doc).filter((id) => before.includes(id))).toEqual(before);
	});

	test("a frame project whose screen track cannot be the main track sends video and pictures to an overlay track (open choice B4)", () => {
		const doc = ok(letterbox(), [
			{ type: "track.set_main", params: { track_id: null } },
			{
				type: "segment.add",
				params: {
					track_id: "trk_screen",
					asset: text("asset_label"),
					at_us: 0,
					duration_us: 1_000_000,
				},
			},
		]).doc;
		const r = ok(
			doc,
			insert({ asset: video("asset_v"), id: "seg_v", at_us: 2_000_000 }),
		);
		expect(mainTrackOf(r.doc)).toBeUndefined();
		expect(trackOfSeg(r.doc, "seg_v").id).not.toBe("trk_screen");
		expect(segAt(r.doc, "seg_v")).toBe(2_000_000);
	});

	test("refused: text to the main track, a locked main track, an unknown track, bad params", () => {
		const doc = setMain(sampleDocument(), { track_id: "trk_main" }).doc;
		const refuse = (params: { [key: string]: Json }, code: string, d = doc) => {
			const r = apply(d, insert(params));
			expect(r.ok).toBe(false);
			expect(r.doc).toBe(d);
			expect(String(r.errors[0]?.code)).toBe(code);
		};
		refuse({ asset: text("asset_t"), to: "main", at_us: 0 }, "bad_params");
		refuse({ asset: video("asset_v"), to: "trk_nope", at_us: 0 }, "not_found");
		refuse({ asset_id: "asset_clip", at_us: -1 }, "bad_params");
		refuse(
			{ asset_id: "asset_clip", asset: video("asset_v"), at_us: 0 },
			"bad_params",
		);
		refuse(
			{ asset_id: "asset_clip", at_us: 0, new_track_id: "trk_text" },
			"conflict",
		);
		refuse({ asset_id: "asset_clip", at_us: 0, ripple: true }, "bad_params");
		const locked = {
			...doc,
			tracks: doc.tracks.map((t) =>
				t.id === "trk_main" ? { ...t, locked: true } : t,
			),
		};
		refuse({ asset_id: "asset_clip", at_us: 0 }, "conflict", locked);
	});
});

// The magnet in the other gestures (#1094 R3, docs/editor-structure.md 4, 5): delete, move, trim and source
// range keep a magnet main track without gaps; overlays follow (B6 default); emptied overlay tracks go.
describe("the magnet in every gesture (#1094)", () => {
	const SHA = "b".repeat(64);
	const clip = (id: string) => ({
		id,
		kind: "video",
		source: { root: "project", path: `media/${id}.mp4`, sha256: SHA },
		props: { duration_us: 10_000_000, width: 1920, height: 1080 },
	});
	const words = (id: string) => ({
		id,
		kind: "text",
		props: { text: "글자" },
	});
	const cmd = (type: string, params: { [key: string]: Json }): Command => ({
		type,
		params,
	});
	const apply = (doc: VideoDocument, commands: Command | Command[]) =>
		runner.apply(doc, commands, { actor: "human" });
	const ok = (doc: VideoDocument, commands: Command | Command[]) => {
		const r = apply(doc, commands);
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		return r;
	};
	/** The sample with its video track as the magnet main track: clip a 0-2 s, clip b 2-4 s. */
	const magnet = () => setMain(sampleDocument(), { track_id: "trk_main" }).doc;
	const holder = (doc: VideoDocument, id: string) =>
		doc.tracks.find((t) => t.segments.some((s) => s.id === id));
	const at = (doc: VideoDocument, id: string) =>
		holder(doc, id)?.segments.find((s) => s.id === id)?.at_us;
	/** A text on a new overlay track (default name) at `start`. */
	const overlay = (id: string, start: number, trackId = `trk_${id}`) => [
		cmd("track.add", { id: trackId, type: "visual" }),
		cmd("segment.add", {
			track_id: trackId,
			id,
			asset: words(`asset_${id}`),
			at_us: start,
			duration_us: 500_000,
		}),
	];

	// covers(command): segment-delete, main-track-magnet
	test("delete: the segments after it close up; with the magnet off the gap stays, and only system edits can delete from a locked main track", () => {
		const r = ok(magnet(), cmd("segment.delete", { segment_id: "seg_clip_a" }));
		expect(starts(r.doc, "trk_main")).toEqual([["seg_clip_b", 0]]);
		expect(r.changed_ids).toEqual(
			expect.arrayContaining(["seg_clip_a", "seg_clip_b"]),
		);
		const off = setMain(sampleDocument(), {
			track_id: "trk_main",
			magnet: false,
		}).doc;
		expect(
			starts(
				ok(off, cmd("segment.delete", { segment_id: "seg_clip_a" })).doc,
				"trk_main",
			),
		).toEqual([["seg_clip_b", 2_000_000]]);
		const locked = ok(
			magnet(),
			cmd("track.set", { track_id: "trk_main", locked: true }),
		).doc;
		const deletion = cmd("segment.delete", { segment_id: "seg_clip_a" });
		expect(apply(locked, deletion).errors[0]?.code).toBe("conflict");
		const system = runner.apply(locked, deletion, { actor: "system" });
		expect(system.ok).toBe(true);
		expect(starts(system.doc, "trk_main")).toEqual([["seg_clip_b", 2_000_000]]);
	});

	// covers(command): segment-trim, main-track-magnet
	test("trim: the end pulls or pushes what follows; the start keeps its time and moves only the in-point", () => {
		const shorter = ok(
			magnet(),
			cmd("segment.trim", {
				segment_id: "seg_clip_a",
				edge: "end",
				to_us: 1_000_000,
			}),
		);
		expect(at(shorter.doc, "seg_clip_b")).toBe(1_000_000);
		const longer = ok(
			magnet(),
			cmd("segment.trim", {
				segment_id: "seg_clip_a",
				edge: "end",
				to_us: 3_000_000,
			}),
		);
		expect(at(longer.doc, "seg_clip_b")).toBe(3_000_000);
		const start = ok(
			magnet(),
			cmd("segment.trim", {
				segment_id: "seg_clip_b",
				edge: "start",
				to_us: 2_500_000,
			}),
		);
		const b = holder(start.doc, "seg_clip_b")?.segments.find(
			(s) => s.id === "seg_clip_b",
		);
		expect([b?.at_us, b?.duration_us]).toEqual([2_000_000, 1_500_000]);
		const before = holder(magnet(), "seg_clip_b")?.segments.find(
			(s) => s.id === "seg_clip_b",
		);
		expect((b?.source?.in_us ?? 0) - (before?.source?.in_us ?? 0)).toBe(
			500_000,
		);
		expect(b?.edited).toEqual({ duration_us: true, source: true });
		// trimming the start of clip a pulls clip b by the same amount
		const front = ok(
			magnet(),
			cmd("segment.trim", {
				segment_id: "seg_clip_a",
				edge: "start",
				to_us: 500_000,
			}),
		);
		expect(starts(front.doc, "trk_main")).toEqual([
			["seg_clip_a", 0],
			["seg_clip_b", 1_500_000],
		]);
	});

	test("source range and split: a new length moves what follows; a split moves nothing", () => {
		const a = holder(magnet(), "seg_clip_a")?.segments[0];
		const src = ok(
			magnet(),
			cmd("segment.set_source", {
				segment_id: "seg_clip_a",
				in_us: a?.source?.in_us ?? 0,
				out_us: (a?.source?.in_us ?? 0) + 1_000_000,
			}),
		);
		expect(at(src.doc, "seg_clip_b")).toBe(1_000_000);
		const split = ok(
			magnet(),
			cmd("segment.split", {
				segment_id: "seg_clip_a",
				at_us: 1_000_000,
				new_id: "seg_half",
			}),
		);
		expect(starts(split.doc, "trk_main")).toEqual([
			["seg_clip_a", 0],
			["seg_half", 1_000_000],
			["seg_clip_b", 2_000_000],
		]);
	});

	test("splitting a locked track is rejected for both editor actors", () => {
		const locked = ok(
			magnet(),
			cmd("track.set", { track_id: "trk_main", locked: true }),
		).doc;
		const split = cmd("segment.split", {
			segment_id: "seg_clip_a",
			at_us: 1_000_000,
			new_id: "right",
		});
		for (const actor of ["human", "ai"] as const) {
			const result = runner.apply(locked, split, { actor });
			expect(result.errors[0]?.code).toBe("conflict");
			expect(result.doc).toBe(locked);
		}
		expect(runner.apply(locked, split, { actor: "system" }).ok).toBe(true);
	});

	// covers(command): segment-move, main-track-magnet
	test("move within the main track: one take-out and one put-in at the nearest edge", () => {
		const r = ok(
			magnet(),
			cmd("segment.move", { segment_id: "seg_clip_b", at_us: 200_000 }),
		);
		expect(starts(r.doc, "trk_main")).toEqual([
			["seg_clip_b", 0],
			["seg_clip_a", 2_000_000],
		]);
		expect(holder(r.doc, "seg_clip_b")?.segments[0]?.edited).toEqual({
			at_us: true,
		});
		// asked in the middle of clip b (1 s from its end, after taking a out): the edge nearer
		const back = ok(
			magnet(),
			cmd("segment.move", { segment_id: "seg_clip_a", at_us: 1_200_000 }),
		);
		expect(starts(back.doc, "trk_main")).toEqual([
			["seg_clip_b", 0],
			["seg_clip_a", 2_000_000],
		]);
		// the same place is no change
		const same = apply(
			magnet(),
			cmd("segment.move", { segment_id: "seg_clip_a", at_us: 0 }),
		);
		expect(same.ok).toBe(true);
		// a small drag that the magnet puts back where it was (a press just off a trim edge) changes nothing: the
		// same document comes back, so the history records no entry
		const base = magnet();
		for (const [id, to] of [
			["seg_clip_a", 33_333],
			["seg_clip_a", 300_000],
			["seg_clip_b", 2_033_333],
			["seg_clip_b", 1_966_667],
		] as const) {
			const r = apply(base, cmd("segment.move", { segment_id: id, at_us: to }));
			expect(r.ok && r.doc === base, `${id} to ${to}`).toBe(true);
		}
		// so is an edge trimmed back to where it is
		for (const [edge, to] of [
			["start", 2_000_000],
			["end", 4_000_000],
		] as const) {
			const r = apply(
				base,
				cmd("segment.trim", { segment_id: "seg_clip_b", edge, to_us: to }),
			);
			expect(r.ok && r.doc === base, `${edge} to ${to}`).toBe(true);
		}
	});

	// covers(command): overlay-track-auto
	test("main -> overlay leaves no gap; overlay -> main goes in at the nearest edge and pushes", () => {
		const out = ok(
			magnet(),
			cmd("segment.move", {
				segment_id: "seg_clip_a",
				at_us: 0,
				to_new_track: true,
				track_id: "trk_main",
				new_track_id: "trk_up",
			}),
		);
		expect(starts(out.doc, "trk_main")).toEqual([["seg_clip_b", 0]]);
		expect(out.doc.tracks.find((t) => t.id === "trk_up")?.layer).toBe(1);
		expect(at(out.doc, "seg_clip_a")).toBe(0);
		const into = ok(magnet(), [
			cmd("track.add", { id: "trk_o", type: "visual", layer: 5 }),
			cmd("segment.add", {
				track_id: "trk_o",
				id: "seg_o",
				asset: clip("asset_o"),
				at_us: 7_000_000,
				duration_us: 1_000_000,
			}),
			cmd("segment.move", {
				segment_id: "seg_o",
				track_id: "trk_main",
				at_us: 2_100_000,
			}),
		]);
		expect(starts(into.doc, "trk_main")).toEqual([
			["seg_clip_a", 0],
			["seg_o", 2_000_000],
			["seg_clip_b", 3_000_000],
		]);
		// trk_o was emptied by the move and goes with it (it had a segment before this batch's move)
		expect(into.doc.tracks.some((t) => t.id === "trk_o")).toBe(false);
	});

	test("a segment bound to words stays: the gap before it takes up a push, and a push into it is refused", () => {
		const doc = magnet();
		const pinned: VideoDocument = {
			...doc,
			tracks: doc.tracks.map((t) =>
				t.id === "trk_main"
					? {
							...t,
							segments: t.segments.map((s) =>
								s.id === "seg_clip_b"
									? {
											...s,
											at_us: 5_000_000,
											anchors: {
												start: { word_id: "w_2", edge: "start", offset_us: 0 },
											},
										}
									: s,
							),
						}
					: t,
			),
		};
		const fits = ok(
			pinned,
			cmd("segment.trim", {
				segment_id: "seg_clip_a",
				edge: "end",
				to_us: 4_000_000,
			}),
		);
		expect(at(fits.doc, "seg_clip_b")).toBe(5_000_000);
		const into = apply(
			pinned,
			cmd("segment.trim", {
				segment_id: "seg_clip_a",
				edge: "end",
				to_us: 6_000_000,
			}),
		);
		expect(into.ok).toBe(false);
		expect(into.errors[0]?.code).toBe("conflict");
		expect(into.errors[0]?.message).toContain("segment.set_anchors");
		// deleting before it: the pinned segment does not move
		expect(
			at(
				ok(pinned, cmd("segment.delete", { segment_id: "seg_clip_a" })).doc,
				"seg_clip_b",
			),
		).toBe(5_000_000);
	});

	// #1814: the magnet cannot pull a segment bound to words, so a trim that shortens the segment before it leaves a
	// gap there. The trim is taken (the user's choice of 2026-12-03) and the screen warns, by widerGapBeforePinned.
	describe("a trim before a segment bound to words is taken and leaves the gap (#1814)", () => {
		const BOUND = {
			start: { word_id: "w_2", edge: "start", offset_us: 0 },
		} as const;
		/** The sample's main track as the magnet main track, with `bind` ids bound to words (and moved to `at`). */
		const chain = (
			bind: { [id: string]: number },
			extra: (doc: VideoDocument) => VideoDocument = (d) => d,
		): VideoDocument => {
			const doc = extra(magnet());
			return {
				...doc,
				tracks: doc.tracks.map((t) =>
					t.id === "trk_main"
						? {
								...t,
								segments: t.segments.map((s) =>
									s.id in bind
										? { ...s, at_us: bind[s.id] ?? s.at_us, anchors: BOUND }
										: s,
								),
							}
						: t,
				),
			};
		};
		const durOf = (doc: VideoDocument, id: string) =>
			holder(doc, id)?.segments.find((s) => s.id === id)?.duration_us;
		const mainOf = (doc: VideoDocument) =>
			doc.tracks.find((t) => t.id === "trk_main") as Track;
		const trimEnd = (to_us: number, extra: { [key: string]: Json } = {}) =>
			cmd("segment.trim", {
				segment_id: "seg_clip_a",
				edge: "end",
				to_us,
				...extra,
			});
		/** The gap the trim widened before a bound segment, as the screen reads it from the two documents. */
		const widened = (doc: VideoDocument, command: Command) =>
			widerGapBeforePinned(mainOf(doc), mainOf(ok(doc, command).doc));

		// covers(command): segment-trim, main-track-magnet
		test("an end trim before a bound segment is taken: the bound one stays and the gap is named with its length", () => {
			const doc = chain({ seg_clip_b: 2_000_000 });
			const r = ok(doc, trimEnd(1_000_000));
			expect(durOf(r.doc, "seg_clip_a")).toBe(1_000_000);
			expect(at(r.doc, "seg_clip_b")).toBe(2_000_000);
			expect(widened(doc, trimEnd(1_000_000))).toEqual({
				segmentId: "seg_clip_b",
				widenedUs: 1_000_000,
			});
			// the AI gets the same document as a person
			const ai = runner.apply(doc, trimEnd(1_000_000), { actor: "ai" });
			expect(ai.ok).toBe(true);
			expect(
				mainOf(ai.doc).segments.map((s) => [s.at_us, s.duration_us]),
			).toEqual(mainOf(r.doc).segments.map((s) => [s.at_us, s.duration_us]));
		});

		test("a start trim shortens the segment the same way, so it leaves the same kind of gap", () => {
			const doc = chain({ seg_clip_b: 2_000_000 });
			const start = cmd("segment.trim", {
				segment_id: "seg_clip_a",
				edge: "start",
				to_us: 500_000,
			});
			const r = ok(doc, start);
			expect(at(r.doc, "seg_clip_a")).toBe(0);
			expect(durOf(r.doc, "seg_clip_a")).toBe(1_500_000);
			expect(at(r.doc, "seg_clip_b")).toBe(2_000_000);
			expect(widened(doc, start)?.widenedUs).toBe(500_000);
		});

		test("leave_gap is not a parameter: every trim already leaves the gap", () => {
			const doc = chain({ seg_clip_b: 2_000_000 });
			const r = apply(doc, trimEnd(1_000_000, { leave_gap: true }));
			expect(r.ok).toBe(false);
			expect(r.errors[0]?.code).toBe("bad_params");
		});

		test("with the magnet off, or on a track whose magnet does not work, a trim leaves its gap as before", () => {
			const off = setMain(chain({ seg_clip_b: 2_000_000 }), {
				track_id: "trk_main",
				magnet: false,
			}).doc;
			expect(durOf(ok(off, trimEnd(1_000_000)).doc, "seg_clip_a")).toBe(
				1_000_000,
			);
			const locked = ok(chain({ seg_clip_b: 2_000_000 }), [
				cmd("track.set", { track_id: "trk_main", locked: true }),
			]).doc;
			expect(apply(locked, trimEnd(1_000_000)).errors[0]?.code).toBe(
				"conflict",
			);
			const system = runner.apply(locked, trimEnd(1_000_000), {
				actor: "system",
			});
			expect(system.ok).toBe(true);
			expect(durOf(system.doc, "seg_clip_a")).toBe(1_000_000);
		});

		// #1814, 6a8e21175. The after/before gap difference is independent of the original gap.
		test("any shortening leaves the pinned clip in place and reports just the added gap", () => {
			for (const edge of ["start", "end"]) {
				for (let gap = 0; gap <= 7; gap++) {
					const pinnedAt = 2_000_000 + gap * 111_113;
					const doc = chain({ seg_clip_b: pinnedAt });
					for (let step = 1; step <= 11; step++) {
						const removed = Math.floor((step * 2_000_000) / 12);
						const after = ok(
							doc,
							cmd("segment.trim", {
								segment_id: "seg_clip_a",
								edge,
								to_us: edge === "end" ? 2_000_000 - removed : removed,
							}),
						).doc;
						expect(at(after, "seg_clip_b")).toBe(pinnedAt);
						expect(at(after, "seg_clip_a")).toBe(0);
						expect(durOf(after, "seg_clip_a")).toBe(2_000_000 - removed);
						expect(
							widerGapBeforePinned(mainOf(doc), mainOf(after)),
							JSON.stringify({ edge, pinnedAt, removed }),
						).toEqual({
							segmentId: "seg_clip_b",
							widenedUs: removed,
						});
					}
				}
			}
		});

		test("a gap that is already there: shortening widens it by the change only, growing into it widens nothing", () => {
			// clip a 0-2 s, a 3 s gap, clip b bound at 5 s
			const doc = chain({ seg_clip_b: 5_000_000 });
			expect(widened(doc, trimEnd(1_500_000))).toEqual({
				segmentId: "seg_clip_b",
				widenedUs: 500_000,
			});
			expect(at(ok(doc, trimEnd(4_000_000)).doc, "seg_clip_b")).toBe(5_000_000);
			expect(widened(doc, trimEnd(4_000_000))).toBeUndefined();
			// a trim that does not change the end is no change, so no gap
			expect(ok(doc, trimEnd(2_000_000)).doc).toBe(doc);
		});

		test("an unbound segment between is pulled, so the gap opens before the next bound one: it is named", () => {
			// a (unbound), b (unbound), c bound at 4 s: shortening a pulls b and leaves the gap before c
			const doc = chain(
				{ seg_c: 4_000_000 },
				(d) =>
					ok(d, [
						cmd("segment.add", {
							track_id: "trk_main",
							id: "seg_c",
							asset: clip("asset_c"),
							at_us: 4_000_000,
							duration_us: 1_000_000,
						}),
					]).doc,
			);
			expect(widened(doc, trimEnd(1_000_000))?.segmentId).toBe("seg_c");
			expect(at(ok(doc, trimEnd(1_000_000)).doc, "seg_clip_b")).toBe(1_000_000);
			// on an all-bound chain the next bound one is named; unbinding it moves the gap down to the one after it
			const allBound = chain(
				{ seg_clip_a: 0, seg_clip_b: 2_000_000, seg_c: 4_000_000 },
				(d) =>
					ok(d, [
						cmd("segment.add", {
							track_id: "trk_main",
							id: "seg_c",
							asset: clip("asset_c"),
							at_us: 4_000_000,
							duration_us: 1_000_000,
						}),
					]).doc,
			);
			expect(widened(allBound, trimEnd(1_000_000))?.segmentId).toBe(
				"seg_clip_b",
			);
			const unbound = ok(allBound, [
				cmd("segment.set_anchors", { segment_id: "seg_clip_b", start: null }),
			]).doc;
			expect(widened(unbound, trimEnd(1_000_000))?.segmentId).toBe("seg_c");
		});

		test("a segment bound at both edges counts too; a trim with no bound segment after it widens nothing", () => {
			const both = chain({ seg_clip_b: 2_000_000 });
			const doc: VideoDocument = {
				...both,
				tracks: both.tracks.map((t) =>
					t.id === "trk_main"
						? {
								...t,
								segments: t.segments.map((s) =>
									s.id === "seg_clip_b"
										? {
												...s,
												anchors: {
													start: {
														word_id: "w_1",
														edge: "start",
														offset_us: 0,
													},
													end: { word_id: "w_2", edge: "end", offset_us: 0 },
												},
											}
										: s,
								),
							}
						: t,
				),
			};
			expect(widened(doc, trimEnd(1_000_000))?.segmentId).toBe("seg_clip_b");
			// the bound segment is the last one: nothing after it, so its own trim leaves no gap before a bound segment
			const lastTrim = cmd("segment.trim", {
				segment_id: "seg_clip_b",
				edge: "end",
				to_us: 3_000_000,
			});
			expect(durOf(ok(doc, lastTrim).doc, "seg_clip_b")).toBe(1_000_000);
			expect(widened(doc, lastTrim)).toBeUndefined();
			// bound segment first, an unbound one after it: shortening the first pulls the second
			const first = chain({ seg_clip_a: 0 });
			expect(at(ok(first, trimEnd(1_000_000)).doc, "seg_clip_b")).toBe(
				1_000_000,
			);
			expect(widened(first, trimEnd(1_000_000))).toBeUndefined();
		});
	});

	test("딸린 조각 follow the main segment they start on; a words-bound one by its start follows its words", () => {
		const doc = ok(magnet(), overlay("seg_up", 2_500_000)).doc;
		const r = ok(doc, cmd("segment.delete", { segment_id: "seg_clip_a" }));
		// clip b went from 2 s to 0: the overlay that started on it goes from 2.5 s to 0.5 s
		expect(at(r.doc, "seg_up")).toBe(500_000);
		expect(r.changed_ids).toContain("seg_up");
		// the words-bound title (0 s, on clip a's span) went with clip a (#1626); the voice (0-4 s) is longer than
		// clip a, so it stays
		expect(at(r.doc, "seg_title")).toBeUndefined();
		expect(at(r.doc, "seg_voice")).toBe(0);
		// an insert at 0 pushes clip a, and the voice that starts on it goes along
		const pushed = ok(doc, [
			{
				type: "segment.insert",
				params: {
					asset: clip("asset_n"),
					id: "seg_n",
					at_us: 0,
					duration_us: 1_000_000,
				},
			},
		]);
		expect(at(pushed.doc, "seg_voice")).toBe(1_000_000);
		expect(at(pushed.doc, "seg_title")).toBe(0);
		expect(at(pushed.doc, "seg_up")).toBe(3_500_000);
	});

	test("a follower that would overlap goes onto a new track right above its own, in the same command", () => {
		const doc = ok(magnet(), [
			...overlay("seg_stay", 500_000, "trk_o"),
			cmd("segment.add", {
				track_id: "trk_o",
				id: "seg_go",
				asset: words("asset_go"),
				at_us: 2_600_000,
				duration_us: 500_000,
			}),
		]).doc;
		const r = ok(
			doc,
			cmd("segment.delete", {
				segment_id: "seg_clip_a",
				dependents: "keep",
			}),
		);
		// seg_stay (on clip a) is kept; seg_go follows clip b from 2.6 s to 0.6 s, onto seg_stay (0.5-1 s): it moves up
		expect(at(r.doc, "seg_go")).toBe(600_000);
		const up = holder(r.doc, "seg_go");
		expect(up?.id).not.toBe("trk_o");
		const own = r.doc.tracks.find((t) => t.id === "trk_o");
		expect(up?.layer).toBe((own?.layer ?? 0) + 1);
	});

	test("a frame's own tracks never follow", () => {
		const doc = ok(
			createDocument({
				name: "letterbox",
				canvas: { width: 1080, height: 1920, fps: { num: 30, den: 1 } },
			}),
			[
				{ type: "frame.apply", params: { frame: "letterbox" } },
				{
					type: "segment.insert",
					params: {
						asset: clip("asset_a"),
						id: "seg_a",
						at_us: 0,
						duration_us: 1_000_000,
					},
				},
				{
					type: "segment.insert",
					params: {
						asset: clip("asset_b"),
						id: "seg_b",
						at_us: 1_000_000,
						duration_us: 1_000_000,
					},
				},
				cmd("segment.add", {
					track_id: "trk_subtitle",
					id: "seg_sub",
					asset: words("asset_sub"),
					at_us: 1_200_000,
					duration_us: 300_000,
				}),
			],
		).doc;
		const r = ok(doc, cmd("segment.delete", { segment_id: "seg_a" }));
		expect(at(r.doc, "seg_b")).toBe(0);
		expect(at(r.doc, "seg_sub")).toBe(1_200_000);
	});

	// covers(command): overlay-track-auto
	test("an overlay or audio track a delete or move empties goes; renamed, locked, main and never-filled tracks stay", () => {
		const doc = ok(magnet(), [
			...overlay("seg_one", 6_000_000, "trk_one"),
			...overlay("seg_named", 6_000_000, "trk_named"),
			cmd("track.set", { track_id: "trk_named", name: "자막" }),
			cmd("track.add", { id: "trk_empty", type: "visual" }),
		]).doc;
		const r = ok(doc, [
			cmd("segment.delete", { segment_id: "seg_one" }),
			cmd("segment.delete", { segment_id: "seg_named" }),
			cmd("segment.delete", { segment_id: "seg_voice" }),
		]);
		const ids = r.doc.tracks.map((t) => t.id);
		expect(ids).not.toContain("trk_one");
		expect(ids).toContain("trk_named");
		expect(ids).toContain("trk_empty");
		// the sample's audio track is named "voice": a name of its own, so it stays
		expect(ids).toContain("trk_voice");
		expect(r.changed_ids).toContain("trk_one");
		// the main track stays even when its last segment goes
		const bare = ok(magnet(), [
			cmd("segment.delete", { segment_id: "seg_clip_a" }),
			cmd("segment.delete", { segment_id: "seg_clip_b" }),
		]);
		expect(mainTrackOf(bare.doc)?.id).toBe("trk_main");
	});

	test("one gesture is one history entry: one undo brings back the pushed segments, followers and the dropped track", () => {
		const doc = ok(magnet(), overlay("seg_up", 2_500_000)).doc;
		const history = new History(runner, doc);
		const r = history.apply(
			[
				cmd("segment.delete", { segment_id: "seg_clip_a" }),
				cmd("segment.delete", { segment_id: "seg_up" }),
			],
			{ actor: "ai", label: "AI 편집" },
		);
		expect(r.ok).toBe(true);
		expect(history.doc.tracks.some((t) => t.id === "trk_seg_up")).toBe(false);
		history.undo();
		expect(history.doc).toBe(doc);
	});
});
