import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
	alive,
	cleanTemps,
	PROOF_DIR,
	REPO_ROOT,
	sh,
	tempDir,
	writeFiles,
} from "./helpers.ts";

setDefaultTimeout(60_000);
afterAll(cleanTemps);

const RUNNER = join(REPO_ROOT, "scripts/proof.sh");
const require = createRequire(import.meta.url);
const STUB = join(PROOF_DIR, "tests/stub-daemon.ts");
const STUB_CMD = `bun ${STUB} --socket {socket} --port {port} --data-dir {data}`;

/** Every AC the runner knows (AC-1..AC-14). */
const ALL = Array.from({ length: 14 }, (_, i) => i + 1);

const allPass = () =>
	Object.fromEntries(
		ALL.map((n) => [`ac-${n}.sh`, `echo "check ${n} fine"\n`]),
	);

interface Setup {
	checks: Record<string, string>;
	env?: Record<string, string>;
	args?: string[];
}

/** Runs the runner on a folder of checks, with its own TMPDIR so leftovers can be seen. */
async function proof({ checks, env = {}, args = [] }: Setup) {
	// Keep the run root short enough for proof.sh to retain the caller's TMPDIR.
	// macOS socket paths include the run folder, and the system temp path can
	// already be long enough to trigger proof.sh's /tmp fallback.
	const root = tempDir("fc.");
	const checksDir = join(root, "checks");
	const tmpBase = join(root, "t");
	writeFiles(checksDir, checks);
	writeFiles(tmpBase, {});
	const r = await sh(["bash", RUNNER, ...args], {
		FISHCUT_PROOF_CHECKS_DIR: checksDir,
		TMPDIR: tmpBase,
		FISHCUT_PROOF_HEAVY_LOCK: "",
		...env,
	});
	return {
		...r,
		lines: r.stdout.trim().split("\n").filter(Boolean),
		tmpBase,
		root,
	};
}

