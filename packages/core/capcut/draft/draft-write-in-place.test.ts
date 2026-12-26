// Writing a draft in place, file by file, after a history's first write (#1839): only the files the write changes are
// written, the rest of the draft (the cache folder with its tens of thousands of files) is not touched; a failure at
// any step brings the draft back to just before the write; the first write still makes a whole copy and a new folder.
// Synthetic draft, fake media, no lsof.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { VideoDocument } from "../../document/index.ts";
import { draftToDocument } from "../document.ts";
import { parseJson } from "../json-lossless.ts";
import { SYNTHETIC_MEDIA, syntheticDrafts } from "../synthetic-drafts.ts";
import {
	PARTIAL_BACKUP_SUFFIX,
	type PartialBackupPlan,
	planPartialBackup,
	restoreFromBackup,
	writePartialBackup,
} from "./draft-backup.ts";
import {
	DraftWriteRefused,
	DraftWriteUnverified,
	leftoverOldFolders,
	readDraftFolder,
	writeDraftFolder,
} from "./draft-folder.ts";
import {
	canonicalPath,
	DRAFT_LINK_FILE,
	type DraftSyncError,
	mediaByStat,
	planDraftWrite,
	projectBackupsDir,
	readDraftGround,
	readDraftLink,
	restoreDraft,
	START_BACKUP_SUFFIX,
	type SyncOptions,
	startDraftProject,
	syncDraft,
	thisMacCache,
} from "./draft-sync.ts";
import {
	DraftWriteBrokeOff,
	draftInPlaceWritable,
	writeDraftInPlace,
} from "./draft-write-in-place.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-draft-in-place-test-"));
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

/** A cache folder like CapCut's: many small JSON files without an extension, a binary one, an empty folder. */
const CACHE_FILES = 60;
function addCache(draft: string): void {
	const dir = join(draft, "matting", "cache");
	mkdirSync(dir, { recursive: true });
	for (let i = 0; i < CACHE_FILES; i++)
		writeFileSync(join(dir, `a${i}`), JSON.stringify({ frame: i, v: [i] }));
	writeFileSync(join(dir, "mask.bin"), Buffer.alloc(4096, 7));
	mkdirSync(join(draft, "matting", "empty"));
	// two raw files a later write can replace or drop, and a folder that holds only one of them
	mkdirSync(join(draft, "extra", "only"), { recursive: true });
	writeFileSync(join(draft, "extra", "keep.bin"), "keep");
	writeFileSync(join(draft, "extra", "swap.bin"), "swap me");
	writeFileSync(join(draft, "extra", "only", "gone.bin"), "drop me");
}

