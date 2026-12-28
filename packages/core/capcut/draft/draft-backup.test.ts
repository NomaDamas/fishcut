// Partial backups of a draft project and restoring a draft from a backup (#1717): after a history's first write a
// backup holds only the files that write changes (not the tens of thousands of cache files, JSON ones included); the
// newest backup brings the draft back byte for byte; the start backup, `--backup-dir` and a project without a start
// backup keep the draft whole. Synthetic draft, fake media, no lsof.
import {
	afterAll,
	afterEach,
	describe,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../../commands/index.ts";
import type { VideoDocument } from "../../document/index.ts";
import { kinds } from "../../test/fixtures/sample-document.ts";
import { draftToDocument } from "../document.ts";
import { SYNTHETIC_MEDIA, syntheticDrafts } from "../synthetic-drafts.ts";
import {
	BACKUP_MANIFEST_FILE,
	PARTIAL_BACKUP_SUFFIX,
	type PartialBackupManifest,
	planPartialBackup,
	readBackupManifest,
} from "./draft-backup.ts";
import { readDraftFolder } from "./draft-folder.ts";
import {
	backupDraft,
	canonicalPath,
	DRAFT_LINK_FILE,
	type DraftSyncError,
	mediaByStat,
	PROJECT_BACKUPS_KEPT,
	projectBackupsDir,
	restoreDraft,
	START_BACKUP_SUFFIX,
	type SyncOptions,
	startDraftProject,
	syncDraft,
	thisMacCache,
} from "./draft-sync.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-draft-backup-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const media = join(temp, "media");
mkdirSync(media);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(media, f), `fake bytes of ${f}`);
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text.replaceAll(SYNTHETIC_MEDIA, media), "utf8");
}
const runner = new CommandRunner(kinds, createDefaultCommands());

let n = 0;
/** A draft project over a copy of the synthetic draft; `prepare` may add files to the copy before it is read. */
function draftProject(prepare?: (draft: string) => void): {
	draft: string;
	dir: string;
	doc: VideoDocument;
} {
	const draft = join(temp, "drafts", `fishcut-test-backup-${n}`);
	const dir = join(temp, "projects", `p${n++}`);
	cpSync(join(temp, "src", "synthetic-basic"), draft, { recursive: true });
	prepare?.(draft);
	const folder = readDraftFolder(draft);
	const doc = JSON.parse(
		JSON.stringify(
			draftToDocument(folder, { media: mediaByStat, cache: thisMacCache([]) })
				.doc,
		),
	) as VideoDocument;
	startDraftProject(dir, { draft, source: folder, doc, documentId: doc.id });
	return { draft, dir, doc };
}

/** The document with its video 조각 at `opacity`. */
function withOpacity(doc: VideoDocument, opacity: number): VideoDocument {
	const next = structuredClone(doc);
	const video = next.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.kind === "video");
	if (!video) throw new Error("the synthetic draft has a video 조각");
	(video.props as Record<string, unknown>).opacity = opacity;
	return next;
}

const write = (
	p: { dir: string },
	doc: VideoDocument,
	more: Partial<SyncOptions> = {},
) =>
	syncDraft(p.dir, doc, {
		backup: "project",
		holders: [],
		cacheRoots: [],
		...more,
	});

/** Every folder and every file of a tree with its bytes, so an extra empty folder differs too. */
function tree(dir: string): string[] {
	const out: string[] = [];
	const walk = (d: string, rel: string) => {
		for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const r = rel === "" ? e.name : `${rel}/${e.name}`;
			if (e.isDirectory()) {
				out.push(`dir ${r}`);
				walk(join(d, e.name), r);
			} else out.push(`file ${r} ${readFileSync(join(d, e.name), "base64")}`);
		}
	};
	walk(dir, "");
	return out;
}

/** The files of a tree by relative path (no folders). */
const paths = (dir: string) =>
	tree(dir)
		.filter((l) => l.startsWith("file "))
		.map((l) => l.split(" ")[1] as string);

/** What a write leaves beside the draft: nothing. */
const besideDraft = (draft: string) =>
	readdirSync(dirname(draft)).filter((x) => x.startsWith("."));

/** The refusal `run` throws; fails the test when it does not throw. */
function refusalOf(run: () => unknown): DraftSyncError {
	try {
		run();
	} catch (e) {
		return e as DraftSyncError;
	}
	throw new Error("restoreDraft did not refuse");
}

const manifestOf = (backup: string) => {
	const m = readBackupManifest(backup);
	if (!m) throw new Error(`no manifest in ${backup}`);
	return m;
};

const added = (name: string, text = `bytes of ${name}`) => {
	const source = join(temp, "added", `${n++}-${name}`);
	mkdirSync(dirname(source), { recursive: true });
	writeFileSync(source, text);
	return source;
};

