// #1919: a daemon of a build from before #1889 does not know `base_revision`. It applies the batch without the check
// and its answers carry no base. The CLI sends `--base-revision` all the same (it cannot tell the daemon's age from the
// build comparison), so when the answer has no base it says on stderr, one line, that the base was not checked. The
// "old daemon" here is a stand-in on the data folder's socket that answers like a daemon before #1889.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { cleanup, cli, tempDir } from "./helpers.ts";

const OLD_SHA = "0000000000000000000000000000000000001889";
let root: string;
let dataDir: string;
let project: string;
let server: ReturnType<typeof Bun.serve>;
const applied: { [key: string]: unknown }[] = [];

beforeAll(() => {
	root = tempDir("fc-old-base.");
	dataDir = join(root, "data");
	project = join(root, "proj");
	mkdirSync(dataDir, { recursive: true });
	mkdirSync(project, { recursive: true });
	const summary = {
		id: "p_old",
		path: project,
		revision: 2,
		undo: [],
		redo: [],
	};
	server = Bun.serve({
		unix: join(dataDir, "daemon.sock"),
		async fetch(req) {
			const path = new URL(req.url).pathname;
			// no `activity`: the CLI keeps it running with the different-build warning
			if (path === "/health")
				return Response.json({
					build_id: "000000000000-1",
					git_sha: OLD_SHA,
					pid: process.pid,
				});
			if (path === "/api/projects/open")
				return Response.json({ ok: true, opened: false, project: summary });
			if (path === "/api/projects/p_old" && req.method === "GET")
				return Response.json({ ok: true, project: summary, doc: {} });
			if (path === "/api/projects/p_old/apply") {
				const body = (await req.json()) as { [key: string]: unknown };
				applied.push(body);
				// what a daemon before #1889 answers: applied, no base
				return Response.json({
					ok: true,
					dry_run: body.dry_run === true,
					revision: body.dry_run === true ? 2 : 3,
					changes: [],
					changed_ids: ["t_old"],
					entry: null,
				});
			}
			return Response.json(
				{
					ok: false,
					error: {
						code: "not_found",
						message: `no route ${req.method} ${path}`,
						retryable: false,
						next_command: null,
						next_argv: null,
					},
				},
				{ status: 404 },
			);
		},
	});
});
afterAll(() => {
	server?.stop(true);
	cleanup(root);
});

const batch = JSON.stringify({
	type: "track.add",
	params: { id: "t_old", type: "visual" },
});
const run = (...args: string[]) =>
	cli(dataDir, ["--project", project, ...args], {
		env: { FISHCUT_KEEP_DAEMON: "1" },
	});
const baseLines = (stderr: string) =>
	stderr.split("\n").filter((l) => l.includes("--base-revision"));

describe("--base-revision against a daemon from before #1889", () => {
	test("apply: the batch went through unchecked, and one stderr line says so", async () => {
		const r = await run("apply", batch, "--base-revision", "abcdef12#2");
		expect(r.code).toBe(0);
		// the CLI did send the base; the daemon ignored it
		expect(applied.at(-1)?.base_revision).toBe("abcdef12#2");
		const lines = baseLines(r.stderr);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toStartWith("warning: ");
		expect(lines[0]).toContain("did not check the base revision");
		expect(lines[0]).toContain("stop");
		expect(r.stdout).not.toContain("undefined");
	});

	test("--json: stdout is the daemon's answer as it was, the warning is on stderr", async () => {
		const r = await run(
			"apply",
			batch,
			"--base-revision",
			"abcdef12#2",
			"--json",
		);
		expect(r.code).toBe(0);
		expect(r.json.ok).toBe(true);
		expect(r.json.changed_ids).toEqual(["t_old"]);
		expect(r.json.base_revision).toBeUndefined();
		expect(baseLines(r.stderr)).toHaveLength(1);
	});

	test("--dry-run: the preview did not check it either", async () => {
		const r = await run(
			"apply",
			batch,
			"--base-revision",
			"abcdef12#2",
			"--dry-run",
		);
		expect(r.code).toBe(0);
		const lines = baseLines(r.stderr);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("did not check the base revision");
		expect(r.stdout).not.toContain("undefined");
	});

	test("without --base-revision: no base warning (nothing was asked)", async () => {
		const r = await run("apply", batch);
		expect(r.code).toBe(0);
		expect(baseLines(r.stderr)).toHaveLength(0);
		expect(r.stdout).not.toContain("undefined");
	});

	test("show: no base to print, said in words instead of undefined", async () => {
		const r = await run("show");
		expect(r.code).toBe(0);
		expect(r.stdout).not.toContain("undefined");
		expect(r.stdout).toContain("no base revision");
	});
});
