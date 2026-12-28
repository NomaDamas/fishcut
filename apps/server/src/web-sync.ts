// Makes the web bundle a checkout's daemon serves (apps/web/dist) match the daemon's own build, once, at start (#2152).
// Nothing else rebuilds that folder: it is not tracked by git and `bun apps/web/build.ts` ran only by hand, so a checkout
// that moved to a new commit (pull, checkout, another session) restarted a new daemon in front of the old page and the
// page's old-build banner (apps/web/src/shared/lib/build.ts) showed. The daemon reads the identity the build wrote next
// to the bundle (`web-build.json`, WEB_BUILD_FILE), compares it with its own through `buildDifferences`, and when the
// bundle is missing or not its own, runs apps/web/build.ts into a sibling folder with its identity in
// FISHCUT_BUILD_SHA / FISHCUT_BUILD_STAMP (like apps/desktop/stage.ts `webBuildRun`, #2088) and swaps that folder in.
//
// Only a checkout's own default folder is touched. Not touched: a packed app (its program folder has `build.json`; the page
// is built at staging time and the bundle is inside a signed app), a daemon that was given a web folder
// (FISHCUT_WEB_DIR or `DaemonOptions.webDir`, tests), a folder without apps/web/build.ts, and FISHCUT_WEB_SYNC=off (tests
// start daemons from the checkout; see scripts/test-preload.ts). A failed build keeps the old bundle and is logged.
// The page is not a Node module of the server: this file starts the script by its path (dependency direction).
import {
	existsSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { PROGRAM_ROOT, programBuild } from "@fishcut/core/program-root";
import {
	type BuildIdentity,
	buildDifferences,
} from "@fishcut/core/protocol/build";
import { WEB_BUILD_FILE } from "./build.ts";

/** `off` turns the sync off (tests that start a daemon from the checkout leave the checkout's page alone). */
export const WEB_SYNC_ENV = "FISHCUT_WEB_SYNC";

/** The CLI waits 30 s for a starting daemon; a web build takes about a second, so a hung one must not hold the start. */
export const WEB_BUILD_TIMEOUT_MS = 20_000;

/** What `apps/web/build.ts` writes next to the bundle. */
export interface WebBuildRecord extends BuildIdentity {
	readonly built_at?: string;
}

/**
 * The build identity of the bundle in `dir`, or undefined when the folder is not a finished bundle: no index.html, no
 * web-build.json (a bundle from before #2152), or a file that is not two non-empty strings. `buildDifferences` skips a
 * missing field, so a damaged file must not reach it.
 */
export function readWebBuild(dir: string): WebBuildRecord | undefined {
	if (!existsSync(join(dir, "index.html"))) return undefined;
	try {
		const body = JSON.parse(
			readFileSync(join(dir, WEB_BUILD_FILE), "utf8"),
		) as Partial<WebBuildRecord>;
		const { git_sha, source_stamp, built_at } = body;
		if (typeof git_sha !== "string" || git_sha === "") return undefined;
		if (typeof source_stamp !== "string" || source_stamp === "")
			return undefined;
		return {
			git_sha,
			source_stamp,
			...(typeof built_at === "string" ? { built_at } : {}),
		};
	} catch {
		return undefined;
	}
}

/** Whether the bundle in `dir` was built for `identity`. */
export function isWebBundleCurrent(
	dir: string,
	identity: BuildIdentity,
): boolean {
	const built = readWebBuild(dir);
	return built !== undefined && buildDifferences(built, identity).length === 0;
}

export interface WebBuildJob {
	/** `[bun, apps/web/build.ts, --out, <folder>]` */
	readonly cmd: readonly string[];
	readonly cwd: string;
	/** The environment with the daemon's identity in FISHCUT_BUILD_SHA and FISHCUT_BUILD_STAMP. */
	readonly env: NodeJS.ProcessEnv;
	readonly timeoutMs: number;
}

export interface WebBuildResult {
	readonly ok: boolean;
	/** The end of what the build printed, for the log when it failed. */
	readonly output: string;
}

/** Runs the web build as its own process; the daemon waits for it (nothing is served yet). Tests give their own. */
export type WebBuildRunner = (job: WebBuildJob) => WebBuildResult;

export const runWebBuild: WebBuildRunner = (job) => {
	const run = Bun.spawnSync([...job.cmd], {
		cwd: job.cwd,
		env: job.env,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		timeout: job.timeoutMs,
		killSignal: "SIGKILL",
	});
	const output = tail(`${run.stdout.toString()}\n${run.stderr.toString()}`);
	if (run.exitedDueToTimeout)
		return {
			ok: false,
			output: `timed out after ${job.timeoutMs} ms\n${output}`,
		};
	return { ok: run.exitCode === 0, output };
};

function tail(text: string, lines = 20): string {
	return text
		.split("\n")
		.filter((line) => line.trim() !== "")
		.slice(-lines)
		.join("\n");
}

export type WebSyncSkip =
	| "switched_off"
	| "web_dir_given"
	| "packed_app"
	| "no_build_script";

export type WebSyncOutcome =
	| { readonly kind: "skipped"; readonly reason: WebSyncSkip }
	/** The bundle already names the daemon's build (or another daemon just made it so). */
	| { readonly kind: "current" }
	| { readonly kind: "rebuilt"; readonly ms: number }
	/** The old bundle (or none) is still what is served. */
	| { readonly kind: "failed"; readonly error: string };

export interface WebSyncOptions {
	/** The program folder. Default `PROGRAM_ROOT`. */
	readonly root?: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly run?: WebBuildRunner;
	readonly timeoutMs?: number;
}

const DIST = "apps/web/dist";
const BUILD_SCRIPT = "apps/web/build.ts";
/** Folders next to dist: the build goes to `dist.build-<pid>`, the bundle it replaces waits as `dist.old-<pid>-<n>`. */
const LEFTOVER = /^dist\.(?:build|old)-(\d+)(?:-\d+)?$/;

/**
 * Brings `apps/web/dist` to `identity` (the daemon's own build) when this is a checkout's daemon that was not given a
 * web folder. Never throws: any failure is a `failed` outcome and the old bundle stays.
 */
export function syncWebBundle(
	identity: BuildIdentity,
	options: WebSyncOptions = {},
): WebSyncOutcome {
	const root = options.root ?? PROGRAM_ROOT;
	const env = options.env ?? process.env;
	if (env[WEB_SYNC_ENV] === "off")
		return { kind: "skipped", reason: "switched_off" };
	// the same test as `webDir()` (paths.ts): a value, even an empty one, is a folder the caller chose
	if (env.FISHCUT_WEB_DIR !== undefined)
		return { kind: "skipped", reason: "web_dir_given" };
	if (programBuild(root) !== undefined)
		return { kind: "skipped", reason: "packed_app" };
	const script = join(root, BUILD_SCRIPT);
	if (!existsSync(script))
		return { kind: "skipped", reason: "no_build_script" };
	const dist = join(root, DIST);
	try {
		if (isWebBundleCurrent(dist, identity)) return { kind: "current" };
		return rebuild(dist, script, root, identity, env, options);
	} catch (error) {
		return {
			kind: "failed",
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

function rebuild(
	dist: string,
	script: string,
	root: string,
	identity: BuildIdentity,
	env: NodeJS.ProcessEnv,
	options: WebSyncOptions,
): WebSyncOutcome {
	sweepLeftovers(dist);
	const tmp = `${dist}.build-${process.pid}`;
	rmSync(tmp, { recursive: true, force: true });
	const started = Date.now();
	try {
		const done = (options.run ?? runWebBuild)({
			cmd: [process.execPath, script, "--out", tmp],
			cwd: root,
			env: {
				...env,
				FISHCUT_BUILD_SHA: identity.git_sha,
				FISHCUT_BUILD_STAMP: identity.source_stamp,
			},
			timeoutMs: options.timeoutMs ?? WEB_BUILD_TIMEOUT_MS,
		});
		if (!done.ok)
			return { kind: "failed", error: `the web build failed:\n${done.output}` };
		// what a finished build left must be this daemon's bundle, or the page would still show the banner
		if (!isWebBundleCurrent(tmp, identity))
			return {
				kind: "failed",
				error: `the web build left no bundle for this build (${tmp})`,
			};
		return install(tmp, dist, identity)
			? { kind: "rebuilt", ms: Date.now() - started }
			: { kind: "current" };
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

/**
 * Puts `tmp` in place of `dist`. Daemons of one checkout can start together and each builds its own `tmp`, and a rename
 * onto a folder that has files fails, so: move `dist` aside, move `tmp` in, delete the old one. When the second step
 * finds a bundle already there, another daemon finished first: if that one is ours too the work is done (false),
 * otherwise ours goes over it. A few tries, then the failure goes to the caller. A failed step puts the old bundle back.
 */
function install(tmp: string, dist: string, identity: BuildIdentity): boolean {
	for (let attempt = 0; ; attempt++) {
		if (isWebBundleCurrent(dist, identity)) return false;
		const aside = `${dist}.old-${process.pid}-${attempt}`;
		try {
			moveAside(dist, aside);
			try {
				renameSync(tmp, dist);
			} catch (error) {
				restore(aside, dist);
				throw error;
			}
			return true;
		} catch (error) {
			if (attempt >= 3 || !racedWithAnother(error)) throw error;
		} finally {
			rmSync(aside, { recursive: true, force: true });
		}
	}
}

function moveAside(dist: string, aside: string): void {
	try {
		renameSync(dist, aside);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

/** The bundle moved aside goes back when nothing took its place. */
function restore(aside: string, dist: string): void {
	try {
		if (existsSync(aside) && !existsSync(dist)) renameSync(aside, dist);
	} catch {
		// the old bundle is gone either way; the failure that got us here is the one to report
	}
}

function racedWithAnother(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	return code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOENT";
}

/** `dist.build-<pid>` and `dist.old-<pid>-<n>` of a process that is gone (it died between the steps above). */
function sweepLeftovers(dist: string): void {
	const parent = dirname(dist);
	let names: string[];
	try {
		names = readdirSync(parent);
	} catch {
		return;
	}
	for (const name of names) {
		const pid = Number(LEFTOVER.exec(name)?.[1]);
		if (!Number.isInteger(pid) || pid === process.pid || alive(pid)) continue;
		rmSync(join(parent, name), { recursive: true, force: true });
	}
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

/** The one stderr line for what happened at start, or undefined when there is nothing to say. */
export function describeWebSync(
	outcome: WebSyncOutcome,
	identity: BuildIdentity,
): string | undefined {
	switch (outcome.kind) {
		case "rebuilt":
			return `web bundle rebuilt for build ${identity.git_sha.slice(0, 12)} in ${outcome.ms} ms`;
		case "failed":
			return `web bundle not rebuilt, the old one stays (the page shows its old-build banner): ${outcome.error}`;
		default:
			return undefined;
	}
}
