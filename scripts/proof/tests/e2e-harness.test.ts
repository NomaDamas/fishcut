// Tests of the web e2e harness (scripts/proof/e2e): that it drives a real browser against the daemon, and
// that it catches a planted failure instead of passing it.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { startDaemon } from "../e2e/daemon.ts";
import {
	assertHashChanged,
	assertHashEqual,
	canonicalJson,
	hashDocument,
} from "../e2e/document-hash.ts";
import { SAMPLE_DAEMON_CMD } from "../e2e/sample/daemon-cmd.ts";
import { missingFileErrors } from "../e2e/scenario.ts";
import { browserTest } from "./e2e-tools.ts";
import { cleanTemps, REPO_ROOT, sh, tempDir } from "./helpers.ts";

setDefaultTimeout(60_000);
afterAll(cleanTemps);

const RUN_SAMPLE = join(REPO_ROOT, "scripts/proof/e2e/sample/run.ts");

interface Report {
	status: string;
	chromium: string | null;
	steps: {
		id: string;
		status: string;
		detail: string;
		screenshot: string | null;
	}[];
}

async function runSample(fault?: string) {
	const out = join(tempDir("fishcute2e."), "out");
	const r = await sh([
		"bun",
		RUN_SAMPLE,
		"--out",
		out,
		...(fault ? ["--fault", fault] : []),
	]);
	const reportFile = join(out, "report.json");
	const report: Report | null = existsSync(reportFile)
		? (JSON.parse(readFileSync(reportFile, "utf8")) as Report)
		: null;
	return { ...r, out, report, lines: r.stdout.trim().split("\n") };
}

describe("document hash helper", () => {
	test("the hash ignores key order and nothing else", () => {
		const a = {
			tracks: [{ id: "t", segments: [{ startUs: 1, id: "s" }] }],
			v: 1,
		};
		const b = {
			v: 1,
			tracks: [{ segments: [{ id: "s", startUs: 1 }], id: "t" }],
		};
		expect(canonicalJson(a)).toBe(canonicalJson(b));
		expect(hashDocument(a)).toBe(hashDocument(b));
		const moved = {
			...a,
			tracks: [{ id: "t", segments: [{ id: "s", startUs: 2 }] }],
		};
		expect(hashDocument(moved)).not.toBe(hashDocument(a));
		// arrays are ordered content
		expect(hashDocument([1, 2])).not.toBe(hashDocument([2, 1]));
	});

	test("omitKeys drops counters at every depth, and only those", () => {
		const doc = { revision: 3, tracks: [{ id: "t", revision: 9, startUs: 5 }] };
		const undone = {
			revision: 5,
			tracks: [{ id: "t", revision: 11, startUs: 5 }],
		};
		expect(hashDocument(doc)).not.toBe(hashDocument(undone));
		expect(hashDocument(doc, { omitKeys: ["revision"] })).toBe(
			hashDocument(undone, { omitKeys: ["revision"] }),
		);
		expect(hashDocument(doc, { omitKeys: ["revision"] })).not.toBe(
			hashDocument(
				{ ...undone, tracks: [{ id: "t", revision: 11, startUs: 6 }] },
				{ omitKeys: ["revision"] },
			),
		);
	});

	test("the assertions say which hash changed", () => {
		const a = hashDocument({ x: 1 });
		const b = hashDocument({ x: 2 });
		expect(() => assertHashEqual(a, a, "after undo")).not.toThrow();
		expect(() => assertHashEqual(a, b, "after undo")).toThrow(
			/after undo: document hash [0-9a-f]{12} differs/,
		);
		expect(() => assertHashChanged(a, b, "after drag")).not.toThrow();
		expect(() => assertHashChanged(a, a, "after drag")).toThrow(
			/after drag: document hash .* did not change/,
		);
	});
});

describe("expected errors of a file the scenario took away", () => {
	test("its 404s and Chromium's lines for them, at the file and under it; nothing else", () => {
		const gone = missingFileErrors("/api/projects/p1/media/clip");
		const line = (path: string) =>
			`console: Failed to load resource: the server responded with a status of 404 (Not Found) at ${path}`;
		for (const e of [
			"http 404: /api/projects/p1/media/clip",
			"http 404: /api/projects/p1/media/clip/peaks",
			line("/api/projects/p1/media/clip"),
		])
			expect(gone(e)).toBe(true);
		for (const e of [
			"http 404: /api/projects/p1/media/clip2",
			"http 404: /api/projects/p2/media/clip",
			"http 500: /api/projects/p1/media/clip",
			"http 404: /api/projects/p1",
			line("/api/projects/p1/media/other"),
			"console: Failed to load resource: the server responded with a status of 404 (Not Found)",
			"console: video /api/projects/p1/media/clip: 404",
			"pageerror: /api/projects/p1/media/clip",
		])
			expect(gone(e)).toBe(false);
	});
});

