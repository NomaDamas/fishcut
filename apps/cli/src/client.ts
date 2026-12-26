// How the CLI reaches the daemon: HTTP over the daemon's Unix socket. When nothing answers it starts the daemon
// (apps/server/main.ts) in the background, guarded by a start lock in the data folder so two CLIs started at
// the same moment start one daemon; the loser of the lock waits for the winner's daemon.
// A daemon whose build differs from this program folder's (#1014: git sha or source stamp differ) is restarted when
// it runs from this same program folder and is idle, under the same lock; when it is busy it keeps running and the
// CLI prints one warning line. A daemon that runs from another program folder (another checkout, the app) is never
// restarted, idle or not: the CLI only warns (#1812).
import { spawn } from "node:child_process";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { AGENT_SHELL_ENV, AGENT_SHELL_HEADER } from "@fishcut/core/agent";
import {
	DATA_DIR_ENV,
	defaultDataDir,
	SOCKET_ENV,
} from "@fishcut/core/data-folder";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import {
	CLI_ARGV,
	type ErrorBody,
	errorBody,
	shellQuote,
} from "@fishcut/core/protocol";
import {
	activityOf,
	type BuildDifference,
	type BuildIdentity,
	buildDifferences,
	type DaemonActivity,
	describeActivity,
	hasWork,
	isIdle,
	short,
} from "@fishcut/core/protocol/build";
import { asFailure } from "@fishcut/core/protocol/failure";
import { buildIdentity } from "../../server/src/build.ts";

/** The daemon entry in this CLI's program folder (a checkout, or fishcut.app's Contents/Resources/fishcut). */
export const SERVER_MAIN = join(PROGRAM_ROOT, "apps/server/main.ts");

/**
 * The name this CLI was run by (#2248), for its help and its next-command hints. fishcut.app's terminal command
 * (apps/desktop/terminal/fishcut) and the checkout's ./fishcut set it: `fishcut` when that name on PATH runs the same
 * launcher, else the path they were run by. `bun apps/cli/main.ts` sets none and is spelled CLI_ARGV. Read once and
 * taken out of the environment, so the daemon and every program this CLI starts never take the name for theirs.
 */
export const CLI_NAME_ENV = "FISHCUT_CLI_NAME";
const invokedName = process.env[CLI_NAME_ENV]?.trim();
delete process.env[CLI_NAME_ENV];
/** The program words of this CLI: the launcher's name, else `bun apps/cli/main.ts`. */
export const CLI_INVOKED: readonly string[] = invokedName
	? [invokedName]
	: CLI_ARGV;
export const CLI = CLI_INVOKED.map(shellQuote).join(" ");

/** next_command and next_argv for CLI arguments, spelled with the name this CLI was run by. */
export function cliCommand(args: readonly string[]): {
	next_command: string;
	next_argv: readonly string[];
} {
	const argv = [...CLI_INVOKED, ...args];
	return { next_command: argv.map(shellQuote).join(" "), next_argv: argv };
}

/**
 * An error body with its next command spelled by cliCommand. The daemon (shared by the app and every checkout, so it
 * cannot know who asks) and errorBody spell it `bun apps/cli/main.ts ...` (CLI_ARGV); other commands, and every body
 * when no launcher named this CLI, are left exactly as they came.
 */
export function asInvoked(e: ErrorBody): ErrorBody {
	const argv = e.next_argv;
	if (!invokedName || !argv || !CLI_ARGV.every((w, i) => argv[i] === w))
		return e;
	return { ...e, ...cliCommand(argv.slice(CLI_ARGV.length)) };
}

export type CliError = ErrorBody;

export class CliFailure extends Error {
	constructor(readonly error: CliError) {
		super(error.message);
	}
}

export function failure(
	code: string,
	message: string,
	options: {
		retryable?: boolean;
		/** CLI arguments of the next command; quoted into next_command, kept as next_argv. */
		next?: readonly string[];
		details?: unknown;
	} = {},
): CliFailure {
	return new CliFailure(asInvoked(errorBody(code, message, options)));
}

