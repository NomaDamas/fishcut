// `syncDraft`, the one write of a draft project's document into its CapCut draft (#1376, #1416): a write that fails
// leaves the draft folder and link.json as they were (synthetic draft, fake media, no lsof).
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { VideoDocument } from "../../document/index.ts";
import { draftToDocument } from "../document.ts";
import { SYNTHETIC_MEDIA, syntheticDrafts } from "../synthetic-drafts.ts";
import { readDraftFolder } from "./draft-folder.ts";
import {
	DRAFT_LINK_FILE,
	DraftSyncError,
	draftLinkOf,
	draftReadStamp,
	lockDraftProject,
	mediaByStat,
	readDraftLinkState,
	startDraftProject,
	syncDraft,
	thisMacCache,
} from "./draft-sync.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-sync-write-test-"));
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
/** A copy of the synthetic draft and a draft project that writes it. */
function draftProject(): { draft: string; dir: string; doc: VideoDocument } {
	const draft = join(temp, "drafts", `fishcut-test-sync-${n}`);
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

/** Every file of a folder and its bytes. */
function snapshot(dir: string): Map<string, string> {
	const out = new Map<string, string>();
	const walk = (d: string, rel: string) => {
		for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const r = rel === "" ? e.name : `${rel}/${e.name}`;
			if (e.isDirectory()) walk(join(d, e.name), r);
			else out.set(r, readFileSync(join(d, e.name), "base64"));
		}
	};
	walk(dir, "");
	return out;
}

describe("a write that does not read back", () => {
	test("leaves the draft and link.json as they were, and never says to remove the draft", () => {
		const p = draftProject();
		// a picture position on a sound 조각: CapCut's sound 조각 has no clip, so the written draft reads back otherwise
		const doc = structuredClone(p.doc);
		const sound = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "audio");
		if (!sound) throw new Error("the synthetic draft has a sound 조각");
		(sound.props as Record<string, unknown>).x = 0.5;
		const before = snapshot(p.draft);
		const link = readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8");
		let error: unknown;
		try {
			// a replay: the judgement (#1482) would refuse this Fishcut-only value before the write as a change
			syncDraft(p.dir, doc, {
				backup: "none",
				holders: [],
				cacheRoots: [],
				reason: "replay",
			});
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(DraftSyncError);
		expect((error as DraftSyncError).code).toBe("draft_unverified");
		expect((error as Error).message).not.toMatch(/\bremove\b/);
		expect((error as Error).message).toContain("put back as it was");
		expect(snapshot(p.draft)).toEqual(before);
		expect(readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8")).toBe(link);
		// nothing of the write is left beside the draft
		expect(
			readdirSync(dirname(p.draft)).filter((x) => x.startsWith(".")),
		).toEqual([]);
	});

	test("a first write into a new folder that does not read back leaves no folder, and says so (#1416)", () => {
		const source = join(temp, "drafts", `fishcut-test-sync-${n}`);
		const draft = join(temp, "drafts", `fishcut-test-sync-new-${n}`);
		const dir = join(temp, "projects", `p${n++}`);
		cpSync(join(temp, "src", "synthetic-basic"), source, { recursive: true });
		const folder = readDraftFolder(source);
		const doc = JSON.parse(
			JSON.stringify(
				draftToDocument(folder, {
					media: mediaByStat,
					cache: thisMacCache([]),
				}).doc,
			),
		) as VideoDocument;
		startDraftProject(dir, { draft, source: folder, doc, documentId: doc.id });
		const sound = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "audio");
		if (!sound) throw new Error("the synthetic draft has a sound 조각");
		(sound.props as Record<string, unknown>).x = 0.5;
		let error: unknown;
		try {
			// a replay: the judgement (#1482) would refuse this Fishcut-only value before the write as a change
			syncDraft(dir, doc, {
				backup: "none",
				holders: [],
				cacheRoots: [],
				reason: "replay",
			});
		} catch (e) {
			error = e;
		}
		expect((error as DraftSyncError).code).toBe("draft_unverified");
		expect((error as Error).message).not.toContain("put back");
		expect((error as Error).message).toContain("not left");
		expect(existsSync(draft)).toBe(false);
	});

	// #1416 (d9171884f, d0ddc0141): a failed replay cannot advance the saved document or link.
	test("a read-back failure at any generated unsupported coordinate restores the same prior draft and link", () => {
		const p = draftProject();
		const before = snapshot(p.draft);
		const link = readFileSync(join(p.dir, DRAFT_LINK_FILE));
		for (let step = 1; step <= 5; step++) {
			const doc = structuredClone(p.doc);
			const sound = doc.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.kind === "audio");
			if (!sound) throw new Error("missing fixture audio");
			(sound.props as Record<string, unknown>).x = step / 10;
			expect(() =>
				syncDraft(p.dir, doc, {
					backup: "none",
					holders: [],
					cacheRoots: [],
					reason: "replay",
				}),
			).toThrow(/draft was put back/);
			expect(snapshot(p.draft)).toEqual(before);
			expect(readFileSync(join(p.dir, DRAFT_LINK_FILE))).toEqual(link);
		}
	});

	test("a write that reads back changes the draft and records its timeline", () => {
		const p = draftProject();
		const doc = structuredClone(p.doc);
		const video = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "video");
		if (!video) throw new Error("the synthetic draft has a video 조각");
		(video.props as Record<string, unknown>).opacity = 0.5;
		const link = readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8");
		const r = syncDraft(p.dir, doc, {
			backup: "none",
			holders: [],
			cacheRoots: [],
		});
		expect(r).toMatchObject({ written: true, verified: true });
		expect(readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8")).not.toBe(link);
	});
});

