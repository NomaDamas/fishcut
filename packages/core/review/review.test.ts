import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	createDocument,
	findSegment,
	hashDocument,
	type VideoDocument,
} from "../document/index.ts";
import {
	type FakeReviewerMode,
	fakeReview,
} from "../test/fixtures/fake-reviewer.ts";
import {
	reviewDocument,
	SEEDED_DEFECT_COMMANDS,
} from "../test/fixtures/review-document.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import {
	MAX_REVIEW_ROUNDS,
	type ReviewTarget,
	reviewRows,
	rowSeekUs,
	runReviewLoop,
} from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

function ok(doc: VideoDocument, input: Command[]): VideoDocument {
	const r = runner.apply(doc, input, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

/** The review document with two seeded defects and a person's note on the first one. */
function seeded(): VideoDocument {
	return ok(reviewDocument(), [
		...SEEDED_DEFECT_COMMANDS,
		{
			type: "note.add",
			params: {
				id: "note_typo",
				text: "자막 오타",
				at_us: 1_500_000,
				segment_id: "cap_l1",
			},
		},
	]);
}

/** A target over a CommandRunner, like the daemon's atomic apply: a rejected batch keeps the document. */
function memoryTarget(start: VideoDocument): ReviewTarget & {
	doc: VideoDocument;
	entries: string[];
} {
	const t = {
		doc: start,
		entries: [] as string[],
		async read() {
			return t.doc;
		},
		async dryRun(commands: readonly Command[]) {
			return runner.dryRun(t.doc, commands, { actor: "ai" });
		},
		async apply(commands: readonly Command[], label: string) {
			const r = runner.apply(t.doc, commands, { actor: "ai" });
			if (!r.ok) return r;
			t.doc = r.doc;
			const entry_id = `e${t.entries.length + 1}`;
			t.entries.push(`${entry_id} ${label}`);
			return { ...r, entry_id };
		},
	};
	return t;
}

const reviewer = (mode: FakeReviewerMode = "fix") => ({
	review: async (input: Parameters<typeof fakeReview>[0]) =>
		fakeReview(input, mode),
});

describe("review list (#766)", () => {
	// covers(command): review-list
	test("rows follow the script with the line time, the bound segments and their notes", () => {
		const rows = reviewRows(seeded());
		expect(rows.map((r) => [r.index, r.line_id, r.text])).toEqual([
			[1, "l1", "안녕하새요 여러분"],
			[2, "l2", "오늘은 편집"],
		]);
		expect(rows[0]).toMatchObject({
			span: { start_us: 1_000_000, end_us: 2_800_000, timing: "measured" },
			segments: [
				{
					id: "cap_l1",
					track_id: "trk_cap",
					label: "안녕하새요 여러분",
					timing: "measured",
				},
			],
			flags: [],
			note_ids: ["note_typo"],
		});
		expect(rows.map(rowSeekUs)).toEqual([1_000_000, 3_000_000]);
	});

	test("rows say when a line has no time, only planned times, a changed text, or no segment", () => {
		let doc = createDocument({ name: "flags" });
		doc = ok(doc, [
			{
				type: "script.set",
				params: { lines: [{ id: "a", text: "시각 없음" }] },
			},
		]);
		expect(reviewRows(doc)[0]?.flags).toEqual(["no_time", "no_segment"]);
		expect(rowSeekUs(reviewRows(doc)[0] as never)).toBeUndefined();

		// the first line's text changes after alignment: one word keeps its time, the new word has none
		const changed = ok(reviewDocument(), [
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "안녕하새요 모두" },
						{ id: "l2", text: "오늘은 편집" },
					],
				},
			},
		]);
		expect(reviewRows(changed)[0]?.flags).toContain("partial_alignment");

		// a caption bound to a line before alignment: planned time only
		let planned = ok(createDocument({ name: "p" }), [
			{
				type: "script.set",
				params: { lines: [{ id: "p1", text: "계획 시각" }] },
			},
			{ type: "track.add", params: { id: "t", type: "visual" } },
			{
				type: "segment.add",
				params: {
					track_id: "t",
					id: "c1",
					asset: { id: "a1", kind: "text", props: { text: "계획" } },
					at_us: 0,
					duration_us: 1_000_000,
				},
			},
			{
				type: "segment.add",
				params: {
					track_id: "t",
					id: "c2",
					asset: { id: "a2", kind: "text", props: { text: "시각" } },
					at_us: 1_000_000,
					duration_us: 1_000_000,
				},
			},
			{
				type: "segment.set_anchors",
				params: {
					segment_id: "c1",
					start: { word_id: "p1.w1", edge: "start" },
				},
			},
			{
				type: "segment.set_anchors",
				params: {
					segment_id: "c2",
					start: { word_id: "p1.w2", edge: "start" },
				},
			},
		]);
		expect(reviewRows(planned)[0]).toMatchObject({
			span: { start_us: 0, end_us: 2_000_000, timing: "estimated" },
			flags: ["estimated", "many_segments"],
		});
		// the words get aligned, then a new segment is bound to the line without a new alignment: it keeps a
		// planned time while the line is measured (stale)
		planned = ok(planned, [
			{
				type: "script.set_word_times",
				params: {
					times: [
						{ word_id: "p1.w1", start_us: 100_000, end_us: 500_000 },
						{ word_id: "p1.w2", start_us: 1_200_000, end_us: 1_500_000 },
					],
				},
			},
			{ type: "track.add", params: { id: "t2", type: "visual" } },
			{
				type: "segment.add",
				params: {
					track_id: "t2",
					id: "c3",
					asset: { id: "a3", kind: "text", props: { text: "늦게" } },
					at_us: 2_000_000,
					duration_us: 500_000,
				},
			},
			{
				type: "segment.set_anchors",
				params: {
					segment_id: "c3",
					start: { word_id: "p1.w1", edge: "start" },
				},
			},
		]);
		expect(findSegment(planned, "c3")?.segment.timing).toBe("estimated");
		expect(reviewRows(planned)[0]?.flags).toContain("stale_segment");
	});
});

