// The build identity of a program folder (#755, #1014): its git sha and a stamp of the daemon's source files. The
// daemon computes it once at start (= the code it loaded), the CLI computes it for its own program folder before it
// attaches to a running daemon, and the web build embeds it. Comparing is packages/core/protocol/build.ts.
// A checkout asks git for the sha; a packed program folder (fishcut.app) has no git and carries the sha it was
// staged from in its build file (packages/core/program-root.ts). The stamp is always computed from the files.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { PROGRAM_ROOT, programBuild } from "@fishcut/core/program-root";
import type { BuildIdentity } from "@fishcut/core/protocol/build";
import {
	isPrivateProductionReference,
	isProductionGuidePath,
	PRODUCTION_GUIDE_PATHS,
	readProductionGuideBytes,
} from "./pi-production-guide.ts";

export {
	isPrivateProductionReference,
	isProductionGuidePath,
	PRODUCTION_GUIDE_PATHS,
	readProductionGuideBytes,
};

/**
 * The file `apps/web/build.ts` writes last into a web bundle: the build identity the page carries plus `built_at`.
 * A checkout's daemon reads it at start to tell whether `apps/web/dist` was built for its own build (web-sync.ts, #2152).
 */
export const WEB_BUILD_FILE = "web-build.json";

/** What the daemon process runs: its own code, the core, and the dependency lock. */
export const STAMP_PATHS = ["apps/server", "packages/core", "bun.lock"];

/** Skip generated folders and test/ trees. Provider python/tests/ trees are staged with the program and counted here. */
const SKIP_DIRS = new Set(["node_modules", "dist", "test", "__pycache__"]);
const skipFile = (name: string) =>
	name.startsWith(".") ||
	name.endsWith(".md") ||
	/\.test\.[cm]?[jt]sx?$/.test(name);

/** Conversation records are not runtime inputs (including their atomic-write files): template-guide records
 *  (#1202) and the dated `prompts/<YYYY-MM-DD>.json` a personal prompt-log hook writes in any folder, the same
 *  files `.gitignore` leaves out. Counting them split one commit's checkout and app stamps (#1812). */
export function isPromptRecord(path: string): boolean {
	return (
		/^packages\/core\/templates\/guides\/(?:[^/]+\/)*prompts\/[^/]+\.json(?:\.tmp)?$/.test(
			path,
		) || /(?:^|\/)prompts\/\d{4}-\d{2}-\d{2}\.json(?:\.tmp)?$/.test(path)
	);
}

export function gitSha(
	root: string = PROGRAM_ROOT,
	env: NodeJS.ProcessEnv = process.env,
): string {
	if (env.FISHCUT_BUILD_SHA) return env.FISHCUT_BUILD_SHA;
	const packed = programBuild(root);
	if (packed) return packed.git_sha;
	const out = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
		cwd: root,
		stdout: "pipe",
		stderr: "ignore",
	});
	return out.exitCode === 0 ? out.stdout.toString().trim() : "unknown";
}

function collect(root: string, path: string, out: string[]): void {
	const rel = relative(root, path);
	if (isPromptRecord(rel) || isPrivateProductionReference(rel)) return;
	let st: ReturnType<typeof statSync>;
	try {
		st = statSync(path);
	} catch {
		return; // a path the checkout does not have (bun.lock in a partial export) adds nothing
	}
	if (st.isFile()) {
		out.push(path);
		return;
	}
	if (st.isDirectory()) collectDirectory(root, path, out);
}

/** Dirents avoid a stat for ordinary files/directories; symlinks still resolve as they did before. */
function collectDirectory(root: string, path: string, out: string[]): void {
	for (const entry of readdirSync(path, { withFileTypes: true })) {
		const name = entry.name;
		if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
		const full = join(path, name);
		const rel = relative(root, full);
		if (isPromptRecord(rel) || isPrivateProductionReference(rel)) continue;
		if (entry.isDirectory()) collectDirectory(root, full, out);
		else if (entry.isFile()) {
			if (!skipFile(name)) out.push(full);
		} else {
			// Dirents identify symlinks and special entries without following them. stat retains the prior
			// follow-symlink behavior and is also a fallback for filesystems with unknown dirent types.
			const child = statSync(full, { throwIfNoEntry: false });
			if (child?.isDirectory()) collectDirectory(root, full, out);
			else if (child?.isFile() && !skipFile(name)) out.push(full);
		}
	}
}

/**
 * sha256 over (relative path, bytes) of runtime files under STAMP_PATHS, first 16 hex. Includes untracked runtime
 * inputs and the public Pi production guides. It excludes template-guide conversation records, other docs and tests.
 * The stamp changes with file content. Touching a file or switching between identical versions has no effect.
 */
export function sourceStamp(
	root: string = PROGRAM_ROOT,
	env: NodeJS.ProcessEnv = process.env,
): string {
	if (env.FISHCUT_BUILD_STAMP) return env.FISHCUT_BUILD_STAMP;
	const files: string[] = [];
	for (const p of STAMP_PATHS) collect(root, join(root, p), files);
	const hash = createHash("sha256");
	const paths = new Set([
		...files.map((f) => relative(root, f)),
		...PRODUCTION_GUIDE_PATHS,
	]);
	for (const file of [...paths].sort()) {
		let content: Buffer;
		if (isProductionGuidePath(file)) {
			try {
				content = readProductionGuideBytes(file, root);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
				throw error;
			}
		} else content = readFileSync(join(root, file));
		hash.update(file);
		hash.update("\0");
		hash.update(content);
		hash.update("\0");
	}
	return hash.digest("hex").slice(0, 16);
}

export function buildIdentity(
	root: string = PROGRAM_ROOT,
	env: NodeJS.ProcessEnv = process.env,
): BuildIdentity {
	return { git_sha: gitSha(root, env), source_stamp: sourceStamp(root, env) };
}
