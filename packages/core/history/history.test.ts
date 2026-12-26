import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	createAsset,
	deepFreeze,
	findAsset,
	findSegment,
	hashDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import {
	kinds,
	SHA,
	sampleDocument,
} from "../test/fixtures/sample-document.ts";
import { type CommittedEvent, History, HistoryError } from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const human = { actor: "human", label: "edit" } as const;

function setup(maxEntries?: number) {
	const doc = deepFreeze(sampleDocument());
	const history = new History(
		runner,
		doc,
		maxEntries === undefined ? {} : { maxEntries },
	);
	return { doc, history, hash0: hashDocument(doc) };
}

const move = (id: string, at: number): Command => ({
	type: "segment.move",
	params: { segment_id: id, at_us: at },
});
const volume = (id: string, v: number): Command => ({
	type: "segment.set_audio",
	params: { segment_id: id, props: { volume: v } },
});
const at = (doc: VideoDocument, id: string) =>
	findSegment(doc, id)?.segment.at_us;

describe("history: snapshots, undo and redo", () => {
	// covers(command): undo-redo
	test("apply -> undo returns the starting hash; undo -> redo returns the edited one; new edit clears redo", () => {
		const { history, hash0, doc } = setup();
		const r = history.apply(move("seg_clip_b", 5_000_000), human);
		expect(r.ok && r.entry?.changes).toEqual({ seg_clip_b: "update" });
		const hash1 = hashDocument(history.doc);
		expect(history.undo()).toHaveLength(1);
		expect(hashDocument(history.doc)).toBe(hash0);
		expect(history.doc).toBe(doc);
		history.redo();
		expect(hashDocument(history.doc)).toBe(hash1);
		history.undo();
		history.apply(volume("seg_voice", 0.5), human);
		expect(history.canRedo).toBe(false);
		expect(history.undo()).toHaveLength(1);
		expect(history.undo()).toEqual([]);
	});

	test("a rejected batch records nothing; dryRun records nothing", () => {
		const { history, doc } = setup();
		const bad = history.apply(
			[volume("seg_voice", 0.5), move("seg_clip_a", 1_000_000)],
			human,
		);
		expect(bad.ok).toBe(false);
		const dry = history.apply(move("seg_clip_b", 6_000_000), {
			...human,
			dryRun: true,
		});
		expect(dry.ok && at(dry.doc, "seg_clip_b")).toBe(6_000_000);
		expect(history.doc).toBe(doc);
		expect(history.entries).toHaveLength(0);
	});

	// The optional-style part of v1 Studio regression 157f085dd: editing one title field keeps the authored style and text.
	test("setting optional text styles preserves unrelated properties and a single undo restores the document", () => {
		for (const width of [1, 2, 4, 8]) {
			for (const color of ["#000000", "#AABBCC", "#F4C70F"]) {
				const { history, doc } = setup();
				const id = findSegment(doc, "seg_title")?.segment.asset_id;
				const original = doc.assets.find((a) => a.id === id);
				if (!original) throw new Error("missing title asset");
				const patch = { stroke_width: width, stroke_color: color };
				expect(
					history.apply(
						{
							type: "text.set_style",
							params: { segment_id: "seg_title", props: patch },
						},
						human,
					).ok,
				).toBe(true);
				expect(history.doc.assets.find((a) => a.id === id)?.props).toEqual({
					...original.props,
					...patch,
				});
				expect(history.undo()).toHaveLength(1);
				expect(history.doc).toBe(doc);
			}
		}
	});

	test("entries carry actor, label, group and command types; unchanged nodes are shared between snapshots", () => {
		const { history } = setup();
		const entry = history.apply(
			[move("seg_clip_b", 5_000_000), volume("seg_voice", 0.4)],
			{ actor: "ai", label: "AI: tidy", group: "turn_1" },
		).entry;
		expect(entry).toMatchObject({
			actor: "ai",
			label: "AI: tidy",
			group: "turn_1",
			commands: ["segment.move", "segment.set_audio"],
		});
		expect(entry?.after.tracks[1]).toBe(entry?.before.tracks[1] as never);
		expect(entry?.after.assets).toBe(entry?.before.assets as never);
	});
});

