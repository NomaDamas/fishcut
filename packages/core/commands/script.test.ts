import { describe, expect, test } from "bun:test";
import {
	createDocument,
	deepFreeze,
	findSegment,
	mainTrackOf,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { History } from "../history/index.ts";
import type { Json } from "../kernel/index.ts";
import { sourceTime } from "../planner/speed.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import {
	type Actor,
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

function ok(
	doc: VideoDocument,
	input: Command | Command[],
	actor: Actor = "ai",
) {
	const r = runner.apply(doc, input, { actor });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}

function seg(doc: VideoDocument, id: string): Segment {
	const s = findSegment(doc, id)?.segment;
	if (!s) throw new Error(`no ${id}`);
	return s;
}

/** Two script lines and one caption per line bound to the line's first and last word. */
function captioned(): VideoDocument {
	let doc = deepFreeze(createDocument({ name: "t" }));
	doc = ok(doc, [
		{
			type: "script.set",
			params: {
				lines: [
					{ id: "l1", text: "터미널 한 줄로" },
					{ id: "l2", text: "세 개" },
				],
			},
		},
		{ type: "track.add", params: { id: "trk_cap", type: "visual", layer: 1 } },
		...["l1", "l2"].map((l, i) => ({
			type: "segment.add",
			params: {
				track_id: "trk_cap",
				id: `cap_${l}`,
				asset: { id: `txt_${l}`, kind: "text", props: { text: l } },
				at_us: i * 2_000_000,
				duration_us: 2_000_000,
			},
		})),
		{
			type: "segment.set_anchors",
			params: {
				segment_id: "cap_l1",
				start: { word_id: "l1.w1", edge: "start" },
				end: { word_id: "l1.w3", edge: "end" },
			},
		},
		{
			type: "segment.set_anchors",
			params: {
				segment_id: "cap_l2",
				start: { word_id: "l2.w1", edge: "start", offset_us: -50_000 },
				end: { word_id: "l2.w2", edge: "end" },
			},
		},
	]);
	return doc;
}

// V1 #718, 5a388c45a. Re-inserting the same spoken line after deleting it must not revive a former binding.
test("automatically assigned line and word ids stay fresh across repeated replacements", () => {
	const seen = new Set<string>();
	let doc = createDocument({ name: "line replacements" });
	for (const text of [
		"같은 줄",
		"API 입력",
		"같은 줄",
		"다시 읽기",
		"API 입력",
		"같은 줄",
	]) {
		doc = ok(doc, {
			type: "script.insert_line",
			params: { text, after: null },
		});
		const line = doc.script.lines[0];
		if (!line) throw new Error("missing inserted line");
		for (const id of [line.id, ...line.words.map((w) => w.id)]) {
			expect(seen.has(id), `reused id for ${text}`).toBe(false);
			seen.add(id);
		}
		doc = ok(doc, { type: "script.set", params: { lines: [] } });
		expect(doc.script.lines).toHaveLength(0);
	}
});

describe("script and word timing commands", () => {
	test("script.set splits words at spaces and keeps measured words that did not change", () => {
		let doc = captioned();
		expect(doc.script.lines[0]?.words.map((w) => w.id)).toEqual([
			"l1.w1",
			"l1.w2",
			"l1.w3",
		]);
		doc = ok(doc, {
			type: "script.set_word_times",
			params: { times: [{ word_id: "l1.w1", start_us: 100, end_us: 200 }] },
		});
		doc = ok(doc, {
			type: "script.set",
			params: {
				lines: [
					{ id: "l1", text: "터미널 두 줄로" },
					{ id: "l2", text: "세 개" },
				],
			},
		});
		expect(doc.script.lines[0]?.words[0]).toMatchObject({ start_us: 100 });
		expect(doc.script.lines[0]?.words[1]).toEqual({ id: "l1.w2", text: "두" });
	});

	test("a line may name its speaker (#866); bad speaker ids are refused", () => {
		let doc = deepFreeze(createDocument({ name: "t" }));
		doc = ok(doc, {
			type: "script.set",
			params: {
				lines: [
					{ id: "l1", text: "Hey Claude", speaker: "aiden" },
					{ id: "l2", text: "Fine.", speaker: "clawd" },
					{ id: "l3", text: "내레이션" },
				],
			},
		});
		expect(doc.script.lines.map((l) => l.speaker)).toEqual([
			"aiden",
			"clawd",
			undefined,
		]);
		doc = ok(doc, {
			type: "script.insert_line",
			params: { after: "l1", id: "l1b", text: "끼운 줄", speaker: "codey" },
		});
		expect(doc.script.lines[1]).toMatchObject({ id: "l1b", speaker: "codey" });
		const r = runner.apply(
			doc,
			{
				type: "script.set",
				params: { lines: [{ id: "x", text: "a", speaker: "Clawd Bot" }] },
			},
			{ actor: "ai" },
		);
		expect(r.ok).toBe(false);
		const bad = {
			...doc,
			script: { lines: [{ id: "x", text: "a", words: [], speaker: "A B" }] },
		};
		expect(validateDocument(bad, kinds).map((e) => e.code)).toContain(
			"bad_value",
		);
	});

	test("word times move bound segments and mark them measured; human-edited fields stay", () => {
		let doc = captioned();
		expect(seg(doc, "cap_l1").timing).toBe("estimated");
		doc = ok(doc, {
			type: "script.set_word_times",
			params: {
				times: [
					{ word_id: "l1.w1", start_us: 300_000, end_us: 700_000 },
					{ word_id: "l1.w2", start_us: 720_000, end_us: 900_000 },
					{ word_id: "l1.w3", start_us: 950_000, end_us: 1_400_000 },
					{ word_id: "l2.w1", start_us: 1_600_000, end_us: 1_800_000 },
					{ word_id: "l2.w2", start_us: 1_850_000, end_us: 2_100_000 },
				],
			},
		});
		expect(seg(doc, "cap_l1")).toMatchObject({
			at_us: 300_000,
			duration_us: 1_100_000,
			timing: "measured",
		});
		expect(seg(doc, "cap_l2")).toMatchObject({
			at_us: 1_550_000,
			duration_us: 550_000,
			timing: "measured",
		});
		// a person moves cap_l2; new times keep its start
		doc = ok(
			doc,
			{
				type: "segment.move",
				params: { segment_id: "cap_l2", at_us: 1_700_000 },
			},
			"human",
		);
		doc = ok(doc, {
			type: "script.set_word_times",
			params: {
				times: [{ word_id: "l2.w2", start_us: 1_850_000, end_us: 2_300_000 }],
			},
		});
		expect(seg(doc, "cap_l2")).toMatchObject({
			at_us: 1_700_000,
			duration_us: 750_000,
		});
	});

	test("a changed line keeps its bound segments: anchors move to the same place in the new words (#682)", () => {
		const doc = captioned();
		// a translation: l1 has 5 words instead of 3, l2 one word instead of 2
		const next = ok(doc, {
			type: "script.set",
			params: {
				lines: [
					{ id: "l1", text: "shorts from one terminal line" },
					{ id: "l2", text: "three" },
				],
			},
		});
		expect(seg(next, "cap_l1").anchors).toEqual({
			start: { word_id: "l1.w1", edge: "start", offset_us: 0 },
			end: { word_id: "l1.w5", edge: "end", offset_us: 0 },
		});
		// the offset stays; a one-word line takes both edges
		expect(seg(next, "cap_l2").anchors).toEqual({
			start: { word_id: "l2.w1", edge: "start", offset_us: -50_000 },
			end: { word_id: "l2.w1", edge: "end", offset_us: 0 },
		});
		expect(seg(next, "cap_l1").edited).toBeUndefined();
		// a middle word goes to the word at the same relative place
		const mid = ok(next, {
			type: "segment.set_anchors",
			params: {
				segment_id: "cap_l1",
				start: { word_id: "l1.w3", edge: "start" },
			},
		});
		const shorter = ok(mid, {
			type: "script.set",
			params: {
				lines: [
					{ id: "l1", text: "one two three" },
					{ id: "l2", text: "three" },
				],
			},
		});
		expect(seg(shorter, "cap_l1").anchors?.start?.word_id).toBe("l1.w2");
		expect(seg(shorter, "cap_l1").anchors?.end?.word_id).toBe("l1.w3");
		// a line that is gone leaves nothing to follow: the batch is rejected as before
		const gone = runner.apply(
			doc,
			{ type: "script.set", params: { lines: [{ id: "l1", text: "x" }] } },
			{ actor: "ai" },
		);
		expect(gone.ok).toBe(false);
		expect(gone.errors.map((e) => e.code)).toContain("dangling_ref");
	});

	test("unknown words and anchors to missing words are rejected", () => {
		const doc = captioned();
		const r = runner.apply(
			doc,
			{
				type: "script.set_word_times",
				params: { times: [{ word_id: "nope", start_us: 0, end_us: 1 }] },
			},
			{ actor: "ai" },
		);
		expect(r.ok).toBe(false);
		expect(r.errors[0]?.code).toBe("not_found");
		const bad = runner.apply(
			doc,
			{
				type: "segment.set_anchors",
				params: {
					segment_id: "cap_l1",
					start: { word_id: "zz", edge: "start" },
				},
			},
			{ actor: "ai" },
		);
		expect(bad.ok).toBe(false);
		const cleared = ok(
			doc,
			{
				type: "segment.set_anchors",
				params: { segment_id: "cap_l1", start: null, end: null },
			},
			"human",
		);
		expect(seg(cleared, "cap_l1").anchors).toBeUndefined();
		expect(seg(cleared, "cap_l1").edited).toEqual({ anchors: true });
	});

	// covers(command): anchor-bind-moves
	describe("segment.set_anchors moves the segment now (#1043)", () => {
		function measured(): VideoDocument {
			return ok(captioned(), {
				type: "script.set_word_times",
				params: {
					times: [
						{ word_id: "l1.w1", start_us: 300_000, end_us: 700_000 },
						{ word_id: "l1.w3", start_us: 950_000, end_us: 1_400_000 },
						{ word_id: "l2.w1", start_us: 3_000_000, end_us: 3_200_000 },
					],
				},
			});
		}
		const bind = (segment_id: string, extra: Record<string, unknown>) => ({
			type: "segment.set_anchors",
			params: { segment_id, ...extra },
		});

		test("binding only the start moves the start and keeps the duration", () => {
			const doc = ok(
				measured(),
				bind("cap_l2", {
					start: { word_id: "l2.w1", edge: "start" },
				}),
			);
			expect(seg(doc, "cap_l2")).toMatchObject({
				at_us: 3_000_000,
				duration_us: 2_000_000,
			});
		});

		test("binding both edges sets start and length; offset is added", () => {
			const doc = ok(
				measured(),
				bind("cap_l1", {
					start: { word_id: "l1.w1", edge: "start", offset_us: -50_000 },
					end: { word_id: "l1.w3", edge: "end" },
				}),
			);
			expect(seg(doc, "cap_l1")).toMatchObject({
				at_us: 250_000,
				duration_us: 1_150_000,
			});
		});

		test("binding only the end moves the segment so its end lands on the word", () => {
			const doc = ok(
				measured(),
				bind("cap_l1", {
					start: null,
					end: { word_id: "l1.w3", edge: "end" },
				}),
			);
			expect(seg(doc, "cap_l1")).toMatchObject({
				at_us: 300_000,
				duration_us: 1_100_000,
			});
		});

		test("a human's earlier move does not hold the binding back", () => {
			let doc = ok(
				measured(),
				{
					type: "segment.move",
					params: { segment_id: "cap_l2", at_us: 4_000_000 },
				},
				"human",
			);
			doc = ok(
				doc,
				bind("cap_l2", {
					start: { word_id: "l2.w1", edge: "start" },
				}),
				"human",
			);
			expect(seg(doc, "cap_l2").at_us).toBe(3_000_000);
		});

		test("a word without a measured time binds without moving", () => {
			const doc = ok(
				captioned(),
				bind("cap_l2", {
					start: { word_id: "l2.w1", edge: "start" },
				}),
			);
			expect(seg(doc, "cap_l2").at_us).toBe(2_000_000);
		});

		test("one undo reverts the binding and the move", () => {
			const history = new History(runner, measured());
			const before = seg(history.doc, "cap_l2");
			history.apply(
				bind("cap_l2", {
					start: { word_id: "l2.w1", edge: "start" },
				}) as Command,
				{
					actor: "human",
					label: "bind",
				},
			);
			expect(seg(history.doc, "cap_l2").at_us).toBe(3_000_000);
			history.undo();
			expect(seg(history.doc, "cap_l2")).toEqual(before);
		});

		test("an end anchor at or before the start anchor is refused", () => {
			const r = runner.apply(
				measured(),
				bind("cap_l1", {
					start: { word_id: "l1.w3", edge: "end" },
					end: { word_id: "l1.w1", edge: "start" },
				}),
				{ actor: "ai" },
			);
			expect(r.ok).toBe(false);
			expect(r.errors[0]?.code).toBe("bad_params");
			expect(r.errors[0]?.message).toContain("no length");
		});
	});
});

// A video bound only at its start keeps its length when its word moves (script.set_word_times). On a visual track it
// gives way to the segment after it instead of making the whole alignment fail (#1755).
describe("a video bound at its start gives way to the next segment (#1755)", () => {
	const SHA = "b".repeat(64);
	const clip = (id: string, length = 10_000_000) => ({
		id,
		kind: "video",
		source: { root: "project", path: `media/${id}.mp4`, sha256: SHA },
		props: { duration_us: length, width: 640, height: 480 },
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
		props: { duration_us: 1_000_000 },
	});
	const cmd = (type: string, params: { [key: string]: Json }): Command => ({
		type,
		params,
	});
	/** Words w1..w9, each 1 s long, one after the other. `scale` stretches every start and end. */
	const times = (scale: number, only?: readonly number[]) =>
		Array.from({ length: 9 }, (_, i) => i + 1)
			.filter((n) => only === undefined || only.includes(n))
			.map((n) => ({
				word_id: `l1.w${n}`,
				start_us: Math.round((n - 1) * 1_000_000 * scale),
				end_us: Math.round(n * 1_000_000 * scale),
			}));
	const align = (doc: VideoDocument, scale: number, only?: readonly number[]) =>
		ok(doc, cmd("script.set_word_times", { times: times(scale, only) }));
	const patch = (
		doc: VideoDocument,
		id: string,
		change: Partial<Segment>,
	): VideoDocument => ({
		...doc,
		tracks: doc.tracks.map((t) => ({
			...t,
			segments: t.segments.map((x) => (x.id === id ? { ...x, ...change } : x)),
		})),
	});

	/** A letterbox short with nine one-second words and no segments on its tracks. */
	function narrated(): VideoDocument {
		return ok(
			createDocument({
				name: "short",
				canvas: { width: 1080, height: 1920, fps: { num: 30, den: 1 } },
			}),
			[
				cmd("frame.apply", { frame: "letterbox" }),
				cmd("script.set", {
					lines: [{ id: "l1", text: "a b c d e f g h i" }],
				}),
				cmd("script.set_word_times", { times: times(1) }),
			],
		);
	}

	/**
	 * A letterbox short, words one second long. The screen track (the main track, magnet on) alternates a gif bound at
	 * its start (g1..g4, 1 s) and a picture bound at both ends (i1..i4, 1 s): each gif touches the picture after it.
	 * g2 plays its source twice as fast, g3 starts 3 s into its file.
	 */
	function story(assets: { [gif: string]: number } = {}): VideoDocument {
		const source: { [id: string]: { in_us: number; out_us: number } } = {
			g1: { in_us: 0, out_us: 1_000_000 },
			g2: { in_us: 0, out_us: 2_000_000 },
			g3: { in_us: 3_000_000, out_us: 4_000_000 },
			g4: { in_us: 0, out_us: 1_000_000 },
		};
		const commands: Command[] = [];
		[1, 2, 3, 4].forEach((n) => {
			const gif = `g${n}`;
			const pic = `i${n}`;
			commands.push(
				cmd("segment.add", {
					track_id: "trk_screen",
					id: gif,
					asset: clip(`asset_${gif}`, assets[gif] ?? 10_000_000),
					at_us: (2 * n - 2) * 1_000_000,
					duration_us: 1_000_000,
				}),
				cmd("segment.add", {
					track_id: "trk_screen",
					id: pic,
					asset: picture(`asset_${pic}`),
					at_us: (2 * n - 1) * 1_000_000,
					duration_us: 1_000_000,
				}),
				cmd("segment.set_source", {
					segment_id: gif,
					...(source[gif] as { in_us: number; out_us: number }),
					duration_us: 1_000_000,
				}),
				cmd("segment.set_anchors", {
					segment_id: gif,
					start: { word_id: `l1.w${2 * n - 1}`, edge: "start" },
				}),
				cmd("segment.set_anchors", {
					segment_id: pic,
					start: { word_id: `l1.w${2 * n}`, edge: "start" },
					end: { word_id: `l1.w${2 * n + 1}`, edge: "start" },
				}),
			);
		});
		return ok(narrated(), commands);
	}

	test("the premise: the screen track is the main track with its magnet on", () => {
		const doc = story();
		expect(mainTrackOf(doc)).toMatchObject({
			id: "trk_screen",
			main: { magnet: true },
		});
		expect(seg(doc, "g1").source).toEqual({ in_us: 0, out_us: 1_000_000 });
	});

	// #1755, 8c780fb84. The initial start offset and speed determine how much source media is available.
	test("word retiming fits each start-bound clip to the next picture until its file ends", () => {
		for (const spare of [0, 1, 123_451, 500_000]) {
			const original = story({ g2: 2_000_000 + spare, g3: 4_000_000 + spare });
			for (let step = 5; step <= 15; step++) {
				const scale = step / 10;
				const doc = align(original, scale);
				const gap = Math.round(scale * 1_000_000);
				for (const [id, rate, start] of [
					["g2", 2, 0],
					["g3", 1, 3_000_000],
				] as const) {
					const clip = seg(doc, id);
					const available = 1_000_000 * rate + spare;
					const duration = Math.min(gap, Math.floor(available / rate));
					expect(clip.duration_us, JSON.stringify({ id, spare, scale })).toBe(
						duration,
					);
					expect(clip.source?.in_us).toBe(start);
					expect(clip.source?.out_us).toBe(start + duration * rate);
					expect(clip.at_us + clip.duration_us).toBeLessThanOrEqual(
						seg(doc, id === "g2" ? "i2" : "i3").at_us,
					);
				}
			}
		}
	});

	test("words closer together: each gif ends where the next picture starts, at its own speed", () => {
		const doc = align(story(), 0.9);
		for (const [gif, pic] of [
			["g1", "i1"],
			["g2", "i2"],
			["g3", "i3"],
			["g4", "i4"],
		] as const) {
			const g = seg(doc, gif);
			expect(g.at_us + g.duration_us).toBe(seg(doc, pic).at_us);
			expect(g.timing).toBe("measured");
			expect(g.edited).toBeUndefined();
		}
		// 0.9 s of a 1x gif, of a 2x gif, of a gif that starts 3 s into its file
		expect(seg(doc, "g1")).toMatchObject({
			duration_us: 900_000,
			source: { in_us: 0, out_us: 900_000 },
		});
		expect(seg(doc, "g2")).toMatchObject({
			at_us: 1_800_000,
			duration_us: 900_000,
			source: { in_us: 0, out_us: 1_800_000 },
		});
		expect(seg(doc, "g3")).toMatchObject({
			duration_us: 900_000,
			source: { in_us: 3_000_000, out_us: 3_900_000 },
		});
		// the pictures follow both words as before
		expect(seg(doc, "i1")).toMatchObject({
			at_us: 900_000,
			duration_us: 900_000,
		});
	});

	test("a gif whose word is not in this alignment gives way when the picture after it moves in", () => {
		// only w2 is aligned again, 0.3 s earlier: i1 (bound to w2) starts sooner, g1 (bound to w1) is not retimed
		const doc = ok(
			story(),
			cmd("script.set_word_times", {
				times: [{ word_id: "l1.w2", start_us: 700_000, end_us: 1_700_000 }],
			}),
		);
		expect(seg(doc, "i1").at_us).toBe(700_000);
		expect(seg(doc, "g1")).toMatchObject({
			duration_us: 700_000,
			source: { in_us: 0, out_us: 700_000 },
		});
	});

	test("a speed curve is cut on the new end: the file still ends where the old curve was at that moment", () => {
		// 1x at the start, 3x at the end, over the same 1 s that plays 0-1 s of the file
		const doc = patch(story(), "g1", {
			keyframes: {
				speed: [
					{ at_us: 0, value: 1, interp: "linear" },
					{ at_us: 1_000_000, value: 3, interp: "linear" },
				],
			},
		});
		const was = seg(doc, "g1");
		const g1 = seg(align(doc, 0.9), "g1");
		expect(g1.duration_us).toBe(900_000);
		expect(
			Math.abs((g1.source?.out_us ?? 0) - sourceTime(was, 900_000)),
		).toBeLessThan(2_000);
		// the curve now ends at the new end
		expect(g1.keyframes?.speed?.at(-1)?.at_us).toBe(900_000);
	});

	test("words further apart: a gif that touched the picture is extended while its file has more", () => {
		const doc = align(story({ g3: 4_050_000, g4: 1_000_000 }), 1.1);
		// g1: a 10 s file, extended to the picture's start 1.1 s
		expect(seg(doc, "g1")).toMatchObject({
			duration_us: 1_100_000,
			source: { in_us: 0, out_us: 1_100_000 },
		});
		// g2: at 2x, 1.1 s plays 2.2 s of the file
		expect(seg(doc, "g2")).toMatchObject({
			duration_us: 1_100_000,
			source: { in_us: 0, out_us: 2_200_000 },
		});
		// g3: its file ends 50 ms past what it plays, so it grows by 50 ms and leaves the rest as a gap
		expect(seg(doc, "g3")).toMatchObject({
			duration_us: 1_050_000,
			source: { in_us: 3_000_000, out_us: 4_050_000 },
		});
		// g4: it already plays its whole file; the gap stays
		const g4 = seg(doc, "g4");
		expect(g4).toMatchObject({
			duration_us: 1_000_000,
			source: { in_us: 0, out_us: 1_000_000 },
		});
		expect(seg(doc, "i4").at_us - (g4.at_us + g4.duration_us)).toBe(100_000);
	});

	test("closer and then back: the gif is shortened and then touches the picture again with its old range", () => {
		const doc = story();
		const closer = align(doc, 0.9);
		expect(seg(closer, "g2").duration_us).toBe(900_000);
		const back = align(closer, 1);
		for (const id of ["g1", "g2", "g3", "g4"])
			expect(seg(back, id)).toMatchObject({
				duration_us: 1_000_000,
				source: seg(doc, id).source,
			});
	});

	test("a gap that was there before stays, and a length a person set is not extended", () => {
		let doc = story();
		// a person trimmed g1 to 0.8 s by hand; a 0.2 s gap now sits before i1 (g1 does not touch it)
		doc = ok(
			doc,
			cmd("segment.trim", { segment_id: "g1", edge: "end", to_us: 800_000 }),
			"human",
		);
		// g2 is trimmed the same way, then its end is pushed back so it touches i2 again
		doc = ok(
			doc,
			[
				cmd("segment.trim", {
					segment_id: "g2",
					edge: "end",
					to_us: 2_800_000,
				}),
				cmd("segment.trim", {
					segment_id: "g2",
					edge: "end",
					to_us: 3_000_000,
				}),
			],
			"human",
		);
		expect(seg(doc, "g2").edited).toMatchObject({ duration_us: true });
		const out = align(doc, 1.1);
		expect(seg(out, "g1")).toMatchObject({
			duration_us: 800_000,
			source: { in_us: 0, out_us: 800_000 },
		});
		// g2 touched i2 and a person set its length: it stays a gap (not extended)
		expect(seg(out, "g2").duration_us).toBe(1_000_000);
		// g3 touched and is not edited: extended
		expect(seg(out, "g3").duration_us).toBe(1_100_000);
	});

	test("a length a person set still gives way when it would overlap, and stays marked", () => {
		let doc = story();
		doc = ok(
			doc,
			[
				cmd("segment.trim", { segment_id: "g1", edge: "end", to_us: 900_000 }),
				cmd("segment.trim", {
					segment_id: "g1",
					edge: "end",
					to_us: 1_000_000,
				}),
			],
			"human",
		);
		const out = align(doc, 0.9);
		expect(seg(out, "g1")).toMatchObject({ duration_us: 900_000 });
		expect(seg(out, "g1").edited).toEqual(seg(doc, "g1").edited);
	});

	test("script.estimate lays out the same way", () => {
		// planned timing: nothing is measured yet, every bound segment takes an estimated time
		let doc = story();
		doc = {
			...doc,
			script: {
				lines: doc.script.lines.map((l) => ({
					...l,
					words: l.words.map(({ start_us: _a, end_us: _b, ...w }) => w),
				})),
			},
			tracks: doc.tracks.map((t) => ({
				...t,
				segments: t.segments.map((x) => ({
					...x,
					timing: "estimated" as const,
				})),
			})),
		};
		const out = ok(doc, cmd("script.estimate", { language: "en", rate: 8 }));
		// 8 syllables a second: the words are 0.125 s apart, far closer than the gifs are long
		expect(seg(out, "g1").timing).toBe("estimated");
		for (const [gif, pic] of [
			["g1", "i1"],
			["g2", "i2"],
			["g3", "i3"],
		] as const) {
			const g = seg(out, gif);
			expect(g.duration_us).toBeLessThan(1_000_000);
			expect(g.at_us + g.duration_us).toBe(seg(out, pic).at_us);
		}
	});

	test("a gif that would have no length is still refused as before", () => {
		const doc = story();
		// i1 would start where g1 starts
		const r = runner.apply(
			doc,
			cmd("script.set_word_times", {
				times: [
					{ word_id: "l1.w1", start_us: 500_000, end_us: 600_000 },
					{ word_id: "l1.w2", start_us: 500_000, end_us: 1_500_000 },
				],
			}),
			{ actor: "ai" },
		);
		expect(r.ok).toBe(false);
		expect(r.errors.map((e) => e.code)).toContain("overlap");
	});

	test("a video bound only at its end keeps its bound end: the overlap is still refused", () => {
		let doc = story();
		doc = ok(doc, [
			cmd("segment.set_anchors", {
				segment_id: "g4",
				start: null,
				end: { word_id: "l1.w8", edge: "start" },
			}),
		]);
		// w8 moves 0.2 s earlier: g4 (ends at w8's start) moves with it onto i3's end
		const r = runner.apply(
			doc,
			cmd("script.set_word_times", {
				times: [{ word_id: "l1.w8", start_us: 6_800_000, end_us: 7_800_000 }],
			}),
			{ actor: "ai" },
		);
		expect(r.ok).toBe(false);
		expect(r.errors.map((e) => e.code)).toContain("overlap");
	});

	test("sounds stay as they were: a sound that would overlap goes to another audio track and keeps its length", () => {
		let doc = narrated();
		doc = ok(doc, [
			cmd("segment.add", {
				track_id: "trk_sfx",
				id: "s1",
				asset: sound("asset_s1"),
				at_us: 0,
				duration_us: 1_000_000,
			}),
			cmd("segment.add", {
				track_id: "trk_sfx",
				id: "s2",
				asset: sound("asset_s2"),
				at_us: 1_000_000,
				duration_us: 1_000_000,
			}),
			cmd("segment.set_anchors", {
				segment_id: "s1",
				start: { word_id: "l1.w1", edge: "start" },
			}),
			cmd("segment.set_anchors", {
				segment_id: "s2",
				start: { word_id: "l1.w2", edge: "start" },
			}),
		]);
		const out = align(doc, 0.9);
		const s2 = findSegment(out, "s2");
		expect(s2?.track.id).not.toBe("trk_sfx");
		expect(s2?.track.type).toBe("audio");
		for (const id of ["s1", "s2"]) {
			expect(seg(out, id).duration_us).toBe(1_000_000);
			expect(seg(out, id).source).toEqual(seg(doc, id).source);
		}
	});

	test("a frame's narration track is not trimmed: its overlap is refused as before", () => {
		let doc = narrated();
		doc = ok(doc, [
			cmd("segment.add", {
				track_id: "trk_narration",
				id: "n1",
				asset: sound("asset_n1"),
				at_us: 0,
				duration_us: 1_000_000,
			}),
			cmd("segment.add", {
				track_id: "trk_narration",
				id: "n2",
				asset: sound("asset_n2"),
				at_us: 1_000_000,
				duration_us: 1_000_000,
			}),
			cmd("segment.set_anchors", {
				segment_id: "n1",
				start: { word_id: "l1.w1", edge: "start" },
			}),
			cmd("segment.set_anchors", {
				segment_id: "n2",
				start: { word_id: "l1.w2", edge: "start" },
			}),
		]);
		const r = runner.apply(
			doc,
			cmd("script.set_word_times", { times: times(0.9) }),
			{ actor: "ai" },
		);
		expect(r.ok).toBe(false);
		expect(r.errors.map((e) => e.code)).toContain("overlap");
	});
});