describe("link.json has one builder (#1516)", () => {
	/** The bytes `draftLinkOf` gives: a writer that adds, drops or reorders a field on its own differs from them. */
	const built = (draft: string, folder: string, documentId?: string) =>
		`${JSON.stringify(draftLinkOf(draft, readDraftFolder(folder), documentId), null, 2)}\n`;

	test("the start of a draft project writes what draftLinkOf builds", () => {
		const p = draftProject();
		expect(readFileSync(join(p.dir, DRAFT_LINK_FILE), "utf8")).toBe(
			built(p.draft, p.draft, p.doc.id),
		);
	});

	test("a --out history names its source until the first write, and the write rebuilds the link from the new draft", () => {
		const source = join(temp, "drafts", `fishcut-test-sync-${n}`);
		const draft = join(temp, "drafts", `fishcut-test-sync-out-${n}`);
		const dir = join(temp, "projects", `p${n++}`);
		cpSync(join(temp, "src", "synthetic-basic"), source, { recursive: true });
		const folder = readDraftFolder(source);
		const doc = JSON.parse(
			JSON.stringify(
				draftToDocument(folder, {
					media: mediaByStat,
					cache: thisMacCache([]),
				}).doc,
			),
		) as VideoDocument;
		startDraftProject(dir, { draft, source: folder, doc, documentId: doc.id });
		expect(readFileSync(join(dir, DRAFT_LINK_FILE), "utf8")).toBe(
			built(draft, source, doc.id),
		);
		expect(JSON.parse(built(draft, source, doc.id)).source).toBeDefined();
		const video = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "video");
		if (!video) throw new Error("the synthetic draft has a video 조각");
		(video.props as Record<string, unknown>).opacity = 0.5;
		const r = syncDraft(dir, doc, {
			backup: "none",
			holders: [],
			cacheRoots: [],
		});
		expect(r).toMatchObject({ written: true, verified: true });
		expect(readFileSync(join(dir, DRAFT_LINK_FILE), "utf8")).toBe(
			built(draft, draft, doc.id),
		);
		expect(JSON.parse(built(draft, draft, doc.id)).source).toBeUndefined();
	});
});

describe("the read stamp of a draft (#1516)", () => {
	const stampOf = (draft: string) => draftReadStamp(readDraftFolder(draft));

	test("two reads of the same draft have the same stamp; a JSON value, a file or an empty folder changes it", () => {
		const { draft } = draftProject();
		const first = stampOf(draft);
		expect(stampOf(draft)).toBe(first);
		expect(first).toMatch(/^[0-9a-f]{64}$/);
		const meta = join(draft, "draft_meta_info.json");
		const before = readFileSync(meta, "utf8");
		writeFileSync(meta, before.replace("{", '{"saved":1,'));
		expect(stampOf(draft)).not.toBe(first);
		writeFileSync(meta, before);
		expect(stampOf(draft)).toBe(first);
		writeFileSync(join(draft, "extra.bin"), "x");
		const withFile = stampOf(draft);
		expect(withFile).not.toBe(first);
		rmSync(join(draft, "extra.bin"));
		mkdirSync(join(draft, "made-meanwhile"));
		expect(stampOf(draft)).not.toBe(first);
	});

	test("the bytes of a file that is not JSON are not in it: the write copies those from the draft as it is", () => {
		const { draft } = draftProject();
		writeFileSync(join(draft, "draft_cover.jpg"), "old cover");
		const first = stampOf(draft);
		writeFileSync(join(draft, "draft_cover.jpg"), "new cover");
		expect(stampOf(draft)).toBe(first);
	});
});

describe("draft link diagnostics", () => {
	test("distinguishes a missing link from malformed JSON", () => {
		const dir = join(temp, "link-state", `l${n++}`);
		mkdirSync(dir, { recursive: true });
		expect(readDraftLinkState(dir)).toEqual({});
		writeFileSync(join(dir, DRAFT_LINK_FILE), "not json");
		expect(readDraftLinkState(dir).error?.code).toBe("draft_link_corrupt");
	});
});

