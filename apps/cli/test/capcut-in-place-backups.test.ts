// Where `./fishcut capcut ... --in-place` leaves its backups (#1480): in the draft's project in the data folder, the
// newest PROJECT_BACKUPS_KEPT kept, never inside the folder that holds the draft (CapCut's draft folder); exactly in
// `--backup-dir` when one is given, none removed there. Synthetic drafts only.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import {
	PROJECT_BACKUPS_KEPT,
	PROJECT_START_BACKUPS_KEPT,
	restoreDraft,
	START_BACKUP_SUFFIX,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { DraftHistory } from "../src/capcut-edit/history.ts";
import { run } from "../src/cli.ts";
import { EDIT_DATA_DIR } from "./capcut-edit-env.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-in-place-backups-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const basic = join(src, "synthetic-basic");
const CAPTION = "5EED0010-0000-4000-8000-000000000003";
const SLOW = 60_000;
const VIDEO = "5EED0010-0000-4000-8000-000000000001";

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Every file of a folder with its bytes, by relative path. */
function bytesOf(dir: string): Map<string, string> {
	const files = new Map<string, string>();
	const walk = (d: string) => {
		for (const name of readdirSync(d)) {
			const p = join(d, name);
			if (statSync(p).isDirectory()) walk(p);
			else files.set(relative(dir, p), readFileSync(p).toString("base64"));
		}
	};
	walk(dir);
	return files;
}

const backupsOf = (draft: string) =>
	join(DraftHistory.dirOf(EDIT_DATA_DIR, draft), "backups");
const startsIn = (draft: string) =>
	readdirSync(backupsOf(draft))
		.filter((x) => x.endsWith(START_BACKUP_SUFFIX))
		.sort();
const othersIn = (draft: string) =>
	readdirSync(backupsOf(draft)).filter((x) => !x.endsWith(START_BACKUP_SUFFIX));

/** What CapCut does when it saves the draft: the video 조각 at another opacity, in both timeline files. */
function savedByCapCut(draft: string, alpha: number): void {
	const main = JSON.parse(
		readFileSync(join(draft, "Timelines/project.json"), "utf8"),
	).main_timeline_id as string;
	for (const f of [
		join(draft, "draft_info.json"),
		join(draft, "Timelines", main, "draft_info.json"),
	]) {
		const j = JSON.parse(readFileSync(f, "utf8"));
		for (const t of j.tracks)
			for (const s of t.segments) if (s.id === VIDEO) s.clip.alpha = alpha;
		writeFileSync(f, JSON.stringify(j));
	}
}

let n = 0;
/** A draft inside a stand-in for CapCut's draft folder, with a backup an earlier Fishcut left beside it. */
function draftWithOldBackup() {
	const parent = join(temp, `com.lveditor.draft-${n++}`);
	const draft = join(parent, "my-draft");
	cpSync(basic, draft, { recursive: true });
	const old = join(parent, "my-draft.fishcut-backup-20200101-000000");
	cpSync(basic, old, { recursive: true });
	return { parent, draft, old, oldBytes: bytesOf(old) };
}

const move = (draft: string, at: string, more: string[] = []) =>
	cli([
		"segment",
		"move",
		draft,
		"--segment",
		CAPTION,
		"--at",
		at,
		"--in-place",
		"--json",
		...more,
	]);

