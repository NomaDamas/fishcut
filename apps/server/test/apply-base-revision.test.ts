// `apply`, `undo` and `redo` with a base (#1889): the change lands only on the document the caller read. The base is
// `<instance>#<revision>`; the instance part is new for every Project instance, because the revision counts from 0
// again after a daemon restart or a close and open of the folder.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Daemon } from "../src/daemon.ts";

let root: string;
let daemon: Daemon;
let projectId: string;
let projectDir: string;

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };

async function call(path: string, body?: unknown): Promise<Answer> {
	const r = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: r.status, body: await r.json() };
}
const p = (rest: string) => `/api/projects/${projectId}${rest}`;
const summary = async () => (await call(p(""))).body.project;
const track = (id: string) => ({
	type: "track.add",
	params: { id, type: "visual" },
});
const apply = (extra: Record<string, unknown>) =>
	call(p("/apply"), { label: "test", ...extra });
const trackIds = async (): Promise<string[]> =>
	(await call(p(""))).body.doc.tracks.map((t: { id: string }) => t.id);

beforeAll(async () => {
	root = mkdtempSync(join("/tmp", "fc-base."));
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectDir = join(root, "proj");
	const opened = await call("/api/projects/open", {
		path: projectDir,
		create: true,
		name: "base revision",
	});
	projectId = opened.body.project.id;
});
afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

