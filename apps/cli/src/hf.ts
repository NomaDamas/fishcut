// `fishcut [--data-dir DIR] hf <args...>` (#2280): the pinned HyperFrames CLI, run the way the provider runs it: the
// binary of the data folder's HyperFrames addon (hyperframesInstall; a checkout's own node_modules after it), its
// environment from hyperframes/runtime.json (telemetry and skill checks off, GEMINI_API_KEY removed) with the pinned
// ffmpeg first on PATH, `snapshot` without --describe, and the caption band of `hf check`
// (packages/core/providers/visual/hyperframes-command.ts). The same command in fishcut.app and a checkout (./fishcut
// sends `hf` here; `capcut insert --hf` renders through hfCall); bun only, no Python. Local: no daemon is started or
// asked. The binary is a node script
// (`#!/usr/bin/env node`), so every subcommand needs node on PATH; fishcut.app does not ship node.
// Everything after `hf` is HyperFrames' own (`--json`, `--help`, `-o` too), so this runs before the CLI parses options.
import { constants } from "node:os";
import { resolve } from "node:path";
import { DATA_DIR_ENV } from "@fishcut/core/data-folder";
import { ffmpegEnv } from "@fishcut/core/ffmpeg";
import {
	HYPERFRAMES_INSTALL_HINT,
	HYPERFRAMES_RUNTIME,
	hfArguments,
	hyperframesInstall,
	hyperframesMissing,
	readRuntime,
	runtimeEnv,
} from "@fishcut/core/providers";
import { CLI, cliCommand, failure } from "./client.ts";

interface HfIo {
	err(text: string): void;
	cwd: string;
}

/**
 * `command` and its arguments when it is the command, with the one CLI option that may come before it (`--data-dir`),
 * and a first `--` taken off. For the local commands whose arguments belong to another program: `hf` (HyperFrames')
 * and `3d` (the 3D kit's, three-d.ts).
 */
export function commandArgv(
	argv: readonly string[],
	command: string,
): { readonly dataDir?: string; readonly args: string[] } | undefined {
	let dataDir: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] as string;
		if (arg === command) {
			const rest = argv.slice(i + 1);
			return {
				...(dataDir !== undefined ? { dataDir } : {}),
				args: rest[0] === "--" ? rest.slice(1) : rest,
			};
		}
		if (arg.startsWith("--data-dir=")) dataDir = arg.slice(11);
		else if (arg === "--data-dir" && i + 1 < argv.length)
			dataDir = argv[++i] as string;
		else return undefined;
	}
	return undefined;
}

/** `hf` and its arguments when it is the command, with the one CLI option that may come before it (`--data-dir`). */
export const hfArgv = (argv: readonly string[]) => commandArgv(argv, "hf");

/** Runs a program with this process's stdin, stdout and stderr; its exit code, or 128 + n when signal n ended it. */
export async function runInherited(
	argv: readonly string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
): Promise<number> {
	const proc = Bun.spawn([...argv], {
		cwd,
		env,
		stdin: "inherit",
		stdout: "inherit",
		stderr: "inherit",
	});
	const code = await proc.exited;
	const signal = proc.signalCode;
	return signal
		? 128 + (constants.signals[signal as keyof typeof constants.signals] ?? 0)
		: code;
}

export interface HfOptions {
	/** The runtime file (default hyperframes/runtime.json); tests name one whose binary is a fake. */
	readonly runtime?: string;
	readonly env?: NodeJS.ProcessEnv;
	/** `--data-dir`: the data folder whose addon to run (relative to cwd); else FISHCUT_DATA_DIR of `env`. */
	readonly dataDir?: string;
}

export interface HfCall {
	/** The pinned binary and what it gets. */
	readonly argv: string[];
	readonly env: NodeJS.ProcessEnv;
	/** A line for stderr about the caption band of `hf check`. */
	readonly note?: string;
}

/**
 * What `hf` runs for HyperFrames' own `args` in folder `cwd`: the binary of the first install that has it, the
 * arguments hfArguments gives it and the runtime file's environment with the pinned ffmpeg first on PATH. Without an
 * install, `addon_missing` with the install command (and `--data-dir` when one was given, or FISHCUT_DATA_DIR set). `hf` itself and
 * `capcut insert --hf` (capcut-edit/insert.ts) run it.
 */
export function hfCall(
	args: readonly string[],
	cwd: string,
	options: HfOptions = {},
): HfCall {
	const base = options.env ?? process.env;
	const dataDir =
		options.dataDir !== undefined ? resolve(cwd, options.dataDir) : undefined;
	const env: NodeJS.ProcessEnv =
		dataDir !== undefined ? { ...base, [DATA_DIR_ENV]: dataDir } : base;
	const runtimeFile = options.runtime ?? HYPERFRAMES_RUNTIME;
	const bin = hyperframesInstall(runtimeFile, ["bin"], undefined, env)?.bin;
	if (!bin) {
		// FISHCUT_DATA_DIR too: `3d render` of toon3d cuts passes its --data-dir to the nested `fishcut hf render` that way
		const named = dataDir ?? env[DATA_DIR_ENV];
		const install = [
			...(named ? ["--data-dir", named] : []),
			"addons",
			"install",
			"hyperframes",
		];
		const reason = (
			hyperframesMissing(runtimeFile, ["bin"], undefined, env) ??
			"the pinned HyperFrames is not installed"
		).replace(HYPERFRAMES_INSTALL_HINT, cliCommand(install).next_command);
		throw failure("addon_missing", reason, { next: install });
	}
	const runtime = readRuntime(runtimeFile);
	const { args: given, note } = hfArguments(args, runtime, cwd);
	return {
		argv: [bin, ...given],
		env: ffmpegEnv(runtimeEnv(runtime, env)),
		...(note ? { note } : {}),
	};
}

export async function runHf(
	argv: readonly string[],
	io: HfIo,
	options: HfOptions = {},
): Promise<number> {
	const hf = hfArgv(argv);
	if (!hf)
		throw failure("usage", `usage: ${CLI} [--data-dir DIR] hf <args...>`);
	if (hf.args.length === 0)
		throw failure(
			"usage",
			`hf runs the pinned HyperFrames CLI: ${CLI} hf <lint|check|snapshot|render|...> [args] (${CLI} hf --help lists them)`,
		);
	const call = hfCall(hf.args, io.cwd, {
		...options,
		...(hf.dataDir !== undefined ? { dataDir: hf.dataDir } : {}),
	});
	if (call.note) io.err(call.note);
	return runInherited(call.argv, io.cwd, call.env);
}
