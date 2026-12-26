// segment.set_enlarged (크게 보이기, #1672): the fit, the mark, the refusals, one undo, and the title rule (fitTitleSpans) that
// empties the title lines for an enlarged screen segment's span. Letterbox is the frame whose enlarged region
// (y 160..1630) covers its title lines.
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { History } from "../history/index.ts";
import {
	checkStyle,
	ENLARGEABLE_KINDS,
	enlargedSpans,
	enlargeProblem,
	findFrame,
	findStyle,
	regionTransform,
	toUnitY,
} from "../templates/index.ts";
import {
	enlarge,
	picture,
	pieces,
	scene,
	screenAdd,
	US,
} from "../test/fixtures/enlarged-scene.ts";
import {
	apply,
	kinds,
	runner,
	seg,
} from "../test/fixtures/letterbox-document.ts";
import { type Command, fitTitleSpans, titleSpanEnd } from "./index.ts";

const frame = findFrame("letterbox");
const style = findStyle("dev-demo");
if (!frame || !style) throw new Error("templates missing");

function rejected(doc: VideoDocument, command: Command) {
	const r = runner.apply(doc, command, { actor: "ai" });
	expect(r.ok).toBe(false);
	expect(r.doc).toBe(doc);
	const first = r.errors[0];
	if (!first) throw new Error("a rejection carries an error");
	return first;
}

describe("segment.set_enlarged places the segment and marks it", () => {
	test("on: filled to the frame's enlarged region; off: back in the screen region, mark gone", () => {
		const doc = apply(scene(), enlarge("seg_b"));
		const on = seg(doc, "seg_b");
		const region = regionTransform(frame, frame.regions.enlarged, {
			width: 1080,
			height: 1470,
		});
		expect(on.props).toMatchObject({ ...region, enlarged: true });
		// the 1080:1470 picture fills the region exactly, so the centre is the region's centre
		expect(on.props.y).toBe(
			Math.round(
				toUnitY(
					frame,
					frame.regions.enlarged.y + frame.regions.enlarged.h / 2,
				) * 1e6,
			) / 1e6,
		);
		expect(on.props.scale_x).toBe(on.props.scale_y);
		expect(validateDocument(doc, kinds)).toEqual([]);
		const off = apply(doc, enlarge("seg_b", false));
		expect(seg(off, "seg_b").props).toMatchObject(
			regionTransform(frame, frame.regions.screen, {
				width: 1080,
				height: 1470,
			}),
		);
		expect("enlarged" in seg(off, "seg_b").props).toBe(false);
		expect(validateDocument(off, kinds)).toEqual([]);
	});

	test("another shape is fitted whole inside the region, never distorted", () => {
		const doc = apply(scene(), enlarge("seg_c"));
		const p = seg(doc, "seg_c").props;
		expect(p.scale_x).toBe(p.scale_y);
		expect(p).toMatchObject(
			regionTransform(frame, frame.regions.enlarged, {
				width: 1200,
				height: 800,
			}),
		);
	});

	test("asking for the state it already has changes nothing (same document object)", () => {
		const doc = apply(scene(), enlarge("seg_b"));
		expect(apply(doc, enlarge("seg_b"))).toBe(doc);
		const off = apply(doc, enlarge("seg_b", false));
		expect(apply(off, enlarge("seg_b", false))).toBe(off);
	});

	test("a person's toggle marks the touched props edited; the AI's leaves the marks as they are", () => {
		const human = apply(scene(), enlarge("seg_b"), "human");
		expect(seg(human, "seg_b").edited).toMatchObject({
			"props.x": true,
			"props.y": true,
			"props.scale_x": true,
			"props.scale_y": true,
			"props.enlarged": true,
		});
		expect(
			seg(apply(scene(), enlarge("seg_b")), "seg_b").edited,
		).toBeUndefined();
	});

	test("one undo puts the placement, the mark and the title pieces back together", () => {
		const history = new History(runner, scene());
		const before = JSON.stringify(history.doc);
		const entries = history.entries.length;
		history.apply(enlarge("seg_b"), { actor: "human", label: "크게 보이기" });
		expect(history.entries.length).toBe(entries + 1);
		expect(pieces(history.doc)).toHaveLength(2);
		history.undo();
		expect(JSON.stringify(history.doc)).toBe(before);
		history.redo();
		expect(pieces(history.doc)).toHaveLength(2);
	});
});

