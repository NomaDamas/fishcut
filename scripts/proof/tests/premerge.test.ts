// scripts/premerge.sh (#2546) in a small repository of its own: what it refuses to start on, what each step's result
// does to the exit code, and that a checkout which changed under it gives no result. The steps are stand-ins.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { cleanTemps, REPO_ROOT, sh, tempDir, writeFiles } from "./helpers.ts";

setDefaultTimeout(60_000);
afterAll(cleanTemps);

const GIT = {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@example.com",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@example.com",
};
const E2E = (body: string) =>
	`import { expect, test } from "bun:test";\ntest("stand-in", () => { ${body} });\n`;

/** A repository with an origin, the real premerge.sh and lock, and a stand-in for each step. */
async function repository(files: Record<string, string> = {}) {
	const root = tempDir("premerge.");
	const dir = join(root, "repo");
	const all: Record<string, string> = {
		"scripts/check.sh": "echo static",
		"scripts/proof.sh": 'echo "proof $*"',
		"scripts/test-portable.sh": '[ "$*" = "--changed" ]',
		fishcut: "#!/bin/sh\necho repository",
		"package.json": '{"scripts":{"test":"echo tests"}}',
		"apps/a/test/one.e2e.test.ts": E2E(
			'expect(process.env.FISHCUT_E2E_REQUIRE).toBe("1")',
		),
		"apps/web/test/ui-system-ax.e2e.test.ts": E2E("expect(1).toBe(1)"),
		"apps/desktop/electron/locations.ts":
			"export const locateElectron = () => ({ ok: true });",
		...files,
	};
	for (const [path, text] of Object.entries(all)) {
		mkdirSync(join(dir, dirname(path)), { recursive: true });
		writeFiles(dir, { [path]: text });
	}
	for (const path of [
		"scripts/premerge.sh",
		"scripts/proof/lib/with-heavy-lock.sh",
	]) {
		mkdirSync(join(dir, dirname(path)), { recursive: true });
		copyFileSync(join(REPO_ROOT, path), join(dir, path));
	}
	chmodSync(join(dir, "fishcut"), 0o755);
	// The real keychain is not asked: these tests also run where it cannot be read.
	mkdirSync(join(root, "bin"));
	const keychain = (script: string) => {
		writeFiles(join(root, "bin"), { security: `#!/bin/sh\n${script}\n` });
		chmodSync(join(root, "bin/security"), 0o755);
	};
	keychain("exit 0");
	const git = async (...args: string[]) => {
		const r = await sh(["git", "-C", dir, ...args], GIT);
		expect(r.code, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
		return r.stdout.trim();
	};
	expect(
		(await sh(["git", "init", "-q", "--bare", join(root, "origin")], GIT)).code,
	).toBe(0);
	await git("init", "-q", "-b", "main");
	await git("remote", "add", "origin", join(root, "origin"));
	await git("add", "-A");
	await git("commit", "-qm", "start");
	await git("push", "-q", "origin", "main");
	await git("checkout", "-qb", "work");
	const premergeIn = (folder: string, ...args: string[]) =>
		sh(["bash", join(folder, "scripts/premerge.sh"), ...args], {
			...GIT,
			PATH: `${join(root, "bin")}:${process.env.PATH}`,
			TMPDIR: root,
			FISHCUT_HEAVY_LOCK: join(root, "lock"),
		});
	const premerge = (...args: string[]) => premergeIn(dir, ...args);
	return { root, dir, git, keychain, premerge, premergeIn };
}
/** The result lines without their seconds. */
const lines = (stdout: string) =>
	stdout
		.split("\n")
		.filter((l) => /^(PASS|FAIL|NOTE) /.test(l))
		.map((l) => l.replace(/, \d+s\).*| \(\d+s\)/, ""));

