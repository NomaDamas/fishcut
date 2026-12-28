// #2224: what a service, git or a file name says reaches a person's terminal without the characters that drive it.
// The real CLI runs against a stand-in on the data folder's socket, so the bytes are the ones a terminal would get.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLI_MAIN, cleanup, cli, tempDir } from "./helpers.ts";

// C0 without the line break, DEL, C1 and the two Unicode line breaks
const CONTROLS =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters the test looks for
	/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/;
const BAD =
	"지움\u001b[2J 링크\u001b]8;;https://h.example\u0007눌러\u001b]8;;\u0007 색\u009b31m 덮기\rOK\u007f 끝\u2028";
const BODY = {
	code: `clone_failed${BAD}`,
	message: `첫 줄 ${BAD}\n둘째 줄`,
	retryable: true,
	next_command: `fishcut ${BAD}`,
	next_argv: ["bun", "apps/cli/main.ts", BAD],
};

let root: string;
let dataDir: string;
let server: ReturnType<typeof Bun.serve>;
let details: unknown;
let job: { [key: string]: unknown };
beforeAll(() => {
	root = tempDir("fc-terminal.");
	dataDir = join(root, "data");
	mkdirSync(dataDir, { recursive: true });
	server = Bun.serve({
		unix: join(dataDir, "daemon.sock"),
		fetch(req) {
			const path = new URL(req.url).pathname;
			if (path === "/health")
				return Response.json({
					build_id: "000000000000-1",
					git_sha: "0000000000000000000000000000000000002224",
					pid: process.pid,
				});
			if (path.startsWith("/api/jobs/"))
				return Response.json({ ok: true, job });
			return Response.json(
				{ ok: false, error: { ...BODY, details } },
				{ status: 422 },
			);
		},
	});
});
afterAll(() => {
	server?.stop(true);
	cleanup(root);
});

const clean = (said: { stdout: string; stderr: string }) => {
	expect(said.stdout).not.toMatch(CONTROLS);
	expect(said.stderr).not.toMatch(CONTROLS);
};

test("an error: the code, the sentence, the cause lines and the next command", async () => {
	details = { step: `clone${BAD}`, reason: BAD, nested: { said: BAD } };
	const said = await cli(dataDir, ["keys"]);
	expect(said.code).toBe(1);
	clean(said);
	// the words, Korean and the sentence's own line break stay
	expect(said.stderr).toContain("첫 줄 지움");
	expect(said.stderr).toContain("\n둘째 줄\n");
	expect(said.stderr).toContain("  reason: 지움");
	expect(said.stderr).toContain("  next: fishcut 지움");
});

test("an error: the lines of a refused batch and of an estimate", async () => {
	details = [{ index: 0, path: BAD, code: BAD, message: BAD }];
	const batch = await cli(dataDir, ["keys"]);
	expect(batch.stderr).toContain("  [0] 지움");
	clean(batch);
	details = {
		estimate: {
			usd: 1,
			model: BAD,
			checked_on: BAD,
			parts: [
				{
					model: BAD,
					usd: 1,
					unit: BAD,
					quantity: 1,
					source_url: BAD,
					checked_on: BAD,
				},
			],
		},
	};
	const cost = await cli(dataDir, ["keys"]);
	expect(cost.stderr).toContain("estimated cost");
	clean(cost);
});

test("a failed job: its error, the cause lines and the sounds that did not come", async () => {
	job = {
		id: "job_1",
		type: "library.install_starter",
		status: "failed",
		progress: 0.5,
		error: `${BAD}\n둘째 줄`,
		failure: { ...BODY, code: "clone_failed", details: { step: BAD } },
		result: { failed: [{ id: BAD, error: BAD }], path: BAD },
	};
	const said = await cli(dataDir, ["job-status", "job_1"]);
	expect(said.code).toBe(1);
	clean(said);
	expect(said.stdout).toContain("error: 지움");
	expect(said.stdout).toContain("\n둘째 줄\n");
	expect(said.stderr).toContain("  step: 지움");
	expect(said.stderr).toContain("  not installed: 지움");
});

test("--json keeps the values as they are", async () => {
	details = { step: BAD };
	const said = await cli(dataDir, ["keys", "--json"]);
	expect(said.code).toBe(1);
	expect((said.json as { error: unknown }).error).toEqual({ ...BODY, details });
});

// the code of `skills install` is #2237's: what its git and its daemon say passes the same way out
test("skills install: git's stderr and a file name the daemon refuses", async () => {
	const bin = join(root, "bin");
	mkdirSync(bin);
	writeFileSync(
		join(bin, "git"),
		"#!/bin/sh\nprintf '거절\\033[2J\\r\\302\\23331m\\n둘째 줄' >&2\nexit 128\n",
	);
	chmodSync(join(bin, "git"), 0o755);
	const git = await cli(
		dataDir,
		["skills", "install", "https://h.example/skill.git"],
		{ env: { PATH: `${bin}:${process.env.PATH}` } },
	);
	expect(git.code).toBe(1);
	expect(git.stderr).toContain("git clone failed (exit 128): 거절");
	clean(git);
	details = undefined;
	const folder = join(root, "skill");
	mkdirSync(folder);
	const refused = await cli(dataDir, ["skills", "install", folder]);
	expect(refused.code).toBe(1);
	expect(refused.stderr).toContain("첫 줄 지움");
	clean(refused);
});

// main.ts sends this command past `run` when it comes first, so the `--data-dir` the helper puts in front is left out
test("skills run: an option that holds control characters", async () => {
	const proc = Bun.spawn(["bun", CLI_MAIN, "skills", "run", `--${BAD}`], {
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	expect(code).toBe(1);
	expect(stderr).toContain("Unknown option '--지움");
	clean({ stdout, stderr });
});
