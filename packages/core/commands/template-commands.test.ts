// frame.apply, frame.set_title (#830: card and chime bound to words) and subtitles.build (#1811 per-line rebuild) on
// the letterbox frame and the dev-demo script style.
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	parseDocument,
	type ScriptLine,
	type Segment,
	serializeDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { estimateWordTimes } from "../providers/speech/estimate.ts";
import {
	cardBinding,
	checkStyle,
	FRAMES,
	findFrame,
	findStyle,
	frameMainTrackId,
	textWidthPx,
} from "../templates/index.ts";
import {
	apply,
	kinds,
	letterboxDoc,
	runner,
	SCRIPT,
	seg,
} from "../test/fixtures/letterbox-document.ts";

const frame = findFrame("letterbox");
if (!frame) throw new Error("templates missing");

describe("frame.apply and frame.set_title", () => {
	test("frame.apply adds the frame's tracks once", () => {
		const doc = letterboxDoc();
		expect(doc.tracks.map((t) => t.id)).toEqual(frame.tracks.map((t) => t.id));
		expect(
			apply(doc, { type: "frame.apply", params: { frame: "letterbox" } }).tracks
				.length,
		).toBe(frame.tracks.length);
		expect(
			runner.apply(doc, { type: "frame.apply", params: { frame: "nope" } })
				.errors[0]?.code,
		).toBe("not_found");
	});

	test("rebuilding a title preserves the assets shown on a locked card title track", () => {
		const title = (lines: string[]) => ({
			type: "frame.set_title",
			params: { frame: "letterbox", style: "dev-demo", lines },
		});
		const original = title(["A", "B"]);
		const changed = title(["C", "D"]);
		const locked = apply(letterboxDoc(), [
			original,
			{
				type: "track.set",
				params: { track_id: "trk_card_title", locked: true },
			},
		]);
		const reopened = parseDocument(serializeDocument(locked), { kinds });
		if (!reopened.ok) throw new Error(JSON.stringify(reopened.errors));
		for (const actor of ["human", "ai"] as const) {
			expect(runner.apply(reopened.doc, original, { actor }).ok).toBe(true);
			const result = runner.apply(locked, changed, { actor });
			expect(result.errors[0]?.code).toBe("conflict");
			expect(result.doc).toBe(locked);
		}
		expect(runner.apply(locked, changed, { actor: "system" }).ok).toBe(true);
	});

	test("frame.apply makes the frame's screen track the main track, magnet on; a document with a main track keeps it (#1094)", () => {
		for (const f of FRAMES) {
			const doc = apply(createDocument({ name: f.id }), {
				type: "frame.apply",
				params: { frame: f.id },
			});
			expect(
				doc.tracks.filter((t) => t.main).map((t) => [t.id, t.main]),
			).toEqual([[frameMainTrackId(f), { magnet: true }]]);
		}
		const blank = apply(createDocument({ name: "own" }), [
			{ type: "track.add", params: { id: "trk_own", type: "visual" } },
			{ type: "track.set_main", params: { track_id: "trk_own" } },
		]);
		const framed = apply(blank, {
			type: "frame.apply",
			params: { frame: "letterbox" },
		});
		expect(framed.tracks.filter((t) => t.main).map((t) => t.id)).toEqual([
			"trk_own",
		]);
	});

	test("#830: the card, its chime and the title are bound to words, not time literals", () => {
		let doc = letterboxDoc();
		doc = apply(doc, [
			{
				type: "segment.add",
				params: {
					track_id: "trk_sfx",
					id: "seg_card_sfx",
					at_us: 0,
					duration_us: 1_000_000,
					asset: {
						id: "asset_sfx",
						kind: "placeholder",
						props: { for_kind: "audio" },
						provenance: { provider: "import", recipe_hash: "a".repeat(64) },
					},
				},
			},
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["터미널 하나로 끝내는", "영상 편집"],
					sfx_segment_id: "seg_card_sfx",
				},
			},
		]);
		const card = seg(doc, "seg_card_panel");
		expect(card.anchors?.start).toEqual({
			word_id: "l1.w1",
			edge: "start",
			offset_us: 0,
		});
		// until the next line's first word: the card's intro; the last 0.4 s are the opening
		expect(card.anchors?.end).toEqual({
			word_id: "l2.w1",
			edge: "start",
			offset_us: 0,
		});
		expect(seg(doc, "seg_card_panel_open").anchors).toEqual({
			start: { word_id: "l2.w1", edge: "start", offset_us: 0 },
			end: { word_id: "l2.w1", edge: "start", offset_us: 400_000 },
		});
		expect(seg(doc, "seg_card_sfx").anchors?.start).toEqual({
			word_id: "l1.w1",
			edge: "start",
			offset_us: 600_000,
		});
		expect(card.timing).toBe("estimated");
		// measured times arrive: everything bound follows, nothing keeps an old literal
		const times = doc.script.lines.flatMap((l, li) =>
			l.words.map((w, k) => ({
				word_id: w.id,
				start_us: 300_000 + li * 2_500_000 + k * 300_000,
				end_us: 300_000 + li * 2_500_000 + k * 300_000 + 250_000,
			})),
		);
		doc = apply(doc, { type: "script.set_word_times", params: { times } });
		const card2 = seg(doc, "seg_card_panel");
		const open2 = seg(doc, "seg_card_panel_open");
		expect(card2.at_us).toBe(300_000);
		expect(card2.at_us + card2.duration_us).toBe(2_800_000);
		expect(open2.at_us).toBe(2_800_000);
		expect(open2.duration_us).toBe(400_000);
		expect(card2.timing).toBe("measured");
		// the opening still begins at the next line's first word, with the same keyframes
		expect(open2.keyframes?.mask_height?.map((k) => k.at_us)).toEqual([
			0, 400_000,
		]);
		expect(seg(doc, "seg_card_sfx").at_us).toBe(300_000 + 600_000);
		expect(
			seg(doc, "seg_card_title").keyframes?.scale_x?.map((k) => k.at_us),
		).toEqual([0, 250_000, 600_000, 850_000]);
		// #1012: the title is not bound to words; it runs from 0 to the end of everything else
		const title = seg(doc, "seg_title_2");
		expect(title.anchors).toBeUndefined();
		expect(title.at_us).toBe(0);
		expect(title.duration_us).toBe(open2.at_us + open2.duration_us);
		expect(title.timing).toBe("measured");
		expect(validateDocument(doc, kinds)).toEqual([]);
	});

	test("a card shortened by alignment drops keyframes past its end instead of rejecting the alignment", () => {
		let doc = letterboxDoc();
		doc = apply(doc, {
			type: "frame.set_title",
			params: { frame: "letterbox", lines: ["터미널", "편집"] },
		});
		const times = doc.script.lines.flatMap((l, li) =>
			l.words.map((w, k) => ({
				word_id: w.id,
				start_us: li * 300_000 + k * 10_000,
				end_us: li * 300_000 + k * 10_000 + 5_000,
			})),
		);
		doc = apply(doc, { type: "script.set_word_times", params: { times } });
		const card = seg(doc, "seg_card_panel");
		const open = seg(doc, "seg_card_panel_open");
		expect(card.duration_us).toBe(300_000);
		expect(open.at_us).toBe(300_000);
		expect(open.duration_us).toBe(400_000);
		for (const c of [card, open])
			for (const list of Object.values(c.keyframes ?? {}))
				for (const k of list)
					expect(k.at_us).toBeLessThanOrEqual(c.duration_us);
	});
});