describe("history: gestures", () => {
	// covers(command): undo-drag-one-entry
	test("a drag of many updates is one entry and undo returns to before the drag", () => {
		const { history, hash0 } = setup();
		history.begin({ actor: "human", label: "Move clip" });
		for (let i = 1; i <= 30; i++)
			history.update(move("seg_clip_b", 4_000_000 + i * 100_000));
		// an invalid frame mid-drag is refused and the last good state stays
		expect(history.update(move("seg_clip_b", 1_000_000)).ok).toBe(false);
		expect(at(history.doc, "seg_clip_b")).toBe(7_000_000);
		expect(() => history.undo()).toThrow(HistoryError);
		const entry = history.commit();
		expect(history.entries).toHaveLength(1);
		expect(entry?.label).toBe("Move clip");
		history.undo();
		expect(hashDocument(history.doc)).toBe(hash0);
	});

	// V1 27af6e45f: a canceled timeline drag discards all provisional positions, including a final invalid one.
	test("canceling a drag restores the entire original timeline after every sequence of accepted and refused moves", () => {
		for (let mask = 0; mask < 16; mask++) {
			const { doc, history } = setup();
			history.begin(human);
			for (let step = 0; step < 4; step++) {
				const valid = (mask & (1 << step)) !== 0;
				const position = valid ? (3 + step) * 1_000_000 : -1 - step;
				expect(history.update(move("seg_clip_b", position)).ok).toBe(valid);
			}
			history.cancel();
			expect(history.doc).toBe(doc);
			expect(history.entries).toHaveLength(0);
		}
	});

	test("cancel (bail) leaves no entry and restores the document", () => {
		const { history, doc } = setup();
		history.begin({ actor: "human", label: "Trim" });
		history.update({
			type: "segment.trim",
			params: { segment_id: "seg_clip_a", edge: "end", to_us: 1_000_000 },
		});
		history.cancel();
		expect(history.doc).toBe(doc);
		expect(history.entries).toHaveLength(0);
	});

	// #1416, 79823d5fb. Exercise every sequence of commit/rollback for nested edits up to depth four.
	test("autosave sees only the last outer commit for every nested commit and rollback sequence", () => {
		for (let depth = 1; depth <= 4; depth++) {
			for (let decisions = 0; decisions < 2 ** depth; decisions++) {
				const { history, doc } = setup();
				for (let level = 0; level < depth; level++) {
					history.beginTransaction(human);
					expect(
						history.apply(move("seg_clip_b", (3 + level) * 1_000_000), human)
							.ok,
					).toBe(true);
					expect(history.committedDoc).toBe(doc);
				}
				let expectedAt = (depth + 2) * 1_000_000;
				for (let level = depth - 1; level >= 0; level--) {
					if ((decisions & (1 << level)) === 0) {
						history.rollbackTransaction();
						expectedAt = (level + 2) * 1_000_000;
					} else {
						history.commitTransaction();
					}
					expect(at(history.doc, "seg_clip_b")).toBe(expectedAt);
					expect(history.committedDoc).toBe(level === 0 ? history.doc : doc);
				}
			}
		}
	});

	test("committedDoc leaves out what an open gesture or transaction changed (what an autosave writes, #1416)", () => {
		const { history, doc } = setup();
		history.begin(human);
		history.update(move("seg_clip_b", 7_000_000));
		expect(at(history.doc, "seg_clip_b")).toBe(7_000_000);
		expect(history.committedDoc).toBe(doc);
		history.commit();
		expect(history.committedDoc).toBe(history.doc);
		const committed = history.doc;
		history.beginTransaction(human);
		history.apply(volume("seg_clip_a", 0.5), human);
		history.beginTransaction(human);
		history.apply(move("seg_clip_b", 8_000_000), human);
		expect(history.committedDoc).toBe(committed);
		history.commitTransaction();
		history.commitTransaction();
		expect(history.committedDoc).toBe(history.doc);
	});
});