let n = 0;
/** A draft project over a copy of the synthetic draft (with the cache). */
function draftProject(prepare: (draft: string) => void = addCache) {
	const draft = join(temp, "drafts", `fishcut-test-in-place-${n}`);
	const dir = join(temp, "projects", `p${n++}`);
	cpSync(join(temp, "src", "synthetic-basic"), draft, { recursive: true });
	prepare(draft);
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

/** What a write leaves beside the draft: nothing. (Only the draft's own names: another test may keep a folder on purpose.) */
const besideDraft = (draft: string) =>
	readdirSync(dirname(draft)).filter((x) =>
		x.startsWith(`.${basename(draft)}.`),
	);

const TIMELINE =
	"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json";

/** A draft project after its first write. */
function started() {
	const p = draftProject();
	const first = write(p, withOpacity(p.doc, 0.5), { start: true });
	return { ...p, first };
}

// #1839 (9649af0ba), #1856 (cf11bcc03): a series of edits rewrites the timeline but never rewrites the independent cache.
test("repeated changes under either backup policy leave all untouched cache files at the same inode", () => {
	const p = started();
	const cache = join(p.draft, "matting/cache");
	const identity = () =>
		readdirSync(cache)
			.sort()
			.map((name) => [name, statSync(join(cache, name)).ino]);
	const original = identity();
	for (let i = 1; i <= 7; i++) {
		const backup = i % 2 === 0 ? "none" : "project";
		const edit = write(p, withOpacity(p.doc, i / 10 + 0.01), { backup });
		expect(edit.verified).toBe(true);
		expect(identity()).toEqual(original);
	}
});

describe("a write after the first", () => {
	test("changes its own files in place and leaves the rest of the draft as it was", () => {
		const p = draftProject();
		const folderIno = statSync(p.draft).ino;
		const first = write(p, withOpacity(p.doc, 0.5), { start: true });
		// the first write: a whole copy (the start backup) and a new folder that takes the old one's place
		expect(first.backup_kind).toBe("full");
		expect(first.backup?.endsWith(START_BACKUP_SUFFIX)).toBe(true);
		expect(statSync(p.draft).ino).not.toBe(folderIno);

		const draftIno = statSync(p.draft).ino;
		const cache = join(p.draft, "matting");
		const cacheTree = tree(cache);
		const stat = (f: string) => statSync(join(p.draft, f));
		const watched = [
			"matting/cache/a0",
			`matting/cache/a${CACHE_FILES - 1}`,
			"matting/cache/mask.bin",
			"extra/keep.bin",
			"draft_meta_info.json",
		];
		const marks = new Map(
			watched.map((f) => [f, [stat(f).ino, stat(f).mtimeMs]]),
		);
		const timelineIno = stat(TIMELINE).ino;

		const second = write(p, withOpacity(p.doc, 0.7));
		expect(second.written).toBe(true);
		expect(second.backup_kind).toBe("partial");
		expect(second.verified).toBe(true);
		// the same folder: no copy of the draft, no old folder to remove
		expect(statSync(p.draft).ino).toBe(draftIno);
		expect(stat(TIMELINE).ino).not.toBe(timelineIno);
		// the cache and every file the write does not change: not rewritten, not even touched
		expect(tree(cache)).toEqual(cacheTree);
		for (const f of watched)
			expect([stat(f).ino, stat(f).mtimeMs]).toEqual(marks.get(f) as number[]);
		// nothing of the write is left beside the draft or inside it
		expect(besideDraft(p.draft)).toEqual([]);
		expect(tree(p.draft).filter((l) => l.includes("fishcut-writing"))).toEqual(
			[],
		);
		// and the draft reads back as the document that was written
		const read = draftToDocument(readDraftFolder(p.draft), {
			media: mediaByStat,
			cache: thisMacCache([]),
		}).doc;
		const video = read.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "video");
		expect((video?.props as Record<string, unknown> | undefined)?.opacity).toBe(
			0.7,
		);
	});

	test("is the same draft, byte for byte, as the write that makes a new folder", () => {
		const a = started();
		const b = started();
		const next = withOpacity(a.doc, 0.7);
		write(a, next);
		// the folder swap: a whole backup in a folder the person named
		write(b, next, {
			backup: "next-to-draft",
			backupDir: join(temp, `whole-${n++}`),
		});
		expect(tree(a.draft)).toEqual(tree(b.draft));
	});

	test("a start and a whole backup in a named folder write the new-folder way", () => {
		const p = draftProject();
		const ino0 = statSync(p.draft).ino;
		write(p, withOpacity(p.doc, 0.5), { start: true });
		const ino1 = statSync(p.draft).ino;
		expect(ino1).not.toBe(ino0);
		const named = write(p, withOpacity(p.doc, 0.6), {
			backup: "next-to-draft",
			backupDir: join(temp, `whole-${n++}`),
		});
		expect(named.backup_kind).toBe("full");
		const ino2 = statSync(p.draft).ino;
		expect(ino2).not.toBe(ino1);
		// a project with no start backup keeps the draft whole, so it writes the new-folder way too
		const q = draftProject();
		write(q, withOpacity(q.doc, 0.5), {
			backup: "next-to-draft",
			backupDir: join(temp, `whole-${n++}`),
		});
		const inoQ = statSync(q.draft).ino;
		const whole = write(q, withOpacity(q.doc, 0.6));
		expect(whole.backup_kind).toBe("full");
		expect(statSync(q.draft).ino).not.toBe(inoQ);
	});
});