describe("premerge.sh", () => {
	test("runs every step, the speed test before the others, and names the commit", async () => {
		const r = await repository();
		const out = await r.premerge();
		expect(lines(out.stdout), out.stdout + out.stderr).toEqual([
			"PASS ui-speed",
			"PASS static",
			"PASS repository",
			"PASS tests",
			"PASS portable",
			"PASS e2e",
			`PASS premerge for ${await r.git("rev-parse", "HEAD")}`,
		]);
		expect(out.code).toBe(0);
	});

	test("runs the Proof ACs it is given", async () => {
		const r = await repository({
			"scripts/proof.sh": '[ "$*" = "4 AC-9" ]',
		});
		const out = await r.premerge("4", "AC-9");
		expect(lines(out.stdout)).toContain("PASS proof");
		expect(out.code).toBe(0);
	});

	test("a failed step shows its failed lines, the later steps still run, and the exit code is 1", async () => {
		const r = await repository({
			"scripts/check.sh": 'echo "FAIL lint"; exit 1',
			"apps/a/test/one.e2e.test.ts": E2E("expect(1).toBe(2)"),
		});
		const out = await r.premerge();
		expect(lines(out.stdout)).toEqual([
			"PASS ui-speed",
			"FAIL static (exit 1",
			"PASS repository",
			"PASS tests",
			"PASS portable",
			"FAIL e2e (exit 1",
		]);
		expect(out.stdout).toContain("  | FAIL lint");
		expect(out.stdout).toContain("  | (fail) stand-in");
		expect(out.code).toBe(1);
	});

	test("measures the speed again when it is over the limit, three times at most", async () => {
		/** Fails until the given try; the tries are counted beside the repository. */
		const slowUntil = (n: number) =>
			`import { appendFileSync, readFileSync } from "node:fs";\n${E2E(
				`const f = process.env.TMPDIR + "/tries"; appendFileSync(f, "x"); expect(readFileSync(f, "utf8").length).toBeGreaterThanOrEqual(${n})`,
			)}`;
		const path = "apps/web/test/ui-system-ax.e2e.test.ts";
		const noise = await (await repository({ [path]: slowUntil(3) })).premerge();
		expect(lines(noise.stdout)[0]).toBe("PASS ui-speed");
		expect(noise.code).toBe(0);
		const slower = await (
			await repository({ [path]: slowUntil(4) })
		).premerge();
		expect(lines(slower.stdout)[0]).toBe("FAIL ui-speed (exit 1");
		expect(slower.code).toBe(1);
	});

	test("does not start without an Electron in the checkout, and says how to install it", async () => {
		const r = await repository({
			"apps/desktop/electron/locations.ts":
				'export const locateElectron = () => ({ ok: false, reason: "no Electron here", fix: "(the command)" });',
		});
		const out = await r.premerge();
		expect(out.code).toBe(2);
		expect(out.stderr).toContain(
			"premerge: no Electron here; install it: (the command)",
		);
		expect(lines(out.stdout)).toEqual([]);
	});

	test("does not start on uncommitted files, a conflict or an origin/main that is not merged in", async () => {
		const r = await repository();
		writeFiles(r.dir, { "new.txt": "new" });
		const dirty = await r.premerge();
		expect(dirty.code).toBe(2);
		expect(dirty.stderr).toContain("uncommitted files");

		await r.git("add", "-A");
		await r.git("commit", "-qm", "work");
		await r.git("checkout", "-q", "main");
		writeFiles(r.dir, { "new.txt": "other" });
		await r.git("add", "-A");
		await r.git("commit", "-qm", "main moves");
		await r.git("push", "-q", "origin", "main");
		await r.git("checkout", "-q", "work");
		const behind = await r.premerge();
		expect(behind.code).toBe(2);
		expect(behind.stderr).toContain("origin/main is not merged in");

		await sh(["git", "-C", r.dir, "merge", "-q", "main"], GIT);
		const conflict = await r.premerge();
		expect(conflict.code).toBe(2);
		expect(conflict.stderr).toContain("conflicts left: new.txt");
		for (const out of [dirty, behind, conflict])
			expect(lines(out.stdout)).toEqual([]);
	});

	test("does not start where the login keychain cannot be read, and says why", async () => {
		const r = await repository();
		r.keychain(
			'[ "$*" = show-keychain-info ] || exit 0\necho "security: SecKeychainCopySettings <NULL>: User interaction is not allowed." >&2\nexit 36',
		);
		const out = await r.premerge();
		expect(out.code).toBe(2);
		expect(out.stderr).toContain(
			"the login keychain cannot be read (User interaction is not allowed.)",
		);
		expect(lines(out.stdout)).toEqual([]);
	});

	test("says that a change to the app's own files is still to be checked in a packed app", async () => {
		const r = await repository();
		const change = async (path: string) => {
			mkdirSync(join(r.dir, dirname(path)), { recursive: true });
			writeFiles(r.dir, { [path]: "changed" });
			await r.git("add", "-A");
			await r.git("commit", "-qm", path);
			return await r.premerge();
		};
		for (const path of [
			"docs/a.md",
			"apps/server/README.md",
			"apps/server/test/a.ts",
			"packages/core/a.test.ts",
		])
			expect((await change(path)).stdout, path).not.toContain("NOTE");
		const out = await change("packages/core/a.ts");
		expect(out.stdout).toContain("NOTE this change goes into the app");
		expect(lines(out.stdout).at(-1)).toStartWith("PASS premerge for ");
		expect(out.code).toBe(0);
	});

	test("writes the commit that passed where every worktree of the clone finds it, and no failed one", async () => {
		const r = await repository({ "scripts/check.sh": "[ ! -f broken ]" });
		const record = join(r.dir, ".git/premerge-passed");
		const worktree = join(r.root, "worktree");
		await r.git("worktree", "add", "-q", "-b", "other", worktree);
		writeFiles(worktree, { broken: "" });
		await r.git("-C", worktree, "add", "-A");
		await r.git("-C", worktree, "commit", "-qm", "breaks the check");
		expect((await r.premergeIn(worktree)).code).toBe(1);
		expect(existsSync(record)).toBe(false);

		await r.git("-C", worktree, "rm", "-q", "broken");
		await r.git("-C", worktree, "commit", "-qm", "repairs it");
		expect((await r.premergeIn(worktree, "4", "AC-9")).code).toBe(0);
		expect((await r.premerge()).code).toBe(0);
		const passed = readFileSync(record, "utf8").trimEnd().split("\n");
		expect(passed.map((line) => line.replace(/ \S+Z/, " <time>"))).toEqual([
			`${await r.git("-C", worktree, "rev-parse", "HEAD")} <time> 4 AC-9`,
			`${await r.git("rev-parse", "HEAD")} <time>`,
		]);
	});

	test("a commit made while the steps run leaves no result", async () => {
		const r = await repository({
			"scripts/check.sh": "git commit -q --allow-empty -m meanwhile",
		});
		const out = await r.premerge();
		expect(existsSync(join(r.dir, ".git/premerge-passed"))).toBe(false);
		expect(out.stdout).toContain("FAIL checkout changed while the steps ran");
		expect(out.stdout).not.toContain("PASS premerge");
		expect(out.code).toBe(1);
	});
});