// #1953: a line put right after the title line is where the card now ends and opens. `next_line_id` is not recorded, so
// the card follows the line after its title line only if it was bound to it before the edit.
describe("the title card follows the line after its title line (#1953)", () => {
	const style = findStyle("dev-demo");
	if (!style) throw new Error("templates missing");
	const cardTracks = new Set(
		frame.tracks.filter((t) => t.role === "card").map((t) => t.id),
	);
	const TITLE = {
		frame: "letterbox",
		style: "dev-demo",
		lines: ["터미널 하나로 끝내는", "영상 편집"],
	};
	const L1 = SCRIPT[0] as (typeof SCRIPT)[number];
	const L2 = SCRIPT[1] as (typeof SCRIPT)[number];
	const L3 = SCRIPT[2] as (typeof SCRIPT)[number];
	const NEW = { id: "l1a", text: "새 둘째 줄이 여기 들어감" };
	const withCard = (nextLine?: string) =>
		apply(letterboxDoc(), {
			type: "frame.set_title",
			params: { ...TITLE, ...(nextLine ? { next_line_id: nextLine } : {}) },
		});
	/** Every card piece's anchors as `word@offset`, by segment id. */
	const bound = (doc: VideoDocument) =>
		Object.fromEntries(
			doc.tracks
				.filter((t) => cardTracks.has(t.id))
				.flatMap((t) => t.segments)
				.map((s) => [
					s.id,
					(["start", "end"] as const).map((e) => {
						const a = s.anchors?.[e];
						return a ? `${a.word_id}@${a.offset_us}` : null;
					}),
				]),
		);
	/** The pieces hold from the title line to `word`, then open from it (the frame's `end_offset_us`, 0.4 s). */
	const expected = (word: string) => {
		const out: { [id: string]: (string | null)[] } = {};
		for (const id of ["back", "panel", "line_top", "line_bottom", "title"]) {
			out[`seg_card_${id}`] = ["l1.w1@0", `${word}@0`];
			out[`seg_card_${id}_open`] = [`${word}@0`, `${word}@400000`];
		}
		return out;
	};
	const setLines = (lines: { id: string; text: string }[]) =>
		({ type: "script.set", params: { lines } }) as const;

	// a4b0b75b9, 03a6b54d7 (#1953): empty lines can gain words in any order after insertion.
	test("after script edits the default card opens on the first spoken line; an explicitly later card stays", () => {
		for (const chosen of [undefined, "l3"]) {
			for (let mask = 0; mask < 16; mask++) {
				const blanks = Array.from({ length: 4 }, (_, i) => ({
					id: `insert${i}`,
					text: "단어 없는 줄",
					words: [],
				}));
				const before = apply(
					withCard(chosen),
					setLines([L1, ...blanks, L2, L3]),
				);
				const filled = blanks.map((line, i) =>
					mask & (1 << i) ? { id: line.id, text: "새 단어" } : line,
				);
				const after = apply(before, setLines([L1, ...filled, L2, L3]));
				const first = filled.find((line) => !("words" in line))?.id ?? "l2";
				expect(bound(after), `spoken lines ${mask}`).toEqual(
					expected(`${chosen ?? first}.w1`),
				);
			}
		}
	});

	test("the binding is read from the anchors: the title line and the next line's first word", () => {
		const doc = withCard();
		const b = cardBinding(doc, cardTracks);
		expect(b?.title.id).toBe("l1");
		expect(b?.word_id).toBe("l2.w1");
		expect(b?.next?.id).toBe("l2");
		expect(b?.following?.id).toBe("l2");
		expect(bound(doc)).toEqual(expected("l2.w1"));
		expect(cardBinding(letterboxDoc(), cardTracks)).toBeUndefined();
	});

	test("script.set with a line inserted at index 1 moves the card to the new second line, and the times follow", () => {
		const doc = withCard();
		const r = runner.apply(doc, setLines([L1, NEW, L2, L3]), { actor: "ai" });
		expect(r.ok).toBe(true);
		expect(validateDocument(r.doc, kinds)).toEqual([]);
		expect(bound(r.doc)).toEqual(expected("l1a.w1"));
		// the card, the new line and the script change are one command: one result, one undo step
		for (const id of Object.keys(expected("l1a.w1")))
			expect(r.changed_ids).toContain(id);
		// anchors are the binding; the planned times follow with the next timing command (script.estimate)
		const planned = apply(r.doc, { type: "script.estimate", params: {} });
		const times = estimateWordTimes(planned.script.lines, "ko");
		const opens = times.get("l1a.w1")?.start_us;
		expect(opens).toBeDefined();
		expect(seg(planned, "seg_card_panel_open").at_us).toBe(opens as number);
		const hold = seg(planned, "seg_card_panel");
		expect(hold.at_us + hold.duration_us).toBe(opens as number);
		expect(opens as number).toBeLessThan(times.get("l2.w1")?.start_us ?? 0);
	});

	test("with measured words the card opens at the new second line, not at the old one (the 8 s card)", () => {
		const doc = apply(withCard(), setLines([L1, NEW, L2, L3]));
		const measured = apply(doc, {
			type: "script.set_word_times",
			params: {
				times: doc.script.lines.flatMap((l, li) =>
					l.words.map((w, k) => ({
						word_id: w.id,
						start_us: 300_000 + li * 2_500_000 + k * 300_000,
						end_us: 300_000 + li * 2_500_000 + k * 300_000 + 250_000,
					})),
				),
			},
		});
		const open = seg(measured, "seg_card_panel_open");
		const hold = seg(measured, "seg_card_panel");
		expect(open.at_us).toBe(300_000 + 2_500_000);
		expect(hold.at_us + hold.duration_us).toBe(300_000 + 2_500_000);
		expect(open.at_us + open.duration_us).toBe(300_000 + 2_500_000 + 400_000);
	});

	test("script.insert_line after the title line moves the card to it, laid out with the planned times", () => {
		const doc = withCard();
		const after = apply(doc, {
			type: "script.insert_line",
			params: { after: "l1", ...NEW },
		});
		expect(bound(after)).toEqual(expected("l1a.w1"));
		const opens = estimateWordTimes(after.script.lines, "ko").get(
			"l1a.w1",
		)?.start_us;
		expect(seg(after, "seg_card_panel_open").at_us).toBe(opens as number);
		// the card was bound to the old second line before: still there for a line inserted anywhere else
		for (const at of ["l2", "l3"])
			expect(
				bound(
					apply(doc, {
						type: "script.insert_line",
						params: { after: at, ...NEW },
					}),
				),
			).toEqual(expected("l2.w1"));
	});

	test("the second line replaced by another id: the card follows the new second line instead of dangling", () => {
		const after = apply(
			withCard(),
			setLines([L1, { id: "n2", text: "다른 둘째 줄" }, L3]),
		);
		expect(bound(after)).toEqual(expected("n2.w1"));
	});

	test("an unrelated script edit leaves the card where it is", () => {
		const doc = withCard();
		const edits = {
			"a line appended": setLines([
				L1,
				L2,
				L3,
				{ id: "l4", text: "마지막 줄" },
			]),
			"a later line's text changed": setLines([
				L1,
				L2,
				{ ...L3, text: "다른 글로 바뀐 셋째 줄" },
			]),
			"a line inserted after the second": setLines([L1, L2, NEW, L3]),
			"the second line's later words changed": setLines([
				L1,
				{ ...L2, text: "명령 한 줄이면 다른 글" },
				L3,
			]),
		};
		for (const [what, command] of Object.entries(edits)) {
			const r = runner.apply(doc, command, { actor: "ai" });
			expect(r.ok, what).toBe(true);
			expect(bound(r.doc), what).toEqual(expected("l2.w1"));
			// the card's segments are the same objects and not in the change list
			for (const id of Object.keys(expected("l2.w1"))) {
				expect(seg(r.doc, id), what).toBe(seg(doc, id));
				expect(r.changed_ids, what).not.toContain(id);
			}
		}
		// a line put in front of the title line: the card stays on its title line and the line after it
		const before = apply(doc, {
			type: "script.insert_line",
			params: { after: null, id: "l0", text: "맨 앞에 끼운 줄" },
		});
		expect(bound(before)).toEqual(expected("l2.w1"));
	});

	test("a card bound to another line on purpose (next_line_id) stays when a line is inserted after the title line", () => {
		const doc = withCard("l3");
		expect(bound(doc)).toEqual(expected("l3.w1"));
		expect(bound(apply(doc, setLines([L1, NEW, L2, L3])))).toEqual(
			expected("l3.w1"),
		);
		expect(
			bound(
				apply(doc, {
					type: "script.insert_line",
					params: { after: "l1", ...NEW },
				}),
			),
		).toEqual(expected("l3.w1"));
	});

	test("a line without words after the title line is skipped; the card moves to it once script.set gives it words", () => {
		const doc = withCard();
		const item = (d: VideoDocument) =>
			checkStyle(d, style, frame).checks.find((c) => c.id === "card_next_line");
		const empty = apply(doc, {
			type: "script.insert_line",
			params: { after: "l1", id: "l1b", text: "" },
		});
		expect(empty.script.lines.map((l) => l.id)).toEqual([
			"l1",
			"l1b",
			"l2",
			"l3",
		]);
		expect(empty.script.lines[1]?.words).toEqual([]);
		// no first word to bind to: the card stays on the first line with words, and the check agrees
		expect(bound(empty)).toEqual(expected("l2.w1"));
		expect(item(empty)).toMatchObject({ level: "warn", ok: true });
		const filled = apply(
			empty,
			setLines([L1, { id: "l1b", text: "이제 단어가 생긴 줄" }, L2, L3]),
		);
		expect(bound(filled)).toEqual(expected("l1b.w1"));
		expect(item(filled)).toMatchObject({ level: "warn", ok: true });
		// the same through script.set that adds the line with words at once
		const wordless = apply(doc, {
			type: "script.set",
			params: {
				lines: [L1, { id: "l1b", text: "단어 없는 줄", words: [] }, L2, L3],
			},
		});
		expect(bound(wordless)).toEqual(expected("l2.w1"));
	});

	test("card_next_line warns for a card on another line, names the word it is bound to, and is silent without a card", () => {
		const item = (d: VideoDocument) =>
			checkStyle(d, style, frame).checks.find((c) => c.id === "card_next_line");
		const doc = withCard();
		expect(item(doc)).toMatchObject({ level: "warn", ok: true });
		expect(item(doc)?.value).toContain("l2.w1");
		const chosen = item(withCard("l3"));
		expect(chosen).toMatchObject({ level: "warn", ok: false });
		expect(chosen?.value).toContain("l3.w1");
		expect(chosen?.limit).toContain("l2.w1");
		// a document the commands could not make: no line with words after the title line is left
		const alone = {
			...doc,
			script: { lines: [doc.script.lines[0] as ScriptLine] },
		};
		expect(item(alone)).toMatchObject({ level: "warn", ok: false });
		expect(item(alone)?.value).toContain("l2.w1");
		// a frame with no card pieces yet has nothing to check
		expect(item(letterboxDoc())).toBeUndefined();
	});
});

