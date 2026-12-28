// The daemon writes a CapCut draft's cover for `./fishcut capcut cover set` (#1516): POST /api/capcut/draft-cover, on
// the Unix socket only. Under the draft's edit lock it checks that the draft is still the one the CLI read, refuses a
// draft CapCut has open, backs the draft up, writes the cover and reads it back. No history takes it, and the draft's
// timeline stays as it was, so a draft project goes on with its history.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	DRAFT_COVER_FILE,
	draftHolders,
	draftProjectDir,
	draftReadStamp,
	type Holder,
	lockDraftProject,
	mediaByStat,
	PROJECT_BACKUPS_KEPT,
	startDraftProject,
	thisMacCache,
	timelineSha,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import type { VideoDocument } from "@fishcut/core/document";
import { Daemon } from "../src/daemon.ts";
import type { ProjectEvent } from "../src/project.ts";

// each write asks lsof whether CapCut has the draft open and reads the draft back
const SLOW = 60_000;

let root: string;
let src: string;
let daemon: Daemon;
let token = "";
let n = 0;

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

/** Over the 127.0.0.1 port with the token: the screen. */
async function screen(path: string, body?: unknown): Promise<Answer> {
	const r = await fetch(`${daemon.url}${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		headers: { authorization: `Bearer ${token}` },
	});
	return { status: r.status, body: await r.json() };
}

/** Drafts whose `lsof` gives no answer (missing, or out of time). */
const unanswered = new Set<string>();
/** Drafts whose next `lsof` answer a test holds back (`holdNextLookup`); later lookups answer at once. */
const heldBack = new Map<
	string,
	{ gate: Promise<void>; answered: () => void }
>();
async function lookupHolders(
	draft: string,
): Promise<readonly Holder[] | undefined> {
	const held = heldBack.get(draft);
	heldBack.delete(draft);
	await held?.gate;
	try {
		if (unanswered.has(draft)) return undefined;
		return await draftHolders(draft);
	} finally {
		held?.answered();
	}
}
/** Holds the next lookup of `draft`: `release` lets it go, `answered` resolves once that lookup has answered. */
function holdNextLookup(draft: string): {
	release: () => void;
	answered: Promise<void>;
} {
	let open!: () => void;
	let answered!: () => void;
	const done = new Promise<void>((r) => {
		answered = r;
	});
	heldBack.set(draft, {
		gate: new Promise<void>((r) => {
			open = r;
		}),
		answered,
	});
	return { release: () => open(), answered: done };
}

const dataDir = () => join(root, "data");

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-cover.")));
	process.env.FISHCUT_PROJECTS_DIR = join(root, "fishcut-projects");
	const media = join(root, "media");
	mkdirSync(media, { recursive: true });
	for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, f), `fake bytes of ${f}`);
	src = join(root, "src");
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(src, rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
	}
	daemon = new Daemon({
		dataDir: dataDir(),
		socket: join(root, "d.sock"),
		gitSha: "test",
		draftHolders: lookupHolders,
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(dataDir(), "daemon.json"), "utf8"),
	).token;
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

/** A fresh copy of the synthetic draft, and its first video 조각. */
function freshDraft(): { draft: string; segment: string } {
	const dir = mkdtempSync(join(root, "case-"));
	const draft = join(dir, "fishcut-test-cover");
	cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
	const doc = documentOf(draft);
	return {
		draft,
		segment: doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind === "video")?.id as string,
	};
}

function documentOf(draft: string): VideoDocument {
	return draftToDocument(readDraftFolder(draft), {
		media: mediaByStat,
		cache: thisMacCache(),
	}).doc as VideoDocument;
}

function opacityInDraft(draft: string, segment: string): unknown {
	return documentOf(draft)
		.tracks.flatMap((t) => t.segments)
		.find((s) => s.id === segment)?.props.opacity;
}

/** A small file that starts like a JPEG (what the CLI's ffmpeg makes); `tag` tells covers apart. */
function picture(tag: string): string {
	const file = join(root, "pictures", `${tag}.jpg`);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(
		file,
		Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)]),
	);
	return file;
}

/** The draft's files other than the cover, path -> bytes. */
function filesOf(dir: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const rel of readdirSync(dir, {
		recursive: true,
		encoding: "utf8",
	}).sort()) {
		if (rel === DRAFT_COVER_FILE) continue;
		try {
			out.set(rel, readFileSync(join(dir, rel), "latin1"));
		} catch {
			out.set(rel, "<dir>");
		}
	}
	return out;
}

/** `POST /api/capcut/draft-cover` as the CLI sends it, the stamp of the draft as it is now unless given. */
function cover(
	draft: string,
	o: {
		cover?: string;
		target?: string;
		backup_dir?: string;
		read_stamp?: string;
	} = {},
): Promise<Answer> {
	return local("/api/capcut/draft-cover", {
		draft,
		cover: o.cover ?? picture(`c${n++}`),
		read_stamp: o.read_stamp ?? draftReadStamp(readDraftFolder(draft)),
		...(o.target !== undefined ? { target: o.target } : {}),
		...(o.backup_dir !== undefined ? { backup_dir: o.backup_dir } : {}),
	});
}

const start = (draft: string) =>
	local("/api/capcut/draft-project", { draft, source: draft });
const at = (id: string, rest = "") => `/api/projects/${id}${rest}`;
const opacity = (segment: string, value: number) => ({
	type: "segment.set_transform",
	params: { segment_id: segment, props: { opacity: value } },
});
const backupsOf = (draft: string) => {
	const dir = join(draftProjectDir(dataDir(), draft), "backups");
	return existsSync(dir) ? readdirSync(dir).sort() : [];
};
/** How many entries the project's history can undo. */
const undoCount = (id: string): number =>
	(daemon.projects.get(id).summary() as { undo: unknown[] }).undo.length;

describe("the daemon writes a draft's cover (#1516)", () => {
	test("only on the Unix socket: the 127.0.0.1 port is refused and nothing is written", async () => {
		const { draft } = freshDraft();
		const before = filesOf(draft);
		const r = await screen("/api/capcut/draft-cover", {
			draft,
			cover: picture("port"),
			read_stamp: draftReadStamp(readDraftFolder(draft)),
		});
		expect(r.status).toBe(403);
		expect(r.body.error.code).toBe("socket_only");
		expect(filesOf(draft)).toEqual(before);
		expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
		expect(existsSync(draftProjectDir(dataDir(), draft))).toBe(false);
	});

	test("a request it cannot take: relative paths, a cover that is not a JPEG, a missing field", async () => {
		const { draft } = freshDraft();
		const stamp = draftReadStamp(readDraftFolder(draft));
		const notJpeg = join(root, "not.jpg");
		writeFileSync(notJpeg, "PNG? no");
		const cases: [unknown, number, string][] = [
			[
				{ draft: "drafts/x", cover: picture("rel"), read_stamp: stamp },
				400,
				"path_not_absolute",
			],
			[{ draft, cover: notJpeg, read_stamp: stamp }, 400, "bad_request"],
			[
				{ draft, cover: join(root, "none.jpg"), read_stamp: stamp },
				400,
				"bad_request",
			],
			[{ draft, cover: picture("nostamp") }, 400, "bad_request"],
			[
				{ draft, cover: picture("relout"), read_stamp: stamp, target: "out" },
				400,
				"path_not_absolute",
			],
		];
		for (const [body, status, code] of cases) {
			const r = await local("/api/capcut/draft-cover", body);
			expect([r.status, r.body.error?.code]).toEqual([status, code]);
		}
		expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
	});

	test(
		"no draft project: the cover is written, the backup is in the project's backups folder, nothing else; the next edit starts the project",
		async () => {
			const { draft, segment } = freshDraft();
			const before = filesOf(draft);
			const sha = timelineSha(draft, readDraftFolder(draft).timelinePath);
			const pic = picture("none");
			const opened = daemon.projects.list().length;
			const r = await cover(draft, { cover: pic });
			expect(r.body.error).toBeUndefined();
			expect(r.body).toMatchObject({ target: draft, verified: true });
			expect(readFileSync(join(draft, DRAFT_COVER_FILE))).toEqual(
				readFileSync(pic),
			);
			// every other file byte for byte, the timeline sha the same
			expect(filesOf(draft)).toEqual(before);
			expect(timelineSha(draft, readDraftFolder(draft).timelinePath)).toBe(sha);
			// the backup: an ordinary one (not a start backup) in the draft project's own folder, the draft as it was
			const backups = backupsOf(draft);
			expect(backups).toHaveLength(1);
			expect(backups[0]).toMatch(/\.fishcut-backup-\d{8}-\d{6}(-\d+)?$/);
			expect(r.body.backup).toBe(
				join(
					draftProjectDir(dataDir(), draft),
					"backups",
					backups[0] as string,
				),
			);
			expect(filesOf(r.body.backup)).toEqual(before);
			// no project made or opened, no edit.lock left, and no copy beside the draft
			expect(daemon.projects.list().length).toBe(opened);
			expect(readdirSync(draftProjectDir(dataDir(), draft))).toEqual([
				"backups",
			]);
			expect(
				readdirSync(join(draft, "..")).filter((f) =>
					f.includes("fishcut-backup"),
				),
			).toEqual([]);
			// the next edit starts the draft's history
			const s = await start(draft);
			expect(s.body).toMatchObject({ opened: true, started: true });
			const id = s.body.project.id as string;
			expect(
				(await screen(at(id, "/apply"), { commands: [opacity(segment, 0.3)] }))
					.status,
			).toBe(200);
			expect(opacityInDraft(draft, segment)).toBe(0.3);
			expect(readFileSync(join(draft, DRAFT_COVER_FILE))).toEqual(
				readFileSync(pic),
			);
			await local(at(id, "/close"), {});
		},
		SLOW,
	);

	for (const state of ["open", "closed"] as const)
		test(
			`a draft project ${state}: cover set, then edit: started false, undo moves the edit, the cover stays`,
			async () => {
				const { draft, segment } = freshDraft();
				const s = await start(draft);
				const id = s.body.project.id as string;
				expect(
					(
						await screen(at(id, "/apply"), {
							commands: [opacity(segment, 0.4)],
						})
					).status,
				).toBe(200);
				if (state === "closed") await local(at(id, "/close"), {});
				const events: ProjectEvent[] = [];
				if (state === "open")
					daemon.projects.get(id).subscribe((e) => events.push(e));
				const pic = picture(`project-${state}`);
				const r = await cover(draft, { cover: pic });
				expect(r.body.error).toBeUndefined();
				// the cover is not a change of the document: no event, no entry
				expect(events).toEqual([]);
				const again = await start(draft);
				expect(again.body).toMatchObject({
					opened: state === "closed",
					started: false,
				});
				const id2 = again.body.project.id as string;
				expect(undoCount(id2)).toBe(1);
				expect(
					(
						await screen(at(id2, "/apply"), {
							commands: [opacity(segment, 0.7)],
						})
					).status,
				).toBe(200);
				expect(opacityInDraft(draft, segment)).toBe(0.7);
				expect((await screen(at(id2, "/undo"), {})).status).toBe(200);
				expect(opacityInDraft(draft, segment)).toBe(0.4);
				expect((await screen(at(id2, "/undo"), {})).status).toBe(200);
				expect(opacityInDraft(draft, segment)).toBe(1);
				expect(readFileSync(join(draft, DRAFT_COVER_FILE))).toEqual(
					readFileSync(pic),
				);
				await local(at(id2, "/close"), {});
			},
			SLOW,
		);

	test(
		"a draft another write saved after the CLI read it: 409 draft_changed, retryable, nothing written",
		async () => {
			const { draft } = freshDraft();
			const read = draftReadStamp(readDraftFolder(draft));
			const meta = join(draft, "draft_meta_info.json");
			writeFileSync(
				meta,
				readFileSync(meta, "utf8").replace("{", '{"saved":1,'),
			);
			const before = filesOf(draft);
			const r = await cover(draft, { read_stamp: read });
			expect(r.status).toBe(409);
			expect(r.body.error).toMatchObject({
				code: "draft_changed",
				retryable: true,
			});
			expect(r.body.error.message).toContain(
				"changed while the cover was being made",
			);
			expect(filesOf(draft)).toEqual(before);
			expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
			expect(backupsOf(draft)).toEqual([]);
		},
		SLOW,
	);

	test(
		"a draft CapCut has open (.locked) is refused, not retryable; one nobody could check is refused, retryable",
		async () => {
			const { draft } = freshDraft();
			writeFileSync(join(draft, ".locked"), "");
			const open = await cover(draft);
			expect(open.status).toBe(409);
			expect(open.body.error).toMatchObject({
				code: "draft_open",
				retryable: false,
			});
			expect(open.body.error.message).toContain(
				"refusing to edit a draft CapCut has open",
			);
			rmSync(join(draft, ".locked"));
			unanswered.add(draft);
			try {
				const unchecked = await cover(draft);
				expect(unchecked.status).toBe(409);
				expect(unchecked.body.error).toMatchObject({
					code: "draft_unchecked",
					retryable: true,
				});
				// the marker still says open when lsof gives no answer
				writeFileSync(join(draft, ".locked"), "");
				expect((await cover(draft)).body.error.code).toBe("draft_open");
				rmSync(join(draft, ".locked"));
			} finally {
				unanswered.delete(draft);
			}
			expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
			expect(backupsOf(draft)).toEqual([]);
		},
		SLOW,
	);

	// #1416 (f685960ca): a cover never borrows another writer's edit lock or staging directory.
	for (const active of [0, 1, 3])
		test(
			`a busy cover keeps all ${active} unrelated staging directories and writes only after release`,
			async () => {
				const { draft } = freshDraft();
				const stages = Array.from({ length: active }, (_, i) =>
					join(
						dirname(draft),
						`.${basename(draft)}.fishcut-writing-${process.pid}-${i.toString(16).padStart(8, "0")}`,
					),
				);
				for (const dir of stages) {
					mkdirSync(dir);
					writeFileSync(join(dir, "sentinel"), "other writer");
				}
				const release = lockDraftProject(
					draftProjectDir(dataDir(), draft),
					"the test",
				);
				try {
					const r = await cover(draft);
					expect(r.status).toBe(409);
					expect(r.body.error).toMatchObject({
						code: "draft_busy",
						retryable: true,
					});
					expect(r.body.error.message).toContain(
						"another Fishcut process is writing",
					);
				} finally {
					release();
				}
				expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
				expect(backupsOf(draft)).toEqual([]);
				const next = await cover(draft);
				expect(next.status).toBe(200);
				for (const dir of stages)
					expect(readFileSync(join(dir, "sentinel"), "utf8")).toBe(
						"other writer",
					);
			},
			SLOW,
		);

	test(
		"--backup-dir: the backup goes exactly there and is never pruned; a folder inside the draft is refused",
		async () => {
			const { draft } = freshDraft();
			const mine = join(root, "my-backups", String(n++));
			for (let i = 0; i < PROJECT_BACKUPS_KEPT + 1; i++) {
				const r = await cover(draft, { backup_dir: mine });
				expect(r.body.error).toBeUndefined();
				expect(r.body.backup.startsWith(`${mine}/`)).toBe(true);
			}
			expect(readdirSync(mine)).toHaveLength(PROJECT_BACKUPS_KEPT + 1);
			expect(backupsOf(draft)).toEqual([]);
			const inside = await cover(draft, { backup_dir: join(draft, "bk") });
			expect(inside.status).toBe(409);
			expect(inside.body.error).toMatchObject({
				code: "draft_refused",
				retryable: false,
			});
			expect(existsSync(join(draft, "bk"))).toBe(false);
		},
		SLOW,
	);

	test(
		"the project's backups folder is pruned like the daemon's own writes",
		async () => {
			const { draft } = freshDraft();
			for (let i = 0; i < PROJECT_BACKUPS_KEPT + 2; i++)
				expect((await cover(draft)).body.error).toBeUndefined();
			expect(backupsOf(draft)).toHaveLength(PROJECT_BACKUPS_KEPT);
		},
		SLOW,
	);

	test(
		"--out: a new draft with the cover, no backup; a target that is taken or overlaps is refused",
		async () => {
			const { draft } = freshDraft();
			const before = filesOf(draft);
			const out = join(dirname(draft), "fishcut-test-out");
			const pic = picture("out");
			// the stamp is not checked for a copy: the copy is of the draft as it is when written
			const r = await cover(draft, {
				target: out,
				cover: pic,
				read_stamp: "x",
			});
			expect(r.body.error).toBeUndefined();
			expect(r.body).toMatchObject({
				target: out,
				backup: null,
				verified: true,
			});
			expect(readFileSync(join(out, DRAFT_COVER_FILE))).toEqual(
				readFileSync(pic),
			);
			expect(filesOf(draft)).toEqual(before);
			expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
			const taken = join(dirname(draft), "taken");
			mkdirSync(taken, { recursive: true });
			writeFileSync(join(taken, "x.txt"), "mine");
			for (const target of [taken, join(draft, "inside")]) {
				const refused = await cover(draft, { target });
				expect(refused.status).toBe(409);
				expect(refused.body.error).toMatchObject({
					code: "draft_refused",
					retryable: false,
				});
			}
			expect(readdirSync(taken)).toEqual(["x.txt"]);
			expect(existsSync(join(draft, "inside"))).toBe(false);
		},
		SLOW,
	);

	test(
		"a written draft that does not read back: 409 draft_unverified, the draft put back as it was; a new folder is not left",
		async () => {
			const { draft } = freshDraft();
			// a draft the folder reader takes and the codec refuses (no id): the read-back fails after the write
			const info = join(draft, readDraftFolder(draft).timelinePath);
			const parsed = JSON.parse(readFileSync(info, "utf8"));
			delete parsed.id;
			writeFileSync(info, JSON.stringify(parsed));
			const before = filesOf(draft);
			const dir = dirname(draft);
			const neighbor = ".fishcut-test-neighbor.fishcut-writing-1234-00000000";
			mkdirSync(join(dir, neighbor));
			writeFileSync(join(dir, neighbor, "sentinel"), "other draft");
			const siblings = readdirSync(dir).sort();
			const r = await cover(draft);
			expect(r.status).toBe(409);
			expect(r.body.error.code).toBe("draft_unverified");
			expect(r.body.error.message).toContain("put back as it was");
			expect(filesOf(draft)).toEqual(before);
			expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
			expect(readdirSync(dir).sort()).toEqual(siblings);
			const out = join(dir, "fishcut-test-unread");
			const copy = await cover(draft, { target: out });
			expect(copy.body.error.code).toBe("draft_unverified");
			expect(copy.body.error.message).toContain(
				`nothing was written to ${out}`,
			);
			expect(existsSync(out)).toBe(false);
			// no staging folder of the write is left beside the target either
			expect(readdirSync(dir).sort()).toEqual(siblings);
			expect(readFileSync(join(dir, neighbor, "sentinel"), "utf8")).toBe(
				"other draft",
			);
		},
		SLOW,
	);
});

describe("a cover set while the open project is busy (#1516)", () => {
	test(
		"during a drag: the cover is written, the drag's commit then writes the draft with the cover kept, one entry",
		async () => {
			const { draft, segment } = freshDraft();
			const s = await start(draft);
			const id = s.body.project.id as string;
			const begin = await screen(at(id, "/gesture/begin"), { label: "끌기" });
			const gid = begin.body.gesture_id;
			await screen(at(id, "/gesture/update"), {
				gesture_id: gid,
				commands: [opacity(segment, 0.5)],
			});
			const pic = picture("drag");
			const r = await cover(draft, { cover: pic });
			expect(r.body.error).toBeUndefined();
			// the drag is still open and not in the draft
			expect(opacityInDraft(draft, segment)).toBe(1);
			const c = await screen(at(id, "/gesture/commit"), { gesture_id: gid });
			expect(c.status).toBe(200);
			expect(opacityInDraft(draft, segment)).toBe(0.5);
			expect(readFileSync(join(draft, DRAFT_COVER_FILE))).toEqual(
				readFileSync(pic),
			);
			expect(undoCount(id)).toBe(1);
			expect((await screen(at(id, "/undo"), {})).status).toBe(200);
			expect(opacityInDraft(draft, segment)).toBe(1);
			expect(readFileSync(join(draft, DRAFT_COVER_FILE))).toEqual(
				readFileSync(pic),
			);
			await local(at(id, "/close"), {});
		},
		SLOW,
	);

	test(
		"while an earlier request holds the project's turn: the cover waits for it; read before that write, it is refused (retryable) and the next one lands",
		async () => {
			const { draft, segment } = freshDraft();
			const s = await start(draft);
			const id = s.body.project.id as string;
			const { release } = holdNextLookup(draft);
			const done: string[] = [];
			// the edit takes the turn and waits on its lsof answer; the cover set queues behind it
			const edit = screen(at(id, "/apply"), {
				commands: [opacity(segment, 0.2)],
			}).then((r) => {
				done.push("edit");
				return r;
			});
			// the edit holds the turn once its lookup took the held answer
			for (let i = 0; heldBack.has(draft) && i < 500; i++)
				await new Promise((r) => setTimeout(r, 10));
			expect(heldBack.has(draft)).toBe(false);
			const pic = picture("turn");
			const c = cover(draft, { cover: pic }).then((r) => {
				done.push("cover");
				return r;
			});
			await new Promise((r) => setTimeout(r, 200));
			expect(done).toEqual([]);
			expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
			release();
			expect((await edit).status).toBe(200);
			// the CLI read the draft before the edit wrote it: what it read is gone, so nothing is written
			expect((await c).body.error).toMatchObject({
				code: "draft_changed",
				retryable: true,
			});
			expect(done).toEqual(["edit", "cover"]);
			expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
			expect(opacityInDraft(draft, segment)).toBe(0.2);
			// tried again (what the CLI's retryable answer asks for): the edit's write stays, the cover is added
			expect((await cover(draft, { cover: pic })).body.error).toBeUndefined();
			expect(opacityInDraft(draft, segment)).toBe(0.2);
			expect(readFileSync(join(draft, DRAFT_COVER_FILE))).toEqual(
				readFileSync(pic),
			);
			expect(undoCount(id)).toBe(1);
			await local(at(id, "/close"), {});
		},
		SLOW,
	);

	test(
		"while a job's result waits to be tried again after draft_busy: the cover is refused while the lock is held, then both land",
		async () => {
			const old = process.env.FISHCUT_DRAFT_RETRY_MS;
			process.env.FISHCUT_DRAFT_RETRY_MS = "300";
			try {
				const { draft, segment } = freshDraft();
				// a draft project (in the folder the daemon names) whose document has a pending job and a 조각 at 0.6
				const dir = draftProjectDir(dataDir(), draft);
				const folder = readDraftFolder(draft);
				const plain = JSON.parse(
					JSON.stringify(documentOf(draft)),
				) as VideoDocument;
				const PLACEHOLDER = "asset_job_pending";
				startDraftProject(dir, {
					draft,
					source: folder,
					doc: {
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
							segments: t.segments.map((x) =>
								x.id === segment
									? { ...x, props: { ...x.props, opacity: 0.6 } }
									: x,
							),
						})),
					} as VideoDocument,
					documentId: plain.id,
				});
				const opened = await local("/api/projects/open", { path: dir });
				expect(opened.body.error).toBeUndefined();
				const id = opened.body.project.id as string;
				const project = daemon.projects.get(id);
				await project.holdersLookedUp();
				const events: ProjectEvent[] = [];
				project.subscribe((e) => events.push(e));
				const sound = project.doc.assets.find((a) => a.kind === "audio");
				if (!sound) throw new Error("the synthetic draft has no sound");
				const { capcut: _capcut, ...finished } = sound;
				// another Fishcut process holds the edit lock: the result is refused with draft_busy and waits
				const unlock = lockDraftProject(dir, "the test");
				project.writeBack(PLACEHOLDER, { ...finished, id: PLACEHOLDER });
				const entries = undoCount(id);
				const pic = picture("retry");
				const busy = await cover(draft, { cover: pic });
				expect(busy.status).toBe(409);
				expect(busy.body.error).toMatchObject({
					code: "draft_busy",
					retryable: true,
				});
				expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
				expect(opacityInDraft(draft, segment)).toBe(1);
				unlock();
				// sent again until it lands, as the CLI's retryable answer asks: a refusal (the result's retry wrote the
				// draft after this read) writes nothing
				const refusals: string[] = [];
				for (let i = 0; i < 5; i++) {
					const r = await cover(draft, { cover: pic });
					if (r.body.error === undefined) break;
					expect(r.body.error.retryable).toBe(true);
					refusals.push(r.body.error.code);
					expect(existsSync(join(draft, DRAFT_COVER_FILE))).toBe(false);
				}
				expect(refusals.length).toBeLessThan(5);
				for (const code of refusals)
					expect(["draft_busy", "draft_changed"]).toContain(code);
				const end = Date.now() + 5_000;
				while (opacityInDraft(draft, segment) !== 0.6 && Date.now() < end)
					await new Promise((x) => setTimeout(x, 30));
				expect(opacityInDraft(draft, segment)).toBe(0.6);
				expect(readFileSync(join(draft, DRAFT_COVER_FILE))).toEqual(
					readFileSync(pic),
				);
				expect(
					events
						.filter((e) => e.event === "draft_written")
						.map((e) => (e.data as { reason?: string }).reason),
				).toEqual(["write_back"]);
				expect(events.filter((e) => e.event === "draft_refused")).toEqual([]);
				expect(undoCount(id)).toBe(entries);
				await local(at(id, "/close"), {});
			} finally {
				if (old === undefined) delete process.env.FISHCUT_DRAFT_RETRY_MS;
				else process.env.FISHCUT_DRAFT_RETRY_MS = old;
			}
		},
		SLOW,
	);

	// #1516 (783922ecb): once an in-place cover request has timed out it cannot change either an existing
	// cover or one written by the next request, even though its delayed file-holder lookup completes later.
	test(
		"expired cover requests preserve every initial and subsequent cover state",
		async () => {
			for (const existing of [false, true]) {
				for (const nextWrite of [false, true]) {
					const { draft } = freshDraft();
					const prior = picture(`prior-${existing}-${nextWrite}`);
					const current = join(draft, DRAFT_COVER_FILE);
					if (existing) cpSync(prior, current);
					const s = await start(draft);
					const id = s.body.project.id as string;
					const old = process.env.FISHCUT_DRAFT_TURN_HOLD_MS;
					const { release, answered } = holdNextLookup(draft);
					try {
						process.env.FISHCUT_DRAFT_TURN_HOLD_MS = "150";
						const r = await cover(draft, {
							cover: picture(`expired-${existing}-${nextWrite}`),
						});
						expect(r.status).toBe(503);
						expect(r.body.error).toMatchObject({
							code: "draft_turn_timeout",
							retryable: true,
						});
						expect(heldBack.has(draft)).toBe(false);
						if (old === undefined)
							delete process.env.FISHCUT_DRAFT_TURN_HOLD_MS;
						else process.env.FISHCUT_DRAFT_TURN_HOLD_MS = old;
						let expected = existing ? readFileSync(prior) : undefined;
						if (nextWrite) {
							const next = picture(`replacement-${existing}`);
							expect((await cover(draft, { cover: next })).body.verified).toBe(
								true,
							);
							expected = readFileSync(next);
						}
						const backups = backupsOf(draft);
						release();
						await answered;
						await new Promise<void>((resolve) => setImmediate(resolve));
						expect(
							existsSync(current) ? readFileSync(current) : undefined,
						).toEqual(expected);
						expect(backupsOf(draft)).toEqual(backups);
					} finally {
						release();
						if (old === undefined)
							delete process.env.FISHCUT_DRAFT_TURN_HOLD_MS;
						else process.env.FISHCUT_DRAFT_TURN_HOLD_MS = old;
						await local(at(id, "/close"), {});
					}
				}
			}
		},
		SLOW,
	);
});

describe("a draft given through a symbolic link (#1565)", () => {
	/** A fresh draft and a link to it in another folder; the link's name is its own. */
	function linked(): { draft: string; segment: string; link: string } {
		const { draft, segment } = freshDraft();
		const link = join(root, "links", `fishcut-test-link-${n++}`, "draft");
		mkdirSync(join(link, ".."), { recursive: true });
		symlinkSync(draft, link);
		return { draft, segment, link };
	}

	test(
		"in place: the cover goes into the draft the link points to, the link stays a link, the answer names the draft",
		async () => {
			const { draft, link } = linked();
			const before = filesOf(draft);
			const pic = picture("link");
			const r = await cover(link, { cover: pic });
			expect(r.body.error).toBeUndefined();
			expect(r.body).toMatchObject({ target: draft, verified: true });
			expect(readFileSync(join(draft, DRAFT_COVER_FILE))).toEqual(
				readFileSync(pic),
			);
			expect(filesOf(draft)).toEqual(before);
			expect(lstatSync(link).isSymbolicLink()).toBe(true);
			// nothing new beside the link or the draft: the backup is in the draft's project, the same one as without the link
			expect(readdirSync(join(link, ".."))).toEqual(["draft"]);
			expect(
				readdirSync(join(draft, "..")).filter((f) =>
					f.startsWith(`${draft.split("/").pop()}.`),
				),
			).toEqual([]);
			expect(draftProjectDir(dataDir(), link)).toBe(
				draftProjectDir(dataDir(), draft),
			);
			expect(
				r.body.backup.startsWith(
					`${draftProjectDir(dataDir(), draft)}/backups/`,
				),
			).toBe(true);
			expect(backupsOf(draft)).toHaveLength(1);
		},
		SLOW,
	);

	test(
		"the draft's project open in the daemon: the cover through the link waits for that project's turn",
		async () => {
			const { draft, segment, link } = linked();
			const s = await start(draft);
			const id = s.body.project.id as string;
			const { release } = holdNextLookup(draft);
			const done: string[] = [];
			const edit = screen(at(id, "/apply"), {
				commands: [opacity(segment, 0.2)],
			}).then((r) => {
				done.push("edit");
				return r;
			});
			for (let i = 0; heldBack.has(draft) && i < 500; i++)
				await new Promise((r) => setTimeout(r, 10));
			expect(heldBack.has(draft)).toBe(false);
			const pic = picture("link-turn");
			const c = cover(link, { cover: pic }).then((r) => {
				done.push("cover");
				return r;
			});
			await new Promise((r) => setTimeout(r, 200));
			expect(done).toEqual([]);
			release();
			expect((await edit).status).toBe(200);
			expect((await c).body.error?.code).toBe("draft_changed");
			expect(done).toEqual(["edit", "cover"]);
			const again = await cover(link, { cover: pic });
			expect(again.body).toMatchObject({ target: draft, verified: true });
			expect(opacityInDraft(draft, segment)).toBe(0.2);
			expect(readFileSync(join(draft, DRAFT_COVER_FILE))).toEqual(
				readFileSync(pic),
			);
			expect(lstatSync(link).isSymbolicLink()).toBe(true);
			expect(undoCount(id)).toBe(1);
			await local(at(id, "/close"), {});
		},
		SLOW,
	);
});
