// Guard: evidence and notes go through researchRoot(). A path built from cwd or the repo root plus "research" creates a
// stray research/ folder in a worktree, and researchRoot() then prefers it over the main checkout's shared one.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { PROGRAM_ROOT } from "./program-root.ts";

const SCAN = ["apps", "packages", "scripts/proof"];
const SKIP = new Set(["node_modules", "dist", ".git"]);
const OWNER = "packages/core/research-root.ts";
const BAD =
	/(process\.cwd\(\)|PROGRAM_ROOT|REPO_ROOT)[^\n]*["'`]research[/"'`]/;

function sources(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		if (SKIP.has(name)) return [];
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return sources(path);
		return /\.(ts|tsx|mjs)$/.test(name) ? [path] : [];
	});
}

test("no source joins cwd or the repo root with research/ outside research-root.ts", () => {
	const hits: string[] = [];
	for (const dir of SCAN) {
		for (const file of sources(join(PROGRAM_ROOT, dir))) {
			const rel = relative(PROGRAM_ROOT, file);
			if (rel === OWNER || rel === "packages/core/research-root-guard.test.ts")
				continue;
			readFileSync(file, "utf8")
				.split("\n")
				.forEach((line, i) => {
					if (BAD.test(line)) hits.push(`${rel}:${i + 1}`);
				});
		}
	}
	expect(hits).toEqual([]);
});