/** A failure of a `capcut` command: the next step is `capcut --help`. */
export const capcutFailure = (
	code: string,
	message: string,
	options: Parameters<typeof failure>[2] = {},
): CliFailure =>
	failure(code, message, { next: ["capcut", "--help"], ...options });

/** A usage error of a `capcut` command. */
export function capcutUsage(message: string): never {
	throw capcutFailure("usage", message);
}

/** The parts of a job record a failure is read from. `failure` is absent from a daemon older than #2222. */
export interface EndedJob {
	readonly id?: string;
	readonly type?: string;
	readonly status: string;
	readonly error?: unknown;
	readonly failure?: unknown;
}

/**
 * A job that did not end `done`, as a CLI failure: the caller's stable `code`, the job's own sentence, whether a retry
 * can help, and in `details` the job's parts with the code the job itself gave (`failure_code`).
 */
export function jobFailure(
	code: string,
	job: EndedJob,
	message: string,
	options: { readonly next?: readonly string[] } = {},
): CliFailure {
	const why = asFailure(job.failure);
	return failure(code, message, {
		retryable: why?.retryable ?? false,
		...options,
		details: {
			job_status: job.status,
			...(job.id ? { job_id: job.id } : {}),
			...(job.type ? { job_type: job.type } : {}),
			...(why ? { failure_code: why.code } : {}),
			...(isRecord(why?.details) ? why.details : {}),
		},
	});
}

/** What a job said when it failed, as one sentence; a job that said nothing is not given a cause. */
export const jobSaid = (job: EndedJob): string =>
	typeof job.error === "string" && job.error
		? job.error
		: (asFailure(job.error)?.message ??
			`the job ended ${job.status} and gave no reason`);

export interface Endpoint {
	readonly dataDir: string;
	readonly socket: string;
}

export function defaultEndpoint(opts: {
	dataDir?: string;
	socket?: string;
}): Endpoint {
	const dataDir = resolve(
		opts.dataDir ?? process.env[DATA_DIR_ENV] ?? defaultDataDir(),
	);
	const socket = resolve(
		opts.socket ?? process.env[SOCKET_ENV] ?? join(dataDir, "daemon.sock"),
	);
	return { dataDir, socket };
}

export type Health = { readonly [key: string]: unknown };

/** `FISHCUT_KEEP_DAEMON=1` (or `--keep-daemon`): never restart a daemon of a different build, only warn. */
export const KEEP_DAEMON_ENV = "FISHCUT_KEEP_DAEMON";

/** A daemon found running a build that differs from this program folder's (#1014). Named `stale` in the CLI output. */
export interface StaleDaemon {
	readonly build_id: string;
	readonly pid: number;
	readonly differences: readonly BuildDifference[];
	/** null: a daemon from before #1014 does not say. */
	readonly activity: DaemonActivity | null;
	/** The program folder the daemon runs from; null: a daemon from before #1812 does not say. */
	readonly program_root: string | null;
	/** Only its work keeps it (`overWindows`): the same call after that work ends restarts it (#2509). */
	readonly waiting?: true;
}

export interface Ensured {
	readonly health: Health;
	readonly started: boolean;
	/** The different-build daemon this call stopped before it started the one in `health`. */
	readonly restarted?: StaleDaemon;
	/** The different-build daemon `health` is, left running (busy, another program folder, opt-out, --no-start). */
	readonly stale?: StaleDaemon;
}

export interface EnsureOptions {
	readonly start: boolean;
	readonly timeoutMs?: number;
	/** Leave a daemon of a different build running (default: `FISHCUT_KEEP_DAEMON=1`). */
	readonly keep?: boolean;
	/**
	 * Restart a daemon of a different build of this program folder although windows are open on it; its work still keeps
	 * it (`hasWork`). fishcut.app asks for this and connects its own windows to the new daemon (#2509).
	 */
	readonly overWindows?: boolean;
	/** One human line about a restart or a different-build daemon left running (the CLI's stderr). */
	readonly notice?: (line: string) => void;
}

export type Answer =
	| { ok: true; [key: string]: unknown }
	| { ok: false; error: CliError };

