// `fishcut [--data-dir DIR] 3d ...` (apps/cli/src/three-d.ts, #2281): which argv is 3d, the python3 it runs the kit's
// cli.py with, what that gets (arguments, folder, environment), the exit code it returns, and what it says with no
// python3; then the real kit through the CLI and ./fishcut when a python3 of 3.11 or later is on PATH. What render
// needs per backend and the Python floor are the kit's own tests
// (packages/core/providers/visual/stage3d/tests/test_3d_kit.py). No daemon, no network.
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
import { FFMPEG_HOME } from "@fishcut/core/ffmpeg";
import { REPOSITORY_TOOLS, run, USAGE } from "../src/cli.ts";
import { CliFailure } from "../src/client.ts";
import {
	KIT_CLI,
	PYTHON_INSTALL,
	run3d,
	threeDArgv,
	threeDCall,
} from "../src/three-d.ts";
import { REPO, tempDir } from "./helpers.ts";

const roots: string[] = [];
afterAll(() => {
	for (const r of roots) rmSync(r, { recursive: true, force: true });
});
function root(): string {
	const r = realpathSync(tempDir("fc-3d."));
	roots.push(r);
	return r;
}

/** A python3 stand-in: writes its argv, folder and the environment that matters to $FAKE_PY_OUT, exits $FAKE_PY_EXIT. */
const FAKE = `#!/usr/bin/env bun
import { writeFileSync } from "node:fs";
const e = process.env;
writeFileSync(e.FAKE_PY_OUT, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(),
	ffmpeg: e.FISHCUT_FFMPEG, ffprobe: e.FISHCUT_FFPROBE, data: e.FISHCUT_DATA_DIR ?? null, path: e.PATH }));
process.exit(Number(e.FAKE_PY_EXIT ?? 0));
`;

/** A folder holding only a fake python3, and an environment whose PATH is it and bun's folder. */
function fakePython(r: string, extra: Record<string, string> = {}) {
	const bin = join(r, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "python3"), FAKE);
	chmodSync(join(bin, "python3"), 0o755);
	return {
		python: join(bin, "python3"),
		env: {
			PATH: `${bin}:${dirname(process.execPath)}`,
			HOME: r,
			FAKE_PY_OUT: join(r, "call.json"),
			...extra,
		},
	};
}
const call = (r: string) =>
	JSON.parse(readFileSync(join(r, "call.json"), "utf8"));

async function failureOf(p: Promise<unknown> | (() => unknown)) {
	try {
		await (typeof p === "function" ? p() : p);
	} catch (error) {
		if (error instanceof CliFailure) return error.error;
		throw error;
	}
	throw new Error("no failure");
}

describe("threeDArgv", () => {
	test("3d is the command with --data-dir alone before it; a leading -- is dropped", () => {
		expect(threeDArgv(["3d", "list", "--json"])).toEqual({
			args: ["list", "--json"],
		});
		expect(threeDArgv(["--data-dir", "d", "3d", "--", "--help"])).toEqual({
			dataDir: "d",
			args: ["--help"],
		});
		expect(threeDArgv(["--data-dir=d", "3d"])).toEqual({
			dataDir: "d",
			args: [],
		});
		expect(threeDArgv(["--json", "3d", "list"])).toBeUndefined();
		expect(threeDArgv(["show", "3d"])).toBeUndefined();
		expect(threeDArgv(["hf", "3d"])).toBeUndefined();
	});
});

