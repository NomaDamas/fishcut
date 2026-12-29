import { describe, expect, test } from "bun:test";
import {
	createDocument,
	documentDuration,
	hashDocument,
	parseDocument,
	referenceNotes,
	serializeDocument,
	spanCompare,
	timelineNotes,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { History } from "../history/index.ts";
import { compoundDocument } from "../test/fixtures/compound-document.ts";
import { reviewDocument } from "../test/fixtures/review-document.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import {
	type Actor,
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "./index.ts";

const registry = createDefaultCommands();
const runner = new CommandRunner(kinds, registry);

function ok(
	doc: VideoDocument,
	input: Command | Command[],
	actor: Actor = "ai",
): VideoDocument {
	const r = runner.apply(doc, input, { actor });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}

describe("notes (#680)", () => {
	test("a note anchored to a segment follows it when an earlier edit moves the segment", () => {
		let doc = reviewDocument();
		doc = ok(
			doc,
			{
				type: "note.add",
				params: {
					id: "n1",
					text: "자막 오타",
					at_us: 3_500_000,
					segment_id: "cap_l2",
				},
			},
			"human",
		);
		expect(doc.notes?.[0]).toEqual({
			id: "n1",
			text: "자막 오타",
			at_us: 3_500_000,
			anchor: { segment_id: "cap_l2", offset_us: 500_000 },
			author: "human",
			status: "open",
		});
		// the earlier section grows by 0.4 s: the caption moves, the note goes with it
		doc = ok(doc, {
			type: "segment.move",
			params: { segment_id: "cap_l2", at_us: 3_400_000 },
		});
		expect(doc.notes?.[0]?.at_us).toBe(3_900_000);
	});

	test("a note anchored to a script line follows the line's aligned words", () => {
		let doc = reviewDocument();
		doc = ok(doc, {
			type: "note.add",
			params: { id: "n2", text: "말이 빠름", at_us: 3_200_000, line_id: "l2" },
		});
		expect(doc.notes?.[0]?.anchor).toEqual({
			line_id: "l2",
			offset_us: 200_000,
		});
		doc = ok(doc, {
			type: "script.set_word_times",
			params: {
				times: [
					{ word_id: "l2.w1", start_us: 3_500_000, end_us: 4_000_000 },
					{ word_id: "l2.w2", start_us: 4_100_000, end_us: 4_900_000 },
				],
			},
		});
		expect(doc.notes?.[0]?.at_us).toBe(3_700_000);
	});

	test("deleting the anchored segment keeps the note at its last time without the anchor", () => {
		let doc = reviewDocument();
		doc = ok(doc, {
			type: "note.add",
			params: { id: "n3", text: "x", at_us: 0, segment_id: "intro" },
		});
		doc = ok(doc, { type: "segment.delete", params: { segment_id: "intro" } });
		expect(doc.notes?.[0]).toMatchObject({ id: "n3", at_us: 0 });
		expect(doc.notes?.[0]?.anchor).toBeUndefined();
	});

	test("resolve records who and which entry fixed it; reopen clears it; delete of the last note drops the list", () => {
		let doc = reviewDocument();
		doc = ok(
			doc,
			{ type: "note.add", params: { id: "n4", text: "확인", at_us: 10 } },
			"human",
		);
		doc = ok(doc, {
			type: "note.resolve",
			params: { note_id: "n4", text: "고침", entry_id: "e_7" },
		});
		expect(doc.notes?.[0]).toMatchObject({
			status: "resolved",
			resolution: { by: "ai", text: "고침", entry_id: "e_7" },
		});
		doc = ok(doc, { type: "note.reopen", params: { note_id: "n4" } }, "human");
		expect(doc.notes?.[0]?.status).toBe("open");
		expect(doc.notes?.[0]?.resolution).toBeUndefined();
		doc = ok(doc, {
			type: "note.set",
			params: { note_id: "n4", text: "다시" },
		});
		expect(doc.notes?.[0]?.text).toBe("다시");
		doc = ok(doc, { type: "note.delete", params: { note_id: "n4" } });
		expect("notes" in doc).toBe(false);
	});

	// an analysis replaces its own notes by their author, so an edit must not make one the person's (#2420)
	test("an edited note keeps the author who left it", () => {
		const left = ok(
			reviewDocument(),
			{ type: "note.add", params: { id: "n5", text: "전사: 줄", at_us: 10 } },
			"system",
		);
		const edited = ok(
			left,
			{ type: "note.set", params: { note_id: "n5", text: "전사: 고친 줄" } },
			"human",
		);
		expect(edited.notes?.[0]).toMatchObject({
			text: "전사: 고친 줄",
			author: "system",
			at_us: 10,
		});
	});

	test("bad note edits are rejected and leave the document as it was", () => {
		const doc = reviewDocument();
		const hash = hashDocument(doc);
		const bad: Command[] = [
			{ type: "note.add", params: { text: " ", at_us: 0 } },
			{ type: "note.add", params: { text: "x", at_us: -1 } },
			{
				type: "note.add",
				params: { text: "x", at_us: 0, segment_id: "nope" },
			},
			{
				type: "note.add",
				params: { text: "x", at_us: 0, segment_id: "intro", line_id: "l1" },
			},
			{ type: "note.resolve", params: { note_id: "missing" } },
		];
		for (const command of bad) {
			const r = runner.apply(doc, [command]);
			expect(r.ok).toBe(false);
			expect(hashDocument(r.doc)).toBe(hash);
		}
		// a line with no time cannot anchor a note
		const untimed = ok(createDocument({ name: "u" }), {
			type: "script.set",
			params: { lines: [{ id: "l9", text: "시각 없음" }] },
		});
		const r = runner.apply(untimed, {
			type: "note.add",
			params: { text: "x", at_us: 0, line_id: "l9" },
		});
		expect(r.errors[0]).toMatchObject({
			code: "conflict",
			path: "params.line_id",
		});
	});

	test("the document check rejects a malformed note list", () => {
		const doc = reviewDocument();
		const check = (notes: unknown) =>
			validateDocument({ ...doc, notes }, kinds).map((e) => e.code);
		expect(
			check([
				{ id: "n", text: "t", at_us: 0, author: "human", status: "resolved" },
			]),
		).toContain("missing_field");
		expect(
			check([
				{
					id: "n",
					text: "t",
					at_us: 0,
					author: "human",
					status: "open",
					anchor: { segment_id: "gone", offset_us: 0 },
				},
			]),
		).toContain("dangling_ref");
		expect(
			check([
				{ id: "cap_l1", text: "t", at_us: 0, author: "x", status: "open" },
			]),
		).toEqual(expect.arrayContaining(["duplicate_id", "bad_value"]));
		expect(
			check([
				{ id: "n", text: "t", at_us: 0, author: "ai", status: "open", ui: 1 },
			]),
		).toContain("unknown_field");
	});

	test("notes are saved with the document and come back from the file", () => {
		const doc = ok(reviewDocument(), {
			type: "note.add",
			params: { id: "n5", text: "저장", at_us: 5, line_id: "l1" },
		});
		const back = parseDocument(serializeDocument(doc), { kinds });
		if (!back.ok) throw new Error(JSON.stringify(back.errors));
		expect(back.doc.notes).toEqual(doc.notes);
	});

	test("every note change is one history entry; undo brings the note back", () => {
		const history = new History(runner, reviewDocument());
		const n = (type: string, params: Record<string, unknown>) =>
			history.apply({ type, params } as Command, {
				actor: "human",
				label: type,
			});
		n("note.add", { id: "n6", text: "하나", at_us: 100 });
		n("note.resolve", { note_id: "n6" });
		n("note.delete", { note_id: "n6" });
		expect(history.entries.map((e) => e.commands)).toEqual([
			["note.add"],
			["note.resolve"],
			["note.delete"],
		]);
		expect(history.entries[0]?.changes).toEqual({ n6: "add" });
		history.undo();
		expect(history.doc.notes?.[0]?.status).toBe("resolved");
		history.undo();
		expect(history.doc.notes?.[0]?.status).toBe("open");
	});
});

/** A reference (glossary 레퍼런스) of 3 s added to the review fixture, as the web and the CLI add one. */
function withReference(doc: VideoDocument = reviewDocument()): VideoDocument {
	return ok(
		doc,
		{
			type: "asset.add",
			params: {
				id: "ref1",
				kind: "reference",
				name: "ref.mp4",
				source: {
					root: "project",
					path: "media/imported/ref.mp4",
					sha256: "a".repeat(64),
				},
				props: { duration_us: 3_000_000, width: 1080, height: 1920 },
			},
		},
		"human",
	);
}

describe("notes on a reference (#904)", () => {
	test("a reference is never placed: it changes neither the tracks nor the length", () => {
		const before = reviewDocument();
		const doc = withReference(before);
		expect(doc.tracks).toEqual(before.tracks);
		expect(documentDuration(doc)).toBe(documentDuration(before));
		const placed = runner.apply(
			doc,
			{
				type: "segment.add",
				params: {
					track_id: doc.tracks[0]?.id ?? "",
					asset_id: "ref1",
					at_us: 0,
					duration_us: 1_000_000,
				},
			},
			{ actor: "human" },
		);
		expect(placed.ok).toBe(false);
	});

	test("a note on a reference keeps the reference's own time and is not a timeline note", () => {
		let doc = withReference();
		doc = ok(
			doc,
			[
				{
					type: "note.add",
					params: {
						id: "r2",
						text: "전사: 둘",
						at_us: 2_000_000,
						reference_id: "ref1",
					},
				},
				{
					type: "note.add",
					params: {
						id: "r1",
						text: "편집점",
						at_us: 1_000_000,
						reference_id: "ref1",
					},
				},
				{
					type: "note.add",
					params: { id: "t1", text: "타임라인", at_us: 500_000 },
				},
			],
			"system",
		);
		expect(doc.notes?.find((n) => n.id === "r1")).toEqual({
			id: "r1",
			text: "편집점",
			at_us: 1_000_000,
			reference_id: "ref1",
			author: "system",
			status: "open",
		});
		expect(referenceNotes(doc, "ref1").map((n) => n.id)).toEqual(["r1", "r2"]);
		expect(timelineNotes(doc).map((n) => n.id)).toEqual(["t1"]);
		// an earlier timeline edit moves segments, never a reference note
		doc = ok(doc, {
			type: "segment.move",
			params: { segment_id: "cap_l1", at_us: 800_000 },
		});
		expect(referenceNotes(doc, "ref1").map((n) => n.at_us)).toEqual([
			1_000_000, 2_000_000,
		]);
		doc = ok(doc, {
			type: "note.set",
			params: { note_id: "r1", at_us: 1_500_000 },
		});
		expect(doc.notes?.find((n) => n.id === "r1")?.at_us).toBe(1_500_000);
		const back = parseDocument(serializeDocument(doc), { kinds });
		if (!back.ok) throw new Error(JSON.stringify(back.errors));
		expect(back.doc.notes).toEqual(doc.notes);
	});

	test("bad reference notes are rejected", () => {
		const doc = withReference();
		const rejected = (params: Record<string, unknown>) => {
			const r = runner.apply(doc, { type: "note.add", params } as Command, {
				actor: "ai",
			});
			expect(r.ok).toBe(false);
			return r.ok ? "" : (r.errors[0]?.code ?? "");
		};
		expect(rejected({ text: "x", at_us: 0, reference_id: "gone" })).toBe(
			"not_found",
		);
		expect(rejected({ text: "x", at_us: 0, reference_id: "cap_l1" })).toBe(
			"not_found",
		);
		expect(rejected({ text: "x", at_us: 0, reference_id: "txt_intro" })).toBe(
			"bad_params",
		);
		expect(
			rejected({ text: "x", at_us: 3_000_001, reference_id: "ref1" }),
		).toBe("bad_params");
		expect(
			rejected({ text: "x", at_us: 0, reference_id: "ref1", line_id: "l1" }),
		).toBe("bad_params");
		const check = (note: Record<string, unknown>) =>
			validateDocument(
				{
					...doc,
					notes: [
						{ id: "n", text: "t", author: "ai", status: "open", ...note },
					],
				},
				kinds,
			).map((e) => e.code);
		expect(check({ at_us: 0, reference_id: "nope" })).toContain("dangling_ref");
		expect(check({ at_us: 4_000_000, reference_id: "ref1" })).toContain(
			"out_of_range",
		);
		expect(
			check({
				at_us: 0,
				reference_id: "ref1",
				anchor: { segment_id: "cap_l1", offset_us: 0 },
			}),
		).toContain("bad_value");
	});
});

describe("span notes and the span compare (#904, glossary 구간 노트, 구간 비교)", () => {
	const hook = (end_us = 1_500_000): Command => ({
		type: "note.add",
		params: {
			id: "hook",
			text: "첫 문장이 질문이라 멈춘다",
			at_us: 0,
			end_us,
			reference_id: "ref1",
		},
	});

	test("a span note is added, edited, made a plain note and deleted, each one undoable entry", () => {
		const history = new History(runner, withReference());
		const apply = (c: Command) => {
			const r = history.apply(c, { actor: "human", label: c.type });
			if (!r.ok) throw new Error(JSON.stringify(r.errors));
			expect(validateDocument(history.doc, kinds)).toEqual([]);
		};
		apply(hook());
		const note = () => history.doc.notes?.find((n) => n.id === "hook");
		expect(note()).toEqual({
			id: "hook",
			text: "첫 문장이 질문이라 멈춘다",
			at_us: 0,
			end_us: 1_500_000,
			reference_id: "ref1",
			author: "human",
			status: "open",
		});
		apply({
			type: "note.set",
			params: {
				note_id: "hook",
				text: "질문 + 빠른 편집점",
				at_us: 500_000,
				end_us: 3_000_000,
			},
		});
		expect(note()).toMatchObject({
			text: "질문 + 빠른 편집점",
			at_us: 500_000,
			end_us: 3_000_000,
		});
		// a new start alone keeps the end
		apply({ type: "note.set", params: { note_id: "hook", at_us: 1_000_000 } });
		expect(note()).toMatchObject({ at_us: 1_000_000, end_us: 3_000_000 });
		apply({ type: "note.set", params: { note_id: "hook", end_us: null } });
		expect(note()?.end_us).toBeUndefined();
		expect("end_us" in (note() ?? {})).toBe(false);
		const back = parseDocument(serializeDocument(history.doc), { kinds });
		if (!back.ok) throw new Error(JSON.stringify(back.errors));
		expect(back.doc.notes).toEqual(history.doc.notes);
		history.undo();
		expect(note()?.end_us).toBe(3_000_000);
		apply({ type: "note.delete", params: { note_id: "hook" } });
		expect(note()).toBeUndefined();
		history.undo();
		history.undo();
		history.undo();
		expect(note()).toMatchObject({ at_us: 0, end_us: 1_500_000 });
	});

	test("a span ends after it starts and inside its reference", () => {
		const doc = ok(withReference(), hook(), "human");
		const code = (c: Command) => {
			const r = runner.apply(doc, c, { actor: "ai" });
			expect(r.ok).toBe(false);
			return r.ok ? "" : (r.errors[0]?.code ?? "");
		};
		const add = (params: Record<string, unknown>) =>
			code({
				type: "note.add",
				params: { text: "x", reference_id: "ref1", ...params },
			} as Command);
		expect(add({ at_us: 1_000_000, end_us: 1_000_000 })).toBe("bad_params");
		expect(add({ at_us: 1_000_000, end_us: 500_000 })).toBe("bad_params");
		expect(add({ at_us: 0, end_us: 3_000_001 })).toBe("bad_params");
		expect(add({ at_us: 0, end_us: 1.5 })).toBe("bad_params");
		const set = (params: Record<string, unknown>) =>
			code({
				type: "note.set",
				params: { note_id: "hook", ...params },
			} as Command);
		expect(set({ at_us: 2_000_000 })).toBe("bad_params");
		expect(set({ end_us: 3_500_000 })).toBe("bad_params");
		expect(set({ end_us: "3" })).toBe("bad_params");
		const check = (note: Record<string, unknown>) =>
			validateDocument(
				{
					...doc,
					notes: [
						{ id: "n", text: "t", author: "ai", status: "open", ...note },
					],
				},
				kinds,
			).map((e) => `${e.path} ${e.code}`);
		expect(check({ at_us: 1_000, end_us: 1_000 })).toEqual([
			"notes[0].end_us bad_value",
		]);
		expect(
			check({ at_us: 0, end_us: 4_000_000, reference_id: "ref1" }),
		).toEqual(["notes[0].end_us out_of_range"]);
		expect(check({ at_us: 0, end_us: -1 })).toEqual([
			"notes[0].end_us bad_time",
		]);
	});

	test("an anchored span on the timeline keeps its length when its anchor moves", () => {
		let doc = ok(
			reviewDocument(),
			{
				type: "note.add",
				params: {
					id: "s1",
					text: "이 줄이 길다",
					at_us: 3_000_000,
					end_us: 4_500_000,
					segment_id: "cap_l2",
				},
			},
			"human",
		);
		doc = ok(doc, {
			type: "segment.move",
			params: { segment_id: "cap_l2", at_us: 3_400_000 },
		});
		expect(doc.notes?.[0]).toMatchObject({
			at_us: 3_400_000,
			end_us: 4_900_000,
		});
	});

	test("spanCompare puts a reference span next to the same length of the timeline", () => {
		const doc = ok(
			withReference(),
			[
				hook(),
				{
					type: "note.add",
					params: {
						id: "cut",
						text: "편집점",
						at_us: 1_000_000,
						reference_id: "ref1",
					},
				},
				{
					type: "note.add",
					params: {
						id: "late",
						text: "구간 밖",
						at_us: 2_000_000,
						reference_id: "ref1",
					},
				},
				{
					type: "note.add",
					params: { id: "t1", text: "인트로 느림", at_us: 500_000 },
				},
			],
			"human",
		);
		const same = spanCompare(doc, "hook");
		if (!same.ok) throw new Error(same.message);
		expect(same.note.text).toBe("첫 문장이 질문이라 멈춘다");
		expect({
			...same.reference,
			notes: same.reference.notes.map((n) => n.id),
		}).toEqual({
			id: "ref1",
			start_us: 0,
			end_us: 1_500_000,
			notes: ["cut"],
		});
		expect(same.timeline.start_us).toBe(0);
		expect(same.timeline.end_us).toBe(1_500_000);
		expect(same.timeline.length_us).toBe(documentDuration(doc));
		expect(same.timeline.notes.map((n) => n.id)).toEqual(["t1"]);
		expect(same.timeline.segments.map((s) => s.id)).toEqual([
			"intro",
			"cap_l1",
		]);
		expect(same.timeline.lines.map((l) => [l.id, l.timing])).toEqual([
			["l1", "measured"],
		]);
		const later = spanCompare(doc, "hook", 3_000_000);
		if (!later.ok) throw new Error(later.message);
		expect([later.timeline.start_us, later.timeline.end_us]).toEqual([
			3_000_000, 4_500_000,
		]);
		expect(later.timeline.segments.map((s) => s.id)).toEqual(["cap_l2"]);
		expect(later.timeline.lines.map((l) => l.id)).toEqual(["l2"]);
		expect(later.timeline.notes).toEqual([]);
		expect(spanCompare(doc, "nope")).toMatchObject({
			ok: false,
			code: "not_found",
		});
		expect(spanCompare(doc, "cut")).toMatchObject({
			ok: false,
			code: "not_a_span",
		});
		expect(spanCompare(doc, "hook", -1)).toMatchObject({
			ok: false,
			code: "bad_params",
		});
	});
});

describe("the 소리 분리 of a reference (#904)", () => {
	const stems = {
		reference_id: "ref1",
		vocals_path: "media/stems/run_a/vocals.wav",
		background_path: "media/stems/run_a/background.wav",
		separated_with: "htdemucs, demucs 4.1.0, torch 2.15.0, cpu",
	};

	test("reference.set_stems writes the two files and the model on the reference, and undo takes them back", () => {
		const doc = withReference();
		const history = new History(runner, doc);
		const r = history.apply(
			[
				{ type: "reference.set_stems", params: stems },
				{
					type: "note.add",
					params: {
						text: "효과음 후보: 배경음 +20 dB",
						at_us: 1_200_000,
						reference_id: "ref1",
					},
				},
			],
			{ actor: "system", label: "소리 분리" },
		);
		expect(r.ok, JSON.stringify(r.ok ? [] : r.errors)).toBe(true);
		expect(validateDocument(history.doc, kinds)).toEqual([]);
		const ref = history.doc.assets.find((m) => m.id === "ref1");
		expect(ref?.props).toMatchObject({
			vocals_path: stems.vocals_path,
			background_path: stems.background_path,
			separated_with: stems.separated_with,
		});
		expect(history.doc.tracks).toEqual(doc.tracks);
		expect(history.entries.at(-1)?.commands).toEqual([
			"reference.set_stems",
			"note.add",
		]);
		history.undo();
		expect(history.doc.assets.find((m) => m.id === "ref1")?.props).toEqual(
			doc.assets.find((m) => m.id === "ref1")?.props,
		);
		expect(history.doc.notes).toEqual(doc.notes);
	});

	test("bad stems are rejected: not a reference, a path outside media/stems, the same file twice", () => {
		const doc = withReference();
		const code = (params: Record<string, unknown>) => {
			const r = runner.apply(
				doc,
				{ type: "reference.set_stems", params } as Command,
				{ actor: "system" },
			);
			return r.ok ? "ok" : (r.errors[0]?.code ?? "");
		};
		expect(code(stems)).toBe("ok");
		expect(code({ ...stems, reference_id: "txt_intro" })).toBe("bad_params");
		expect(code({ ...stems, reference_id: "gone" })).toBe("not_found");
		expect(code({ ...stems, vocals_path: "../outside.wav" })).not.toBe("ok");
		expect(code({ ...stems, vocals_path: "media/imported/x.wav" })).not.toBe(
			"ok",
		);
		expect(code({ ...stems, background_path: stems.vocals_path })).toBe(
			"bad_params",
		);
		const { separated_with: _gone, ...partial } = stems;
		expect(code(partial)).not.toBe("ok");
	});
});

test("renaming a project preserves a note on a compound's inner clock", () => {
	const inner = compoundDocument();
	const note = {
		id: "note-inner",
		text: "inner",
		at_us: 123,
		author: "human",
		status: "open",
		anchor: { segment_id: "inner-a", offset_us: 7 },
	} as const;
	const load = parseDocument(JSON.stringify({ ...inner, notes: [note] }), {
		kinds,
	});
	if (!load.ok) throw new Error(JSON.stringify(load.errors));
	const renamed = runner.apply(load.doc, {
		type: "document.set_name",
		params: { name: "renamed" },
	});
	expect(renamed.ok).toBe(true);
	expect(renamed.doc.notes).toEqual([note]);
	expect(renamed.changed_ids).toEqual([inner.id]);
	const add = runner.apply(load.doc, {
		type: "note.add",
		params: { text: "new", at_us: 123, segment_id: "inner-a" },
	});
	expect(add.errors[0]?.code).toBe("conflict");
});
