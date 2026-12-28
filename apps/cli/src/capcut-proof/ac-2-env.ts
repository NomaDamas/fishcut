import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Runner } from "./types.ts";

// AC-2 needs the throwaway daemon of scripts/capcut-proof/env-up.sh. The variables come from the caller's environment
// when it loaded env.sh; otherwise from the environment env-up.sh recorded (.capcut-proof/env.state names the run
// folder, whose env.sh is the one place the paths are written). The user's own folders are never used, and a recorded
// environment whose daemon does not answer is refused.

export const ENV_STATE_FILE = ".capcut-proof/env.state";
const USER_FOLDERS = ["/.fishcut", "/Movies/Fishcut"];

export type DaemonEnv =
	| {
			readonly ok: true;
			readonly env: Record<string, string>;
			readonly source: "environment" | "env.state";
	  }
	| { readonly ok: false; readonly problem: string };

/** `KEY='value'` and `export KEY='value'` lines of a shell file written by env-up.sh. */
export function parseShellAssignments(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split("\n")) {
		const m = /^(?:export\s+)?([A-Z][A-Z0-9_]*)='([^']*)'\s*$/.exec(
			line.trim(),
		);
		if (m?.[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2];
	}
	return out;
}

/** The path with `.`, `..`, doubled slashes and symlinks of its existing part resolved, in lower case (APFS ignores case). */
export function normalised(path: string): string {
	let rest = resolve(path);
	const tail: string[] = [];
	while (!existsSync(rest) && dirname(rest) !== rest) {
		tail.unshift(rest.slice(dirname(rest).length + 1));
		rest = dirname(rest);
	}
	let real = rest;
	try {
		real = realpathSync.native(rest);
	} catch {
		// keep the resolved path
	}
	return join(real, ...tail).toLowerCase();
}

/** Whether the path is one of the user's own Fishcut folders or inside one, however it is written. */
export function isUserFolder(
	path: string,
	home: string = process.env.HOME || homedir(),
): boolean {
	const p = normalised(path);
	return [`${home}/.fishcut`, `${home}/Movies/Fishcut`].some((folder) => {
		const f = normalised(folder);
		return p === f || p.startsWith(`${f}/`);
	});
}

function refused(
	env: Readonly<Record<string, string | undefined>>,
): string | undefined {
	for (const key of [
		"FISHCUT_DATA_DIR",
		"FISHCUT_PROJECTS_DIR",
		"FISHCUT_OUTPUT_DIR",
		"FISHCUT_SOCKET",
	]) {
		const value = env[key] ?? "";
		if (value === "") continue;
		if (isUserFolder(value) || USER_FOLDERS.some((f) => value.includes(f)))
			return `refusing the user's Fishcut folder: ${value}`;
	}
	return undefined;
}

const START =
	"run bash scripts/capcut-proof/env-up.sh (it records .capcut-proof/env.state, which the proof reads)";

export async function resolveDaemonEnv(
	root: string,
	env: Readonly<Record<string, string | undefined>>,
	run: Runner,
): Promise<DaemonEnv> {
	let chosen: Record<string, string>;
	let source: "environment" | "env.state";
	if (env.FISHCUT_DATA_DIR && env.FISHCUT_PROJECTS_DIR) {
		chosen = {};
		source = "environment";
		const problem = refused(env);
		if (problem) return { ok: false, problem };
		return { ok: true, env: chosen, source };
	}
	if (env.FISHCUT_DATA_DIR || env.FISHCUT_PROJECTS_DIR)
		return {
			ok: false,
			problem:
				"FISHCUT_DATA_DIR and FISHCUT_PROJECTS_DIR must both be set (or neither: then the proof reads .capcut-proof/env.state)",
		};
	const state = join(root, ENV_STATE_FILE);
	if (!existsSync(state))
		return { ok: false, problem: `no throwaway daemon: ${START}` };
	const recorded = parseShellAssignments(readFileSync(state, "utf8"));
	const runDir = recorded.RUN_DIR;
	const envFile = runDir ? join(runDir, "env.sh") : "";
	if (!runDir || !existsSync(envFile))
		return {
			ok: false,
			problem: `stale ${ENV_STATE_FILE}: its run folder is gone; run bash scripts/capcut-proof/env-down.sh, then env-up.sh`,
		};
	chosen = parseShellAssignments(readFileSync(envFile, "utf8"));
	if (!chosen.FISHCUT_DATA_DIR || !chosen.FISHCUT_PROJECTS_DIR)
		return {
			ok: false,
			problem: `${envFile} has no FISHCUT_DATA_DIR and FISHCUT_PROJECTS_DIR`,
		};
	source = "env.state";
	const problem = refused(chosen);
	if (problem) return { ok: false, problem };
	const health = await run(
		[join(root, "fishcut"), "health", "--json", "--no-start"],
		{
			cwd: root,
			env: chosen,
			timeoutMs: 30_000,
		},
	);
	if (health.code !== 0)
		return {
			ok: false,
			problem: `stale ${ENV_STATE_FILE}: the daemon of ${runDir} is not answering; run bash scripts/capcut-proof/env-down.sh, then env-up.sh`,
		};
	return { ok: true, env: chosen, source };
}
