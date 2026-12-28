// Cut suggestions (#672): what a transcript gives (suggest.ts) and the commands the picked ones make (apply.ts).
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	createDocument,
	hashDocument,
	type VideoDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import {
	CUT_RULES,
	type CutError,
	type CutSuggestions,
	cutCommands,
	similarity,
	suggestCuts,
	type TimedWord,
} from "./index.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const sha = "a".repeat(64);
const w = (text: string, from: number, to: number): TimedWord => ({
	text,
	start_us: Math.round(from * 1e6),
	end_us: Math.round(to * 1e6),
});
const RANGE = { in_us: 0, out_us: 9_000_000 };

/** A voice take of 9 s: a lead of silence, "음", a sentence said twice, a silence between, a long tail. */
const TAKE: TimedWord[] = [
	w("안녕하세요.", 1.6, 2.4),
	w("음", 2.5, 2.8),
	w("오늘은", 2.9, 3.4),
	w("날씨가", 3.4, 3.9),
	w("좋네요.", 3.9, 4.5),
	w("오늘은", 5.5, 6.0),
	w("날씨가", 6.0, 6.5),
	w("좋네요.", 6.5, 7.1),
];

describe("suggestCuts", () => {
	const found = suggestCuts(TAKE, RANGE);
	const kinds = found.map((s) => [s.kind, s.from_us / 1e6, s.to_us / 1e6]);

	test("finds the silence at both ends and between, the 음, and the sentence said twice", () => {
		expect(kinds).toEqual([
			["silence", 0, 1.45],
			["filler", 2.5, 2.8],
			["retake", 2.5, 5.35],
			["silence", 4.65, 5.35],
			["silence", 7.25, 9],
		]);
		expect(found.map((s) => s.id)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
		expect(found.every((s) => s.selectable)).toBe(true);
	});

	test("a retake carries the words of the take it cuts and of the one that stays", () => {
		const retake = found.find((s) => s.kind === "retake");
		expect(retake?.words).toEqual(["오늘은", "날씨가", "좋네요."]);
		expect(retake?.kept_words).toEqual(["오늘은", "날씨가", "좋네요."]);
	});

	test("words outside the range are ignored and the range's edges close the silence", () => {
		const cut = suggestCuts(TAKE, { in_us: 2_000_000, out_us: 4_600_000 });
		expect(cut.map((s) => s.kind)).toEqual(["filler"]);
	});

	test("no words, no suggestions", () => {
		expect(suggestCuts([], RANGE)).toEqual([]);
	});

	test("그 is a filler only beside a pause", () => {
		const joined = suggestCuts(
			[w("그", 0.0, 0.2), w("사람이", 0.25, 0.7), w("왔어요.", 0.7, 1.2)],
			{ in_us: 0, out_us: 1_300_000 },
		);
		expect(joined).toEqual([]);
		const paused = suggestCuts(
			[w("그", 0.0, 0.2), w("사람이", 0.7, 1.1), w("왔어요.", 1.1, 1.6)],
			{ in_us: 0, out_us: 1_700_000 },
		);
		expect(paused.map((s) => s.kind)).toEqual(["filler"]);
	});

	test("a take that continues the earlier one makes the earlier one a retake", () => {
		const s = suggestCuts(
			[
				w("오늘은", 0, 0.5),
				w("날씨가", 0.5, 1.0),
				w("오늘은", 1.7, 2.2),
				w("날씨가", 2.2, 2.7),
				w("좋네요.", 2.7, 3.3),
			],
			{ in_us: 0, out_us: 3_400_000 },
		);
		expect(
			s.filter((x) => x.kind === "retake").map((x) => x.selectable),
		).toEqual([true]);
	});

	test.each([
		["number", "삼 개를 만들었어요.", "4개를 만들었어요.", "3개를 만들었어요."],
		["negation", "이건 안 돼요.", "이건 돼요.", "이건 안 돼요."],
		["differs", "민수가 갔어요.", "철수가 갔어요.", "민수가 갔어요."],
	])(
		"a repeat that differs by a %s is only shown",
		(reason, _label, first, second) => {
			const a = first.split(" ");
			const b = second.split(" ");
			const wordsA = a.map((t, i) => w(t, i * 0.4, i * 0.4 + 0.4));
			const base = a.length * 0.4 + 0.6;
			const wordsB = b.map((t, i) =>
				w(t, base + i * 0.4, base + i * 0.4 + 0.4),
			);
			const out = suggestCuts([...wordsA, ...wordsB], {
				in_us: 0,
				out_us: Math.round((base + b.length * 0.4 + 0.1) * 1e6),
			});
			const retake = out.find((s) => s.kind === "retake");
			expect(retake, JSON.stringify(out)).toBeDefined();
			expect(retake?.selectable).toBe(false);
			if (reason === "number" || reason === "differs")
				expect(retake?.blocked).toBe(
					reason === "number" ? "number" : "differs",
				);
		},
	);

	test("the numbers and the filler list come from rules.json", () => {
		expect(CUT_RULES.silence.min_us).toBeGreaterThan(0);
		expect(CUT_RULES.fillers.always).toContain("음");
		expect(similarity("가나다라", "가나다라")).toBe(1);
	});
});

/** A document with the 9 s take on an audio track, a clip after it on the same track, and a title on another track. */
function documentWithTake(): VideoDocument {
	const r = runner.apply(
		createDocument({ name: "녹음" }),
		[
			{ type: "track.add", params: { id: "trk_a", type: "audio" } },
			{ type: "track.add", params: { id: "trk_t", type: "audio" } },
			{
				type: "segment.add",
				params: {
					track_id: "trk_a",
					id: "seg_take",
					at_us: 0,
					duration_us: 9_000_000,
					asset: {
						id: "asset_take",
						kind: "audio",
						name: "take.wav",
						source: { root: "project", path: "media/take.wav", sha256: sha },
						props: { duration_us: 9_000_000 },
					},
				},
			},
			{
				type: "segment.add",
				params: {
					track_id: "trk_a",
					id: "seg_after",
					at_us: 9_000_000,
					duration_us: 2_000_000,
					asset: {
						id: "asset_after",
						kind: "audio",
						name: "after.wav",
						source: {
							root: "project",
							path: "media/after.wav",
							sha256: "b".repeat(64),
						},
						props: { duration_us: 2_000_000 },
					},
				},
			},
			{
				type: "segment.add",
				params: {
					track_id: "trk_t",
					id: "seg_other",
					at_us: 6_000_000,
					duration_us: 1_000_000,
					asset: {
						id: "asset_other",
						kind: "audio",
						name: "other.wav",
						source: {
							root: "project",
							path: "media/other.wav",
							sha256: "c".repeat(64),
						},
						props: { duration_us: 1_000_000 },
					},
				},
			},
		] as Command[],
		{ actor: "ai" },
	);
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

const result = (): CutSuggestions => ({
	segment_id: "seg_take",
	asset_id: "asset_take",
	asset_sha256: sha,
	range: RANGE,
	language: "ko",
	model: "m",
	heard_words: TAKE.length,
	suggestions: suggestCuts(TAKE, RANGE),
});

describe("cutCommands", () => {
	const doc = documentWithTake();
	const track = (d: VideoDocument, id: string) =>
		d.tracks.find((t) => t.id === id)?.segments ?? [];

	test("a picked filler on a speed ramp removes that range of the source", () => {
		const curved = runner.apply(
			doc,
			[
				{
					type: "segment.set_speed_curve",
					params: {
						segment_id: "seg_take",
						points: [
							{ x: 0, speed: 1 },
							{ x: 1, speed: 3 },
						],
					},
				},
			],
			{ actor: "human" },
		);
		expect(curved.ok).toBe(true);
		const selected = result();
		const filler = selected.suggestions.find((s) => s.kind === "filler");
		if (!filler) throw new Error("missing filler fixture");
		const plan = cutCommands(curved.doc, selected, [filler.id]);
		const cut = runner.apply(curved.doc, plan.commands, { actor: "human" });
		expect(cut.ok).toBe(true);
		const parts = track(cut.doc, "trk_a").filter(
			(s) => s.asset_id === "asset_take",
		);
		expect(parts).toHaveLength(2);
		// A source boundary may fall between two whole timeline microseconds at a fast playback rate.
		expect(
			Math.abs((parts[0]?.source?.out_us ?? 0) - filler.from_us),
		).toBeLessThanOrEqual(3);
		expect(
			Math.abs((parts[1]?.source?.in_us ?? 0) - filler.to_us),
		).toBeLessThanOrEqual(3);
	});

	test("selecting an entire slow split piece deletes it without splitting a rounded edge again", () => {
		const original = createDocument({ name: "filler" });
		const split = runner.apply(original, [
			{ type: "track.add", params: { id: "t", type: "audio" } },
			{
				type: "segment.add",
				params: {
					id: "take",
					track_id: "t",
					at_us: 0,
					duration_us: 2000000,
					asset: {
						id: "a",
						kind: "audio",
						source: { root: "project", path: "media/take.wav", sha256: sha },
						props: { duration_us: 2000000 },
					},
				},
			},
			{
				type: "segment.set_speed",
				params: { segment_id: "take", speed: 0.25 },
			},
			{
				type: "segment.split",
				params: { segment_id: "take", at_us: 33334, new_id: "right" },
			},
			{
				type: "segment.split",
				params: { segment_id: "right", at_us: 66665, new_id: "middle-end" },
			},
		]);
		if (!split.ok) throw new Error(JSON.stringify(split.errors));
		const piece = split.doc.tracks[0]?.segments.find((s) => s.id === "right");
		if (!piece?.source) throw new Error("missing middle piece");
		expect(piece.source).toEqual({ in_us: 8334, out_us: 16666 });
		const range = piece.source;
		const suggestions = suggestCuts(
			[{ text: "음", start_us: range.in_us, end_us: range.out_us }],
			range,
		);
		const plan = cutCommands(
			split.doc,
			{ ...result(), segment_id: piece.id, asset_id: "a", range, suggestions },
			["c1"],
		);
		expect(plan.commands.some((c) => c.type === "segment.split")).toBe(false);
		expect(plan.removed_us).toBe(piece.duration_us);
		const applied = runner.apply(split.doc, plan.commands);
		expect(applied.ok).toBe(true);
		expect(applied.doc.tracks[0]?.segments.map((s) => s.id)).toEqual([
			"take",
			"middle-end",
		]);
	});

	test("all picked parts go in one batch, the gaps close on the same track, other tracks stay", () => {
		const plan = cutCommands(doc, result(), ["c1", "c2", "c3", "c4", "c5"]);
		expect(plan.removed_us).toBe(6_050_000);
		const r = runner.apply(doc, plan.commands, { actor: "human" });
		expect(r.ok, JSON.stringify(r.ok ? [] : r.errors)).toBe(true);
		const pieces = track(r.doc, "trk_a").filter(
			(s) => s.asset_id === "asset_take",
		);
		const kept = pieces.reduce((n, s) => n + s.duration_us, 0);
		expect(kept).toBe(2_950_000);
		expect(
			pieces.map((s) => [s.at_us, s.source?.in_us, s.source?.out_us]),
		).toEqual([
			[0, 1_450_000, 2_500_000],
			[1_050_000, 5_350_000, 7_250_000],
		]);
		expect(track(r.doc, "trk_a").find((s) => s.id === "seg_after")?.at_us).toBe(
			2_950_000,
		);
		expect(track(r.doc, "trk_t")[0]?.at_us).toBe(6_000_000);
	});

	test("only the picked ones are cut", () => {
		const plan = cutCommands(doc, result(), ["c2"]);
		const r = runner.apply(doc, plan.commands, { actor: "human" });
		expect(r.ok).toBe(true);
		expect(plan.removed_us).toBe(300_000);
		expect(track(r.doc, "trk_a").find((s) => s.id === "seg_after")?.at_us).toBe(
			8_700_000,
		);
		expect(hashDocument(r.doc)).not.toBe(hashDocument(doc));
	});

	test("a part cut earlier is found in the piece that plays it now", () => {
		const first = runner.apply(
			doc,
			cutCommands(doc, result(), ["c1"]).commands,
			{
				actor: "human",
			},
		);
		expect(first.ok).toBe(true);
		const next = cutCommands(first.doc, result(), ["c5"]);
		const second = runner.apply(first.doc, next.commands, { actor: "human" });
		expect(second.ok).toBe(true);
		const kept = track(second.doc, "trk_a")
			.filter((s) => s.asset_id === "asset_take")
			.reduce((n, s) => n + s.duration_us, 0);
		expect(kept).toBe(9_000_000 - 1_450_000 - 1_750_000);
	});

	test("on a main track with the magnet on the cut gives the same track: the magnet closes the gaps (#1094)", () => {
		const filmed = (main: boolean) => {
			const video = (id: string, sha256: string, duration: number) => ({
				id,
				kind: "video",
				source: { root: "project", path: `media/${id}.mp4`, sha256 },
				props: { duration_us: duration, width: 1080, height: 1920 },
			});
			const r = runner.apply(
				createDocument({ name: "촬영" }),
				[
					{ type: "track.add", params: { id: "trk_v", type: "visual" } },
					{
						type: "segment.add",
						params: {
							track_id: "trk_v",
							id: "seg_take",
							at_us: 0,
							duration_us: 9_000_000,
							asset: video("asset_take", sha, 9_000_000),
						},
					},
					{
						type: "segment.add",
						params: {
							track_id: "trk_v",
							id: "seg_after",
							at_us: 9_000_000,
							duration_us: 2_000_000,
							asset: video("asset_after", "b".repeat(64), 2_000_000),
						},
					},
					...(main
						? [{ type: "track.set_main", params: { track_id: "trk_v" } }]
						: []),
				] as Command[],
				{ actor: "ai" },
			);
			if (!r.ok) throw new Error(JSON.stringify(r.errors));
			return r.doc;
		};
		const cut = (d: VideoDocument) => {
			const plan = cutCommands(d, result(), ["c1", "c2", "c3", "c4", "c5"]);
			const r = runner.apply(d, plan.commands, { actor: "human" });
			expect(r.ok, JSON.stringify(r.ok ? [] : r.errors)).toBe(true);
			return track(r.doc, "trk_v").map((s) => [
				s.asset_id,
				s.at_us,
				s.duration_us,
				s.source?.in_us,
			]);
		};
		const plain = cut(filmed(false));
		expect(plain.at(-1)).toEqual(["asset_after", 2_950_000, 2_000_000, 0]);
		expect(cut(filmed(true))).toEqual(plain);
	});

	test("refuses a stale asset, an unknown id, a blocked suggestion and a part nobody plays", () => {
		const code = (fn: () => unknown) => {
			try {
				fn();
			} catch (e) {
				return (e as CutError).code;
			}
			return "none";
		};
		expect(
			code(() =>
				cutCommands(doc, { ...result(), asset_sha256: "d".repeat(64) }, ["c1"]),
			),
		).toBe("stale");
		expect(code(() => cutCommands(doc, result(), ["c99"]))).toBe(
			"unknown_pick",
		);
		const blocked: CutSuggestions = {
			...result(),
			suggestions: [
				{
					id: "c1",
					kind: "retake",
					from_us: 0,
					to_us: 500_000,
					words: ["a"],
					selectable: false,
					blocked: "number",
				},
			],
		};
		expect(code(() => cutCommands(doc, blocked, ["c1"]))).toBe("blocked");
		const gone = runner.apply(
			doc,
			[{ type: "segment.delete", params: { segment_id: "seg_take" } }],
			{ actor: "human" },
		);
		expect(gone.ok).toBe(true);
		expect(code(() => cutCommands(gone.doc, result(), ["c1"]))).toBe(
			"nothing_to_cut",
		);
	});
});
