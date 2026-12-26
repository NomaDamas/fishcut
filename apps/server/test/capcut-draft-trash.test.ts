// 초안 삭제 (#2084): a finished CapCut draft folder moved to the Trash by the daemon (`GET|POST
// /api/projects/:id/capcut-trash`, the same call the card menu and `capcut trash` send). The tests build a drafts root
// the way CapCut keeps it in a temp folder, inject the process check and the Trash (so the real CapCut and the real
// Trash are never touched) and prove every refusal leaves the draft as it was, the success path moves it and records it,
// `root_meta_info.json` is never written, and only this computer may ask.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { draftHolders, draftProjectDir } from "@fishcut/core/capcut/draft-sync";
import { DRAFT_TRASHED_FILE } from "@fishcut/core/capcut/draft-trash";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import type { PublishRecord } from "@fishcut/core/publishing";
import { Daemon } from "../src/daemon.ts";
import { isCapcutProcess, systemTrashDeps } from "../src/draft-trash.ts";

let root: string;
let src: string;
let daemon: Daemon;
let n = 0;

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };

/** What the injected system says, per test. */
const system = {
	/** The answer of the CapCut process check; undefined: it could not tell. */
	running: false as boolean | undefined,
	/** The Trash program fails with this message. */
	trashFails: undefined as string | undefined,
	/** The Trash program exits 0 and leaves the folder where it is. */
	trashLies: false,
	/** Folders handed to the Trash program. */
	asked: [] as string[],
	/** `lsof` gives no answer for these drafts. */
	unanswered: new Set<string>(),
	/** Hold an injected `lsof` answer until the test releases it. */
	waitForLookup: undefined as (() => Promise<void>) | undefined,
};
const fakeTrash = () => join(root, "fake-trash");

const deps = {
	capcutRunning: () => system.running,
	trash(path: string) {
		system.asked.push(path);
		if (system.trashFails) throw new Error(system.trashFails);
		if (system.trashLies) return;
		mkdirSync(fakeTrash(), { recursive: true });
		renameSync(path, join(fakeTrash(), `${n++}-${basename(path)}`));
	},
};

async function local(
	d: Daemon,
	method: string,
	path: string,
	body?: unknown,
): Promise<Answer> {
	const r = await fetch(`http://localhost${path}`, {
		method,
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: d.socketPath,
	} as RequestInit);
	return { status: r.status, body: await r.json() };
}
const call = (method: string, path: string, body?: unknown) =>
	local(daemon, method, path, body);

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-trash.")));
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
	daemon = launch("main");
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

function launch(name: string, publicUrl?: string): Daemon {
	const d = new Daemon({
		dataDir: join(root, `data-${name}`),
		socket: join(root, `${name}.sock`),
		gitSha: "test",
		draftTrash: deps,
		draftHolders: async (draft) => {
			if (system.waitForLookup) {
				await system.waitForLookup();
				return [];
			}
			return system.unanswered.has(draft) ? undefined : draftHolders(draft);
		},
		...(publicUrl ? { publicUrl } : {}),
	});
	d.start();
	return d;
}

interface Case {
	/** The drafts root and the draft folder in it. */
	droot: string;
	draft: string;
}

/** A drafts root as CapCut keeps it with one fresh copy of the synthetic draft in it. */
function freshDraft(
	o: {
		meta?: { [key: string]: unknown };
		parent?: string;
		rootMeta?: boolean;
	} = {},
): Case {
	const dir = mkdtempSync(join(root, "case-"));
	const droot = join(dir, o.parent ?? "com.lveditor.draft");
	const draft = join(droot, "fishcut-test-trash");
	mkdirSync(droot, { recursive: true });
	cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
	if (o.rootMeta !== false)
		writeFileSync(
			join(droot, "root_meta_info.json"),
			JSON.stringify({
				all_draft_store: [{ draft_name: "x" }],
				root_path: droot,
			}),
		);
	if (o.meta)
		writeFileSync(
			join(draft, "draft_meta_info.json"),
			JSON.stringify({ draft_name: "x", ...o.meta }),
		);
	return { droot, draft };
}

const at = (id: string) => `/api/projects/${id}/capcut-trash`;

