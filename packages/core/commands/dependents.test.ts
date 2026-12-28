// 딸린 조각 and 효과음 묶기 (glossary; docs/decisions.md 2026-11-23, #1626). The sample is shaped like a finished
// short: a letterbox document whose screen clips are bound to the first word of their stretch, and sound effects on
// the frame's sound effect track that start 230 ms and 110 ms before their clip (so their loudest point lands on the
// clip's first frame). By where they start, those sounds sit on the clip before; they belong to the clip they mark.
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { History } from "../history/index.ts";
import type { Json } from "../kernel/index.ts";
import { kinds, sampleDocument } from "../test/fixtures/sample-document.ts";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
	DEPENDENT_RULES,
	dependentsOf,
	withoutDependents,
} from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const SHA = "c".repeat(64);

const cmd = (type: string, params: { [key: string]: Json }): Command => ({
	type,
	params,
});
const apply = (
	doc: VideoDocument,
	commands: Command | Command[],
	actor: "human" | "ai" = "human",
) => runner.apply(doc, commands, { actor });
const ok = (
	doc: VideoDocument,
	commands: Command | Command[],
	actor: "human" | "ai" = "human",
) => {
	const r = apply(doc, commands, actor);
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r;
};
const find = (doc: VideoDocument, id: string) => {
	for (const t of doc.tracks)
		for (const s of t.segments) if (s.id === id) return { track: t, seg: s };
	return undefined;
};
const seg = (doc: VideoDocument, id: string): Segment => {
	const hit = find(doc, id);
	if (!hit) throw new Error(`no segment ${id}`);
	return hit.seg;
};
const clip = (id: string) => ({
	id,
	kind: "video",
	source: { root: "project", path: `media/${id}.mp4`, sha256: SHA },
	props: { duration_us: 10_000_000, width: 1920, height: 1080 },
});
const sound = (id: string, duration: number) => ({
	id,
	kind: "audio",
	source: { root: "project", path: `media/${id}.wav`, sha256: SHA },
	props: { duration_us: duration },
});
const text = (id: string) => ({ id, kind: "text", props: { text: "글자" } });
const word = (id: string, start: number, end: number) => ({
	word_id: id,
	start_us: start,
	end_us: end,
});

/**
 * Letterbox, words w1-w4 at 0, 1, 2, 3 s. Screen clips c1 0-1 s, c2 1-2 s, c3 2-4 s, each bound to its first word.
 * On the frame's sound effect track: s2 at 0.77 s (230 ms before c2), s3 at 1.89 s (110 ms before c3), and a card
 * chime at 0.6 s that marks no clip. A sticker-like text `up` at 0.3 s on its own track (on c1), and a subtitle on
 * the frame's subtitle track (on c1).
 */
function short(): VideoDocument {
	const start = ok(
		createDocument({
			name: "short",
			canvas: { width: 1080, height: 1920, fps: { num: 30, den: 1 } },
		}),
		{ type: "frame.apply", params: { frame: "letterbox" } },
	).doc;
	return ok(start, [
		cmd("script.set", {
			lines: [
				{
					id: "l1",
					text: "하나 둘 셋 넷",
					words: [
						{ id: "w1", text: "하나" },
						{ id: "w2", text: "둘" },
						{ id: "w3", text: "셋" },
						{ id: "w4", text: "넷" },
					],
				},
			],
		}),
		cmd("script.set_word_times", {
			times: [
				word("w1", 0, 1_000_000),
				word("w2", 1_000_000, 2_000_000),
				word("w3", 2_000_000, 3_000_000),
				word("w4", 3_000_000, 4_000_000),
			],
		}),
		...(
			[
				["c1", 0, 1_000_000, "w1"],
				["c2", 1_000_000, 1_000_000, "w2"],
				["c3", 2_000_000, 2_000_000, "w3"],
			] as const
		).flatMap(([id, at, duration, w]) => [
			cmd("segment.add", {
				track_id: "trk_screen",
				id,
				asset: clip(`asset_${id}`),
				at_us: at,
				duration_us: duration,
			}),
			cmd("segment.set_anchors", {
				segment_id: id,
				start: { word_id: w, edge: "start", offset_us: 0 },
			}),
		]),
		cmd("segment.add", {
			track_id: "trk_sfx",
			id: "s2",
			asset: sound("asset_s2", 400_000),
			at_us: 770_000,
			duration_us: 400_000,
		}),
		cmd("segment.add", {
			track_id: "trk_sfx",
			id: "s3",
			asset: sound("asset_s3", 300_000),
			at_us: 1_890_000,
			duration_us: 300_000,
		}),
		cmd("segment.add", {
			track_id: "trk_sfx",
			id: "chime",
			asset: sound("asset_chime", 100_000),
			at_us: 600_000,
			duration_us: 100_000,
		}),
		cmd("track.add", { id: "trk_up", type: "visual" }),
		cmd("segment.add", {
			track_id: "trk_up",
			id: "up",
			asset: text("asset_up"),
			at_us: 300_000,
			duration_us: 500_000,
		}),
		cmd("segment.add", {
			track_id: "trk_subtitle",
			id: "sub",
			asset: text("asset_sub"),
			at_us: 200_000,
			duration_us: 500_000,
		}),
	]).doc;
}