/** The write `doc` would make over the draft of `p`, planned as `syncDraft` plans it, with its partial backup plan. */
function planned(p: { dir: string }, doc: VideoDocument) {
	const link = readDraftLink(p.dir);
	if (!link) throw new Error("no link");
	const ground = readDraftGround(link);
	const plan = planDraftWrite(p.dir, ground, doc, { cacheRoots: [] });
	const partial = planPartialBackup(ground.donor, plan.out, plan.files);
	if (!partial) throw new Error("the plan has a partial backup");
	return { ground, plan, partial, root: ground.target };
}

/** The partial backup `partial` of `root`, in a folder of its own. */
function backupOf(root: string, partial: PartialBackupPlan): string {
	const dest = join(temp, `backup-${n++}${PARTIAL_BACKUP_SUFFIX}`);
	writePartialBackup(root, partial, dest, root);
	return dest;
}

/** What a failed in-place write must leave: the draft as it was, nothing beside it, no staging in it. */
function expectUntouched(root: string, before: string[]) {
	expect(tree(root)).toEqual(before);
	expect(besideDraft(root)).toEqual([]);
}

describe("a write that fails", () => {
	test("while it stages its files leaves the draft as it was", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		const backup = backupOf(root, partial);
		const before = tree(root);
		let staged = 0;
		expect(() =>
			writeDraftInPlace(plan.out, root, partial, backup, {
				onStep: (step) => {
					if (step === "stage" && ++staged === 2) throw new Error("disk full");
				},
			}),
		).toThrow("disk full");
		expectUntouched(root, before);
	});

	test("after some files are in place puts every one back from the partial backup", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		expect(partial.files.length).toBeGreaterThanOrEqual(2);
		const backup = backupOf(root, partial);
		const before = tree(root);
		const link = readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8");
		let swapped = 0;
		let failed: unknown;
		try {
			writeDraftInPlace(plan.out, root, partial, backup, {
				onStep: (step, path) => {
					// the first file is in place when the second fails
					if (step === "swap" && ++swapped === 2) {
						expect(tree(root)).not.toEqual(before);
						throw new Error(`cannot write ${path}`);
					}
				},
			});
		} catch (e) {
			failed = e;
		}
		expect((failed as Error).message).toContain("cannot write");
		expectUntouched(root, before);
		expect(readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8")).toBe(link);
		// the backup is still there, and what the draft is now is what it holds
		expect(existsSync(backup)).toBe(true);
	});

	test("the read-back check does not pass: the draft is put back and DraftWriteUnverified says why", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		const backup = backupOf(root, partial);
		const before = tree(root);
		let failed: unknown;
		try {
			writeDraftInPlace(plan.out, root, partial, backup, {
				check: () => ({ ok: false, why: "first difference near x" }),
			});
		} catch (e) {
			failed = e;
		}
		expect(failed).toBeInstanceOf(DraftWriteUnverified);
		expect((failed as DraftWriteUnverified).why).toBe(
			"first difference near x",
		);
		expectUntouched(root, before);
	});

	test("and cannot be put back says so and names the backup", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		const backup = backupOf(root, partial);
		let swapped = 0;
		let failed: unknown;
		try {
			writeDraftInPlace(plan.out, root, partial, backup, {
				onStep: (step) => {
					if (step === "swap" && ++swapped === 2) {
						// the backup loses a file: the restore refuses it before it changes anything
						rmSync(join(backup, partial.files[0] as string));
						throw new Error("cannot write");
					}
				},
			});
		} catch (e) {
			failed = e;
		}
		expect(failed).toBeInstanceOf(DraftWriteBrokeOff);
		const broke = failed as DraftWriteBrokeOff;
		expect(broke.backup).toBe(backup);
		expect(broke.why).toBe("cannot write");
		expect(broke.message).toContain("could not be put back");
		// the staging folder of the write is gone either way
		expect(besideDraft(root)).toEqual([]);
	});

	test("through syncDraft: the draft, link.json and the next write are as if it never ran", () => {
		const p = started();
		const bad = structuredClone(p.doc);
		const sound = bad.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "audio");
		if (!sound) throw new Error("the synthetic draft has a sound 조각");
		// a picture position on a sound 조각 does not read back
		(sound.props as Record<string, unknown>).x = 0.5;
		const before = tree(p.draft);
		const link = readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8");
		const ino = statSync(p.draft).ino;
		let error: unknown;
		try {
			write(p, bad, { reason: "replay" });
		} catch (e) {
			error = e;
		}
		expect((error as DraftSyncError).code).toBe("draft_unverified");
		expect((error as Error).message).toContain("put back as it was");
		expectUntouched(p.draft, before);
		expect(readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8")).toBe(link);
		expect(statSync(p.draft).ino).toBe(ino);
		const partials = readdirSync(projectBackupsDir(p.dir)).filter((x) =>
			x.endsWith(PARTIAL_BACKUP_SUFFIX),
		);
		expect(partials).toHaveLength(1);
		// the next write goes through: the draft still matches link.json
		const next = write(p, withOpacity(p.doc, 0.8));
		expect(next.written).toBe(true);
	});

	test.skipIf(process.getuid?.() === 0)(
		"through syncDraft with a real failure: draft_rollback_failed names the backup, and restoreDraft puts the draft back",
		() => {
			const p = started();
			const timelineDir = join(p.draft, dirname(TIMELINE));
			const before = tree(p.draft);
			let error: unknown;
			// a folder that cannot be written: the file in it cannot be replaced, nor put back
			chmodSync(timelineDir, 0o555);
			try {
				write(p, withOpacity(p.doc, 0.7));
			} catch (e) {
				error = e;
			} finally {
				chmodSync(timelineDir, 0o755);
			}
			// its own code (#1857): not draft_unverified, which says the draft was put back as it was
			expect((error as DraftSyncError).code).toBe("draft_rollback_failed");
			expect((error as Error).message).not.toContain("put back as it was");
			const backup = readdirSync(projectBackupsDir(p.dir)).find((x) =>
				x.endsWith(PARTIAL_BACKUP_SUFFIX),
			);
			expect(backup).toBeDefined();
			expect((error as Error).message).toContain(backup as string);
			expect((error as Error).message).toContain("restoreDraft");
			// the write is undone by hand from that backup, which holds the files as they were
			restoreFromBackup(
				join(projectBackupsDir(p.dir), backup as string),
				canonicalPath(p.draft),
				() => undefined,
			);
			expect(tree(p.draft)).toEqual(before);
			expect(besideDraft(p.draft)).toEqual([]);
		},
	);
});

