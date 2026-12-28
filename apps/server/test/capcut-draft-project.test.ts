// A draft project in the daemon (#1376): a change made on the screen reaches the CapCut draft the same way a
// `./fishcut capcut` edit does (packages/core/capcut/draft/draft-sync.ts). The draft is written before the history takes the
// change; a draft CapCut changed or has open is never written and the change is not kept; the history is kept on disk,
// so undo goes on after the daemon restarts; the draft's media are linked into the project for the preview. All values
// plainly fake (the synthetic draft of packages/core/capcut/synthetic-drafts.ts).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	draftHolders,
	type Holder,
	lockDraftProject,
	mediaByStat,
	readDraftLink,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { diffDocuments } from "@fishcut/core/commands";
import {
	DOCUMENT_VERSION,
	type Keyframe,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { saveHistory } from "@fishcut/core/history/saved";
import { sourceTime } from "@fishcut/core/planner";
import { audioDocument } from "../../../packages/core/test/fixtures/audio-document.ts";
import { refreshAssetFacts } from "../src/asset-facts.ts";
import { Daemon } from "../src/daemon.ts";
import { MediaCache } from "../src/media-cache.ts";
import type { ProjectEvent } from "../src/project.ts";

// each write reads, backs up, writes and reads back a draft and asks lsof whether CapCut has it open
const SLOW = 60_000;

let root: string;
let src: string;
let mediaDir: string;
let daemon: Daemon;
let token = "";

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };

/** Over the Unix socket: a client on this machine (the CLI). */
async function local(path: string, body?: unknown): Promise<Answer> {
	const r = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: r.status, body: await r.json() };
}

