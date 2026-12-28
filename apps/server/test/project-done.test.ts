// 완료 / 진행 중 (#2083): the rule that makes a project done (a `complete` publish record, or a person's 완료로 옮기기,
// and a person's 진행 중으로 되돌리기 that a later complete publish ends), the file the person's value lives in, and the
// daemon: `done` on every project summary, `POST /api/projects/:id/done`, and a value that outlives 목록에서 빼기 and a restart.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { PublishRecord } from "@fishcut/core/publishing";
import { Daemon } from "../src/daemon.ts";
import {
	type DoneRecord,
	doneInfo,
	PROJECT_DONE_FILE,
	ProjectDone,
	ProjectDoneStore,
} from "../src/project-done.ts";

const P = "/work/video-a";
const record = (
	status: string,
	createdAt: string,
	project = P,
): DoneRecord => ({ project, status, createdAt });

describe("the rule", () => {
	test("no value: done exactly when a complete publish record names the project", () => {
		expect(doneInfo(P, [], undefined)).toEqual({
			done: false,
			by: null,
			override: null,
		});
		expect(
			doneInfo(P, [record("complete", "2026-12-01T00:00:00Z")], undefined),
		).toEqual({ done: true, by: "published", override: null });
	});

	test("a record that is not complete, or is another project's, does not count", () => {
		const others = [
			record("failed", "2026-12-01T00:00:00Z"),
			record("uncertain", "2026-12-01T00:00:00Z"),
			record("uploading", "2026-12-01T00:00:00Z"),
			record("complete", "2026-12-01T00:00:00Z", "/work/video-b"),
			record("complete", "2026-12-01T00:00:00Z", `${P}/inner`),
		];
		expect(doneInfo(P, others, undefined).done).toBe(false);
	});

	test("done by a person stays done with no record, and with any record", () => {
		const entry = { state: "done", at: "2026-12-02T00:00:00Z" } as const;
		expect(doneInfo(P, [], entry)).toEqual({
			done: true,
			by: "person",
			override: "done",
		});
		expect(
			doneInfo(P, [record("complete", "2026-12-09T00:00:00Z")], entry).by,
		).toBe("person");
	});

	test("a person's 진행 중으로 되돌리기 beats the records that were already there", () => {
		const entry = { state: "active", at: "2026-12-02T00:00:00Z" } as const;
		expect(
			doneInfo(P, [record("complete", "2026-12-01T00:00:00Z")], entry),
		).toEqual({ done: false, by: null, override: "active" });
		expect(doneInfo(P, [], entry).done).toBe(false);
	});

	test("times are compared as times: a record without fractions is not later than the same second with fractions", () => {
		const entry = { state: "active", at: "2026-12-02T00:00:00.500Z" } as const;
		expect(
			doneInfo(P, [record("complete", "2026-12-02T00:00:00Z")], entry).done,
		).toBe(false);
		expect(
			doneInfo(P, [record("complete", "2026-12-02T00:00:01Z")], entry).done,
		).toBe(true);
		// a time that cannot be read is never later
		expect(doneInfo(P, [record("complete", "soon")], entry).done).toBe(false);
	});

	test("a publish that started after the revert and ended complete makes the project done again", () => {
		const entry = { state: "active", at: "2026-12-02T00:00:00Z" } as const;
		expect(
			doneInfo(
				P,
				[
					record("complete", "2026-12-01T00:00:00Z"),
					record("complete", "2026-12-03T00:00:00Z"),
				],
				entry,
			),
		).toEqual({ done: true, by: "published", override: "active" });
		// one that has not ended complete does not
		expect(
			doneInfo(P, [record("uploading", "2026-12-03T00:00:00Z")], entry).done,
		).toBe(false);
		expect(
			doneInfo(P, [record("failed", "2026-12-03T00:00:00Z")], entry).done,
		).toBe(false);
	});

	test("the combined project-list snapshots read publish records once", () => {
		const dir = mkdtempSync(join("/tmp", "fc-done-snapshot."));
		try {
			let reads = 0;
			const snapshots = new ProjectDone(new ProjectDoneStore(dir), () => {
				reads++;
				return [record("complete", "2026-12-01T00:00:00Z")];
			}).snapshots();
			expect(snapshots.done(P).done).toBe(true);
			expect(snapshots.published(P)).toBe(true);
			expect(reads).toBe(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("the file", () => {
	const roots: string[] = [];
	const dir = () => {
		const r = realpathSync(mkdtempSync(join("/tmp", "fc-done-file.")));
		roots.push(r);
		return r;
	};
	afterEach(() => {
		for (const r of roots.splice(0))
			rmSync(r, { recursive: true, force: true });
	});

	test("keeps a value and when it was set, replaces it, and clears it; the mode is 0600", () => {
		const d = dir();
		const store = new ProjectDoneStore(d);
		expect(store.read()).toEqual([]);
		store.set("/a", "done", new Date("2026-12-02T01:00:00Z"));
		store.set("/b", "active", new Date("2026-12-02T02:00:00Z"));
		store.set("/a", "active", new Date("2026-12-02T03:00:00Z"));
		expect(store.read()).toEqual([
			{ path: "/b", state: "active", at: "2026-12-02T02:00:00.000Z" },
			{ path: "/a", state: "active", at: "2026-12-02T03:00:00.000Z" },
		]);
		store.set("/b", undefined);
		expect(store.read().map((e) => e.path)).toEqual(["/a"]);
		expect(statSync(join(d, PROJECT_DONE_FILE)).mode & 0o777).toBe(0o600);
	});

	test("a file that cannot be read is no value, with a log line, and the next set starts it over", () => {
		const d = dir();
		writeFileSync(join(d, PROJECT_DONE_FILE), "{ not json");
		const log = spyOn(console, "error").mockImplementation(() => {});
		try {
			const store = new ProjectDoneStore(d);
			expect(store.read()).toEqual([]);
			expect(log).toHaveBeenCalled();
			store.set("/a", "done");
			expect(store.get("/a")?.state).toBe("done");
		} finally {
			log.mockRestore();
		}
	});

	test("an entry with a relative path or an unknown state is left out", () => {
		const d = dir();
		writeFileSync(
			join(d, PROJECT_DONE_FILE),
			JSON.stringify({
				projects: [
					{ path: "rel", state: "done", at: "x" },
					{ path: "/a", state: "maybe", at: "x" },
					{ path: "/b", state: "done", at: "x" },
				],
			}),
		);
		expect(new ProjectDoneStore(d).read().map((e) => e.path)).toEqual(["/b"]);
	});
});

describe("the daemon", () => {
	const roots: string[] = [];
	const daemons: Daemon[] = [];
	afterEach(async () => {
		for (const d of daemons.splice(0)) await d.stop();
		for (const r of roots.splice(0))
			rmSync(r, { recursive: true, force: true });
	});

	function launch(r: string): Daemon {
		const daemon = new Daemon({
			dataDir: join(r, "data"),
			socket: join(r, "d.sock"),
			projectsRoot: join(r, "projects"),
			gitSha: "test",
		});
		daemons.push(daemon);
		daemon.start();
		return daemon;
	}
	function root(): string {
		const r = realpathSync(mkdtempSync(join("/tmp", "fc-done.")));
		roots.push(r);
		return r;
	}
	// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
	type Answer = { status: number; body: any };
	async function call(
		daemon: Daemon,
		method: string,
		path: string,
		body?: unknown,
	): Promise<Answer> {
		const r = await fetch(`http://localhost${path}`, {
			method,
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
			unix: daemon.socketPath,
		} as RequestInit);
		return { status: r.status, body: await r.json() };
	}
	const doneOf = async (daemon: Daemon, id: string) =>
		(
			(await call(daemon, "GET", "/api/projects")).body.projects as {
				id: string;
				done?: unknown;
			}[]
		).find((p) => p.id === id)?.done;
	const published = (
		daemon: Daemon,
		project: string,
		status: PublishRecord["status"],
		createdAt: string,
		id = crypto.randomUUID(),
	) =>
		daemon.publisher.store.saveRecord({
			id,
			project,
			channelId: "c1",
			platform: "youtube",
			filename: "out.mp4",
			sha256: id,
			bytes: 1,
			title: "t",
			privacy: "private",
			status,
			approval: "a",
			createdAt,
		});

	test("a new project is in progress; a complete publish record moves it to 완료 with no step by the person", async () => {
		const r = root();
		const daemon = launch(r);
		const { project } = daemon.projects.open(join(r, "projects", "a"), {
			create: true,
		});
		expect(await doneOf(daemon, project.id)).toEqual({
			done: false,
			by: null,
			override: null,
		});
		published(daemon, project.dir, "failed", new Date().toISOString());
		expect(
			(await doneOf(daemon, project.id)) as { done: boolean },
		).toMatchObject({ done: false });
		published(daemon, project.dir, "complete", new Date().toISOString());
		expect(await doneOf(daemon, project.id)).toEqual({
			done: true,
			by: "published",
			override: null,
		});
	});

	test("완료로 옮기기, 진행 중으로 되돌리기 and the value cleared answer with the project and are kept", async () => {
		const r = root();
		const daemon = launch(r);
		const { project } = daemon.projects.open(join(r, "projects", "a"), {
			create: true,
		});
		const path = `/api/projects/${project.id}/done`;
		const moved = await call(daemon, "POST", path, { state: "done" });
		expect(moved.status).toBe(200);
		expect(moved.body.project.done).toEqual({
			done: true,
			by: "person",
			override: "done",
		});
		expect(await doneOf(daemon, project.id)).toMatchObject({ done: true });
		const back = await call(daemon, "POST", path, { state: "active" });
		expect(back.body.project.done).toMatchObject({
			done: false,
			override: "active",
		});
		const cleared = await call(daemon, "POST", path, { state: "auto" });
		expect(cleared.body.project.done).toEqual({
			done: false,
			by: null,
			override: null,
		});
		const file = JSON.parse(
			readFileSync(join(r, "data", PROJECT_DONE_FILE), "utf8"),
		) as { projects: unknown[] };
		expect(file.projects).toEqual([]);
	});

	test("진행 중으로 되돌리기 keeps a published project in progress until a later publish ends complete", async () => {
		const r = root();
		const daemon = launch(r);
		const { project } = daemon.projects.open(join(r, "projects", "a"), {
			create: true,
		});
		published(daemon, project.dir, "complete", "2020-01-01T00:00:00.000Z");
		expect(await doneOf(daemon, project.id)).toMatchObject({
			done: true,
			by: "published",
		});
		await call(daemon, "POST", `/api/projects/${project.id}/done`, {
			state: "active",
		});
		expect(await doneOf(daemon, project.id)).toMatchObject({ done: false });
		published(
			daemon,
			project.dir,
			"complete",
			new Date(Date.now() + 5000).toISOString(),
		);
		expect(await doneOf(daemon, project.id)).toEqual({
			done: true,
			by: "published",
			override: "active",
		});
	});

	test("a bad state is refused and writes nothing", async () => {
		const r = root();
		const daemon = launch(r);
		const { project } = daemon.projects.open(join(r, "projects", "a"), {
			create: true,
		});
		for (const state of ["finished", undefined, true]) {
			const a = await call(daemon, "POST", `/api/projects/${project.id}/done`, {
				state,
			});
			expect(a.status).toBe(400);
			expect(a.body.error.code).toBe("bad_params");
		}
		expect(new ProjectDoneStore(join(r, "data")).read()).toEqual([]);
	});

	test("the value outlives 목록에서 빼기 with the folder opened again, and a daemon restart", async () => {
		const r = root();
		let daemon = launch(r);
		const folder = join(r, "elsewhere", "a");
		mkdirSync(join(r, "elsewhere"), { recursive: true });
		const first = daemon.projects.open(folder, { create: true }).project;
		await call(daemon, "POST", `/api/projects/${first.id}/done`, {
			state: "done",
		});
		expect(
			(await call(daemon, "POST", `/api/projects/${first.id}/close`, {}))
				.status,
		).toBe(200);
		const second = daemon.projects.open(folder).project;
		expect(await doneOf(daemon, second.id)).toMatchObject({
			done: true,
			by: "person",
		});
		await daemon.stop();
		daemons.splice(0);
		daemon = launch(r);
		const again = daemon.projects.list().find((p) => p.dir === folder);
		expect(again).toBeDefined();
		expect(await doneOf(daemon, again?.id ?? "")).toMatchObject({
			done: true,
			by: "person",
		});
	});

	test("a damaged publish record does not stop the list; no project is done by it", async () => {
		const r = root();
		const daemon = launch(r);
		const { project } = daemon.projects.open(join(r, "projects", "a"), {
			create: true,
		});
		published(daemon, project.dir, "complete", new Date().toISOString());
		const records = join(r, "data", "publishing", "records");
		writeFileSync(join(records, "broken.json"), "{ not json");
		const log = spyOn(console, "error").mockImplementation(() => {});
		try {
			const list = await call(daemon, "GET", "/api/projects");
			expect(list.status).toBe(200);
			expect(list.body.projects[0].done.done).toBe(false);
			expect(log).toHaveBeenCalled();
		} finally {
			log.mockRestore();
		}
	});
});
