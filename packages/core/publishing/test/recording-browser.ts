// A stand-in for the person's default browser in tests (#947 row 58). Over the port the daemon opens a sign-in address
// itself (FISHCUT_BROWSER, apps/server/src/open-in-browser.ts) and never answers with it; this program only writes each
// address it is given to a file, so a test can play the person's browser with exactly what the daemon opened.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface RecordingBrowser {
	/** Put this in the daemon's FISHCUT_BROWSER. */
	readonly program: string;
	/** Every address opened so far, oldest first. */
	opened(): string[];
	/** The next address opened after `count` (waits up to `timeoutMs`). */
	next(count: number, timeoutMs?: number): Promise<string>;
}

export function recordingBrowser(dir: string): RecordingBrowser {
	const log = join(dir, "opened.txt");
	const program = join(dir, "record-browser.sh");
	writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${log}'\n`);
	chmodSync(program, 0o755);
	const opened = () =>
		existsSync(log)
			? readFileSync(log, "utf8").split("\n").filter(Boolean)
			: [];
	return {
		program,
		opened,
		async next(count, timeoutMs = 10_000) {
			const deadline = Date.now() + timeoutMs;
			for (;;) {
				const all = opened();
				if (all.length > count) return all[count] as string;
				if (Date.now() > deadline)
					throw new Error("the daemon opened no sign-in address");
				await Bun.sleep(25);
			}
		},
	};
}
