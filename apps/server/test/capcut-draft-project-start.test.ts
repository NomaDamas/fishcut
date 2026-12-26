// The daemon starts the draft project of a `./fishcut capcut` edit (#1481): POST /api/capcut/draft-project names the
// folder from the draft, starts the history over when it no longer describes the draft, and opens it. The CLI writes
// none of the project's files itself.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CAPCUT_CACHE_PROVIDER } from "@fishcut/core/capcut";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	draftHolders,
	draftLinkOf,
	draftProjectDir,
	draftProjectDocumentId,
	type Holder,
	lockDraftProject,
	mediaByStat,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import type { VideoDocument } from "@fishcut/core/document";
import { Daemon } from "../src/daemon.ts";
import { HISTORY_FILE, type ProjectEvent } from "../src/project.ts";

// each start reads and imports a draft; each write asks lsof whether CapCut has the draft open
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

/** Drafts whose `lsof` answers a test holds back. */
const heldBack = new Map<string, Promise<void>>();
async function lookupHolders(
	draft: string,
): Promise<readonly Holder[] | undefined> {
	await heldBack.get(draft);
	return draftHolders(draft);
}
function holdLookups(draft: string): () => void {
	let open!: () => void;
	heldBack.set(
		draft,
		new Promise<void>((r) => {
			open = r;
		}),
	);
	return () => {
		heldBack.delete(draft);
		open();
	};
}

const dataDir = () => join(root, "data");

function startDaemon(): void {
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
}

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-start.")));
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
	startDaemon();
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

/** A fresh copy of the synthetic draft, and its first video 조각. */
function freshDraft(): { draft: string; segment: string } {
	const draft = join(root, "drafts", `fishcut-test-start-${n++}`);
	cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
	return { draft, segment: videoOf(imported(draft)) };
}

/** The draft as the CLI reads it (`openDraft`): the document every draft project starts from. */
function imported(draft: string): VideoDocument {
	return JSON.parse(
		JSON.stringify(
			draftToDocument(readDraftFolder(draft), {
				media: mediaByStat,
				cache: thisMacCache(),
			}).doc,
		),
	) as VideoDocument;
}

function videoOf(doc: VideoDocument): string {
	return doc.tracks.flatMap((t) => t.segments).find((s) => s.kind === "video")
		?.id as string;
}

function opacityIn(doc: VideoDocument, segment: string): unknown {
	return doc.tracks.flatMap((t) => t.segments).find((s) => s.id === segment)
		?.props.opacity;
}

/** What CapCut does when it saves: the draft is back to the synthetic one, and its timeline file is new bytes. */
function capcutSaves(draft: string): void {
	cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
	const timeline = join(draft, readDraftFolder(draft).timelinePath);
	writeFileSync(timeline, `${readFileSync(timeline, "utf8")} `);
}

const start = (draft: string, source = draft) =>
	local("/api/capcut/draft-project", { draft, source });
const at = (id: string, rest = "") => `/api/projects/${id}${rest}`;
const opacity = (segment: string, value: number) => ({
	commands: [
		{
			type: "segment.set_transform",
			params: { segment_id: segment, props: { opacity: value } },
		},
	],
});

/** A process id that no process has any more (its process ran and ended). */
function deadPid(): number {
	const r = spawnSync("sh", ["-c", "echo $$"], { encoding: "utf8" });
	return Number(r.stdout.trim());
}

