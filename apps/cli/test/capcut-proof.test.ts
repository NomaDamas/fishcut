// The capcut Proof harness: registry shape, report files, AC-6 wiring with an injected runner (no tool is started).
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	AC6_STEPS,
	EXPORT_RENDER_TESTS,
	runAc6,
	skippedTests,
} from "../src/capcut-proof/ac-6.ts";
import { REGISTRY } from "../src/capcut-proof/registry.ts";
import { runProof } from "../src/capcut-proof/run.ts";
import type { AcContext, Runner } from "../src/capcut-proof/types.ts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-proof-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const okRunner: Runner = async () => ({
	code: 0,
	stdout: "",
	stderr: "",
	timedOut: false,
	ms: 5,
});

describe("proof run", () => {
	process.env.FISHCUT_CAPCUT_SNAPSHOT_DIR = join(temp, "no-snapshot");
	test("AC-1..AC-5 fail with the row that builds them (AC-3 with no snapshot), one line each, and the run fails", async () => {
		const report = await runProof({
			root: temp,
			only: [1, 2, 3, 4, 5],
			run: okRunner,
		});
		expect(report.passed).toBe(false);
		const lines = report.results.map((r) => r.line);
		expect(lines).toHaveLength(5);
		expect(lines[0]).toMatch(/^FAIL AC-1 no snapshot with manifest\.json/);
		expect(lines[1]).toMatch(
			/^FAIL AC-2 scripts\/capcut-proof\/thresholds\.json is missing/,
		);
		expect(lines[2]).toMatch(/^FAIL AC-3 no snapshot with manifest\.json/);
		expect(lines[3]).toMatch(/^FAIL AC-4 .*feature-table\.md/);
		expect(lines[4]).toMatch(/^FAIL AC-5 /);
		for (const line of lines) expect(line).not.toContain("\n");
		expect(existsSync(join(report.run_dir, "report.json"))).toBe(true);
		for (const n of [1, 2, 3, 4, 5])
			expect(existsSync(join(report.run_dir, `ac-${n}.json`))).toBe(true);
		const written = JSON.parse(
			readFileSync(join(report.run_dir, "report.json"), "utf8"),
		);
		expect(written.passed).toBe(false);
		expect(written.requested).toEqual([1, 2, 3, 4, 5]);
	});

	test("exit 0 only when every requested item passes; a throwing check is a FAIL", async () => {
		const pass = {
			id: 1,
			title: "t",
			check: async () => ({ pass: true, summary: "3 ok" }),
		};
		const boom = {
			id: 2,
			title: "t",
			check: async (): Promise<never> => {
				throw new Error("kaput");
			},
		};
		const good = await runProof({
			root: temp,
			only: [1],
			registry: [pass, boom],
		});
		expect(good.passed).toBe(true);
		expect(good.results[0]?.line).toBe("PASS AC-1 3 ok");
		const bad = await runProof({
			root: temp,
			only: [],
			registry: [pass, boom],
		});
		expect(bad.passed).toBe(false);
		expect(bad.results[1]?.line).toBe("FAIL AC-2 check crashed: kaput");
	});

	test("registry holds AC-1..AC-6 in order", () => {
		expect(REGISTRY.map((e) => e.id)).toEqual([1, 2, 3, 4, 5, 6]);
	});
});