describe("--in-place backups (#1480)", () => {
	// 60cee58c5, c6d1208c7: after the first full backup, the manifest and contents
	// agree exactly with the byte diff of the actual write. Unrelated files vary in shape and size.
	test(
		"partial backups equal the actual changed files at each generated edit",
		async () => {
			for (const count of [0, 3]) {
				const { draft } = draftWithOldBackup();
				for (let i = 0; i < count; i++) {
					const path = join(draft, `untouched-${i}`, "note.txt");
					mkdirSync(dirname(path), { recursive: true });
					writeFileSync(path, "u".repeat(5 + i));
				}
				expect((await move(draft, "1s")).code).toBe(0);
				for (const time of ["2s", "3s"]) {
					const before = bytesOf(draft);
					const result = await move(draft, time);
					expect(result.code).toBe(0);
					const { backup, backup_kind } = JSON.parse(result.out);
					expect(backup_kind).toBe("partial");
					const after = bytesOf(draft);
					const modified = [...before.keys()]
						.filter((path) => before.get(path) !== after.get(path))
						.sort();
					const added = [...after.keys()]
						.filter((path) => !before.has(path))
						.sort();
					const manifest = JSON.parse(
						readFileSync(join(backup, "fishcut-backup.json"), "utf8"),
					);
					expect([...manifest.files].sort()).toEqual(modified);
					expect([...manifest.created].sort()).toEqual(added);
					const copies = bytesOf(backup);
					copies.delete("fishcut-backup.json");
					expect([...copies.keys()].sort()).toEqual(modified);
					for (const path of modified)
						expect(copies.get(path)).toBe(before.get(path));
				}
			}
		},
		SLOW,
	);
	test(
		"many edits keep one start backup and the newest others in the draft's project; nothing new beside the draft",
		async () => {
			const { parent, draft, old, oldBytes } = draftWithOldBackup();
			const atStart = bytesOf(draft);
			const edits = PROJECT_BACKUPS_KEPT + 3;
			let before = atStart;
			let last: { backup: string; backup_kind: string } | undefined;
			for (let i = 0; i < edits; i++) {
				before = bytesOf(draft);
				const r = await move(draft, `${1 + (i % 3)}s`);
				expect(r.err).toBe("");
				expect(r.code).toBe(0);
				last = JSON.parse(r.out) as { backup: string; backup_kind: string };
				// the first write of the history keeps the draft whole, a later one only what it changes (#1717)
				expect(last.backup_kind).toBe(i === 0 ? "full" : "partial");
			}
			// the start backup is the draft before the first edit, byte for byte
			const starts = startsIn(draft);
			expect(starts).toHaveLength(1);
			expect(bytesOf(join(backupsOf(draft), starts[0] as string))).toEqual(
				atStart,
			);
			const others = othersIn(draft);
			expect(others).toHaveLength(PROJECT_BACKUPS_KEPT);
			// the output names the backup, and it is the newest one kept
			expect(realpathSync(dirname(last?.backup as string))).toBe(
				realpathSync(backupsOf(draft)),
			);
			expect(others).toContain(last?.backup.split("/").pop() as string);
			// it holds only what the edit changed, and restoring it gives the draft as it was before the last edit, byte for
			// byte
			expect(last?.backup.endsWith("-partial")).toBe(true);
			expect(bytesOf(draft)).not.toEqual(before);
			restoreDraft(last?.backup as string, draft, { holders: [] });
			expect(bytesOf(draft)).toEqual(before);
			// beside the draft: the draft and the person's old backup, untouched
			expect(readdirSync(parent).sort()).toEqual([
				"my-draft",
				"my-draft.fishcut-backup-20200101-000000",
			]);
			expect(bytesOf(old)).toEqual(oldBytes);
		},
		SLOW,
	);

	test(
		"the text output says what a partial backup is, and the help says how to go back",
		async () => {
			const { draft } = draftWithOldBackup();
			const text = (at: string) =>
				cli([
					"segment",
					"move",
					draft,
					"--segment",
					CAPTION,
					"--at",
					at,
					"--in-place",
				]);
			const first = await text("1s");
			expect(first.code).toBe(0);
			expect(first.out).toMatch(/^backup \S+-start$/m);
			const second = await text("2s");
			expect(second.code).toBe(0);
			expect(second.out).toMatch(
				/^backup \S+-partial \(partial: only the files this edit changes/m,
			);
			const help = await cli(["--help"]);
			expect(help.out).toContain("-partial folder");
			expect(help.out).toContain("fishcut-backup.json");
			expect(help.out).toContain('listed under "created"');
		},
		SLOW,
	);

	test(
		"a draft saved outside starts a new history: its first edit makes another start backup; a fourth start drops only the oldest",
		async () => {
			const { draft } = draftWithOldBackup();
			const first = await move(draft, "1s");
			expect(first.code).toBe(0);
			const firstStart = startsIn(draft);
			expect(firstStart).toHaveLength(1);
			await move(draft, "2s");
			const saved: Map<string, string>[] = [];
			for (let i = 0; i < PROJECT_START_BACKUPS_KEPT; i++) {
				savedByCapCut(draft, 0.8 - i / 10);
				saved.push(bytesOf(draft));
				const r = await move(draft, `${1 + (i % 2)}s`);
				expect(r.err).toBe("");
				expect(r.code).toBe(0);
				const j = JSON.parse(r.out) as {
					backup: string;
					history: { started: boolean };
				};
				expect(j.history.started).toBe(true);
				expect(j.backup.endsWith(START_BACKUP_SUFFIX)).toBe(true);
				// CapCut's save is what the new start backup holds
				expect(bytesOf(j.backup)).toEqual(saved[i] as Map<string, string>);
				if (i === 0)
					expect(startsIn(draft)).toEqual(
						[...firstStart, j.backup.split("/").pop() as string].sort(),
					);
			}
			const starts = startsIn(draft);
			expect(starts).toHaveLength(PROJECT_START_BACKUPS_KEPT);
			expect(starts).not.toContain(firstStart[0]);
			// the ordinary backup of the second edit is still there
			expect(othersIn(draft)).toHaveLength(1);
		},
		SLOW,
	);

	test(
		"undo everything, then a new edit: not a start (there is something to redo)",
		async () => {
			const { draft } = draftWithOldBackup();
			expect((await move(draft, "1s")).code).toBe(0);
			const undo = await cli(["undo", draft, "--in-place"]);
			expect(undo.err).toBe("");
			expect(undo.code).toBe(0);
			const r = await move(draft, "2s");
			expect(r.code).toBe(0);
			const { backup } = JSON.parse(r.out) as { backup: string };
			expect(backup.endsWith(START_BACKUP_SUFFIX)).toBe(false);
			expect(startsIn(draft)).toHaveLength(1);
			expect(othersIn(draft)).toHaveLength(2);
		},
		SLOW,
	);

	test(
		"--backup-dir puts every backup exactly there and removes none; nothing goes beside the draft or into the project",
		async () => {
			const { parent, draft } = draftWithOldBackup();
			const chosen = join(temp, `chosen-${n++}`);
			const edits = PROJECT_BACKUPS_KEPT + 2;
			for (let i = 0; i < edits; i++) {
				const r = await move(draft, `${1 + (i % 3)}s`, [
					"--backup-dir",
					chosen,
				]);
				expect(r.code).toBe(0);
				expect(
					(JSON.parse(r.out) as { backup: string }).backup.startsWith(chosen),
				).toBe(true);
			}
			expect(readdirSync(chosen)).toHaveLength(edits);
			expect(readdirSync(parent)).toHaveLength(2);
			expect(existsSync(backupsOf(draft))).toBe(false);
		},
		SLOW,
	);

	// f2ffca415: the clock can jump behind an arbitrary number of more recent backups.
	test.each([1, PROJECT_BACKUPS_KEPT, PROJECT_BACKUPS_KEPT + 3])(
		"the backup just made is kept when %i existing backups have later dates",
		async (count) => {
			const { draft } = draftWithOldBackup();
			expect((await move(draft, "1s")).code).toBe(0);
			// backups stamped later than now: a clock set back, a move west, the end of summer time
			const later = Array.from(
				{ length: count },
				(_, i) => `my-draft.fishcut-backup-20990101-00000${i}`,
			);
			for (const name of later)
				cpSync(basic, join(backupsOf(draft), name), { recursive: true });
			const before = bytesOf(draft);
			const r = await move(draft, "2s");
			expect(r.code).toBe(0);
			const { backup } = JSON.parse(r.out) as { backup: string };
			expect(existsSync(backup)).toBe(true);
			restoreDraft(backup, draft, { holders: [] });
			expect(bytesOf(draft)).toEqual(before);
			expect(othersIn(draft).sort()).toEqual(
				[basename(backup), ...later.slice(-(PROJECT_BACKUPS_KEPT - 1))].sort(),
			);
			expect(startsIn(draft)).toHaveLength(1);
		},
		SLOW,
	);
});