describe("the daemon starts a ./fishcut capcut draft project (#1481)", () => {
	test("only on the Unix socket: the 127.0.0.1 port is refused and nothing is made", async () => {
		const { draft } = freshDraft();
		const r = await screen("/api/capcut/draft-project", {
			draft,
			source: draft,
		});
		expect(r.status).toBe(403);
		expect(r.body.error.code).toBe("socket_only");
		// the command is named the way this program folder names the CLI (#2354): a checkout here
		expect(r.body.error.message).toContain("(./fishcut capcut)");
		expect(existsSync(draftProjectDir(dataDir(), draft))).toBe(false);
	});

	test(
		"the first start writes what the CLI wrote, byte for byte; the next one only opens",
		async () => {
			const { draft } = freshDraft();
			const r = await start(draft);
			expect(r.body.error).toBeUndefined();
			expect(r.body).toMatchObject({ opened: true, started: true });
			const dir = draftProjectDir(dataDir(), draft);
			expect(r.body.project.path).toBe(realpathSync(dir));
			// the files the CLI's startDraftProject call made before #1481, from the same inputs
			const expected = join(root, "expected", String(n++));
			const doc = imported(draft);
			startDraftProject(expected, {
				draft,
				source: readDraftFolder(draft),
				doc: { ...doc, id: draftProjectDocumentId(draft) },
				documentId: doc.id,
			});
			for (const f of ["document.json", "link.json"])
				expect(readFileSync(join(dir, f), "utf8")).toBe(
					readFileSync(join(expected, f), "utf8"),
				);
			expect(existsSync(join(dir, HISTORY_FILE))).toBe(false);
			const again = await start(draft);
			expect(again.body).toMatchObject({ opened: false, started: false });
			await local(at(r.body.project.id, "/close"), {});
			const reopened = await start(draft);
			expect(reopened.body).toMatchObject({ opened: true, started: false });
			await local(at(r.body.project.id, "/close"), {});
		},
		SLOW,
	);

	test(
		"a closed project that does not describe the draft starts over cleanly",
		async () => {
			const cases: [string, (dir: string) => void, boolean][] = [
				[
					"a folder with only a stale edit.lock (what a cover set can leave)",
					(dir) => {
						rmSync(dir, { recursive: true, force: true });
						mkdirSync(dir, { recursive: true });
						writeFileSync(join(dir, "edit.lock"), `${deadPid()}\n`);
					},
					true,
				],
				[
					"link.json without document.json",
					(dir) => rmSync(join(dir, "document.json")),
					true,
				],
				[
					"a document.json that does not parse",
					(dir) => writeFileSync(join(dir, "document.json"), "{not json"),
					true,
				],
				[
					// the link still describes the draft: the project opens and its unreadable history is dropped
					"a history.json that does not parse",
					(dir) => writeFileSync(join(dir, HISTORY_FILE), "{not json"),
					false,
				],
			];
			for (const [what, spoil, starts] of cases) {
				const { draft, segment } = freshDraft();
				const first = await start(draft);
				const id = first.body.project.id as string;
				expect(
					(await screen(at(id, "/apply"), opacity(segment, 0.4))).status,
				).toBe(200);
				await local(at(id, "/close"), {});
				spoil(draftProjectDir(dataDir(), draft));
				const r = await start(draft);
				expect([what, r.body.error]).toEqual([what, undefined]);
				expect([what, r.body.started]).toEqual([what, starts]);
				expect([what, r.body.project.undo, r.body.project.redo]).toEqual([
					what,
					[],
					[],
				]);
				// and it is a working history: the next change writes the draft
				const next = await screen(
					at(r.body.project.id, "/apply"),
					opacity(segment, 0.3),
				);
				expect([what, next.status]).toEqual([what, 200]);
				expect(opacityIn(imported(draft), segment)).toBe(0.3);
				await local(at(r.body.project.id, "/close"), {});
			}
		},
		SLOW,
	);

	// #1516, 10d1d2bf9. Compare the named source, imported identity and digest with the actual timeline.
	function expectLink(target: string, source: string, importedFrom = source) {
		const timeline = readFileSync(
			join(source, readDraftFolder(source).timelinePath),
		);
		const documentId = imported(importedFrom).id;
		const text = readFileSync(
			join(draftProjectDir(dataDir(), target), "link.json"),
			"utf8",
		);
		const link = JSON.parse(text);
		expect(link).toMatchObject({
			schema: "fishcut.capcut-draft-link",
			draft: target,
			timeline_sha256: createHash("sha256").update(timeline).digest("hex"),
			document_id: documentId,
		});
		if (source === target) expect(link).not.toHaveProperty("source");
		else expect(link.source).toBe(source);
		expect(text).toBe(
			`${JSON.stringify(draftLinkOf(target, readDraftFolder(source), documentId), null, 2)}\n`,
		);
	}

	// #1481, 64f49fce8. The CLI asks the daemon to reset the open project in place across all undo/redo splits.
	test(
		"an external save resets the open history in place for both original drafts and copies",
		async () => {
			const reopened = new Map<string, string>();
			for (const copy of [false, true])
				for (const undone of [0, 1, 2]) {
					const { draft: source, segment } = freshDraft();
					const target = copy
						? join(root, "drafts", `fishcut-test-copy-${n++}`)
						: source;
					const started = await start(target, source);
					expect(started.body).toMatchObject({ opened: true, started: true });
					const id = started.body.project.id as string;
					const project = daemon.projects.get(id);
					expectLink(target, source);
					for (const value of [0.25, 0.5]) {
						expect(
							(await screen(at(id, "/apply"), opacity(segment, value))).status,
						).toBe(200);
						// Creating a copy keeps its source's document identity until the next re-import.
						expectLink(target, target, source);
					}
					for (let i = 0; i < undone; i++)
						expect((await screen(at(id, "/undo"), {})).status).toBe(200);
					const prior = (await screen(at(id))).body.project;
					expect(prior.undo).toHaveLength(2 - undone);
					expect(prior.redo).toHaveLength(undone);
					const timeline = join(target, readDraftFolder(target).timelinePath);
					const raw = JSON.parse(readFileSync(timeline, "utf8")) as {
						tracks: {
							type: string;
							segments: { id: string; clip: { alpha: number } }[];
						}[];
					};
					const first = raw.tracks.find((t) => t.type === "video")?.segments[0];
					if (!first) throw Error("expected a native video segment");
					const alpha = (6 + undone) / 10;
					first.clip.alpha = alpha;
					const saved = JSON.stringify(raw);
					writeFileSync(timeline, saved);
					writeFileSync(join(target, "draft_info.json"), saved);
					const events: ProjectEvent[] = [];
					const unsubscribe = project.subscribe((e) => events.push(e));
					try {
						// Asking for the opacity already on disk starts the history without adding another edit.
						const cli = Bun.spawn(
							[
								process.execPath,
								join(import.meta.dir, "../../cli/main.ts"),
								"capcut",
								"segment",
								"opacity",
								target,
								"--segment",
								first.id,
								"--opacity",
								String(alpha),
								"--in-place",
								"--json",
							],
							{
								env: {
									...process.env,
									FISHCUT_DATA_DIR: dataDir(),
									FISHCUT_SOCKET: daemon.socketPath,
									FISHCUT_KEEP_DAEMON: "1",
								},
								stdout: "pipe",
								stderr: "pipe",
							},
						);
						const [out, err, code] = await Promise.all([
							new Response(cli.stdout).text(),
							new Response(cli.stderr).text(),
							cli.exited,
						]);
						expect(code, err).toBe(0);
						expect(JSON.parse(out)).toMatchObject({
							changed: false,
							history: { started: true, project: project.dir },
						});
						expect(daemon.projects.get(id)).toBe(project);
						expect(events.filter((e) => e.event === "closed")).toHaveLength(0);
						expect(
							events.filter(
								(e) =>
									e.event === "committed" &&
									(e.data as { reason?: string }).reason === "reset",
							),
						).toHaveLength(1);
						const current = (await screen(at(id))).body;
						expect(current.project).toMatchObject({ id, undo: [], redo: [] });
						expect(opacityIn(current.doc, segment)).toBe(alpha);
						expect(readFileSync(timeline, "utf8")).toBe(saved);
						expectLink(target, target);
						reopened.set(target, id);
					} finally {
						unsubscribe();
					}
				}
			await daemon.stop();
			startDaemon();
			for (const [target, id] of reopened) {
				const back = await start(target);
				expect(back.body).toMatchObject({
					opened: true,
					started: false,
					project: { id, undo: [], redo: [] },
				});
				expectLink(target, target);
				await local(at(id, "/close"), {});
			}
		},
		SLOW,
	);

	test(
		"closed in the daemon: CapCut's save starts it over from the draft, and no undo comes back after a restart",
		async () => {
			const { draft, segment } = freshDraft();
			const id = (await start(draft)).body.project.id as string;
			expect(
				(await screen(at(id, "/apply"), opacity(segment, 0.4))).status,
			).toBe(200);
			await local(at(id, "/close"), {});
			capcutSaves(draft);
			const r = await start(draft);
			expect(r.body).toMatchObject({ opened: true, started: true });
			expect(
				existsSync(join(draftProjectDir(dataDir(), draft), HISTORY_FILE)),
			).toBe(false);
			await daemon.stop();
			startDaemon();
			const back = await start(draft);
			expect(back.body).toMatchObject({ opened: true, started: false });
			expect(back.body.project.undo).toEqual([]);
			expect(back.body.project.redo).toEqual([]);
			await local(at(id, "/close"), {});
		},
		SLOW,
	);

	// 6407b5558: vary the order of draft and ordinary opens; every ordinary project
	// survives restart in opening order, and each working copy reopens only on request.
	for (const order of ["DPPD", "PDDP"]) {
		test(
			`drafts stay out of the saved project list after ${order}`,
			async () => {
				const drafts = new Map<string, string>();
				const ordinary: string[] = [];
				for (const kind of order) {
					if (kind === "D") {
						const { draft } = freshDraft();
						drafts.set(draft, (await start(draft)).body.project.id);
					} else {
						const path = join(
							root,
							`opened-by-path-${order}-${ordinary.length}`,
						);
						ordinary.push(
							daemon.projects.open(path, { create: true }).project.dir,
						);
					}
				}
				const listed = () =>
					(
						JSON.parse(
							readFileSync(join(dataDir(), "open-projects.json"), "utf8"),
						) as {
							projects: { path: string }[];
						}
					).projects.map((p) => p.path);
				expect(listed()).toEqual(ordinary);
				await daemon.stop();
				startDaemon();
				expect(daemon.projects.list().map((p) => p.dir)).toEqual(ordinary);
				for (const [draft, id] of drafts) {
					const back = await start(draft);
					expect(back.body).toMatchObject({
						opened: true,
						started: false,
						project: { id },
					});
					expect(listed()).toEqual(ordinary);
				}
				for (const project of daemon.projects.list())
					daemon.projects.close(project.id);
			},
			SLOW,
		);
	}

	test(
		"while a drag is open the start over is refused with history_busy (retryable)",
		async () => {
			const { draft } = freshDraft();
			const id = (await start(draft)).body.project.id as string;
			const begin = await screen(at(id, "/gesture/begin"), {});
			expect(begin.status).toBe(200);
			capcutSaves(draft);
			const r = await start(draft);
			expect(r.status).toBe(409);
			expect(r.body.error).toMatchObject({
				code: "history_busy",
				retryable: true,
			});
			await screen(at(id, "/gesture/cancel"), {
				gesture_id: begin.body.gesture_id,
			});
			await local(at(id, "/close"), {});
		},
		SLOW,
	);

	test(
		"a --out edit reads another draft: the link names both, and the project starts from the source",
		async () => {
			const { draft: source } = freshDraft();
			const out = join(root, "drafts", `fishcut-test-out-${n++}`);
			const r = await start(out, source);
			expect(r.body.error).toBeUndefined();
			expect(r.body).toMatchObject({ opened: true, started: true });
			const link = JSON.parse(
				readFileSync(
					join(draftProjectDir(dataDir(), out), "link.json"),
					"utf8",
				),
			);
			expect(link.draft).toBe(out);
			expect(link.source).toBe(source);
			expect(existsSync(out)).toBe(false);
			await local(at(r.body.project.id, "/close"), {});
		},
		SLOW,
	);

	test(
		"the start reads the draft with the client's cache folders: a cache file is marked and linked as before, a user file is not marked (#1484)",
		async () => {
			// a draft whose music is a file in a CapCut cache folder this daemon's own defaults do not name
			const cache = join(root, `cache-${n}`, "Movies/CapCut/User Data");
			const music = join(cache, "Cache/music/song.mp3");
			mkdirSync(join(cache, "Cache/music"), { recursive: true });
			writeFileSync(music, "fake bytes of a cached song");
			const draft = join(root, "drafts", `fishcut-test-cache-${n++}`);
			const media = join(root, "media");
			for (const [rel, text] of Object.entries(syntheticDrafts())) {
				if (!rel.startsWith("synthetic-basic/")) continue;
				const file = join(draft, rel.slice("synthetic-basic/".length));
				mkdirSync(join(file, ".."), { recursive: true });
				writeFileSync(
					file,
					text
						.replaceAll("/synthetic-media/fake-music.mp3", music)
						.replaceAll("/synthetic-media", media),
					"utf8",
				);
			}
			const r = await local("/api/capcut/draft-project", {
				draft,
				source: draft,
				cache_roots: [cache],
			});
			expect(r.body.error).toBeUndefined();
			expect(r.body).toMatchObject({ opened: true, started: true });
			const dir = draftProjectDir(dataDir(), draft);
			// what the CLI's start wrote before #1481 from the CLI's own cache folders
			const expected = join(root, "expected", String(n++));
			const doc = JSON.parse(
				JSON.stringify(
					draftToDocument(readDraftFolder(draft), {
						media: mediaByStat,
						cache: thisMacCache([cache]),
					}).doc,
				),
			) as VideoDocument;
			startDraftProject(expected, {
				draft,
				source: readDraftFolder(draft),
				doc: { ...doc, id: draftProjectDocumentId(draft) },
				documentId: doc.id,
			});
			expect(readFileSync(join(dir, "document.json"), "utf8")).toBe(
				readFileSync(join(expected, "document.json"), "utf8"),
			);
			const held = JSON.parse(
				readFileSync(join(dir, "document.json"), "utf8"),
			) as VideoDocument;
			const sound = held.assets.find((a) => a.kind === "audio");
			const clip = held.assets.find((a) => a.kind === "video");
			expect(sound?.provenance?.provider).toBe(CAPCUT_CACHE_PROVIDER);
			expect(clip?.provenance?.provider).not.toBe(CAPCUT_CACHE_PROVIDER);
			// both are linked into the project for the screen, the cached one pointing at the cache file
			for (const a of [sound, clip]) {
				const at = join(dir, a?.source?.path as string);
				expect(lstatSync(at).isSymbolicLink()).toBe(true);
			}
			expect(realpathSync(join(dir, sound?.source?.path as string))).toBe(
				realpathSync(music),
			);
			// without the client's folders the same draft is read without the mark: the folders reach the import
			const plain = draftToDocument(readDraftFolder(draft), {
				media: mediaByStat,
				cache: thisMacCache([join(root, "no-cache-here")]),
			}).doc;
			expect(
				plain.assets.find((a) => a.kind === "audio")?.provenance?.provider,
			).not.toBe(CAPCUT_CACHE_PROVIDER);
			await local(at(r.body.project.id, "/close"), {});
		},
		SLOW,
	);

	test(
		"after a start over through the request, the first write makes one start backup again (#1480)",
		async () => {
			const { draft, segment } = freshDraft();
			const id = (await start(draft)).body.project.id as string;
			const backups = join(draftProjectDir(dataDir(), draft), "backups");
			const starts = () =>
				existsSync(backups)
					? readdirSync(backups).filter((b) => b.endsWith("-start"))
					: [];
			for (const v of [0.4, 0.3])
				expect(
					(await screen(at(id, "/apply"), opacity(segment, v))).status,
				).toBe(200);
			expect(starts().length).toBe(1);
			capcutSaves(draft);
			const r = await start(draft);
			expect(r.body).toMatchObject({ opened: false, started: true });
			// the start over writes nothing: no backup until the first write
			expect(starts().length).toBe(1);
			for (const v of [0.5, 0.2])
				expect(
					(await screen(at(id, "/apply"), opacity(segment, v))).status,
				).toBe(200);
			expect(starts().length).toBe(2);
			await local(at(id, "/close"), {});
		},
		SLOW,
	);

	test("a draft that is a file, or a new folder in a missing one, is refused", async () => {
		const { draft } = freshDraft();
		const file = join(draft, "draft_info.json");
		expect((await start(file, draft)).status).toBe(400);
		expect((await start(join(root, "no", "such", "x"), draft)).status).toBe(
			400,
		);
		expect((await start(draft, join(root, "missing"))).body.error.code).toBe(
			"draft_missing",
		);
	});
});

