// `fishcut [--data-dir DIR] hf <args...>` (apps/cli/src/hf.ts, #2280): which argv is hf, the binary it finds, what that
// binary gets (arguments, folder, environment) and the exit code it returns, over a fake HyperFrames named by a copy of
// the real runtime file; no daemon, no network. `capcut insert --hf` renders through the same hfCall
// (renderComposition). The band and snapshot rules are packages/core/providers/visual/hyperframes-command.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { hyperframesKey } from "@fishcut/core/addons";
import { FFMPEG_HOME } from "@fishcut/core/ffmpeg";
import { HYPERFRAMES_RUNTIME } from "@fishcut/core/providers";
import { renderComposition } from "../src/capcut-edit/insert.ts";
import { run } from "../src/cli.ts";
import { CliFailure } from "../src/client.ts";
import { hfArgv, runHf } from "../src/hf.ts";
import { REPO, tempDir } from "./helpers.ts";

const roots: string[] = [];
afterAll(() => {
	for (const r of roots) rmSync(r, { recursive: true, force: true });
});
function root(): string {
	const r = tempDir("fc-hf.");
	roots.push(r);
	return r;
}

/** A HyperFrames stand-in: writes its argv, folder and the environment that matters to $FAKE_HF_OUT, exits $FAKE_HF_EXIT. */
const FAKE = `#!/usr/bin/env bun
import { writeFileSync } from "node:fs";
const e = process.env;
writeFileSync(e.FAKE_HF_OUT, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(),
	telemetry: e.HYPERFRAMES_NO_TELEMETRY, skills: e.HYPERFRAMES_SKIP_SKILLS, gemini: e.GEMINI_API_KEY ?? null,
	ffmpeg: e.FISHCUT_FFMPEG, path: e.PATH }));
const out = process.argv.indexOf("--output");
if (out > 0 && !e.FAKE_HF_NO_OUT) writeFileSync(process.argv[out + 1], "fake clip");
process.exit(Number(e.FAKE_HF_EXIT ?? 0));
`;

function writeFake(file: string): string {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, FAKE);
	chmodSync(file, 0o755);
	return file;
}

/** A copy of the real runtime file next to no pin, whose binary is the fake (or `bin` when given). */
function fakeRuntime(dir: string, bin = writeFake(join(dir, "bin/hf"))) {
	const runtime = join(dir, "runtime.json");
	writeFileSync(
		runtime,
		JSON.stringify({
			...JSON.parse(readFileSync(HYPERFRAMES_RUNTIME, "utf8")),
			bin,
		}),
	);
	return runtime;
}

function io(cwd: string) {
	const err: string[] = [];
	return { err: (t: string) => err.push(t), cwd, lines: err };
}

function env(r: string, extra: Record<string, string> = {}) {
	return {
		PATH: process.env.PATH ?? "/usr/bin:/bin",
		HOME: r,
		FAKE_HF_OUT: join(r, "call.json"),
		GEMINI_API_KEY: "test-only-value",
		HYPERFRAMES_NO_TELEMETRY: "0",
		...extra,
	};
}

const call = (r: string) =>
	JSON.parse(readFileSync(join(r, "call.json"), "utf8"));

async function failureOf(p: Promise<unknown>) {
	try {
		await p;
	} catch (error) {
		if (error instanceof CliFailure) return error.error;
		throw error;
	}
	throw new Error("no failure");
}

describe("hfArgv", () => {
	test("hf is the command with --data-dir alone before it; a leading -- is dropped", () => {
		expect(hfArgv(["hf", "lint", "x", "--json"])).toEqual({
			args: ["lint", "x", "--json"],
		});
		expect(hfArgv(["--data-dir", "d", "hf", "--", "--version"])).toEqual({
			dataDir: "d",
			args: ["--version"],
		});
		expect(hfArgv(["--data-dir=d", "hf"])).toEqual({ dataDir: "d", args: [] });
		expect(hfArgv(["hf", "render", "--", "x"])?.args).toEqual([
			"render",
			"--",
			"x",
		]);
		for (const argv of [
			["--json", "hf", "lint"],
			["create", "hf"],
			["--data-dir", "hf", "lint"],
			["--data-dir"],
			[],
		])
			expect(hfArgv(argv)).toBeUndefined();
	});
});

