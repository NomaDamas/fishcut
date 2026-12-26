// Preloaded by bunfig.toml for `bun test` runs from the repo root. A test file that keeps one data folder for a whole
// process names it here, and it is removed when the runner is done with it: after the last file of a serial run, after
// each file with --parallel and --isolate. `process.on("exit")` is no place for that: `bun test` never calls it (Bun
// 1.4.5), and a daemon that still runs writes into the folder again. So the folder's daemon is stopped first.
import { afterAll } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { EMPTY_PI_DIR } from "./test-preload.ts";

const folders = new Set<string>();

/** Removes a test's own data folder, and stops the daemon that runs in it, when the test run is done with it. */
export function removeAfterTests(dataDir: string): void {
	folders.add(dataDir);
}

const alive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

/** Stops the daemon whose pid is in the folder's daemon.json and waits until it is gone: it writes until then. */
async function stopDaemonIn(dataDir: string): Promise<void> {
	let pid: unknown;
	try {
		pid = JSON.parse(readFileSync(join(dataDir, "daemon.json"), "utf8")).pid;
	} catch {
		return; // no daemon started here
	}
	if (typeof pid !== "number" || pid <= 1 || !alive(pid)) return;
	process.kill(pid, "SIGTERM");
	for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(50);
	if (alive(pid)) process.kill(pid, "SIGKILL");
}

afterAll(async () => {
	const done = [...folders];
	folders.clear();
	await Promise.all(done.map(stopDaemonIn));
	for (const dir of [...done, EMPTY_PI_DIR])
		rmSync(dir, { recursive: true, force: true });
}, 20_000);
