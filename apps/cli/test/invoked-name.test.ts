// The name the CLI was run by (#2248, client.ts CLI_NAME_ENV): its help and next-command hints say `bun apps/cli/main.ts`
// when run that way, the checkout's ./fishcut as it was typed (or `fishcut` when that name on PATH is it), and whatever
// name the launcher passes; the daemon's `bun apps/cli/main.ts` hints are spelled the same way; and the name does not
// reach the programs the CLI starts. The app launcher's side is apps/desktop/test/terminal-command.test.ts. Also: the
// commands ./fishcut sends to the repository tools are the ones the CLI calls repository tools.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { REPOSITORY_TOOLS } from "../src/cli.ts";
import { REPO, tempDir } from "./helpers.ts";

const roots: string[] = [];
afterAll(() => {
	for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const BUN_DIR = dirname(process.execPath);
const WRAPPER = join(REPO, "fishcut");

function run(
	cmd: string[],
	options: { env?: Record<string, string>; cwd?: string } = {},
) {
	const env: Record<string, string> = {
		PATH: `${BUN_DIR}:/usr/bin:/bin`,
		HOME: process.env.HOME ?? "/",
		...options.env,
	};
	const r = Bun.spawnSync(cmd, {
		cwd: options.cwd ?? REPO,
		env,
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		code: r.exitCode,
		out: r.stdout.toString(),
		err: r.stderr.toString(),
	};
}

/** The usage line of the help (`  <name> <command> [options]`). */
const usageLine = (help: string) =>
	help
		.split("\n")
		.find((l) => l.endsWith(" <command> [options]"))
		?.trim();

test("bun apps/cli/main.ts names itself that way; a launcher's name replaces it in the help and in next commands", () => {
	const plain = run(["bun", "apps/cli/main.ts", "--help"]);
	expect(usageLine(plain.out)).toBe("bun apps/cli/main.ts <command> [options]");
	const named = run(["bun", "apps/cli/main.ts", "--help"], {
		env: { FISHCUT_CLI_NAME: "fishcut" },
	});
	expect(usageLine(named.out)).toBe("fishcut <command> [options]");
	const error = run(["bun", "apps/cli/main.ts", "nope", "--json"], {
		env: {
			FISHCUT_CLI_NAME:
				"/Applications/My Apps/fishcut.app/Contents/Resources/fishcut/bin/fishcut",
		},
	});
	expect(JSON.parse(error.out).error).toMatchObject({
		next_command:
			"'/Applications/My Apps/fishcut.app/Contents/Resources/fishcut/bin/fishcut' --help",
		next_argv: [
			"/Applications/My Apps/fishcut.app/Contents/Resources/fishcut/bin/fishcut",
			"--help",
		],
	});
});

test("the checkout's ./fishcut passes the name it was typed by, or fishcut when that name on PATH is this file", () => {
	expect(usageLine(run(["./fishcut", "--help"]).out)).toBe(
		"./fishcut <command> [options]",
	);
	expect(usageLine(run([WRAPPER, "--help"]).out)).toBe(
		`${WRAPPER} <command> [options]`,
	);
	const bins = tempDir("fc-name-bin.");
	roots.push(bins);
	symlinkSync(WRAPPER, join(bins, "fishcut"));
	const viaPath = run(["/bin/sh", "-c", "fishcut --help"], {
		env: { PATH: `${bins}:${BUN_DIR}:/usr/bin:/bin` },
	});
	expect(usageLine(viaPath.out)).toBe("fishcut <command> [options]");
	// `fishcut` on PATH is another program: the path typed stays the name
	const other = tempDir("fc-name-other.");
	roots.push(other);
	mkdirSync(join(other, "bin"));
	symlinkSync("/usr/bin/true", join(other, "bin/fishcut"));
	const typed = run([WRAPPER, "--help"], {
		env: { PATH: `${join(other, "bin")}:${BUN_DIR}:/usr/bin:/bin` },
	});
	expect(usageLine(typed.out)).toBe(`${WRAPPER} <command> [options]`);
});

test("the daemon's next command (bun apps/cli/main.ts ...) is spelled with the name; the name does not reach child programs", () => {
	const probe = `
		const c = await import(${JSON.stringify(join(REPO, "apps/cli/src/client.ts"))});
		const daemon = { code: "x", message: "m", retryable: false, next_command: "bun apps/cli/main.ts stop", next_argv: ["bun", "apps/cli/main.ts", "stop"] };
		const other = { ...daemon, next_command: "open x", next_argv: ["open", "x"] };
		console.log(JSON.stringify([c.asInvoked(daemon).next_command, c.asInvoked(other).next_command, process.env.FISHCUT_CLI_NAME ?? "unset"]));
	`;
	const r = run(["bun", "-e", probe], { env: { FISHCUT_CLI_NAME: "fishcut" } });
	expect(JSON.parse(r.out)).toEqual(["fishcut stop", "open x", "unset"]);
});

test("./fishcut sends to scripts/tools exactly the CLI's repository tools (and library pack|usage)", () => {
	const wrapper = readFileSync(WRAPPER, "utf8");
	const tools = wrapper.match(/^ {4}([a-z0-9| -]+)\)\n {8}tools "\$@"/m)?.[1];
	expect(
		tools
			?.split("|")
			.map((t) => t.trim())
			.sort(),
	).toEqual(REPOSITORY_TOOLS.filter((t) => t !== "ffmpeg").sort());
	expect(wrapper).toContain(
		'    ffmpeg)\n        exec "$root/scripts/tools/fishcut_tools.py" "$@"',
	);
	expect(wrapper).toContain(
		'            install | link | check) ;;\n            *) tools "$@" ;;',
	);
});