/** The draft project of a draft (the daemon starts it the way `./fishcut capcut` does), with the publish records given. */
async function draftProject(
	c: Case,
	records: PublishRecord["status"][] = ["complete"],
	d: Daemon = daemon,
): Promise<{ id: string; dir: string }> {
	const r = await local(d, "POST", "/api/capcut/draft-project", {
		draft: c.draft,
		source: c.draft,
	});
	expect(r.status).toBe(200);
	const project = r.body.project as { id: string; path: string };
	for (const status of records) {
		const id = crypto.randomUUID();
		d.publisher.store.saveRecord({
			id,
			project: project.path,
			channelId: "c1",
			platform: "youtube",
			filename: "out.mp4",
			sha256: id,
			bytes: 1,
			title: "t",
			privacy: "private",
			status,
			approval: "a",
			createdAt: new Date().toISOString(),
		});
	}
	return { id: project.id, dir: project.path };
}

function untouched(c: Case): void {
	expect(existsSync(join(c.draft, "draft_info.json"))).toBe(true);
	expect(existsSync(join(c.draft, "Timelines"))).toBe(true);
}

/** The confirmed request; every refusal below is one of these. */
const trash = (id: string) => call("POST", at(id), { confirm: true });

function beforeEachCase(): void {
	system.running = false;
	system.trashFails = undefined;
	system.trashLies = false;
	system.asked.length = 0;
	system.unanswered.clear();
	system.waitForLookup = undefined;
}

describe("the success path", () => {
	test("moves the draft to the Trash, leaves root_meta_info.json and the draft project, and records it", async () => {
		beforeEachCase();
		const c = freshDraft();
		const rootMetaBefore = readFileSync(join(c.droot, "root_meta_info.json"));
		const p = await draftProject(c);
		const dry = await call("GET", at(p.id));
		expect(dry.status).toBe(200);
		expect(dry.body.trash).toEqual({ can: true, draft: c.draft });
		expect(system.asked).toEqual([]);

		const r = await trash(p.id);
		expect(r.status).toBe(200);
		expect(r.body.trashed.draft).toBe(c.draft);
		expect(system.asked).toEqual([c.draft]);
		expect(existsSync(c.draft)).toBe(false);
		expect(
			readdirSync(fakeTrash()).some((f) => f.endsWith("fishcut-test-trash")),
		).toBe(true);
		// CapCut's own list is not touched, and neither is its recycle bin
		expect(readFileSync(join(c.droot, "root_meta_info.json"))).toEqual(
			rootMetaBefore,
		);
		expect(existsSync(join(c.droot, ".recycle_bin"))).toBe(false);
		// the draft project stays, with the record
		expect(existsSync(join(p.dir, "link.json"))).toBe(true);
		const record = JSON.parse(
			readFileSync(join(p.dir, DRAFT_TRASHED_FILE), "utf8"),
		);
		expect(record.draft).toBe(c.draft);
		expect(record.at).toBe(r.body.trashed.trashed_at);
		// the summary says so, in the project and in the list
		expect(r.body.project.capcut_trash).toEqual({
			published: true,
			trashed_at: r.body.trashed.trashed_at,
		});
		const list = (await call("GET", "/api/projects")).body.projects as {
			id: string;
			capcut_trash?: unknown;
		}[];
		expect(list.find((x) => x.id === p.id)?.capcut_trash).toMatchObject({
			trashed_at: r.body.trashed.trashed_at,
		});
	});

	test("a second request, and the dry run, say it is done; a later edit is refused with that reason", async () => {
		beforeEachCase();
		const c = freshDraft();
		const p = await draftProject(c);
		expect((await trash(p.id)).status).toBe(200);
		system.asked.length = 0;
		const again = await trash(p.id);
		expect(again.status).toBe(409);
		expect(again.body.error.code).toBe("draft_trash_done");
		expect(system.asked).toEqual([]);
		expect((await call("GET", at(p.id))).body.trash).toMatchObject({
			can: false,
			code: "draft_trash_done",
		});
		const edit = await call("POST", `/api/projects/${p.id}/apply`, {
			commands: [{ type: "document.set_name", params: { name: "after" } }],
		});
		expect(edit.status).toBe(409);
		expect(edit.body.error.code).toBe("draft_missing");
		expect(edit.body.error.message).toContain("Trash");
	});

	test("a draft put back from the Trash is no longer trashed, and can be moved again", async () => {
		beforeEachCase();
		const c = freshDraft();
		const p = await draftProject(c);
		expect((await trash(p.id)).status).toBe(200);
		const moved = join(
			fakeTrash(),
			readdirSync(fakeTrash())
				.filter((f) => f.endsWith("fishcut-test-trash"))
				.at(-1) ?? "",
		);
		renameSync(moved, c.draft);
		const summary = (await call("GET", "/api/projects")).body.projects.find(
			(x: { id: string }) => x.id === p.id,
		);
		expect(summary.capcut_trash.trashed_at).toBeNull();
		expect((await trash(p.id)).status).toBe(200);
	});
});