describe("AC-6 wiring", () => {
	const REPO = join(import.meta.dir, "../../..");
	// the listed export tests exist in the fake root, so the step reaches its command
	for (const f of EXPORT_RENDER_TESTS) {
		mkdirSync(dirname(join(temp, f)), { recursive: true });
		writeFileSync(join(temp, f), "");
	}
	const context = (run: Runner, skipProof = false): AcContext => ({
		root: temp,
		runDir: temp,
		run,
		skipProof,
	});

	// 9527c1c93, fb3a62678: keep skipped/export test counts and the nested Proof's
	// fake provider settings independent across generated results.
	test("generated export results cannot pass through skipped tests or invoke production speech", async () => {
		for (const skips of [0, 1, 3])
			for (const exitCode of [0, 1]) {
				let rendered = false,
					proof = false;
				const result = await runAc6(
					context(async (command, options) => {
						const render = command.includes("test"),
							nested = command.includes("scripts/proof.sh");
						if (render) {
							rendered = true;
							expect(options?.env?.FISHCUT_E2E_REQUIRE).toBe("1");
						}
						if (nested) {
							proof = true;
							expect(options?.env).toMatchObject({
								DEV_DEMO_TTS: "fake",
								FISHCUT_AC7_TTS: "fake",
								FISHCUT_PROVIDER_MODULES: join(
									temp,
									"packages/core/providers/test/fake-speech.ts",
								),
							});
						}
						return {
							code: render ? exitCode : 0,
							stdout: "",
							stderr: render ? ` 7 pass\n ${skips} skip\n 0 fail\n` : "",
							ms: 1,
							timedOut: false,
						};
					}),
				);
				expect(rendered && proof).toBe(true);
				expect(result.pass).toBe(skips === 0 && exitCode === 0);
			}
	});
	test("runs the six commands in order with both pytest suites as their own steps under the pinned ffmpeg env", async () => {
		const seen: string[][] = [];
		const envs: (Record<string, string> | undefined)[] = [];
		const result = await runAc6(
			context(async (command, options) => {
				seen.push([...command]);
				envs.push(options?.env as Record<string, string> | undefined);
				return { code: 0, stdout: "", stderr: "", timedOut: false, ms: 1 };
			}),
		);
		expect(result.pass).toBe(true);
		expect(seen.map((c) => c.join(" "))).toEqual([
			"./fishcut check",
			"bash scripts/check.sh",
			expect.stringContaining("scripts/ffmpeg/env.sh"),
			expect.stringContaining("scripts/ffmpeg/env.sh"),
			`bun test ${EXPORT_RENDER_TESTS.map((f) => `./${f}`).join(" ")}`,
			"bash scripts/proof.sh",
		]);
		expect(seen[2]?.[2]).toContain(
			"./fishcut check --suites --only scripts/tools",
		);
		expect(seen[3]?.[2]).toContain(
			"./fishcut check --suites --only scripts/capcut-proof",
		);
		expect(JSON.stringify(result.detail)).toContain("capcut-proof-pytest");
		expect(AC6_STEPS).toHaveLength(6);
		// the export render tests run with FISHCUT_E2E_REQUIRE=1; only proof gets the fake speech providers
		expect(envs.slice(0, 4)).toEqual([
			undefined,
			undefined,
			undefined,
			undefined,
		]);
		expect(envs[4]).toEqual({ FISHCUT_E2E_REQUIRE: "1" });
		expect(result.summary).toContain("export-render-tests pass");
		expect(envs[5]).toEqual({
			DEV_DEMO_TTS: "fake",
			FISHCUT_AC7_TTS: "fake",
			FISHCUT_PROVIDER_MODULES: join(
				temp,
				"packages/core/providers/test/fake-speech.ts",
			),
		});
		expect(result.summary).toContain("speech=fake");
	});

	test("a failing step fails AC-6 and names it, with the output tail kept", async () => {
		const result = await runAc6(
			context(async (command) => ({
				code: command[1] === "scripts/check.sh" ? 1 : 0,
				stdout: "",
				stderr: "lint broke",
				timedOut: false,
				ms: 1,
			})),
		);
		expect(result.pass).toBe(false);
		expect(result.summary).toContain("failed check");
		expect(JSON.stringify(result.detail)).toContain("lint broke");
	});

	test("a timeout fails the step", async () => {
		const result = await runAc6(
			context(async () => ({
				code: 0,
				stdout: "",
				stderr: "",
				timedOut: true,
				ms: 1,
			})),
		);
		expect(result.pass).toBe(false);
	});

	const exportStep =
		(stderr: string, code = 0): Runner =>
		async (command) => ({
			code: command.includes("test") ? code : 0,
			stdout: "",
			stderr: command.includes("test") ? stderr : "",
			timedOut: false,
			ms: 1,
		});

	test("the export render tests step fails on a failing test and on a skipped one, and passes when all pass", async () => {
		const failing = await runAc6(context(exportStep(" 5 pass\n 1 fail\n", 1)));
		expect(failing.pass).toBe(false);
		expect(failing.summary).toContain("failed export-render-tests");
		// bun test exits 0 with a skipped test: the step counts the skips itself
		const skipped = await runAc6(
			context(exportStep(" 5 pass\n 1 skip\n 0 fail\n")),
		);
		expect(skipped.pass).toBe(false);
		expect(skipped.summary).toContain("failed export-render-tests");
		expect(JSON.stringify(skipped.detail)).toContain("1 skipped");
		const passing = await runAc6(context(exportStep(" 6 pass\n 0 fail\n")));
		expect(passing.pass).toBe(true);
		expect(passing.summary).toContain("export-render-tests pass");
	});

	test("a listed export test that is not there fails the step without running bun test", async () => {
		const root = mkdtempSync(join(temp, "bare-"));
		const seen: string[] = [];
		const result = await runAc6({
			root,
			runDir: root,
			skipProof: false,
			run: async (command, options) => {
				seen.push(command.join(" "));
				return okRunner(command, options);
			},
		});
		expect(result.pass).toBe(false);
		expect(seen.some((c) => c.startsWith("bun test"))).toBe(false);
		expect(JSON.stringify(result.detail)).toContain(
			`missing ${EXPORT_RENDER_TESTS[0]}`,
		);
	});

	test("every listed export test is in this repository and checks FISHCUT_E2E_REQUIRE", () => {
		for (const f of EXPORT_RENDER_TESTS)
			expect(readFileSync(join(REPO, f), "utf8")).toContain(
				'process.env.FISHCUT_E2E_REQUIRE === "1"',
			);
	});

	test("bun test exits 0 with a skipped test even under FISHCUT_E2E_REQUIRE=1, so the skip count decides", () => {
		const dir = mkdtempSync(join(temp, "skip-"));
		writeFileSync(
			join(dir, "a.test.ts"),
			'import { expect, test } from "bun:test";\ntest.skip("later", () => {});\ntest("now", () => expect(1).toBe(1));\n',
		);
		const r = Bun.spawnSync([process.execPath, "test", "./a.test.ts"], {
			cwd: dir,
			env: { ...process.env, FISHCUT_E2E_REQUIRE: "1" },
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(r.exitCode).toBe(0);
		expect(skippedTests(`${r.stdout}\n${r.stderr}`)).toBe(1);
		expect(skippedTests(" 3 pass\n 0 fail\n")).toBe(0);
	});

	test("--skip-proof never executes proof and never passes", async () => {
		const seen: string[] = [];
		const result = await runAc6(
			context(async (command) => {
				seen.push(command.join(" "));
				return okRunner(command, { cwd: temp });
			}, true),
		);
		expect(seen.some((c) => c.includes("scripts/proof.sh"))).toBe(false);
		expect(result.pass).toBe(false);
		expect(result.summary).toContain("skipped");
	});
});

describe("CLI wiring", () => {
	const io = () => {
		const out: string[] = [];
		return {
			out,
			io: {
				out: (t: string) => out.push(t),
				err: (t: string) => out.push(t),
				stdin: async () => "",
				cwd: temp,
			},
		};
	};

	test("help lists capcut proof; an unknown subcommand or --ac is a usage error", async () => {
		const help = io();
		expect(await run(["--help"], help.io)).toBe(0);
		expect(help.out.join("\n")).toContain("capcut proof [--ac N]");
		const bad = io();
		expect(await run(["capcut", "nope", "--json"], bad.io)).toBe(1);
		const badAc = io();
		expect(
			await run(["capcut", "proof", "--ac", "9", "--json"], badAc.io),
		).toBe(1);
		expect(badAc.out.join("")).toContain("--ac takes");
	});
});