describe("review loop (#778)", () => {
	test("a seeded-defect draft is fixed in at most 3 rounds and the notes are resolved with the fixing entry", async () => {
		const target = memoryTarget(seeded());
		const report = await runReviewLoop({
			reviewer: reviewer(),
			target,
			apply: true,
		});
		expect(report.stop_reason).toBe("fixed");
		expect(report.rounds.length).toBeLessThanOrEqual(MAX_REVIEW_ROUNDS);
		expect(report.rounds.map((r) => r.summary)).toEqual([
			"cap_l1: typo 안녕하새요",
			"cap_l2: opacity 0",
			"no defect left",
		]);
		expect(report.applied).toBe(true);
		const doc = target.doc;
		const text = doc.assets.find((a) => a.id === "txt_l1")?.props.text;
		expect(text).toBe("안녕하세요 여러분");
		expect(findSegment(doc, "cap_l2")?.segment.props.opacity).toBe(1);
		expect(doc.notes?.[0]).toMatchObject({
			id: "note_typo",
			status: "resolved",
			resolution: { by: "ai", entry_id: "e1" },
		});
		expect(target.entries).toEqual([
			"e1 검토 루프 1회차",
			"e2 검토 루프 1회차 노트 해결",
			"e3 검토 루프 2회차",
		]);
		expect(report.document_hash_after).toBe(hashDocument(doc));
		expect(report.document_hash_before).not.toBe(report.document_hash_after);
	});

	test("a rejected batch stops with error and leaves the document as the round before left it", async () => {
		const target = memoryTarget(seeded());
		const report = await runReviewLoop({
			reviewer: reviewer("reject-round-2"),
			target,
			apply: true,
		});
		expect(report.stop_reason).toBe("error");
		expect(report.rounds).toHaveLength(2);
		expect(report.rounds[1]?.dry_run?.ok).toBe(false);
		expect(report.rounds[1]?.applied).toBeUndefined();
		const afterRound1 = report.rounds[0]?.applied;
		expect(afterRound1?.entry_id).toBe("e1");
		// round 2 changed nothing: the hash is the one after round 1's two entries
		expect(target.entries).toHaveLength(2);
		expect(report.document_hash_after).toBe(hashDocument(target.doc));
		expect(report.message).toMatch(/rejected, nothing applied/);
	});

	test("a batch that fails only when applied leaves the document unchanged too", async () => {
		const start = seeded();
		const target = memoryTarget(start);
		target.apply = async () => ({
			ok: false,
			changed_ids: [],
			errors: [
				{ index: -1, type: "", path: "", code: "conflict", message: "stale" },
			],
		});
		const report = await runReviewLoop({
			reviewer: reviewer(),
			target,
			apply: true,
		});
		expect(report.stop_reason).toBe("error");
		expect(report.document_hash_after).toBe(hashDocument(start));
		expect(report.document_hash_before).toBe(report.document_hash_after);
	});

	test("without apply the loop checks the first proposal and changes nothing", async () => {
		const start = seeded();
		const target = memoryTarget(start);
		const report = await runReviewLoop({
			reviewer: reviewer(),
			target,
			apply: false,
		});
		expect(report.stop_reason).toBe("dry_run");
		expect(report.rounds[0]?.dry_run).toMatchObject({
			ok: true,
			changed_ids: expect.arrayContaining(["txt_l1", "note_typo"]),
		});
		expect(target.doc).toBe(start);
		expect(report.applied).toBe(false);
	});

	test("the round limit, a silent reviewer and a failing reviewer each have their own stop reason", async () => {
		const limit = await runReviewLoop({
			reviewer: reviewer("never-done"),
			target: memoryTarget(seeded()),
			apply: true,
			maxRounds: 10,
		});
		expect(limit.stop_reason).toBe("round_limit");
		expect(limit.rounds).toHaveLength(MAX_REVIEW_ROUNDS);

		const silent = await runReviewLoop({
			reviewer: reviewer("silent"),
			target: memoryTarget(seeded()),
			apply: true,
		});
		expect(silent.stop_reason).toBe("no_change");
		expect(silent.rounds).toHaveLength(1);

		const broken = await runReviewLoop({
			reviewer: {
				review: async () => ({ commands: "not a list" }) as never,
			},
			target: memoryTarget(seeded()),
			apply: true,
		});
		expect(broken.stop_reason).toBe("error");
		expect(broken.message).toMatch(/commands/);
		expect(broken.document_hash_after).toBe(broken.document_hash_before);
	});
});