describe("run3d", () => {
	test("runs the kit's cli.py with python3 from PATH in the caller's folder, the pinned ffmpeg first on PATH", async () => {
		const r = root();
		const { python, env } = fakePython(r);
		const work = join(r, "work");
		mkdirSync(work);
		expect(
			await run3d(
				["3d", "render", "cuts.json", "--out", "o"],
				{ cwd: work },
				{
					env,
				},
			),
		).toBe(0);
		const c = call(r);
		expect(c.argv).toEqual([KIT_CLI, "render", "cuts.json", "--out", "o"]);
		expect(c.cwd).toBe(work);
		expect(c.ffmpeg).toBe(join(FFMPEG_HOME, "bin", "ffmpeg"));
		expect(c.ffprobe).toBe(join(FFMPEG_HOME, "bin", "ffprobe"));
		expect(c.path.split(":")[0]).toBe(join(FFMPEG_HOME, "bin"));
		expect(c.data).toBeNull();
		expect(threeDCall([], work, { env }).argv).toEqual([
			python,
			KIT_CLI,
			"--help",
		]);
	});

	test("returns the kit's exit code, and --data-dir reaches a toon3d render's nested hf as FISHCUT_DATA_DIR", async () => {
		const r = root();
		const { env } = fakePython(r, { FAKE_PY_EXIT: "3" });
		expect(
			await run3d(["--data-dir", "data", "3d", "check"], { cwd: r }, { env }),
		).toBe(3);
		expect(call(r).argv).toEqual([KIT_CLI, "check"]);
		expect(call(r).data).toBe(join(r, "data"));
	});

	test("without python3 on PATH it says what to install and runs nothing", async () => {
		const r = root();
		const empty = join(r, "empty");
		mkdirSync(empty);
		const e = await failureOf(
			run3d(["3d", "list"], { cwd: r }, { env: { PATH: empty, HOME: r } }),
		);
		expect(e.code).toBe("python_missing");
		expect(e.message).toContain("no python3 on PATH");
		expect(e.message).toContain(KIT_CLI);
		expect(e.message).toContain(PYTHON_INSTALL);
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

	test("3d is the CLI's own command, not a repository tool, and options other than --data-dir before it are a usage error", async () => {
		expect(REPOSITORY_TOOLS).not.toContain("3d");
		expect(USAGE).toContain(
			"[--data-dir DIR] 3d list|check|render|continuity|overlap ...",
		);
		lines.length = 0;
		expect(await run(["--json", "3d", "list"], cliIo)).toBe(1);
		expect(lines.join("\n")).toContain("only --data-dir may come before 3d");
	});

	test("./fishcut sends 3d to the CLI, not to the Python tools", () => {
		const wrapper = readFileSync(join(REPO, "fishcut"), "utf8");
		const tools = wrapper.match(/^ {4}([a-z0-9| -]+)\)\n {8}tools "\$@"/m)?.[1];
		expect(tools?.split("|").map((t) => t.trim())).not.toContain("3d");
		const r = root();
		const { env } = fakePython(r, { FAKE_PY_EXIT: "4" });
		// the fake python3 first on PATH: the CLI ran it on the kit (scripts/tools would run under uv)
		const done = Bun.spawnSync([join(REPO, "fishcut"), "3d", "list"], {
			cwd: r,
			env: { ...env, PATH: `${env.PATH}:/usr/bin:/bin` },
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(done.exitCode).toBe(4);
		expect(call(r).argv).toEqual([KIT_CLI, "list"]);
	});
});

/** A python3 of 3.11 or later on PATH, which the real kit needs. */
const python = Bun.which("python3");
const modernPython =
	python !== null &&
	Bun.spawnSync([
		python,
		"-c",
		"import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)",
	]).exitCode === 0;

describe.skipIf(!modernPython)("the real kit", () => {
	const spawn = (argv: string[]) =>
		Bun.spawnSync(argv, {
			cwd: REPO,
			env: { ...process.env },
			stdout: "pipe",
			stderr: "pipe",
		});

	test("3d list --json lists the modules of both backends through the CLI", () => {
		const done = spawn([
			process.execPath,
			join(REPO, "apps/cli/main.ts"),
			"3d",
			"list",
			"--json",
		]);
		expect(done.exitCode).toBe(0);
		const modules = JSON.parse(`${done.stdout}`) as { backend: string }[];
		expect(new Set(modules.map((m) => m.backend))).toEqual(
			new Set(["blender", "toon3d"]),
		);
	});

	test("./fishcut 3d check checks every module, and 3d alone prints the kit's help", () => {
		const check = spawn([join(REPO, "fishcut"), "3d", "check"]);
		expect(check.exitCode).toBe(0);
		expect(`${check.stdout}`).toContain("ok    toon3d:");
		const help = spawn([join(REPO, "fishcut"), "3d"]);
		expect(help.exitCode).toBe(0);
		expect(`${help.stdout}`).toContain("usage: fishcut 3d");
	});
});