/** A draft project after its first write: the start backup is made and `before` is the draft as it stands. */
function started(prepare?: (draft: string) => void) {
	const p = draftProject(prepare);
	const original = tree(p.draft);
	const first = write(p, withOpacity(p.doc, 0.5), { start: true });
	return { ...p, original, first, before: tree(p.draft) };
}

// #1416 (b395c1634), #1717 (60cee58c5): compare the manifest with independently observed file bytes.
test("partial backups contain exactly the previous bytes changed by an edit and restore generated directory trees", () => {
	for (let count = 0; count <= 5; count++) {
		const p = started((root) => {
			for (let i = 0; i <= count; i++) {
				const subdir = join(root, "extras", `s${i}`);
				mkdirSync(join(subdir, "empty"), { recursive: true });
				writeFileSync(join(subdir, "blob"), Buffer.from([i, count, 0, 255]));
			}
		});
		expect(tree(p.first.backup as string)).toEqual(p.original);
		expect(p.before.filter((path) => path.endsWith("/empty"))).toHaveLength(
			count + 1,
		);
		const contents = () =>
			new Map(
				paths(p.draft).map((path) => [
					path,
					readFileSync(join(p.draft, path)).toString("base64"),
				]),
			);
		const before = contents();
		const files = Array.from({ length: count }, (_, i) => ({
			rel: `Resources/batch/${i}.bin`,
			source: added(`byte${i}.bin`),
		}));
		const result = write(p, withOpacity(p.doc, 0.62 + count / 100), { files });
		const after = contents();
		const expected = [...before.keys()]
			.filter((path) => before.get(path) !== after.get(path))
			.sort();
		const backup = result.backup;
		if (!backup) throw new Error("partial backup missing");
		const manifest = manifestOf(backup);
		expect([...manifest.files].sort()).toEqual(expected);
		expect([...manifest.created].sort()).toEqual(files.map((file) => file.rel));
		restoreDraft(backup, p.draft, { holders: [] });
		expect(tree(p.draft)).toEqual(p.before);
	}
});