/** Over the port with the token: the screen. */
async function screen(path: string, body?: unknown): Promise<Answer> {
	const r = await fetch(`${daemon.url}${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		headers: { authorization: `Bearer ${token}` },
	});
	return { status: r.status, body: await r.json() };
}

/** Drafts whose `lsof` answers a test holds back (`holdLookups`), and how many lookups waited on each. */
const heldBack = new Map<string, { gate: Promise<void>; asked: number }>();

/** Drafts whose `lsof` gives no answer (missing, or out of time). */
const unanswered = new Set<string>();

/** The daemon's holder lookup: `lsof`, after the test lets it go for a draft it holds. */
async function lookupHolders(
	draft: string,
): Promise<readonly Holder[] | undefined> {
	const held = heldBack.get(draft);
	if (held) {
		held.asked++;
		await held.gate;
	}
	if (unanswered.has(draft)) return undefined;
	return draftHolders(draft);
}

/** Held `lsof` answers for one draft: `release` lets them go, `asked` counts the lookups that waited. */
interface HeldLookups {
	release: () => void;
	asked: () => number;
}

function holdLookups(draft: string): HeldLookups {
	let open!: () => void;
	const held = {
		gate: new Promise<void>((r) => {
			open = r;
		}),
		asked: 0,
	};
	heldBack.set(draft, held);
	return {
		release: () => {
			heldBack.delete(draft);
			open();
		},
		asked: () => held.asked,
	};
}

/** Waits until `lsof` sees a process with files of the draft open (a holder just started). */
async function untilHeld(draft: string): Promise<void> {
	for (let i = 0; i < 100; i++) {
		if (((await draftHolders(draft)) ?? []).length > 0) return;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error(`no process came to hold ${draft}`);
}

function startDaemon(): void {
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		gitSha: "test",
		draftHolders: lookupHolders,
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
}

let n = 0;
/** A fresh copy of the synthetic draft and its draft project, opened in the daemon. */
async function draftProject(
	from: string = src,
	/** Holds the draft's `lsof` answers from before the open (`holdLookups`). */
	hold = false,
): Promise<{
	draft: string;
	dir: string;
	id: string;
	segment: string;
	lookups: HeldLookups | undefined;
}> {
	const draft = join(root, "drafts", `fishcut-test-screen-${n}`);
	const dir = join(root, "projects", `p${n++}`);
	cpSync(join(from, "synthetic-basic"), draft, { recursive: true });
	const lookups = hold ? holdLookups(draft) : undefined;
	const folder = readDraftFolder(draft);
	const { doc } = draftToDocument(folder, {
		media: mediaByStat,
		cache: thisMacCache(),
	});
	const plain = JSON.parse(JSON.stringify(doc)) as VideoDocument;
	startDraftProject(dir, {
		draft,
		source: folder,
		doc: { ...plain, id: crypto.randomUUID() },
		documentId: plain.id,
	});
	const opened = await local("/api/projects/open", { path: dir });
	expect(opened.body.error).toBeUndefined();
	const segment = plain.tracks
		.filter((t) => t.type === "visual")
		.flatMap((t) => t.segments)
		.find((s) => s.kind === "video")?.id as string;
	return { draft, dir, id: opened.body.project.id, segment, lookups };
}

/** The opacity of a 조각 as CapCut's own files say it (read back by the codec). */
function opacityInDraft(draft: string, segment: string): unknown {
	const { doc } = draftToDocument(readDraftFolder(draft), {
		media: mediaByStat,
		cache: thisMacCache(),
	});
	return doc.tracks.flatMap((t) => t.segments).find((s) => s.id === segment)
		?.props.opacity;
}

const opacity = (segment: string, value: number) => ({
	type: "segment.set_transform",
	params: { segment_id: segment, props: { opacity: value } },
});
const at = (id: string, rest = "") => `/api/projects/${id}${rest}`;

/** The synthetic drafts with their media in `media` (fake bytes), under `dir`. */
function syntheticSource(dir: string, media: string): string {
	mkdirSync(media, { recursive: true });
	for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, f), `fake bytes of ${f}`);
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(dir, rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
	}
	return dir;
}

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-proj.")));
	// A draft's media must not link into this daemon's managed projects folder.
	process.env.FISHCUT_PROJECTS_DIR = join(root, "fishcut-projects");
	mediaDir = join(root, "media");
	src = syntheticSource(join(root, "src"), mediaDir);
	startDaemon();
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

describe("a change made on the screen reaches the CapCut draft", () => {
	test(
		"an edit from the screen writes the draft before the history keeps it; one backup per daemon session, in the project",
		async () => {
			const p = await draftProject();
			const events: ProjectEvent[] = [];
			const off = daemon.projects.get(p.id)?.subscribe((e) => events.push(e));
			const a = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
				label: "투명도",
			});
			expect(a.status).toBe(200);
			expect(a.body.draft).toMatchObject({ written: true, verified: true });
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.5);
			expect(events.map((e) => e.event)).toContain("draft_written");
			// the second write of the session makes no backup
			const b = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.25)],
				label: "투명도",
			});
			expect(b.status).toBe(200);
			expect(b.body.draft.backup).toBeNull();
			expect(readdirSync(join(p.dir, "backups")).length).toBe(1);
			// no backup lands beside the draft (that is the CLI's choice)
			expect(
				readdirSync(join(root, "drafts")).filter((x) =>
					x.includes(".fishcut-backup-"),
				),
			).toEqual([]);
			// undo from the screen writes the draft back
			expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.5);
			off?.();
		},
		SLOW,
	);

	test(
		"a drag (gesture) writes the draft when it is committed, not while it moves",
		async () => {
			const p = await draftProject();
			const before = readFileSync(join(p.draft, "draft_info.json"), "utf8");
			const begin = await screen(at(p.id, "/gesture/begin"), {
				label: "끌기",
			});
			const gid = begin.body.gesture_id;
			for (const v of [0.9, 0.8, 0.7])
				expect(
					(
						await screen(at(p.id, "/gesture/update"), {
							gesture_id: gid,
							commands: opacity(p.segment, v),
						})
					).body.accepted,
				).toBe(true);
			expect(readFileSync(join(p.draft, "draft_info.json"), "utf8")).toBe(
				before,
			);
			const c = await screen(at(p.id, "/gesture/commit"), { gesture_id: gid });
			expect(c.status).toBe(200);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.7);
		},
		SLOW,
	);

	test(
		"a draft CapCut saved meanwhile is not overwritten: 409 draft_changed, the history and the document stay as they were",
		async () => {
			const p = await draftProject();
			expect(
				(
					await screen(at(p.id, "/apply"), {
						commands: [opacity(p.segment, 0.5)],
					})
				).status,
			).toBe(200);
			// CapCut saves: both timeline files change (a value Fishcut does not know about)
			const main = JSON.parse(
				readFileSync(join(p.draft, "Timelines/project.json"), "utf8"),
			).main_timeline_id as string;
			const files = [
				join(p.draft, "draft_info.json"),
				join(p.draft, "Timelines", main, "draft_info.json"),
			];
			for (const f of files) {
				const j = JSON.parse(readFileSync(f, "utf8"));
				j.duration = (j.duration as number) + 1;
				writeFileSync(f, JSON.stringify(j));
			}
			const file = files[1] as string;
			const saved = readFileSync(file, "utf8");
			const undoBefore = (await screen(at(p.id))).body.project.undo.length;
			const docBefore = (await screen(at(p.id))).body.doc;
			const r = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.1)],
			});
			expect(r.status).toBe(409);
			expect(r.body.error.code).toBe("draft_changed");
			expect(r.body.error.message).toContain(
				"changed after Fishcut last wrote it",
			);
			expect(readFileSync(file, "utf8")).toBe(saved);
			const after = (await screen(at(p.id))).body;
			expect(after.project.undo.length).toBe(undoBefore);
			expect(after.doc).toEqual(docBefore);
			// undo is refused the same way: the history does not move
			const u = await screen(at(p.id, "/undo"), {});
			expect(u.status).toBe(409);
			expect((await screen(at(p.id))).body.project.undo.length).toBe(
				undoBefore,
			);
			expect(readFileSync(file, "utf8")).toBe(saved);
		},
		SLOW,
	);

	test(
		"a draft CapCut has open (.locked) is not written: 409 draft_open (retryable), a drag is cancelled, nothing kept",
		async () => {
			const p = await draftProject();
			writeFileSync(join(p.draft, ".locked"), "");
			const before = readFileSync(join(p.draft, "draft_info.json"), "utf8");
			const r = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
			});
			expect(r.status).toBe(409);
			expect(r.body.error).toMatchObject({
				code: "draft_open",
				retryable: true,
			});
			expect(r.body.error.message).toContain(".locked");
			const gid = (await screen(at(p.id, "/gesture/begin"), {})).body
				.gesture_id;
			await screen(at(p.id, "/gesture/update"), {
				gesture_id: gid,
				commands: opacity(p.segment, 0.3),
			});
			const c = await screen(at(p.id, "/gesture/commit"), { gesture_id: gid });
			expect(c.status).toBe(409);
			const now = (await screen(at(p.id))).body;
			expect(now.project.undo.length).toBe(0);
			expect(now.project.gesture).toBeNull();
			expect(readFileSync(join(p.draft, "draft_info.json"), "utf8")).toBe(
				before,
			);
			rmSync(join(p.draft, ".locked"));
			// once CapCut closes the draft the same edit goes through
			expect(
				(
					await screen(at(p.id, "/apply"), {
						commands: [opacity(p.segment, 0.5)],
					})
				).status,
			).toBe(200);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.5);
		},
		SLOW,
	);

	test(
		"a draft whose fishcut.json is of an unknown version is not written: 409 draft_namespace_unknown (not retryable), the folder byte-identical (#1477)",
		async () => {
			const p = await draftProject();
			const file = join(p.draft, "fishcut.json");
			writeFileSync(
				file,
				`${JSON.stringify({ schema: "fishcut.capcut-namespace", version: 2, segments: {} })}\n`,
			);
			const bytes = () =>
				readdirSync(p.draft, { recursive: true, encoding: "utf8" })
					.sort()
					.map((f) => {
						try {
							return [f, readFileSync(join(p.draft, f), "base64")];
						} catch {
							return [f, null];
						}
					});
			const before = bytes();
			const r = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
			});
			expect(r.status).toBe(409);
			expect(r.body.error).toMatchObject({
				code: "draft_namespace_unknown",
				retryable: false,
			});
			expect(r.body.error.message).toContain("fishcut.json");
			expect(bytes()).toEqual(before);
			expect((await screen(at(p.id))).body.project.undo.length).toBe(0);
		},
		SLOW,
	);

	test(
		"the draft write options are only taken from a client on this machine",
		async () => {
			const p = await draftProject();
			const r = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
				capcut: { backup: "none" },
			});
			expect(r.status).toBe(403);
			const bad = await local(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
				capcut: { cache_roots: ["relative/folder"] },
			});
			expect(bad.status).toBe(400);
			expect((await screen(at(p.id))).body.project.undo.length).toBe(0);
			const ok = await local(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
				capcut: { backup: "next-to-draft" },
			});
			expect(ok.status).toBe(200);
			expect(ok.body.draft.backup).toContain(".fishcut-backup-");
			expect(existsSync(ok.body.draft.backup)).toBe(true);
		},
		SLOW,
	);
});

describe("a write in place that cannot be put back (#1857)", () => {
	test.skipIf(process.getuid?.() === 0)(
		"409 draft_rollback_failed (not retryable) names the backup; the change is not kept",
		async () => {
			const p = await draftProject();
			// the first write of the history: a whole backup and a new folder
			const first = await local(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
				capcut: { backup: "project" },
			});
			expect(first.status).toBe(200);
			const events: ProjectEvent[] = [];
			const off = daemon.projects.get(p.id).subscribe((e) => events.push(e));
			events.length = 0;
			const main = JSON.parse(
				readFileSync(join(p.draft, "Timelines", "project.json"), "utf8"),
			).main_timeline_id as string;
			const timelineDir = join(p.draft, "Timelines", main);
			// the folder of the main timeline cannot be written: its file cannot be replaced, nor put back
			chmodSync(timelineDir, 0o555);
			let broke: Answer;
			try {
				broke = await local(at(p.id, "/apply"), {
					commands: [opacity(p.segment, 0.7)],
					capcut: { backup: "project" },
				});
			} finally {
				chmodSync(timelineDir, 0o755);
			}
			off();
			expect(broke.status).toBe(409);
			expect(broke.body.error.code).toBe("draft_rollback_failed");
			expect(broke.body.error.retryable).toBe(false);
			expect(broke.body.error.message).toContain("-partial");
			expect(broke.body.error.message).toContain("restoreDraft");
			// the change was not kept: the history has the first edit only, and the event carries the same code
			expect((await screen(at(p.id))).body.project.undo.length).toBe(1);
			expect(
				events.find((e) => e.event === "draft_refused")?.data,
			).toMatchObject({ code: "draft_rollback_failed" });
		},
		SLOW,
	);
});

describe("swap folders a stopped write left beside the draft are reported (#1478)", () => {
	/** The first events of the project's stream, as a window opening the project reads them (hello, then the rest). */
	async function firstEvents(id: string): Promise<string> {
		const abort = new AbortController();
		const r = await fetch(`${daemon.url}/api/projects/${id}/events`, {
			headers: { authorization: `Bearer ${token}` },
			signal: abort.signal,
		});
		const reader = (r.body as ReadableStream<Uint8Array>).getReader();
		let text = "";
		const until = Date.now() + 1_000;
		while (Date.now() < until) {
			const chunk = await Promise.race([
				reader.read(),
				new Promise<undefined>((done) => setTimeout(done, 200)),
			]);
			if (chunk?.value) text += new TextDecoder().decode(chunk.value);
			if (chunk?.done) break;
		}
		abort.abort();
		return text;
	}

	test(
		"on opening the project's stream and after a write: event draft_leftover with each folder; nothing is touched",
		async () => {
			const p = await draftProject();
			const leftover = join(
				dirname(p.draft),
				`.${basename(p.draft)}.fishcut-old-99999-deadbeef`,
			);
			mkdirSync(leftover);
			writeFileSync(join(leftover, "draft_info.json"), "{}");
			const opened = await firstEvents(p.id);
			expect(opened).toContain("event: hello");
			expect(opened).toContain("event: draft_leftover");
			expect(opened).toContain(JSON.stringify(leftover));
			const events: ProjectEvent[] = [];
			const off = daemon.projects.get(p.id).subscribe((e) => events.push(e));
			const a = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
			});
			expect(a.status).toBe(200);
			off();
			const left = events.filter((e) => e.event === "draft_leftover");
			// one when this listener came, one after the write
			expect(left.length).toBe(2);
			expect(left[1]?.data).toMatchObject({
				draft: p.draft,
				folders: [leftover],
			});
			expect(existsSync(join(leftover, "draft_info.json"))).toBe(true);
		},
		SLOW,
	);

	test(
		"no leftover: no such event",
		async () => {
			const p = await draftProject();
			expect(await firstEvents(p.id)).not.toContain("draft_leftover");
			const events: ProjectEvent[] = [];
			const off = daemon.projects.get(p.id).subscribe((e) => events.push(e));
			await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
			});
			off();
			expect(events.map((e) => e.event)).not.toContain("draft_leftover");
		},
		SLOW,
	);

	/** A swap folder of a dead process beside the draft, as a write that stopped half way leaves it. */
	function leaveFolder(draft: string, suffix = "deadbeef"): string {
		const left = join(
			dirname(draft),
			`.${basename(draft)}.fishcut-old-99999-${suffix}`,
		);
		mkdirSync(left);
		writeFileSync(join(left, "draft_info.json"), "{}");
		return left;
	}

	// #1493 (f5f9e099d): report the complete set a runtime I/O failure left.
	for (const count of [1, 2, 4])
		test(
			`failed writes report all ${count} leftover folders and pre-write refusals report none`,
			async () => {
				const p = await draftProject();
				const folders = Array.from({ length: count }, (_, i) =>
					leaveFolder(p.draft, i.toString(16).padStart(8, "0")),
				);
				const events: ProjectEvent[] = [];
				const off = daemon.projects.get(p.id).subscribe((e) => events.push(e));
				events.length = 0; // the one a new listener gets at once
				// the judgement refuses it (409 draft_unsupported): nothing was written, nothing new to report
				const refused = await screen(at(p.id, "/apply"), {
					commands: [
						{
							type: "segment.set_motion_blur",
							params: { segment_id: p.segment, props: { motion_blur: 0.5 } },
						},
					],
				});
				expect(refused.status).toBe(409);
				expect(events.map((e) => e.event)).not.toContain("draft_leftover");
				events.length = 0;
				// the drafts folder cannot be written: the write breaks off with the file system's own error
				const parent = dirname(p.draft);
				chmodSync(parent, 0o555);
				let broke: Answer;
				try {
					broke = await screen(at(p.id, "/apply"), {
						commands: [opacity(p.segment, 0.5)],
					});
				} finally {
					chmodSync(parent, 0o755);
				}
				off();
				expect(broke.status).toBe(500);
				const names = events.map((e) => e.event);
				expect(names).not.toContain("draft_written");
				expect(names).not.toContain("draft_refused");
				expect(
					events.find((e) => e.event === "draft_leftover")?.data,
				).toMatchObject({ draft: p.draft, folders });
			},
			SLOW,
		);

	test(
		"a project that is not a draft project never sends it: not when its stream opens, not after a write that fails",
		async () => {
			const dir = join(root, "projects", `plain-${n++}`);
			const opened = await local("/api/projects/open", {
				path: dir,
				create: true,
			});
			expect(opened.body.error).toBeUndefined();
			const id = opened.body.project.id as string;
			// a folder named like a swap folder beside the project: nothing of a plain project's
			leaveFolder(dir);
			expect(await firstEvents(id)).not.toContain("draft_leftover");
			const events: ProjectEvent[] = [];
			const off = daemon.projects.get(id).subscribe((e) => events.push(e));
			const failed = await screen(at(id, "/apply"), {
				commands: [opacity("seg_not_there", 0.5)],
			});
			expect(failed.status).toBe(422);
			off();
			expect(events.map((e) => e.event)).not.toContain("draft_leftover");
		},
		SLOW,
	);
});

describe("screen writes after a session's first are written in place (#1856)", () => {
	/** What a write without a backup sets aside beside the draft: `.<name>.fishcut-aside-<pid>-<id>`. */
	const asideOf = (draft: string) =>
		readdirSync(dirname(draft)).filter((x) =>
			x.startsWith(`.${basename(draft)}.fishcut-aside-`),
		);

	test(
		"the folder and the files the write does not change stay as they were, no backup is made, nothing is left beside the draft",
		async () => {
			const p = await draftProject();
			const first = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
			});
			expect(first.status).toBe(200);
			// the session's first write makes the project's backup and puts a new folder in the draft's place
			expect(first.body.draft.backup_kind).toBe("full");
			// a file CapCut keeps in the draft that no edit changes
			const cache = join(p.draft, "matting", "cache.bin");
			mkdirSync(dirname(cache), { recursive: true });
			writeFileSync(cache, "cache bytes");
			const ino = statSync(p.draft).ino;
			const kept = [statSync(cache).ino, statSync(cache).mtimeMs];
			const second = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.25)],
			});
			expect(second.status).toBe(200);
			expect(second.body.draft).toMatchObject({
				written: true,
				verified: true,
				backup: null,
			});
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.25);
			expect(statSync(p.draft).ino).toBe(ino);
			expect([statSync(cache).ino, statSync(cache).mtimeMs]).toEqual(kept);
			expect(readFileSync(cache, "utf8")).toBe("cache bytes");
			// an undo is a write without a backup too
			expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.5);
			expect(statSync(p.draft).ino).toBe(ino);
			expect(readdirSync(join(p.dir, "backups")).length).toBe(1);
			expect(
				readdirSync(dirname(p.draft)).filter((x) =>
					x.startsWith(`.${basename(p.draft)}.`),
				),
			).toEqual([]);
		},
		SLOW,
	);

	// d59de7b16, f6d3e5b4a, 77b9c5691: a failed rollback has one refusal, names the
	// preserved files, and never commits the edit. Check forward and reverse history writes.
	for (const operation of ["apply", "undo"] as const) {
		test.skipIf(process.getuid?.() === 0)(
			`a failed rollback during ${operation} reports preserved files without changing history`,
			async () => {
				const p = await draftProject();
				expect(
					(
						await screen(at(p.id, "/apply"), {
							commands: [opacity(p.segment, 0.5)],
						})
					).status,
				).toBe(200);
				const events: ProjectEvent[] = [];
				const off = daemon.projects.get(p.id)?.subscribe((e) => events.push(e));
				events.length = 0;
				const main = JSON.parse(
					readFileSync(join(p.draft, "Timelines/project.json"), "utf8"),
				).main_timeline_id as string;
				const timelineDir = join(p.draft, "Timelines", main);
				// the main timeline's folder cannot be written: its file cannot be replaced, nor put back
				chmodSync(timelineDir, 0o555);
				let failed: Answer;
				try {
					failed = await screen(
						at(p.id, `/${operation}`),
						operation === "undo"
							? {}
							: { commands: [opacity(p.segment, 0.25)] },
					);
				} finally {
					chmodSync(timelineDir, 0o755);
				}
				off?.();
				const [aside] = asideOf(p.draft);
				expect(aside).toBeDefined();
				const folder = join(dirname(p.draft), aside as string);
				expect(failed.status).toBe(409);
				expect(failed.body.error.code).toBe("draft_rollback_failed");
				expect(failed.body.error.message).toContain(folder);
				const names = events.map((e) => e.event);
				expect(names.filter((e) => e === "draft_refused")).toHaveLength(1);
				expect(failed.body.error.retryable).toBe(false);
				expect(names).not.toContain("draft_written");
				expect(
					events.find((e) => e.event === "draft_leftover")?.data,
				).toMatchObject({ draft: p.draft, folders: [folder] });
				// the draft is as it was and the history did not take the change
				expect(opacityInDraft(p.draft, p.segment)).toBe(0.5);
				expect((await screen(at(p.id))).body.project.undo.length).toBe(1);
				// Fishcut never removes the folder; a person does, once they have looked
				expect(existsSync(folder)).toBe(true);
				rmSync(folder, { recursive: true });
			},
			SLOW,
		);
	}
});

test(
	"a speed curve keeps its playback on undo, reopen and redo",
	async () => {
		const duration = 15_000_000;
		const sourceUs = 245_670;
		const atUs = 4_766_666;
		const base = audioDocument([
			{ id: "voice", at_us: 0, duration_us: duration },
		]);
		const straight: VideoDocument = {
			...base,
			id: crypto.randomUUID(),
			assets: base.assets.map((asset) => ({
				...asset,
				props: { ...asset.props, duration_us: duration },
			})),
		};
		const speed: Keyframe[] = [
			{ at_us: 0, value: 0.1, interp: "hold" },
			{ at_us: 4_755_000, value: 8, interp: "linear" },
			{ at_us: 10_995_000, value: 0.25, interp: "linear" },
			{ at_us: duration, value: 4, interp: "linear" },
		];
		const curved = {
			...straight,
			tracks: straight.tracks.map((track) => ({
				...track,
				segments: track.segments.map((segment) => ({
					...segment,
					keyframes: { speed },
				})),
			})),
		};
		// Encode the saved representation before any read, including an independently curved past snapshot.
		const dir = join(root, "fishcut-projects", "saved-speed");
		mkdirSync(join(dir, ".fishcut"), { recursive: true });
		writeFileSync(join(dir, "document.json"), JSON.stringify(straight));
		writeFileSync(
			join(dir, ".fishcut/history.json"),
			saveHistory(
				[
					{
						id: "history-speed",
						actor: "human",
						label: "clear speed curve",
						commands: ["segment.set_speed_curve"],
						before: curved,
						after: straight,
						changes: diffDocuments(curved, straight),
					},
				],
				[],
			),
		);
		const open = async () => {
			const result = await local("/api/projects/open", { path: dir });
			expect(result.status).toBe(200);
			return result.body.project;
		};
		const played = async () => {
			const result = await screen(at(straight.id));
			expect(result.status).toBe(200);
			const doc: VideoDocument = result.body.doc;
			expect(doc.version).toBe(DOCUMENT_VERSION);
			const segment = doc.tracks[0]?.segments[0];
			if (!segment) throw Error("the saved voice is missing");
			return sourceTime(segment, atUs);
		};
		expect(
			(await open()).undo.map((entry: { label: string }) => entry.label),
		).toEqual(["clear speed curve"]);
		expect(await played()).toBe(atUs);
		expect((await screen(at(straight.id, "/undo"), {})).status).toBe(200);
		expect(await played()).toBe(sourceUs);
		await daemon.stop();
		startDaemon();
		expect(
			(await open()).redo.map((entry: { label: string }) => entry.label),
		).toEqual(["clear speed curve"]);
		expect(await played()).toBe(sourceUs);
		expect((await screen(at(straight.id, "/redo"), {})).status).toBe(200);
		expect(await played()).toBe(atUs);
	},
	SLOW,
);

describe("the history of a draft project outlives the daemon", () => {
	test(
		"undo after the daemon restarts goes back over the edits made before, and writes the draft",
		async () => {
			const p = await draftProject();
			for (const v of [0.6, 0.4])
				expect(
					(
						await screen(at(p.id, "/apply"), {
							commands: [opacity(p.segment, v)],
							label: `opacity ${v}`,
						})
					).status,
				).toBe(200);
			expect(existsSync(join(p.dir, ".fishcut/history.json"))).toBe(true);
			await daemon.stop();
			startDaemon();
			const opened = await local("/api/projects/open", { path: p.dir });
			const id = opened.body.project.id;
			expect(
				opened.body.project.undo.map((e: { label: string }) => e.label),
			).toEqual(["opacity 0.6", "opacity 0.4"]);
			expect((await screen(at(id, "/undo"), {})).status).toBe(200);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.6);
			expect((await screen(at(id, "/redo"), {})).status).toBe(200);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.4);
		},
		SLOW,
	);
	test(
		"a saved history that does not end at the document on disk is dropped, not replayed over it",
		async () => {
			const p = await draftProject();
			expect(
				(
					await screen(at(p.id, "/apply"), {
						commands: [opacity(p.segment, 0.6)],
					})
				).status,
			).toBe(200);
			await daemon.stop();
			// something else wrote the project's document meanwhile
			const file = join(p.dir, "document.json");
			const doc = JSON.parse(readFileSync(file, "utf8"));
			doc.name = "Fake other";
			writeFileSync(file, JSON.stringify(doc));
			startDaemon();
			const opened = await local("/api/projects/open", { path: p.dir });
			expect(opened.body.project.undo).toEqual([]);
			expect(existsSync(join(p.dir, ".fishcut/history.json"))).toBe(false);
		},
		SLOW,
	);
});

describe("a saved history is checked before it is put back", () => {
	// 32d274340: damage only a past snapshot. Every affected field and history position
	// drops the invalid history on restore while the latest valid document remains usable.
	for (const opacityAtFailure of [0.4, 0.6])
		for (const field of ["at_us", "duration_us"]) {
			test(
				`corrupt ${field} in saved snapshot ${opacityAtFailure} leaves the saved document intact`,
				async () => {
					const p = await draftProject();
					for (const v of [0.6, 0.4, 0.2])
						expect(
							(
								await screen(at(p.id, "/apply"), {
									commands: [opacity(p.segment, v)],
								})
							).status,
						).toBe(200);
					await daemon.stop();
					// A unique opacity identifies this earlier snapshot.
					const file = join(p.dir, ".fishcut/history.json");
					const saved = JSON.parse(readFileSync(file, "utf8"));
					const middle = saved.nodes.findIndex(
						(n: { id?: string; props?: { opacity?: number } }) =>
							n.id === p.segment && n.props?.opacity === opacityAtFailure,
					);
					expect(middle).toBeGreaterThanOrEqual(0);
					saved.nodes[middle][field] = -1;
					writeFileSync(file, JSON.stringify(saved));
					const docBefore = readFileSync(join(p.dir, "document.json"), "utf8");
					const logged: string[] = [];
					const realError = console.error;
					console.error = (...args: unknown[]) => logged.push(args.join(" "));
					try {
						startDaemon();
						const opened = await local("/api/projects/open", { path: p.dir });
						expect(opened.body.project.undo).toEqual([]);
					} finally {
						console.error = realError;
					}
					expect(existsSync(file)).toBe(false);
					expect(logged.join("\n")).toContain("saved history not used");
					expect(logged.join("\n")).toContain("not a valid document");
					const id = (await local("/api/projects/open", { path: p.dir })).body
						.project.id;
					expect((await screen(at(id, "/undo"), {})).body.undone).toEqual([]);
					expect(readFileSync(join(p.dir, "document.json"), "utf8")).toBe(
						docBefore,
					);
					expect(opacityInDraft(p.draft, p.segment)).toBe(0.2);
				},
				SLOW,
			);
		}
});

describe("the screen plays a draft project's clips", () => {
	test("the draft's media are linked into the project, not copied", async () => {
		const p = await draftProject();
		const doc = (await screen(at(p.id))).body.doc as VideoDocument;
		const located = doc.assets.filter((a) =>
			a.source?.path.startsWith("media/"),
		);
		expect(located.length).toBeGreaterThan(0);
		for (const a of located) {
			const file = join(p.dir, a.source?.path as string);
			expect(lstatSync(file).isSymbolicLink()).toBe(true);
			expect(realpathSync(file).startsWith(mediaDir)).toBe(true);
		}
		const v = located.find((a) => a.kind === "video");
		const media = await fetch(`${daemon.url}${at(p.id, `/media/${v?.id}`)}`, {
			headers: { authorization: `Bearer ${token}` },
		});
		expect(media.status).toBe(200);
		expect(await media.text()).toStartWith("fake bytes of");
		expect(readDraftLink(p.dir)?.draft).toBe(p.draft);
	});
});

describe("a draft's media links stay out of Fishcut's own folders", () => {
	test(
		"media inside the projects folder or inside another Fishcut project are not linked; the draft still opens",
		async () => {
			// another project: a folder with a document.json, holding the "media" the draft names
			const other = join(root, "elsewhere", "other-project");
			const fromOther = syntheticSource(
				join(root, "src-other"),
				join(other, "media"),
			);
			writeFileSync(join(other, "document.json"), "{}");
			const fromRoot = syntheticSource(
				join(root, "src-root"),
				join(root, "fishcut-projects", "260101-x", "media"),
			);
			for (const from of [fromOther, fromRoot]) {
				const p = await draftProject(from);
				const doc = (await screen(at(p.id))).body.doc as VideoDocument;
				const located = doc.assets.filter((a) =>
					a.source?.path.startsWith("media/"),
				);
				expect(located.length).toBeGreaterThan(0);
				for (const a of located)
					expect(existsSync(join(p.dir, a.source?.path as string))).toBe(false);
				const v = located.find((a) => a.kind === "video");
				const media = await fetch(
					`${daemon.url}${at(p.id, `/media/${v?.id}`)}`,
					{ headers: { authorization: `Bearer ${token}` } },
				);
				expect(media.status).toBe(404);
			}
		},
		SLOW,
	);
});

describe("CapCut saved the draft: the way out is re-importing it", () => {
	test(
		"draft/reimport starts the history over from the draft as it is; the next edit writes it and keeps CapCut's change",
		async () => {
			const p = await draftProject();
			expect(
				(
					await screen(at(p.id, "/apply"), {
						commands: [opacity(p.segment, 0.5)],
					})
				).status,
			).toBe(200);
			// CapCut saves the draft with the 조각 at another opacity (both timeline files)
			const main = JSON.parse(
				readFileSync(join(p.draft, "Timelines/project.json"), "utf8"),
			).main_timeline_id as string;
			for (const f of [
				join(p.draft, "draft_info.json"),
				join(p.draft, "Timelines", main, "draft_info.json"),
			]) {
				const j = JSON.parse(readFileSync(f, "utf8"));
				for (const t of j.tracks)
					for (const s of t.segments)
						if (s.id === p.segment) s.clip.alpha = 0.8;
				writeFileSync(f, JSON.stringify(j));
			}
			const refused = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.1)],
			});
			expect(refused.status).toBe(409);
			expect(refused.body.error.code).toBe("draft_changed");
			expect(refused.body.error.message).toContain("re-import the draft");
			expect(refused.body.error.details.reimport).toBe(
				at(p.id, "/draft/reimport"),
			);
			const again = await screen(at(p.id, "/draft/reimport"), {});
			expect(again.status).toBe(200);
			const now = (await screen(at(p.id))).body;
			expect(now.project.undo).toEqual([]);
			expect(now.doc.id).toBe(p.id);
			// the document is CapCut's draft now
			const seg = (now.doc as VideoDocument).tracks
				.flatMap((t) => t.segments)
				.find((s) => s.id === p.segment);
			expect(seg?.props.opacity).toBe(0.8);
			// and the next edit writes the draft again
			const next = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.3)],
			});
			expect(next.status).toBe(200);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.3);
		},
		SLOW,
	);

	// #1416 (281304e3a): re-import failure must preserve the previous link for each distinct on-disk edit.
	for (const alpha of [0.2, 0.45, 0.8])
		test(
			`a failed re-import preserves the link and external opacity ${alpha} on the next write`,
			async () => {
				const p = await draftProject();
				const main = JSON.parse(
					readFileSync(join(p.draft, "Timelines/project.json"), "utf8"),
				).main_timeline_id as string;
				for (const f of [
					join(p.draft, "draft_info.json"),
					join(p.draft, "Timelines", main, "draft_info.json"),
				]) {
					const j = JSON.parse(readFileSync(f, "utf8"));
					for (const t of j.tracks)
						for (const s of t.segments)
							if (s.id === p.segment) s.clip.alpha = alpha;
					writeFileSync(f, JSON.stringify(j));
				}
				const link = readFileSync(join(p.dir, "link.json"), "utf8");
				// the project's document file cannot be replaced (a folder with a file in it stands in its way)
				const file = join(p.dir, "document.json");
				rmSync(file);
				mkdirSync(file);
				writeFileSync(join(file, "blocker"), "");
				try {
					const r = await screen(at(p.id, "/draft/reimport"), {});
					expect(r.status).not.toBe(200);
					expect(readFileSync(join(p.dir, "link.json"), "utf8")).toBe(link);
					// so the draft CapCut saved is still refused, never overwritten
					const edit = await screen(at(p.id, "/apply"), {
						commands: [opacity(p.segment, 0.1)],
					});
					expect(edit.body.error?.code).toBe("draft_changed");
					expect(opacityInDraft(p.draft, p.segment)).toBe(alpha);
				} finally {
					rmSync(file, { recursive: true, force: true });
				}
			},
			SLOW,
		);
});

describe("the draft write does not hold up the daemon", () => {
	test(
		"while a draft project's write looks for processes holding the draft, other requests are answered",
		async () => {
			const p = await draftProject();
			const done: string[] = [];
			const write = screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
			}).then((r) => {
				done.push("write");
				return r;
			});
			await new Promise((r) => setTimeout(r, 20));
			const health = local("/health").then(() => done.push("health"));
			await Promise.all([write, health]);
			expect((await write).status).toBe(200);
			expect(done).toEqual(["health", "write"]);
		},
		SLOW,
	);

	test(
		"writes of one draft project keep the order they came in",
		async () => {
			const p = await draftProject();
			const sent = [0.11, 0.22, 0.33, 0.44].map((v) =>
				screen(at(p.id, "/apply"), {
					commands: [opacity(p.segment, v)],
					label: `opacity ${v}`,
				}),
			);
			for (const r of await Promise.all(sent)) expect(r.status).toBe(200);
			const undo = (await screen(at(p.id))).body.project.undo as {
				label: string;
			}[];
			expect(undo.map((e) => e.label)).toEqual([
				"opacity 0.11",
				"opacity 0.22",
				"opacity 0.33",
				"opacity 0.44",
			]);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.44);
		},
		SLOW,
	);
});

describe("#1380 review: opening never writes, one turn per request, no waiting on lsof, a bounded backups folder", () => {
	// #1376 (2000bbfda): opening and probing mismatched stored dimensions cannot become an edit.
	for (const [width, height] of [
		[64, 36],
		[96, 48],
		[80, 64],
	] as const)
		test.skipIf(ffmpegMissing() !== undefined)(
			`opening a draft with an actual ${width}x${height} clip preserves its saved dimensions and history`,
			async () => {
				// the clip CapCut stores as 1080x1920 has different dimensions: the probe disagrees with CapCut
				const media = join(root, `media-small-${width}`);
				const from = syntheticSource(join(root, `src-small-${width}`), media);
				const made = Bun.spawnSync([
					FFMPEG,
					"-v",
					"error",
					"-y",
					"-f",
					"lavfi",
					"-i",
					`color=c=black:s=${width}x${height}:d=1`,
					"-c:v",
					"mpeg4",
					join(media, "fake-clip-1.mp4"),
				]);
				expect(made.exitCode).toBe(0);
				const p = await draftProject(from);
				const info = join(p.draft, "draft_info.json");
				const before = readFileSync(info, "utf8");
				const project = daemon.projects.get(p.id);
				const refreshed = await refreshAssetFacts(
					project,
					new MediaCache(join(root, "data", "cache", "media")),
				);
				expect(refreshed).toBe(0);
				// the refresh the open started in the background has had its time too
				await new Promise((r) => setTimeout(r, 1500));
				expect(readFileSync(info, "utf8")).toBe(before);
				expect((await screen(at(p.id))).body.project.undo).toEqual([]);
				expect(existsSync(join(p.dir, "backups"))).toBe(false);
			},
			SLOW,
		);

	test(
		"a drag that begins while an edit is still checking the draft waits its turn: both go through",
		async () => {
			const p = await draftProject();
			const edit = screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
				label: "nudge",
			});
			await new Promise((r) => setTimeout(r, 30));
			const begin = await screen(at(p.id, "/gesture/begin"), {
				label: "drag",
			});
			expect(begin.status).toBe(200);
			expect((await edit).status).toBe(200);
			const gid = begin.body.gesture_id;
			await screen(at(p.id, "/gesture/update"), {
				gesture_id: gid,
				commands: opacity(p.segment, 0.3),
			});
			expect(
				(await screen(at(p.id, "/gesture/commit"), { gesture_id: gid })).status,
			).toBe(200);
			const undo = (await screen(at(p.id))).body.project.undo as {
				label: string;
			}[];
			expect(undo.map((e) => e.label)).toEqual(["nudge", "drag"]);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.3);
		},
		SLOW,
	);

	test(
		"a second drag right after the first is let go starts once the first is written",
		async () => {
			const p = await draftProject();
			const g1 = (await screen(at(p.id, "/gesture/begin"), { label: "drag1" }))
				.body.gesture_id;
			await screen(at(p.id, "/gesture/update"), {
				gesture_id: g1,
				commands: opacity(p.segment, 0.7),
			});
			const commit1 = screen(at(p.id, "/gesture/commit"), { gesture_id: g1 });
			await new Promise((r) => setTimeout(r, 30));
			const begin2 = await screen(at(p.id, "/gesture/begin"), {
				label: "drag2",
			});
			expect((await commit1).status).toBe(200);
			expect(begin2.status).toBe(200);
			await screen(at(p.id, "/gesture/cancel"), {
				gesture_id: begin2.body.gesture_id,
			});
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.7);
		},
		SLOW,
	);

	test(
		"an edit made outside a request (a job, a system edit) writes the draft without waiting on lsof",
		async () => {
			const p = await draftProject();
			const project = daemon.projects.get(p.id);
			// the lsof lookup the open started has answered (before it, such a write is refused: row 56 below)
			await project.holdersLookedUp();
			const started = performance.now();
			const r = project.apply({
				commands: [opacity(p.segment, 0.4)],
				actor: "system",
				label: "system edit",
			});
			const ms = performance.now() - started;
			expect(r.ok).toBe(true);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.4);
			// lsof alone takes about half a second; the write itself takes a few ms on this draft
			expect(ms).toBeLessThan(300);
		},
		SLOW,
	);

	// 6e3772116, f2ffca415, 0b03e03c9: the newest backup must survive each prune,
	// including both sides of the retention limit, and the first full backup is kept separately.
	test(
		"the backup set matches the retention model after every generated session",
		async () => {
			const p = await draftProject();
			const ordinary: string[] = [];
			let start = "";
			let id = p.id;
			for (let session = 0; session < 8; session++) {
				const r = await screen(at(id, "/apply"), {
					commands: [opacity(p.segment, (session + 1) / 10)],
				});
				expect(r.status).toBe(200);
				const backup = basename(r.body.draft.backup as string);
				if (session === 0) {
					expect(backup.endsWith("-start")).toBe(true);
					start = backup;
				} else {
					expect(backup.endsWith("-partial")).toBe(true);
					ordinary.push(backup);
				}
				expect(readdirSync(join(p.dir, "backups")).sort()).toEqual(
					[start, ...ordinary.slice(-5)].sort(),
				);
				await local(at(id, "/close"), {});
				id = (await local("/api/projects/open", { path: p.dir })).body.project
					.id;
			}
		},
		SLOW,
	);

	test(
		"after draft/reimport the first write backs the draft up, though the session made its backup already (#1480)",
		async () => {
			const p = await draftProject();
			const first = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.5)],
			});
			expect(first.body.draft.backup).toMatch(/-start$/);
			expect(
				(
					await screen(at(p.id, "/apply"), {
						commands: [opacity(p.segment, 0.4)],
					})
				).body.draft.backup,
			).toBeNull();
			const again = await screen(at(p.id, "/draft/reimport"), {});
			expect(again.status).toBe(200);
			const before = readFileSync(join(p.draft, "draft_info.json"), "utf8");
			const next = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.3)],
			});
			expect(next.status).toBe(200);
			const backup = next.body.draft.backup as string;
			expect(backup).toMatch(/-start$/);
			expect(readFileSync(join(backup, "draft_info.json"), "utf8")).toBe(
				before,
			);
			expect(
				readdirSync(join(p.dir, "backups")).filter((x) => x.endsWith("-start")),
			).toHaveLength(2);
		},
		SLOW,
	);
});

describe("row 56 hardening: bounded bodies, bounded turns, no write without knowing who has the draft open", () => {
	const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
	/** Runs `fn` with these environment values, then puts the old ones back. */
	async function withEnv<T>(
		values: Record<string, string>,
		fn: () => Promise<T>,
	): Promise<T> {
		const old = Object.fromEntries(
			Object.keys(values).map((k) => [k, process.env[k]]),
		);
		Object.assign(process.env, values);
		try {
			return await fn();
		} finally {
			for (const [k, v] of Object.entries(old))
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
		}
	}

	test(
		"a body that is not JSON, or too large, is refused before the request takes the project's turn (no lsof wait)",
		async () => {
			const p = await draftProject();
			const send = async (body: string) => {
				const started = performance.now();
				const r = await fetch(`${daemon.url}${at(p.id, "/apply")}`, {
					method: "POST",
					body,
					headers: { authorization: `Bearer ${token}` },
				});
				return { status: r.status, ms: performance.now() - started };
			};
			const bad = await send("{not json");
			expect(bad.status).toBe(400);
			// asking lsof first takes about half a second on any draft
			expect(bad.ms).toBeLessThan(250);
			const big = await send(
				`{"dry_run":true,"pad":"${"x".repeat(33 * 1024 * 1024)}"}`,
			);
			expect(big.status).toBe(413);
		},
		SLOW,
	);

	// #1376 (f5f11c539, 2000bbfda): any number of expired waiters must leave the next project turn usable.
	test(
		"expired queued edits cannot overtake their holder or block later writes",
		async () => {
			const p = await draftProject();
			const project = daemon.projects.get(p.id);
			for (const count of [1, 3, 6]) {
				let ready!: () => void;
				let release!: () => void;
				const entered = new Promise<void>((resolve) => {
					ready = resolve;
				});
				const gate = new Promise<void>((resolve) => {
					release = resolve;
				});
				const ran: number[] = [];
				await withEnv({ FISHCUT_DRAFT_TURN_WAIT_MS: "75" }, async () => {
					const holder = project.draftTurn(false, async () => {
						ready();
						await gate;
					});
					await entered;
					try {
						const outcomes = await Promise.all(
							Array.from({ length: count }, (_, i) =>
								project
									.draftTurn(false, async () => {
										ran.push(i);
									})
									.then(
										() => null,
										(error) => error.body.code,
									),
							),
						);
						expect(outcomes).toEqual(
							Array.from({ length: count }, () => "draft_turn_wait"),
						);
						expect(ran).toEqual([]);
					} finally {
						release();
						await holder;
					}
				});
				const recovered = await screen(at(p.id, "/apply"), {
					commands: [opacity(p.segment, count / 10)],
				});
				expect(recovered.status).toBe(200);
				expect(opacityInDraft(p.draft, p.segment)).toBeCloseTo(count / 10);
				expect(ran).toEqual([]);
			}
		},
		SLOW,
	);

	test(
		"the wait for a turn is bounded (503 draft_turn_wait), and a request that changes no history does not wait",
		async () => {
			const p = await draftProject();
			const project = daemon.projects.get(p.id);
			await withEnv({ FISHCUT_DRAFT_TURN_WAIT_MS: "300" }, async () => {
				const held = project.draftTurn(false, () => sleep(2000));
				await sleep(20);
				const started = performance.now();
				const r = await screen(at(p.id, "/apply"), {
					commands: [opacity(p.segment, 0.5)],
				});
				expect(r.status).toBe(503);
				expect(r.body.error).toMatchObject({
					code: "draft_turn_wait",
					retryable: true,
				});
				expect(performance.now() - started).toBeLessThan(1500);
				// a font import reads the network: it never holds or waits for the turn
				const font = await local(at(p.id, "/fonts/import"), {});
				expect(font.status).toBe(400);
				await held;
			});
			// the line moves on afterwards
			expect(
				(
					await screen(at(p.id, "/apply"), {
						commands: [opacity(p.segment, 0.5)],
					})
				).status,
			).toBe(200);
		},
		SLOW,
	);

	test(
		"a turn held too long ends (503 draft_turn_timeout), the next request goes on, and the late commit is refused",
		async () => {
			const p = await draftProject();
			const project = daemon.projects.get(p.id);
			const before = readFileSync(join(p.draft, "draft_info.json"), "utf8");
			await withEnv({ FISHCUT_DRAFT_TURN_HOLD_MS: "300" }, async () => {
				let late: unknown;
				const held = project.draftTurn(false, async () => {
					await sleep(700);
					try {
						project.apply({
							commands: [opacity(p.segment, 0.2)],
							actor: "human",
							label: "late",
						});
					} catch (error) {
						late = error;
					}
				});
				let timedOut: unknown;
				await held.catch((e) => {
					timedOut = e;
				});
				expect((timedOut as { body: { code: string } }).body.code).toBe(
					"draft_turn_timeout",
				);
				await sleep(800);
				expect((late as { body: { code: string } }).body.code).toBe(
					"draft_turn_timeout",
				);
			});
			expect(readFileSync(join(p.draft, "draft_info.json"), "utf8")).toBe(
				before,
			);
			expect((await screen(at(p.id))).body.project.undo).toEqual([]);
		},
		SLOW,
	);

	test(
		"a write outside a request is refused until Fishcut knows who has the draft open, and then refused while a process does",
		async () => {
			const p = await draftProject(src, true);
			const lookups = p.lookups as HeldLookups;
			const project = daemon.projects.get(p.id);
			const file = join(p.draft, "draft_info.json");
			const before = readFileSync(file, "utf8");
			// another program keeps a file of the draft open (CapCut does, without a .locked if it crashed half-way)
			const holder = spawn("tail", ["-f", file], { stdio: "ignore" });
			try {
				await untilHeld(p.draft);
				// the lsof answer the open asked for is held back: nobody knows yet who has the draft open
				expect(lookups.asked()).toBe(1);
				let refused: unknown;
				try {
					project.apply({
						commands: [opacity(p.segment, 0.3)],
						actor: "system",
						label: "system edit",
					});
				} catch (error) {
					refused = error;
				}
				expect((refused as { body: { code: string } }).body).toMatchObject({
					code: "draft_unchecked",
					retryable: true,
				});
				expect(readFileSync(file, "utf8")).toBe(before);
				// the refusal asked lsof again; once it answers, the holder is known and the write is refused for it
				expect(lookups.asked()).toBe(2);
				lookups.release();
				await project.holdersLookedUp();
				let open: unknown;
				try {
					project.apply({
						commands: [opacity(p.segment, 0.3)],
						actor: "system",
						label: "system edit",
					});
				} catch (error) {
					open = error;
				}
				expect((open as { body: { code: string } }).body.code).toBe(
					"draft_open",
				);
				expect(readFileSync(file, "utf8")).toBe(before);
				expect((await screen(at(p.id))).body.project.undo).toEqual([]);
			} finally {
				holder.kill();
			}
		},
		SLOW,
	);
});

describe("row 56: a job's result on a draft project waits for the lsof answer", () => {
	const PLACEHOLDER = "asset_job_pending";

	/**
	 * A draft project whose document has a pending job's placeholder and a 조각 at opacity 0.6 that the draft does not
	 * have yet (as after a refused write): writing the history's document changes the draft.
	 */
	async function withPendingJob(): Promise<{
		draft: string;
		id: string;
		segment: string;
		events: ProjectEvent[];
		lookups: HeldLookups;
	}> {
		const draft = join(root, "drafts", `fishcut-test-job-${n}`);
		const dir = join(root, "projects", `job${n++}`);
		cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
		// the open's lsof answer is held back: the result comes while nobody knows who has the draft open
		const lookups = holdLookups(draft);
		const folder = readDraftFolder(draft);
		const plain = JSON.parse(
			JSON.stringify(
				draftToDocument(folder, { media: mediaByStat, cache: thisMacCache() })
					.doc,
			),
		) as VideoDocument;
		const segment = plain.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "video")?.id as string;
		const doc = {
			...plain,
			id: crypto.randomUUID(),
			assets: [
				...plain.assets,
				{
					id: PLACEHOLDER,
					kind: "placeholder",
					provenance: {
						provider: "fake-job",
						recipe_hash: "e".repeat(64),
						job_id: "job_fake",
					},
					props: { for_kind: "audio", label: "fake job" },
				},
			],
			tracks: plain.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) =>
					s.id === segment ? { ...s, props: { ...s.props, opacity: 0.6 } } : s,
				),
			})),
		} as VideoDocument;
		startDraftProject(dir, {
			draft,
			source: folder,
			doc,
			documentId: plain.id,
		});
		const opened = await local("/api/projects/open", { path: dir });
		expect(opened.body.error).toBeUndefined();
		const id = opened.body.project.id as string;
		const events: ProjectEvent[] = [];
		daemon.projects.get(id).subscribe((e) => events.push(e));
		return { draft, id, segment, events, lookups };
	}

	/** The job's finished asset: a sound like the draft's own, under the placeholder's id. */
	function finished(id: string) {
		const doc = daemon.projects.get(id).doc;
		const sound = doc.assets.find((a) => a.kind === "audio");
		if (!sound) throw new Error("the synthetic draft has no sound");
		const { capcut: _capcut, ...plain } = sound;
		return { ...plain, id: PLACEHOLDER };
	}

	test(
		"while nobody knows who has the draft open, the result is not written; once lsof answers, the history's document is",
		async () => {
			const p = await withPendingJob();
			const before = readFileSync(join(p.draft, "draft_info.json"), "utf8");
			daemon.projects.get(p.id).writeBack(PLACEHOLDER, finished(p.id));
			expect(readFileSync(join(p.draft, "draft_info.json"), "utf8")).toBe(
				before,
			);
			// the open's lookup and the one the postponed result started both wait
			expect(p.lookups.asked()).toBe(2);
			expect(p.events.map((e) => e.event)).not.toContain("draft_written");
			expect(p.events.map((e) => e.event)).not.toContain("draft_refused");
			p.lookups.release();
			// the lookup the result started, and the write it postponed
			await daemon.projects.get(p.id).holdersLookedUp();
			// the document of that moment: the 조각 at 0.6 is in the draft now
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.6);
			const written = p.events.find((e) => e.event === "draft_written");
			expect(written?.data).toMatchObject({ reason: "write_back" });
		},
		SLOW,
	);

	test(
		"when lsof answers that another program holds the draft, the result is refused (draft_refused) and the draft is unchanged",
		async () => {
			const p = await withPendingJob();
			const file = join(p.draft, "draft_info.json");
			const before = readFileSync(file, "utf8");
			const holder = spawn("tail", ["-f", file], { stdio: "ignore" });
			try {
				await untilHeld(p.draft);
				daemon.projects.get(p.id).writeBack(PLACEHOLDER, finished(p.id));
				// postponed, not refused, while the answer is held back
				expect(p.lookups.asked()).toBe(2);
				expect(p.events.map((e) => e.event)).not.toContain("draft_refused");
				p.lookups.release();
				await daemon.projects.get(p.id).holdersLookedUp();
				const refused = p.events.find((e) => e.event === "draft_refused");
				expect(refused?.data).toMatchObject({
					code: "draft_open",
					reason: "write_back",
				});
				expect(p.events.map((e) => e.event)).not.toContain("draft_written");
				expect(readFileSync(file, "utf8")).toBe(before);
			} finally {
				holder.kill();
			}
		},
		SLOW,
	);

	// #1416 (bcd68bcbb, 46177a1f2): arbitrary consecutive unavailable checks cannot start extra writes.
	for (const unavailable of [1, 2, 4])
		test(
			`a pending result survives ${unavailable} unanswered checks and writes once when the draft is free`,
			async () => {
				const p = await withPendingJob();
				unanswered.add(p.draft);
				p.lookups.release();
				await daemon.projects.get(p.id).holdersLookedUp();
				const before = readFileSync(join(p.draft, "draft_info.json"), "utf8");
				daemon.projects.get(p.id).writeBack(PLACEHOLDER, finished(p.id));
				await daemon.projects.get(p.id).holdersLookedUp();
				expect(readFileSync(join(p.draft, "draft_info.json"), "utf8")).toBe(
					before,
				);
				expect(p.events.map((e) => e.event)).not.toContain("draft_refused");
				// an edit while nobody knows is refused as unchecked
				for (let i = 0; i < unavailable; i++) {
					const r = await screen(at(p.id, "/apply"), {
						commands: [opacity(p.segment, 0.3)],
					});
					expect(r.status).toBe(409);
					expect(r.body.error.code).toBe("draft_unchecked");
					expect(readFileSync(join(p.draft, "draft_info.json"), "utf8")).toBe(
						before,
					);
					expect(
						p.events.filter((e) => e.event === "draft_written"),
					).toHaveLength(0);
				}
				// lsof answers again: the next lookup (any request that may commit) writes the waiting result
				unanswered.delete(p.draft);
				expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
				await daemon.projects.get(p.id).holdersLookedUp();
				expect(opacityInDraft(p.draft, p.segment)).toBe(0.6);
				expect(
					p.events
						.filter((e) => e.event === "draft_written")
						.map((e) => e.data),
				).toEqual([expect.objectContaining({ reason: "write_back" })]);
			},
			SLOW,
		);

	// b6e3c3573, 9fcfb4fac, 79823d5fb: place a job completion at every boundary
	// between drag updates. Saving the project or draft must never expose a tentative value.
	for (const outcome of ["commit", "cancel"] as const) {
		test(
			`job completion during generated drag updates with ${outcome}`,
			async () => {
				const updates = [0.2, 0.4];
				for (let arrival = 0; arrival <= updates.length; arrival++) {
					const p = await withPendingJob();
					p.lookups.release();
					const project = daemon.projects.get(p.id);
					await project.holdersLookedUp();
					const beforeDraft = readFileSync(
						join(p.draft, "draft_info.json"),
						"utf8",
					);
					const savedOpacity = () =>
						(
							JSON.parse(
								readFileSync(project.documentPath, "utf8"),
							) as VideoDocument
						).tracks
							.flatMap((t) => t.segments)
							.find((s) => s.id === p.segment)?.props.opacity;
					const { body } = await screen(at(p.id, "/gesture/begin"), {
						label: "끌기",
					});
					for (let boundary = 0; boundary <= updates.length; boundary++) {
						if (arrival === boundary) {
							project.writeBack(PLACEHOLDER, finished(p.id));
							await project.holdersLookedUp();
						}
						const value = updates[boundary];
						if (value !== undefined) {
							const r = await screen(at(p.id, "/gesture/update"), {
								gesture_id: body.gesture_id,
								commands: opacity(p.segment, value),
							});
							expect(r.body.accepted).toBe(true);
						}
						expect(savedOpacity()).toBe(0.6);
						expect(readFileSync(join(p.draft, "draft_info.json"), "utf8")).toBe(
							beforeDraft,
						);
					}
					const end = await screen(at(p.id, `/gesture/${outcome}`), {
						gesture_id: body.gesture_id,
					});
					expect(end.status).toBe(200);
					await project.holdersLookedUp();
					const expected = outcome === "cancel" ? 0.6 : updates.at(-1);
					expect(savedOpacity()).toBe(expected);
					expect(opacityInDraft(p.draft, p.segment)).toBe(expected);
					expect(
						p.events.filter((e) => e.event === "draft_written"),
					).toHaveLength(1);
					daemon.projects.close(p.id);
				}
			},
			SLOW,
		);
	}

	test(
		"a result that comes during a drag does not write the drag's uncommitted document; a cancelled drag never reaches the draft (#1416)",
		async () => {
			const p = await withPendingJob();
			p.lookups.release();
			await daemon.projects.get(p.id).holdersLookedUp();
			const begin = await screen(at(p.id, "/gesture/begin"), { label: "끌기" });
			const gid = begin.body.gesture_id;
			expect(
				(
					await screen(at(p.id, "/gesture/update"), {
						gesture_id: gid,
						commands: opacity(p.segment, 0.2),
					})
				).body.accepted,
			).toBe(true);
			daemon.projects.get(p.id).writeBack(PLACEHOLDER, finished(p.id));
			await daemon.projects.get(p.id).holdersLookedUp();
			expect(opacityInDraft(p.draft, p.segment)).not.toBe(0.2);
			expect(
				(await screen(at(p.id, "/gesture/cancel"), { gesture_id: gid })).status,
			).toBe(200);
			expect(opacityInDraft(p.draft, p.segment)).not.toBe(0.2);
		},
		SLOW,
	);

	test(
		"a result that waited for a drag is written once the drag is cancelled, without the drag's change (#1416)",
		async () => {
			const p = await withPendingJob();
			p.lookups.release();
			await daemon.projects.get(p.id).holdersLookedUp();
			const begin = await screen(at(p.id, "/gesture/begin"), { label: "끌기" });
			const gid = begin.body.gesture_id;
			await screen(at(p.id, "/gesture/update"), {
				gesture_id: gid,
				commands: opacity(p.segment, 0.2),
			});
			daemon.projects.get(p.id).writeBack(PLACEHOLDER, finished(p.id));
			await screen(at(p.id, "/gesture/cancel"), { gesture_id: gid });
			await daemon.projects.get(p.id).holdersLookedUp();
			// the history's document of that moment (the 조각 at 0.6, the job's result) is in the draft
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.6);
			const written = p.events.filter((e) => e.event === "draft_written");
			expect(written.map((e) => e.data)).toEqual([
				expect.objectContaining({ reason: "write_back" }),
			]);
		},
		SLOW,
	);

	// #1416 (9fcfb4fac): empty commits and cancellations both flush a waiting result exactly once.
	for (const close of ["commit", "cancel"])
		test(
			`closing an unchanged drag by ${close} flushes one waiting result`,
			async () => {
				const p = await withPendingJob();
				p.lookups.release();
				await daemon.projects.get(p.id).holdersLookedUp();
				const begin = await screen(at(p.id, "/gesture/begin"), {
					label: "끌기",
				});
				daemon.projects.get(p.id).writeBack(PLACEHOLDER, finished(p.id));
				expect(
					(
						await screen(at(p.id, `/gesture/${close}`), {
							gesture_id: begin.body.gesture_id,
						})
					).status,
				).toBe(200);
				await daemon.projects.get(p.id).holdersLookedUp();
				expect(opacityInDraft(p.draft, p.segment)).toBe(0.6);
				const written = p.events.filter((e) => e.event === "draft_written");
				expect(written.map((e) => e.data)).toEqual([
					expect.objectContaining({ reason: "write_back" }),
				]);
			},
			SLOW,
		);

	test(
		"document.json never holds a drag's change: a result during a drag saves the committed document, before and after the cancel (#1416)",
		async () => {
			const p = await withPendingJob();
			p.lookups.release();
			const project = daemon.projects.get(p.id);
			await project.holdersLookedUp();
			const saved = () =>
				(
					JSON.parse(readFileSync(project.documentPath, "utf8")) as {
						tracks: {
							segments: { id: string; props: { opacity?: number } }[];
						}[];
					}
				).tracks
					.flatMap((t) => t.segments)
					.find((s) => s.id === p.segment)?.props.opacity;
			const begin = await screen(at(p.id, "/gesture/begin"), { label: "끌기" });
			const gid = begin.body.gesture_id;
			await screen(at(p.id, "/gesture/update"), {
				gesture_id: gid,
				commands: opacity(p.segment, 0.2),
			});
			project.writeBack(PLACEHOLDER, finished(p.id));
			expect(saved()).toBe(0.6);
			await screen(at(p.id, "/gesture/cancel"), { gesture_id: gid });
			await project.holdersLookedUp();
			expect(saved()).toBe(0.6);
		},
		SLOW,
	);

	test(
		"after a restart, the next edit does not bring a cancelled drag into the draft (#1416)",
		async () => {
			const p = await withPendingJob();
			p.lookups.release();
			const project = daemon.projects.get(p.id);
			const dir = project.dir;
			await project.holdersLookedUp();
			const begin = await screen(at(p.id, "/gesture/begin"), { label: "끌기" });
			const gid = begin.body.gesture_id;
			await screen(at(p.id, "/gesture/update"), {
				gesture_id: gid,
				commands: opacity(p.segment, 0.2),
			});
			project.writeBack(PLACEHOLDER, finished(p.id));
			await screen(at(p.id, "/gesture/cancel"), { gesture_id: gid });
			await project.holdersLookedUp();
			await daemon.stop();
			startDaemon();
			const id = (await local("/api/projects/open", { path: dir })).body.project
				.id;
			const r = await screen(at(id, "/apply"), {
				commands: [
					{
						type: "segment.set_transform",
						params: { segment_id: p.segment, props: { rotation: 5 } },
					},
				],
			});
			expect(r.status).toBe(200);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.6);
		},
		SLOW,
	);

	test(
		"a waiting result is tried once when lsof answers: CapCut holding the draft gives one refusal, not one per request (#1416)",
		async () => {
			const p = await withPendingJob();
			daemon.projects.get(p.id).writeBack(PLACEHOLDER, finished(p.id));
			writeFileSync(join(p.draft, ".locked"), "");
			p.lookups.release();
			await daemon.projects.get(p.id).holdersLookedUp();
			// another request that asks lsof
			expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
			await daemon.projects.get(p.id).holdersLookedUp();
			const refused = p.events.filter(
				(e) =>
					e.event === "draft_refused" &&
					(e.data as { reason?: string }).reason === "write_back",
			);
			expect(refused.length).toBe(1);
		},
		SLOW,
	);

	// #1479: a waiting result refused with draft_busy (another Fishcut write holds the edit lock for one write) is
	// tried again; any other refusal is tried once
	const RETRY_ENV = [
		"FISHCUT_DRAFT_RETRY_MS",
		"FISHCUT_DRAFT_RETRIES",
		"FISHCUT_DRAFT_RETRY_LIMIT_MS",
	] as const;
	async function withRetry<T>(
		values: Partial<Record<(typeof RETRY_ENV)[number], string>>,
		fn: () => Promise<T>,
	): Promise<T> {
		const old = RETRY_ENV.map((k) => [k, process.env[k]] as const);
		Object.assign(process.env, values);
		try {
			return await fn();
		} finally {
			for (const [k, v] of old)
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
		}
	}
	/** Waits until `ok()` holds, at most `ms`. */
	async function until(ok: () => boolean, ms: number): Promise<boolean> {
		const end = Date.now() + ms;
		while (Date.now() < end) {
			if (ok()) return true;
			await new Promise((r) => setTimeout(r, 20));
		}
		return ok();
	}
	const refusals = (events: ProjectEvent[], code: string) =>
		events.filter(
			(e) =>
				e.event === "draft_refused" &&
				(e.data as { code?: string; reason?: string }).code === code &&
				(e.data as { reason?: string }).reason === "write_back",
		);
	/** A waiting result whose lsof answer is in, with this test holding the draft project's edit lock. */
	async function busyResult() {
		const p = await withPendingJob();
		p.lookups.release();
		const project = daemon.projects.get(p.id);
		await project.holdersLookedUp();
		const release = lockDraftProject(project.dir, "the test");
		project.writeBack(PLACEHOLDER, finished(p.id));
		return { ...p, project, release };
	}

	test(
		"a result refused with draft_busy is in the draft once the lock is released, with no further request (#1479)",
		() =>
			withRetry({ FISHCUT_DRAFT_RETRY_MS: "50" }, async () => {
				const p = await busyResult();
				expect(opacityInDraft(p.draft, p.segment)).not.toBe(0.6);
				p.release();
				expect(
					await until(() => opacityInDraft(p.draft, p.segment) === 0.6, 3_000),
				).toBe(true);
				expect(
					p.events
						.filter((e) => e.event === "draft_written")
						.map((e) => e.data),
				).toEqual([expect.objectContaining({ reason: "write_back" })]);
				// it cleared by itself: nothing for the person to act on
				expect(refusals(p.events, "draft_busy")).toEqual([]);
			}),
		SLOW,
	);

	test(
		"the retries stop at the count limit: one draft_busy report, then the result waits for the next written change (#1479)",
		() =>
			withRetry(
				{ FISHCUT_DRAFT_RETRY_MS: "40", FISHCUT_DRAFT_RETRIES: "4" },
				async () => {
					const p = await busyResult();
					const started = Date.now();
					// not reported while it is tried again
					expect(refusals(p.events, "draft_busy")).toEqual([]);
					expect(
						await until(
							() => refusals(p.events, "draft_busy").length > 0,
							3_000,
						),
					).toBe(true);
					expect(Date.now() - started).toBeGreaterThanOrEqual(4 * 40 - 20);
					await new Promise((r) => setTimeout(r, 300));
					expect(refusals(p.events, "draft_busy").length).toBe(1);
					p.release();
					await new Promise((r) => setTimeout(r, 300));
					// left as before #1479: not written by itself any more
					expect(opacityInDraft(p.draft, p.segment)).not.toBe(0.6);
					const r = await screen(at(p.id, "/apply"), {
						commands: [
							{
								type: "segment.set_transform",
								params: { segment_id: p.segment, props: { rotation: 5 } },
							},
						],
					});
					expect(r.status).toBe(200);
					expect(opacityInDraft(p.draft, p.segment)).toBe(0.6);
				},
			),
		SLOW,
	);

	test(
		"the retries stop at the time limit too, with one report (#1479)",
		() =>
			withRetry(
				{
					FISHCUT_DRAFT_RETRY_MS: "40",
					FISHCUT_DRAFT_RETRIES: "1000",
					FISHCUT_DRAFT_RETRY_LIMIT_MS: "300",
				},
				async () => {
					const p = await busyResult();
					const started = Date.now();
					expect(
						await until(
							() => refusals(p.events, "draft_busy").length > 0,
							3_000,
						),
					).toBe(true);
					const took = Date.now() - started;
					expect(took).toBeGreaterThanOrEqual(280);
					expect(took).toBeLessThan(2_000);
					await new Promise((r) => setTimeout(r, 200));
					expect(refusals(p.events, "draft_busy").length).toBe(1);
					p.release();
				},
			),
		SLOW,
	);

	test(
		"a result refused with draft_changed or draft_open is tried once, as before (#1479)",
		() =>
			withRetry({ FISHCUT_DRAFT_RETRY_MS: "30" }, async () => {
				for (const why of ["changed", "open"] as const) {
					const p = await withPendingJob();
					p.lookups.release();
					const project = daemon.projects.get(p.id);
					await project.holdersLookedUp();
					if (why === "open") writeFileSync(join(p.draft, ".locked"), "");
					else {
						// what CapCut does when it saves: the timeline file changes
						const timeline = join(
							p.draft,
							readDraftFolder(p.draft).timelinePath,
						);
						writeFileSync(timeline, `${readFileSync(timeline, "utf8")} `);
					}
					project.writeBack(PLACEHOLDER, finished(p.id));
					await new Promise((r) => setTimeout(r, 300));
					const code = why === "open" ? "draft_open" : "draft_changed";
					expect(refusals(p.events, code).length).toBe(1);
					expect(
						p.events.filter((e) => e.event === "draft_refused").length,
					).toBe(1);
				}
			}),
		SLOW,
	);

	test(
		"closing the project while a retry waits writes nothing afterwards (#1479)",
		() =>
			withRetry({ FISHCUT_DRAFT_RETRY_MS: "150" }, async () => {
				const p = await busyResult();
				expect((await local(at(p.id, "/close"), {})).status).toBe(200);
				p.release();
				await new Promise((r) => setTimeout(r, 500));
				expect(opacityInDraft(p.draft, p.segment)).not.toBe(0.6);
				expect(p.events.map((e) => e.event)).not.toContain("draft_written");
			}),
		SLOW,
	);

	/**
	 * The daemon's timers set with the retry delay `ms` (no other timer of the daemon or of these tests uses it): the
	 * ones still pending, and how many callbacks ran.
	 */
	async function withRetryTimers<T>(
		ms: number,
		fn: (timers: {
			pending: () => number;
			ran: () => number;
			fireNext: () => void;
		}) => Promise<T>,
	): Promise<T> {
		const set = globalThis.setTimeout;
		const clear = globalThis.clearTimeout;
		const pending = new Map<unknown, () => void>();
		let ran = 0;
		globalThis.setTimeout = ((
			cb: () => void,
			delay?: number,
			...rest: unknown[]
		) => {
			if (delay !== ms) return set(cb, delay, ...rest);
			const fire = () => {
				clear(timer);
				pending.delete(timer);
				ran++;
				cb();
			};
			const timer = set(fire, delay);
			pending.set(timer, fire);
			return timer;
		}) as typeof setTimeout;
		globalThis.clearTimeout = ((timer?: Parameters<typeof clearTimeout>[0]) => {
			pending.delete(timer);
			clear(timer);
		}) as typeof clearTimeout;
		try {
			return await fn({
				pending: () => pending.size,
				ran: () => ran,
				fireNext: () => {
					const fire = pending.values().next().value;
					if (!fire) throw new Error("no retry scheduled");
					fire();
				},
			});
		} finally {
			globalThis.setTimeout = set;
			globalThis.clearTimeout = clear;
		}
	}

	/** A 조각's rotation as CapCut's own files say it. */
	function rotationInDraft(draft: string, segment: string): unknown {
		const { doc } = draftToDocument(readDraftFolder(draft), {
			media: mediaByStat,
			cache: thisMacCache(),
		});
		return doc.tracks.flatMap((t) => t.segments).find((s) => s.id === segment)
			?.props.rotation;
	}
	const rotate = (segment: string) => ({
		commands: [
			{
				type: "segment.set_transform",
				params: { segment_id: segment, props: { rotation: 5 } },
			},
		],
	});

	// 607ece37e, 76661d2e7, 355b673c9: any number of rejected edits shares one pending
	// job retry. Re-import retires that result; releasing only the lock lets it land once.
	for (const finish of ["release", "reimport"] as const) {
		test(
			`a waiting result after repeated busy edits and ${finish}`,
			() =>
				withRetry(
					{ FISHCUT_DRAFT_RETRY_MS: "173", FISHCUT_DRAFT_RETRIES: "100" },
					() =>
						withRetryTimers(173, async (timers) => {
							for (const rejected of [0, 1, 2]) {
								const p = await busyResult();
								const file = join(p.draft, "draft_info.json");
								const original = readFileSync(file);
								try {
									for (let i = 0; i < rejected; i++) {
										const edit = await screen(
											at(p.id, "/apply"),
											rotate(p.segment),
										);
										expect(edit.body.error.code).toBe("draft_busy");
										expect(timers.pending()).toBe(1);
									}
								} finally {
									p.release();
								}
								if (finish === "reimport") {
									p.project.reimportDraft();
									expect(readFileSync(file)).toEqual(original);
								} else {
									expect(
										await until(
											() => p.events.some((e) => e.event === "draft_written"),
											5_000,
										),
									).toBe(true);
									expect(opacityInDraft(p.draft, p.segment)).toBe(0.6);
									expect(rotationInDraft(p.draft, p.segment)).not.toBe(5);
								}
								expect(timers.pending()).toBe(0);
								expect(
									p.events.filter((e) => e.event === "draft_written"),
								).toHaveLength(finish === "release" ? 1 : 0);
								daemon.projects.close(p.id);
							}
						}),
				),
			SLOW,
		);
	}

	test(
		"a lookup's answer during the wait tries once more without a second timer; after close no retry runs (#1479)",
		() =>
			withRetry({ FISHCUT_DRAFT_RETRY_MS: "173" }, () =>
				withRetryTimers(173, async (timers) => {
					const p = await busyResult();
					expect(timers.pending()).toBe(1);
					// a request that asks lsof and then fails before writing: only the lookup's answer tries the result
					const bad = await screen(at(p.id, "/apply"), {
						commands: [{ type: "no.such_command", params: {} }],
					});
					expect(bad.status).toBeGreaterThanOrEqual(400);
					expect(timers.pending()).toBe(1);
					await new Promise((r) => setTimeout(r, 400));
					expect(timers.pending()).toBe(1);
					expect((await local(at(p.id, "/close"), {})).status).toBe(200);
					expect(timers.pending()).toBe(0);
					const ran = timers.ran();
					await new Promise((r) => setTimeout(r, 400));
					expect(timers.ran()).toBe(ran);
					p.release();
				}),
			),
		SLOW,
	);

	test(
		"a request refused with draft_busy while a result waits gets its 409; the result keeps waiting and goes in (#1479)",
		() => {
			// The busy request must finish while the lock is still held. Drive its pending retry only after release.
			const delay = SLOW + 1;
			return withRetry({ FISHCUT_DRAFT_RETRY_MS: String(delay) }, () =>
				withRetryTimers(delay, async (timers) => {
					const p = await busyResult();
					try {
						// A pending job and the screen edit compete for the same lock.
						const r = await screen(at(p.id, "/apply"), rotate(p.segment));
						expect(r.status).toBe(409);
						expect(r.body.error.code).toBe("draft_busy");
						expect(
							p.events.filter(
								(e) =>
									e.event === "draft_refused" &&
									(e.data as { reason?: string }).reason !== "write_back",
							),
						).toEqual([
							expect.objectContaining({
								data: expect.objectContaining({ code: "draft_busy" }),
							}),
						]);
						expect(timers.pending()).toBe(1);
						expect(p.events.some((e) => e.event === "draft_written")).toBe(
							false,
						);
					} finally {
						p.release();
					}
					timers.fireNext();
					await p.project.holdersLookedUp();
					expect(opacityInDraft(p.draft, p.segment)).toBe(0.6);
					expect(
						p.events.filter((e) => e.event === "draft_written"),
					).toHaveLength(1);
					expect(timers.pending()).toBe(0);
					expect(rotationInDraft(p.draft, p.segment)).not.toBe(5);
					expect(refusals(p.events, "draft_busy")).toEqual([]);
				}),
			);
		},
		SLOW,
	);

	test(
		"a waiting result and a request refused with draft_open: the wait is used up and reported once, as before (#1479)",
		() =>
			withRetry({ FISHCUT_DRAFT_RETRY_MS: "5000" }, async () => {
				const p = await busyResult();
				// the lock goes, CapCut opens the draft before the next try
				p.release();
				writeFileSync(join(p.draft, ".locked"), "");
				const r = await screen(at(p.id, "/apply"), rotate(p.segment));
				expect(r.status).toBe(409);
				expect(r.body.error.code).toBe("draft_open");
				expect(refusals(p.events, "draft_open").length).toBe(1);
				rmSync(join(p.draft, ".locked"));
				await new Promise((r) => setTimeout(r, 300));
				expect(opacityInDraft(p.draft, p.segment)).not.toBe(0.6);
				const next = await screen(at(p.id, "/apply"), rotate(p.segment));
				expect(next.status).toBe(200);
				expect(opacityInDraft(p.draft, p.segment)).toBe(0.6);
			}),
		SLOW,
	);
});

describe("#1480: one 시작 백업 per history, whatever the writes record", () => {
	/** A draft project whose document holds two pending jobs' placeholders, and the video 조각 at `opacity`. */
	async function withTwoJobs(opacity?: number) {
		const draft = join(root, "drafts", `fishcut-test-start-${n}`);
		const dir = join(root, "projects", `start${n++}`);
		cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
		const folder = readDraftFolder(draft);
		const plain = JSON.parse(
			JSON.stringify(
				draftToDocument(folder, { media: mediaByStat, cache: thisMacCache() })
					.doc,
			),
		) as VideoDocument;
		const segment = plain.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "video")?.id as string;
		const placeholder = (id: string) => ({
			id,
			kind: "placeholder",
			provenance: {
				provider: "fake-job",
				recipe_hash: "e".repeat(64),
				job_id: `job_${id}`,
			},
			props: { for_kind: "audio", label: "fake job" },
		});
		const doc = {
			...plain,
			id: crypto.randomUUID(),
			assets: [...plain.assets, placeholder("job_one"), placeholder("job_two")],
			tracks: plain.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) =>
					s.id === segment && opacity !== undefined
						? { ...s, props: { ...s.props, opacity } }
						: s,
				),
			})),
		} as VideoDocument;
		startDraftProject(dir, {
			draft,
			source: folder,
			doc,
			documentId: plain.id,
		});
		const opened = await local("/api/projects/open", { path: dir });
		expect(opened.body.error).toBeUndefined();
		const id = opened.body.project.id as string;
		await daemon.projects.get(id).holdersLookedUp();
		return { draft, dir, id, segment };
	}

	/** A job's finished asset: a sound like the draft's own, under the placeholder's id. */
	function finished(id: string, placeholder: string) {
		const sound = daemon.projects
			.get(id)
			.doc.assets.find((a) => a.kind === "audio");
		if (!sound) throw new Error("the synthetic draft has no sound");
		const { capcut: _capcut, ...plain } = sound;
		return { ...plain, id: placeholder };
	}

	const startsIn = (dir: string) =>
		existsSync(join(dir, "backups"))
			? readdirSync(join(dir, "backups")).filter((x) => x.endsWith("-start"))
			: [];

	// 978b12b29: job write-backs create no user undo entry. Regardless of their order
	// or whether the first changes CapCut bytes, exactly one baseline belongs to this history.
	for (const initialOpacity of [undefined, 0.6]) {
		test(
			`the draft baseline survives generated job order (opacity ${initialOpacity})`,
			async () => {
				for (const order of [
					["job_one", "job_two"],
					["job_two", "job_one"],
				]) {
					const p = await withTwoJobs(initialOpacity);
					const before = readFileSync(join(p.draft, "draft_info.json"));
					for (const job of order) {
						daemon.projects.get(p.id).writeBack(job, finished(p.id, job));
						const starts = startsIn(p.dir);
						expect(starts).toHaveLength(1);
						expect(
							readFileSync(
								join(p.dir, "backups", starts[0] as string, "draft_info.json"),
							),
						).toEqual(before);
					}
					if (initialOpacity !== undefined)
						expect(opacityInDraft(p.draft, p.segment)).toBe(initialOpacity);
					daemon.projects.close(p.id);
				}
			},
			SLOW,
		);
	}

	test(
		"a start with nothing to write, then an edit: one 시작 백업",
		async () => {
			const p = await withTwoJobs();
			const before = readFileSync(join(p.draft, "draft_info.json"), "utf8");
			daemon.projects.get(p.id).writeBack("job_one", finished(p.id, "job_one"));
			// the result changed the document, not the draft
			expect(readFileSync(join(p.draft, "draft_info.json"), "utf8")).toBe(
				before,
			);
			expect(startsIn(p.dir)).toHaveLength(1);
			const edit = await screen(at(p.id, "/apply"), {
				commands: [opacity(p.segment, 0.3)],
			});
			expect(edit.status).toBe(200);
			expect(opacityInDraft(p.draft, p.segment)).toBe(0.3);
			expect(startsIn(p.dir)).toHaveLength(1);
		},
		SLOW,
	);
});
