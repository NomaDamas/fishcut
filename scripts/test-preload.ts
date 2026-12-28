// Preloaded by bunfig.toml for `bun test` runs from the repo root, and imported by the test helpers so a run from any folder gets it: daemons the tests start (directly, through the CLI's
// auto-start, or through the Proof helpers) inherit this env and exit when the test process is gone
// (apps/server/src/parent-watch.ts). Test only: real use never sets it.
// Tests also run the pinned ffmpeg/ffprobe like the daemon does (packages/core/ffmpeg, #1114): the programs they start
// (Python providers, fixtures in shell) get FISHCUT_FFMPEG, FISHCUT_FFPROBE and the build's bin folder first on PATH.
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useFfmpegEnv } from "../packages/core/ffmpeg/index.ts";

/**
 * Pi's folder of a test that names none (#2782): nothing is in it, and it exists only once something writes there. The
 * developer's own holds their sign-ins, keys and settings, so no test may read or change it. A script that a test
 * starts keeps the folder the test gave it.
 */
export const EMPTY_PI_DIR = join(tmpdir(), `fishcut-test-pi.${process.pid}`);
if (!process.env.FISHCUT_EXIT_WITH_PID)
	process.env.PI_CODING_AGENT_DIR = EMPTY_PI_DIR;
// test-cleanup.ts removes it after a test run. A script that takes this file (a Proof check) has no such end, but exits.
process.on("exit", () => rmSync(EMPTY_PI_DIR, { recursive: true, force: true }));
process.env.FISHCUT_EXIT_WITH_PID ??= String(process.pid);
// A test can choose its own output folder after startup. Never inherit the user's render destination.
delete process.env.FISHCUT_OUTPUT_DIR;
// Never inherit the developer's remote mode (#1637, #1812): a daemon a test starts is local unless the test says
// otherwise, and the remote mode it writes to its data folder is the test's own.
for (const name of ["FISHCUT_PUBLIC_URL", "FISHCUT_PORT", "FISHCUT_HOST"])
	delete process.env[name];
// Daemons the tests start do not sync connected channels on their timer (#1674, the first look comes 60 s after start): a test
// that reads a fake service presses the sync itself, so a slow run cannot rotate a fake token or add requests mid-test.
process.env.FISHCUT_CHANNEL_SYNC ??= "off";
// Daemons the tests start from this checkout do not rebuild its web bundle to their own build (#2152, apps/server/src/web-sync.ts): many
// tests fake the daemon's build (FISHCUT_BUILD_SHA), and a fake build must not land in the checkout's apps/web/dist.
process.env.FISHCUT_WEB_SYNC ??= "off";
// Pi asks its own server for newer model lists once a service is connected (#2894). No test may depend on what that server
// says today: one that is about the lists gives its own server.
process.env.PI_OFFLINE ??= "1";
useFfmpegEnv();
