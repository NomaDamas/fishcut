"use strict";
// What the desktop main runs (main.cjs does the I/O, this file decides; test/program.test.ts).
// fishcut.app carries its own program folder (docs/glossary.md) in Contents/Resources/fishcut: the bun binary, the
// CLI, the daemon, packages/core and the built web app, staged by stage.ts with the checkout's layout. So a Finder
// launch needs no checkout and asks nothing; FISHCUT_REPO points the packed app at a checkout instead (development).
// Model-bound Python (speech, manim, bpy) stays outside the app and runs through uv from the person's PATH. ffmpeg and
// ffprobe are the app's own (<program folder>/ffmpeg, packages/core/ffmpeg) and never come from PATH.
const { existsSync, realpathSync } = require("node:fs");
const { isAbsolute, join, resolve } = require("node:path");

/** The program folder's name under Contents/Resources; package.json `build.extraResources[].to` says the same. */
const PROGRAM_DIR = "fishcut";

/** The terminal command's launcher in the program folder (apps/desktop/terminal/fishcut, put there by stage.ts). */
const TERMINAL_LAUNCHER = "bin/fishcut";

/**
 * Where macOS installs the tools the daemon and the providers run (uv, bun, python3, swift). A Finder launch
 * gets PATH=/usr/bin:/bin:/usr/sbin:/sbin; these go in front of it, Homebrew first like `brew shellenv`. `~` is the home.
 */
const TOOL_DIRS = [
	"/opt/homebrew/bin",
	"/opt/homebrew/sbin",
	"/usr/local/bin",
	"~/.local/bin",
	"~/.bun/bin",
	"~/.cargo/bin",
];

/** A checkout launches stock Electron. Packaged macOS apps already have this artwork in the bundle. */
function checkoutDockIcon(platform, packed, desktopDir) {
	if (platform !== "darwin" || packed) return undefined;
	return join(desktopDir, require("./package.json").build.mac.icon);
}

/** The packed app's program folder. */
function packedRoot(resourcesPath) {
	return join(resourcesPath, PROGRAM_DIR);
}

/** The packed app's terminal command launcher (what the `fishcut` link on the PATH points to). */
function terminalLauncher(resourcesPath) {
	return join(packedRoot(resourcesPath), TERMINAL_LAUNCHER);
}

/** Prepend missing tool directories and keep the first inherited occurrence of each tool directory. */
function toolPath(path, home) {
	const have = String(path ?? "")
		.split(":")
		.filter(Boolean);
	const tools = TOOL_DIRS.map((d) =>
		d.startsWith("~/") ? join(home, d.slice(2)) : d,
	);
	const remaining = new Set(tools);
	const inherited = have.filter(
		(entry) => !tools.includes(entry) || remaining.delete(entry),
	);
	return [...remaining, ...inherited].join(":");
}

/** bun for a checkout run: FISHCUT_BUN, else the per-user install, else `bun` on PATH. */
function checkoutBun(env, home, exists = existsSync) {
	if (env.FISHCUT_BUN) return env.FISHCUT_BUN;
	const own = join(home, ".bun/bin/bun");
	return exists(own) ? own : "bun";
}

/**
 * How to run the CLI: `{bun, main, cwd, env}`, or `{error}` when FISHCUT_REPO is not a checkout.
 *   unpacked (bun apps/desktop/launch.ts): the checkout this file sits in, the person's bun
 *   packed, FISHCUT_REPO set: that checkout, the person's bun (development)
 *   packed: the app's own program folder and its bin/bun
 * Packed runs get TOOL_DIRS on PATH; the daemon the CLI starts inherits that environment.
 */
function cliCommand({
	packed,
	resourcesPath,
	desktopDir,
	env = {},
	home,
	exists = existsSync,
}) {
	if (!packed) {
		const repo = resolve(desktopDir, "../..");
		return {
			bun: checkoutBun(env, home, exists),
			main: join(repo, "apps/cli/main.ts"),
			cwd: repo,
			env,
		};
	}
	const runEnv = { ...env, PATH: toolPath(env.PATH, home) };
	if (env.FISHCUT_REPO) {
		const repo = env.FISHCUT_REPO;
		const main = isAbsolute(repo) ? join(repo, "apps/cli/main.ts") : "";
		if (!main || !exists(main))
			return {
				error: `FISHCUT_REPO=${repo} is not a fishcut checkout (no apps/cli/main.ts)`,
			};
		return {
			bun: checkoutBun(runEnv, home, exists),
			main,
			cwd: resolve(repo),
			env: runEnv,
		};
	}
	const root = packedRoot(resourcesPath);
	return {
		bun: join(root, "bin/bun"),
		main: join(root, "apps/cli/main.ts"),
		cwd: root,
		env: runEnv,
	};
}

/** The export page entry in a packed program folder (apps/server/src/export/render.ts starts the app's Electron with it). */
function exportPage(root) {
	return join(root, "apps/server/src/export/page/main.cjs");
}

function real(path) {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
}

/**
 * The export page to run instead of the window, when the daemon started this packed app as its export renderer
 * (`fishcut --user-data-dir=<tmp> <program folder>/apps/server/src/export/page/main.cjs <job.json>`). Only that one
 * file qualifies as an export page. The isolated skill renderer has its own check below.
 */
function exportPageEntry(argv, root) {
	const page = real(exportPage(root));
	if (!page) return undefined;
	return argv.slice(1).some((arg) => real(arg) === page) ? page : undefined;
}

/** The only other worker entry is Fishcut's sandbox host, never a skill file. */
function skillRendererEntry(argv, root) {
	if (argv.length < 3 || !isAbsolute(argv.at(-1))) return undefined;
	const page = real(join(root, "apps/server/src/skill-renderer/main.cjs"));
	return page && real(argv.at(-2)) === page ? page : undefined;
}

module.exports = {
	checkoutDockIcon,
	PROGRAM_DIR,
	TERMINAL_LAUNCHER,
	TOOL_DIRS,
	cliCommand,
	exportPage,
	exportPageEntry,
	skillRendererEntry,
	packedRoot,
	terminalLauncher,
	toolPath,
};