describe("what each write backs up", () => {
	test("the first write keeps the draft whole; a later one keeps the files it changes, a manifest, and nothing else", () => {
		const p = draftProject();
		const original = tree(p.draft);
		const first = write(p, withOpacity(p.doc, 0.5), { start: true });
		expect(first.backup_kind).toBe("full");
		expect(first.backup?.endsWith(START_BACKUP_SUFFIX)).toBe(true);
		expect(tree(first.backup as string)).toEqual(original);
		expect(readBackupManifest(first.backup as string)).toBeUndefined();

		const before = tree(p.draft);
		const second = write(p, withOpacity(p.doc, 0.7));
		expect(second.written).toBe(true);
		expect(second.backup_kind).toBe("partial");
		expect(second.backup?.endsWith(PARTIAL_BACKUP_SUFFIX)).toBe(true);
		const manifest = manifestOf(second.backup as string);
		expect(manifest).toEqual({
			schema: "fishcut.capcut-draft-backup",
			kind: "partial",
			draft: canonicalPath(p.draft),
			files: [
				"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
				"draft_info.json",
			],
			created: [],
			created_dirs: [],
		} satisfies PartialBackupManifest);
		// it holds the files the write changed (the plan's list) and no other JSON file, `draft_meta_info.json` and
		// the like included, however many there are; each is the draft's file as it was, byte for byte
		expect(manifest.files).toEqual(second.files);
		expect(paths(second.backup as string).sort()).toEqual(
			[...manifest.files, BACKUP_MANIFEST_FILE].sort(),
		);
		const beforeBytes = new Map(
			before
				.filter((l) => l.startsWith("file "))
				.map((l) => [l.split(" ")[1], l.split(" ")[2]]),
		);
		for (const path of manifest.files)
			expect(readFileSync(join(second.backup as string, path), "base64")).toBe(
				beforeBytes.get(path) as string,
			);
	});

	test("a draft with a cache folder of many JSON files the write leaves as they are: none of them is in the backup", () => {
		const cache = 400;
		const p = started((draft) => {
			for (let i = 0; i < cache; i++) {
				const dir = join(draft, "matting", String(i % 20));
				mkdirSync(dir, { recursive: true });
				writeFileSync(
					join(dir, `m${i}.json`),
					JSON.stringify({ id: i, box: [0, 1, 2, 3], note: "cache" }),
				);
				writeFileSync(join(dir, `m${i}.dat`), `raw ${i}`);
			}
		});
		// the cache files are carried raw, not opened (the default read opens only the files the codec reads or writes)
		const donor = readDraftFolder(p.draft);
		expect(
			donor.files.filter(
				(f) => f.kind === "raw" && f.path.startsWith("matting/"),
			),
		).toHaveLength(2 * cache);
		expect(paths(p.first.backup as string)).toContain("matting/0/m0.json");

		const before = tree(p.draft);
		const r = write(p, withOpacity(p.doc, 0.7), {
			files: [{ rel: "Resources/added.bin", source: added("added.bin") }],
		});
		expect(r.backup_kind).toBe("partial");
		const manifest = manifestOf(r.backup as string);
		expect(manifest.files.some((f) => f.startsWith("matting/"))).toBe(false);
		expect(paths(r.backup as string)).toHaveLength(manifest.files.length + 1);
		expect(manifest.files.length).toBeLessThan(8);
		expect(manifest.created).toEqual(["Resources/added.bin"]);

		// the write copied every cache file byte for byte, so putting back what it changed is the whole undo
		restoreDraft(r.backup as string, p.draft, { holders: [] });
		expect(tree(p.draft)).toEqual(before);
	});

	test("a write that changes nothing makes no backup", () => {
		const p = started();
		const same = write(p, withOpacity(p.doc, 0.5));
		expect(same.written).toBe(false);
		expect(same.backup).toBeNull();
		expect(same.backup_kind).toBeUndefined();
	});

	test("--backup-dir stays a full copy of the draft as it was, and makes nothing in the project", () => {
		const p = started();
		const chosen = join(temp, `chosen-${n++}`);
		const before = tree(p.draft);
		const r = write(p, withOpacity(p.doc, 0.7), {
			backup: "next-to-draft",
			backupDir: chosen,
		});
		expect(r.backup_kind).toBe("full");
		expect(r.backup?.startsWith(chosen)).toBe(true);
		expect(tree(r.backup as string)).toEqual(before);
		expect(readdirSync(projectBackupsDir(p.dir))).toEqual([
			expect.stringMatching(/-start$/),
		]);
	});

	test("a project that holds no start backup keeps the draft whole until it has one (the first write went to --backup-dir)", () => {
		const p = draftProject();
		const chosen = join(temp, `chosen-${n++}`);
		write(p, withOpacity(p.doc, 0.5), {
			backup: "next-to-draft",
			backupDir: chosen,
			start: true,
		});
		const before = tree(p.draft);
		const second = write(p, withOpacity(p.doc, 0.6));
		expect(second.backup_kind).toBe("full");
		expect(second.backup?.endsWith(PARTIAL_BACKUP_SUFFIX)).toBe(false);
		expect(tree(second.backup as string)).toEqual(before);
		// a history's start puts the whole draft in the project; from then on a write keeps only what it can change
		const start = write(p, withOpacity(p.doc, 0.3), { start: true });
		expect(start.backup?.endsWith(START_BACKUP_SUFFIX)).toBe(true);
		expect(write(p, withOpacity(p.doc, 0.2)).backup_kind).toBe("partial");
	});

	test("any start backup in the project counts, also one of an earlier history: a later history's whole copy may then be only in --backup-dir", () => {
		const p = started();
		// CapCut saves the draft: the history starts over, the project's start backup of the first history stays
		const folder = readDraftFolder(p.draft);
		const doc = JSON.parse(
			JSON.stringify(
				draftToDocument(folder, { media: mediaByStat, cache: thisMacCache([]) })
					.doc,
			),
		) as VideoDocument;
		startDraftProject(p.dir, {
			draft: p.draft,
			source: folder,
			doc,
			documentId: doc.id,
		});
		const chosen = join(temp, `chosen-${n++}`);
		const first = write(p, withOpacity(doc, 0.3), {
			backup: "next-to-draft",
			backupDir: chosen,
			start: true,
		});
		expect(first.backup_kind).toBe("full");
		expect(first.backup?.startsWith(chosen)).toBe(true);
		expect(write(p, withOpacity(doc, 0.2)).backup_kind).toBe("partial");
	});

	test("a start backup written by a refused first write is not one: the next write keeps the draft whole too", () => {
		const p = draftProject();
		const bad = structuredClone(p.doc);
		const sound = bad.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "audio");
		if (!sound) throw new Error("the synthetic draft has a sound 조각");
		(sound.props as Record<string, unknown>).x = 0.5;
		expect(() => write(p, bad, { start: true, reason: "replay" })).toThrow();
		// the backup of the refused write stays an ordinary full one, so there is still no start backup
		const next = write(p, withOpacity(p.doc, 0.4));
		expect(next.backup_kind).toBe("full");
	});

	test("backups of different kinds made in the same second get their own names", () => {
		const p = started();
		const made = [
			write(p, withOpacity(p.doc, 0.61)).backup as string,
			write(p, withOpacity(p.doc, 0.62)).backup as string,
			backupDraft(p.draft, projectBackupsDir(p.dir)),
		];
		expect(new Set(made).size).toBe(made.length);
		for (const b of made) expect(existsSync(b)).toBe(true);
	});
});

