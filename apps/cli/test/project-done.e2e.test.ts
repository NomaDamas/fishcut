// 완료 / 진행 중 (#2083) from the CLI: `done` reads the state of the project, `done set` (완료로 옮기기), `done reopen`
// (진행 중으로 되돌리기) and `done clear` change the person's value through the daemon (`POST /api/projects/:id/done`, the
// same call the 모든 영상 menu sends), and a complete publish record makes a project done with no step by the person.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let daemon: RunningDaemon;
let project: string;

const done = (...args: string[]) =>
	cli(daemon.dataDir, ["done", ...args, "--project", project, "--json"]);

/** A 게시 기록 as the publisher writes it: one file per publish under `<data>/publishing/records`. */
function publishRecord(status: string, createdAt: string): void {
	const dir = join(daemon.dataDir, "publishing", "records");
	mkdirSync(dir, { recursive: true });
	const id = `pub-${status}-${createdAt}`.replace(/[^\w-]/g, "");
	writeFileSync(
		join(dir, `${id}.json`),
		JSON.stringify({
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
		}),
	);
}

beforeAll(async () => {
	root = realpathSync(tempDir("fc-done."));
	daemon = await startDaemon(root);
	project = join(root, "video");
	const made = await cli(daemon.dataDir, ["create", project, "--json"]);
	expect(made.code).toBe(0);
});
afterAll(async () => {
	await daemon.stop();
	cleanup(root);
});

// covers(command): project-done
describe("done", () => {
	test("a new project is in progress", async () => {
		const a = await done();
		expect(a.code).toBe(0);
		expect(a.json.project.done).toEqual({
			done: false,
			by: null,
			override: null,
		});
		expect(a.stdout).toContain('"done"');
		const text = await cli(daemon.dataDir, ["done", "--project", project]);
		expect(text.stdout.trim()).toBe(`${project} in progress`);
	});

	test("set moves it to 완료, reopen brings it back, clear drops the person's value", async () => {
		const set = await done("set");
		expect(set.code).toBe(0);
		expect(set.json.project.done).toEqual({
			done: true,
			by: "person",
			override: "done",
		});
		const text = await cli(daemon.dataDir, ["done", "--project", project]);
		expect(text.stdout.trim()).toBe(`${project} done (set by a person)`);
		const reopen = await done("reopen");
		expect(reopen.json.project.done).toEqual({
			done: false,
			by: null,
			override: "active",
		});
		const clear = await done("clear");
		expect(clear.json.project.done).toEqual({
			done: false,
			by: null,
			override: null,
		});
	});

	test("a complete publish record makes it done; reopen holds it in progress until a later publish completes", async () => {
		publishRecord("failed", "2020-01-01T00:00:00.000Z");
		expect((await done()).json.project.done.done).toBe(false);
		publishRecord("complete", "2020-01-02T00:00:00.000Z");
		expect((await done()).json.project.done).toEqual({
			done: true,
			by: "published",
			override: null,
		});
		const reopen = await done("reopen");
		expect(reopen.json.project.done.done).toBe(false);
		// the same list the screen reads says the same
		const list = await fetch(`${daemon.url}/api/projects`, {
			headers: { authorization: `Bearer ${daemon.token}` },
		});
		const rows = ((await list.json()) as { projects: unknown }).projects as {
			path: string;
			done: { done: boolean };
		}[];
		expect(rows.find((p) => p.path === project)?.done.done).toBe(false);
		publishRecord("complete", new Date(Date.now() + 60_000).toISOString());
		expect((await done()).json.project.done).toEqual({
			done: true,
			by: "published",
			override: "active",
		});
	});

	test("an unknown word is a usage error", async () => {
		const a = await done("finish");
		expect(a.code).not.toBe(0);
		expect(a.json.error.code).toBe("usage");
	});
});