/** A write that replaces a file, drops one that leaves its folder empty, and adds files, one in a new folder. */
function bigWrite(p: { dir: string; doc: VideoDocument }) {
	const planned1 = planned(p, withOpacity(p.doc, 0.7));
	const { plan, ground } = planned1;
	const swap = join(temp, `swap-source-${n++}`);
	writeFileSync(swap, "the replacement");
	const fresh = join(temp, `fresh-source-${n++}`);
	writeFileSync(fresh, "a new file");
	const out = {
		...plan.out,
		files: [
			...plan.out.files
				.filter((f) => f.path !== "extra/only/gone.bin")
				.map((f) =>
					f.path === "extra/swap.bin" && f.kind === "raw"
						? { ...f, source: swap, bytes: statSync(swap).size }
						: f,
				),
			{
				kind: "raw" as const,
				path: "media/new/fresh.bin",
				source: fresh,
				bytes: statSync(fresh).size,
			},
			// a JSON file the draft does not have (like a first `fishcut.json`)
			{
				kind: "json" as const,
				path: "extra/note.json",
				doc: parseJson('{"note": "new"}\n'),
			},
		],
	};
	const partial = planPartialBackup(ground.donor, out, plan.files);
	if (!partial) throw new Error("the plan has a partial backup");
	return { ...planned1, out, partial };
}

// #1856 (cf11bcc03): every interrupted swap in the generated sequence restores the exact pre-write tree.
test("each partial swap restores the same full draft with or without a backup", () => {
	const p = started();
	const { out, partial, root } = bigWrite(p);
	const before = tree(root);
	const backup = backupOf(root, partial);
	const touched = new Set([...partial.files, ...partial.created]);
	expect(touched.size).toBeGreaterThan(2);
	for (const restoreSource of [backup, undefined]) {
		for (let at = 1; at <= touched.size; at++) {
			let reached = 0;
			expect(() =>
				writeDraftInPlace(out, root, partial, restoreSource, {
					onStep: (step) => {
						if (step === "swap" && ++reached === at)
							throw new Error("injected file error");
					},
				}),
			).toThrow("injected file error");
			expectUntouched(root, before);
		}
	}
});

