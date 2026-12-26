// The daemon an e2e run talks to.
//   Inside the Proof runner a check tagged `# proof: daemon` gets FISHCUT_DAEMON_URL and friends; `startDaemon`
//   then attaches to that daemon and never stops it.
//   Standalone it starts one through lib/daemon.sh (the runner's own helper, via daemon-session.sh) on a Unix
//   socket and a free 127.0.0.1 port in a temp folder, and stops it again.
// With no `cmd` and no FISHCUT_DAEMON_CMD the helper starts the real daemon, apps/server/main.ts. The sample daemon
// (sample/daemon.ts) stays as the stand-in the harness's own tests drive.
import "../../test-preload.ts"; // the daemons this helper (or a CLI it runs) starts exit with this process
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { E2E_DIR, REPO_ROOT } from "./tools.ts";

export interface DaemonSession {
	url: string;
	socket: string;
	port: number;
	/** The body `GET /health` returned (the build id). */
	health: string;
	/** Per-start token of the real daemon (from <data>/daemon.json), "" for daemons without one. `json()` sends it. */
	token: string;
	/** The address a browser window opens first. The real daemon hands out `/launch?key=...` on its socket, the
	 *  same address while it runs (each visit sets a new window session cookie and redirects to `/`); the token
	 *  never appears in a URL. Daemons without a token answer their plain url. */
	launchUrl(): Promise<string>;
	/** True when this call started the daemon, so `stop` really stops it. */
	owned: boolean;
	/** Request against the 127.0.0.1 port; throws on a non-2xx answer. */
	json(path: string, init?: RequestInit): Promise<unknown>;
	/** The same over the Unix socket, the way the CLI reaches the daemon. */
	socketJson(path: string, init?: RequestInit): Promise<unknown>;
	/** The last lines of the daemon's own log (empty when attached). */
	logTail(lines?: number): string;
	stop(): Promise<void>;
}

export interface StartOptions {
	/** Start command; `{socket}`, `{port}`, `{data}` are replaced. Default: FISHCUT_DAEMON_CMD, then the helper's. */
	cmd?: string;
	/** Extra environment for the daemon process. */
	env?: Record<string, string>;
	/** Seconds to wait for /health. Default: FISHCUT_DAEMON_HEALTH_TIMEOUT, then 30. */
	healthTimeoutSec?: number;
	/** Use the runner's daemon when FISHCUT_DAEMON_URL is set. Default true. */
	attach?: boolean;
}

/** The runner keeps the temp base short for the 104 byte Unix socket limit; so do we. */
function shortTmpBase(): string {
	const base = tmpdir().replace(/\/$/, "");
	return base.length > 64 ? "/tmp" : base;
}

