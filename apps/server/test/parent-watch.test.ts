import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { cleanup, tempDir } from "../../cli/test/helpers.ts";
import { isAlive, watchParent } from "../src/parent-watch.ts";

const gone = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return false;
	} catch {
		return true;
	}
};

describe("watchParent", () => {
	test("does nothing without the variable or with a bad value", async () => {
		let called = 0;
		for (const value of [undefined, "", "abc", "1", "-5"]) {
			const stop = watchParent(
				() => called++,
				value === undefined ? {} : { FISHCUT_EXIT_WITH_PID: value },
				5,
				() => false,
			);
			await Bun.sleep(20);
			stop();
		}
		expect(called).toBe(0);
	});

	// 18b64fa2f: a test parent's liveness may last any number of polls. The first absent
	// answer fires exactly once; stop is safe after that callback.
	test("generated parent lifetimes produce one shutdown after the first missing poll", async () => {
		for (const livePolls of [0, 1, 4]) {
			let checked = 0,
				stopped = 0;
			const gone = Promise.withResolvers<void>();
			const stop = watchParent(
				() => {
					stopped++;
					gone.resolve();
				},
				{ FISHCUT_EXIT_WITH_PID: "4242" },
				1,
				() => checked++ < livePolls,
			);
			try {
				await gone.promise;
				await Bun.sleep(10);
				expect(checked).toBe(livePolls + 1);
				expect(stopped).toBe(1);
			} finally {
				stop();
			}
		}
	});
	test("calls back once when the process is gone", async () => {
		let called = 0;
		let up = true;
		const stop = watchParent(
			() => called++,
			{ FISHCUT_EXIT_WITH_PID: "4242" },
			5,
			() => up,
		);
		await Bun.sleep(30);
		expect(called).toBe(0);
		up = false;
		await Bun.sleep(60);
		stop();
		expect(called).toBe(1);
	});

	test("isAlive sees this process and a finished one", async () => {
		expect(isAlive(process.pid)).toBe(true);
		const child = Bun.spawn(["true"]);
		await child.exited;
		expect(isAlive(child.pid)).toBe(false);
	});
});

// 25b8028d9: each entry point initializes its own environment when loaded outside the repository.
test("all three helpers supply the test runner's PID, or preserve its inherited owner, without a bunfig preload", () => {
	const cwd = tempDir("fc-helper-owner.");
	try {
		for (const relative of [
			"../../cli/test/helpers.ts",
			"../../web/test/edit-helpers.ts",
			"../../../scripts/proof/e2e/daemon.ts",
		]) {
			const helper = new URL(relative, import.meta.url).href;
			for (const inherit of [false, true]) {
				const env = { ...process.env };
				delete env.FISHCUT_EXIT_WITH_PID;
				if (inherit) env.FISHCUT_EXIT_WITH_PID = String(process.pid);
				const program = `await import(${JSON.stringify(helper)});
					console.log(JSON.stringify([process.pid, Number(process.env.FISHCUT_EXIT_WITH_PID)]));`;
				const result = Bun.spawnSync([process.execPath, "-e", program], {
					cwd,
					env,
				});
				expect(result.exitCode, result.stderr.toString()).toBe(0);
				const [owner, observed] = JSON.parse(result.stdout.toString()) as [
					number,
					number,
				];
				expect(observed, relative).toBe(inherit ? process.pid : owner);
			}
		}
	} finally {
		cleanup(cwd);
	}
});

describe("a daemon started by a test run that gets killed", () => {
	test("exits within a few seconds after SIGKILL of its parent", async () => {
		const root = tempDir("fc-parent-watch.");
		// A throwaway "test runner" starts the real daemon through the shared helper, reports the daemon pid, then
		// waits to be killed. It never runs afterAll, which is the case this guard is for.
		const runner = Bun.spawn(
			[
				"bun",
				"-e",
				`import { startDaemon } from ${JSON.stringify(
					new URL("../../cli/test/helpers.ts", import.meta.url).href,
				)};
				const d = await startDaemon(${JSON.stringify(root)});
				console.log("DAEMON " + d.pid);
				await Bun.sleep(600000);`,
			],
			{ stdout: "pipe", stderr: "pipe", env: { ...process.env } },
		);
		let daemonPid = 0;
		try {
			const reader = runner.stdout.getReader();
			let text = "";
			while (!/DAEMON \d+/.test(text)) {
				const { value, done } = await reader.read();
				if (done) break;
				text += new TextDecoder().decode(value);
			}
			daemonPid = Number(/DAEMON (\d+)/.exec(text)?.[1]);
			expect(daemonPid).toBeGreaterThan(1);
			expect(gone(daemonPid)).toBe(false);
			runner.kill("SIGKILL");
			await runner.exited;
			const deadline = Date.now() + 8000;
			while (!gone(daemonPid) && Date.now() < deadline) await Bun.sleep(100);
			expect(gone(daemonPid)).toBe(true);
		} finally {
			if (daemonPid > 1 && !gone(daemonPid)) process.kill(daemonPid, "SIGKILL");
			runner.kill("SIGKILL");
			cleanup(root);
		}
	}, 30000);
});

describe("a daemon the CLI starts for a test run that gets killed", () => {
	// The case behind the second orphan: the run had no bunfig preload (started from another folder) and the CLI
	// (re)started the daemon itself, for example after a stale-build restart, so only the helper's own env could save it.
	test.each(["SIGTERM", "SIGKILL"] as const)(
		"exits after %s of the runner, with no preload and no inherited variable",
		async (signal) => {
			const root = tempDir("fc-parent-watch-cli.");
			const env: Record<string, string | undefined> = { ...process.env };
			delete env.FISHCUT_EXIT_WITH_PID;
			const runner = Bun.spawn(
				[
					"bun",
					"-e",
					`import { cli } from ${JSON.stringify(
						new URL("../../cli/test/helpers.ts", import.meta.url).href,
					)};
				const r = await cli(${JSON.stringify(`${root}/data`)}, ["health", "--json"]);
				console.log("DAEMON " + r.json.pid);
				await Bun.sleep(600000);`,
				],
				{
					cwd: fileURLToPath(new URL("../../cli", import.meta.url)),
					stdout: "pipe",
					stderr: "pipe",
					env: env as Record<string, string>,
				},
			);
			let daemonPid = 0;
			try {
				const reader = runner.stdout.getReader();
				let text = "";
				while (!/DAEMON \d+/.test(text)) {
					const { value, done } = await reader.read();
					if (done) break;
					text += new TextDecoder().decode(value);
				}
				daemonPid = Number(/DAEMON (\d+)/.exec(text)?.[1]);
				expect(daemonPid).toBeGreaterThan(1);
				expect(gone(daemonPid)).toBe(false);
				runner.kill(signal);
				await runner.exited;
				const deadline = Date.now() + 8000;
				while (!gone(daemonPid) && Date.now() < deadline) await Bun.sleep(100);
				expect(gone(daemonPid)).toBe(true);
			} finally {
				if (daemonPid > 1 && !gone(daemonPid))
					process.kill(daemonPid, "SIGKILL");
				runner.kill("SIGKILL");
				cleanup(root);
			}
		},
		30000,
	);
});