describe("daemon session", () => {
	test("starts the daemon through lib/daemon.sh, reaches it by port and by socket, and stops everything", async () => {
		const daemon = await startDaemon({ cmd: SAMPLE_DAEMON_CMD, attach: false });
		const root = dirname(dirname(daemon.socket));
		expect(daemon.owned).toBe(true);
		expect(daemon.url).toBe(`http://127.0.0.1:${daemon.port}`);
		expect(JSON.parse(daemon.health)).toEqual({ buildId: "sample-e2e" });
		expect(statSync(daemon.socket).mode & 0o777).toBe(0o600);
		expect(await daemon.json("/health")).toEqual({ buildId: "sample-e2e" });
		expect(await daemon.socketJson("/health")).toEqual({
			buildId: "sample-e2e",
		});
		// a non-2xx answer is an error naming the request
		await expect(daemon.json("/api/nope")).rejects.toThrow(
			/\/api\/nope answered 404/,
		);

		await daemon.stop();
		await expect(fetch(`${daemon.url}/health`)).rejects.toThrow();
		expect(existsSync(daemon.socket)).toBe(false);
		expect(existsSync(root)).toBe(false);
		await daemon.stop(); // twice is fine
	});

	test("attaches to the daemon the Proof runner started, and leaves it running", async () => {
		const real = await startDaemon({ cmd: SAMPLE_DAEMON_CMD, attach: false });
		const saved = { ...process.env };
		try {
			Object.assign(process.env, {
				FISHCUT_DAEMON_URL: real.url,
				FISHCUT_DAEMON_SOCKET: real.socket,
				FISHCUT_DAEMON_PORT: String(real.port),
				FISHCUT_DAEMON_HEALTH: real.health,
			});
			const attached = await startDaemon();
			expect(attached.owned).toBe(false);
			expect(attached.url).toBe(real.url);
			expect(await attached.socketJson("/health")).toEqual({
				buildId: "sample-e2e",
			});
			await attached.stop();
			expect(await real.json("/health")).toEqual({ buildId: "sample-e2e" });
		} finally {
			for (const key of [
				"FISHCUT_DAEMON_URL",
				"FISHCUT_DAEMON_SOCKET",
				"FISHCUT_DAEMON_PORT",
				"FISHCUT_DAEMON_HEALTH",
			])
				if (saved[key] === undefined) delete process.env[key];
				else process.env[key] = saved[key];
			await real.stop();
		}
	});

	test("a projects folder the test passes reaches the daemon; one only inherited from the parent does not (#1149, #1129)", async () => {
		const stub = `bun ${join(REPO_ROOT, "scripts/proof/tests/stub-daemon.ts")} --socket {socket} --port {port} --data-dir {data}`;
		const chosen = tempDir("fishcutprojects.");
		const inherited = tempDir("fishcutparent.");
		const saved = process.env.FISHCUT_PROJECTS_DIR;
		process.env.FISHCUT_PROJECTS_DIR = inherited;
		try {
			// the test's own folder (apps/web/test/project.e2e.test.ts gives each of its two daemons one)
			const own = await startDaemon({
				cmd: stub,
				attach: false,
				env: { FISHCUT_PROJECTS_DIR: chosen, STUB_REPORT_PROJECTS: "1" },
			});
			try {
				expect(JSON.parse(own.health).projects).toBe(chosen);
			} finally {
				await own.stop();
			}
			// only the parent's environment names a folder: the daemon keeps to its run's temp folder
			const plain = await startDaemon({
				cmd: stub,
				attach: false,
				env: { STUB_REPORT_PROJECTS: "1" },
			});
			try {
				expect(JSON.parse(plain.health).projects).toBe(
					join(dirname(plain.socket), "projects"),
				);
			} finally {
				await plain.stop();
			}
		} finally {
			if (saved === undefined) delete process.env.FISHCUT_PROJECTS_DIR;
			else process.env.FISHCUT_PROJECTS_DIR = saved;
		}
	});

	// 5537517db (#1149): a caller-selected projects folder stays attached to that test's daemon, even through nested paths and spaces.
	test("each independent daemon receives its exact synthetic projects root", async () => {
		const stub = `bun ${join(REPO_ROOT, "scripts/proof/tests/stub-daemon.ts")} --socket {socket} --port {port} --data-dir {data}`;
		const root = tempDir("fc-project-roots.");
		for (const suffix of [
			"projects",
			"a space/projects",
			"영상/편집/projects",
		]) {
			const chosen = join(root, suffix);
			const daemon = await startDaemon({
				cmd: stub,
				attach: false,
				env: { FISHCUT_PROJECTS_DIR: chosen, STUB_REPORT_PROJECTS: "1" },
			});
			try {
				expect(JSON.parse(daemon.health).projects).toBe(chosen);
			} finally {
				await daemon.stop();
			}
		}
	});
	test("a daemon that exits at once is reported with its reason, and nothing is left behind", async () => {
		await expect(
			startDaemon({ cmd: "bash -c 'echo boom >&2; exit 3'", attach: false }),
		).rejects.toThrow(
			/daemon did not start: daemon exited before \/health answered/,
		);
	});
});