describe("what a write changes", () => {
	test("a replaced, a dropped and an added file leave the draft the new-folder write would make", () => {
		const p = started();
		const { out, partial, root } = bigWrite(p);
		expect(partial.files).toContain("extra/only/gone.bin");
		expect(partial.files).toContain("extra/swap.bin");
		expect(partial.created).toEqual(["extra/note.json", "media/new/fresh.bin"]);
		const before = tree(root);
		const aside = join(temp, `aside-${n++}`);
		// the new-folder write of the same draft, into another place
		writeDraftFolder(out, aside, {});
		const backup = backupOf(root, partial);
		const order: string[] = [];
		const done = writeDraftInPlace(out, root, partial, backup, {
			onStep: (step, path) => {
				if (step === "swap") order.push(path);
			},
		});
		expect(done.files).toBe(partial.files.length + partial.created.length);
		// raw files go first (nothing refers to them yet), then the timeline before any other JSON file (so a write killed
		// after it no longer matches link.json), the root file that mirrors it, and last what is removed
		expect(order.slice(0, 2).sort()).toEqual([
			"extra/swap.bin",
			"media/new/fresh.bin",
		]);
		expect(order.slice(2)).toEqual([
			TIMELINE,
			"extra/note.json",
			"draft_info.json",
			"extra/only/gone.bin",
		]);
		expect(tree(root)).toEqual(tree(aside));
		// a dropped file's folder that is now empty is gone, as it is not in the new folder
		expect(existsSync(join(root, "extra", "only"))).toBe(false);
		expect(readFileSync(join(root, "media/new/fresh.bin"), "utf8")).toBe(
			"a new file",
		);
		// and the partial backup brings every bit of it back
		restoreFromBackup(backup, root, () => undefined);
		expect(tree(root)).toEqual(before);
		expect(besideDraft(root)).toEqual([]);
	});

	test("a failure after the big write has begun puts the dropped, replaced and added files back too", () => {
		const p = started();
		const { out, partial, root } = bigWrite(p);
		const before = tree(root);
		const backup = backupOf(root, partial);
		let failed: unknown;
		try {
			writeDraftInPlace(out, root, partial, backup, {
				// every file is in place and the folder that held the dropped one is gone when the check fails
				check: () => ({ ok: false, why: "nope" }),
			});
		} catch (e) {
			failed = e;
		}
		expect(failed).toBeInstanceOf(DraftWriteUnverified);
		expectUntouched(root, before);
		expect(existsSync(join(root, "media"))).toBe(false);
	});

	test("a folder that became a link since the draft was read is refused before anything is written", () => {
		const p = started();
		const { plan, ground, root } = planned(p, withOpacity(p.doc, 0.7));
		const before = tree(root);
		const outside = join(temp, `outside-${n++}`);
		mkdirSync(outside);
		symlinkSync(outside, join(root, "linked"));
		const source = join(temp, `link-source-${n++}`);
		writeFileSync(source, "x");
		const out = {
			...plan.out,
			files: [
				...plan.out.files,
				{ kind: "raw" as const, path: "linked/f.bin", source, bytes: 1 },
			],
		};
		// the draft was read before the link appeared (a read refuses a draft that holds one)
		const partial = planPartialBackup(ground.donor, out, plan.files);
		if (!partial) throw new Error("the plan has a partial backup");
		const backup = backupOf(root, partial);
		expect(() => writeDraftInPlace(out, root, partial, backup)).toThrow(
			DraftWriteRefused,
		);
		// nothing went through the link
		expect(readdirSync(outside)).toEqual([]);
		rmSync(join(root, "linked"));
		expect(tree(root)).toEqual(before);
		expect(besideDraft(root)).toEqual([]);
	});

	test("removes the staging folder a killed write left, and leaves one whose process is alive", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		const gone = spawnSync("true").pid;
		const dead = join(
			dirname(root),
			`.${basename(root)}.fishcut-writing-${gone}-abcdef12`,
		);
		const live = join(
			dirname(root),
			`.${basename(root)}.fishcut-writing-${process.pid}-abcdef12`,
		);
		for (const dir of [dead, live]) {
			mkdirSync(dir);
			writeFileSync(join(dir, "left.json"), "{}");
		}
		writeDraftInPlace(plan.out, root, partial, backupOf(root, partial));
		expect(existsSync(dead)).toBe(false);
		expect(existsSync(live)).toBe(true);
		rmSync(live, { recursive: true });
	});
});