describe("segment.set_enlarged rejects what cannot be enlarged", () => {
	test("a document without a frame, an unknown segment, a missing flag and an unknown param", () => {
		let doc = createDocument({ name: "plain" });
		doc = apply(doc, [
			{ type: "track.add", params: { id: "trk_x", type: "visual" } },
			{
				type: "segment.add",
				params: {
					track_id: "trk_x",
					id: "seg_x",
					at_us: 0,
					duration_us: US,
					asset: picture("x", 1080, 1470),
				},
			},
		]);
		expect(rejected(doc, enlarge("seg_x"))).toMatchObject({
			code: "bad_params",
			path: "params.segment_id",
		});
		expect(rejected(doc, enlarge("seg_x")).message).toContain("no frame");
		const s = scene();
		expect(rejected(s, enlarge("seg_nope")).code).toBe("not_found");
		expect(
			rejected(s, {
				type: "segment.set_enlarged",
				params: { segment_id: "seg_b" },
			}),
		).toMatchObject({ code: "bad_params", path: "params.enlarged" });
		expect(
			rejected(s, {
				type: "segment.set_enlarged",
				params: { segment_id: "seg_b", enlarged: true, extra: 1 },
			}).code,
		).toBe("bad_params");
	});

	test("a segment off the frame's screen track", () => {
		const doc = apply(scene(), [
			{ type: "track.add", params: { id: "trk_over", type: "visual" } },
			screenAdd("seg_over", 0, 2 * US, 1080, 1470, "trk_over"),
		]);
		const e = rejected(doc, enlarge("seg_over"));
		expect(e).toMatchObject({ code: "bad_params", path: "params.segment_id" });
		expect(e.message).toContain("not on a screen track");
		// a title line is not a screen segment either
		expect(rejected(doc, enlarge("seg_title_1")).code).toBe("bad_params");
	});

	test("a kind other than video and image, and an asset without a size", () => {
		const off = apply(scene(), {
			type: "track.set_main",
			params: { track_id: null },
		});
		const withShape = apply(off, {
			type: "segment.add",
			params: {
				track_id: "trk_screen",
				id: "seg_shape",
				at_us: 10 * US,
				duration_us: US,
				asset: {
					id: "asset_shape",
					kind: "solid",
					props: { color: "#ffffff" },
				},
			},
		});
		expect(rejected(withShape, enlarge("seg_shape")).message).toContain(
			"cannot be enlarged",
		);
		// no valid image lacks a size, so ask the check itself
		const bare = {
			...scene(),
			assets: scene().assets.map((a) =>
				a.id === "asset_seg_b" ? { ...a, props: {} } : a,
			),
		};
		const track = bare.tracks.find((t) => t.id === "trk_screen");
		if (!track) throw new Error("no screen track");
		expect(enlargeProblem(bare, track, seg(bare, "seg_b"))).toContain(
			"no width and height",
		);
		expect(
			enlargeProblem(scene(), track, seg(scene(), "seg_b")),
		).toBeUndefined();
	});

	test("keyframes on the fitted fields: the fit would be overridden, so it is a conflict", () => {
		const keyed = apply(scene(), {
			type: "keyframe.set",
			params: { segment_id: "seg_b", prop: "x", at_us: 0, value: 0.2 },
		});
		expect(rejected(keyed, enlarge("seg_b"))).toMatchObject({
			code: "conflict",
		});
	});

	test("the mark is declared by exactly the kinds the command accepts", () => {
		for (const id of ["video", "image", "text", "solid", "audio", "compound"])
			expect(kinds.get(id)?.hasField("enlarged")).toBe(
				ENLARGEABLE_KINDS.includes(id),
			);
		const bad = apply(scene(), enlarge("seg_b"));
		const wrong = {
			...bad,
			tracks: bad.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) =>
					s.id === "seg_b"
						? { ...s, props: { ...s.props, enlarged: "yes" } }
						: s,
				),
			})),
		};
		expect(validateDocument(wrong, kinds).map((e) => e.code)).toContain(
			"bad_type",
		);
	});
});

