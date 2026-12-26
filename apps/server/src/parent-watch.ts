// Test-only guard: exit with the process that started the daemon. A test run that is killed (timeout, a removed
// worktree) cannot run its afterAll, so a daemon it started would stay for hours with launchd as its parent. When
// FISHCUT_EXIT_WITH_PID names a process, the daemon checks that it is alive every second and shuts down once it is
// gone. Unset (real use) it does nothing. The tests set it to their own pid (bunfig.toml preload, apps/cli/test/helpers.ts).
import { testParentPid } from "@fishcut/core/data-folder";

export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM: it exists but is not ours; only ESRCH means gone
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** Calls `onGone` once when the test's parent process exits. Returns the stop function. */
export function watchParent(
	onGone: () => void,
	env: NodeJS.ProcessEnv = process.env,
	intervalMs = 1000,
	alive: (pid: number) => boolean = isAlive,
): () => void {
	const pid = testParentPid(env);
	if (pid === undefined) return () => {};
	let done = false;
	const timer = setInterval(() => {
		if (done || alive(pid)) return;
		done = true;
		clearInterval(timer);
		onGone();
	}, intervalMs);
	return () => clearInterval(timer);
}
