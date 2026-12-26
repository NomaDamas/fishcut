import { type ChildProcess, spawn } from "node:child_process";
import {
	createWriteStream,
	existsSync,
	mkdirSync,
	rmSync,
	statSync,
	type WriteStream,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export type BackgroundShellStatus =
	| "running"
	| "exited"
	| "killed"
	| "timed_out"
	| "failed";

export interface BackgroundShellSnapshot {
	id: string;
	command: string;
	cwd: string;
	pid: number | null;
	status: BackgroundShellStatus;
	exit_code: number | null;
	signal: string | null;
	elapsed_ms: number;
	log_path: string;
	tail: string;
	truncated: boolean;
}

export interface BackgroundShellStartInput {
	command: string;
	cwd?: string;
	timeout_seconds?: number;
	outside_sandbox?: boolean;
	reason?: string;
}

/** Explicit launch specification prepared by `AgentShell` so background commands share the sandbox and filtered env. */
export interface BackgroundShellLaunch {
	readonly program: string;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	readonly onFailureOutput?: (output: string) => string | undefined;
	/** Called at most once when the task ends or is stopped, to clean up a dedicated sandbox/process family. */
	readonly onEnd?: (stopped: boolean) => void;
}

export interface BackgroundShellStatusInput {
	id?: string;
	tail_lines?: number;
	wait_seconds?: number;
}

const MAX_RUNNING_PER_SCOPE = 8;
const MAX_TRACKED_PER_SCOPE = 32;
const DEFAULT_TIMEOUT_SECONDS = 1800;
const MAX_TIMEOUT_SECONDS = 7200;
const MIN_TIMEOUT_SECONDS = 1;
const MAX_WAIT_SECONDS = 60;
const DEFAULT_TAIL_LINES = 80;
const MAX_TAIL_LINES = 400;
const MAX_TAIL_BYTES = 64 * 1024;
const KILL_GRACE_MS = 1500;

interface ShellTask {
	readonly id: string;
	readonly scopeId: string;
	readonly command: string;
	readonly cwd: string;
	readonly logPath: string;
	readonly startedAt: number;
	endedAt?: number;
	pid: number | null;
	status: BackgroundShellStatus;
	exitCode: number | null;
	signalName: string | null;
	child: ChildProcess;
	logStream: WriteStream;
	tailBuffer: string;
	truncated: boolean;
	timeoutHandle?: ReturnType<typeof setTimeout>;
	readonly done: Promise<void>;
	resolveDone: () => void;
	readonly cleanup: (stopped: boolean) => void;
}

function resolveShell(): string {
	if (existsSync("/bin/bash")) return "/bin/bash";
	if (existsSync("/bin/zsh")) return "/bin/zsh";
	return "/bin/sh";
}

function tailLines(text: string, count: number): string {
	if (!text) return "";
	const lines = text.split("\n");
	if (lines.length <= count) return text;
	return lines.slice(-count).join("\n");
}

function killGroup(pid: number | null, signal: NodeJS.Signals): boolean {
	if (!pid || pid <= 0) return false;
	try {
		process.kill(-pid, signal);
		return true;
	} catch {
		try {
			process.kill(pid, signal);
			return true;
		} catch {
			return false;
		}
	}
}

/**
 * Manages local Mac background shell tasks for Pi sessions.
 * Scoped per project/workspace ID, bounded in concurrency and log memory,
 * and cleans up process groups on stop, cancel, or daemon disposal.
 */
export class BackgroundShellManager {
	readonly #tasks = new Map<string, ShellTask>();
	readonly #logRoot: string;
	#disposed = false;

	constructor(logRoot?: string) {
		this.#logRoot =
			logRoot ??
			join(
				tmpdir(),
				`fishcut-bg-shell-${process.pid}-${crypto.randomUUID().slice(0, 8)}`,
			);
	}

	#ensureLogRoot(): void {
		mkdirSync(this.#logRoot, { recursive: true, mode: 0o700 });
	}

	#scopeTasks(scopeId: string): ShellTask[] {
		const list: ShellTask[] = [];
		for (const task of this.#tasks.values()) {
			if (task.scopeId === scopeId) list.push(task);
		}
		return list;
	}

	#pruneScope(scopeId: string): void {
		const tasks = this.#scopeTasks(scopeId);
		if (tasks.length < MAX_TRACKED_PER_SCOPE) return;
		for (const task of tasks) {
			if (task.status !== "running") {
				this.#tasks.delete(task.id);
				if (this.#scopeTasks(scopeId).length < MAX_TRACKED_PER_SCOPE) break;
			}
		}
	}

	#snapshot(
		task: ShellTask,
		lines = DEFAULT_TAIL_LINES,
	): BackgroundShellSnapshot {
		const clampedLines = Math.max(
			1,
			Math.min(MAX_TAIL_LINES, Math.floor(lines)),
		);
		return {
			id: task.id,
			command: task.command.slice(0, 500),
			cwd: task.cwd,
			pid: task.pid,
			status: task.status,
			exit_code: task.exitCode,
			signal: task.signalName,
			elapsed_ms: (task.endedAt ?? Date.now()) - task.startedAt,
			log_path: task.logPath,
			tail: tailLines(task.tailBuffer, clampedLines),
			truncated: task.truncated,
		};
	}

	start(
		scopeId: string,
		defaultCwd: string,
		input: BackgroundShellStartInput,
		launch?: BackgroundShellLaunch,
	): BackgroundShellSnapshot {
		if (this.#disposed)
			throw new Error("Background shell manager is shutting down.");
		const command = input.command?.trim();
		if (!command) throw new Error("Command must be non-empty.");
		const runningCount = this.#scopeTasks(scopeId).filter(
			(t) => t.status === "running",
		).length;
		if (runningCount >= MAX_RUNNING_PER_SCOPE) {
			throw new Error(
				`At most ${MAX_RUNNING_PER_SCOPE} background commands may run at once in this session. Stop or wait for an existing task first.`,
			);
		}
		const targetCwd = launch
			? launch.cwd
			: input.cwd
				? resolve(defaultCwd, input.cwd)
				: defaultCwd;
		let stat: ReturnType<typeof statSync>;
		try {
			stat = statSync(targetCwd);
		} catch {
			throw new Error(`Working directory does not exist: ${targetCwd}`);
		}
		if (!stat.isDirectory()) {
			throw new Error(`Working directory is not a folder: ${targetCwd}`);
		}
		const timeoutSeconds =
			input.timeout_seconds === undefined
				? DEFAULT_TIMEOUT_SECONDS
				: Number(input.timeout_seconds);
		if (
			!Number.isFinite(timeoutSeconds) ||
			timeoutSeconds < MIN_TIMEOUT_SECONDS ||
			timeoutSeconds > MAX_TIMEOUT_SECONDS
		) {
			throw new Error(
				`timeout_seconds must be between ${MIN_TIMEOUT_SECONDS} and ${MAX_TIMEOUT_SECONDS}.`,
			);
		}

		this.#pruneScope(scopeId);
		this.#ensureLogRoot();
		const id = `bg_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
		const logPath = join(this.#logRoot, `${id}.log`);
		const logStream = createWriteStream(logPath, { flags: "a", mode: 0o600 });
		logStream.on("error", () => {});

		let resolveDone = () => {};
		const done = new Promise<void>((res) => {
			resolveDone = res;
		});
		let cleaned = false;
		const cleanup = (stopped: boolean) => {
			if (cleaned) return;
			cleaned = true;
			try {
				launch?.onEnd?.(stopped);
			} catch {}
		};

		let child: ChildProcess;
		try {
			child = spawn(
				launch ? launch.program : resolveShell(),
				launch ? [...launch.args] : ["-c", command],
				{
					cwd: targetCwd,
					detached: true,
					stdio: ["ignore", "pipe", "pipe"],
					env: launch ? launch.env : process.env,
				},
			);
		} catch (error) {
			try {
				logStream.end();
			} catch {}
			cleanup(true);
			throw error;
		}

		const task: ShellTask = {
			id,
			scopeId,
			command,
			cwd: targetCwd,
			logPath,
			startedAt: Date.now(),
			pid: child.pid ?? null,
			status: "running",
			exitCode: null,
			signalName: null,
			child,
			logStream,
			tailBuffer: "",
			truncated: false,
			done,
			resolveDone,
			cleanup,
		};

		const appendOutput = (chunk: Buffer | string) => {
			const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
			try {
				logStream.write(text);
			} catch {}
			task.tailBuffer += text;
			if (Buffer.byteLength(task.tailBuffer, "utf8") > MAX_TAIL_BYTES) {
				task.truncated = true;
				// Keep the trailing half-window to avoid slicing every tiny chunk.
				task.tailBuffer = task.tailBuffer.slice(
					-Math.floor(MAX_TAIL_BYTES * 0.75),
				);
			}
		};

		child.stdout?.on("data", appendOutput);
		child.stderr?.on("data", appendOutput);

		const finish = (
			status: BackgroundShellStatus,
			exitCode: number | null,
			signalName: string | null,
		) => {
			if (task.endedAt !== undefined) return;
			if (task.timeoutHandle) {
				clearTimeout(task.timeoutHandle);
				task.timeoutHandle = undefined;
			}
			task.endedAt = Date.now();
			if (task.status === "running") {
				task.status = status;
			}
			task.exitCode = exitCode;
			task.signalName = signalName;
			try {
				task.logStream.end();
			} catch {}
			task.cleanup(
				task.status === "killed" ||
					task.status === "timed_out" ||
					task.status === "failed",
			);
			task.resolveDone();
		};

		child.on("error", (err) => {
			appendOutput(`\n[spawn error] ${err.message}\n`);
			finish("failed", null, null);
		});
		child.on("close", (code, sig) => {
			if (code !== 0 && launch?.onFailureOutput) {
				const hint = launch.onFailureOutput(task.tailBuffer);
				if (hint) appendOutput(hint);
			}
			finish("exited", code, sig);
		});

		task.timeoutHandle = setTimeout(
			() => {
				if (task.status !== "running") return;
				task.status = "timed_out";
				appendOutput(`\n[timed out after ${timeoutSeconds}s]\n`);
				killGroup(task.pid, "SIGTERM");
				setTimeout(() => {
					if (task.endedAt === undefined) {
						killGroup(task.pid, "SIGKILL");
						task.cleanup(true);
					}
				}, KILL_GRACE_MS).unref();
			},
			Math.round(timeoutSeconds * 1000),
		);
		task.timeoutHandle.unref();

		this.#tasks.set(id, task);
		return this.#snapshot(task, DEFAULT_TAIL_LINES);
	}

	async status(
		scopeId: string,
		input: BackgroundShellStatusInput,
		signal?: AbortSignal,
	): Promise<
		{ task: BackgroundShellSnapshot } | { tasks: BackgroundShellSnapshot[] }
	> {
		const lines = input.tail_lines ?? DEFAULT_TAIL_LINES;
		if (!input.id) {
			return {
				tasks: this.#scopeTasks(scopeId).map((task) =>
					this.#snapshot(task, Math.min(lines, 20)),
				),
			};
		}
		const task = this.#tasks.get(input.id);
		if (!task || task.scopeId !== scopeId) {
			throw new Error(`Unknown background task: ${input.id}`);
		}
		const waitSeconds =
			input.wait_seconds === undefined
				? 0
				: Math.max(0, Math.min(MAX_WAIT_SECONDS, Number(input.wait_seconds)));
		if (task.status === "running" && waitSeconds > 0) {
			await new Promise<void>((resolveWait) => {
				let settled = false;
				const finishWait = () => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					signal?.removeEventListener("abort", finishWait);
					resolveWait();
				};
				const timer = setTimeout(finishWait, Math.round(waitSeconds * 1000));
				signal?.addEventListener("abort", finishWait, { once: true });
				void task.done.then(finishWait);
				if (signal?.aborted) finishWait();
			});
		}
		return { task: this.#snapshot(task, lines) };
	}

	async stop(scopeId: string, id: string): Promise<BackgroundShellSnapshot> {
		const task = this.#tasks.get(id);
		if (!task || task.scopeId !== scopeId) {
			throw new Error(`Unknown background task: ${id}`);
		}
		if (task.status === "running") {
			task.status = "killed";
			killGroup(task.pid, "SIGTERM");
			const exited = await Promise.race([
				task.done.then(() => true),
				new Promise<boolean>((res) =>
					setTimeout(() => res(false), KILL_GRACE_MS),
				),
			]);
			if (!exited && task.endedAt === undefined) {
				killGroup(task.pid, "SIGKILL");
				task.cleanup(true);
				await Promise.race([
					task.done,
					new Promise<void>((res) => setTimeout(res, 500)),
				]);
			}
		}
		task.cleanup(true);
		return this.#snapshot(task, DEFAULT_TAIL_LINES);
	}

	async stopScope(scopeId: string): Promise<void> {
		const running = this.#scopeTasks(scopeId).filter(
			(task) => task.status === "running",
		);
		await Promise.all(running.map((task) => this.stop(scopeId, task.id)));
	}

	async dispose(): Promise<void> {
		this.#disposed = true;
		const running = [...this.#tasks.values()].filter(
			(task) => task.status === "running",
		);
		await Promise.all(
			running.map((task) => this.stop(task.scopeId, task.id).catch(() => {})),
		);
		this.#tasks.clear();
		try {
			rmSync(this.#logRoot, { recursive: true, force: true });
		} catch {}
	}
}