describe("backup names of one second", () => {
	afterEach(() => setSystemTime());

	// #1839 (c5b27218a): every subset of four occupied slots, with start, partial, and ordinary names.
	test("the next same-second backup follows the largest occupied slot across backup kinds", () => {
		setSystemTime(new Date(2026, 10, 26, 10, 0, 0));
		const { draft } = draftProject();
		const prefix = `${basename(draft)}.fishcut-backup-20261126-100000`;
		const suffixes = ["", START_BACKUP_SUFFIX, PARTIAL_BACKUP_SUFFIX] as const;
		for (let occupied = 0; occupied < 16; occupied++) {
			const dir = join(temp, `slots-${occupied}`);
			mkdirSync(dir);
			let largest = 0;
			for (let slot = 1; slot <= 4; slot++) {
				if (!(occupied & (1 << (slot - 1)))) continue;
				const suffix = suffixes[(slot + occupied) % suffixes.length];
				mkdirSync(
					join(dir, `${prefix}${slot === 1 ? "" : `-${slot}`}${suffix}`),
				);
				largest = slot;
			}
			expect(basename(backupDraft(draft, dir))).toBe(
				largest ? `${prefix}-${largest + 1}` : prefix,
			);
		}
	});

	test("the number only goes up: a removed backup's lower number is not used again (#1839)", () => {
		setSystemTime(new Date(2026, 10, 26, 10, 0, 0));
		const p = started();
		const dir = join(temp, `names-${n++}`);
		const nameOf = (path: string) => basename(path);
		const first = backupDraft(p.draft, dir);
		const second = backupDraft(p.draft, dir);
		const third = backupDraft(p.draft, dir);
		expect([first, second, third].map(nameOf)).toEqual([
			`${basename(p.draft)}.fishcut-backup-20261126-100000`,
			`${basename(p.draft)}.fishcut-backup-20261126-100000-2`,
			`${basename(p.draft)}.fishcut-backup-20261126-100000-3`,
		]);
		// the pruning or a person removes the middle one: its number is free, and the next backup is still the newest
		rmSync(second, { recursive: true });
		const fourth = backupDraft(p.draft, dir);
		expect(nameOf(fourth)).toBe(
			`${basename(p.draft)}.fishcut-backup-20261126-100000-4`,
		);
		// a start or partial name counts for its number; so does the highest number that stands alone
		renameSync(fourth, `${fourth}${START_BACKUP_SUFFIX}`);
		rmSync(first, { recursive: true });
		rmSync(third, { recursive: true });
		const fifth = backupDraft(p.draft, dir);
		expect(nameOf(fifth)).toBe(
			`${basename(p.draft)}.fishcut-backup-20261126-100000-5`,
		);
		// one made in the next second starts over at the bare name
		setSystemTime(new Date(2026, 10, 26, 10, 0, 1));
		expect(nameOf(backupDraft(p.draft, dir))).toBe(
			`${basename(p.draft)}.fishcut-backup-20261126-100001`,
		);
	});

	test("the pruning keeps the newest of a second, by the order they were made in", () => {
		setSystemTime(new Date(2026, 10, 26, 11, 0, 0));
		const p = started();
		const made: string[] = [];
		for (let i = 0; i < PROJECT_BACKUPS_KEPT + 2; i++) {
			made.push(write(p, withOpacity(p.doc, 0.1 + i / 20)).backup as string);
			// a person removes the second backup of the second, which frees its number
			if (i === 1) rmSync(made[0] as string, { recursive: true });
		}
		const left = readdirSync(projectBackupsDir(p.dir)).filter(
			(x) => !x.endsWith(START_BACKUP_SUFFIX),
		);
		expect(left.sort()).toEqual(
			made
				.slice(-PROJECT_BACKUPS_KEPT)
				.map((m) => basename(m))
				.sort(),
		);
	});
});

describe("pruning with both kinds", () => {
	test("full and partial backups share the newest five, oldest first; the start backup is kept apart; the one just made stays", () => {
		const p = started();
		const dir = projectBackupsDir(p.dir);
		// full ordinary backups from earlier (what `cover set` and an older Fishcut leave), older than anything made now
		const old = [1, 2, 3].map((i) => `old.fishcut-backup-2020010${i}-000000`);
		for (const name of old)
			cpSync(p.draft, join(dir, name), { recursive: true });
		const made: string[] = [];
		for (let i = 0; i < 4; i++)
			made.push(write(p, withOpacity(p.doc, 0.1 + i / 20)).backup as string);
		const left = readdirSync(dir);
		expect(left.filter((x) => x.endsWith(START_BACKUP_SUFFIX))).toHaveLength(1);
		expect(left.filter((x) => !x.endsWith(START_BACKUP_SUFFIX)).sort()).toEqual(
			[
				old[2] as string,
				...made.map((m) => m.split("/").pop() as string),
			].sort(),
		);
		expect(left.filter((x) => x.endsWith(PARTIAL_BACKUP_SUFFIX))).toHaveLength(
			4,
		);
	});

	test("however many writes, the newest five and the start backup stay, and the backup just made is one of them", () => {
		const p = started();
		const dir = projectBackupsDir(p.dir);
		let last = "";
		for (let i = 0; i < PROJECT_BACKUPS_KEPT + 3; i++)
			last = write(p, withOpacity(p.doc, 0.1 + i / 20)).backup as string;
		const left = readdirSync(dir);
		expect(left.filter((x) => x.endsWith(START_BACKUP_SUFFIX))).toHaveLength(1);
		expect(left.filter((x) => !x.endsWith(START_BACKUP_SUFFIX))).toHaveLength(
			PROJECT_BACKUPS_KEPT,
		);
		expect(left).toContain(last.split("/").pop() as string);
	});
});