describe("draftInPlaceWritable", () => {
	test("is true for a write whose plan says it all, false when the plan leaves something out", () => {
		const p = started();
		const { ground, plan, partial } = planned(p, withOpacity(p.doc, 0.7));
		expect(draftInPlaceWritable(ground.donor, plan.out, partial)).toBe(true);
		// a raw file taken from somewhere else that the plan does not name
		const strange = {
			...plan.out,
			files: plan.out.files.map((f) =>
				f.path === "extra/keep.bin" && f.kind === "raw"
					? { ...f, source: join(temp, "elsewhere") }
					: f,
			),
		};
		expect(draftInPlaceWritable(ground.donor, strange, partial)).toBe(false);
		// the same file named by the plan is fine
		expect(
			draftInPlaceWritable(ground.donor, strange, {
				...partial,
				files: [...partial.files, "extra/keep.bin"],
			}),
		).toBe(true);
		// an empty folder the write would make, or lose
		expect(
			draftInPlaceWritable(
				ground.donor,
				{ ...plan.out, emptyDirs: [...(plan.out.emptyDirs ?? []), "new"] },
				partial,
			),
		).toBe(false);
		expect(
			draftInPlaceWritable(
				ground.donor,
				{ ...plan.out, emptyDirs: [] },
				partial,
			),
		).toBe(false);
	});
});

/** The folders a write without a backup set aside beside the draft (`.<name>.fishcut-aside-<pid>-<id>`). */
const asideBeside = (draft: string) =>
	readdirSync(dirname(draft))
		.filter((x) => x.startsWith(`.${basename(draft)}.fishcut-aside-`))
		.map((x) => join(dirname(draft), x));