describe("sample scenario against the sample daemon", () => {
	browserTest(
		"moves a clip, asserts screen, daemon state and hash, undoes it, and passes",
		async () => {
			const r = await runSample();
			expect(r.stderr).toBe("");
			expect(r.lines.slice(0, 4).map((l) => l.split(":")[0])).toEqual([
				"PASS sample/page-loads",
				"PASS sample/drag-moves-clip",
				"PASS sample/undo-restores-hash",
				"PASS sample/socket-edit-undone-in-ui",
			]);
			expect(r.lines.at(-1)).toMatch(
				/^e2e sample: 4 steps pass \(chromium \d+\./,
			);
			expect(r.code).toBe(0);
			expect(r.report?.status).toBe("pass");
			// the drag step names what it checked on each layer
			const drag = r.report?.steps.find((s) => s.id === "drag-moves-clip");
			expect(drag?.detail).toMatch(
				/screen x 124 -> 324, daemon startUs 3000000, one undo entry, hash changed/,
			);
			// every step left a screenshot
			for (const step of r.report?.steps ?? []) {
				expect(step.screenshot && existsSync(step.screenshot)).toBe(true);
			}
		},
	);
});

describe("planted failures are caught (exit non-zero, named step, later steps not run)", () => {
	const cases: {
		fault: string;
		step: string;
		message: RegExp;
		notRun: string[];
	}[] = [
		{
			fault: "dom",
			step: "drag-moves-clip",
			message: /clip moved 0px on the screen, expected 200/,
			notRun: ["undo-restores-hash", "socket-edit-undone-in-ui"],
		},
		{
			fault: "state",
			step: "drag-moves-clip",
			message: /timed out waiting for the daemon to hold startUs 3000000/,
			notRun: ["undo-restores-hash", "socket-edit-undone-in-ui"],
		},
		{
			fault: "undo",
			step: "undo-restores-hash",
			message: /^expected 1000000 but got 1010000 \(strictEqual\)$/,
			notRun: ["socket-edit-undone-in-ui"],
		},
		{
			fault: "console",
			step: "page-loads",
			message:
				/browser errors during the step: console: sample fault: a console error on load/,
			notRun: [
				"drag-moves-clip",
				"undo-restores-hash",
				"socket-edit-undone-in-ui",
			],
		},
	];
	for (const c of cases) {
		browserTest(`fault ${c.fault}: ${c.step} fails`, async () => {
			const r = await runSample(c.fault);
			expect(r.code).toBe(1);
			expect(r.stdout).toContain(`FAIL sample[fault=${c.fault}]/${c.step}`);
			expect(r.lines.at(-1)).toContain(`FAIL ${c.step}`);
			expect(r.report?.status).toBe("fail");
			const failed = r.report?.steps.find((s) => s.status === "failed");
			expect(failed?.id).toBe(c.step);
			expect(failed?.detail).toMatch(c.message);
			// what the screen showed when it failed
			expect(failed?.screenshot && existsSync(failed.screenshot)).toBe(true);
			for (const id of c.notRun) {
				expect(r.report?.steps.find((s) => s.id === id)?.detail).toBe(
					"not run: an earlier step failed",
				);
			}
		});
	}

	browserTest(
		"the same drag with no fault does pass: the failures above come from the plant, not the harness",
		async () => {
			expect((await runSample()).code).toBe(0);
		},
	);

	test("a daemon that cannot start is exit 2, not a pass and not a step failure", async () => {
		const r = await runSample("bogus");
		expect(r.code).toBe(2);
		expect(r.stdout).toBe("");
		expect(r.stderr).toMatch(
			/daemon did not start: daemon exited before \/health answered/,
		);
		expect(r.report).toBeNull();
	});
});
