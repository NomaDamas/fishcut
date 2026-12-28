// One undo history for CapCut draft edits (#1370): every `./fishcut capcut` edit goes into the daemon's history of the
// draft (a draft project under the data folder), `capcut undo|redo` moves that history and writes the draft again,
// and a draft changed outside Fishcut starts a new history instead of being overwritten from an old one. All values
// plainly fake; the daemon is a throwaway one (capcut-edit-env.ts, under /tmp, which on macOS is a link to
// /private/tmp: the daemon names project folders by their real path, and these tests run over that link on purpose).
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entriesOf, segmentOfEntry } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { DraftHistory } from "../src/capcut-edit/history.ts";
import { run } from "../src/cli.ts";

const EDIT_DATA_DIR = process.env.FISHCUT_DATA_DIR as string; // set by capcut-edit-env.ts
// Each edit reads, backs up, writes and reads back a draft, and checks with lsof that CapCut does not have it open:
// about a second each. The tests that make several edits get this limit instead of bun's 5 s.
const SLOW = 60_000;
const temp = mkdtempSync(join(tmpdir(), "capcut-history-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const mediaDir = join(temp, "media");
mkdirSync(mediaDir);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(mediaDir, f), `fake bytes of ${f}`);
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", mediaDir), "utf8");
}
const STICKER = "5EED0010-0000-4000-8000-000000000004";

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(args, {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}
const capcut = (args: string[]) => cli(["capcut", ...args]);
let n = 0;
/** A fresh fishcut-test-* copy of the synthetic draft (edited in place without flags). */
const fresh = (label: string): string => {
	const d = join(temp, "drafts", `fishcut-test-${label}-${n++}`);
	cpSync(join(src, "synthetic-basic"), d, { recursive: true });
	return d;
};
interface Shown {
	tracks: {
		id: string;
		segments: { id: string; kind: string; at_us: number; text?: string }[];
	}[];
}
const show = async (d: string): Promise<Shown> =>
	JSON.parse((await capcut(["show", d, "--json"])).out) as Shown;
const texts = async (d: string): Promise<string[]> =>
	(await show(d)).tracks
		.flatMap((t) => t.segments)
		.map((s) => s.text)
		.filter((x): x is string => x !== undefined)
		.sort();
const addText = (d: string, text: string, at: string, extra: string[] = []) =>
	capcut([
		"text",
		"add",
		d,
		"--text",
		text,
		"--at",
		at,
		"--duration",
		"1s",
		...extra,
		"--json",
	]);
// biome-ignore lint/suspicious/noExplicitAny: the test reads whatever CapCut's JSON holds
type Obj = Record<string, any>;
/** The timeline files of a draft: the root mirror and the main timeline's copy. */
const timelines = (d: string): string[] => {
	const tl = JSON.parse(
		readFileSync(join(d, "Timelines/project.json"), "utf8"),
	) as { main_timeline_id: string };
	return [
		join(d, "draft_info.json"),
		join(d, "Timelines", tl.main_timeline_id, "draft_info.json"),
	];
};
const info = (d: string): Obj =>
	JSON.parse(readFileSync(join(d, "draft_info.json"), "utf8")) as Obj;
const segmentsOf = (d: string): Obj[] =>
	(info(d).tracks as Obj[]).flatMap((t) => t.segments as Obj[]);
const textEntryOf = (d: string, words: string): Obj =>
	entriesOf(info(d), "texts").find((m) =>
		(m.content as string).includes(words),
	) as Obj;
const segmentOfText = (d: string, words: string): Obj =>
	segmentOfEntry(info(d), textEntryOf(d, words).id) as Obj;

describe("history [feature: text-basic]", () => {
	test(
		"edits go into the daemon's history of the draft; undo and redo write the draft again",
		async () => {
			const d = fresh("history");
			const before = await texts(d);
			const first = await addText(d, "Fake one", "0s");
			expect(first.code).toBe(0);
			const r1 = JSON.parse(first.out) as {
				mode: string;
				warnings: string[];
				history: { project: string; started: boolean };
			};
			expect(r1.mode).toBe("in-place");
			expect(r1.history.started).toBe(true);
			expect(r1.history.project.startsWith(EDIT_DATA_DIR)).toBe(true);
			// a new 조각 of a draft is all CapCut fields: nothing goes to fishcut.json
			expect(r1.warnings.join("\n")).not.toContain("fishcut.json");
			const second = JSON.parse((await addText(d, "Fake two", "2s")).out) as {
				history: { project: string; started: boolean };
			};
			expect(second.history).toEqual({
				project: r1.history.project,
				started: false,
			});
			expect(await texts(d)).toEqual(
				[...before, "Fake one", "Fake two"].sort(),
			);

			// the history is the daemon's: the project shows both entries
			const shown = await cli([
				"--data-dir",
				EDIT_DATA_DIR,
				"show",
				"--project",
				r1.history.project,
				"--json",
			]);
			const project = JSON.parse(shown.out) as {
				project: { undo: { label: string }[] };
			};
			expect(project.project.undo.map((e) => e.label)).toEqual([
				"capcut text add",
				"capcut text add",
			]);

			const undo = await capcut(["undo", d, "--json"]);
			expect(undo.code).toBe(0);
			expect(JSON.parse(undo.out)).toMatchObject({
				moved: ["capcut text add"],
				verified: true,
			});
			expect(await texts(d)).toEqual([...before, "Fake one"].sort());
			const redo = await capcut(["redo", d, "--json"]);
			expect(redo.code).toBe(0);
			expect(JSON.parse(redo.out)).toMatchObject({
				moved: ["capcut text add"],
				verified: true,
			});
			expect(await texts(d)).toEqual(
				[...before, "Fake one", "Fake two"].sort(),
			);
		},
		SLOW,
	);

	// 291af5036: a new CLI edit after CapCut changes a draft starts fresh history without losing that outside edit.
	test.each([1, 2, 3])(
		"a new edit after an external save preserves each changed draft, and its undo ends at that save (%i edits before it)",
		async (previousEdits) => {
			const draft = fresh("external-history");
			for (let i = 0; i < previousEdits; i++)
				expect((await addText(draft, `First ${i}`, `${i}s`)).code).toBe(0);
			for (const path of timelines(draft)) {
				const saved = JSON.parse(readFileSync(path, "utf8"));
				const title = entriesOf(saved, "texts").find((entry) =>
					String(entry.content).includes("First 0"),
				);
				if (!title) throw new Error("missing first title");
				title.content = String(title.content).replace("First 0", "Outside");
				writeFileSync(path, JSON.stringify(saved));
			}
			const end = await texts(draft);
			expect(end).toContain("Outside");
			const latest = await addText(draft, "Latest", "4s");
			expect(latest.code, latest.err).toBe(0);
			expect(JSON.parse(latest.out).history.started).toBe(true);
			expect((await capcut(["undo", draft, "--json"])).code).toBe(0);
			expect(await texts(draft)).toEqual(end);
			const older = await capcut(["undo", draft, "--json"]);
			expect(JSON.parse(older.out)).toMatchObject({
				changed: false,
				moved: [],
			});
			expect(await texts(draft)).toEqual(end);
		},
		SLOW,
	);

	test(
		"undo's changes are what changed: no update whose before and after are the same (#1807), a real update still shows",
		async () => {
			type Change = {
				node: string;
				id: string;
				change: string;
				before?: unknown;
				after?: unknown;
			};
			const changesOf = async (args: string[]): Promise<Change[]> => {
				const r = await capcut([...args, "--json"]);
				expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" });
				return (JSON.parse(r.out) as { changes: Change[] }).changes;
			};
			const same = (c: Change) =>
				JSON.stringify(c.before) === JSON.stringify(c.after);
			const d = fresh("noop");
			expect((await addText(d, "Fake one", "0s")).code).toBe(0);
			const seg = segmentOfText(d, "Fake one").id as string;
			const move = await changesOf([
				"segment",
				"move",
				d,
				"--segment",
				seg,
				"--at",
				"2s",
			]);
			expect(move.map((c) => [c.node, c.id, c.change])).toEqual([
				["segment", seg, "update"],
			]);
			// undo of the move: that one 조각 back at 0 s; the draft's other 조각 are not listed
			const undoMove = await changesOf(["undo", d]);
			expect(undoMove.map((c) => [c.node, c.id, c.change])).toEqual([
				["segment", seg, "update"],
			]);
			expect(undoMove.filter(same)).toEqual([]);
			expect(undoMove[0]).toMatchObject({
				before: { at_us: 2_000_000 },
				after: { at_us: 0 },
			});
			// undo of the add: the 조각 (and the track the add made) go, nothing else
			const undoAdd = await changesOf(["undo", d]);
			expect(undoAdd.filter((c) => c.change !== "remove")).toEqual([]);
			expect(undoAdd.some((c) => c.node === "segment" && c.id === seg)).toBe(
				true,
			);
			// redo lists the add again, without the rest of the draft
			const redo = await changesOf(["redo", d]);
			expect(redo.filter((c) => c.change !== "add")).toEqual([]);
			expect(redo.some((c) => c.node === "segment" && c.id === seg)).toBe(true);
		},
		SLOW,
	);

	test(
		"a draft CapCut changed is not overwritten from the old history: undo is refused, the next edit starts a new one and keeps the change",
		async () => {
			const d = fresh("outside");
			expect((await addText(d, "Fake mine", "0s")).code).toBe(0);
			// what CapCut does when it saves: a 조각 moves (the sticker from 1 s to 4 s) in both timeline files
			for (const f of timelines(d)) {
				const j = JSON.parse(readFileSync(f, "utf8")) as Obj;
				for (const t of j.tracks as Obj[])
					for (const s of t.segments as Obj[])
						if (s.id === STICKER) s.target_timerange.start = 4_000_000;
				writeFileSync(f, JSON.stringify(j));
			}
			const undo = await capcut(["undo", d]);
			expect(undo.code).toBe(1);
			expect(undo.err).toContain("changed after Fishcut last wrote it");
			const next = JSON.parse((await addText(d, "Fake after", "2s")).out) as {
				history: { started: boolean };
			};
			expect(next.history.started).toBe(true);
			const all = await texts(d);
			expect(all).toContain("Fake mine");
			expect(all).toContain("Fake after");
			// CapCut's change is still there
			expect(
				segmentsOf(d).find((s) => s.id === STICKER)?.target_timerange.start,
			).toBe(4_000_000);
		},
		SLOW,
	);

	test(
		"a dry run records nothing; undo of a draft without a history is refused; undo --dry-run is refused and writes nothing",
		async () => {
			const d = fresh("dry");
			const dry = await addText(d, "Fake dry", "0s", ["--dry-run"]);
			expect(dry.code).toBe(0);
			expect(JSON.parse(dry.out).history).toBeUndefined();
			const none = await capcut(["undo", d]);
			expect(none.code).toBe(1);
			expect(none.err).toContain("no Fishcut edit history");
			expect((await addText(d, "Fake kept", "0s")).code).toBe(0);
			const bytes = readFileSync(join(d, "draft_info.json"), "utf8");
			const dryUndo = await capcut(["undo", d, "--dry-run"]);
			expect(dryUndo.code).toBe(1);
			expect(dryUndo.err).toContain("no --dry-run");
			expect(readFileSync(join(d, "draft_info.json"), "utf8")).toBe(bytes);
			expect(await texts(d)).toContain("Fake kept");
		},
		SLOW,
	);

	test(
		"a write CapCut refuses (.locked) leaves no entry: redo afterwards writes nothing",
		async () => {
			const d = fresh("locked");
			expect((await addText(d, "Fake one", "0s")).code).toBe(0);
			writeFileSync(join(d, ".locked"), "");
			const refused = await addText(d, "Fake refused", "2s");
			expect(refused.code).toBe(1);
			expect(refused.out).toContain(".locked"); // --json: the error is the JSON line
			rmSync(join(d, ".locked"));
			const redo = await capcut(["redo", d, "--json"]);
			expect(redo.code).toBe(0);
			expect(JSON.parse(redo.out)).toMatchObject({ moved: [], changed: false });
			expect(await texts(d)).not.toContain("Fake refused");
			// the good edit is still the one to undo
			expect(
				JSON.parse((await capcut(["undo", d, "--json"])).out),
			).toMatchObject({ moved: ["capcut text add"] });
		},
		SLOW,
	);

	test(
		"a refused --out over an existing draft leaves that draft and its history as they were",
		async () => {
			const kept = fresh("kept");
			expect((await addText(kept, "Fake kept", "0s")).code).toBe(0);
			const other = fresh("other");
			const r = await addText(other, "Fake other", "0s", ["--out", kept]);
			expect(r.code).toBe(1);
			expect(r.out).toContain("exists");
			const undo = await capcut(["undo", kept, "--json"]);
			expect(undo.code).toBe(0);
			expect(JSON.parse(undo.out)).toMatchObject({
				moved: ["capcut text add"],
			});
		},
		SLOW,
	);

	test(
		"two undos in the same second both write (the second backup gets its own name, in the draft's project)",
		async () => {
			const d = fresh("twice");
			expect((await addText(d, "Fake one", "0s")).code).toBe(0);
			expect((await addText(d, "Fake two", "2s")).code).toBe(0);
			const a = await capcut(["undo", d]);
			const b = await capcut(["undo", d]);
			expect(a.code).toBe(0);
			expect(b.code).toBe(0);
			expect(await texts(d)).not.toContain("Fake one");
			const name = d.split("/").at(-1) as string;
			const backups = readdirSync(
				join(DraftHistory.dirOf(EDIT_DATA_DIR, d), "backups"),
			).filter((x) => x.startsWith(`${name}.fishcut-backup-`));
			expect(backups.length).toBe(4);
			expect(
				readdirSync(join(d, "..")).filter((x) =>
					x.startsWith(`${name}.fishcut-backup-`),
				),
			).toEqual([]);
		},
		SLOW,
	);

	test(
		"one edit of a draft at a time: a live lock refuses, a lock whose process is gone is taken over",
		async () => {
			const d = fresh("lock");
			expect((await addText(d, "Fake one", "0s")).code).toBe(0);
			const dir = DraftHistory.dirOf(EDIT_DATA_DIR, d);
			const sleeper = spawn("sleep", ["30"]);
			try {
				writeFileSync(join(dir, "edit.lock"), `${sleeper.pid}\n`);
				const busy = await addText(d, "Fake two", "2s");
				expect(busy.code).toBe(1);
				expect(busy.out).toContain("another Fishcut process is writing");
			} finally {
				sleeper.kill();
			}
			await new Promise((r) => sleeper.once("exit", r));
			const ok = await addText(d, "Fake two", "2s");
			expect(ok.code).toBe(0);
			expect(existsSync(join(dir, "edit.lock"))).toBe(false);
		},
		SLOW,
	);
});

describe("history: new 조각 keep their CapCut fields [feature: text-basic]", () => {
	test(
		"a new text's track_render_index is fixed when it is made: later writes keep it and new texts do not share one",
		async () => {
			const d = fresh("tri");
			expect((await addText(d, "Fake A", "0s")).code).toBe(0);
			const a1 = JSON.stringify(segmentOfText(d, "Fake A"));
			expect((await addText(d, "Fake B", "2s")).code).toBe(0);
			expect((await addText(d, "Fake C", "4s")).code).toBe(0);
			const tri = ["Fake A", "Fake B", "Fake C"].map(
				(w) => segmentOfText(d, w).track_render_index as number,
			);
			expect(new Set(tri).size).toBe(3);
			// an unrelated edit does not touch the new 조각 either
			const b = segmentOfText(d, "Fake B");
			const style = await capcut([
				"text",
				"style",
				d,
				"--segment",
				b.id,
				"--size",
				"20",
			]);
			expect(style.code).toBe(0);
			expect(JSON.stringify(segmentOfText(d, "Fake A"))).toBe(a1);
		},
		SLOW,
	);

	test(
		"a track made earlier in the history takes the next command",
		async () => {
			const d = fresh("reuse");
			expect((await addText(d, "Fake first", "0s")).code).toBe(0);
			const seg = segmentOfText(d, "Fake first");
			const track = (info(d).tracks as Obj[]).find((t) =>
				(t.segments as Obj[]).some((s) => s.id === seg.id),
			) as Obj;
			const again = await addText(d, "Fake second", "3s", [
				"--track",
				track.id,
			]);
			expect(again.err).toBe("");
			expect(again.code).toBe(0);
			const after = (info(d).tracks as Obj[]).find(
				(t) => t.id === track.id,
			) as Obj;
			expect(after.segments).toHaveLength(2);
		},
		SLOW,
	);
});

describe("history: new tracks [feature: text-basic]", () => {
	test("a new track is unnamed, as CapCut leaves it (is_default_name)", async () => {
		const d = fresh("name");
		expect((await addText(d, "Fake named", "0s")).code).toBe(0);
		const seg = segmentOfText(d, "Fake named");
		const track = (info(d).tracks as Obj[]).find((t) =>
			(t.segments as Obj[]).some((s) => s.id === seg.id),
		) as Obj;
		expect(track).toMatchObject({ name: "", is_default_name: true });
	});
});

describe("history: text style [feature: text-basic]", () => {
	test(
		"only the fields a flag changes are written, with the value given",
		async () => {
			const d = fresh("style");
			expect((await addText(d, "Fake look", "0s")).code).toBe(0);
			const id = segmentOfText(d, "Fake look").id as string;
			const style = (flags: string[]) =>
				capcut(["text", "style", d, "--segment", id, ...flags, "--json"]);
			const m0 = textEntryOf(d, "Fake look");
			expect((await style(["--shadow", "#000000"])).code).toBe(0);
			const m1 = textEntryOf(d, "Fake look");
			expect(m1.has_shadow).toBe(true);
			expect(m1.shadow_alpha).toBe(m0.shadow_alpha);
			// 291af5036: an opacity-only edit leaves native colour and run styles intact at both endpoints and intermediate levels.
			for (const opacity of [0, 0.125, 0.5, 0.875, 1]) {
				const args = ["--text-opacity", String(opacity)];
				expect((await style(args)).code).toBe(0);
				const current = textEntryOf(d, "Fake look");
				expect(current.text_alpha).toBe(opacity);
				expect(current.text_color).toBe(m1.text_color);
				expect(JSON.parse(current.content).styles).toEqual(
					JSON.parse(m1.content).styles,
				);
				const unchanged = await style(args);
				expect(JSON.parse(unchanged.out).changed).toBe(false);
			}
			const box = await style([
				"--background",
				"#112233",
				"--background-opacity",
				"0.5",
			]);
			expect(box.code).toBe(0);
			expect(textEntryOf(d, "Fake look").background_alpha).toBe(0.5);
		},
		SLOW,
	);

	test(
		"a style the text already has is not an error (changed: false), and --background-opacity on a text without a box says why nothing changes",
		async () => {
			const d = fresh("noop");
			const made = await addText(d, "Fake same", "0s", ["--size", "15"]);
			expect(made.code).toBe(0);
			const id = segmentOfText(d, "Fake same").id as string;
			const bytes = readFileSync(join(d, "draft_info.json"), "utf8");
			for (const flags of [
				["--size", "15"],
				["--shadow", "none"],
				["--background-opacity", "0.3"],
			]) {
				const r = await capcut([
					"text",
					"style",
					d,
					"--segment",
					id,
					...flags,
					"--json",
				]);
				expect(r.err).toBe("");
				expect(r.code).toBe(0);
				const j = JSON.parse(r.out) as { changed: boolean; warnings: string[] };
				expect(j.changed).toBe(false);
				if (flags[0] === "--background-opacity")
					expect(j.warnings.join(" ")).toContain("no box");
			}
			expect(readFileSync(join(d, "draft_info.json"), "utf8")).toBe(bytes);
		},
		SLOW,
	);
});