/** `short()` with s2 and s3 bound (`segment.bind`). */
const bound = () =>
	ok(short(), cmd("segment.bind", { segment_ids: ["s2", "s3"] })).doc;

describe("딸린 조각", () => {
	test("the sample's main track is the frame's screen track with its magnet on", () => {
		const main = short().tracks.find((t) => t.main !== undefined);
		expect(main?.id).toBe("trk_screen");
		expect(main?.main?.magnet).toBe(true);
	});

	test("a sound 110-230 ms before a clip belongs to that clip, not the one it starts on; the rest by where it starts", () => {
		const deps = dependentsOf(short());
		expect(deps.get("s2")).toMatchObject({ owner: "c2", rule: "sound" });
		expect(deps.get("s3")).toMatchObject({ owner: "c3", rule: "sound" });
		expect(deps.get("up")).toMatchObject({ owner: "c1", rule: "start" });
		// the chime marks no clip (no clip starts within 250 ms) and the frame's sound effect track has no start rule
		expect(deps.has("chime")).toBe(false);
		// a frame's own other tracks never belong
		expect(deps.has("sub")).toBe(false);
		expect(DEPENDENT_RULES.sound_window_us).toBe(250_000);
	});

	test("delete: the clip's dependents go in the same command; the next clip's sound, the chime and the subtitle stay; one undo brings all back", () => {
		const doc = short();
		const history = new History(runner, doc);
		history.apply(cmd("segment.delete", { segment_id: "c1" }), {
			actor: "human",
			label: "delete",
		});
		const after = history.doc;
		expect(find(after, "c1")).toBeUndefined();
		expect(find(after, "up")).toBeUndefined();
		// the overlay track the delete emptied goes too
		expect(after.tracks.some((t) => t.id === "trk_up")).toBe(false);
		expect(seg(after, "s2").at_us).toBe(770_000);
		expect(seg(after, "chime").at_us).toBe(600_000);
		expect(seg(after, "sub").at_us).toBe(200_000);
		history.undo();
		expect(history.doc).toEqual(doc);
	});

	test("delete with dependents: keep leaves them where they are", () => {
		const r = ok(
			short(),
			cmd("segment.delete", { segment_id: "c1", dependents: "keep" }),
		);
		expect(seg(r.doc, "up").at_us).toBe(300_000);
	});

	// #1626, 52673ad69. A sound as long as its owner follows the picture, one microsecond longer stays put.
	test("deletion and dragging agree on which sounds outlast the selected clip", () => {
		const main = ok(sampleDocument(), [
			cmd("track.set_main", { track_id: "trk_main" }),
			cmd("track.add", { id: "trk_fx", type: "audio" }),
		]).doc;
		for (const start of [0, 1, 99_999, 249_999]) {
			for (const length of [
				1, 777_777, 1_999_999, 2_000_000, 2_000_001, 2_222_222,
			]) {
				const doc = ok(
					main,
					cmd("segment.add", {
						track_id: "trk_fx",
						id: "fx",
						asset: sound("fx-asset", length),
						at_us: start,
						duration_us: length,
					}),
				).doc;
				const deleted = ok(
					doc,
					cmd("segment.delete", { segment_id: "seg_clip_a" }),
				).doc;
				const moved = ok(
					doc,
					cmd("segment.move", { segment_id: "seg_clip_a", at_us: 4_000_000 }),
				).doc;
				const outlasts = length > 2_000_000;
				expect(
					Boolean(find(deleted, "fx")),
					JSON.stringify({ start, length }),
				).toBe(outlasts);
				expect(seg(moved, "fx").at_us).toBe(
					start + (outlasts ? 0 : seg(moved, "seg_clip_a").at_us),
				);
			}
		}
	});

	test("a sound longer than its clip (a narration or music under several clips) stays when the clip goes or is dragged; the magnet still shifts it", () => {
		const doc = ok(sampleDocument(), [
			{ type: "track.set_main", params: { track_id: "trk_main" } },
			cmd("track.add", { id: "trk_fx", type: "audio" }),
			cmd("segment.add", {
				track_id: "trk_fx",
				id: "fx_a",
				asset: sound("asset_fx_a", 300_000),
				at_us: 100_000,
				duration_us: 300_000,
			}),
		]).doc;
		// seg_voice (0-4 s) starts with clip a (0-2 s): it belongs to it but outlasts it
		expect(dependentsOf(doc).get("seg_voice")).toMatchObject({
			owner: "seg_clip_a",
			outlasts: true,
		});
		expect(dependentsOf(doc).get("fx_a")).toMatchObject({
			owner: "seg_clip_a",
			outlasts: false,
		});
		const del = ok(doc, cmd("segment.delete", { segment_id: "seg_clip_a" }));
		expect(seg(del.doc, "seg_voice").at_us).toBe(0);
		expect(find(del.doc, "fx_a")).toBeUndefined();
		// clip a dragged after clip b (the magnet puts it at 2 s): the short sound follows, the voice stays
		const drag = ok(
			doc,
			cmd("segment.move", { segment_id: "seg_clip_a", at_us: 4_000_000 }),
		);
		expect(seg(drag.doc, "seg_clip_a").at_us).toBe(2_000_000);
		expect(seg(drag.doc, "fx_a").at_us).toBe(2_100_000);
		expect(seg(drag.doc, "seg_voice").at_us).toBe(0);
		// an insert at 0 pushes clip a by the magnet: the voice shifts with it (as before)
		const pushed = ok(
			doc,
			cmd("segment.insert", {
				asset: clip("asset_n"),
				id: "seg_n",
				at_us: 0,
				duration_us: 1_000_000,
			}),
		);
		expect(seg(pushed.doc, "seg_voice").at_us).toBe(1_000_000);
		expect(seg(pushed.doc, "fx_a").at_us).toBe(1_100_000);
	});

	test("drag: a moved clip takes its sounds along, marked placed by hand like the clip", () => {
		const doc = bound();
		// c2 (bound to words) goes after c3: from 1 s to 5 s
		const r = ok(
			doc,
			cmd("segment.move", { segment_id: "c2", at_us: 5_000_000 }),
		);
		expect(seg(r.doc, "c2").at_us).toBe(5_000_000);
		expect(seg(r.doc, "s2").at_us).toBe(4_770_000);
		expect(seg(r.doc, "s2").edited?.at_us).toBe(true);
		// still bound to c2's word: a new alignment keeps both where the person put them
		expect(seg(r.doc, "s2").anchors?.start?.word_id).toBe("w2");
		expect(seg(r.doc, "s3").at_us).toBe(1_890_000);
		expect(seg(r.doc, "up").at_us).toBe(300_000);
	});

	test("drag with the magnet off: the dependents follow too", () => {
		const off = ok(
			bound(),
			cmd("track.set_main", {
				track_id: "trk_screen",
				magnet: false,
			}),
		).doc;
		const r = ok(
			off,
			cmd("segment.move", { segment_id: "c1", at_us: 6_000_000 }),
		);
		expect(seg(r.doc, "up").at_us).toBe(6_300_000);
		expect(seg(r.doc, "s2").at_us).toBe(770_000);
	});

	test("trim a clip's start (magnet off): the sounds that mark it move with the start, what starts on it does not", () => {
		const off = ok(
			ok(
				bound(),
				cmd("track.set_main", {
					track_id: "trk_screen",
					magnet: false,
				}),
			).doc,
			[
				cmd("segment.add", {
					track_id: "trk_up",
					id: "mid",
					asset: text("asset_mid"),
					at_us: 1_500_000,
					duration_us: 300_000,
				}),
			],
		).doc;
		const r = ok(
			off,
			cmd("segment.trim", {
				segment_id: "c2",
				edge: "start",
				to_us: 1_200_000,
			}),
		);
		expect(seg(r.doc, "c2").at_us).toBe(1_200_000);
		expect(seg(r.doc, "s2").at_us).toBe(970_000);
		expect(seg(r.doc, "mid").at_us).toBe(1_500_000);
	});

	test("trim a clip's end with the magnet on: the next clip's dependents follow it (as before)", () => {
		// an unbound sample: clips the magnet may move
		const doc = ok(sampleDocument(), [
			{ type: "track.set_main", params: { track_id: "trk_main" } },
			cmd("track.add", { id: "trk_fx", type: "audio" }),
			cmd("segment.add", {
				track_id: "trk_fx",
				id: "fx_b",
				asset: sound("asset_fx_b", 300_000),
				at_us: 1_800_000,
				duration_us: 300_000,
			}),
		]).doc;
		// fx_b starts on clip a (0-2 s) but 200 ms before clip b: it belongs to clip b
		expect(dependentsOf(doc).get("fx_b")?.owner).toBe("seg_clip_b");
		const r = ok(
			doc,
			cmd("segment.trim", {
				segment_id: "seg_clip_a",
				edge: "end",
				to_us: 1_000_000,
			}),
		);
		expect(seg(r.doc, "seg_clip_b").at_us).toBe(1_000_000);
		expect(seg(r.doc, "fx_b").at_us).toBe(800_000);
		// deleting clip a keeps it: it is clip b's
		const del = ok(doc, cmd("segment.delete", { segment_id: "seg_clip_a" }));
		expect(seg(del.doc, "fx_b").at_us).toBe(0);
	});

	test("a batch that names a clip and its dependent deletes each once", () => {
		const doc = short();
		expect(withoutDependents(doc, ["c1", "up", "s2"])).toEqual(["c1", "s2"]);
		const r = ok(
			doc,
			withoutDependents(doc, ["c1", "up", "s2"]).map((id) =>
				cmd("segment.delete", { segment_id: id }),
			),
		);
		expect(find(r.doc, "up")).toBeUndefined();
		expect(find(r.doc, "s2")).toBeUndefined();
		// without the filter the second delete finds nothing and the batch is refused
		const twice = apply(doc, [
			cmd("segment.delete", { segment_id: "c1" }),
			cmd("segment.delete", { segment_id: "up" }),
		]);
		expect(twice.ok).toBe(false);
		expect(twice.errors[0]?.code).toBe("not_found");
	});
});

