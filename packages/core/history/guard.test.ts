// The commit guard and a history kept on disk (#1376): a guard that throws leaves the history as it was, for every way
// a change is committed; saved entries come back with their snapshots shared and undo goes on over them.
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	deepFreeze,
	findSegment,
	hashDocument,
	type VideoDocument,
} from "../document/index.ts";
import {
	kinds,
	SHA,
	sampleDocument,
} from "../test/fixtures/sample-document.ts";
import { type CommitReason, History } from "./index.ts";
import { loadHistory, loadHistoryState, saveHistory } from "./saved.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const human = { actor: "human", label: "edit" } as const;
const move = (id: string, at: number): Command => ({
	type: "segment.move",
	params: { segment_id: id, at_us: at },
});
const at = (doc: VideoDocument, id: string) =>
	findSegment(doc, id)?.segment.at_us;

/** A history whose guard records what it was asked and refuses while `refuse` is set. */
function guarded() {
	const history = new History(runner, deepFreeze(sampleDocument()));
	const asked: CommitReason[] = [];
	const state = { refuse: false };
	history.setCommitGuard((_next, reason) => {
		asked.push(reason);
		if (state.refuse) throw new Error("the draft refused");
	});
	return { history, asked, state };
}

describe("history: the commit guard", () => {
	// #507, 6bb638e01 and 9a0c37b6f. The current history must never publish edits when its commit guard refuses the write.
	test("a refused transaction publishes no state or success regardless of the number of pending edits", () => {
		for (let n = 1; n <= 10; n++) {
			const { history, state } = guarded();
			const before = history.doc;
			const events: string[] = [];
			history.on("committed", (e) => events.push(e.reason));
			history.beginTransaction(human);
			for (let i = 0; i < n; i++) {
				expect(
					history.apply(move("seg_clip_b", 3_000_000 + i * 23_017), human).ok,
				).toBe(true);
			}
			state.refuse = true;
			expect(() => history.commitTransaction()).toThrow("the draft refused");
			expect(history.doc).toBe(before);
			expect(history.entries).toHaveLength(0);
			expect(events).toEqual([]);
			state.refuse = false;
			expect(history.apply(move("seg_clip_b", 4_000_000), human).ok).toBe(true);
			expect(events).toEqual(["commit"]);
		}
	});

	test("a refused edit leaves no entry and the document as it was; an allowed one is asked first", () => {
		const { history, asked, state } = guarded();
		const hash0 = hashDocument(history.doc);
		state.refuse = true;
		expect(() => history.apply(move("seg_clip_b", 5_000_000), human)).toThrow(
			"the draft refused",
		);
		expect(history.entries).toHaveLength(0);
		expect(hashDocument(history.doc)).toBe(hash0);
		state.refuse = false;
		history.apply(move("seg_clip_b", 5_000_000), human);
		expect(history.entries).toHaveLength(1);
		expect(asked).toEqual(["commit", "commit"]);
		// a dry run and a no-op are not asked
		history.apply(move("seg_clip_b", 6_000_000), { ...human, dryRun: true });
		history.apply(move("seg_clip_b", 5_000_000), human);
		expect(asked).toHaveLength(2);
	});

	test("a refused gesture commit cancels the gesture: no entry, the document back at its start, the history free", () => {
		const { history, state } = guarded();
		const hash0 = hashDocument(history.doc);
		history.begin(human);
		history.update(move("seg_clip_b", 5_000_000));
		state.refuse = true;
		expect(() => history.commit()).toThrow("the draft refused");
		expect(history.entries).toHaveLength(0);
		expect(hashDocument(history.doc)).toBe(hash0);
		expect(history.busy).toBe(false);
	});

	test("a transaction is asked once, at its outermost commit; refused, it goes back to where it began", () => {
		const { history, asked, state } = guarded();
		const hash0 = hashDocument(history.doc);
		history.beginTransaction(human);
		history.apply(move("seg_clip_b", 5_000_000), human);
		history.apply(move("seg_clip_b", 6_000_000), human);
		expect(asked).toEqual([]);
		state.refuse = true;
		expect(() => history.commitTransaction()).toThrow("the draft refused");
		expect(history.entries).toHaveLength(0);
		expect(hashDocument(history.doc)).toBe(hash0);
		expect(history.busy).toBe(false);
	});

	test("a refused undo or redo does not move the history", () => {
		const { history, asked, state } = guarded();
		history.apply(move("seg_clip_b", 5_000_000), human);
		const edited = hashDocument(history.doc);
		state.refuse = true;
		expect(() => history.undo()).toThrow("the draft refused");
		expect(history.entries).toHaveLength(1);
		expect(hashDocument(history.doc)).toBe(edited);
		state.refuse = false;
		history.undo();
		state.refuse = true;
		expect(() => history.redo()).toThrow("the draft refused");
		expect(history.redoEntries).toHaveLength(1);
		expect(asked).toEqual(["commit", "undo", "undo", "redo"]);
	});

	test("an undo of a group is asked once, with the state before the oldest entry of the group", () => {
		const { history } = guarded();
		const start = history.doc;
		const seen: VideoDocument[] = [];
		const turn = { actor: "ai", label: "turn", group: "g1" } as const;
		history.apply(move("seg_clip_b", 5_000_000), turn);
		history.apply(move("seg_clip_b", 6_000_000), turn);
		history.setCommitGuard((next) => seen.push(next));
		expect(history.undo()).toHaveLength(2);
		expect(seen).toEqual([start]);
	});
});