const isRecord = (value: unknown): value is { [key: string]: unknown } =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isErrorBody = (value: unknown): value is ErrorBody => {
	if (!isRecord(value)) return false;
	return (
		typeof value.code === "string" &&
		typeof value.message === "string" &&
		typeof value.retryable === "boolean" &&
		(value.next_command === null || typeof value.next_command === "string") &&
		(value.next_argv === null || Array.isArray(value.next_argv))
	);
};

function parseAnswer(text: string, status: number, path: string): Answer {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw failure(
			"bad_answer",
			`daemon answered ${status} with something that is not JSON`,
			{ retryable: status >= 500 },
		);
	}
	if (!isRecord(value))
		throw failure(
			"bad_answer",
			`daemon answered ${status} with an invalid response`,
			{
				retryable: status >= 500,
			},
		);
	if (value.ok === false) {
		if (isErrorBody(value.error))
			return { ok: false, error: asInvoked(value.error) };
		throw failure(
			"bad_answer",
			`daemon answered ${status} with an invalid error response`,
			{ retryable: status >= 500 },
		);
	}
	if (!statusOk(status))
		return {
			ok: false,
			error: errorBody(
				"daemon_http_error",
				`daemon answered ${status} for ${path}`,
				{ retryable: status >= 500 },
			),
		};
	return { ok: true, ...value };
}

const statusOk = (status: number): boolean => status >= 200 && status < 300;

/** Unwrap a daemon answer or throw its error. */
export function expectOk(answer: Answer): { [key: string]: unknown } {
	if (!answer.ok) throw new CliFailure(answer.error);
	return answer;
}

/** A job's record; with `wait`, long-polls in 5 s steps (short requests survive idle timeouts) until it ends. */
export async function jobStatus(
	client: DaemonClient,
	id: string,
	wait: boolean,
): Promise<{ [key: string]: unknown }> {
	const path = `/api/jobs/${encodeURIComponent(id)}`;
	for (;;) {
		const a = await client.requestOk("GET", wait ? `${path}?wait=5` : path);
		const status = (a.job as { status: string }).status;
		if (
			!wait ||
			status === "done" ||
			status === "failed" ||
			status === "canceled"
		)
			return a;
	}
}

/** Tells the daemon that the chat's agent ran this CLI in its shell: paid jobs and uploads are refused there (#2572). */
const agentShellHeader = (): Record<string, string> =>
	process.env[AGENT_SHELL_ENV] ? { [AGENT_SHELL_HEADER]: "1" } : {};

export class DaemonClient {
	#identity: BuildIdentity | undefined;

	constructor(
		readonly endpoint: Endpoint,
		/** This program folder's build; computed on first use, only when a daemon answers. */
		readonly identity: () => BuildIdentity = () => buildIdentity(),
		/** The program folder this client runs from; a daemon of another one is never restarted (#1812). */
		readonly programRoot: () => string = () => PROGRAM_ROOT,
	) {}