describe("proof.sh result lines", () => {
	test("all fourteen pass: one PASS line each with the check's last stdout line, exit 0, nothing left behind", async () => {
		const r = await proof({ checks: allPass() });
		expect(r.code).toBe(0);
		expect(r.lines).toEqual(ALL.map((n) => `PASS AC-${n} check ${n} fine`));
		expect(readdirSync(r.tmpBase)).toEqual([]);
	});

	test("AC-9 and AC-11 accept fixture selections only for a partial Proof", async () => {
		const root = tempDir("proof-inputs.");
		const work = join(root, "work");
		writeFiles(work, {});
		writeFiles(join(root, "scripts/proof/lib"), {
			"template-check.ts": "console.log(JSON.stringify(Bun.argv.slice(2)))",
			"one-editor-check.ts": "console.log('fixture check')",
		});
		writeFiles(root, {
			fishcut: "#!/bin/sh\necho 'release CLI fixture'; exit 1\n",
		});
		chmodSync(join(root, "fishcut"), 0o755);
		const env = {
			FISHCUT_PROOF_ROOT: root,
			FISHCUT_PROOF_TMP: work,
			FISHCUT_PROOF_WORK: work,
			FISHCUT_AC9_MANIFEST: "fixture.json",
			FISHCUT_AC9_ONLY: "sample",
			FISHCUT_AC11_PARTS: "dir",
			FISHCUT_AC11_FISHCUT: "/usr/bin/true",
		};
		const check = (
			n: number,
			final: string,
			options: Record<string, string> = {},
		) =>
			sh(["bash", join(PROOF_DIR, `checks/ac-${n}.sh`)], {
				...env,
				...options,
				FISHCUT_PROOF_FINAL: final,
			});
		// cd95139d0 (#1965): batch and individual template selection are orthogonal in a partial run; a full run always tests the catalog.
		for (const manifest of ["", "fixture.json"]) {
			for (const only of ["", "sample"]) {
				const options = {
					FISHCUT_AC9_MANIFEST: manifest,
					FISHCUT_AC9_ONLY: only,
				};
				const expected = [
					"--work",
					work,
					...(manifest ? ["--manifest", manifest] : []),
					...(only ? ["--only", only] : []),
				];
				expect(JSON.parse((await check(9, "0", options)).stdout)).toEqual(
					expected,
				);
				expect(JSON.parse((await check(9, "1", options)).stdout)).toEqual([
					"--work",
					work,
				]);
			}
		}
		const partial = await check(11, "0");
		expect(partial.code).toBe(0);
		expect(partial.stdout.trim()).toBe(
			"one editor: passed 1/1 selected checks (partial run: dir)",
		);
		const final = await check(11, "1");
		expect(final.code).toBe(1);
		expect(final.stdout).toContain("1/4 parts fail");
		expect(final.stdout).toContain("release CLI fixture");
	});

	test("full runner ignores sample stage and file overrides at the real AC-14 entry", async () => {
		const isolated = tempDir();
		const scripts = join(isolated, "scripts");
		const proofDir = join(scripts, "proof");
		writeFiles(scripts, { "proof.sh": readFileSync(RUNNER, "utf8") });
		writeFiles(join(proofDir, "checks"), {
			...allPass(),
			"ac-14.sh": readFileSync(join(PROOF_DIR, "checks/ac-14.sh"), "utf8"),
		});
		writeFiles(join(proofDir, "capcut-flow"), {
			"verdicts.ts": readFileSync(
				join(PROOF_DIR, "capcut-flow/verdicts.ts"),
				"utf8",
			),
		});
		for (const name of ["lib", "e2e"])
			symlinkSync(join(PROOF_DIR, name), join(proofDir, name));
		// verdicts.ts reads the research root from packages/core/research-root.ts (and program-root.ts next to it)
		const coreDir = join(isolated, "packages/core");
		const realCore = resolve(PROOF_DIR, "../../packages/core");
		writeFiles(coreDir, {
			"research-root.ts": readFileSync(
				join(realCore, "research-root.ts"),
				"utf8",
			),
			"program-root.ts": readFileSync(
				join(realCore, "program-root.ts"),
				"utf8",
			),
		});
		symlinkSync(
			join(PROOF_DIR, "capcut-flow/png.ts"),
			join(proofDir, "capcut-flow/png.ts"),
		);
		const r = await sh(["bash", join(scripts, "proof.sh")], {
			FISHCUT_AC14_VERDICTS: join(
				PROOF_DIR,
				"capcut-flow/sample/verdicts.json",
			),
			FISHCUT_AC14_STAGES: "import",
			FISHCUT_PROOF_FINAL: "0",
			FISHCUT_PROOF_HEAVY_LOCK: "",
		});
		const lines = r.stdout.trim().split("\n");
		expect(r.code).toBe(1);
		expect(lines[13]).toStartWith("FAIL AC-14");
		expect(lines[13]).not.toContain("stages checked: import");
		expect(lines[13]).toContain(
			"research/2026-11-14-capcut-flow/external/verdicts.json",
		);
	});

	test("a planted failing check makes the run exit non-zero and prints its reason", async () => {
		const r = await proof({
			checks: {
				...allPass(),
				"ac-4.sh": 'echo "frame 12 differs: psnr 18.2 < 38"\nexit 1\n',
			},
		});
		expect(r.code).not.toBe(0);
		expect(r.lines).toHaveLength(14);
		expect(r.lines[3]).toBe("FAIL AC-4 frame 12 differs: psnr 18.2 < 38");
		expect(r.lines.filter((l) => l.startsWith("PASS"))).toHaveLength(13);
	});

	test("a missing check is `FAIL AC-n not implemented`", async () => {
		const checks = allPass();
		delete checks["ac-7.sh"];
		const r = await proof({ checks });
		expect(r.code).not.toBe(0);
		expect(r.lines[6]).toBe("FAIL AC-7 not implemented");
		const none = await proof({ checks: {} });
		expect(none.lines).toEqual(ALL.map((n) => `FAIL AC-${n} not implemented`));
		expect(none.code).not.toBe(0);
	});

	test("the failure reason falls back to stderr, then to the exit code; detail goes to stderr only", async () => {
		const r = await proof({
			checks: {
				...allPass(),
				"ac-1.sh": 'echo "only on stderr" >&2\nexit 3\n',
				"ac-2.sh": "exit 9\n",
				"ac-3.sh": 'echo "not on stdout"\nprintf "a\\tb\\n\\n"\nexit 1\n',
			},
		});
		expect(r.lines.slice(0, 3)).toEqual([
			"FAIL AC-1 only on stderr",
			"FAIL AC-2 exit code 9",
			"FAIL AC-3 a b",
		]);
		expect(r.stderr).toContain("AC-1 details");
		expect(r.stdout).not.toContain("details");
	});

	test("a check can be a bun script, runs in the repository root and sees the runner's environment", async () => {
		const checks = allPass();
		delete checks["ac-5.sh"];
		const r = await proof({
			checks: {
				...checks,
				"ac-5.ts": readFileSync(
					join(PROOF_DIR, "tests/fixtures/checks/env-check.ts"),
					"utf8",
				),
			},
		});
		expect(r.lines[4]).toBe("PASS AC-5 ts check in root true AC 5 work true");
	});

	test("arguments pick ACs (3, AC-1, ac-13, 10); an unknown one is a usage error", async () => {
		const r = await proof({
			checks: allPass(),
			args: ["3", "AC-1", "ac-13", "10"],
		});
		expect(r.code).toBe(0);
		expect(r.lines).toEqual([
			"PASS AC-3 check 3 fine",
			"PASS AC-1 check 1 fine",
			"PASS AC-13 check 13 fine",
			"PASS AC-10 check 10 fine",
		]);
		expect(r.stderr).toContain("partial run");
		for (const arg of ["15", "0", "AC-99"]) {
			const bad = await proof({ checks: allPass(), args: [arg] });
			expect(bad.code).toBe(2);
			expect(bad.lines).toEqual([]);
		}
	});
});