describe("history: kept on disk", () => {
	test("saved entries come back: same labels and states, shared snapshots, undo and redo go on, new ids do not clash", () => {
		const { history } = guarded();
		history.setCommitGuard(undefined);
		history.apply(move("seg_clip_b", 5_000_000), { ...human, label: "one" });
		history.apply(move("seg_clip_b", 6_000_000), { ...human, label: "two" });
		history.apply(move("seg_clip_b", 7_000_000), { ...human, label: "three" });
		history.undo();
		const text = saveHistory(history.entries, history.redoEntries);
		const saved = loadHistory(text);
		if (!saved) throw new Error("not a saved history");
		expect(saved.undo.map((e) => e.label)).toEqual(["one", "two"]);
		expect(saved.redo.map((e) => e.label)).toEqual(["three"]);
		// one snapshot between two entries is one object again
		expect(saved.undo[0]?.after).toBe(saved.undo[1]?.before as VideoDocument);
		expect(saved.undo[1]?.changes).toEqual({ seg_clip_b: "update" });
		// a node no entry changed is stored once
		expect(text.split('"seg_clip_a"').length - 1).toBe(1);

		const back = new History(runner, saved.undo.at(-1)?.after as VideoDocument);
		back.restore(saved.undo, saved.redo);
		expect(at(back.doc, "seg_clip_b")).toBe(6_000_000);
		back.redo();
		expect(at(back.doc, "seg_clip_b")).toBe(7_000_000);
		back.undo();
		back.undo();
		back.undo();
		expect(at(back.doc, "seg_clip_b")).toBe(at(sampleDocument(), "seg_clip_b"));
		back.redo();
		const r = back.apply(move("seg_clip_b", 8_000_000), human);
		const ids = [...back.entries].map((e) => e.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(r.ok).toBe(true);
	});

	test("text that is not a saved history is refused, not half read", () => {
		expect(loadHistory("not json")).toBeUndefined();
		expect(loadHistoryState("not json").error?.code).toBe("history_corrupt");
		expect(loadHistory('{"schema":"other"}')).toBeUndefined();
		const broken = JSON.parse(saveHistory([], []));
		broken.undo = [
			{
				id: "h_1",
				actor: "human",
				label: "x",
				commands: [],
				before: 0,
				after: 1,
			},
		];
		expect(loadHistory(JSON.stringify(broken))).toBeUndefined();
	});
});

describe("history: the size of a history kept on disk", () => {
	/** 2,000 조각 as `tracks` tracks, 100 edits of one 조각 each, the last two undone. */
	function edited(trackCount: number): History {
		const per = 2000 / trackCount;
		const asset = createAsset(kinds, {
			id: "asset_long",
			kind: "video",
			source: { root: "project", path: "media/long.mp4", sha256: SHA },
			props: { duration_us: 4_000_000_000, width: 1080, height: 1920 },
		});
		const tracks = Array.from({ length: trackCount }, (_, t) =>
			createTrack({
				id: `trk_${t}`,
				type: "visual",
				layer: t,
				segments: Array.from({ length: per }, (_, i) =>
					createSegment(kinds, {
						id: `seg_${t}_${i}`,
						kind: "video",
						asset_id: "asset_long",
						at_us: i * 1_000_000,
						duration_us: 1_000_000,
						source: { in_us: i * 1_000_000, out_us: (i + 1) * 1_000_000 },
					}),
				),
			}),
		);
		const history = new History(runner, {
			...createDocument({ name: "big" }),
			assets: [asset],
			tracks,
		});
		for (let i = 0; i < 100; i++)
			history.apply(
				{
					type: "segment.set_transform",
					params: {
						segment_id: `seg_${i % trackCount}_${i % per}`,
						props: { opacity: 0.5 + (i % 7) / 100 },
					},
				},
				human,
			);
		history.undo();
		history.undo();
		return history;
	}

	test("2,000 조각 in 10 tracks or in one, 100 edits: the file is about one document, and reads back the same", () => {
		for (const trackCount of [10, 1]) {
			const history = edited(trackCount);
			const text = saveHistory(history.entries, history.redoEntries);
			// measured 2026-11-17: 1.11x (10 tracks) and 1.10x (one track) the document's JSON; 2.8x before lists were
			// shared and a track's changed list was kept as a patch
			expect(text.length / JSON.stringify(history.doc).length).toBeLessThan(
				1.3,
			);
			const back = loadHistory(text);
			expect(back?.undo.map((e) => hashDocument(e.after))).toEqual(
				history.entries.map((e) => hashDocument(e.after)),
			);
			expect(back?.redo.map((e) => hashDocument(e.before))).toEqual(
				history.redoEntries.map((e) => hashDocument(e.before)),
			);
		}
	});
});
