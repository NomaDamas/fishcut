// The commit guard's judgement and copy-in (#1482): `syncDraft` refuses a change that would land only in fishcut.json
// before any backup, writes a replay with a warning, and copies a file the document names inside the draft from the
// project at the write that needs it. Synthetic draft, fake media, no lsof.
import { afterAll, describe, expect, test } from "bun:test";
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
import { dirname, join } from "node:path";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../../commands/index.ts";
import type { VideoDocument } from "../../document/index.ts";
import { kinds } from "../../test/fixtures/sample-document.ts";
import { draftToDocument } from "../document.ts";
import { MEDIA_DIR } from "../readable-media.ts";
import { SYNTHETIC_MEDIA, syntheticDrafts } from "../synthetic-drafts.ts";
import { draftBatch } from "./draft-batch.ts";
import { readDraftFolder } from "./draft-folder.ts";
import {
	DRAFT_LINK_FILE,
	type DraftSyncError,
	draftOfDocument,
	mediaByStat,
	projectBackupsDir,
	type SyncOptions,
	startDraftProject,
	syncDraft,
	thisMacCache,
} from "./draft-sync.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-sync-judgement-test-"));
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
function draftProject(): { draft: string; dir: string; doc: VideoDocument } {
	const draft = join(temp, "drafts", `fishcut-test-judge-${n}`);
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

/** Every file under a folder and its bytes ("" when the folder is not there). */
function snapshot(dir: string): string {
	if (!existsSync(dir)) return "";
	const out: string[] = [];
	const walk = (d: string, rel: string) => {
		for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const r = rel === "" ? e.name : `${rel}/${e.name}`;
			if (e.isDirectory()) walk(join(d, e.name), r);
			else out.push(`${r}:${readFileSync(join(d, e.name), "base64")}`);
		}
	};
	walk(dir, "");
	return out.join("\n");
}

function edited(doc: VideoDocument, commands: Command[]): VideoDocument {
	const r = runner.apply(doc, commands, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

const options = (more: Partial<SyncOptions> = {}): SyncOptions => ({
	backup: "project",
	holders: [],
	cacheRoots: [],
	...more,
});

const muteOf = (doc: VideoDocument, muted: boolean): Command => ({
	type: "track.set",
	params: {
		track_id: doc.tracks.find((t) => t.type === "audio")?.id ?? "",
		muted,
	},
});

describe("the commit guard's judgement (#1482)", () => {
	test("refused changes leave the draft, link.json and backups/ as they were, however many", () => {
		const p = draftProject();
		const draft = snapshot(p.draft);
		const link = readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8");
		const backups = snapshot(projectBackupsDir(p.dir));
		for (let i = 0; i < 3; i++) {
			let error: unknown;
			try {
				syncDraft(
					p.dir,
					edited(p.doc, [muteOf(p.doc, true)]),
					options({ start: i === 0 }),
				);
			} catch (e) {
				error = e;
			}
			expect((error as DraftSyncError).code).toBe("draft_unsupported");
			expect((error as Error).message).toContain(
				"the edit would change only fishcut.json",
			);
		}
		expect(snapshot(p.draft)).toBe(draft);
		expect(readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8")).toBe(link);
		expect(snapshot(projectBackupsDir(p.dir))).toBe(backups);
	});

	test("the same document as a replay is written, and the answer carries the warning", () => {
		const p = draftProject();
		const r = syncDraft(
			p.dir,
			edited(p.doc, [muteOf(p.doc, true)]),
			options({ reason: "replay" }),
		);
		expect(r.written).toBe(true);
		expect(r.files).toEqual(["fishcut.json"]);
		expect(r.warnings).toHaveLength(1);
		expect(r.warnings[0]).toContain("only fishcut.json changes");
	});

	test("judgeFrom: only this change is judged, not a job's result that waits in the history", () => {
		const p = draftProject();
		// the waiting result changes CapCut's files (a rename); this change is Fishcut-only
		const waiting = edited(p.doc, [
			{ type: "document.set_name", params: { name: "fishcut-test-renamed" } },
		]);
		const next = edited(waiting, [muteOf(waiting, true)]);
		expect(() => syncDraft(p.dir, next, options())).not.toThrow();
		const q = draftProject();
		const waiting2 = edited(q.doc, [
			{ type: "document.set_name", params: { name: "fishcut-test-renamed" } },
		]);
		const next2 = edited(waiting2, [muteOf(waiting2, true)]);
		let error: unknown;
		try {
			syncDraft(q.dir, next2, options({ judgeFrom: waiting2 }));
		} catch (e) {
			error = e;
		}
		expect((error as DraftSyncError).code).toBe("draft_unsupported");
	});
});

describe("copy-in from the draft's state (#1482)", () => {
	test("a placed file named inside the draft is copied from the project at the write that needs it", () => {
		const p = draftProject();
		mkdirSync(join(p.dir, "media", "imported"), { recursive: true });
		writeFileSync(
			join(p.dir, "media", "imported", "fake-new.mp4"),
			"fake new clip",
		);
		const sha = "ab12cd34".padEnd(64, "0");
		const commands: Command[] = [
			{
				type: "segment.insert",
				params: {
					id: "seg_new",
					to: "new_overlay",
					new_track_id: "trk_new",
					at_us: 0,
					duration_us: 1_000_000,
					asset: {
						id: "asset_new",
						kind: "video",
						name: "fake-new.mp4",
						source: {
							root: "project",
							path: "media/imported/fake-new.mp4",
							sha256: sha,
						},
						props: {
							duration_us: 1_000_000,
							width: 100,
							height: 100,
							has_audio: false,
						},
					},
				},
			},
		];
		const donor = readDraftFolder(p.draft);
		const batch = draftBatch(p.doc, commands, {
			apply: (d, c) => {
				const r = runner.apply(d, [...c], { actor: "human" });
				return r.ok ? r.doc : undefined;
			},
			write: (d) => draftOfDocument(d, donor, []),
			read: (out) =>
				draftToDocument(out, {
					media: (ref) => ({ rel: ref.path, sha256: "f".repeat(64) }),
				}).doc as VideoDocument,
		});
		const next = edited(p.doc, [...batch.commands]);
		const rel = `${MEDIA_DIR}/fake-new-ab12cd34.mp4`;
		const r = syncDraft(p.dir, next, options());
		expect(r.files).toContain(rel);
		expect(readFileSync(join(p.draft, rel), "utf8")).toBe("fake new clip");
		// the next write finds it there: no second copy
		const again = syncDraft(
			p.dir,
			edited(next, [
				{ type: "document.set_name", params: { name: "fishcut-test-x" } },
			]),
			options(),
		);
		expect(again.files).not.toContain(rel);
	});
});
