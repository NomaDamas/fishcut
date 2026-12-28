// The CapCut식 글자 and 자막 commands (#1143): text.set_style, the preset grid's look-only apply, the planner's
// italic / underline / letter case, and subtitles from cues (자막 파일 SRT, 자동 자막 heard words).
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import {
	createDocument,
	findAsset,
	findSegment,
	hashDocument,
	newId,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { layoutBlock, Planner, type TextLayouter } from "../planner/index.ts";
import { frameAtUs, frameStartUs } from "../planner/time.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import {
	CAPTION_RULES,
	type Cue,
	captionCommands,
	changedLook,
	cuesFromWords,
	findPreset,
	PLAIN_TEXT_LOOK,
	parseSrt,
	SUBTITLE_PRESET_ID,
	SUBTITLE_TRACK_NAME,
	subtitleLook,
	subtitleTracks,
	TEXT_LOOK_FIELDS,
	TEXT_TRACK_NAME,
	translatedCaptionCommands,
	translatedTrackName,
} from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const monoText: TextLayouter = (r) =>
	layoutBlock(r, (t) => r.size * Array.from(t).length, {
		ascent: r.size * 0.95,
		descent: r.size * 0.24,
	});

function ok(doc: VideoDocument, commands: unknown[]) {
	const r = runner.apply(doc, commands as never, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}

/** An empty 9:16 document with one text segment on the 글자 track. */
function withText(): VideoDocument {
	return ok(createDocument({ name: "t" }), [
		{
			type: "track.add",
			params: { id: "trk_text", type: "visual", name: TEXT_TRACK_NAME },
		},
		{
			type: "segment.insert",
			params: {
				to: "trk_text",
				id: "seg_t",
				asset: {
					id: "asset_t",
					kind: "text",
					props: { text: "hello shorts" },
				},
				at_us: 0,
				duration_us: 3_000_000,
			},
		},
	]);
}

describe("the 글자 track", () => {
	// covers(command): text-track
	test("texts the editor adds go on one track named 글자 (made with track.add), each where it was put", () => {
		const doc = ok(withText(), [
			{
				type: "segment.insert",
				params: {
					to: "trk_text",
					id: "seg_t2",
					asset: { kind: "text", props: { text: "기본 글자" } },
					at_us: 4_000_000,
					duration_us: 3_000_000,
				},
			},
		]);
		const track = doc.tracks.find((t) => t.name === TEXT_TRACK_NAME);
		expect(track?.segments.map((s) => [s.id, s.at_us])).toEqual([
			["seg_t", 0],
			["seg_t2", 4_000_000],
		]);
		expect(track?.type).toBe("visual");
	});
});

describe("text.set_style: glyph fields by hand", () => {
	// covers(command): text-style-fields
	test("font, size, bold, italic, underline, case, colour, spacing and alignment go on the text asset; null removes", () => {
		const doc = withText();
		const set = (props: object) =>
			ok(doc, [
				{ type: "text.set_style", params: { segment_id: "seg_t", props } },
			]);
		const styled = set({
			font_family: "Pretendard",
			font_size: 30,
			font_weight: 400,
			italic: true,
			underline: true,
			text_case: "upper",
			color: "#FFD60A",
			letter_spacing: 0.05,
			line_height: 1.5,
			align: "left",
		});
		expect(findAsset(styled, "asset_t")?.props).toMatchObject({
			text: "hello shorts",
			font_size: 30,
			font_weight: 400,
			italic: true,
			underline: true,
			text_case: "upper",
			color: "#FFD60A",
			letter_spacing: 0.05,
			line_height: 1.5,
			align: "left",
		});
		const cleared = ok(styled, [
			{
				type: "text.set_style",
				params: {
					segment_id: "seg_t",
					props: { italic: null, underline: null, text_case: null },
				},
			},
		]);
		const p = findAsset(cleared, "asset_t")?.props ?? {};
		expect("italic" in p || "underline" in p || "text_case" in p).toBe(false);
		// refused: the content, a preset id, an unknown field, removing a field that must stay, a bad value
		for (const props of <{ [k: string]: Json }[]>[
			{ text: "x" },
			{ style_preset: "sample.title" },
			{ glow: 1 },
			{ font_size: null },
			{ text_case: "wavy" },
			{},
		]) {
			const r = runner.apply(
				doc,
				{ type: "text.set_style", params: { segment_id: "seg_t", props } },
				{ actor: "human" },
			);
			expect(r.ok, JSON.stringify(props)).toBe(false);
		}
	});

	// covers(command): text-live-typing
	test("text.set_content replaces the words and keeps the style; the planner shows them with their case", () => {
		const doc = ok(withText(), [
			{
				type: "text.set_style",
				params: { segment_id: "seg_t", props: { text_case: "title" } },
			},
			{
				type: "text.set_content",
				params: { segment_id: "seg_t", text: "hello SHORTS" },
			},
		]);
		expect(findAsset(doc, "asset_t")?.props.text).toBe("hello SHORTS");
		const op = new Planner(doc, { text: monoText })
			.frame(0)
			.ops.find((o) => o.kind === "text");
		const shown =
			op?.kind === "text" ? op.glyphs.map((g) => g.text).join("") : "";
		expect(shown.replaceAll(" ", "")).toBe("HelloShorts");
	});

	test("the planner slants an italic text and draws one line under each line of an underlined one", () => {
		const doc = ok(withText(), [
			{
				type: "text.set_style",
				params: {
					segment_id: "seg_t",
					props: { italic: true, underline: true },
				},
			},
		]);
		const ops = new Planner(doc, { text: monoText }).frame(0).ops;
		const text = ops.find((o) => o.kind === "text");
		const lines = ops.filter((o) => o.kind === "fill");
		expect(text?.matrix?.[2]).toBeCloseTo(-0.2);
		// "hello shorts" at 96 px wraps to two lines in the 972 px box: one line under each
		const textLines = new Set(
			text?.kind === "text" ? text.glyphs.map((g) => g.y) : [],
		);
		expect(textLines.size).toBe(2);
		expect(lines.length).toBe(2);
		expect(lines[0]?.matrix).toEqual(text?.matrix);
		const plain = new Planner(withText(), { text: monoText }).frame(0).ops;
		expect(plain.filter((o) => o.kind === "fill").length).toBe(0);
		expect(plain.find((o) => o.kind === "text")?.matrix).toBeUndefined();
	});
});

describe("the preset grid's look", () => {
	// covers(command): text-look-preset
	test("a preset's look fields change colour, outline and box only; size, font and position stay; 없음 clears the look", () => {
		const doc = ok(withText(), [
			{
				type: "text.set_style",
				params: { segment_id: "seg_t", props: { font_size: 30 } },
			},
			{
				type: "segment.set_transform",
				params: { segment_id: "seg_t", props: { y: 0.4 } },
			},
		]);
		const preset = findPreset(SUBTITLE_PRESET_ID);
		if (!preset) throw new Error("no subtitle preset");
		const look = Object.fromEntries(
			TEXT_LOOK_FIELDS.filter((f) => preset.props[f] !== undefined).map((f) => [
				f,
				preset.props[f] as never,
			]),
		);
		const picked = ok(doc, [
			{ type: "text.set_style", params: { segment_id: "seg_t", props: look } },
			{
				type: "text.apply_style",
				params: { segment_id: "seg_t", preset_id: preset.id, props: {} },
			},
		]);
		const p = findAsset(picked, "asset_t")?.props;
		expect(p).toMatchObject({
			font_size: 30,
			background: "#000000",
			style_preset: SUBTITLE_PRESET_ID,
		});
		expect(p?.font_weight).not.toBe(preset.props.font_weight);
		expect(findSegment(picked, "seg_t")?.segment.props.y).toBe(0.4);
		const none = ok(picked, [
			{
				type: "text.set_style",
				params: { segment_id: "seg_t", props: PLAIN_TEXT_LOOK },
			},
		]);
		const q = findAsset(none, "asset_t")?.props ?? {};
		expect(q.color).toBe("#FFFFFF");
		expect("background" in q || "style_preset" in q).toBe(false);
		expect(q.font_size).toBe(30);
	});
});

describe("subtitles from cues", () => {
	const SRT = [
		"﻿1",
		"00:00:01,000 --> 00:00:02,500",
		"<i>첫 자막</i>",
		"",
		"2",
		"00:00:03,000 --> 00:00:04,200",
		"둘째 줄",
		"이어지는 줄",
		"",
		"3",
		"00:00:05,000 --> 00:00:04,000",
		"끝이 앞서 버림",
		"",
	].join("\r\n");

	// covers(command): subtitle-file
	test("parseSrt reads cues (tags dropped, bad times skipped); captionCommands puts them on a 자막 track as one batch", () => {
		const cues = parseSrt(SRT);
		expect(cues).toEqual([
			{ text: "첫 자막", start_us: 1_000_000, end_us: 2_500_000 },
			{ text: "둘째 줄\n이어지는 줄", start_us: 3_000_000, end_us: 4_200_000 },
		]);
		expect(
			parseSrt("WEBVTT\n\n00:01.000 --> 00:02.000 align:start\nvtt"),
		).toEqual([{ text: "vtt", start_us: 1_000_000, end_us: 2_000_000 }]);
		const doc = withText();
		const plan = captionCommands(doc, cues, { replace: false, newId });
		const next = ok(doc, plan.commands);
		const [track] = subtitleTracks(next);
		expect(track?.name).toBe(SUBTITLE_TRACK_NAME);
		expect(track?.segments.map((s) => [s.at_us, s.duration_us])).toEqual([
			[1_000_000, 1_500_000],
			[3_000_000, 1_200_000],
		]);
		const first = findAsset(next, track?.segments[0]?.asset_id ?? "");
		expect(first?.props).toMatchObject({
			text: "첫 자막",
			style_preset: SUBTITLE_PRESET_ID,
		});
		// again without replace: the cues overlap, so they get a new 자막 track; with replace they take the old one's place
		const twice = ok(
			next,
			captionCommands(next, cues, { replace: false, newId }).commands,
		);
		expect(subtitleTracks(twice).length).toBe(2);
		const replaced = captionCommands(twice, cues, { replace: true, newId });
		expect(replaced.removed.length).toBe(4);
		const after = ok(twice, replaced.commands);
		expect(subtitleTracks(after).flatMap((t) => t.segments).length).toBe(2);
		expect(hashDocument(after)).not.toBe(hashDocument(twice));
	});

	// covers(command): auto-captions
	test("cuesFromWords chunks heard words: a sentence end or a long pause starts a new cue, at most max_words words each", () => {
		const doc = createDocument({ name: "w" });
		const w = (text: string, a: number, b: number) => ({
			text,
			start_us: a * 1e6,
			end_us: b * 1e6,
		});
		const cues = cuesFromWords(doc, [
			w("안녕하세요.", 0.2, 0.8),
			w("오늘은", 0.9, 1.2),
			w("자막을", 1.25, 1.6),
			// a pause longer than CAPTION_RULES.pause_us
			w("만들어", 1.6 + CAPTION_RULES.pause_us / 1e6 + 0.1, 2.8),
			w("봅니다", 2.85, 3.3),
		]);
		expect(cues.map((c) => c.text)).toEqual([
			"안녕하세요.",
			"오늘은 자막을",
			"만들어 봅니다",
		]);
		expect(cues[0]?.start_us).toBe(200_000);
		expect(cues[2]?.end_us).toBe(3_300_000);
		// punctuation alone (heard in noise) makes no cue
		expect(
			cuesFromWords(doc, [
				w(".", 0.2, 0.4),
				w("…", 0.5, 0.6),
				w("네.", 1, 1.3),
			]).map((c) => c.text),
		).toEqual(["네."]);
		const many = cuesFromWords(
			doc,
			Array.from({ length: 12 }, (_, i) => w(`w${i}`, i * 0.2, i * 0.2 + 0.15)),
		);
		expect(
			many.every((c) => c.text.split(" ").length <= CAPTION_RULES.max_words),
		).toBe(true);
	});

	// covers(command): auto-captions
	test("cuesFromWords with maxChars (#1716): no cue is longer, a longer word stands alone, the last word pulls none past it", () => {
		const doc = createDocument({ name: "w" });
		const w = (text: string, a: number, b: number) => ({
			text,
			start_us: a * 1e6,
			end_us: b * 1e6,
		});
		const words = [
			w("Unbelievably,", 0, 0.4),
			w("the", 0.45, 0.55),
			w("dog", 0.6, 0.8),
			w("ate", 0.85, 0.95),
			w("my", 1.0, 1.2),
			w("red", 1.25, 1.3),
			w("sock", 1.35, 1.6),
		];
		expect(cuesFromWords(doc, words).map((c) => c.text)).toEqual([
			"Unbelievably, the dog ate my",
			"red sock",
		]);
		// characters joined by one space, spaces and marks counted; the 13-character word is a cue of its own
		expect(
			cuesFromWords(doc, words, undefined, { maxChars: 12 }).map((c) => c.text),
		).toEqual(["Unbelievably,", "the dog ate", "my red sock"]);
		// code points: 안녕하세요. is 6
		expect(
			cuesFromWords(doc, [w("안녕하세요.", 0, 0.5)], undefined, {
				maxChars: 5,
			}).map((c) => c.text),
		).toEqual(["안녕하세요."]);
		// a last cue of one word takes the word before only when the two stay within the bound
		const tail = [
			w("aaaa", 0, 0.2),
			w("bbbb", 0.25, 0.45),
			w("cc", 0.5, 0.6),
			w("dddddddddd", 0.65, 1.0),
		];
		expect(cuesFromWords(doc, tail).map((c) => c.text)).toEqual([
			"aaaa bbbb cc dddddddddd",
		]);
		expect(
			cuesFromWords(doc, tail, undefined, { maxChars: 12 }).map((c) => c.text),
		).toEqual(["aaaa bbbb cc", "dddddddddd"]);
		expect(
			cuesFromWords(doc, tail, undefined, { maxChars: 13 }).map((c) => c.text),
		).toEqual(["aaaa bbbb", "cc dddddddddd"]);
	});

	// covers(command): auto-captions
	test("maxChars 1 (#1716): one cue per heard word, each starting at its word's start, a lone mark left out", () => {
		const doc = createDocument({ name: "w" });
		const w = (text: string, a: number, b: number) => ({
			text,
			start_us: Math.round(a * 1e6),
			end_us: Math.round(b * 1e6),
		});
		const heard = [
			w("I", 0.1, 0.18),
			w("saw", 0.2, 0.42),
			w("it.", 0.45, 0.6),
			w(".", 0.61, 0.62),
			w("A", 0.7, 0.75),
			w("big", 0.76, 0.9),
			w("가", 2.0, 2.1),
			w("나다라마바사", 2.15, 2.9),
		];
		const spoken = heard.filter((x) => x.text !== ".");
		const cues = cuesFromWords(doc, heard, undefined, { maxChars: 1 });
		expect(cues.map((c) => c.text)).toEqual(spoken.map((x) => x.text));
		expect(cues.map((c) => c.start_us)).toEqual(spoken.map((x) => x.start_us));
		// on the timeline each starts on its word's frame
		const plan = captionCommands(doc, cues, { replace: false, newId });
		const next = ok(doc, plan.commands);
		const fps = doc.canvas.fps;
		expect(
			subtitleTracks(next)
				.flatMap((t) => t.segments)
				.map((s) => s.at_us),
		).toEqual(spoken.map((x) => frameStartUs(frameAtUs(x.start_us, fps), fps)));
	});

	// fb662bad2 (#1716): track-scoped regeneration removes only the first writable caption track, including when other speakers' cues overlap it.
	test("target replacement keeps every other caption track across speaker and cue counts", () => {
		for (const speakers of [1, 2, 4]) {
			for (const count of [1, 3, 5]) {
				let doc = withText();
				const cues = Array.from({ length: count }, (_, i) => ({
					text: String(i),
					start_us: i * 1_000_000,
					end_us: (i + 1) * 1_000_000,
				}));
				for (let speaker = 0; speaker < speakers; speaker++) {
					const lines = cues.map((cue) => ({
						...cue,
						text: `speaker ${speaker}: ${cue.text}`,
					}));
					doc = ok(
						doc,
						captionCommands(doc, lines, { replace: false, newId }).commands,
					);
				}
				const [target, ...others] = subtitleTracks(doc);
				if (!target || others.length !== speakers - 1)
					throw Error("missing speaker's track");
				const change = captionCommands(doc, cues, { replace: "target", newId });
				expect(change.removed).toEqual(target.segments.map((s) => s.id));
				const after = ok(doc, change.commands);
				expect(
					after.tracks
						.find((t) => t.id === target.id)
						?.segments.map((s) => findAsset(after, s.asset_id)?.props.text),
				).toEqual(cues.map((c) => c.text));
				for (const other of others)
					expect(after.tracks.find((t) => t.id === other.id)).toEqual(other);
			}
		}
	});

	// covers(command): auto-captions
	test('captionCommands replace "target" (#1716): only the 자막 track the cues go on is emptied, the other stays', () => {
		const doc = withText();
		const cues = [{ text: "하나", start_us: 1_000_000, end_us: 2_000_000 }];
		// two 자막 tracks: the cues overlap the first run's, so the second run makes a new one
		const once = ok(
			doc,
			captionCommands(doc, cues, { replace: false, newId }).commands,
		);
		const twice = ok(
			once,
			captionCommands(once, [{ ...cues[0], text: "둘" } as Cue], {
				replace: false,
				newId,
			}).commands,
		);
		const [top, below] = subtitleTracks(twice);
		if (!top || !below) throw Error("two 자막 tracks expected");
		const textsOn = (d: VideoDocument, id: string) =>
			d.tracks
				.find((t) => t.id === id)
				?.segments.map((s) => findAsset(d, s.asset_id)?.props.text);
		const target = captionCommands(twice, [{ ...cues[0], text: "셋" } as Cue], {
			replace: "target",
			newId,
		});
		expect(target.removed).toEqual(top.segments.map((s) => s.id));
		const after = ok(twice, target.commands);
		expect(textsOn(after, top.id)).toEqual(["셋"]);
		expect(textsOn(after, below.id)).toEqual(textsOn(twice, below.id));
		// replace true empties both
		const all = captionCommands(twice, cues, { replace: true, newId });
		expect(all.removed).toHaveLength(2);
	});

	// covers(command): auto-captions
	test("changedLook (#1716): colour, size and outline go on the subtitle's asset, the place on its segment, the size also chunks", () => {
		const doc = createDocument({ name: "w" });
		const base = subtitleLook(doc);
		expect(changedLook(base, {})).toEqual(base);
		const look = changedLook(base, {
			color: "#33CC66",
			font_size: 80,
			stroke_color: "#000000",
			stroke_width: 6,
			x: 0.1,
			y: 0.36,
		});
		expect(look.fontSize).toBe(80);
		expect(look.maxWidthPx).toBe(base.maxWidthPx);
		const plan = captionCommands(
			doc,
			[{ text: "초록색", start_us: 0, end_us: 1_000_000 }],
			{ replace: false, newId, look },
		);
		const next = ok(doc, plan.commands);
		const [track] = subtitleTracks(next);
		const segment = track?.segments[0];
		expect(segment?.props).toMatchObject({ x: 0.1, y: 0.36 });
		expect(findAsset(next, segment?.asset_id ?? "")?.props).toMatchObject({
			text: "초록색",
			color: "#33CC66",
			font_size: 80,
			stroke_color: "#000000",
			stroke_width: 6,
			style_preset: SUBTITLE_PRESET_ID,
		});
		// without a change the segment gets the height alone, as before
		const plain = captionCommands(
			doc,
			[{ text: "흰색", start_us: 0, end_us: 1_000_000 }],
			{ replace: false, newId },
		);
		const insert = plain.commands.find((c) => c.type === "segment.insert");
		expect(insert?.params.props).toEqual({ y: base.y });
		// a bigger size makes the box hold fewer words
		const words = Array.from({ length: 5 }, (_, i) => ({
			text: `가나${i}`,
			start_us: i * 200_000,
			end_us: i * 200_000 + 150_000,
		}));
		expect(cuesFromWords(doc, words, base)).toHaveLength(1);
		expect(
			cuesFromWords(doc, words, changedLook(base, { font_size: 200 })).length,
		).toBeGreaterThan(1);
	});
});

describe("이중 언어 자막 commands", () => {
	const source = () =>
		ok(createDocument({ name: "s" }), [
			{
				type: "track.add",
				params: { id: "trk_sub", type: "visual", name: SUBTITLE_TRACK_NAME },
			},
			...["하나", "둘"].map((text, i) => ({
				type: "segment.insert",
				params: {
					to: "trk_sub",
					id: `sub_${i}`,
					asset: {
						kind: "text",
						props: {
							text,
							font_size: 50,
							background: "#000000",
							style_preset: SUBTITLE_PRESET_ID,
						},
					},
					at_us: i * 1_000_000,
					duration_us: 1_000_000,
					props: { y: 0.5 },
				},
			})),
		]);

	test("same times and look below the source on 자막 <language>; unknown segments and empty lines are left out; a locked track of that name is not reused", () => {
		const doc = source();
		const plan = translatedCaptionCommands(
			doc,
			"trk_sub",
			[
				{ segment_id: "sub_0", text: "one" },
				{ segment_id: "sub_1", text: "  " },
				{ segment_id: "nope", text: "x" },
			],
			{ language: "en", newId },
		);
		expect(plan.segmentIds.length).toBe(1);
		const next = ok(doc, plan.commands as unknown[]);
		const track = next.tracks.find((t) => t.name === translatedTrackName("en"));
		const seg = track?.segments[0];
		expect(seg?.at_us).toBe(0);
		expect(seg?.duration_us).toBe(1_000_000);
		const asset = seg ? findAsset(next, seg.asset_id) : undefined;
		expect(asset?.props.text).toBe("one");
		expect(asset?.props.background).toBe("#000000");
		// (1 + 1) lines x 60 px / 2 + 2 x 12.5 px pad + 7.5 px gap = 92.5 px below, in -1..1 units of 1920
		expect(seg?.props.y).toBeCloseTo(0.5 + (92.5 * 2) / 1920, 6);
		// the source is untouched
		expect(next.tracks.find((t) => t.id === "trk_sub")).toEqual(
			doc.tracks.find((t) => t.id === "trk_sub") as never,
		);
		// again: the 자막 en track is emptied and reused
		const again = translatedCaptionCommands(
			next,
			"trk_sub",
			[{ segment_id: "sub_1", text: "two" }],
			{ language: "en", newId },
		);
		expect(again.removed.length).toBe(1);
		const twice = ok(next, again.commands as unknown[]);
		expect(
			twice.tracks.filter((t) => t.name === translatedTrackName("en")).length,
		).toBe(1);
		// a locked one stays as it is and a new track is made
		const locked = ok(twice, [
			{ type: "track.set", params: { track_id: track?.id, locked: true } },
		]);
		const third = translatedCaptionCommands(
			locked,
			"trk_sub",
			[{ segment_id: "sub_0", text: "uno" }],
			{ language: "en", newId },
		);
		expect(third.removed).toEqual([]);
		expect(
			ok(locked, third.commands as unknown[]).tracks.filter(
				(t) => t.name === translatedTrackName("en"),
			).length,
		).toBe(2);
	});
});
