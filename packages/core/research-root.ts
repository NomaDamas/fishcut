// The research root (docs/glossary.md "research"): the git-ignored folder of local notes and captures. It exists only
// in the main checkout, so a worktree reads it from there. One resolver for the proof AC-14 verdict file and the
// capcut tools' snapshot folder. Node only, not part of the browser bundle.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PROGRAM_ROOT } from "./program-root.ts";

/** The main worktree: the parent of `git rev-parse --git-common-dir`, or undefined when git cannot say. */
export function mainWorktree(repoRoot: string): string | undefined {
	const r = spawnSync("git", ["rev-parse", "--git-common-dir"], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	if (r.status !== 0) return undefined;
	const common = r.stdout.trim();
	return common === "" ? undefined : dirname(resolve(repoRoot, common));
}

/**
 * `<repo root>/research` when it exists, else `<main worktree>/research`. When neither exists the repo root's path is
 * returned, so a missing folder is reported where a person would create it.
 */
export function researchRoot(repoRoot: string = PROGRAM_ROOT): string {
	const own = join(repoRoot, "research");
	if (existsSync(own)) return own;
	const main = mainWorktree(repoRoot);
	if (main !== undefined) {
		const shared = join(main, "research");
		if (existsSync(shared)) return shared;
	}
	return own;
}
