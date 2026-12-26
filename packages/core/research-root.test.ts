import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mainWorktree, researchRoot } from "./research-root.ts";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "research-root-")));

test("the repo's own research folder wins", () => {
	const repo = tmp();
	mkdirSync(join(repo, "research"));
	expect(researchRoot(repo)).toBe(join(repo, "research"));
});

// f9a23dc3e: a linked checkout may have its own research, share the main checkout's, or have neither.
test("each linked worktree resolves its own research folder before shared evidence", () => {
	const sandbox = tmp();
	try {
		const main = join(sandbox, "main");
		mkdirSync(main);
		const git = (...args: string[]) =>
			expect(Bun.spawnSync(["git", ...args], { cwd: main }).exitCode).toBe(0);
		git("init", "-q");
		git(
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"fixture",
		);
		for (const shared of [false, true]) {
			if (shared) mkdirSync(join(main, "research"));
			for (const local of [false, true]) {
				const checkout = join(sandbox, `linked worktree ${shared}-${local}`);
				git("worktree", "add", "-q", "--detach", checkout);
				if (local) mkdirSync(join(checkout, "research"));
				expect(mainWorktree(checkout)).toBe(main);
				expect(researchRoot(checkout)).toBe(
					join(shared && !local ? main : checkout, "research"),
				);
			}
		}
	} finally {
		rmSync(sandbox, { recursive: true, force: true });
	}
});

test("no research folder anywhere: the repo's own path is reported", () => {
	const repo = tmp();
	expect(researchRoot(repo)).toBe(join(repo, "research"));
});
