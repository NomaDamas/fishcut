// The backups of a draft project (`<project>/backups/`, #1480): start backups (the draft before the first write of a
// history) are kept apart from the others and outlive any number of edits. Synthetic draft, fake media, no lsof.
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { VideoDocument } from "../../document/index.ts";
import { draftToDocument } from "../document.ts";
import { SYNTHETIC_MEDIA, syntheticDrafts } from "../synthetic-drafts.ts";
import { readDraftFolder } from "./draft-folder.ts";
import {
	type DraftSyncError,
	mediaByStat,
	PROJECT_BACKUPS_KEPT,
	PROJECT_START_BACKUPS_KEPT,
	projectBackupsDir,
	START_BACKUP_SUFFIX,
	type SyncOptions,
	startDraftProject,
	syncDraft,
	thisMacCache,
} from "./draft-sync.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-sync-backups-test-"));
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

let n = 0;
function draftProject(): { draft: string; dir: string; doc: VideoDocument } {
	const draft = join(temp, "drafts", `fishcut-test-backups-${n}`);
	const dir = join(temp, "projects", `p${n++}`);
	cpSync(join(temp, "src", "synthetic-basic"), draft, { recursive: true });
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

const kinds = (dir: string) => {
	const all = readdirSync(projectBackupsDir(dir)).sort();
	return {
		start: all.filter((x) => x.endsWith(START_BACKUP_SUFFIX)),
		other: all.filter((x) => !x.endsWith(START_BACKUP_SUFFIX)),
	};
};

// #1480 (0b03e03c9, 6e3772116, f2ffca415), #1839 (c5b27218a): compare pruning to two FIFO lists.
test("interleaved starts and ordinary edits keep the newest members of each history", () => {
	for (const every of [2, 3, 4]) {
		const p = draftProject();
		const starts: string[] = [];
		const ordinary: string[] = [];
		for (let i = 0; i < 15; i++) {
			const start = i % every === 0;
			const result = write(p, withOpacity(p.doc, (i + 1) / 20), { start });
			const name = result.backup?.split("/").at(-1);
			if (!name) throw new Error(`edit ${i} has no backup`);
			(start ? starts : ordinary).push(name);
			expect(kinds(p.dir)).toEqual({
				start: starts.slice(-PROJECT_START_BACKUPS_KEPT).sort(),
				other: ordinary.slice(-PROJECT_BACKUPS_KEPT).sort(),
			});
		}
	}
});

describe("start backups", () => {
	test("a fourth start removes only the oldest start; ordinary backups are counted apart", () => {
		const p = draftProject();
		const first = write(p, withOpacity(p.doc, 0.5), { start: true });
		expect(first.backup?.endsWith(START_BACKUP_SUFFIX)).toBe(true);
		for (let i = 0; i < PROJECT_BACKUPS_KEPT + 2; i++)
			write(p, withOpacity(p.doc, 0.1 + i / 20));
		expect(kinds(p.dir).start).toHaveLength(1);
		expect(kinds(p.dir).other).toHaveLength(PROJECT_BACKUPS_KEPT);
		const starts = [first.backup as string];
		for (let i = 0; i < PROJECT_START_BACKUPS_KEPT; i++)
			starts.push(
				write(p, withOpacity(p.doc, 0.6 + i / 20), { start: true })
					.backup as string,
			);
		// all in the same second: -2, -3 ... keep their order, and no name is used twice
		expect(new Set(starts).size).toBe(starts.length);
		const left = kinds(p.dir);
		expect(left.start).toEqual(
			starts
				.slice(1)
				.map((s) => s.split("/").at(-1) as string)
				.sort(),
		);
		expect(left.other).toHaveLength(PROJECT_BACKUPS_KEPT);
	});

	test("a first write that is refused leaves an ordinary backup and uses no start slot", () => {
		const p = draftProject();
		// a picture position on a sound 조각 does not read back (see draft-sync-write.test.ts)
		const bad = structuredClone(p.doc);
		const sound = bad.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "audio");
		if (!sound) throw new Error("the synthetic draft has a sound 조각");
		(sound.props as Record<string, unknown>).x = 0.5;
		let error: unknown;
		try {
			// a replay: the judgement (#1482) would refuse this Fishcut-only value before any backup as a change
			write(p, bad, { start: true, reason: "replay" });
		} catch (e) {
			error = e;
		}
		expect((error as DraftSyncError).code).toBe("draft_unverified");
		expect(kinds(p.dir)).toEqual({
			start: [],
			other: [expect.any(String)],
		});
		const ok = write(p, withOpacity(p.doc, 0.5), { start: true });
		expect(ok.written).toBe(true);
		expect(kinds(p.dir).start).toHaveLength(1);
		expect(kinds(p.dir).other).toHaveLength(1);
	});

	test("a start whose draft already says what the document says still keeps the draft as a start backup", () => {
		const p = draftProject();
		const before = readFileSync(join(p.draft, "draft_info.json"), "utf8");
		const r = write(p, p.doc, { start: true });
		expect(r.written).toBe(false);
		expect(r.backup?.endsWith(START_BACKUP_SUFFIX)).toBe(true);
		expect(
			readFileSync(join(r.backup as string, "draft_info.json"), "utf8"),
		).toBe(before);
		// not a start: nothing to write, no backup
		expect(write(p, p.doc).backup).toBeNull();
	});

	test("--backup-dir (next-to-draft) makes no start backup in the project", () => {
		const p = draftProject();
		const chosen = join(temp, `chosen-${n++}`);
		const r = write(p, withOpacity(p.doc, 0.5), {
			backup: "next-to-draft",
			backupDir: chosen,
			start: true,
		});
		expect(r.backup?.startsWith(chosen)).toBe(true);
		expect(r.backup?.endsWith(START_BACKUP_SUFFIX)).toBe(false);
		expect(readdirSync(chosen)).toHaveLength(1);
		expect(() => readdirSync(projectBackupsDir(p.dir))).toThrow();
	});
});