async function request(
	url: string,
	init: RequestInit & { unix?: string },
): Promise<unknown> {
	const res = await fetch(url, init);
	const text = await res.text();
	if (!res.ok)
		throw new Error(
			`${init.method ?? "GET"} ${url} answered ${res.status}: ${text.slice(0, 200)}`,
		);
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/** Add `Authorization: Bearer <token>` unless the caller set its own header (or there is no token). */
function withToken(init: RequestInit, token: string): RequestInit {
	if (!token) return init;
	const headers = new Headers(init.headers);
	if (!headers.has("authorization"))
		headers.set("authorization", `Bearer ${token}`);
	return { ...init, headers };
}

function session(parts: {
	url: string;
	socket: string;
	port: number;
	health: string;
	token: string;
	owned: boolean;
	logFile: string | null;
	stop: () => Promise<void>;
}): DaemonSession {
	return {
		url: parts.url,
		socket: parts.socket,
		port: parts.port,
		health: parts.health,
		token: parts.token,
		async launchUrl() {
			if (!parts.token) return parts.url;
			const r = (await request("http://localhost/api/launch-url", {
				unix: parts.socket,
			})) as { url?: string };
			if (typeof r.url !== "string")
				throw new Error("the daemon socket gave no launch url");
			return r.url;
		},
		owned: parts.owned,
		json: (path, init) =>
			request(`${parts.url}${path}`, withToken(init ?? {}, parts.token)),
		socketJson: (path, init) =>
			request(`http://localhost${path}`, { ...init, unix: parts.socket }),
		logTail(lines = 20) {
			if (!parts.logFile) return "";
			try {
				return readFileSync(parts.logFile, "utf8")
					.trim()
					.split("\n")
					.slice(-lines)
					.join("\n");
			} catch {
				return "";
			}
		},
		stop: parts.stop,
	};
}

export async function startDaemon(
	options: StartOptions = {},
): Promise<DaemonSession> {
	const env = process.env;
	if (options.attach !== false && env.FISHCUT_DAEMON_URL) {
		return session({
			url: env.FISHCUT_DAEMON_URL,
			socket: env.FISHCUT_DAEMON_SOCKET ?? "",
			port: Number(
				env.FISHCUT_DAEMON_PORT ?? new URL(env.FISHCUT_DAEMON_URL).port,
			),
			health: env.FISHCUT_DAEMON_HEALTH ?? "",
			token: env.FISHCUT_DAEMON_TOKEN ?? "",
			owned: false,
			logFile: null,
			stop: async () => {},
		});
	}

	const tmp = mkdtempSync(join(shortTmpBase(), "current-e2e."));
	const timeout = String(
		options.healthTimeoutSec ?? env.FISHCUT_DAEMON_HEALTH_TIMEOUT ?? 30,
	);
	const childEnv: NodeJS.ProcessEnv = {
		...env,
		// the daemon the helper starts leaves with this process even when it is killed first (apps/server/src/parent-watch.ts)
		FISHCUT_EXIT_WITH_PID: String(process.pid),
		...options.env,
		FISHCUT_PROOF_ROOT: REPO_ROOT,
		FISHCUT_PROOF_LIB: join(REPO_ROOT, "scripts/proof/lib"),
		FISHCUT_PROOF_TMP: tmp,
		FISHCUT_DAEMON_HEALTH_TIMEOUT: timeout,
	};
	if (options.cmd) childEnv.FISHCUT_DAEMON_CMD = options.cmd;
	// lib/daemon.sh ignores an inherited FISHCUT_PROJECTS_DIR (#1129); a folder this test names is its choice (#1149)
	const projects = options.env?.FISHCUT_PROJECTS_DIR;
	if (projects) childEnv.FISHCUT_DAEMON_PROJECTS_DIR = projects;
	else delete childEnv.FISHCUT_DAEMON_PROJECTS_DIR;

	const driver: ChildProcess = spawn(
		"bash",
		[join(E2E_DIR, "daemon-session.sh")],
		{
			cwd: REPO_ROOT,
			env: childEnv,
			stdio: ["pipe", "pipe", "pipe"],
		},
	);
	let stderr = "";
	driver.stderr?.on("data", (chunk) => {
		stderr += String(chunk);
	});
	const exited = new Promise<number | null>((resolve) => {
		driver.once("exit", (code) => resolve(code));
	});
	const cleanTmp = () => rmSync(tmp, { recursive: true, force: true });

	const stop = async () => {
		driver.stdin?.end();
		const timer = setTimeout(() => driver.kill("SIGKILL"), 15_000);
		await exited;
		clearTimeout(timer);
		cleanTmp();
	};

	const ready = await new Promise<string>((resolve, reject) => {
		const lines = createInterface({
			input: driver.stdout as NodeJS.ReadableStream,
		});
		const limit = setTimeout(
			() =>
				reject(new Error(`daemon helper gave no answer in ${timeout}s+10s`)),
			(Number(timeout) + 10) * 1000,
		);
		lines.on("line", (line) => {
			if (line.startsWith("READY ") || line.startsWith("ERROR ")) {
				clearTimeout(limit);
				resolve(line);
			}
		});
		void exited.then((code) => {
			clearTimeout(limit);
			reject(
				new Error(
					`daemon helper exited (${code}) before answering: ${stderr.trim()}`,
				),
			);
		});
	}).catch(async (error: Error) => {
		await stop();
		throw error;
	});

	if (ready.startsWith("ERROR ")) {
		await stop();
		throw new Error(`daemon did not start: ${ready.slice(6)}`);
	}
	const [, url, socket, port, healthB64, token] = ready.split(" ");
	return session({
		url: url ?? "",
		socket: socket ?? "",
		port: Number(port),
		health: Buffer.from(healthB64 ?? "", "base64").toString("utf8"),
		token: token && token !== "-" ? token : "",
		owned: true,
		logFile: join(tmp, "daemon/daemon.log"),
		stop,
	});
}