describe("subtitles.build", () => {
	test("chunks: <= 5 words, one line, no subtitle under the card, the first chunk waits for the card", () => {
		let doc = letterboxDoc();
		doc = apply(doc, [
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["터미널 하나로 끝내는", "영상 편집"],
				},
			},
			{
				type: "subtitles.build",
				params: { frame: "letterbox", style: "dev-demo" },
			},
		]);
		const subs =
			doc.tracks.find((t) => t.id === "trk_subtitle")?.segments ?? [];
		expect(subs.length).toBeGreaterThan(2);
		expect(
			subs.every(
				(s) => s.id.startsWith("seg_sub_l2") || s.id.startsWith("seg_sub_l3"),
			),
		).toBe(true);
		const card = seg(doc, "seg_card_panel_open");
		expect(subs[0]?.at_us).toBe(card.at_us + card.duration_us);
		for (const s of subs) {
			const text = String(
				doc.assets.find((m) => m.id === s.asset_id)?.props.text,
			);
			expect(text.split(" ").length).toBeLessThanOrEqual(5);
			expect(textWidthPx(text, 58)).toBeLessThanOrEqual(800);
		}
		// rebuilding replaces the track's chunks
		const again = apply(doc, {
			type: "subtitles.build",
			params: { frame: "letterbox", style: "dev-demo" },
		});
		expect(
			again.tracks.find((t) => t.id === "trk_subtitle")?.segments.length,
		).toBe(subs.length);
		expect(again.assets.length).toBe(doc.assets.length);
		const explicit = apply(doc, {
			type: "subtitles.build",
			params: { frame: "letterbox", style: "dev-demo", lines: ["l1"] },
		});
		expect(seg(explicit, "seg_sub_l1_1").anchors?.start?.word_id).toBe(
			doc.script.lines[0]?.words[0]?.id,
		);
	});

	// #1811: `lines` replaces only those lines' chunks; the chunks of every other line stay as they are
	describe("lines (#1811)", () => {
		const subtitleTrack = (doc: VideoDocument) =>
			doc.tracks.find((t) => t.id === "trk_subtitle")?.segments ?? [];
		const chunkText = (doc: VideoDocument, s: Segment) =>
			String(doc.assets.find((m) => m.id === s.asset_id)?.props.text);
		const build = (doc: VideoDocument, lines?: string[]) =>
			apply(doc, {
				type: "subtitles.build",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					...(lines ? { lines } : {}),
				},
			});
		const ofLine = (doc: VideoDocument, line: string) =>
			subtitleTrack(doc).filter((s) => s.id.startsWith(`seg_sub_${line}_`));

		// 773ab86f1 (#1811): rebuilding any subset restores its chunks and preserves every other edit.
		test("each nonempty subset of lines can be rebuilt independently after manual text changes", () => {
			const original = build(letterboxDoc());
			const lines = original.script.lines.map((line) => line.id);
			const chunks = new Set(subtitleTrack(original).map((s) => s.asset_id));
			const edited = {
				...original,
				assets: original.assets.map((a) =>
					chunks.has(a.id)
						? { ...a, props: { ...a.props, text: `고침 ${a.id}` } }
						: a,
				),
			};
			for (let mask = 1; mask < 2 ** lines.length; mask++) {
				const selected = lines.filter((_, i) => mask & (1 << i));
				const after = build(edited, selected);
				for (const line of lines) {
					const reference = selected.includes(line) ? original : edited;
					expect(ofLine(after, line), `line ${line} in mask ${mask}`).toEqual(
						ofLine(reference, line),
					);
					for (const s of ofLine(reference, line))
						expect(chunkText(after, seg(after, s.id))).toBe(
							chunkText(reference, s),
						);
				}
			}
		});

		test("new lines get their chunks and the existing chunks are untouched", () => {
			const first = build(letterboxDoc(), ["l1", "l2"]);
			expect(ofLine(first, "l1").length).toBeGreaterThan(0);
			expect(ofLine(first, "l3").length).toBe(0);
			const both = build(first, ["l3"]);
			expect(ofLine(both, "l3").length).toBeGreaterThan(0);
			for (const line of ["l1", "l2"])
				expect(ofLine(both, line)).toEqual(ofLine(first, line));
			// the same document as one build of every line
			expect(subtitleTrack(both)).toEqual(subtitleTrack(build(letterboxDoc())));
			expect(both.assets).toEqual(build(letterboxDoc()).assets);
		});

		test("rebuilding a line keeps the hand-edited chunks of the other lines and drops the old ones of its own", () => {
			let doc = build(letterboxDoc());
			const edited = ofLine(doc, "l1")[0] as Segment;
			const own = ofLine(doc, "l3")[0] as Segment;
			// a person fixed a word in an l1 chunk and in an l3 chunk
			doc = {
				...doc,
				assets: doc.assets.map((a) =>
					a.id === edited.asset_id || a.id === own.asset_id
						? { ...a, props: { ...a.props, text: "고친 글" } }
						: a,
				),
			};
			const before = subtitleTrack(doc);
			const next = build(doc, ["l3"]);
			const after = subtitleTrack(next);
			expect(after.length).toBe(before.length);
			expect(chunkText(next, seg(next, edited.id))).toBe("고친 글");
			expect(chunkText(next, seg(next, own.id))).not.toBe("고친 글");
			for (const s of before.filter((x) => !x.id.startsWith("seg_sub_l3_")))
				expect(seg(next, s.id)).toEqual(s);
			expect(validateDocument(next, kinds)).toEqual([]);
		});

		test("a chunk is its line's by its anchor word, else by its id; a chunk of no line is left alone", () => {
			const built = build(letterboxDoc());
			const l3 = ofLine(built, "l3");
			const last = l3.at(-1) as Segment;
			const lastAsset = built.assets.find(
				(m) => m.id === last.asset_id,
			) as VideoDocument["assets"][number];
			// a hand-made chunk after the last one: no anchor, no line in its id
			const hand: Segment = {
				...last,
				id: "seg_hand_note",
				asset_id: "asset_hand_note",
				at_us: last.at_us + last.duration_us,
				anchors: undefined,
			};
			// an l3 chunk a person renamed: its anchors still say l3
			const renamed: Segment = {
				...(l3[0] as Segment),
				id: "seg_renamed_by_hand",
				asset_id: "asset_renamed_by_hand",
			};
			// an l3 chunk loosed from its words (no anchors) keeps l3's id
			const loose: Segment = {
				...last,
				id: "seg_sub_l3_9",
				asset_id: "asset_loose",
				anchors: undefined,
				at_us: hand.at_us + hand.duration_us,
			};
			const fresh = (id: string): VideoDocument["assets"][number] => ({
				...lastAsset,
				id,
			});
			const doc: VideoDocument = {
				...built,
				tracks: built.tracks.map((t) =>
					t.id === "trk_subtitle"
						? {
								...t,
								segments: [
									...t.segments.filter((x) => x.id !== (l3[0] as Segment).id),
									renamed,
									hand,
									loose,
								].sort((x, y) => x.at_us - y.at_us),
							}
						: t,
				),
				assets: [
					...built.assets.filter((m) => m.id !== (l3[0] as Segment).asset_id),
					fresh("asset_renamed_by_hand"),
					fresh("asset_hand_note"),
					fresh("asset_loose"),
				],
			};
			const next = build(doc, ["l3"]);
			const ids = subtitleTrack(next).map((x) => x.id);
			expect(ids).toContain("seg_hand_note");
			expect(ids).not.toContain("seg_renamed_by_hand");
			expect(ids).not.toContain("seg_sub_l3_9");
			expect(ids).toContain("seg_sub_l3_1");
			expect(validateDocument(next, kinds)).toEqual([]);
		});

		test("rebuilds around a retained chunk ID and a shared text asset ID", () => {
			const built = build(letterboxDoc());
			const first = ofLine(built, "l1")[0] as Segment;
			const second = ofLine(built, "l2")[0] as Segment;
			const third = ofLine(built, "l3")[0] as Segment;
			// The second line still owns the chunk by its anchors even with a third-line ID.
			const kept = { ...second, id: third.id, asset_id: first.asset_id };
			const shared = built.assets.find((a) => a.id === first.asset_id);
			const doc = {
				...built,
				tracks: built.tracks.map((t) =>
					t.id === "trk_subtitle"
						? {
								...t,
								segments: t.segments
									.filter((s) => s.id !== third.id)
									.map((s) => (s.id === second.id ? kept : s)),
							}
						: t,
				),
				assets: built.assets.filter((a) => a.id !== third.asset_id),
			};
			expect(validateDocument(doc, kinds)).toEqual([]);

			const next = build(doc, ["l1", "l3"]);
			expect(seg(next, kept.id)).toBe(kept);
			expect(next.assets.find((a) => a.id === shared?.id)).toBe(shared);
			for (const old of [first, third]) {
				const rebuilt = subtitleTrack(next).find(
					(s) => s.anchors?.start?.word_id === old.anchors?.start?.word_id,
				);
				expect(rebuilt?.asset_id).not.toBe(shared?.id);
				expect(rebuilt?.anchors).toEqual(old.anchors);
				expect(rebuilt && chunkText(next, rebuilt)).toBe(chunkText(built, old));
			}
			// Keep the old chunk ID when only the asset ID collides.
			expect(seg(next, first.id).asset_id).not.toBe(first.asset_id);
			const rebuilt = seg(next, `${third.id}.2`);
			const loose = apply(next, {
				type: "segment.set_anchors",
				params: { segment_id: rebuilt.id, start: null, end: null },
			});
			expect(seg(loose, rebuilt.id).anchors).toBeUndefined();
			const again = build(loose, ["l1", "l3"]);
			expect(again.tracks).toEqual(next.tracks);
			expect(again.assets).toEqual(next.assets);
		});

		test("keeps generated IDs within the document limit when long IDs collide", () => {
			const lineId = "l".repeat(116);
			const built = build(
				apply(letterboxDoc(), {
					type: "script.set",
					params: {
						lines: SCRIPT.slice(0, 2).map((line, i) =>
							i === 0 ? { ...line, id: lineId } : line,
						),
					},
				}),
			);
			const first = ofLine(built, lineId)[0] as Segment;
			const second = ofLine(built, "l2")[0] as Segment;
			const shared = built.assets.find(
				(a) => a.id === first.asset_id,
			) as VideoDocument["assets"][number];
			expect(shared.id).toHaveLength(128);
			const kept = { ...second, id: first.id, asset_id: shared.id };
			const doc = {
				...built,
				tracks: built.tracks.map((t) =>
					t.id === "trk_subtitle"
						? {
								...t,
								segments: t.segments
									.filter((s) => s.id !== first.id)
									.map((s) => (s.id === second.id ? kept : s)),
							}
						: t,
				),
				assets: [
					...built.assets,
					...Array.from({ length: 8 }, (_, i) => ({
						...shared,
						id: `${first.id}.${i + 2}`,
					})),
				],
			};
			expect(validateDocument(doc, kinds)).toEqual([]);
			const next = build(doc, [lineId]);
			expect(seg(next, kept.id)).toBe(kept);
			expect(next.assets.find((a) => a.id === shared.id)).toBe(shared);
			const rebuilt = subtitleTrack(next).find(
				(s) => s.anchors?.start?.word_id === first.anchors?.start?.word_id,
			) as Segment;
			expect(rebuilt.id).toBe(`sub:${lineId}_1.10`);
			expect(rebuilt.asset_id).toBe(`suba:${lineId}_1.2`);
			const loose = apply(next, {
				type: "segment.set_anchors",
				params: { segment_id: rebuilt.id, start: null, end: null },
			});
			const again = build(loose, [lineId]);
			expect(again.tracks).toEqual(next.tracks);
			expect(again.assets).toEqual(next.assets);
		});

		test("without lines the whole track is rebuilt, hand chunks included", () => {
			let doc = build(letterboxDoc());
			const l1 = ofLine(doc, "l1")[0] as Segment;
			doc = {
				...doc,
				assets: doc.assets.map((a) =>
					a.id === l1.asset_id
						? { ...a, props: { ...a.props, text: "고친 글" } }
						: a,
				),
			};
			const next = build(doc);
			expect(chunkText(next, seg(next, l1.id))).not.toBe("고친 글");
			expect(subtitleTrack(next)).toEqual(subtitleTrack(build(letterboxDoc())));
		});

		test("an empty list changes nothing; an unknown line id is refused", () => {
			const doc = build(letterboxDoc());
			expect(subtitleTrack(build(doc, []))).toEqual(subtitleTrack(doc));
			const r = runner.apply(
				doc,
				{
					type: "subtitles.build",
					params: { frame: "letterbox", style: "dev-demo", lines: ["nope"] },
				},
				{ actor: "ai" },
			);
			expect(r.ok).toBe(false);
		});
	});
});

test("a style-only frame change reports the project; repeating it is a no-op", () => {
	const blank = createDocument({ name: "style-only" });
	const select = (style: string) => ({
		type: "frame.apply",
		params: { frame: "letterbox", style },
	});
	const framed = apply(blank, select("dev-demo"));
	const changed = runner.apply(framed, select("twist-tale"));
	expect(changed.ok).toBe(true);
	expect(changed.changes).toEqual({ [blank.id]: "update" });
	expect(changed.doc.style).toBe("twist-tale");
	expect(apply(changed.doc, select("twist-tale"))).toBe(changed.doc);
});
