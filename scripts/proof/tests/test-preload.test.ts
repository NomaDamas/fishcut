// The Pi folder scripts/test-preload.ts gives a test and a script that takes that file (#2782).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OURS = join(tmpdir(), "fishcut-test-pi.");
const PRELOAD = join(import.meta.dir, "../../test-preload.ts");
const theirs = mkdtempSync(join(tmpdir(), "fishcut-their-pi."));
afterAll(() => rmSync(theirs, { recursive: true, force: true }));

/** The Pi folder of a script that takes the preload, writes there and exits. */
function folderOfScript(env: { FISHCUT_EXIT_WITH_PID?: string }): string {
	const { FISHCUT_EXIT_WITH_PID: _, ...rest } = process.env;
	const { stdout, stderr, exitCode } = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`await import(${JSON.stringify(PRELOAD)});
			const dir = process.env.PI_CODING_AGENT_DIR;
			await Bun.write(dir + "/auth.json", "{}");
			console.log(dir);`,
		],
		{ env: { ...rest, PI_CODING_AGENT_DIR: theirs, ...env } },
	);
	expect([exitCode, stderr.toString()]).toEqual([0, ""]);
	return stdout.toString().trim();
}

test("a test that names no Pi folder has one of its own, never the developer's", () => {
	expect(process.env.PI_CODING_AGENT_DIR).toStartWith(OURS);
});

test("a script does not use the developer's folder and leaves none of its own", () => {
	const dir = folderOfScript({});
	expect(dir).toStartWith(OURS);
	expect(existsSync(dir)).toBe(false);
	expect(existsSync(join(theirs, "auth.json"))).toBe(false);
});

test("a script that a test starts keeps the folder the test gave it", () => {
	expect(folderOfScript({ FISHCUT_EXIT_WITH_PID: `${process.pid}` })).toBe(
		theirs,
	);
	expect(existsSync(join(theirs, "auth.json"))).toBe(true);
});