describe("restoring a partial backup", () => {
	test("brings back the draft byte for byte after a write that changes the timeline and adds a file", () => {
		const p = started();
		const before = tree(p.draft);
		const source = added("new.bin");
		const r = write(p, withOpacity(p.doc, 0.8), {
			files: [{ rel: "Resources/added/new.bin", source }],
		});
		expect(r.files).toContain("Resources/added/new.bin");
		expect(r.backup_kind).toBe("partial");
		const manifest = manifestOf(r.backup as string);
		expect(manifest.created).toContain("Resources/added/new.bin");
		expect(manifest.created_dirs).toEqual(["Resources", "Resources/added"]);
		expect(tree(p.draft)).not.toEqual(before);

		const result = restoreDraft(r.backup as string, p.draft, { holders: [] });
		expect(result).toEqual({
			kind: "partial",
			restored: manifest.files.length,
			removed: 1,
			kept: [],
		});
		expect(tree(p.draft)).toEqual(before);
		expect(besideDraft(p.draft)).toEqual([]);
		// the backup itself is not used up
		expect(existsSync(r.backup as string)).toBe(true);
	});

	test("takes out a fishcut.json the write made", () => {
		const p = started();
		const before = tree(p.draft);
		const mute = runner.apply(
			withOpacity(p.doc, 0.5),
			[
				{
					type: "track.set",
					params: {
						track_id: p.doc.tracks.find((t) => t.type === "audio")?.id ?? "",
						muted: true,
					},
				} satisfies Command,
			],
			{ actor: "human" },
		);
		if (!mute.ok) throw new Error(JSON.stringify(mute.errors));
		const r = write(p, mute.doc, { reason: "replay" });
		expect(r.files).toEqual(["fishcut.json"]);
		expect(existsSync(join(p.draft, "fishcut.json"))).toBe(true);
		restoreDraft(r.backup as string, p.draft, { holders: [] });
		expect(existsSync(join(p.draft, "fishcut.json"))).toBe(false);
		expect(tree(p.draft)).toEqual(before);
	});

	test("the backups of several writes, put back newest first, bring the draft back to before each of them", () => {
		const p = started();
		const states = [tree(p.draft)];
		const backups: string[] = [];
		const writes: Partial<SyncOptions>[] = [
			{ files: [{ rel: "Resources/a.bin", source: added("a.bin") }] },
			{ files: [{ rel: "Resources/b.bin", source: added("b.bin") }] },
			{},
		];
		for (const [i, options] of writes.entries()) {
			const r = write(p, withOpacity(p.doc, 0.6 + i / 10), options);
			expect(r.backup_kind).toBe("partial");
			backups.push(r.backup as string);
			states.push(tree(p.draft));
		}
		for (let i = backups.length - 1; i >= 0; i--) {
			restoreDraft(backups[i] as string, p.draft, { holders: [] });
			expect(tree(p.draft)).toEqual(states[i] as string[]);
		}
		expect(besideDraft(p.draft)).toEqual([]);
	});

	test("the newest backup alone brings back the draft just before its write, a file only a later write changed does not come back", () => {
		const p = started();
		const a = write(p, withOpacity(p.doc, 0.6));
		const beforeB = tree(p.draft);
		const mute = runner.apply(
			withOpacity(p.doc, 0.6),
			[
				{
					type: "track.set",
					params: {
						track_id: p.doc.tracks.find((t) => t.type === "audio")?.id ?? "",
						muted: true,
					},
				} satisfies Command,
			],
			{ actor: "human" },
		);
		if (!mute.ok) throw new Error(JSON.stringify(mute.errors));
		const b = write(p, mute.doc, { reason: "replay" });
		expect(b.files).toEqual(["fishcut.json"]);
		expect(manifestOf(b.backup as string).files).toEqual([]);
		expect(manifestOf(b.backup as string).created).toEqual(["fishcut.json"]);
		// A's backup does not hold fishcut.json, which only B changed: B's backup goes first
		restoreDraft(a.backup as string, p.draft, { holders: [] });
		expect(existsSync(join(p.draft, "fishcut.json"))).toBe(true);
		expect(tree(p.draft)).not.toEqual(beforeB);
		restoreDraft(b.backup as string, p.draft, { holders: [] });
		expect(existsSync(join(p.draft, "fishcut.json"))).toBe(false);
	});

	test("an older backup leaves the files later writes copied in, and the folder that holds them", () => {
		const p = started();
		const beforeA = tree(p.draft);
		const a = write(p, withOpacity(p.doc, 0.6), {
			files: [{ rel: "Resources/a.bin", source: added("a.bin") }],
		});
		write(p, withOpacity(p.doc, 0.7), {
			files: [{ rel: "Resources/b.bin", source: added("b.bin") }],
		});
		const result = restoreDraft(a.backup as string, p.draft, { holders: [] });
		expect(result.kept).toEqual(["Resources"]);
		// every file the restored timeline can use is as before the first write; b.bin is not used by it
		expect(tree(p.draft).filter((l) => !l.includes("Resources"))).toEqual(
			beforeA.filter((l) => !l.includes("Resources")),
		);
		expect(paths(p.draft).filter((x) => x.startsWith("Resources/"))).toEqual([
			"Resources/b.bin",
		]);
	});

	test("refuses while CapCut has the draft open, and changes nothing", () => {
		const p = started();
		const r = write(p, withOpacity(p.doc, 0.8));
		writeFileSync(join(p.draft, ".locked"), "");
		const before = tree(p.draft);
		let error: unknown;
		try {
			restoreDraft(r.backup as string, p.draft, { holders: [] });
		} catch (e) {
			error = e;
		}
		expect((error as DraftSyncError).code).toBe("draft_open");
		expect(tree(p.draft)).toEqual(before);
	});

	test("refuses a backup made of another draft, an incomplete backup and a manifest with a path outside the draft", () => {
		const p = started();
		const q = started();
		const r = write(p, withOpacity(p.doc, 0.8));
		const backup = r.backup as string;
		const beforeQ = tree(q.draft);
		const other = refusalOf(() =>
			restoreDraft(backup, q.draft, { holders: [] }),
		);
		expect(other.code).toBe("draft_refused");
		expect(other.message).toContain("was made of");
		expect(tree(q.draft)).toEqual(beforeQ);

		const beforeP = tree(p.draft);
		const copy = join(temp, `broken-${n++}`);
		cpSync(backup, copy, { recursive: true });
		rmSync(join(copy, "draft_info.json"));
		// the copy names the draft by path, as the original does
		const gap = refusalOf(() => restoreDraft(copy, p.draft, { holders: [] }));
		expect(gap.code).toBe("draft_refused");
		expect(gap.message).toContain("incomplete");
		expect(tree(p.draft)).toEqual(beforeP);

		const outside = join(temp, `outside-${n++}`);
		cpSync(backup, outside, { recursive: true });
		const manifest = JSON.parse(
			readFileSync(join(outside, BACKUP_MANIFEST_FILE), "utf8"),
		);
		manifest.created = ["../escape.json"];
		writeFileSync(
			join(outside, BACKUP_MANIFEST_FILE),
			JSON.stringify(manifest),
		);
		const outsideRefusal = refusalOf(() =>
			restoreDraft(outside, p.draft, { holders: [] }),
		);
		expect(outsideRefusal.code).toBe("draft_refused");
		expect(tree(p.draft)).toEqual(beforeP);
	});

	test("a restore that breaks off half way puts the files it replaced back", () => {
		if (process.getuid?.() === 0) return;
		const p = started();
		const r = write(p, withOpacity(p.doc, 0.7));
		// the first file is in a folder of its own, the second in the draft's root, which cannot take a new file
		expect(manifestOf(r.backup as string).files).toEqual([
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
			"draft_info.json",
		]);
		const before = tree(p.draft);
		chmodSync(p.draft, 0o555);
		try {
			expect(() =>
				restoreDraft(r.backup as string, p.draft, { holders: [] }),
			).toThrow();
		} finally {
			chmodSync(p.draft, 0o755);
		}
		expect(tree(p.draft)).toEqual(before);
		expect(besideDraft(p.draft)).toEqual([]);
	});
});