describe("the title rule: title lines are empty while an enlarged segment covers them", () => {
	test("the title is cut into pieces around the enlarged span, on both lines, sharing one asset", () => {
		const doc = apply(scene(), enlarge("seg_b"));
		expect(pieces(doc)).toEqual([
			["seg_title_1", 0, 4 * US],
			["seg_title_1.2", 7 * US, 3 * US],
		]);
		expect(pieces(doc, "trk_title_2")).toEqual([
			["seg_title_2", 0, 4 * US],
			["seg_title_2.2", 7 * US, 3 * US],
		]);
		const track = doc.tracks.find((t) => t.id === "trk_title_1");
		expect(new Set(track?.segments.map((s) => s.asset_id)).size).toBe(1);
		expect(seg(doc, "seg_title_1.2").props.y).toBe(
			seg(doc, "seg_title_1").props.y,
		);
		expect(validateDocument(doc, kinds)).toEqual([]);
		// the card, the subtitle and the screen tracks are not the rule's
		expect(titleSpanEnd(doc)).toBe(10 * US);
	});

	test("turning it off, deleting it or switching it off (조각 끄기) puts the whole title back", () => {
		const doc = apply(scene(), enlarge("seg_b"));
		const whole: [string, number, number][] = [["seg_title_1", 0, 10 * US]];
		expect(pieces(apply(doc, enlarge("seg_b", false)))).toEqual(whole);
		expect(
			pieces(
				apply(doc, { type: "segment.delete", params: { segment_id: "seg_b" } }),
			),
		).toEqual(whole);
		expect(
			pieces(
				apply(doc, {
					type: "segment.set_disabled",
					params: { segment_id: "seg_b", disabled: true },
				}),
			),
		).toEqual(whole);
		// the untouched pieces are gone from the document, not hidden
		expect(
			apply(doc, enlarge("seg_b", false)).tracks.find(
				(t) => t.id === "trk_title_1",
			)?.segments,
		).toHaveLength(1);
	});

	test("two enlarged segments in a row are one span; two apart are two", () => {
		const row = apply(scene(), [enlarge("seg_b"), enlarge("seg_c")]);
		expect(enlargedSpans(row)).toEqual([[4 * US, 10 * US]]);
		expect(pieces(row)).toEqual([["seg_title_1", 0, 4 * US]]);
		const apart = apply(scene(), [enlarge("seg_a"), enlarge("seg_c")]);
		expect(pieces(apart)).toEqual([["seg_title_1", 4 * US, 3 * US]]);
		// the first piece keeps the title's id even when it no longer starts at 0 (the case just above)
	});

	test("when everything is enlarged the title keeps the whole video instead of vanishing", () => {
		const all = apply(scene(), [
			enlarge("seg_a"),
			enlarge("seg_b"),
			enlarge("seg_c"),
		]);
		expect(pieces(all)).toEqual([["seg_title_1", 0, 10 * US]]);
		expect(frame.tracks.filter((t) => t.role === "title")).toHaveLength(2);
		// ...and the style check says the title is still there
		const bad = checkStyle(all, style, frame).checks.find(
			(c) => c.id === "enlarged_title",
		);
		expect(bad?.ok).toBe(false);
		expect(String(bad?.value)).toContain("seg_title_1");
	});

	test("the end follows the video after enlarging: longer and shorter, pieces never count as content", () => {
		const doc = apply(scene(), enlarge("seg_b"));
		const longer = apply(doc, {
			type: "segment.trim",
			params: { segment_id: "seg_voice", edge: "end", to_us: 12 * US },
		});
		expect(pieces(longer)).toEqual([
			["seg_title_1", 0, 4 * US],
			["seg_title_1.2", 7 * US, 5 * US],
		]);
		// everything after the enlarged picture gets shorter: the title's end comes in with it
		const shorter = apply(doc, [
			{ type: "segment.delete", params: { segment_id: "seg_c" } },
			{
				type: "segment.trim",
				params: { segment_id: "seg_voice", edge: "end", to_us: 8 * US },
			},
		]);
		expect(pieces(shorter)).toEqual([
			["seg_title_1", 0, 4 * US],
			["seg_title_1.2", 7 * US, 1 * US],
		]);
		expect(titleSpanEnd(shorter)).toBe(8 * US);
		// the enlarged picture is last and the narration is short: the last piece disappears
		const last = apply(shorter, {
			type: "segment.trim",
			params: { segment_id: "seg_voice", edge: "end", to_us: 6 * US },
		});
		expect(pieces(last)).toEqual([["seg_title_1", 0, 4 * US]]);
	});

	test("moving the enlarged segment moves the hole; a word-time change moves it too", () => {
		let doc = scene();
		const words = doc.script.lines.map((l) => l.words);
		const times = (shift: number) =>
			words.flatMap((list, li) =>
				list.map((w, k) => {
					const base = [0, 4 * US, 7 * US][li] ?? 0;
					const start = base + k * 500_000 + (li > 0 ? shift : 0);
					return { word_id: w.id, start_us: start, end_us: start + 400_000 };
				}),
			);
		const first = (li: number) => words[li]?.[0]?.id ?? "";
		const lastWord = words[2]?.at(-1)?.id ?? "";
		doc = apply(doc, [
			{ type: "script.set_word_times", params: { times: times(0) } },
			{
				type: "segment.set_anchors",
				params: {
					segment_id: "seg_a",
					start: { word_id: first(0), edge: "start" },
					end: { word_id: first(1), edge: "start" },
				},
			},
			{
				type: "segment.set_anchors",
				params: {
					segment_id: "seg_b",
					start: { word_id: first(1), edge: "start" },
					end: { word_id: first(2), edge: "start" },
				},
			},
			{
				type: "segment.set_anchors",
				params: {
					segment_id: "seg_c",
					start: { word_id: first(2), edge: "start" },
					end: { word_id: lastWord, edge: "end" },
				},
			},
			enlarge("seg_b"),
		]);
		expect(pieces(doc)[0]).toEqual(["seg_title_1", 0, 4 * US]);
		// the later lines come one second later: the enlarged picture and the hole follow in the same entry
		const later = apply(doc, {
			type: "script.set_word_times",
			params: { times: times(US) },
		});
		expect(seg(later, "seg_b").at_us).toBe(5 * US);
		// the title's end moved with the last picture (it now ends with the later word times)
		expect(titleSpanEnd(later)).toBeGreaterThan(10 * US);
		expect(pieces(later)).toEqual([
			["seg_title_1", 0, 5 * US],
			["seg_title_1.2", 8 * US, titleSpanEnd(later) - 8 * US],
		]);
		expect(seg(later, "seg_title_1").timing).toBe("measured");
		expect(validateDocument(later, kinds)).toEqual([]);
		// a move of the picture on a track without a magnet does the same
		const loose = apply(doc, [
			{
				type: "segment.set_anchors",
				params: { segment_id: "seg_a", start: null, end: null },
			},
			{
				type: "segment.set_anchors",
				params: { segment_id: "seg_b", start: null, end: null },
			},
			{ type: "segment.delete", params: { segment_id: "seg_c" } },
			{ type: "track.set_main", params: { track_id: null } },
		]);
		const moved = apply(loose, {
			type: "segment.move",
			params: { segment_id: "seg_b", at_us: 5 * US },
		});
		expect(pieces(moved)).toEqual([
			["seg_title_1", 0, 5 * US],
			["seg_title_1.2", 8 * US, titleSpanEnd(moved) - 8 * US],
		]);
	});

	test("frame.set_title again replaces the title and the rule cuts it around the enlarged segment again", () => {
		const doc = apply(scene(), enlarge("seg_b"));
		const again = apply(doc, {
			type: "frame.set_title",
			params: {
				frame: "letterbox",
				style: "dev-demo",
				lines: ["다른 첫 줄", "다른 둘째 줄"],
			},
		});
		expect(pieces(again)).toEqual([
			["seg_title_1", 0, 4 * US],
			["seg_title_1.2", 7 * US, 3 * US],
		]);
		// one title asset per line, the old ones gone; both lines carry the new words
		const texts = again.tracks
			.filter((t) => t.id.startsWith("trk_title"))
			.flatMap((t) => t.segments)
			.map((s) => again.assets.find((a) => a.id === s.asset_id)?.props.text);
		expect(texts.sort()).toEqual([
			"다른 둘째 줄",
			"다른 둘째 줄",
			"다른 첫 줄",
			"다른 첫 줄",
		]);
		expect(validateDocument(again, kinds)).toEqual([]);
	});

	test("the rule changes nothing when the pieces already fit (same document object)", () => {
		const doc = apply(scene(), enlarge("seg_b"));
		expect(fitTitleSpans(doc)).toBe(doc);
	});

	test("a title cut by hand stays where it is, with or without an enlarged segment", () => {
		const cut = apply(
			scene(),
			{
				type: "segment.split",
				params: { segment_id: "seg_title_1", at_us: US },
			},
			"ai",
		);
		const doc = apply(cut, enlarge("seg_b"));
		expect(pieces(doc).map(([, at, duration]) => [at, duration])).toEqual([
			[0, US],
			[US, 9 * US],
		]);
		// the other line is still the rule's: cut around the picture
		expect(pieces(doc, "trk_title_2")).toHaveLength(2);
		// ...and the style check reports the hand-cut line as still showing
		const shown = checkStyle(doc, style, frame).checks.find(
			(c) => c.id === "enlarged_title",
		);
		expect(shown?.ok).toBe(false);
	});

	test("a piece a person trims is theirs: the rule stops following that line", () => {
		const doc = apply(scene(), enlarge("seg_b"));
		const trimmed = apply(
			doc,
			{
				type: "segment.trim",
				params: { segment_id: "seg_title_1.2", edge: "end", to_us: 9 * US },
			},
			"human",
		);
		expect(pieces(trimmed)[1]).toEqual(["seg_title_1.2", 7 * US, 2 * US]);
		const longer = apply(trimmed, {
			type: "segment.trim",
			params: { segment_id: "seg_voice", edge: "end", to_us: 12 * US },
		});
		expect(pieces(longer)[1]).toEqual(["seg_title_1.2", 7 * US, 2 * US]);
	});
});