describe("history: AI turns, transactions, amend, marks", () => {
	// covers(command): undo-ai-turn-one-entry
	test("an AI turn of several batches undoes and redoes as one entry", () => {
		const { history } = setup();
		history.apply(move("seg_clip_b", 4_500_000), human);
		const afterHuman = hashDocument(history.doc);
		const turn = {
			actor: "ai",
			label: "AI: polish",
			group: "turn_42",
		} as const;
		history.apply(volume("seg_voice", 0.6), turn);
		history.apply(
			{
				type: "text.set_content",
				params: { segment_id: "seg_title", text: "새 제목" },
			},
			turn,
		);
		history.apply(
			{ type: "track.add", params: { id: "trk_ai", type: "visual" } },
			turn,
		);
		const afterTurn = hashDocument(history.doc);
		expect(history.undo()).toHaveLength(3);
		expect(hashDocument(history.doc)).toBe(afterHuman);
		expect(history.redo().map((e) => e.group)).toEqual([
			"turn_42",
			"turn_42",
			"turn_42",
		]);
		expect(hashDocument(history.doc)).toBe(afterTurn);
		history.undo();
		history.undo();
		expect(history.canUndo).toBe(false);
	});

	test("nested transactions: inner rollback keeps the outer edits, outer commit is one entry", () => {
		const { history } = setup();
		history.beginTransaction({ actor: "ai", label: "AI: batch" });
		history.apply(volume("seg_voice", 0.5), human);
		history.beginTransaction({ actor: "ai", label: "inner" });
		history.apply(move("seg_clip_b", 6_000_000), human);
		history.rollbackTransaction();
		history.transact({ actor: "ai", label: "inner 2" }, (h) => {
			h.apply(volume("seg_clip_a", 0.2), human);
		});
		expect(history.entries).toHaveLength(0);
		const entry = history.commitTransaction();
		expect(history.entries).toHaveLength(1);
		expect(entry?.label).toBe("AI: batch");
		expect(entry?.commands).toEqual(["segment.set_audio", "segment.set_audio"]);
		expect(at(history.doc, "seg_clip_b")).toBe(2_000_000);
		expect(Object.keys(entry?.changes ?? {}).sort()).toEqual([
			"seg_clip_a",
			"seg_voice",
		]);
	});

	test("transact rolls back and rethrows when its function throws", () => {
		const { history, doc } = setup();
		expect(() =>
			history.transact(human, (h) => {
				h.apply(volume("seg_voice", 0.5), human);
				throw new Error("model gave up");
			}),
		).toThrow("model gave up");
		expect(history.doc).toBe(doc);
		expect(history.inTransaction).toBe(false);
		expect(history.entries).toHaveLength(0);
	});

	test("amend merges into the previous entry", () => {
		const { history, hash0 } = setup();
		history.apply(volume("seg_voice", 0.5), { ...human, label: "Volume" });
		history.apply(volume("seg_voice", 0.7), {
			...human,
			label: "Volume",
			amend: true,
		});
		expect(history.entries).toHaveLength(1);
		expect(history.entries[0]?.commands).toEqual([
			"segment.set_audio",
			"segment.set_audio",
		]);
		history.undo();
		expect(hashDocument(history.doc)).toBe(hash0);
		history.redo();
		expect(findSegment(history.doc, "seg_voice")?.segment.props.volume).toBe(
			0.7,
		);
	});

	test("squash to a mark makes one entry; bail to a mark drops the entries", () => {
		const { history, hash0 } = setup();
		const m = history.mark();
		history.apply(volume("seg_voice", 0.5), human);
		history.apply(move("seg_clip_b", 5_000_000), human);
		history.squashToMark(m, { actor: "human", label: "Two edits" });
		expect(history.entries.map((e) => e.label)).toEqual(["Two edits"]);
		const m2 = history.mark();
		history.apply(volume("seg_voice", 0.1), human);
		history.bailToMark(m2);
		expect(history.entries).toHaveLength(1);
		expect(history.canRedo).toBe(false);
		history.undo();
		expect(hashDocument(history.doc)).toBe(hash0);
	});

	test("maxEntries is off by default and keeps the newest entries when set", () => {
		const unlimited = setup().history;
		for (let i = 0; i < 60; i++)
			unlimited.apply(volume("seg_voice", (i % 10) / 10 + 0.05), human);
		expect(unlimited.entries).toHaveLength(60);
		const { history } = setup(3);
		for (let i = 0; i < 5; i++)
			history.apply(volume("seg_voice", i / 10 + 0.05), human);
		expect(history.entries).toHaveLength(3);
		while (history.undo().length > 0);
		expect(
			findSegment(history.doc, "seg_voice")?.segment.props.volume,
		).toBeCloseTo(0.15);
	});
});