describe("apply with base_revision", () => {
	test("the summary carries the base and it moves with every commit", async () => {
		const before = (await summary()).base_revision as string;
		expect(before).toMatch(/^[0-9a-f]{8}#[0-9]+$/);
		expect((await summary()).base_revision).toBe(before);
		const a = await apply({ commands: track("t_move") });
		expect(a.status).toBe(200);
		const after = (await summary()).base_revision as string;
		expect(after).not.toBe(before);
		// the answer's base is the document the caller now has
		expect(a.body.base_revision).toBe(after);
	});

	test("the committed event carries the base of the new document", async () => {
		const seen: string[] = [];
		const project = daemon.projects.get(projectId);
		const stop = project.subscribe((e) => {
			if (e.event === "committed")
				seen.push((e.data as { base_revision: string }).base_revision);
		});
		const stale = (await summary()).base_revision as string;
		await apply({ commands: track("t_event") });
		expect(seen).toEqual([(await summary()).base_revision]);
		// a refused apply emits nothing
		const refused = await apply({
			commands: track("t_event2"),
			base_revision: stale,
		});
		expect(refused.status).toBe(409);
		stop();
		expect(seen).toHaveLength(1);
	});

	test("a matching base applies", async () => {
		const base = (await summary()).base_revision as string;
		const a = await apply({ commands: track("t_ok"), base_revision: base });
		expect(a.status).toBe(200);
		expect(await trackIds()).toContain("t_ok");
	});

	test("a stale base is refused with 409 revision_changed and changes nothing", async () => {
		const base = (await summary()).base_revision as string;
		// someone else edits (the screen): the base is stale now
		expect((await apply({ commands: track("t_other") })).status).toBe(200);
		const before = await summary();
		const tracks = await trackIds();
		const r = await apply({ commands: track("t_stale"), base_revision: base });
		expect(r.status).toBe(409);
		expect(r.body.error.code).toBe("revision_changed");
		expect(r.body.error.retryable).toBe(true);
		const after = await summary();
		expect(after.revision).toBe(before.revision);
		expect(after.base_revision).toBe(before.base_revision);
		expect(after.undo.length).toBe(before.undo.length);
		expect(await trackIds()).toEqual(tracks);
	});

	// a phone shows the newest edit beside its 실행 취소 button (#2520): an edit made meanwhile must not be the one undone
	test("undo and redo with a stale base take nothing back; with the current one they do", async () => {
		await apply({ commands: track("t_mine") });
		const base = (await summary()).base_revision as string;
		await apply({ commands: track("t_theirs") });
		const before = await summary();
		const refused = await call(p("/undo"), { base_revision: base });
		expect(refused.status).toBe(409);
		expect(refused.body.error.code).toBe("revision_changed");
		expect(await summary()).toEqual(before);
		expect(await trackIds()).toContain("t_theirs");

		const undone = await call(p("/undo"), {
			base_revision: before.base_revision,
		});
		expect(undone.status).toBe(200);
		expect(await trackIds()).not.toContain("t_theirs");
		// redo: refused with the base from before the undo, done with the one after it
		expect(
			(await call(p("/redo"), { base_revision: before.base_revision })).status,
		).toBe(409);
		expect(await trackIds()).not.toContain("t_theirs");
		const now = (await summary()).base_revision;
		expect((await call(p("/redo"), { base_revision: now })).status).toBe(200);
		expect(await trackIds()).toContain("t_theirs");

		const malformed = await call(p("/undo"), { base_revision: "128" });
		expect(malformed.status).toBe(400);
		expect(await trackIds()).toContain("t_theirs");
	});

	test("a dry run with a stale base is refused too", async () => {
		const base = (await summary()).base_revision as string;
		await apply({ commands: track("t_other2") });
		const r = await apply({
			commands: track("t_dry_stale"),
			base_revision: base,
			dry_run: true,
		});
		expect(r.status).toBe(409);
		expect(r.body.error.code).toBe("revision_changed");
	});

	test("a request without a base is as before", async () => {
		const r = await apply({ commands: track("t_free") });
		expect(r.status).toBe(200);
		expect(await trackIds()).toContain("t_free");
	});

	test("dry run, then apply with the same base: applies only to the previewed document", async () => {
		const base = (await summary()).base_revision as string;
		const dry = await apply({
			commands: track("t_dry"),
			base_revision: base,
			dry_run: true,
		});
		expect(dry.status).toBe(200);
		expect(dry.body.dry_run).toBe(true);
		// a dry run changes nothing, so its base is the one it was given
		expect(dry.body.base_revision).toBe(base);
		expect(await trackIds()).not.toContain("t_dry");
		const real = await apply({ commands: track("t_dry"), base_revision: base });
		expect(real.status).toBe(200);
		expect(await trackIds()).toContain("t_dry");
		// the same base once more: the document moved, so it is refused
		const again = await apply({
			commands: track("t_dry2"),
			base_revision: base,
		});
		expect(again.status).toBe(409);
	});

	test("a rejected batch with a matching base is 422 and the base stays", async () => {
		const base = (await summary()).base_revision as string;
		const r = await apply({
			commands: { type: "track.add", params: { id: "t_ok", type: "visual" } },
			base_revision: base,
		});
		expect(r.status).toBe(422);
		expect((await summary()).base_revision).toBe(base);
	});

	test("a base that is not a base is 400", async () => {
		for (const bad of ["7", "abc", "zzzzzzzz#1", ""]) {
			const r = await apply({ commands: track("t_bad"), base_revision: bad });
			expect(r.status).toBe(400);
		}
		expect(
			(await apply({ commands: track("t_bad"), base_revision: 7 })).status,
		).toBe(400);
	});

	test("an open drag: a matching base gets history_busy, a stale one revision_changed", async () => {
		const base = (await summary()).base_revision as string;
		const g = await call(p("/gesture/begin"), { label: "drag" });
		expect(g.status).toBe(200);
		const busy = await apply({ commands: track("t_g"), base_revision: base });
		expect(busy.status).toBe(409);
		expect(busy.body.error.code).toBe("history_busy");
		await call(p("/gesture/cancel"), { gesture_id: g.body.gesture_id });
		await apply({ commands: track("t_g2") });
		const stale = await apply({ commands: track("t_g3"), base_revision: base });
		expect(stale.body.error.code).toBe("revision_changed");
	});

	test("a base read before the folder was closed and opened again never fits (the revision counts from 0 again)", async () => {
		const old = (await summary()).base_revision as string;
		expect((await call(p("/close"), {})).status).toBe(200);
		const opened = await call("/api/projects/open", { path: projectDir });
		expect(opened.status).toBe(200);
		projectId = opened.body.project.id;
		const now = (await summary()).base_revision as string;
		// the same revision number may come back, the instance part is another one
		expect(now.split("#")[0]).not.toBe(old.split("#")[0]);
		const r = await apply({ commands: track("t_reopen"), base_revision: old });
		expect(r.status).toBe(409);
		expect(r.body.error.code).toBe("revision_changed");
		// the old instance with the new instance's own revision number (the number alone would fit): refused as well
		const sameNumber = `${old.split("#")[0]}#${now.split("#")[1]}`;
		expect(sameNumber).not.toBe(now);
		const r2 = await apply({
			commands: track("t_reopen"),
			base_revision: sameNumber,
		});
		expect(r2.status).toBe(409);
		expect(r2.body.error.code).toBe("revision_changed");
		expect((await summary()).base_revision).toBe(now);
		// the base of the new instance fits, and it survives a later open of the same folder (#1733 moves opened_at only)
		await call("/api/projects/open", { path: projectDir });
		const ok = await apply({ commands: track("t_reopen"), base_revision: now });
		expect(ok.status).toBe(200);
	});
});
