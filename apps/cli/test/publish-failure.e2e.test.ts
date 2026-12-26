// How a failed publish ends for a script and a person (#2223), through the real daemon and CLI against the fake platform
// server on 127.0.0.1 (FISHCUT_API_FAKE_ONLY=1: nothing else can be reached; a throwaway keychain service). The case is five
// reels that each ended `uncertain` while `publish upload --wait` printed `done 100%` and exited 0, so the script sent the
// next one. The Meta numbers here are made up (`code 99`): nobody knows what Meta answered that day.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	CANARY,
	type FakeServer,
	startFakePlatforms,
} from "../../../packages/core/publishing/test/fake-platform-server.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

// each test runs the CLI several times, and every run is a process
setDefaultTimeout(120_000);

const SERVICE = `fishcut-test-publish-failure-${process.pid}-${Date.now()}`;
/** What drives a terminal; a line break is fine. */
const CONTROL = /[^\P{Cc}\n]/u;
const TRACE = "AFakeTraceIdForTests01";
const UNMAPPED = {
	status: 400,
	body: {
		error: {
			code: 99,
			error_subcode: 2207999,
			fbtrace_id: TRACE,
			message: `You cannot\u001b[2J post\u009b31m now.\u0007 pageToken=${CANARY.igPage} access_token: "${CANARY.igUser}"`,
		},
	},
};
/** Meta's documented daily limit: a refusal that published nothing. */
const DAILY_LIMIT = {
	status: 400,
	body: { error: { code: 9, error_subcode: 2207042, fbtrace_id: TRACE } },
};
let root: string;
let daemon: RunningDaemon;
let fake: FakeServer;
let project: string;
let output: string;
const printed: string[] = [];

const run = async (args: string[]) => {
	const r = await cli(daemon.dataDir, ["--project", project, ...args]);
	printed.push(r.stdout, r.stderr);
	return r;
};
const lastLine = (text: string) => text.trimEnd().split("\n").at(-1) ?? "";

/** A new render, reviewed and approved: the arguments that send it. */
let renders = 0;
async function approved(): Promise<string[]> {
	const name = `short-${++renders}.mp4`;
	writeFileSync(join(output, name), new Uint8Array(5_000).fill(renders));
	const options = [
		"Reels",
		"--file",
		join(output, name),
		"--params",
		JSON.stringify({ title: `Short ${renders}`, description: "Words." }),
	];
	const review = await run(["publish", "review", ...options, "--json"]);
	expect(review.code, review.stdout + review.stderr).toBe(0);
	const { approval, problems } = review.json.job.result;
	expect(problems).toEqual([]);
	return [
		"publish",
		"upload",
		"--skip-stage-check",
		...options,
		"--approve",
		approval,
		"--wait",
	];
}

beforeAll(async () => {
	if (process.platform !== "darwin") return;
	root = tempDir("fc-publish-failure.");
	fake = startFakePlatforms();
	project = join(root, "short");
	daemon = await startDaemon(root, {
		FISHCUT_OUTPUT_DIR: join(root, "results"),
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_CHANNEL_SYNC: "off",
		FISHCUT_API_BASE_YOUTUBE: fake.url,
		FISHCUT_API_BASE_INSTAGRAM: fake.url,
		FISHCUT_API_BASE_TIKTOK: fake.url,
		FISHCUT_API_BASE_DRIVE: fake.url,
		FISHCUT_PUBLISH_POLL_MS: "0",
		FISHCUT_SLEEP_HOLD: "off",
		FISHCUT_KEYCHAIN_SERVICE: SERVICE,
		FISHCUT_INSTAGRAM_APP_ID: "123456789",
		FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
		FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
	});
	const created = await run(["create", project, "--json"]);
	output = created.json.project.output_path;
	mkdirSync(output, { recursive: true });
	const started = await run([
		"publish",
		"connect",
		"instagram",
		"--name",
		"Reels",
		"--json",
	]);
	const { id, authorizeUrl } = started.json.connection;
	const state = new URL(authorizeUrl).searchParams.get("state");
	const done = await run([
		"publish",
		"complete",
		id,
		"--redirect",
		`https://www.facebook.com/connect/login_success.html#access_token=${CANARY.igUser}&state=${state}`,
		"--json",
	]);
	expect(done.code, done.stdout + done.stderr).toBe(0);
});
afterAll(async () => {
	if (process.platform !== "darwin") return;
	await daemon?.stop();
	fake?.stop();
	for (let i = 0; i < 20; i++)
		if (
			Bun.spawnSync(["security", "delete-generic-password", "-s", SERVICE], {
				stdout: "ignore",
				stderr: "ignore",
			}).exitCode !== 0
		)
			break;
	cleanup(root);
});