// #1717 (142401840): restore is bound to the owning project's backups folder, including between identically shaped drafts.
test("full backups restore only inside their own synthetic project for every source and target pair", () => {
	const projects = Array.from({ length: 3 }, () => started());
	for (const source of projects) {
		for (const target of projects) {
			const backup = source.first.backup;
			if (!backup) throw new Error("missing start backup");
			const before = tree(target.draft);
			if (source === target) {
				expect(restoreDraft(backup, target.draft, { holders: [] }).kind).toBe(
					"full",
				);
				expect(tree(target.draft)).toEqual(source.original);
			} else {
				expect(
					refusalOf(() => restoreDraft(backup, target.draft, { holders: [] }))
						.code,
				).toBe("draft_refused");
				expect(tree(target.draft)).toEqual(before);
			}
		}
	}
});

describe("restoring a full backup", () => {
	test("the start backup puts the whole draft back, however many writes came after", () => {
		const p = started();
		write(p, withOpacity(p.doc, 0.7), {
			files: [{ rel: "Resources/x.bin", source: added("x.bin") }],
		});
		write(p, withOpacity(p.doc, 0.8));
		const result = restoreDraft(p.first.backup as string, p.draft, {
			holders: [],
		});
		expect(result.kind).toBe("full");
		expect(tree(p.draft)).toEqual(p.original);
		expect(besideDraft(p.draft)).toEqual([]);
	});

	test("makes a draft that is gone again, from a full backup", () => {
		const p = started();
		rmSync(p.draft, { recursive: true });
		restoreDraft(p.first.backup as string, p.draft, { holders: [] });
		expect(tree(p.draft)).toEqual(p.original);
	});

	test("refuses while CapCut has the draft open, and changes nothing", () => {
		const p = started();
		const before = tree(p.draft);
		writeFileSync(join(p.draft, ".locked"), "");
		expect(
			refusalOf(() =>
				restoreDraft(p.first.backup as string, p.draft, { holders: [] }),
			).code,
		).toBe("draft_open");
		// a process that holds a file of the draft open is as good as the marker
		rmSync(join(p.draft, ".locked"));
		expect(
			refusalOf(() =>
				restoreDraft(p.first.backup as string, p.draft, {
					holders: [{ pid: "1", command: "CapCut" }],
				}),
			).code,
		).toBe("draft_open");
		expect(tree(p.draft)).toEqual(before);
	});

	test("cannot be pointed at another draft: not at one of another name, and not at one of the same name elsewhere", () => {
		const p = started();
		const q = started();
		const beforeQ = tree(q.draft);
		const other = refusalOf(() =>
			restoreDraft(p.first.backup as string, q.draft, {
				projectDir: q.dir,
				holders: [],
			}),
		);
		expect(other.code).toBe("draft_refused");
		expect(other.message).toContain("is not named as a whole backup of");
		expect(tree(q.draft)).toEqual(beforeQ);

		// a draft folder with the name of p's, in another place: the name fits, the project that holds the backup is p's
		const twin = join(temp, `twin-${n++}`, basename(p.draft));
		cpSync(q.draft, twin, { recursive: true });
		const beforeTwin = tree(twin);
		const same = refusalOf(() =>
			restoreDraft(p.first.backup as string, twin, { holders: [] }),
		);
		expect(same.code).toBe("draft_refused");
		expect(same.message).toContain(
			`is in the project of ${canonicalPath(p.draft)}`,
		);
		expect(tree(twin)).toEqual(beforeTwin);
		expect(besideDraft(twin)).toEqual([]);
		expect(besideDraft(q.draft)).toEqual([]);
	});

	test("takes a whole backup only from the backups/ folder of the project that writes the draft", () => {
		const p = started();
		const before = tree(p.draft);
		// the user's own copy (--backup-dir) says nothing of whose it is: it is put back by hand
		const own = join(temp, `own-${n++}`);
		mkdirSync(own);
		const copy = backupDraft(p.draft, own);
		const outside = refusalOf(() =>
			restoreDraft(copy, p.draft, { holders: [] }),
		);
		expect(outside.code).toBe("draft_refused");
		expect(outside.message).toContain("is not in one");
		expect(tree(p.draft)).toEqual(before);

		// a project whose link.json is gone or unreadable does not vouch for it either
		const link = join(p.dir, DRAFT_LINK_FILE);
		const linkText = readFileSync(link, "utf8");
		writeFileSync(link, "{ not json");
		expect(
			refusalOf(() =>
				restoreDraft(p.first.backup as string, p.draft, { holders: [] }),
			).code,
		).toBe("draft_refused");
		writeFileSync(link, linkText);
		expect(tree(p.draft)).toEqual(before);
		expect(
			restoreDraft(p.first.backup as string, p.draft, { holders: [] }).kind,
		).toBe("full");
		expect(tree(p.draft)).toEqual(p.original);
	});

	test("a partial backup does not make a draft that is gone, and a folder that is no draft backup is refused", () => {
		const p = started();
		const r = write(p, withOpacity(p.doc, 0.8));
		rmSync(p.draft, { recursive: true });
		expect(() =>
			restoreDraft(r.backup as string, p.draft, { holders: [] }),
		).toThrow("restore a full backup");
		expect(existsSync(p.draft)).toBe(false);
		const empty = join(temp, `empty-${n++}`);
		mkdirSync(empty);
		expect(() => restoreDraft(empty, p.draft, { holders: [] })).toThrow(
			"not a draft backup",
		);
	});
});