describe("history: asynchronous results survive undo and redo", () => {
	const finished = () =>
		createAsset(kinds, {
			id: "asset_cut_done",
			kind: "video",
			source: { root: "project", path: "media/cut.mp4", sha256: SHA },
			props: {
				duration_us: 2_000_000,
				width: 1080,
				height: 1920,
				has_alpha: true,
			},
		});

	function withPendingCut() {
		const s = setup();
		s.history.apply(
			{
				type: "segment.add",
				params: {
					track_id: "trk_main",
					id: "seg_cut",
					asset: {
						id: "asset_cut_job",
						kind: "placeholder",
						provenance: {
							provider: "3d.blender-unity",
							recipe_hash: "e".repeat(64),
							job_id: "job_1",
						},
						props: { for_kind: "video" },
					},
					at_us: 4_000_000,
					duration_us: 2_000_000,
				},
			},
			{ actor: "ai", label: "AI: 3D cut", group: "turn_1" },
		);
		const afterInsert = s.history.doc;
		s.history.apply(move("seg_cut", 4_500_000), {
			actor: "human",
			label: "Move cut",
		});
		return { ...s, afterInsert };
	}

	test("a split placeholder preserves the authored clock in completed snapshots when the timing survives writeback", () => {
		const { history } = setup();
		const meta = { actor: "human", label: "pending" } as const;
		expect(
			history.apply(
				{
					type: "segment.add",
					params: {
						track_id: "trk_main",
						id: "pending",
						kind: "video",
						at_us: 4000000,
						duration_us: 2000000,
						source: { in_us: 0, out_us: 200000 },
						asset: {
							id: "pending-asset",
							kind: "placeholder",
							props: { for_kind: "video" },
							provenance: { provider: "test", recipe_hash: "e".repeat(64) },
						},
					},
				},
				meta,
			).ok,
		).toBe(true);
		expect(
			history.apply(
				{
					type: "segment.split",
					params: {
						segment_id: "pending",
						at_us: 4333333,
						new_id: "pending-right",
					},
				},
				meta,
			).ok,
		).toBe(true);
		const clock = findSegment(history.doc, "pending-right")?.segment
			.source_clock;
		expect(clock?.offset_us).toBe(333333);
		history.undo();
		const completed = history.writeBack("pending-asset", finished(), {
			duration_us: 1800000,
			source: { in_us: 100, out_us: 190000 },
		});
		expect(completed.skipped).toBe(0);
		history.redo();
		const right = findSegment(history.doc, "pending-right")?.segment;
		expect(right?.asset_id).toBe("asset_cut_done");
		expect(right?.source_clock).toEqual(clock);
	});

	test("the result lands in the current doc and in every past snapshot that holds the placeholder", () => {
		const { history, hash0 } = withPendingCut();
		const events: CommittedEvent[] = [];
		history.on("committed", (e) => events.push(e));
		const r = history.writeBack("asset_cut_job", finished());
		expect(r).toEqual({ updated: 2, skipped: 0 });
		expect(events.map((e) => e.reason)).toEqual(["write_back"]);
		expect(events[0]?.changed_ids).toEqual(
			expect.arrayContaining(["seg_cut", "asset_cut_done", "asset_cut_job"]),
		);
		expect(findSegment(history.doc, "seg_cut")?.segment).toMatchObject({
			kind: "video",
			asset_id: "asset_cut_done",
			at_us: 4_500_000,
		});
		expect(history.entries).toHaveLength(2);

		history.undo(); // undo the human move: the cut is still the finished one
		expect(findSegment(history.doc, "seg_cut")?.segment).toMatchObject({
			kind: "video",
			at_us: 4_000_000,
		});
		expect(findAsset(history.doc, "asset_cut_job")).toBeUndefined();
		expect(validateDocument(history.doc, kinds)).toEqual([]);
		history.undo(); // undo the insertion: nothing left
		expect(hashDocument(history.doc)).toBe(hash0);
		history.redo();
		history.redo();
		expect(findSegment(history.doc, "seg_cut")?.segment).toMatchObject({
			asset_id: "asset_cut_done",
			at_us: 4_500_000,
		});
		expect(
			history.entries.every(
				(e) => findAsset(e.after, "asset_cut_job") === undefined,
			),
		).toBe(true);
	});

	test("a snapshot where the person already replaced the placeholder is left alone", () => {
		const { history } = withPendingCut();
		history.apply(
			{
				type: "asset.replace",
				params: {
					segment_id: "seg_cut",
					asset: { ...finished(), id: "asset_mine" } as unknown as Json,
				},
			},
			{ actor: "human", label: "Use my clip" },
		);
		const current = history.doc;
		expect(history.writeBack("asset_cut_job", finished())).toEqual({
			updated: 2,
			skipped: 0,
		});
		expect(history.doc).toBe(current);
		history.undo();
		expect(findSegment(history.doc, "seg_cut")?.segment.asset_id).toBe(
			"asset_cut_done",
		);
	});

	test("an open gesture keeps working on the written-back base", () => {
		const { history } = withPendingCut();
		history.begin({ actor: "human", label: "Drag" });
		history.update(move("seg_cut", 5_000_000));
		history.writeBack("asset_cut_job", finished());
		history.update(move("seg_cut", 5_500_000));
		history.commit();
		expect(findSegment(history.doc, "seg_cut")?.segment).toMatchObject({
			asset_id: "asset_cut_done",
			at_us: 5_500_000,
		});
	});
});