describe("refusals leave the draft as it was", () => {
	async function refused(
		p: { id: string },
		c: Case,
		code: string,
		status = 409,
	): Promise<void> {
		const r = await trash(p.id);
		expect(r.status).toBe(status);
		expect(r.body.error.code).toBe(code);
		untouched(c);
		expect(system.asked).toEqual([]);
		expect(
			existsSync(
				join(
					draftProjectDir(join(root, "data-main"), c.draft),
					DRAFT_TRASHED_FILE,
				),
			),
		).toBe(false);
		// the dry run gives the same reason
		const dry = await call("GET", at(p.id));
		expect(dry.body.trash).toMatchObject({ can: false, code });
	}

	test("a project that is not a CapCut draft project", async () => {
		beforeEachCase();
		const { project } = daemon.projects.open(join(root, "plain", "a"), {
			create: true,
		});
		const r = await trash(project.id);
		expect(r.status).toBe(409);
		expect(r.body.error.code).toBe("not_a_draft_project");
	});

	test("no complete publish record: none at all, only a failed or uploading one, or 완료 set by a person", async () => {
		beforeEachCase();
		for (const records of [[], ["failed", "uploading", "uncertain"]] as const) {
			const c = freshDraft();
			const p = await draftProject(c, [...records]);
			await refused(p, c, "draft_trash_not_published");
		}
		const c = freshDraft();
		const p = await draftProject(c, []);
		expect(
			(await call("POST", `/api/projects/${p.id}/done`, { state: "done" }))
				.status,
		).toBe(200);
		await refused(p, c, "draft_trash_not_published");
	});

	test("a Fishcut project linked to the draft counts: its complete record makes the draft a candidate, a failed one or a person's 완료 does not", async () => {
		beforeEachCase();
		const link = async (
			c: Case,
			name: string,
		): Promise<{ id: string; dir: string }> => {
			const made = daemon.projects.open(
				join(root, "linked", `${n++}-${name}`),
				{
					create: true,
				},
			).project;
			const r = await call("POST", `/api/projects/${made.id}/apply`, {
				commands: [
					{
						type: "draft.link",
						params: {
							path: c.draft,
							name: "fishcut-test-trash",
							linked_at: new Date().toISOString(),
							sounds: [],
						},
					},
				],
				actor: "ai",
				label: "초안 연결",
			});
			expect(r.status).toBe(200);
			return { id: made.id, dir: made.dir };
		};
		const record = (dir: string, status: PublishRecord["status"]) => {
			const id = crypto.randomUUID();
			daemon.publisher.store.saveRecord({
				id,
				project: dir,
				channelId: "c1",
				platform: "youtube",
				filename: "out.mp4",
				sha256: id,
				bytes: 1,
				title: "t",
				privacy: "private",
				status,
				approval: "a",
				createdAt: new Date().toISOString(),
			});
		};
		const factsOf = async (id: string) =>
			(await call("GET", "/api/projects")).body.projects.find(
				(x: { id: string }) => x.id === id,
			).capcut_trash;
		// the draft project has no record of its own; only the linked project's record makes it a candidate
		const c = freshDraft();
		const p = await draftProject(c, []);
		const linked = await link(c, "a");
		expect(await factsOf(p.id)).toEqual({ published: false, trashed_at: null });
		record(linked.dir, "failed");
		await call("POST", `/api/projects/${linked.id}/done`, { state: "done" });
		expect(await factsOf(p.id)).toEqual({ published: false, trashed_at: null });
		await refused(p, c, "draft_trash_not_published");
		record(linked.dir, "complete");
		expect(await factsOf(p.id)).toEqual({ published: true, trashed_at: null });
		expect((await call("GET", at(p.id))).body.trash).toEqual({
			can: true,
			draft: c.draft,
		});
		expect((await trash(p.id)).status).toBe(200);
		expect(existsSync(c.draft)).toBe(false);
		system.asked.length = 0;
		// a complete record of a project that is NOT linked to this draft counts for nothing
		const other = freshDraft();
		const q = await draftProject(other, []);
		const stranger = daemon.projects.open(
			join(root, "linked", `${n++}-stranger`),
			{
				create: true,
			},
		).project;
		record(stranger.dir, "complete");
		await refused(q, other, "draft_trash_not_published");
	});

	test("CapCut is running, and the process list cannot be read", async () => {
		beforeEachCase();
		const c = freshDraft();
		const p = await draftProject(c);
		system.running = true;
		await refused(p, c, "draft_trash_capcut_running");
		const r = await trash(p.id);
		expect(r.body.error.message).toContain("Quit CapCut");
		system.running = undefined;
		await refused(p, c, "draft_trash_capcut_unchecked");
		// nothing was wrong with the draft: with CapCut closed it goes
		system.running = false;
		expect((await trash(p.id)).status).toBe(200);
	});

	test("the draft is open: CapCut's .locked marker, and an lsof that gives no answer", async () => {
		beforeEachCase();
		const c = freshDraft();
		const p = await draftProject(c);
		writeFileSync(join(c.draft, ".locked"), "");
		await refused(p, c, "draft_trash_open");
		rmSync(join(c.draft, ".locked"));
		system.unanswered.add(c.draft);
		await refused(p, c, "draft_trash_unchecked");
		system.unanswered.delete(c.draft);
		expect((await trash(p.id)).status).toBe(200);
	});

	test("a draft in CapCut's cloud", async () => {
		beforeEachCase();
		const c = freshDraft({ meta: { tm_draft_cloud_entry_id: "cloud-1" } });
		const p = await draftProject(c);
		await refused(p, c, "draft_trash_cloud_synced");
	});

	test("a target that fails the checks: not in com.lveditor.draft, no root_meta_info.json, a root_path of another folder, no draft_meta_info.json", async () => {
		beforeEachCase();
		const elsewhere = freshDraft({ parent: "some-folder" });
		await refused(
			await draftProject(elsewhere),
			elsewhere,
			"draft_trash_target_invalid",
		);
		const noRoot = freshDraft({ rootMeta: false });
		await refused(
			await draftProject(noRoot),
			noRoot,
			"draft_trash_target_invalid",
		);
		const wrongRoot = freshDraft();
		writeFileSync(
			join(wrongRoot.droot, "root_meta_info.json"),
			JSON.stringify({ root_path: join(root, "elsewhere") }),
		);
		await refused(
			await draftProject(wrongRoot),
			wrongRoot,
			"draft_trash_target_invalid",
		);
		const noMeta = freshDraft();
		const p = await draftProject(noMeta);
		rmSync(join(noMeta.draft, "draft_meta_info.json"));
		await refused(p, noMeta, "draft_trash_target_invalid");
	});

	test("a link.json that names a symbolic link, or a folder that is not there", async () => {
		beforeEachCase();
		const c = freshDraft();
		const p = await draftProject(c);
		const link = JSON.parse(readFileSync(join(p.dir, "link.json"), "utf8"));
		// the link now names a symbolic link to the real draft, inside the same drafts root
		const alias = join(c.droot, "alias-of-draft");
		symlinkSync(c.draft, alias);
		writeFileSync(
			join(p.dir, "link.json"),
			JSON.stringify({ ...link, draft: alias }),
		);
		let r = await trash(p.id);
		expect(r.body.error.code).toBe("draft_trash_target_invalid");
		untouched(c);
		// a link that names a folder that is gone
		writeFileSync(
			join(p.dir, "link.json"),
			JSON.stringify({ ...link, draft: join(c.droot, "gone") }),
		);
		r = await trash(p.id);
		expect(r.body.error.code).toBe("draft_missing");
		expect(system.asked).toEqual([]);
		untouched(c);
	});

	test("a link.json that names a folder outside any drafts root is never moved", async () => {
		beforeEachCase();
		const c = freshDraft();
		const p = await draftProject(c);
		const link = JSON.parse(readFileSync(join(p.dir, "link.json"), "utf8"));
		const victim = join(root, "not-a-draft");
		mkdirSync(victim);
		writeFileSync(join(victim, "important.txt"), "keep");
		writeFileSync(
			join(p.dir, "link.json"),
			JSON.stringify({ ...link, draft: victim }),
		);
		const r = await trash(p.id);
		expect(r.status).toBe(409);
		expect(r.body.error.code).toBe("draft_trash_target_invalid");
		expect(readFileSync(join(victim, "important.txt"), "utf8")).toBe("keep");
		expect(system.asked).toEqual([]);
	});

	test("without confirm: true nothing happens", async () => {
		beforeEachCase();
		const c = freshDraft();
		const p = await draftProject(c);
		for (const body of [{}, { confirm: "yes" }, { confirm: false }]) {
			const r = await call("POST", at(p.id), body);
			expect(r.status).toBe(400);
			expect(r.body.error.code).toBe("draft_trash_confirm_required");
		}
		untouched(c);
		expect(system.asked).toEqual([]);
	});

	test("the Trash program fails, or says it moved the folder and did not: nothing is recorded and the draft stays", async () => {
		beforeEachCase();
		const c = freshDraft();
		const p = await draftProject(c);
		system.trashFails = "no permission";
		let r = await trash(p.id);
		expect(r.status).toBe(500);
		expect(r.body.error.code).toBe("draft_trash_failed");
		expect(r.body.error.message).toContain("no permission");
		system.trashFails = undefined;
		system.trashLies = true;
		r = await trash(p.id);
		expect(r.status).toBe(500);
		expect(r.body.error.code).toBe("draft_trash_failed");
		untouched(c);
		expect(existsSync(join(p.dir, DRAFT_TRASHED_FILE))).toBe(false);
		// the lock is released: the next request goes through
		system.trashLies = false;
		expect((await trash(p.id)).status).toBe(200);
	});

	test("a turn that ran out while lsof was asked answers 503 and the late request moves nothing", async () => {
		beforeEachCase();
		const c = freshDraft();
		const p = await draftProject(c);
		const lock = join(p.dir, "edit.lock");
		const lookup = Promise.withResolvers<void>();
		const previous = process.env.FISHCUT_DRAFT_TURN_HOLD_MS;
		// Give the first check its answer. Hold the check inside the edit lock across the 503.
		system.waitForLookup = async () => {
			if (existsSync(lock)) await lookup.promise;
		};
		process.env.FISHCUT_DRAFT_TURN_HOLD_MS = "300";
		try {
			const r = await trash(p.id);
			expect(r.status).toBe(503);
			expect(r.body.error.code).toBe("draft_turn_timeout");
			expect(existsSync(lock)).toBe(true);
		} finally {
			lookup.resolve();
			if (previous === undefined) delete process.env.FISHCUT_DRAFT_TURN_HOLD_MS;
			else process.env.FISHCUT_DRAFT_TURN_HOLD_MS = previous;
			system.waitForLookup = undefined;
		}
		// The late request resumes from its lookup and releases its lock in the same microtask chain.
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(existsSync(lock)).toBe(false);
		expect(system.asked).toEqual([]);
		untouched(c);
		expect(existsSync(join(p.dir, DRAFT_TRASHED_FILE))).toBe(false);
		// the lock was let go: the next request goes through
		expect((await trash(p.id)).status).toBe(200);
	});

	test("a draft project whose edit lock another process holds is not moved", async () => {
		beforeEachCase();
		const c = freshDraft();
		const p = await draftProject(c);
		// a live process that is not this one (the shell that started the test run)
		writeFileSync(join(p.dir, "edit.lock"), String(process.ppid));
		const r = await trash(p.id);
		expect(r.status).toBe(409);
		expect(r.body.error.code).toBe("draft_busy");
		untouched(c);
		rmSync(join(p.dir, "edit.lock"));
	});
});