describe("a write without a backup (#1856)", () => {
	test("changes its own files in place, leaves the cache alone, and leaves nothing beside the draft", () => {
		const p = started();
		const draftIno = statSync(p.draft).ino;
		const cache = join(p.draft, "matting");
		const cacheTree = tree(cache);
		const stat = (f: string) => statSync(join(p.draft, f));
		const watched = [
			"matting/cache/a0",
			"matting/cache/mask.bin",
			"extra/keep.bin",
		];
		const marks = new Map(
			watched.map((f) => [f, [stat(f).ino, stat(f).mtimeMs]]),
		);
		const timelineIno = stat(TIMELINE).ino;
		const before = readdirSync(projectBackupsDir(p.dir));

		// what the screen's writes after a daemon session's first ask for
		const r = write(p, withOpacity(p.doc, 0.7), { backup: "none" });
		expect(r.written).toBe(true);
		expect(r.verified).toBe(true);
		expect(r.backup).toBeNull();
		expect(r.backup_kind).toBeUndefined();
		expect(statSync(p.draft).ino).toBe(draftIno);
		expect(stat(TIMELINE).ino).not.toBe(timelineIno);
		expect(tree(cache)).toEqual(cacheTree);
		for (const f of watched)
			expect([stat(f).ino, stat(f).mtimeMs]).toEqual(marks.get(f) as number[]);
		// no backup was made, and the set-aside folder is gone with the write
		expect(readdirSync(projectBackupsDir(p.dir))).toEqual(before);
		expect(besideDraft(p.draft)).toEqual([]);
		expect(leftoverOldFolders(p.draft)).toEqual([]);
	});

	test("is the same draft, byte for byte, as the write that makes a new folder", () => {
		const a = started();
		const b = started();
		const next = withOpacity(a.doc, 0.7);
		write(a, next, { backup: "none" });
		write(b, next, {
			backup: "next-to-draft",
			backupDir: join(temp, `whole-${n++}`),
		});
		expect(tree(a.draft)).toEqual(tree(b.draft));
	});

	test("that fails while it stages its files leaves the draft as it was, and no folder beside it", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		const before = tree(root);
		let staged = 0;
		expect(() =>
			writeDraftInPlace(plan.out, root, partial, undefined, {
				onStep: (step) => {
					if (step === "stage" && ++staged === 2) throw new Error("disk full");
				},
			}),
		).toThrow("disk full");
		expectUntouched(root, before);
		expect(asideBeside(root)).toEqual([]);
	});

	test("that cannot set its files aside is refused before anything changes, and leaves no folder beside the draft", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		// a file the write would change is gone from the draft since it was read
		rmSync(join(root, partial.files[0] as string));
		const before = tree(root);
		expect(() => writeDraftInPlace(plan.out, root, partial, undefined)).toThrow(
			DraftWriteRefused,
		);
		expectUntouched(root, before);
	});

	test("that fails after some files are in place puts every one back from what it set aside", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		expect(partial.files.length).toBeGreaterThanOrEqual(2);
		const before = tree(root);
		const link = readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8");
		let swapped = 0;
		let failed: unknown;
		try {
			writeDraftInPlace(plan.out, root, partial, undefined, {
				onStep: (step, path) => {
					// the first file is in place when the second fails; the files it will change are set aside beside the draft
					if (step === "swap" && ++swapped === 2) {
						expect(tree(root)).not.toEqual(before);
						expect(asideBeside(root)).toHaveLength(1);
						throw new Error(`cannot write ${path}`);
					}
				},
			});
		} catch (e) {
			failed = e;
		}
		expect((failed as Error).message).toContain("cannot write");
		expectUntouched(root, before);
		expect(readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8")).toBe(link);
		expect(asideBeside(root)).toEqual([]);
	});

	test("whose read-back does not pass is put back, and DraftWriteUnverified says why", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		const before = tree(root);
		let failed: unknown;
		try {
			writeDraftInPlace(plan.out, root, partial, undefined, {
				check: () => ({ ok: false, why: "first difference near x" }),
			});
		} catch (e) {
			failed = e;
		}
		expect(failed).toBeInstanceOf(DraftWriteUnverified);
		expectUntouched(root, before);
		expect(asideBeside(root)).toEqual([]);
	});

	test("a big write (replace, drop, add, a new folder) that fails after it has begun is put back too", () => {
		const p = started();
		const { out, partial, root } = bigWrite(p);
		const before = tree(root);
		let failed: unknown;
		try {
			writeDraftInPlace(out, root, partial, undefined, {
				check: () => ({ ok: false, why: "nope" }),
			});
		} catch (e) {
			failed = e;
		}
		expect(failed).toBeInstanceOf(DraftWriteUnverified);
		expectUntouched(root, before);
		expect(existsSync(join(root, "media"))).toBe(false);
		expect(asideBeside(root)).toEqual([]);
	});

	test("that cannot be put back keeps the folder it set aside, names it, and restoreFromBackup puts the draft back from it", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		const before = tree(root);
		let swapped = 0;
		let failed: unknown;
		let lost: string | undefined;
		try {
			writeDraftInPlace(plan.out, root, partial, undefined, {
				onStep: (step) => {
					if (step === "swap" && ++swapped === 2) {
						// the restore refuses a folder that lost a file, before it changes anything: put the file back by hand
						// afterwards, as a person would from a copy
						const [aside] = asideBeside(root);
						lost = join(aside as string, partial.files[0] as string);
						writeFileSync(`${lost}.hold`, readFileSync(lost));
						rmSync(lost);
						throw new Error("cannot write");
					}
				},
			});
		} catch (e) {
			failed = e;
		}
		expect(failed).toBeInstanceOf(DraftWriteBrokeOff);
		const broke = failed as DraftWriteBrokeOff;
		const [aside] = asideBeside(root);
		// the folder it names is the one set aside; it is the only copy of the files, so it stays and is reported
		expect(broke.backup).toBe(aside as string);
		expect(leftoverOldFolders(root)).toEqual([aside as string]);
		expect(besideDraft(root)).toEqual([basename(aside as string)]);
		// the folder holds the files as they were: with the lost file back, the draft goes back from it
		renameSync(`${lost}.hold`, lost as string);
		restoreFromBackup(aside as string, root, () => undefined);
		expect(tree(root)).toEqual(before);
		rmSync(aside as string, { recursive: true });
	});

	test("a history's first write keeps the new-folder way whatever its backup option says", () => {
		const p = draftProject();
		const ino = statSync(p.draft).ino;
		const first = write(p, withOpacity(p.doc, 0.5), {
			start: true,
			backup: "none",
		});
		expect(first.written).toBe(true);
		expect(first.backup).toBeNull();
		// a new folder took the draft's place: nothing went in file by file
		expect(statSync(p.draft).ino).not.toBe(ino);
		expect(asideBeside(p.draft)).toEqual([]);
	});

	test("a folder a killed write left is reported, never removed, and a later write leaves it", () => {
		const p = started();
		const { plan, partial, root } = planned(p, withOpacity(p.doc, 0.7));
		const gone = spawnSync("true").pid;
		const left = join(
			dirname(root),
			`.${basename(root)}.fishcut-aside-${gone}-abcdef12`,
		);
		mkdirSync(left);
		writeFileSync(join(left, "fishcut-backup.json"), "{}");
		expect(leftoverOldFolders(root)).toEqual([left]);
		writeDraftInPlace(plan.out, root, partial, undefined);
		expect(existsSync(join(left, "fishcut-backup.json"))).toBe(true);
		expect(leftoverOldFolders(root)).toEqual([left]);
		rmSync(left, { recursive: true });
	});

	test("through syncDraft: a read-back that does not pass leaves the draft, link.json and the next write as if it never ran", () => {
		const p = started();
		const bad = structuredClone(p.doc);
		const sound = bad.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "audio");
		if (!sound) throw new Error("the synthetic draft has a sound 조각");
		(sound.props as Record<string, unknown>).x = 0.5;
		const before = tree(p.draft);
		const link = readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8");
		const ino = statSync(p.draft).ino;
		const backups = readdirSync(projectBackupsDir(p.dir));
		let error: unknown;
		try {
			write(p, bad, { backup: "none", reason: "replay" });
		} catch (e) {
			error = e;
		}
		expect((error as DraftSyncError).code).toBe("draft_unverified");
		expect((error as Error).message).toContain("put back as it was");
		expectUntouched(p.draft, before);
		expect(asideBeside(p.draft)).toEqual([]);
		expect(readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8")).toBe(link);
		expect(statSync(p.draft).ino).toBe(ino);
		expect(readdirSync(projectBackupsDir(p.dir))).toEqual(backups);
		expect(write(p, withOpacity(p.doc, 0.8), { backup: "none" }).written).toBe(
			true,
		);
	});

	test.skipIf(process.getuid?.() === 0)(
		"through syncDraft with a real failure: the folder it set aside is named, kept and reported, and restoreDraft puts the draft back",
		() => {
			const p = started();
			const timelineDir = join(p.draft, dirname(TIMELINE));
			const before = tree(p.draft);
			let error: unknown;
			// a folder that cannot be written: the file in it cannot be replaced, nor put back
			chmodSync(timelineDir, 0o555);
			try {
				write(p, withOpacity(p.doc, 0.7), { backup: "none" });
			} catch (e) {
				error = e;
			} finally {
				chmodSync(timelineDir, 0o755);
			}
			const [aside] = asideBeside(p.draft);
			expect(aside).toBeDefined();
			expect((error as DraftSyncError).code).toBe("draft_rollback_failed");
			expect((error as Error).message).toContain(aside as string);
			expect((error as Error).message).toContain("restoreDraft");
			expect(leftoverOldFolders(p.draft)).toEqual([aside as string]);
			restoreDraft(aside as string, p.draft, { holders: [] });
			expect(tree(p.draft)).toEqual(before);
			rmSync(aside as string, { recursive: true });
		},
	);
});