describe("history: autosave hook", () => {
	test("committed fires on commit, amend, undo, redo; gesture updates fire updated only", () => {
		const { history } = setup();
		const committed: string[] = [];
		let updated = 0;
		const off = history.on("committed", (e) => committed.push(e.reason));
		history.on("updated", () => updated++);
		history.begin(human);
		history.update(move("seg_clip_b", 4_100_000));
		history.update(move("seg_clip_b", 4_200_000));
		expect(committed).toEqual([]);
		history.commit();
		history.apply(volume("seg_voice", 0.5), human);
		history.apply(volume("seg_voice", 0.6), { ...human, amend: true });
		history.undo();
		history.redo();
		expect(committed).toEqual(["commit", "commit", "amend", "undo", "redo"]);
		expect(updated).toBe(2);
		off();
		history.undo();
		expect(committed).toHaveLength(5);
	});
});

test("bailing restores both stacks across undo, redo, amendment and bounded eviction", () => {
	const rename = (name: string): Command => ({
		type: "document.set_name",
		params: { name },
	});
	for (const cap of [1, 3]) {
		const { history } = setup(cap);
		history.apply(rename("a"), human);
		history.apply(rename("b"), human);
		history.undo();
		const mark = history.mark();
		const expected = history.doc;
		const undo = [...history.entries],
			redo = [...history.redoEntries];
		history.redo();
		history.apply(rename("branch"), { ...human, amend: true });
		history.apply(rename("c"), human);
		history.apply(rename("d"), human);
		history.bailToMark(mark);
		expect(history.doc).toBe(expected);
		expect(history.entries).toEqual(undo);
		expect(history.redoEntries).toEqual(redo);
		history.redo();
		expect(history.doc.name).toBe("b");
	}
});

test("an open gesture cannot be committed by closing its surrounding transaction", () => {
	const { history, doc } = setup();
	history.beginTransaction(human);
	history.begin(human);
	history.update(volume("seg_voice", 0.4));
	expect(() => history.commitTransaction()).toThrow(HistoryError);
	expect(history.entries).toHaveLength(0);
	expect(history.inTransaction).toBe(true);
	history.cancel();
	history.commitTransaction();
	expect(history.doc).toBe(doc);
	expect(history.busy).toBe(false);
	expect(() =>
		history.transact(human, (h) => {
			h.begin(human);
			h.update(volume("seg_voice", 0.5));
		}),
	).toThrow(HistoryError);
	expect(history.busy).toBe(false);
	expect(history.doc).toBe(doc);
});

test("a divergent squash refuses without consuming the mark needed to bail", () => {
	const { history } = setup();
	history.apply(move("seg_clip_b", 5000000), human);
	const saved = history.doc;
	const mark = history.mark();
	history.undo();
	history.apply(volume("seg_voice", 0.3), human);
	expect(() => history.squashToMark(mark)).toThrow(HistoryError);
	history.bailToMark(mark);
	expect(history.doc).toBe(saved);
	expect(history.entries.at(-1)?.after).toBe(saved);
});

test("only the owner closes a scoped transaction; refused releases never reach the guard", () => {
	for (const release of ["commitTransaction", "rollbackTransaction"] as const) {
		const { history, doc } = setup();
		const events: string[] = [];
		history.setCommitGuard((_doc, reason) => events.push(`guard-${reason}`));
		history.on("committed", (e) => events.push(e.reason));
		const refusing = (h: History) => {
			h.apply(volume("seg_voice", 0.3), human);
			h[release]();
		};
		expect(() => history.transact(human, refusing)).toThrow(/transact owns/);
		expect(history.doc).toBe(doc);
		expect(history.busy).toBe(false);
		expect(history.entries).toHaveLength(0);
		expect(history.redoEntries).toHaveLength(0);
		expect(events).toEqual([]);

		history.transact(human, (outer) => {
			outer.apply(move("seg_clip_b", 5000000), human);
			const before = outer.doc;
			expect(() => outer.transact(human, refusing)).toThrow(/transact owns/);
			expect(outer.doc).toBe(before);
			expect(outer.inTransaction).toBe(true);
			expect(events).toEqual([]);
			outer.beginTransaction(human);
			outer.apply(volume("seg_voice", 0.7), human);
			outer.commitTransaction();
		});
		expect(events).toEqual(["guard-commit", "commit"]);
		expect(history.entries).toHaveLength(1);
		expect(history.entries[0]?.commands).toEqual([
			"segment.move",
			"segment.set_audio",
		]);
		history.undo();
		expect(history.doc).toBe(doc);
	}
});
