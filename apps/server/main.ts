// Daemon entry.
//   bun apps/server/main.ts --data-dir <dir> [--socket <path>] [--host <host>] [--port <n>] [--public-url <origin>]
// The host, port and public URL (remote mode, #1637) come from the flags, then FISHCUT_HOST, FISHCUT_PORT and
// FISHCUT_PUBLIC_URL; what is not given comes from the remote mode the last remote start kept in the data folder, and an
// empty public URL is local mode (src/remote-mode.ts, #1812).
// With FISHCUT_EXIT_WITH_PID=<pid> (tests) it also exits when that process is gone (src/parent-watch.ts).
// A daemon of a checkout rebuilds the page (apps/web/dist) before it opens the port when the page was built for another
// build (src/web-sync.ts, #2152); a packed app, FISHCUT_WEB_DIR and FISHCUT_WEB_SYNC=off (tests) leave the page alone.
// Exits 0 on SIGTERM/SIGINT or POST /api/shutdown (socket only), 3 when another daemon holds the data folder,
// 1 on any other start failure. Prints one `listening ...` line on stdout once both servers are up.
import { parseArgs } from "node:util";
import { AGENT_SHELL_ENV } from "@fishcut/core/agent";
import { DATA_DIR_ENV, defaultDataDir } from "@fishcut/core/data-folder";
import { useFfmpegEnv } from "@fishcut/core/ffmpeg";
import { WorkspaceRunningError } from "@fishcut/core/workspace-lock";
import { Daemon, DaemonRunningError } from "./src/daemon.ts";
import { watchParent } from "./src/parent-watch.ts";
import { readRemoteMode, resolveStartAddress } from "./src/remote-mode.ts";
import { describeWebSync, syncWebBundle } from "./src/web-sync.ts";

const { values } = parseArgs({
	args: Bun.argv.slice(2),
	options: {
		"data-dir": { type: "string" },
		socket: { type: "string" },
		host: { type: "string" },
		port: { type: "string" },
		"public-url": { type: "string" },
	},
});

// Everything the daemon starts (job workers, providers, the export renderer) gets the pinned ffmpeg (#1114).
useFfmpegEnv();
// A daemon started from the agent's shell is a daemon like any other: what it starts is not that shell (#2572).
delete process.env[AGENT_SHELL_ENV];

const dataDir =
	values["data-dir"] ?? process.env[DATA_DIR_ENV] ?? defaultDataDir();
// File-based helpers and child workers use the same selected workspace as the daemon.
process.env[DATA_DIR_ENV] = dataDir;
const address = resolveStartAddress(
	{
		host: values.host ?? process.env.FISHCUT_HOST,
		port: values.port ?? process.env.FISHCUT_PORT,
		publicUrl: values["public-url"] ?? process.env.FISHCUT_PUBLIC_URL,
	},
	readRemoteMode(dataDir),
);
let daemon: Daemon;
try {
	daemon = Daemon.launch({
		dataDir,
		...(values.socket ? { socket: values.socket } : {}),
		host: address.host,
		port: address.port,
		publicUrl: address.publicUrl,
		// a checkout's page is made for this daemon's build before the port opens (#2152); the log goes to stderr
		syncWeb: (identity) => {
			const line = describeWebSync(syncWebBundle(identity), identity);
			if (line) console.error(line);
		},
	});
} catch (error) {
	if (
		error instanceof DaemonRunningError ||
		error instanceof WorkspaceRunningError
	) {
		console.error(error.message);
		process.exit(3);
	}
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}

console.log(
	`listening ${daemon.url} socket ${daemon.socketPath} build ${daemon.buildId}`,
);
if (daemon.publicUrl)
	console.log(
		`remote mode${address.inherited ? " kept from the last start (remote.json)" : ""}: ${daemon.publicUrl} port ${daemon.port}`,
	);

const shutdown = () => {
	void daemon.stop().then(() => process.exit(0));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
// Test runs only (FISHCUT_EXIT_WITH_PID): leave with the test process even if it was killed.
watchParent(shutdown);
