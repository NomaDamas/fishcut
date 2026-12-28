// Folder paths through the real daemon and CLI (#1008): `~/x` is the home folder (a temporary HOME for both
// processes, nothing lands in the real home), a relative CLI path is resolved against the CLI's own cwd, and the
// daemon refuses a relative path with `path_not_absolute` and creates nothing under its own working folder.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let home: string;
let work: string;
let daemon: RunningDaemon;

beforeAll(async () => {
	root = realpathSync(tempDir("fc-path."));
	home = join(root, "home");
	work = join(root, "work");
	mkdirSync(home);
	mkdirSync(work);
	daemon = await startDaemon(root, { HOME: home });
});
afterAll(async () => {
	await daemon.stop();
	cleanup(root);
});

describe("project folder paths", () => {
	test("CLI create ~/x makes the project under HOME", async () => {
		const r = await cli(daemon.dataDir, ["create", "~/Movies/asda", "--json"], {
			env: { HOME: home },
		});
		expect(r.code).toBe(0);
		expect(r.json.project.path).toBe(join(home, "Movies/asda"));
		expect(existsSync(join(home, "Movies/asda/document.json"))).toBe(true);
		expect(existsSync(join(REPO, "~"))).toBe(false);
	});

	test("CLI create ./demo is resolved against the CLI's own cwd", async () => {
		const r = await cli(daemon.dataDir, ["create", "./demo", "--json"], {
			cwd: work,
			env: { HOME: home },
		});
		expect(r.code).toBe(0);
		expect(r.json.project.path).toBe(join(work, "demo"));
		expect(existsSync(join(work, "demo/document.json"))).toBe(true);
	});

	test("CLI ~user is refused before the daemon is asked", async () => {
		const r = await cli(daemon.dataDir, ["create", "~bob/x", "--json"], {
			env: { HOME: home },
		});
		expect(r.code).not.toBe(0);
		expect(JSON.stringify(r.json) + r.stderr).toContain("path_not_absolute");
	});

	test("the daemon refuses a relative path and a ~user path, and creates nothing", async () => {
		for (const path of ["Movies/Fishcut/rel", "~bob/x", "../up"]) {
			const res = await fetch(`${daemon.url}/api/projects/open`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${daemon.token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ path, create: true }),
			});
			expect(res.status).toBe(400);
			const body = (await res.json()) as { error: { code: string } };
			expect(body.error.code).toBe("path_not_absolute");
		}
		expect(existsSync(join(REPO, "Movies"))).toBe(false);
	});

	test("the daemon expands ~/x and normalises .. over HTTP", async () => {
		const res = await fetch(`${daemon.url}/api/projects/open`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${daemon.token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ path: "~/a/../b", create: true }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { project: { path: string } };
		expect(body.project.path).toBe(join(home, "b"));
	});
});
