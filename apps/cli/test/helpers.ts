// Test helpers: a real daemon (apps/server/main.ts) on a temp socket, data folder and free port, and the real CLI
// as a subprocess. Temp folders live under /tmp because a Unix socket path holds at most 104 bytes on macOS.
// leaves the env set for every process this run starts (CLI auto-start, daemons), preload or not
import "../../../scripts/test-preload.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";

export const REPO = resolve(import.meta.dir, "../../..");
export const CLI_MAIN = join(REPO, "apps/cli/main.ts");
export const SERVER_MAIN = join(REPO, "apps/server/main.ts");

export function tempDir(prefix = "fc-cli."): string {
	return mkdtempSync(join("/tmp", prefix));
}

export interface CliResult {
	code: number;
	stdout: string;
	stderr: string;
	// biome-ignore lint/suspicious/noExplicitAny: test reads whatever JSON the CLI printed
	json: any;
}

export async function cli(
	dataDir: string,
	args: string[],
	options: {
		stdin?: string;
		env?: Record<string, string>;
		cwd?: string;
	} = {},
): Promise<CliResult> {
	const proc = Bun.spawn(["bun", CLI_MAIN, "--data-dir", dataDir, ...args], {
		cwd: options.cwd ?? REPO,
		stdin:
			options.stdin !== undefined
				? new TextEncoder().encode(options.stdin)
				: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		// A developer's shell can select a running daemon. Send test calls, including stop, to the fixture.
		env: {
			...process.env,
			FISHCUT_SOCKET: join(dataDir, "daemon.sock"),
			...options.env,
		},
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	let json: unknown;
	try {
		json = JSON.parse(stdout);
	} catch {
		json = undefined;
	}
	return { code, stdout, stderr, json };
}

export interface RunningDaemon {
	dataDir: string;
	/** Per-start token from daemon.json; the port answers 401 without it. */
	token: string;
	socket: string;
	port: number;
	url: string;
	pid: number;
	stop(): Promise<void>;
}

/**
 * Start the daemon the way the CLI would, wait until daemon.json and /health say it is up. `args` are the daemon's
 * own flags after `--data-dir`: the default `--port 0` fixes a free port; pass `[]` to leave the port and the remote
 * mode to the environment and the data folder, as the CLI's auto-start does.
 */
export async function startDaemon(
	root: string,
	env: Record<string, string> = {},
	dataDir = join(root, "data"),
	args: string[] = ["--port", "0"],
): Promise<RunningDaemon> {
	const socket = join(dataDir, "daemon.sock"); // the CLI default for --data-dir
	const proc = Bun.spawn(["bun", SERVER_MAIN, "--data-dir", dataDir, ...args], {
		cwd: REPO,
		stdout: "pipe",
		stderr: "pipe",
		// a new project made without a folder (#1017) lands under the test's root, never the real ~/Movies
		env: {
			...process.env,
			// the daemon leaves with this test run even when it is killed before afterAll (src/parent-watch.ts)
			FISHCUT_EXIT_WITH_PID: String(process.pid),
			FISHCUT_PROJECTS_DIR: join(root, "projects"),
			...env,
		},
	});
	const deadline = Date.now() + 15_000;
	for (;;) {
		try {
			const info = JSON.parse(
				readFileSync(join(dataDir, "daemon.json"), "utf8"),
			);
			const h = await fetch("http://localhost/health", { unix: socket });
			if (h.ok)
				return {
					dataDir,
					socket,
					token: info.token,
					port: info.port,
					url: info.url,
					pid: proc.pid,
					async stop() {
						proc.kill("SIGTERM");
						await proc.exited;
					},
				};
		} catch {}
		if (Date.now() > deadline || proc.exitCode !== null) {
			proc.kill("SIGKILL");
			throw new Error(
				`daemon did not start: ${await new Response(proc.stderr).text()}`,
			);
		}
		await Bun.sleep(50);
	}
}

export function cleanup(dir: string): void {
	rmSync(dir, { recursive: true, force: true });
}

/** A raw HTTP/1.1 request, so a test can send any Host header (fetch sets its own). */
export function rawRequest(
	port: number,
	lines: string[],
): Promise<{ status: number; body: string }> {
	return new Promise((resolvePromise, reject) => {
		const socket = connect(port, "127.0.0.1");
		let data = "";
		socket.on("connect", () => {
			socket.write(`${[...lines, "Connection: close", "", ""].join("\r\n")}`);
		});
		socket.on("data", (chunk) => {
			data += chunk.toString();
		});
		socket.on("end", () => {
			const status = Number(data.split(" ")[1]);
			const body = data.slice(data.indexOf("\r\n\r\n") + 4);
			resolvePromise({ status, body });
		});
		socket.on("error", reject);
	});
}

/** Read server-sent events from a stream until `until` returns true or the time runs out. */
export async function readEvents(
	res: Response,
	until: (events: { event: string; data: unknown }[]) => boolean,
	timeoutMs = 10_000,
): Promise<{ event: string; data: unknown }[]> {
	const reader = (res.body as ReadableStream<Uint8Array>).getReader();
	const decoder = new TextDecoder();
	const events: { event: string; data: unknown }[] = [];
	let buffer = "";
	const timer = setTimeout(() => void reader.cancel(), timeoutMs);
	try {
		while (!until(events)) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			let sep = buffer.indexOf("\n\n");
			while (sep >= 0) {
				const block = buffer.slice(0, sep);
				buffer = buffer.slice(sep + 2);
				sep = buffer.indexOf("\n\n");
				let event = "message";
				let data = "";
				for (const line of block.split("\n")) {
					if (line.startsWith("event: ")) event = line.slice(7);
					else if (line.startsWith("data: ")) data += line.slice(6);
				}
				if (data) events.push({ event, data: JSON.parse(data) });
			}
		}
	} finally {
		clearTimeout(timer);
	}
	return events;
}