// #1416 (9196457ac): emulate a filesystem without hard links in a child so the filesystem mock stays local.
test("a volume that refuses hard links still admits exactly one editor across repeated acquisitions", () => {
	const child = `
		import { mock } from "bun:test";
		import assert from "node:assert/strict";
		import * as fs from "node:fs";
		const [dir, module] = process.argv.slice(1);
		const actual = {...fs};
		let code = "ENOTSUP";
		let calls = 0;
		mock.module("node:fs", () => ({...actual, linkSync() {
			calls++;
			throw Object.assign(new Error("hard links unavailable"), {code});
		}}));
		const { lockDraftProject } = await import(module);
		for (code of ["ENOTSUP", "EPERM", "EOPNOTSUPP"]) {
			const previous = calls;
			const release = lockDraftProject(dir, "synthetic");
			assert.ok(calls > previous);
			assert.equal(actual.readFileSync(dir + "/edit.lock", "utf8").trim(), String(process.pid));
			assert.throws(() => lockDraftProject(dir, "second"), {code: "draft_busy"});
			release();
			assert.deepEqual(actual.readdirSync(dir), []);
		}
	`;
	const dir = join(temp, "volume-without-links");
	mkdirSync(dir);
	const result = Bun.spawnSync([
		process.execPath,
		"-e",
		child,
		"--",
		dir,
		join(import.meta.dir, "draft-sync.ts"),
	]);
	expect(result.exitCode, result.stderr.toString()).toBe(0);
});

describe("the edit lock of a draft project", () => {
	test("a lock file that holds no pid yet (its writer is between create and write) is not taken over (#1416)", () => {
		const dir = join(temp, "locks", `l${n++}`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "edit.lock"), "");
		let error: unknown;
		try {
			lockDraftProject(dir, "the draft")();
		} catch (e) {
			error = e;
		}
		expect((error as DraftSyncError | undefined)?.code).toBe("draft_busy");
		expect(readFileSync(join(dir, "edit.lock"), "utf8")).toBe("");
	});

	const busyOf = (dir: string): string | undefined => {
		try {
			lockDraftProject(dir, "the draft")();
		} catch (e) {
			if (e instanceof DraftSyncError) return e.code;
			throw e;
		}
		return undefined;
	};

	test("a stale lock is taken over by one process at a time: while another holds the break file, the stale lock is left alone (#1416)", () => {
		const dir = join(temp, "locks", `l${n++}`);
		mkdirSync(dir, { recursive: true });
		const file = join(dir, "edit.lock");
		writeFileSync(file, "99999\n");
		// the process taking over the stale lock right now (a live pid)
		writeFileSync(join(dir, "edit.lock.break"), `${process.ppid}\n`);
		expect(busyOf(dir)).toBe("draft_busy");
		expect(readFileSync(file, "utf8")).toBe("99999\n");
	});

	// #1416 (bcd95c922, 326751d1e): a stale owner is replaced only when no live takeover holds the lock.
	test("contending owners preserve the active lock; returning from the critical section releases it", () => {
		for (const owner of [process.pid, process.ppid, 99999]) {
			for (const taker of [process.ppid, 99999]) {
				const dir = join(temp, "locks", `property-${owner}-${taker}`);
				mkdirSync(dir, { recursive: true });
				const lock = join(dir, "edit.lock");
				writeFileSync(lock, `${owner}\n`);
				writeFileSync(`${lock}.break`, `${taker}\n`);
				if (owner === 99999 && taker === 99999) {
					const release = lockDraftProject(dir, "synthetic");
					expect(readFileSync(lock, "utf8").trim()).toBe(String(process.pid));
					expect(busyOf(dir)).toBe("draft_busy");
					release();
					expect(existsSync(lock)).toBe(false);
				} else {
					expect(busyOf(dir)).toBe("draft_busy");
					expect(readFileSync(lock, "utf8")).toBe(`${owner}\n`);
				}
			}
		}
	});

	test("a break file whose process is gone does not block the takeover (#1416)", () => {
		const dir = join(temp, "locks", `l${n++}`);
		mkdirSync(dir, { recursive: true });
		const file = join(dir, "edit.lock");
		writeFileSync(file, "99999\n");
		const brk = join(dir, "edit.lock.break");
		writeFileSync(brk, "99999\n");
		const release = lockDraftProject(dir, "the draft");
		expect(readFileSync(file, "utf8").trim()).toBe(String(process.pid));
		expect(existsSync(brk)).toBe(false);
		release();
	});

	test("a lock that moves while it is read (gone between the create and the read) answers draft_busy, not a raw error (#1416)", () => {
		const dir = join(temp, "locks", `l${n++}`);
		mkdirSync(dir, { recursive: true });
		// the name exists for the create (EEXIST) and every read of it finds nothing (ENOENT), every time
		symlinkSync(join(dir, "gone"), join(dir, "edit.lock"));
		expect(busyOf(dir)).toBe("draft_busy");
	});
});