describe("who may ask", () => {
	test("the window on this computer may; a request that names the public Host, a forwarded one and one without a session may not", async () => {
		beforeEachCase();
		const remote = new URL("https://private.example.invalid");
		const d = launch("remote", remote.href);
		try {
			const c = freshDraft();
			const p = await draftProject(c, ["complete"], d);
			const url = `${d.url}${at(p.id)}`;
			const session = (await fetch(d.launchUrl, { redirect: "manual" })).headers
				.get("set-cookie")
				?.split(";")[0] as string;
			// this computer: the socket, and the window with its session
			expect((await local(d, "GET", at(p.id))).status).toBe(200);
			const win = await fetch(url, { headers: { cookie: session } });
			expect(win.status).toBe(200);
			// without a session the port answers 401 before any route
			expect((await fetch(url)).status).toBe(401);
			// the public Origin opens the port without a session; the remote list (remote-access.ts, #2093) does not name
			// capcut-trash, so it is refused before the route is reached
			for (const method of ["GET", "POST"]) {
				const r = await fetch(url, {
					method,
					headers: { host: remote.host, origin: remote.origin },
					...(method === "POST"
						? { body: JSON.stringify({ confirm: true }) }
						: {}),
				});
				expect(r.status).toBe(403);
				expect(((await r.json()) as Answer["body"]).error.code).toBe(
					"remote_route_forbidden",
				);
			}
			// a proxy in front of the window (forwarded, Tailscale's own headers)
			const proxied: Record<string, string>[] = [
				{ cookie: session, "x-forwarded-for": "100.64.0.1" },
				{ cookie: session, forwarded: "for=100.64.0.1" },
				{ cookie: session, "tailscale-user-login": "someone@example.invalid" },
			];
			for (const headers of proxied) {
				const r = await fetch(url, {
					method: "POST",
					headers,
					body: JSON.stringify({ confirm: true }),
				});
				expect(r.status).toBe(403);
				expect(((await r.json()) as Answer["body"]).error.code).toBe(
					"draft_trash_local_only",
				);
			}
			expect(system.asked).toEqual([]);
			untouched(c);
			// and the window may move it
			const moved = await fetch(url, {
				method: "POST",
				headers: { cookie: session },
				body: JSON.stringify({ confirm: true }),
			});
			expect(moved.status).toBe(200);
			expect(existsSync(c.draft)).toBe(false);
		} finally {
			await d.stop();
		}
	});
});