	#local(): BuildIdentity {
		this.#identity ??= this.identity();
		return this.#identity;
	}

	/** How a running daemon's build differs from this checkout's; empty = same code. */
	differences(health: Health): BuildDifference[] {
		return buildDifferences(health, this.#local());
	}

	/** Send a file's bytes as the request body (the import route); answers like `request`. */
	async upload(path: string, file: string): Promise<Answer> {
		try {
			if (!statSync(file).isFile()) throw new Error("not a regular file");
		} catch (error) {
			throw failure(
				"upload_file_unreadable",
				`cannot read upload file ${file}: ${error instanceof Error ? error.message : String(error)}`,
				{ next: ["--help"] },
			);
		}
		let res: Response;
		try {
			res = await fetch(`http://localhost${path}`, {
				method: "POST",
				unix: this.endpoint.socket,
				body: Bun.file(file),
				headers: {
					"content-type": "application/octet-stream",
					...agentShellHeader(),
				},
			});
		} catch (error) {
			throw failure(
				"daemon_unavailable",
				`no daemon answers on ${this.endpoint.socket}: ${(error as Error).message}`,
				{ retryable: true, next: ["health"] },
			);
		}
		const text = await res.text();
		return parseAnswer(text, res.status, path);
	}

	/** Request JSON and propagate a refused answer with the daemon's original error. */
	async requestOk(method: string, path: string, body?: unknown) {
		return expectOk(await this.request(method, path, body));
	}

	/** One request; daemon errors come back as `{ok: false, error}`, transport errors throw CliFailure. */
	async request(method: string, path: string, body?: unknown): Promise<Answer> {
		let encoded: string | undefined;
		if (body !== undefined) {
			try {
				encoded = JSON.stringify(body);
			} catch (error) {
				throw failure(
					"invalid_request",
					`request body cannot be serialized: ${error instanceof Error ? error.message : String(error)}`,
					{ next: ["--help"] },
				);
			}
		}
		let res: Response;
		try {
			res = await fetch(`http://localhost${path}`, {
				method,
				unix: this.endpoint.socket,
				headers: {
					...(encoded !== undefined
						? { "content-type": "application/json" }
						: {}),
					...agentShellHeader(),
				},
				...(encoded !== undefined ? { body: encoded } : {}),
			});
		} catch (error) {
			throw failure(
				"daemon_unavailable",
				`no daemon answers on ${this.endpoint.socket}: ${(error as Error).message}`,
				{ retryable: true, next: ["health"] },
			);
		}
		const text = await res.text();
		const value = parseAnswer(text, res.status, path);
		if (path === "/health" && value.ok) return { ...value, ok: true };
		return value;
	}

	async health(): Promise<Health | undefined> {
		try {
			const a = await this.request("GET", "/health");
			if (!a.ok) throw new CliFailure(a.error);
			return a;
		} catch (error) {
			if (
				error instanceof CliFailure &&
				error.error.code === "daemon_unavailable"
			)
				return undefined;
			throw error;
		}
	}

	/**
	 * Make sure a daemon answers, starting one when allowed. A running daemon whose build differs from this program
	 * folder's is stopped and started again when it runs from this same program folder and is idle (`overWindows`: has no
	 * work); otherwise it is kept and `notice` gets a warning.
	 */
	async ensure(options: EnsureOptions): Promise<Ensured> {
		const timeoutMs = options.timeoutMs ?? 30_000;
		const deadline = Date.now() + timeoutMs;
		const now = await this.health();
		if (now) {
			const differences = this.differences(now);
			if (differences.length === 0) return { health: now, started: false };
			const stale = staleOf(now, differences);
			const keep = options.keep ?? process.env[KEEP_DAEMON_ENV] === "1";
			const held = keep
				? `${KEEP_DAEMON_ENV}=1 keeps it`
				: !options.start
					? "--no-start keeps it"
					: !stale.activity
						? "it does not report whether it is busy (it predates #1014)"
						: this.#otherFolder(stale);
			const why = held ?? busyWith(stale.activity, options.overWindows);
			if (why) {
				options.notice?.(this.#staleWarning(stale, why));
				return {
					health: now,
					started: false,
					stale:
						!held && options.overWindows ? { ...stale, waiting: true } : stale,
				};
			}
		} else if (!options.start)
			throw failure(
				"daemon_unavailable",
				`no daemon answers on ${this.endpoint.socket}`,
				{
					retryable: true,
					next: ["health"],
				},
			);
		const lock = join(this.endpoint.dataDir, "start.lock");
		mkdirSync(this.endpoint.dataDir, { recursive: true, mode: 0o700 });
		if (takeStartLock(lock)) {
			try {
				// Someone may have finished starting (or restarting) between our first check and the lock.
				const again = await this.health();
				let restarted: StaleDaemon | undefined;
				if (again) {
					const differences = this.differences(again);
					if (differences.length === 0)
						return { health: again, started: false };
					const old = staleOf(again, differences);
					const stopped = await this.#stopIfIdle(
						old,
						deadline,
						options.overWindows,
					);
					if (stopped !== true) {
						options.notice?.(this.#staleWarning(stopped, stopped.why));
						return { health: again, started: false, stale: stopped };
					}
					restarted = old;
				}
				this.#spawn();
				const up = await this.#waitHealthy(deadline);
				if (up) {
					if (restarted)
						options.notice?.(
							`restarted the daemon: pid ${restarted.pid} ran a different build of this program folder (${restarted.build_id}, ${differ(restarted.differences)}); now ${String(up.build_id)} pid ${String(up.pid)}`,
						);
					return {
						health: up,
						started: true,
						...(restarted ? { restarted } : {}),
					};
				}
			} finally {
				rmSync(lock, { force: true });
			}
		} else {
			// Another CLI holds the lock: it is starting a daemon or restarting the old one. Wait for one with
			// this program folder's build (the old one may answer for a moment while it stops). When the lock is gone
			// and a different-build daemon still answers, the other CLI left it running: decide again for this call.
			while (Date.now() < deadline) {
				const h = await this.health();
				if (h && this.differences(h).length === 0)
					return { health: h, started: false };
				if (h && !existsSync(lock))
					return this.ensure({
						...options,
						timeoutMs: Math.max(1, deadline - Date.now()),
					});
				await Bun.sleep(100);
			}
		}
		throw failure(
			"daemon_start_failed",
			`the daemon did not answer within ${Math.round(timeoutMs / 1000)}s; see ${join(this.endpoint.dataDir, "daemon.log")}`,
			{ retryable: true, next: ["health"] },
		);
	}

	/**
	 * Stop a different-build daemon of this program folder only if it is idle (the daemon checks `if_idle` itself, in
	 * the same turn as the shutdown) and wait until its process is gone, so the new daemon gets the data folder lock.
	 * Returns true, or the daemon left running and why. The same rules as the first look in `ensure`.
	 */
	async #stopIfIdle(
		old: StaleDaemon,
		deadline: number,
		overWindows = false,
	): Promise<true | (StaleDaemon & { why: string })> {
		if (!old.activity)
			return {
				...old,
				why: "it does not report whether it is busy (it predates #1014)",
			};
		const elsewhere = this.#otherFolder(old);
		if (elsewhere) return { ...old, why: elsewhere };
		// A daemon from before `if_free` stops whatever it is told besides `if_idle`, so its work is looked at here first.
		const busy = overWindows ? busyWith(old.activity, true) : undefined;
		if (busy) return { ...old, waiting: true, why: busy };
		const answer = await this.request(
			"POST",
			"/api/shutdown",
			overWindows ? { if_free: true } : { if_idle: true },
		);
		if (!answer.ok) {
			if (answer.error.code !== "daemon_busy")
				throw new CliFailure(answer.error);
			const activity =
				activityOf({ activity: answer.error.details }) ?? old.activity;
			return {
				...old,
				activity,
				...(overWindows ? { waiting: true as const } : {}),
				why: `it is busy (${describeActivity(activity)})`,
			};
		}
		while (Date.now() < deadline) {
			if (!alive(old.pid) && !(await this.health())) return true;
			await Bun.sleep(50);
		}
		throw failure(
			"daemon_restart_failed",
			`the daemon of a different build (pid ${old.pid}) did not exit after shutdown; see ${join(this.endpoint.dataDir, "daemon.log")}`,
			{ retryable: true, next: this.#withEndpoint(["stop"]) },
		);
	}

	/**
	 * Why a daemon of a different build is left alone although it is idle: it does not run from this program folder
	 * (another checkout, the app), or it does not say where it runs from (before #1812). undefined: it is this one's.
	 */
	#otherFolder(daemon: StaleDaemon): string | undefined {
		if (daemon.program_root === null)
			return "it does not report its program folder (it predates #1812)";
		return sameFolder(daemon.program_root, this.programRoot())
			? undefined
			: `it runs from another program folder (${daemon.program_root})`;
	}

	#staleWarning(stale: StaleDaemon, why: string): string {
		const stop = cliCommand(this.#withEndpoint(["stop"])).next_command;
		return `warning: the daemon (pid ${stale.pid}, build ${stale.build_id}) runs a different build than this program folder (git ${short(this.#local().git_sha)}, stamp ${short(this.#local().source_stamp)}; ${differ(stale.differences)}) and ${why}, so it keeps running. Restart it when it is free: ${stop}`;
	}

	/**
	 * A daemon left out of its answer a field this CLI's request relies on, so it is a build from before that field
	 * (#1919: `base_revision`, #1889). The build comparison cannot tell which side is older; the missing field can. One
	 * line in the shape of the different-build warning, with the stop command.
	 */
	olderBuildWarning(health: Health, what: string): string {
		const stop = cliCommand(this.#withEndpoint(["stop"])).next_command;
		return `warning: the daemon (pid ${String(health.pid)}, build ${String(health.build_id)}) is an older build that ${what}. Restart it when it is free: ${stop}`;
	}

	/** CLI arguments plus the data folder and socket when they are not the defaults, so the hint hits this daemon. */
	#withEndpoint(args: string[]): string[] {
		const def = defaultEndpoint({});
		const out = [...args];
		if (this.endpoint.dataDir !== def.dataDir)
			out.push("--data-dir", this.endpoint.dataDir);
		if (
			this.endpoint.socket !== join(this.endpoint.dataDir, "daemon.sock") &&
			this.endpoint.socket !== def.socket
		)
			out.push("--socket", this.endpoint.socket);
		return out;
	}

	async #waitHealthy(
		deadline: number,
		accept: (h: Health) => boolean = () => true,
	): Promise<Health | undefined> {
		while (Date.now() < deadline) {
			const h = await this.health();
			if (h && accept(h)) return h;
			await Bun.sleep(100);
		}
		return undefined;
	}

	#spawn(): void {
		const log = openSync(join(this.endpoint.dataDir, "daemon.log"), "a", 0o600);
		const child = spawn(
			process.execPath,
			[
				SERVER_MAIN,
				"--data-dir",
				this.endpoint.dataDir,
				"--socket",
				this.endpoint.socket,
			],
			{
				detached: true,
				stdio: ["ignore", log, log],
				cwd: PROGRAM_ROOT,
			},
		);
		child.unref();
		closeSync(log);
	}
}