describe("proof.sh lifecycle", () => {
	test("concurrent AC-5 runs identify their own live logs before and after the lock", async () => {
		const root = tempDir("fc.");
		const wrapper = join(root, "lock.sh");
		writeFiles(root, {
			"lock.sh": `#!/usr/bin/env bash
if [ "$ROLE" = queued ]; then
    touch "$PROBE/queued"
    while [ ! -f "$PROBE/release" ]; do sleep 0.05; done
fi
exec "$@"
`,
			"ac-5.sh": `# proof: heavy
echo "$ROLE" > "$FISHCUT_PROOF_WORK/tagged-tests.log"
touch "$PROBE/$ROLE.started"
while [ ! -f "$PROBE/release" ]; do sleep 0.05; done
echo "$ROLE done"
`,
		});
		chmodSync(wrapper, 0o755);
		const start = (role: string) =>
			sh(
				["bash", "-c", 'exec bash "$1" 5 2>"$PROBE/$ROLE.log"', "test", RUNNER],
				{
					PROBE: root,
					ROLE: role,
					FISHCUT_PROOF_CHECKS_DIR: root,
					TMPDIR: root,
					FISHCUT_PROOF_HEAVY_LOCK: wrapper,
					FISHCUT_PROOF_CHECK_TIMEOUT: "0",
					FISHCUT_PROOF_LOCK_WAIT_TIMEOUT: "0",
				},
			);
		const both = Promise.all([start("owner"), start("queued")]);
		const log = (role: string) =>
			readFileSync(join(root, `${role}.log`), "utf8");
		const runDir = (role: string) => {
			const path = log(role).match(/^proof: run=(.+) logs=/m)?.[1];
			if (!path) throw new Error(`Missing live run path in ${log(role)}`);
			expect(log(role)).toContain(`logs=${path}/logs`);
			return path;
		};
		try {
			const until = Date.now() + 10_000;
			while (
				!existsSync(join(root, "owner.started")) ||
				!existsSync(join(root, "queued"))
			) {
				if (Date.now() >= until)
					throw new Error("fixtures did not reach the lock");
				await Bun.sleep(25);
			}
			const a = runDir("owner");
			const b = runDir("queued");
			expect(a).not.toBe(b);
			expect(log("owner")).toContain(`AC-5 running work=${a}/work/ac-5`);
			expect(
				readFileSync(join(a, "work/ac-5/tagged-tests.log"), "utf8").trim(),
			).toBe("owner");
			expect(log("queued")).toContain(
				`AC-5 waiting-for-lock work=${b}/work/ac-5`,
			);
			expect(log("queued")).not.toContain("AC-5 running");
			expect(log("queued")).not.toContain(a);
			expect(existsSync(join(b, "work/ac-5/tagged-tests.log"))).toBe(false);
		} finally {
			writeFiles(root, { release: "" });
			await both;
		}
		const results = await both;
		for (const [index, role] of ["owner", "queued"].entries()) {
			const dir = runDir(role);
			expect(results[index]?.stdout).toBe(`PASS AC-5 ${role} done\n`);
			expect(results[index]?.code).toBe(0);
			expect(log(role)).toContain(`AC-5 running work=${dir}/work/ac-5`);
			expect(log(role)).toContain(`run=${dir} AC-5 passed`);
			expect(existsSync(dir)).toBe(false);
		}
	});

	test("a heavy check runs under the lock wrapper, a plain one does not", async () => {
		const root = tempDir();
		const log = join(root, "wrapper.log");
		writeFiles(root, {
			"wrap.sh": `#!/usr/bin/env bash\necho "wrapped: $*" >> '${log}'\nexec "$@"\n`,
		});
		await sh(["chmod", "+x", join(root, "wrap.sh")]);
		const r = await proof({
			checks: {
				...allPass(),
				"ac-3.sh": "# proof: heavy\necho heavy fine\n",
			},
			env: { FISHCUT_PROOF_HEAVY_LOCK: join(root, "wrap.sh") },
		});
		expect(r.code).toBe(0);
		expect(r.lines[2]).toBe("PASS AC-3 heavy fine");
		const wrapped = readFileSync(log, "utf8").trim().split("\n");
		expect(wrapped).toHaveLength(1);
		expect(wrapped[0]).toContain("ac-3.sh");
	});

	// bed6cde56 (#947): time waiting for another renderer is outside the per-check execution budget.
	test.each([2, 3])(
		"a %i second check budget starts after lock acquisition",
		async (budget) => {
			const root = tempDir();
			writeFiles(root, {
				"slow-lock.sh": `#!/usr/bin/env bash\nsleep ${budget + 1}\nexec "$@"\n`,
			});
			await sh(["chmod", "+x", join(root, "slow-lock.sh")]);
			const r = await proof({
				args: ["3"],
				checks: {
					"ac-3.sh": "# proof: heavy\nsleep 1\necho heavy fine\n",
				},
				env: {
					FISHCUT_PROOF_HEAVY_LOCK: join(root, "slow-lock.sh"),
					FISHCUT_PROOF_CHECK_TIMEOUT: String(budget),
				},
			});
			expect(r.lines[0]).toBe("PASS AC-3 heavy fine");
			expect(r.code).toBe(0);
		},
	);

	test("a check that runs longer than the timeout once it holds the lock still times out", async () => {
		const root = tempDir();
		writeFiles(root, { "lock.sh": `#!/usr/bin/env bash\nexec "$@"\n` });
		await sh(["chmod", "+x", join(root, "lock.sh")]);
		const r = await proof({
			checks: { ...allPass(), "ac-3.sh": "# proof: heavy\nsleep 30\n" },
			env: {
				FISHCUT_PROOF_HEAVY_LOCK: join(root, "lock.sh"),
				FISHCUT_PROOF_CHECK_TIMEOUT: "2",
			},
		});
		expect(r.lines[2]).toBe("FAIL AC-3 timed out after 2s");
	});

	test("waiting for the heavy lock has its own cap and a clear message", async () => {
		const root = tempDir();
		writeFiles(root, {
			"held-lock.sh": `#!/usr/bin/env bash\nsleep 60\nexec "$@"\n`,
		});
		await sh(["chmod", "+x", join(root, "held-lock.sh")]);
		const started = Date.now();
		const r = await proof({
			checks: { ...allPass(), "ac-3.sh": "# proof: heavy\necho never\n" },
			env: {
				FISHCUT_PROOF_HEAVY_LOCK: join(root, "held-lock.sh"),
				FISHCUT_PROOF_CHECK_TIMEOUT: "1",
				FISHCUT_PROOF_LOCK_WAIT_TIMEOUT: "3",
			},
		});
		expect(r.lines[2]).toBe("FAIL AC-3 waited 3s for the heavy lock");
		expect(r.stderr).toContain("AC-3 waiting-for-lock");
		expect(r.stderr).not.toContain("AC-3 running");
		expect(r.stderr).toContain("AC-3 failed");
		expect(r.code).not.toBe(0);
		expect(Date.now() - started).toBeLessThan(20_000);
		expect(readdirSync(r.tmpBase)).toEqual([]);
	});

	test("a heavy check runs without a wrapper when there is none", async () => {
		const r = await proof({
			checks: {
				...allPass(),
				"ac-3.sh": "# proof: heavy\necho still fine\n",
			},
			env: { FISHCUT_PROOF_HEAVY_LOCK: "/nonexistent/wrapper.sh" },
		});
		expect(r.lines[2]).toBe("PASS AC-3 still fine");
	});

	test("a hyperframes check fails at once with the install command when the pinned HyperFrames is missing, before the lock and the daemon", async () => {
		const root = tempDir();
		const log = join(root, "wrapper.log");
		const ran = join(root, "ran");
		writeFiles(root, {
			"wrap.sh": `#!/usr/bin/env bash\necho "wrapped: $*" >> '${log}'\nexec "$@"\n`,
			"runtime.json": JSON.stringify({ bin: "bin/hf" }),
		});
		await sh(["chmod", "+x", join(root, "wrap.sh")]);
		const checks = {
			...allPass(),
			"ac-10.sh": `# proof: heavy daemon hyperframes\ntouch '${ran}'\necho fixtures fine\n`,
		};
		const env = {
			FISHCUT_PROOF_HEAVY_LOCK: join(root, "wrap.sh"),
			FISHCUT_PROOF_HYPERFRAMES_RUNTIME: join(root, "runtime.json"),
			FISHCUT_DAEMON_CMD: "false",
		};
		const missing = await proof({ checks, env, args: ["10"] });
		expect(missing.code).toBe(1);
		expect(missing.lines).toEqual([
			`FAIL AC-10 the pinned HyperFrames is not installed in ${root} (no bin/hf); install it once with \`./fishcut addons install hyperframes\``,
		]);
		expect(existsSync(ran)).toBe(false);
		expect(existsSync(log)).toBe(false);
		const pin = JSON.parse(
			readFileSync(
				join(REPO_ROOT, "packages/core/providers/visual/hyperframes/gsap.json"),
				"utf8",
			),
		) as { version: string };
		const shippedGsap = require.resolve("gsap/dist/gsap.min.js");
		// Root Bun dependency and the verified GSAP: the check runs under the lock and with the daemon.
		const gsap = join(
			root,
			`node_modules/hyperframes/dist/vendor/npm/gsap@${pin.version}/dist`,
		);
		for (const d of [join(root, "bin"), gsap])
			mkdirSync(d, { recursive: true });
		writeFiles(root, { "bin/hf": "" });
		copyFileSync(shippedGsap, join(gsap, "gsap.min.js"));
		const ok = await proof({
			checks,
			env: { ...env, FISHCUT_DAEMON_CMD: STUB_CMD },
			args: ["10"],
		});
		expect(ok.lines).toEqual(["PASS AC-10 fixtures fine"]);
		expect(existsSync(ran)).toBe(true);
		expect(readFileSync(log, "utf8")).toContain("ac-10.sh");
	});

	test("the checks read the caller's addons folder after the data folder is cleared (#2238)", async () => {
		const data = tempDir();
		const own = join(tempDir(), "addons");
		const check = (n: number) => [
			`ac-${n}.sh`,
			`echo "addons=$FISHCUT_ADDONS_DIR data=\${FISHCUT_DATA_DIR:-cleared}"\n`,
		];
		const named = await proof({
			checks: Object.fromEntries([check(1)]),
			args: ["1"],
			env: { FISHCUT_DATA_DIR: data, FISHCUT_ADDONS_DIR: "" },
		});
		expect(named.lines).toEqual([
			`PASS AC-1 addons=${join(data, "addons")} data=cleared`,
		]);
		const given = await proof({
			checks: Object.fromEntries([check(2)]),
			args: ["2"],
			env: { FISHCUT_DATA_DIR: data, FISHCUT_ADDONS_DIR: own },
		});
		expect(given.lines).toEqual([`PASS AC-2 addons=${own} data=cleared`]);
	});

	test("daemon projects stay inside run temp despite caller override", async () => {
		const external = tempDir();
		writeFiles(external, { sentinel: "unchanged" });
		const r = await proof({
			checks: {
				"ac-2.sh": `# proof: daemon
bun -e 'const h=JSON.parse(process.env.FISHCUT_DAEMON_HEALTH); const expected=require("node:path").join(require("node:path").dirname(process.env.FISHCUT_DAEMON_SOCKET),"projects"); if(h.projects!==expected) {console.log("project root escaped"); process.exit(1)} console.log("project root isolated")'
`,
			},
			args: ["2"],
			env: {
				FISHCUT_DAEMON_CMD: STUB_CMD,
				FISHCUT_PROJECTS_DIR: external,
				FISHCUT_DAEMON_PROJECTS_DIR: external,
				STUB_REPORT_PROJECTS: "1",
			},
		});
		expect(r.code).toBe(0);
		expect(r.lines).toEqual(["PASS AC-2 project root isolated"]);
		expect(readdirSync(external)).toEqual(["sentinel"]);
		expect(readFileSync(join(external, "sentinel"), "utf8")).toBe("unchanged");
	});

	// 5e6708033 (#1412): a nested proof's plain checks get a fresh workspace for every combination of parent endpoints.
	test("nested plain checks discard every subset of outer workspace selectors", async () => {
		const keys = [
			"FISHCUT_SOCKET",
			"FISHCUT_DATA_DIR",
			"FISHCUT_PROJECTS_DIR",
			"FISHCUT_OUTPUT_DIR",
		];
		const external = tempDir();
		const probe =
			"for key in " +
			keys.join(" ") +
			'; do if printenv "$key" >/dev/null; then echo "unexpected $key"; exit 1; fi; done\necho isolated';
		for (let mask = 0; mask < 1 << keys.length; mask++) {
			const env = Object.fromEntries(
				keys
					.filter((_, i) => mask & (1 << i))
					.map((key) => [key, join(external, key)]),
			);
			const result = await proof({
				checks: { "ac-1.sh": probe },
				args: ["1"],
				env,
			});
			expect(result.lines, `mask ${mask}`).toEqual(["PASS AC-1 isolated"]);
			expect(result.code).toBe(0);
		}
	});
	test("checks and their child processes ignore the caller daemon endpoint", async () => {
		const external = tempDir();
		writeFiles(external, { sentinel: "unchanged" });
		const noOuterEndpoint = [
			`bun -e 'if (["FISHCUT_SOCKET", "FISHCUT_DATA_DIR", "FISHCUT_PROJECTS_DIR", "FISHCUT_OUTPUT_DIR"].some((key) => key in process.env)) { console.log("outer Fishcut workspace leaked"); process.exit(1); }' || exit 1`,
			'test "$FISHCUT_FFMPEG" = "$TEST_PIN_DIR/ffmpeg" && test "$FISHCUT_FFPROBE" = "$TEST_PIN_DIR/ffprobe" || { echo "media tools changed"; exit 1; }',
		].join("\n");
		const r = await proof({
			checks: {
				"ac-1.sh": `${noOuterEndpoint}\necho "child endpoint isolated"`,
				"ac-2.sh": `# proof: daemon
${noOuterEndpoint}
test -S "$FISHCUT_DAEMON_SOCKET" && curl -fsS "$FISHCUT_DAEMON_URL/health" >/dev/null || exit 1
echo "runner endpoint available"`,
			},
			args: ["1", "2"],
			env: {
				FISHCUT_SOCKET: join(external, "daemon.sock"),
				FISHCUT_DATA_DIR: external,
				FISHCUT_PROJECTS_DIR: join(external, "projects"),
				FISHCUT_OUTPUT_DIR: join(external, "results"),
				FISHCUT_FFMPEG: join(external, "ffmpeg"),
				FISHCUT_FFPROBE: join(external, "ffprobe"),
				TEST_PIN_DIR: external,
				FISHCUT_DAEMON_CMD: STUB_CMD,
			},
		});
		expect(r.lines).toEqual([
			"PASS AC-1 child endpoint isolated",
			"PASS AC-2 runner endpoint available",
		]);
		expect(r.code).toBe(0);
		expect(readdirSync(external)).toEqual(["sentinel"]);
	});

	test("a daemon check gets the daemon on a temp socket and a free port, and the daemon is gone afterwards", async () => {
		const pidFile = join(tempDir(), "daemon.pids");
		const r = await proof({
			checks: {
				...allPass(),
				"ac-2.sh": [
					"# proof: daemon",
					'body=$(curl -fsS "$FISHCUT_DAEMON_URL/health") || exit 1',
					`mode=$(bun -e 'import { statSync } from "node:fs"; console.log((statSync(process.env.FISHCUT_DAEMON_SOCKET).mode & 0o777).toString(8));') || exit 1`,
					'echo "health $body socket mode $mode under $(dirname "$FISHCUT_DAEMON_SOCKET" | xargs basename)"',
				].join("\n"),
				"ac-6.sh":
					'# proof: daemon\ncurl -fsS "$FISHCUT_DAEMON_URL/health" >/dev/null && echo second check sees the same daemon\n',
			},
			env: {
				FISHCUT_DAEMON_CMD: STUB_CMD,
				STUB_PID_FILE: pidFile,
				STUB_SPAWN_CHILD: "1",
			},
		});
		expect(r.code).toBe(0);
		expect(r.lines[1]).toBe(
			'PASS AC-2 health {"buildId":"stub-build"} socket mode 600 under daemon',
		);
		expect(r.lines[5]).toBe("PASS AC-6 second check sees the same daemon");
		const pids = readFileSync(pidFile, "utf8").split(" ").map(Number);
		expect(pids).toHaveLength(2);
		for (const pid of pids) expect(alive(pid)).toBe(false);
		expect(readdirSync(r.tmpBase)).toEqual([]);
	});

	test("no daemon is started for checks that do not ask for it", async () => {
		const pidFile = join(tempDir(), "daemon.pids");
		await proof({
			checks: allPass(),
			env: { FISHCUT_DAEMON_CMD: STUB_CMD, STUB_PID_FILE: pidFile },
		});
		expect(existsSync(pidFile)).toBe(false);
	});

	test("a daemon that never answers /health fails the check after the timeout and is stopped", async () => {
		const pidFile = join(tempDir(), "daemon.pids");
		const started = Date.now();
		const r = await proof({
			checks: {
				...allPass(),
				"ac-2.sh": "# proof: daemon\necho should not run\n",
			},
			env: {
				FISHCUT_DAEMON_CMD: STUB_CMD,
				FISHCUT_DAEMON_HEALTH_TIMEOUT: "2",
				STUB_PID_FILE: pidFile,
				STUB_NEVER_HEALTHY: "1",
				STUB_SPAWN_CHILD: "1",
			},
		});
		expect(r.lines[1]).toBe(
			"FAIL AC-2 daemon did not start: /health did not answer within 2s",
		);
		expect(Date.now() - started).toBeLessThan(20_000);
		for (const pid of readFileSync(pidFile, "utf8").split(" ").map(Number))
			expect(alive(pid)).toBe(false);
		expect(readdirSync(r.tmpBase)).toEqual([]);
	});

	test("a daemon that exits at once fails the check without waiting for the timeout", async () => {
		const started = Date.now();
		const r = await proof({
			checks: {
				...allPass(),
				"ac-2.sh": "# proof: daemon\necho should not run\n",
			},
			env: { FISHCUT_DAEMON_CMD: STUB_CMD, STUB_EXIT: "3" },
		});
		expect(r.lines[1]).toStartWith(
			"FAIL AC-2 daemon did not start: daemon exited before /health answered",
		);
		expect(Date.now() - started).toBeLessThan(15_000);
	});

	test("a check that hangs is stopped at the timeout, with its children", async () => {
		const pidFile = join(tempDir(), "hang.pid");
		const r = await proof({
			checks: {
				...allPass(),
				"ac-8.sh": `sleep 300 &\necho $! > '${pidFile}'\nwait\n`,
			},
			env: { FISHCUT_PROOF_CHECK_TIMEOUT: "2" },
		});
		expect(r.lines[7]).toBe("FAIL AC-8 timed out after 2s");
		expect(r.code).not.toBe(0);
		expect(alive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
		expect(readdirSync(r.tmpBase)).toEqual([]);
	});

	// The per-check watcher runs `sleep <timeout>`; a timeout value no other run uses is the marker.
	const watcherSleeps = (marker: string) =>
		Bun.spawnSync(["pgrep", "-f", `sleep ${marker}$`])
			.stdout.toString()
			.trim();
	const uniqueTimeout = () =>
		String(50_000 + Math.floor(Math.random() * 9_000_000));

	test("a check that ends early leaves no timeout watcher or its sleep behind", async () => {
		const marker = uniqueTimeout();
		const r = await proof({
			checks: { ...allPass(), "ac-3.sh": "exit 1\n" },
			env: { FISHCUT_PROOF_CHECK_TIMEOUT: marker },
		});
		expect(r.lines[0]).toBe("PASS AC-1 check 1 fine");
		expect(r.lines[2]).toMatch(/^FAIL AC-3 /);
		expect(watcherSleeps(marker)).toBe("");
	});

	// 2f60a8dd7 (#947): an interrupted runner reaps its watcher for each supported interruption signal.
	test.each([
		["SIGTERM", 143],
		["SIGINT", 130],
	] as const)(
		"%s to the runner stops the timeout watcher",
		async (signal, status) => {
			const marker = uniqueTimeout();
			const root = tempDir();
			const checkPidFile = join(root, "check.pid");
			writeFiles(join(root, "checks"), {
				"ac-1.sh": `sleep 300 &\necho $! > '${checkPidFile}'\nwait\n`,
			});
			writeFiles(join(root, "t"), {});
			const proc = Bun.spawn(["bash", RUNNER, "1"], {
				cwd: REPO_ROOT,
				env: {
					...process.env,
					FISHCUT_PROOF_CHECKS_DIR: join(root, "checks"),
					TMPDIR: join(root, "t"),
					FISHCUT_PROOF_CHECK_TIMEOUT: marker,
				},
				stdout: "pipe",
				stderr: "pipe",
			});
			for (let i = 0; i < 100 && !existsSync(checkPidFile); i++)
				await Bun.sleep(100);
			expect(watcherSleeps(marker)).not.toBe("");
			proc.kill(signal);
			expect(await proc.exited).toBe(status);
			expect(watcherSleeps(marker)).toBe("");
		},
	);

	test("SIGTERM to the runner stops the running check and the daemon and removes the temp folder", async () => {
		const root = tempDir();
		const pidFile = join(root, "daemon.pids");
		const checkPidFile = join(root, "check.pid");
		const tmpBase = join(root, "t");
		writeFiles(join(root, "checks"), {
			"ac-1.sh": `# proof: daemon\nsleep 300 &\necho $! > '${checkPidFile}'\nwait\n`,
		});
		writeFiles(tmpBase, {});
		const proc = Bun.spawn(["bash", RUNNER, "1"], {
			cwd: REPO_ROOT,
			env: {
				...process.env,
				FISHCUT_PROOF_CHECKS_DIR: join(root, "checks"),
				TMPDIR: tmpBase,
				FISHCUT_DAEMON_CMD: STUB_CMD,
				STUB_PID_FILE: pidFile,
				STUB_SPAWN_CHILD: "1",
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		for (let i = 0; i < 100 && !existsSync(checkPidFile); i++)
			await Bun.sleep(100);
		expect(existsSync(checkPidFile)).toBe(true);
		const sleeping = Number(readFileSync(checkPidFile, "utf8"));
		const daemonPids = readFileSync(pidFile, "utf8").split(" ").map(Number);
		expect(alive(sleeping)).toBe(true);
		proc.kill("SIGTERM");
		expect(await proc.exited).toBe(143);
		expect(alive(sleeping)).toBe(false);
		for (const pid of daemonPids) expect(alive(pid)).toBe(false);
		expect(readdirSync(tmpBase)).toEqual([]);
	});

	test("FISHCUT_PROOF_KEEP=1 keeps the temp folder", async () => {
		const r = await proof({
			checks: allPass(),
			env: { FISHCUT_PROOF_KEEP: "1" },
		});
		const kept = readdirSync(r.tmpBase);
		expect(kept).toHaveLength(1);
		expect(kept[0]).toStartWith("proof.");
		expect(r.stderr).toContain("kept ");
	});
});