describe("runHf over a fake HyperFrames", () => {
	test("runs the binary in the caller's folder with the runtime file's environment and the pinned ffmpeg", async () => {
		const r = root();
		const code = await runHf(["hf", "snapshot", "comp"], io(r), {
			runtime: fakeRuntime(r),
			env: env(r),
		});
		expect(code).toBe(0);
		const c = call(r);
		expect(c.argv).toEqual(["snapshot", "comp", "--describe", "false"]);
		expect(realpathSync(c.cwd)).toBe(realpathSync(r));
		expect([c.telemetry, c.skills, c.gemini]).toEqual(["1", "1", null]);
		expect(c.ffmpeg).toBe(join(FFMPEG_HOME, "bin", "ffmpeg"));
		expect(c.path.split(":")[0]).toBe(join(FFMPEG_HOME, "bin"));
	});

	test("returns HyperFrames' exit code and gives check its band with a note on stderr", async () => {
		const r = root();
		const folder = join(r, "comp");
		mkdirSync(folder);
		writeFileSync(
			join(folder, "index.html"),
			'<div data-composition-id="main" data-width="1080" data-height="1920"></div>',
		);
		const out = io(r);
		const code = await runHf(["hf", "check", "comp", "--json"], out, {
			runtime: fakeRuntime(r),
			env: env(r, { FAKE_HF_EXIT: "3" }),
		});
		expect(code).toBe(3);
		expect(call(r).argv.slice(0, 3)).toEqual(["check", "comp", "--json"]);
		expect(call(r).argv[3]).toStartWith("--caption-zone=x0=0;y0=");
		expect(out.lines.join("\n")).toContain("safe-zones.json");
	});

	test("without an install it names the install command and runs nothing", async () => {
		const r = root();
		const e = await failureOf(
			runHf(["--data-dir", "data", "hf", "lint"], io(r), {
				runtime: fakeRuntime(r, join(r, "bin/none")),
				env: env(r),
			}),
		);
		expect(e.code).toBe("addon_missing");
		expect(e.message).toContain("the pinned HyperFrames is not installed");
		expect(e.message).toContain(
			`--data-dir ${join(r, "data")} addons install hyperframes`,
		);
		expect(e.next_argv?.slice(-5)).toEqual([
			"--data-dir",
			join(r, "data"),
			"addons",
			"install",
			"hyperframes",
		]);
		expect(() => readFileSync(join(r, "call.json"))).toThrow();
		// the data folder given as FISHCUT_DATA_DIR (a toon3d `3d render` --data-dir) is named the same way
		const nested = await failureOf(
			runHf(["hf", "render", "page"], io(r), {
				runtime: fakeRuntime(r, join(r, "bin/none")),
				env: env(r, { FISHCUT_DATA_DIR: join(r, "nested") }),
			}),
		);
		expect(nested.next_argv?.slice(-5)).toEqual([
			"--data-dir",
			join(r, "nested"),
			"addons",
			"install",
			"hyperframes",
		]);
	});

	test("--data-dir picks the data folder whose addon has the pinned version", async () => {
		const r = root();
		const pin = join(r, "program");
		mkdirSync(pin);
		const pkg = JSON.stringify({ dependencies: { hyperframes: "9.9.9" } });
		writeFileSync(join(pin, "package.json"), pkg);
		writeFileSync(join(pin, "bun.lock"), "lock");
		const key = hyperframesKey(pin) as string;
		expect(key).toStartWith("9.9.9-");
		const addon = join(r, "data/addons/hyperframes", key);
		const runtime = join(pin, "runtime.json");
		writeFileSync(
			runtime,
			JSON.stringify({
				...JSON.parse(readFileSync(HYPERFRAMES_RUNTIME, "utf8")),
				bin: "bin/hf",
			}),
		);
		writeFake(join(addon, "bin/hf"));
		mkdirSync(join(addon, "node_modules/hyperframes"), { recursive: true });
		writeFileSync(
			join(addon, "node_modules/hyperframes/package.json"),
			JSON.stringify({ version: "9.9.9" }),
		);
		expect(
			await runHf(["--data-dir", "data", "hf", "--version"], io(r), {
				runtime,
				env: env(r),
			}),
		).toBe(0);
		expect(call(r).argv).toEqual(["--version"]);
		// another data folder has no addon, and the program folder no install of its own
		const e = await failureOf(
			runHf(["--data-dir", "other", "hf", "--version"], io(r), {
				runtime,
				env: env(r),
			}),
		);
		expect(e.message).toContain(join(r, "other/addons/hyperframes", key));
	});
});