describe("a job's result waiting for the old document is dropped by a start over (#1481)", () => {
	const PLACEHOLDER = "asset_job_pending";

	/**
	 * A draft project as after a refused write (a pending job's placeholder and an opacity the draft does not have),
	 * open in the daemon, with its lsof answers held back (`release` lets them go) and its events.
	 */
	async function pendingProject() {
		const { draft, segment } = freshDraft();
		const dir = draftProjectDir(dataDir(), draft);
		const plain = imported(draft);
		const doc = {
			...plain,
			id: draftProjectDocumentId(draft),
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
			source: readDraftFolder(draft),
			doc,
			documentId: plain.id,
		});
		const release = holdLookups(draft);
		const opened = await start(draft);
		expect(opened.body).toMatchObject({ opened: true, started: false });
		const project = daemon.projects.get(opened.body.project.id);
		const events: ProjectEvent[] = [];
		project.subscribe((e) => events.push(e));
		const sound = project.doc.assets.find((a) => a.kind === "audio");
		if (!sound) throw new Error("the synthetic draft has no sound");
		const { capcut: _capcut, ...plainSound } = sound;
		const finished = { ...plainSound, id: PLACEHOLDER };
		const timeline = () =>
			readFileSync(join(draft, readDraftFolder(draft).timelinePath), "utf8");
		return { draft, dir, project, events, finished, release, timeline };
	}

	test(
		"a result waiting for lsof is not written after the start over; a result that comes later has no placeholder to fill",
		async () => {
			const p = await pendingProject();
			// the result waits: nobody knows yet who has the draft open
			p.project.writeBack(PLACEHOLDER, p.finished);
			capcutSaves(p.draft);
			const saved = p.timeline();
			const r = await start(p.draft);
			expect(r.body).toMatchObject({ opened: false, started: true });
			p.release();
			await p.project.holdersLookedUp();
			await new Promise((r) => setTimeout(r, 200));
			// no write after the start over: neither tried (draft_refused) nor done (draft_written)
			expect(p.events.map((e) => e.event)).not.toContain("draft_written");
			expect(p.events.map((e) => e.event)).not.toContain("draft_refused");
			expect(p.timeline()).toBe(saved);
			// the result of a job started on the old document: the new one has no placeholder, nothing changes
			const before = p.events.length;
			p.project.writeBack(PLACEHOLDER, p.finished);
			expect(p.events.length).toBe(before);
			expect(p.timeline()).toBe(saved);
			await local(at(p.project.id, "/close"), {});
		},
		SLOW,
	);

	test(
		"a result waiting on draft_busy with its retry set: the start over clears the timer and nothing is written afterwards (#1479)",
		async () => {
			const RETRY_MS = 1_731;
			const old = process.env.FISHCUT_DRAFT_RETRY_MS;
			process.env.FISHCUT_DRAFT_RETRY_MS = String(RETRY_MS);
			// the daemon's timers set with the retry delay (no other timer here uses it)
			const set = globalThis.setTimeout;
			const clear = globalThis.clearTimeout;
			const pending = new Set<unknown>();
			globalThis.setTimeout = ((
				cb: () => void,
				delay?: number,
				...rest: unknown[]
			) => {
				if (delay !== RETRY_MS) return set(cb, delay, ...rest);
				const timer = set(() => {
					pending.delete(timer);
					cb();
				}, delay);
				pending.add(timer);
				return timer;
			}) as typeof setTimeout;
			globalThis.clearTimeout = ((
				timer?: Parameters<typeof clearTimeout>[0],
			) => {
				pending.delete(timer);
				clear(timer);
			}) as typeof clearTimeout;
			try {
				const p = await pendingProject();
				p.release();
				await p.project.holdersLookedUp();
				// another Fishcut write holds the edit lock: the result is refused with draft_busy and tried again later
				const unlock = lockDraftProject(p.dir, "the test");
				p.project.writeBack(PLACEHOLDER, p.finished);
				unlock();
				expect(pending.size).toBe(1);
				capcutSaves(p.draft);
				const saved = p.timeline();
				const r = await start(p.draft);
				expect(r.body).toMatchObject({ opened: false, started: true });
				expect(pending.size).toBe(0);
				await new Promise((r) => set(r, RETRY_MS + 300));
				expect(p.events.map((e) => e.event)).not.toContain("draft_written");
				expect(p.events.map((e) => e.event)).not.toContain("draft_refused");
				expect(p.timeline()).toBe(saved);
				await local(at(p.project.id, "/close"), {});
			} finally {
				globalThis.setTimeout = set;
				globalThis.clearTimeout = clear;
				if (old === undefined) delete process.env.FISHCUT_DRAFT_RETRY_MS;
				else process.env.FISHCUT_DRAFT_RETRY_MS = old;
			}
		},
		SLOW,
	);
});
