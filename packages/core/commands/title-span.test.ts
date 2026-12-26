// fitTitleSpans (#1012): the title lines run the whole video, kept by the rule in the same history entry as the edit.
import { describe, expect, test } from "bun:test";
import type { VideoDocument } from "../document/index.ts";
import { History } from "../history/index.ts";
import { Planner } from "../planner/index.ts";
import {
	apply,
	letterboxDoc,
	runner,
	SCRIPT,
	seg,
} from "../test/fixtures/letterbox-document.ts";
import { type Command, fitTitleSpans, titleSpanEnd } from "./index.ts";

describe("#1012: the title lines run the whole video (제목 2줄 영상 내내 고정)", () => {
	const TITLE = ["터미널 하나로 끝내는", "영상 편집"];
	const narrationAdd = (id: string, at: number, length: number): Command => ({
		type: "segment.add",
		params: {
			track_id: "trk_narration",
			id,
			at_us: at,
			duration_us: length,
			asset: {
				id: `asset_${id}`,
				kind: "placeholder",
				props: { for_kind: "audio" },
				provenance: { provider: "import", recipe_hash: "b".repeat(64) },
			},
		},
	});
	const titled = () =>
		apply(letterboxDoc(), [
			narrationAdd("seg_voice", 31_000, 6_000_000),
			{
				type: "frame.set_title",
				params: { frame: "letterbox", style: "dev-demo", lines: TITLE },
			},
		]);
	const end = (doc: VideoDocument) => {
		let e = 0;
		for (const t of doc.tracks)
			for (const s of t.segments)
				if (!t.id.startsWith("trk_title"))
					e = Math.max(e, s.at_us + s.duration_us);
		return e;
	};

	// #1012, a354ea530. Vary the first gap independently of duration to catch a title fitted to sound length alone.
	test("whole-video titles cover the timeline, including the silence before narration", () => {
		const base = letterboxDoc();
		for (let gap = 0; gap <= 4; gap++) {
			for (let seconds = 2; seconds <= 8; seconds++) {
				const at = gap * 123_451;
				const length = seconds * 1_000_003;
				const doc = apply(base, [
					narrationAdd("seg_voice", at, length),
					{
						type: "frame.set_title",
						params: { frame: "letterbox", style: "dev-demo", lines: TITLE },
					},
				]);
				for (const id of ["seg_title_1", "seg_title_2"]) {
					expect(
						[seg(doc, id).at_us, seg(doc, id).duration_us],
						JSON.stringify({ at, length }),
					).toEqual([0, at + length]);
				}
			}
		}
	});

	test("both lines start at 0 (frame 0 is not black) and end with everything else", () => {
		const doc = titled();
		for (const id of ["seg_title_1", "seg_title_2"]) {
			const t = seg(doc, id);
			expect(t.at_us).toBe(0);
			expect(t.at_us + t.duration_us).toBe(6_031_000);
			expect(t.anchors).toBeUndefined();
		}
		expect(end(doc)).toBe(6_031_000);
	});

	test("adding a line and a longer narration keeps the title to the new end, in the same entry", () => {
		const doc = titled();
		const r = runner.apply(
			doc,
			[
				{
					type: "script.set",
					params: {
						lines: [...SCRIPT, { id: "l4", text: "마지막으로 더 붙인 줄" }],
					},
				},
				{
					type: "segment.trim",
					params: { segment_id: "seg_voice", edge: "end", to_us: 8_500_000 },
				},
			],
			{ actor: "ai" },
		);
		expect(r.ok).toBe(true);
		expect(seg(r.doc, "seg_title_1").duration_us).toBe(8_500_000);
		expect(seg(r.doc, "seg_title_2").duration_us).toBe(8_500_000);
		expect(r.changed_ids).toContain("seg_title_1");
		// and back when the end comes in again
		const shorter = apply(r.doc, {
			type: "segment.trim",
			params: { segment_id: "seg_voice", edge: "end", to_us: 4_000_000 },
		});
		expect(seg(shorter, "seg_title_2").duration_us).toBe(4_000_000);
		// music longer than the rest is part of the video: the title stays over it too
		const music = apply(shorter, {
			type: "segment.add",
			params: {
				track_id: "trk_bgm",
				id: "seg_bgm",
				at_us: 0,
				duration_us: 5_000_000,
				asset: {
					id: "asset_bgm",
					kind: "placeholder",
					props: { for_kind: "audio" },
					provenance: { provider: "import", recipe_hash: "c".repeat(64) },
				},
			},
		});
		expect(seg(music, "seg_title_1").duration_us).toBe(5_000_000);
		expect(titleSpanEnd(music)).toBe(5_000_000);
	});

	test("the person's edit carries the title fit: one history entry, one undo puts both back", () => {
		const history = new History(runner, titled());
		const before = history.entries.length;
		history.apply(
			{
				type: "segment.trim",
				params: { segment_id: "seg_voice", edge: "end", to_us: 9_000_000 },
			},
			{ actor: "human", label: "Trim" },
		);
		expect(history.entries.length).toBe(before + 1);
		expect(seg(history.doc, "seg_title_1").duration_us).toBe(9_000_000);
		history.undo();
		expect(seg(history.doc, "seg_title_1").duration_us).toBe(6_031_000);
	});

	test("a title a person trims stays where they put it; frame.set_title places a whole-video one again", () => {
		const doc = titled();
		const r = runner.apply(
			doc,
			{
				type: "segment.trim",
				params: { segment_id: "seg_title_1", edge: "end", to_us: 2_000_000 },
			},
			{ actor: "human" },
		);
		expect(r.ok).toBe(true);
		expect(seg(r.doc, "seg_title_1").duration_us).toBe(2_000_000);
		const longer = apply(r.doc, {
			type: "segment.trim",
			params: { segment_id: "seg_voice", edge: "end", to_us: 9_000_000 },
		});
		expect(seg(longer, "seg_title_1").duration_us).toBe(2_000_000);
		expect(seg(longer, "seg_title_2").duration_us).toBe(9_000_000);
		const again = apply(longer, {
			type: "frame.set_title",
			params: { frame: "letterbox", style: "dev-demo", lines: TITLE },
		});
		expect(seg(again, "seg_title_1").duration_us).toBe(9_000_000);
	});

	test("a title cut in two is left alone instead of rejecting the edit", () => {
		const doc = titled();
		const r = runner.apply(
			doc,
			{
				type: "segment.split",
				params: { segment_id: "seg_title_1", at_us: 1_000_000 },
			},
			{ actor: "ai" },
		);
		expect(r.ok).toBe(true);
		const pieces =
			r.doc.tracks.find((t) => t.id === "trk_title_1")?.segments ?? [];
		expect(pieces.map((s) => [s.at_us, s.duration_us])).toEqual([
			[0, 1_000_000],
			[1_000_000, 5_031_000],
		]);
	});

	test("the rule changes nothing when the title already fits (same document object)", () => {
		const doc = titled();
		expect(fitTitleSpans(doc)).toBe(doc);
	});

	test("the planner draws both title lines at frame 0", () => {
		const doc = titled();
		const planner = new Planner(doc, {
			text: (r) => ({
				lines: [r.text],
				glyphs: [...r.text].map((ch, k) => ({
					index: k,
					text: ch,
					x: k * r.size,
					y: r.size * 0.8,
					line: 0,
				})),
				widths: [r.text.length * r.size],
				baseline: r.size * 0.8,
				height: r.lineHeight,
			}),
		});
		const ids = planner.frame(0).ops.map((o) => o.segment_id);
		expect(ids).toContain("seg_title_1");
		expect(ids).toContain("seg_title_2");
	});
});