describe("the CLI", () => {
	const lines: string[] = [];
	const cliIo = {
		out: (t: string) => lines.push(t),
		err: (t: string) => lines.push(t),
		stdin: async () => "",
		cwd: REPO,
	};

	test("hf without arguments and options before hf are usage errors", async () => {
		lines.length = 0;
		expect(await run(["hf"], cliIo)).toBe(1);
		expect(lines.join("\n")).toContain("hf runs the pinned HyperFrames CLI");
		lines.length = 0;
		expect(await run(["--json", "hf", "lint"], cliIo)).toBe(1);
		expect(lines.join("\n")).toContain("only --data-dir may come before hf");
	});

	test("./fishcut sends hf to the CLI, not to the Python tools", () => {
		const wrapper = readFileSync(join(REPO, "fishcut"), "utf8");
		const tools = wrapper.match(/^ {4}([a-z0-9| -]+)\)\n {8}tools "\$@"/m)?.[1];
		expect(tools?.split("|").map((t) => t.trim())).not.toContain("hf");
		const r = Bun.spawnSync([join(REPO, "fishcut"), "hf"], {
			cwd: REPO,
			env: {
				PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
				HOME: process.env.HOME ?? "/",
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(r.exitCode).toBe(1);
		expect(`${r.stdout}${r.stderr}`).toContain(
			"hf runs the pinned HyperFrames CLI",
		);
	});
});

describe("capcut insert --hf renders through hf", () => {
	function composition(r: string): string {
		const dir = join(r, "comp");
		mkdirSync(dir);
		writeFileSync(join(dir, "index.html"), "<html></html>");
		return dir;
	}

	test("the data folder's binary renders into the work folder, not the program folder", () => {
		for (const opaque of [true, false]) {
			const r = root();
			const dir = composition(r);
			const work = join(r, "work");
			mkdirSync(work);
			const ext = opaque ? "mp4" : "mov";
			const out = renderComposition(dir, work, {
				opaque,
				label: "card",
				hf: { runtime: fakeRuntime(r), env: env(r) },
			});
			expect(out).toBe(join(work, `card.${ext}`));
			const c = call(r);
			expect(c.argv).toEqual([
				"render",
				dir,
				`--format=${ext}`,
				"--output",
				out,
				"--quiet",
			]);
			expect(realpathSync(c.cwd)).toBe(realpathSync(work));
			expect([c.telemetry, c.gemini]).toEqual(["1", null]);
			expect(c.ffmpeg).toBe(join(FFMPEG_HOME, "bin", "ffmpeg"));
		}
	});

	test("a failed render, a render that writes nothing and a missing install are CLI failures", async () => {
		const r = root();
		const dir = composition(r);
		const work = join(r, "work");
		mkdirSync(work);
		const failed = await failureOf(
			(async () =>
				renderComposition(dir, work, {
					opaque: true,
					label: "card",
					hf: {
						runtime: fakeRuntime(r),
						env: env(r, { FAKE_HF_EXIT: "4" }),
					},
				}))(),
		);
		expect(failed.message).toContain("hf render failed (exit 4)");
		const fresh = join(r, "work-2");
		mkdirSync(fresh);
		const nothing = await failureOf(
			(async () =>
				renderComposition(dir, fresh, {
					opaque: true,
					label: "card",
					hf: {
						runtime: fakeRuntime(r),
						env: env(r, { FAKE_HF_NO_OUT: "1" }),
					},
				}))(),
		);
		expect(nothing.message).toContain(
			`hf render wrote no ${join(fresh, "card.mp4")}`,
		);
		const missing = await failureOf(
			(async () =>
				renderComposition(dir, work, {
					opaque: true,
					label: "card",
					hf: {
						runtime: fakeRuntime(r, join(r, "bin/none")),
						env: env(r),
						dataDir: join(r, "data"),
					},
				}))(),
		);
		expect(missing.code).toBe("addon_missing");
		expect(missing.next_argv?.slice(-5)).toEqual([
			"--data-dir",
			join(r, "data"),
			"addons",
			"install",
			"hyperframes",
		]);
	});
});