const label = (d: BuildDifference) =>
	d === "git_sha" ? "git sha" : "source stamp";

/** Why a daemon is not stopped now, or undefined; with `overWindows` only work counts. */
const busyWith = (activity: DaemonActivity | null, overWindows = false) =>
	activity && (overWindows ? hasWork(activity) : !isIdle(activity))
		? `it is busy (${describeActivity(activity)})`
		: undefined;

/** "git sha differs", "git sha and source stamp differ". */
const differ = (list: readonly BuildDifference[]) =>
	`${list.map(label).join(" and ")} ${list.length === 1 ? "differs" : "differ"}`;

function staleOf(health: Health, differences: BuildDifference[]): StaleDaemon {
	return {
		build_id: String(health.build_id ?? "unknown"),
		pid: typeof health.pid === "number" ? health.pid : 0,
		differences,
		activity: activityOf(health) ?? null,
		program_root:
			typeof health.program_root === "string" && health.program_root !== ""
				? health.program_root
				: null,
	};
}

/** The same folder under any spelling (a symlink, `/tmp` and `/private/tmp`); a folder that cannot be resolved is compared as written. */
function sameFolder(a: string, b: string): boolean {
	const real = (path: string) => {
		try {
			return realpathSync(path);
		} catch {
			return resolve(path);
		}
	};
	return real(a) === real(b);
}

/** Exclusive start lock; a lock older than 60 s or held by a dead pid is stale and taken over. */
function takeStartLock(path: string): boolean {
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const fd = openSync(path, "wx", 0o600);
			writeSync(fd, String(process.pid));
			closeSync(fd);
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		let stale = false;
		try {
			const pid = Number(readFileSync(path, "utf8").trim());
			const age = Date.now() - statSync(path).mtimeMs;
			stale = age > 60_000 || (pid > 0 && !alive(pid));
		} catch {
			stale = false; // vanished or unreadable: someone else is working on it
		}
		if (!stale) return false;
		rmSync(path, { force: true });
	}
	return false;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}