describe.skipIf(process.platform !== "darwin")(
	"a publish that did not work",
	() => {
		test("uncertain: exit code 4, the last line says so, and the numbers and the record id are there", async () => {
			fake.modes.igPublishAnswer = UNMAPPED;
			fake.modes.igStateAfterPublish = { status: 500, body: {} };
			const upload = await approved();
			const r = await run(upload);
			expect(r.code, r.stdout + r.stderr).toBe(4);
			expect(r.stdout).not.toContain("100%");
			expect(r.stdout).not.toContain("no answer");
			expect(r.stdout).toContain("HTTP 400, code 99, subcode 2207999");
			expect(r.stdout).toContain(TRACE);
			expect(r.stdout).toContain("step: the publish request");
			expect(r.stdout).toContain("published: unknown");
			expect(r.stdout).toContain('it said: "You cannot [2J post 31m now. ');
			expect(r.stdout).not.toMatch(CONTROL);
			// the job's own cause lines (#2222) do not print the same step again
			expect((r.stdout + r.stderr).match(/^ *step: /gm)).toHaveLength(1);
			expect(lastLine(r.stdout)).toStartWith("uncertain: ");
			const id = /publish record (pub_\w+)/.exec(r.stdout)?.[1] ?? "";
			const job = /job_\w+/.exec(r.stdout)?.[0] ?? "";

			// read later, by the job or by the records
			const status = await run(["job-status", job, "--wait", "--json"]);
			expect(status.code).toBe(4);
			expect(status.json).toMatchObject({
				ok: true,
				outcome: "uncertain",
				job: {
					status: "done",
					result: {
						record: {
							id,
							status: "uncertain",
							error: {
								failure: {
									why: "unmapped",
									published: "unknown",
									service: { code: 99, subcode: 2207999, traceId: TRACE },
								},
							},
						},
					},
				},
			});
			const records = await run(["publish", "records"]);
			expect(records.stdout).toContain(id);
			expect(records.stdout).toContain("subcode 2207999");

			// the same render again is refused, and the refusal names that record
			const again = await run(upload);
			expect(again.code).toBe(1);
			expect(again.stdout).toContain("duplicate");
			expect(again.stdout).toContain(`blocked by: ${id}`);
			expect(again.stdout).toContain("uncertain");
			const json = await run([...upload, "--json"]);
			expect(json.code).toBe(1);
			expect(json.json).toMatchObject({
				outcome: "failed",
				blocked_by: { id, status: "uncertain" },
				job: { failure: { code: "duplicate", retryable: false } },
			});
			expect(fake.state.igPublishCalls).toBe(1);
		});

		test("a refusal with the container still before publishing: exit code 4, likely unpublished, and the same render stays blocked", async () => {
			fake.modes.igPublishAnswer = UNMAPPED;
			fake.modes.igStateAfterPublish = undefined;
			const calls = fake.state.igPublishCalls;
			const upload = await approved();
			const r = await run(upload);
			expect(r.code, r.stdout + r.stderr).toBe(4);
			expect(r.stdout).toContain("checked: the service's state was FINISHED");
			expect(r.stdout).toContain("probably nothing was published");
			expect(r.stdout).toContain("published: unknown");
			expect(lastLine(r.stdout)).toStartWith("uncertain: ");
			fake.modes.igPublishAnswer = undefined;
			const again = await run([...upload, "--json"]);
			expect(again.code).toBe(1);
			expect(again.json).toMatchObject({
				outcome: "failed",
				blocked_by: { status: "uncertain" },
				job: { failure: { code: "duplicate" } },
			});
			expect(fake.state.igPublishCalls).toBe(calls + 1);
		});

		test("failed: exit code 1, nothing was published, and the record is in --json", async () => {
			fake.modes.igPublishAnswer = DAILY_LIMIT;
			fake.modes.igStateAfterPublish = undefined;
			const upload = await approved();
			const json = await run([...upload, "--json"]);
			expect(json.code).toBe(1);
			expect(json.json).toMatchObject({
				outcome: "failed",
				job: {
					status: "failed",
					failure: {
						code: "upload_failed",
						retryable: false,
						details: {
							step: "publish",
							published: "no",
							service: { code: 9, subcode: 2207042 },
							record_id: expect.stringMatching(/^pub_/),
						},
					},
				},
				record: {
					status: "failed",
					error: {
						code: "upload_failed",
						failure: { published: "no", retry: "later" },
					},
				},
			});
			const r = await run(upload);
			expect(r.code).toBe(1);
			expect(r.stdout).not.toContain("100%");
			expect(r.stdout).toContain("published: no");
			expect((r.stdout + r.stderr).match(/^ *step: /gm)).toHaveLength(1);
			expect(lastLine(r.stdout)).toStartWith("failed: ");
			// the cause is gone: the same render can go out, and only that ends 0
			fake.modes.igPublishAnswer = undefined;
			const sent = await run([...upload, "--json"]);
			expect(sent.code, sent.stdout).toBe(0);
			expect(sent.json.outcome).toBe("complete");
		});

		test("a record written before #2223 still lists, with its one sentence", async () => {
			const dir = join(daemon.dataDir, "publishing", "records");
			const [name] = readdirSync(dir);
			const kept = JSON.parse(readFileSync(join(dir, String(name)), "utf8"));
			writeFileSync(
				join(dir, "pub_old000000001.json"),
				JSON.stringify({
					...kept,
					id: "pub_old000000001",
					sha256: "a".repeat(64),
					status: "uncertain",
					error: {
						code: "upload_uncertain",
						message: "no answer\u001b[2J came",
					},
				}),
			);
			const r = await run(["publish", "records"]);
			expect(r.code).toBe(0);
			expect(r.stdout).toContain("pub_old000000001");
			expect(r.stdout).toContain("[upload_uncertain] no answer [2J came");
			expect(r.stdout).not.toMatch(CONTROL);
		});

		test("no output and no file holds a token; Meta's sentence is there without it", () => {
			const files = (dir: string): string[] =>
				readdirSync(dir).flatMap((n) => {
					const p = join(dir, n);
					const s = statSync(p, { throwIfNoEntry: false });
					if (!s || /\.(sock|mp4)$/.test(n)) return [];
					return s.isDirectory() ? files(p) : [readFileSync(p, "utf8")];
				});
			const all = [...printed, ...files(root)].join("\n");
			for (const secret of Object.values(CANARY))
				expect(all).not.toContain(secret);
			expect(all).toContain("pageToken=<redacted>");
		});
	},
);