describe("효과음 묶기", () => {
	test("segment.bind: each sound takes its clip's start word, keeping its distance to the clip; nothing moves", () => {
		const doc = bound();
		expect(seg(doc, "s2").anchors).toEqual({
			start: { word_id: "w2", edge: "start", offset_us: -230_000 },
		});
		expect(seg(doc, "s3").anchors).toEqual({
			start: { word_id: "w3", edge: "start", offset_us: -110_000 },
		});
		expect(seg(doc, "s2").at_us).toBe(770_000);
		expect(seg(doc, "s3").at_us).toBe(1_890_000);
	});

	test("a new alignment moves each clip and its sound together", () => {
		const r = ok(
			bound(),
			cmd("script.set_word_times", {
				times: [
					word("w2", 1_500_000, 2_200_000),
					word("w3", 2_500_000, 3_000_000),
				],
			}),
			"ai",
		);
		expect(seg(r.doc, "c2").at_us).toBe(1_500_000);
		expect(seg(r.doc, "s2").at_us).toBe(1_270_000);
		expect(seg(r.doc, "c3").at_us).toBe(2_500_000);
		expect(seg(r.doc, "s3").at_us).toBe(2_390_000);
	});

	test("an alignment that makes two sounds overlap puts one onto another audio track instead of refusing", () => {
		const doc = ok(bound(), [
			cmd("segment.add", {
				track_id: "trk_sfx",
				id: "s4",
				asset: sound("asset_s4", 300_000),
				at_us: 3_000_000,
				duration_us: 300_000,
			}),
			cmd("segment.set_anchors", {
				segment_id: "s4",
				start: { word_id: "w4", edge: "start", offset_us: 0 },
			}),
		]).doc;
		// w4 now starts at 2.05 s: s4 (2.05-2.35 s) would overlap s3 (1.89-2.19 s)
		const r = ok(
			doc,
			cmd("script.set_word_times", {
				times: [word("w4", 2_050_000, 4_000_000)],
			}),
			"ai",
		);
		const s4 = find(r.doc, "s4");
		expect(s4?.seg.at_us).toBe(2_050_000);
		expect(s4?.track.id).not.toBe("trk_sfx");
		expect(s4?.track.type).toBe("audio");
		expect(find(r.doc, "s3")?.track.id).toBe("trk_sfx");
	});

	test("a sound moved by hand is bound again where it now is: to a clip's word, to a word, or to nothing", () => {
		const doc = ok(
			bound(),
			cmd("track.add", { id: "trk_a2", type: "audio" }),
		).doc;
		// to another track, 200 ms before c3: c3's word
		const near = ok(
			doc,
			cmd("segment.move", {
				segment_id: "s2",
				track_id: "trk_a2",
				at_us: 1_800_000,
			}),
		);
		expect(seg(near.doc, "s2").anchors).toEqual({
			start: { word_id: "w3", edge: "start", offset_us: -200_000 },
		});
		// the move's own "placed by hand" mark goes: it follows the words again
		expect(seg(near.doc, "s2").edited?.at_us).toBeUndefined();
		// 100 ms before w4, where no clip starts: w4
		const onWord = ok(
			doc,
			cmd("segment.move", { segment_id: "s2", at_us: 2_900_000 }),
		);
		expect(seg(onWord.doc, "s2").anchors).toEqual({
			start: { word_id: "w4", edge: "start", offset_us: -100_000 },
		});
		// nothing within 250 ms: unbound
		const away = ok(
			doc,
			cmd("segment.move", { segment_id: "s2", at_us: 3_500_000 }),
		);
		expect(seg(away.doc, "s2").anchors).toBeUndefined();
		expect(seg(away.doc, "s2").at_us).toBe(3_500_000);
	});

	test("segment.insert {bind: true}: a sound put in near a clip takes its word; without bind it stays unbound", () => {
		const put = (bind: boolean) =>
			ok(
				short(),
				cmd("segment.insert", {
					asset: sound("asset_new", 300_000),
					id: "new",
					to: "audio",
					at_us: 1_900_000,
					...(bind ? { bind: true } : {}),
				}),
			).doc;
		expect(seg(put(true), "new").anchors).toEqual({
			start: { word_id: "w3", edge: "start", offset_us: -100_000 },
		});
		expect(seg(put(false), "new").anchors).toBeUndefined();
		// a sound bound next to a clip placed by hand is placed by hand too (it shares the clip's fate)
		const moved = ok(
			short(),
			cmd("segment.move", { segment_id: "c2", at_us: 5_000_000 }),
		).doc;
		const r = ok(
			moved,
			cmd("segment.insert", {
				asset: sound("asset_new", 300_000),
				id: "new",
				to: "audio",
				at_us: 4_800_000,
				bind: true,
			}),
			"ai",
		);
		expect(seg(r.doc, "new").anchors?.start?.word_id).toBe("w2");
		expect(seg(r.doc, "new").edited?.at_us).toBe(true);
		// bind goes with a sound only
		const refused = apply(
			short(),
			cmd("segment.insert", {
				asset: text("asset_t"),
				to: "overlay",
				at_us: 0,
				bind: true,
			}),
		);
		expect(refused.ok).toBe(false);
		expect(refused.errors[0]?.code).toBe("bad_params");
	});

	test("segment.bind refuses what it cannot bind", () => {
		const doc = short();
		const notSound = apply(doc, cmd("segment.bind", { segment_ids: ["up"] }));
		expect(notSound.errors[0]?.code).toBe("bad_params");
		const nothingNear = apply(
			doc,
			cmd("segment.bind", { segment_ids: ["chime"] }),
		);
		expect(nothingNear.errors[0]?.code).toBe("not_found");
		// a clip that is not bound to words: the sound follows the clip, there is no word to take
		const plain = ok(sampleDocument(), {
			type: "track.set_main",
			params: { track_id: "trk_main" },
		}).doc;
		const unbound = apply(
			plain,
			cmd("segment.bind", { segment_ids: ["seg_voice"] }),
		);
		expect(unbound.errors[0]?.code).toBe("not_found");
		expect(unbound.errors[0]?.message).toContain("seg_clip_a");
	});
});
