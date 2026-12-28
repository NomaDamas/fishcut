// The daemon workspace root. Node only, not part of the browser bundle.
import { homedir } from "node:os";
import { join } from "node:path";

export const DATA_DIR_ENV = "FISHCUT_DATA_DIR";
export const SOCKET_ENV = "FISHCUT_SOCKET";

/** A test launcher can tie an isolated daemon to its own process lifetime. */
export function testParentPid(
	env: Record<string, string | undefined>,
): number | undefined {
	const pid = Number(env.FISHCUT_EXIT_WITH_PID);
	return Number.isInteger(pid) && pid > 1 ? pid : undefined;
}

/** The canonical workspace root: ~/.fishcut. */
export function defaultDataDir(home: string = homedir()): string {
	return join(home, ".fishcut");
}

/** The daemon and the offline workspace adoption command use the same local publishing state. */
export const publishingDir = (dataDir: string): string =>
	join(dataDir, "publishing");