describe("a write that does not read back", () => {
	test("leaves the draft and link.json as they were and a partial backup that restores to the same draft", () => {
		const p = started();
		const bad = structuredClone(p.doc);
		const sound = bad.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "audio");
		if (!sound) throw new Error("the synthetic draft has a sound 조각");
		(sound.props as Record<string, unknown>).x = 0.5;
		const before = tree(p.draft);
		const link = readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8");
		let error: unknown;
		try {
			write(p, bad, { reason: "replay" });
		} catch (e) {
			error = e;
		}
		expect((error as DraftSyncError).code).toBe("draft_unverified");
		expect(tree(p.draft)).toEqual(before);
		expect(readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8")).toBe(link);
		expect(besideDraft(p.draft)).toEqual([]);
		const backups = readdirSync(projectBackupsDir(p.dir));
		expect(backups).toHaveLength(2);
		const attempt = backups.find((x) => x.endsWith(PARTIAL_BACKUP_SUFFIX));
		expect(attempt).toBeDefined();
		restoreDraft(join(projectBackupsDir(p.dir), attempt as string), p.draft, {
			holders: [],
		});
		expect(tree(p.draft)).toEqual(before);
	});
});

describe("planPartialBackup", () => {
	test("holds the JSON files the write changes, a raw file it replaces or drops, and names what it adds", () => {
		const p = draftProject();
		const donor = readDraftFolder(p.draft);
		const jsonPaths = donor.files
			.filter((f) => f.kind === "json")
			.map((f) => f.path);
		expect(jsonPaths.length).toBeGreaterThan(3);
		const changed = [jsonPaths[0] as string, jsonPaths[2] as string];
		const raw = donor.files.find((f) => f.kind === "raw");
		if (raw?.kind !== "raw")
			throw new Error("the synthetic draft has a raw file");
		const out = {
			...donor,
			files: [
				...donor.files.filter((f) => f.path !== raw.path),
				{ ...raw, source: join(temp, "elsewhere") },
				{ kind: "raw" as const, path: "A/b/c.bin", source: "/x", bytes: 1 },
				{ kind: "raw" as const, path: "fishcut.json", source: "/y", bytes: 1 },
			],
		};
		const plan = planPartialBackup(donor, out, [
			...changed,
			"A/b/c.bin",
			"fishcut.json",
		]);
		expect([...(plan?.files ?? [])].sort()).toEqual(
			[...changed, raw.path].sort(),
		);
		expect(plan?.created).toEqual(["A/b/c.bin", "fishcut.json"]);
		expect(plan?.createdDirs).toEqual(["A", "A/b"]);
		// nothing changed: no JSON file, and no raw file the write leaves alone
		expect(planPartialBackup(donor, donor, [])?.files).toEqual([]);
	});

	test("a JSON file the write leaves as it is is not held, however many a cache folder has (every file read as a tree)", () => {
		const p = draftProject((draft) => {
			for (let i = 0; i < 100; i++) {
				mkdirSync(join(draft, "matting", String(i % 5)), { recursive: true });
				writeFileSync(
					join(draft, "matting", String(i % 5), `m${i}`),
					JSON.stringify({ id: i }),
				);
			}
		});
		const donor = readDraftFolder(p.draft, { allJson: true });
		const trees = donor.files.filter(
			(f) => f.kind === "json" && f.path.startsWith("matting/"),
		);
		expect(trees).toHaveLength(100);
		const plan = planPartialBackup(donor, donor, ["draft_info.json"]);
		expect(plan?.files).toEqual(["draft_info.json"]);
	});

	test("says nothing for a path it cannot keep: the manifest's own name, or one outside the draft", () => {
		const p = draftProject();
		const donor = readDraftFolder(p.draft);
		const add = (path: string) => ({
			...donor,
			files: [
				...donor.files,
				{ kind: "raw" as const, path, source: "/x", bytes: 1 },
			],
		});
		expect(
			planPartialBackup(donor, add(BACKUP_MANIFEST_FILE), []),
		).toBeUndefined();
		expect(planPartialBackup(donor, add("../x"), [])).toBeUndefined();
	});

	test("a folder the draft already has, empty or not, is not one the write creates", () => {
		const p = draftProject();
		mkdirSync(join(p.draft, "Resources/empty"), { recursive: true });
		const donor = readDraftFolder(p.draft);
		const out = {
			...donor,
			files: [
				...donor.files,
				{
					kind: "raw" as const,
					path: "Resources/empty/x.bin",
					source: "/x",
					bytes: 1,
				},
				{
					kind: "raw" as const,
					path: "Resources/new/y.bin",
					source: "/x",
					bytes: 1,
				},
			],
		};
		expect(planPartialBackup(donor, out, [])?.createdDirs).toEqual([
			"Resources/new",
		]);
	});
});
