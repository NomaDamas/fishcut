// Stand-in for the current daemon in the runner tests: /health on a 127.0.0.1 port and on a Unix socket (0600).
// Args: --socket <path> --port <n> --data-dir <dir>. Env switches for the tests:
//   STUB_PID_FILE   write "<pid>[ <child pid>]" here, so a test can check the processes are gone afterwards
//   STUB_NEVER_HEALTHY=1   answer /health with 503 forever
//   STUB_EXIT=<code>       exit at once
//   STUB_SPAWN_CHILD=1     start a long `sleep` child (the runner has to stop the whole tree)
import { chmodSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
	args: Bun.argv.slice(2),
	options: {
		socket: { type: "string" },
		port: { type: "string" },
		"data-dir": { type: "string" },
	},
});
if (process.env.STUB_EXIT) process.exit(Number(process.env.STUB_EXIT));

const pids = [String(process.pid)];
if (process.env.STUB_SPAWN_CHILD === "1") {
	const child = Bun.spawn(["sleep", "300"], {
		stdio: ["ignore", "ignore", "ignore"],
	});
	pids.push(String(child.pid));
}
if (process.env.STUB_PID_FILE)
	writeFileSync(process.env.STUB_PID_FILE, pids.join(" "));

const never = process.env.STUB_NEVER_HEALTHY === "1";
const fetch = (req: Request): Response => {
	const { pathname } = new URL(req.url);
	if (pathname === "/health") {
		return never
			? new Response("starting", { status: 503 })
			: Response.json({
					buildId: "stub-build",
					...(process.env.STUB_REPORT_PROJECTS === "1"
						? { projects: process.env.FISHCUT_PROJECTS_DIR }
						: {}),
				});
	}
	return new Response("not found", { status: 404 });
};

Bun.serve({ hostname: "127.0.0.1", port: Number(values.port), fetch });
if (values.socket) {
	Bun.serve({ unix: values.socket, fetch });
	chmodSync(values.socket, 0o600);
}