describe("the system's own check", () => {
	test("a program of the CapCut app is a CapCut process, a program that only has the word in its arguments is not", () => {
		for (const line of [
			"/Applications/CapCut.app/Contents/MacOS/CapCut",
			"/Applications/CapCut.app/Contents/Frameworks/CapCut Helper (GPU).app/Contents/MacOS/CapCut Helper (GPU)",
			"/Applications/CapCut.app/Contents/Helpers/pc_sandbox_oracle_worker",
			"/Applications/CapCut.app/Contents/Frameworks/CapCut.app/Contents/MacOS/CapCut",
			"CapCut",
		])
			expect(isCapcutProcess(line), line).toBe(true);
		for (const line of [
			"/usr/bin/bun",
			"/opt/someone/Movies/CapCut/tool",
			"/bin/zsh",
			"capcut",
			"",
		])
			expect(isCapcutProcess(line), line).toBe(false);
	});

	test("it reads `ps` from the program named for tests; a failing `ps` is unknown", () => {
		const dir = mkdtempSync(join(root, "ps-"));
		const script = (body: string) => {
			const file = join(dir, `ps-${n++}.sh`);
			writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
			return file;
		};
		const run = (file: string) =>
			systemTrashDeps({ FISHCUT_PS_COMMAND: file }).capcutRunning();
		expect(run(script("echo /bin/zsh; echo /usr/bin/bun"))).toBe(false);
		expect(
			run(
				script(
					"echo /bin/zsh; echo /Applications/CapCut.app/Contents/MacOS/CapCut",
				),
			),
		).toBe(true);
		expect(run(script("exit 3"))).toBeUndefined();
		expect(run(join(dir, "missing"))).toBeUndefined();
	});

	test("it runs the Trash program named for tests with the folder, and a failing or missing program throws", () => {
		const dir = mkdtempSync(join(root, "tp-"));
		const log = join(dir, "log");
		const file = join(dir, "trash.sh");
		writeFileSync(file, `#!/bin/sh\necho "$@" >> "${log}"\n`, { mode: 0o755 });
		const d = systemTrashDeps({ FISHCUT_TRASH_COMMAND: file });
		d.trash("/some/draft");
		expect(readFileSync(log, "utf8")).toBe("/some/draft\n");
		const bad = join(dir, "bad.sh");
		writeFileSync(bad, "#!/bin/sh\necho nope >&2\nexit 2\n", { mode: 0o755 });
		expect(() =>
			systemTrashDeps({ FISHCUT_TRASH_COMMAND: bad }).trash("/x"),
		).toThrow("nope");
		expect(() =>
			systemTrashDeps({ FISHCUT_TRASH_COMMAND: join(dir, "missing") }).trash(
				"/x",
			),
		).toThrow("is not there");
	});
});
