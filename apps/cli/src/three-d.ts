// `fishcut [--data-dir DIR] 3d <list|check|render|continuity|overlap> ...` (#2281): the 3D kit's own command line
// (packages/core/providers/visual/stage3d/kit/cli.py, standard library only), run by python3 from PATH with the pinned
// ffmpeg first on PATH. The daemon's 3D provider runs the same file the same way (blender-kit.ts available(),
// stage3d-cli.ts), so fishcut.app, which carries the kit, and a checkout (./fishcut sends `3d` here) need the same
// programs: Python 3.11 or later for every subcommand (cli.py says so itself on an older one), and for `render` what
// the cuts' backend draws with, which cli.py names with how to install it (blender and uv; node and the HyperFrames
// addon for toon3d). Local: no daemon is started or asked. Everything after `3d` is the kit's own (`--json`, `--help`
// too), so this runs before the CLI parses options.
import { join, resolve } from "node:path";
import { DATA_DIR_ENV } from "@fishcut/core/data-folder";
import { ffmpegEnv } from "@fishcut/core/ffmpeg";
import { STAGE3D_TOOLS_DIR } from "@fishcut/core/providers";
import { CLI, failure } from "./client.ts";
import { commandArgv, runInherited } from "./hf.ts";

/** The kit's command line, in this program folder. */
export const KIT_CLI = join(STAGE3D_TOOLS_DIR, "kit", "cli.py");

/** What to install when there is no python3 on PATH. */
export const PYTHON_INSTALL =
	"install Python 3.11 or later (https://www.python.org/downloads/ or `brew install python`) so that `python3` on PATH runs it";

/** `3d` and the kit's arguments when it is the command, with `--data-dir` before it. */
export const threeDArgv = (argv: readonly string[]) => commandArgv(argv, "3d");

export interface ThreeDOptions {
	readonly env?: NodeJS.ProcessEnv;
	/** `--data-dir`: the data folder (relative to cwd) whose HyperFrames addon a toon3d render uses; else FISHCUT_DATA_DIR of `env`. */
	readonly dataDir?: string;
}

/**
 * What `3d` runs for the kit's `args`: python3 from the PATH of `env` on KIT_CLI (`--help` when there are no
 * arguments), with the pinned ffmpeg first on PATH and FISHCUT_DATA_DIR when `dataDir` is given. Without python3,
 * `python_missing` and what to install.
 */
export function threeDCall(
	args: readonly string[],
	cwd: string,
	options: ThreeDOptions = {},
): { readonly argv: string[]; readonly env: NodeJS.ProcessEnv } {
	const base = options.env ?? process.env;
	const env: NodeJS.ProcessEnv =
		options.dataDir !== undefined
			? { ...base, [DATA_DIR_ENV]: resolve(cwd, options.dataDir) }
			: base;
	const python = Bun.which("python3", { PATH: env.PATH ?? "" });
	if (!python)
		throw failure(
			"python_missing",
			`${CLI} 3d runs the 3D kit (${KIT_CLI}) with python3, and there is no python3 on PATH: ${PYTHON_INSTALL}`,
		);
	return {
		argv: [python, KIT_CLI, ...(args.length > 0 ? args : ["--help"])],
		env: ffmpegEnv(env),
	};
}

export async function run3d(
	argv: readonly string[],
	io: { readonly cwd: string },
	options: ThreeDOptions = {},
): Promise<number> {
	const given = threeDArgv(argv);
	if (!given)
		throw failure(
			"usage",
			`usage: ${CLI} [--data-dir DIR] 3d <list|check|render|continuity|overlap> ...`,
		);
	const call = threeDCall(given.args, io.cwd, {
		...options,
		...(given.dataDir !== undefined ? { dataDir: given.dataDir } : {}),
	});
	return runInherited(call.argv, io.cwd, call.env);
}
