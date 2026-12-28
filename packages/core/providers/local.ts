// Base for providers that run a program on this machine (usually model-bound Python through `uv run`).
// The contract is files only: the provider writes a request JSON file with plain fields (text, voice, paths),
// runs the program with the request and result paths, and reads the result JSON file the program wrote.
// The program never sees the video document. Progress: the program may print JSON lines
// `{"progress": 0.5, "message": "..."}` on stdout; anything else on stdout/stderr is log.
import {
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ffmpegEnv, ffmpegMissing } from "../ffmpeg/index.ts";
import { safeExternalTail, safeExternalText } from "./error-text.ts";
import { Provider, ProviderError, type RunContext } from "./provider.ts";

export interface ExchangeFiles {
	readonly request: string;
	readonly result: string;
}

/** How long to read what a program printed after it exited, before the pipes are closed. */
export const DRAIN_MS = 500;
/** SIGTERM to SIGKILL for a process group (cancel, or descendants left after the program exited). */
export const GROUP_GRACE_MS = 5000;
/** The grace in effect (`FISHCUT_GROUP_GRACE_MS` overrides it, for tests and measurements). */
function graceMs(): number {
	const v = Number(process.env.FISHCUT_GROUP_GRACE_MS);
	return Number.isFinite(v) && v >= 0 && process.env.FISHCUT_GROUP_GRACE_MS
		? v
		: GROUP_GRACE_MS;
}

/** Process groups of programs running now; a daemon-side exit takes them with it. */
const liveGroups = new Set<number>();
process.on("exit", () => {
	for (const g of liveGroups) signalGroup(g, "SIGKILL");
});

function signalGroup(pgid: number, sig: NodeJS.Signals | 0): boolean {
	try {
		process.kill(-pgid, sig);
		return true;
	} catch {
		return false;
	}
}

/** Pids still in the group (the leader is gone when this is called after exit). */
export function groupPids(pgid: number): number[] {
	if (!signalGroup(pgid, 0)) return [];
	const r = Bun.spawnSync(["pgrep", "-g", String(pgid)]);
	const pids = r.stdout
		.toString()
		.split("\n")
		.map((l) => Number(l.trim()))
		.filter((n) => n > 0);
	if (pids.length === 0) return [];
	// `kill(pid, 0)` and `pgrep` still see an unreaped zombie. It cannot do work or respond to a signal, so it must not
	// keep a finished job's slot occupied while its parent is being reaped.
	const states = Bun.spawnSync([
		"ps",
		"-o",
		"pid=,stat=",
		"-p",
		pids.join(","),
	]);
	if (states.exitCode !== 0) return pids;
	const live = new Set<number>();
	for (const line of states.stdout.toString().split("\n")) {
		const [pid, state] = line.trim().split(/\s+/, 2);
		const value = Number(pid);
		if (value > 0 && state && !state.startsWith("Z")) live.add(value);
	}
	return live.size > 0 ? pids.filter((pid) => live.has(pid)) : [];
}

/** How long to wait for a SIGKILLed group to be gone (its members reaped). */
const KILL_WAIT_MS = 2000;

/** Wait until the group has no members, at most `ms`; true when it is empty. */
async function groupGone(pgid: number, ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (groupPids(pgid).length > 0) {
		if (Date.now() >= deadline) return false;
		await Bun.sleep(25);
	}
	return true;
}

/**
 * SIGTERM the group, wait up to GROUP_GRACE_MS for it to empty, then SIGKILL it and wait (up to KILL_WAIT_MS)
 * until it is empty. Returns when the group is gone, so a caller can report "stopped" truthfully.
 */
export async function stopGroup(pgid: number): Promise<void> {
	if (!signalGroup(pgid, "SIGTERM")) return;
	if (await groupGone(pgid, graceMs())) return;
	signalGroup(pgid, "SIGKILL");
	await groupGone(pgid, KILL_WAIT_MS);
}

/** Reads a pipe line by line (or whole, for text()) and can be abandoned after a bounded drain. */
function pump(
	stream: ReadableStream<Uint8Array>,
	onLine: (line: string) => void,
) {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let all = "";
	const task = (async () => {
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				const text = decoder.decode(value, { stream: true });
				all += text;
				buffer += text;
				let nl = buffer.indexOf("\n");
				while (nl >= 0) {
					const line = buffer.slice(0, nl).trim();
					buffer = buffer.slice(nl + 1);
					nl = buffer.indexOf("\n");
					if (line) onLine(line);
				}
			}
		} catch {
			// closed by drain
		}
	})();
	return {
		text: () => all,
		/** Waits for EOF up to `ms`, then closes the pipe. */
		async drain(ms: number): Promise<void> {
			await Promise.race([task, Bun.sleep(ms)]);
			await reader.cancel().catch(() => {});
		},
	};
}

export abstract class LocalProvider extends Provider {
	readonly runs = "local" as const;

	/** argv of the program for one exchange (the program reads files.request and writes files.result). */
	protected abstract command(files: ExchangeFiles): string[];

	/** Extra environment for the program (merged over the daemon's). */
	protected env(): Record<string, string> {
		return {};
	}

	/**
	 * One file-in/file-out run. `name` separates several exchanges in one work folder. Throws ProviderError
	 * `provider_failed` (non-zero exit, with the stderr tail), `no_result` or `bad_result`.
	 */
	/** After a cancel: remove this exchange's own files; report what else the program left in the work folder. */
	#cleanAfterCancel(name: string, ctx: RunContext): void {
		let names: string[] = [];
		try {
			names = readdirSync(ctx.workDir);
		} catch {
			return;
		}
		for (const n of names.filter((n) => n.startsWith(`${name}.`)))
			rmSync(join(ctx.workDir, n), { force: true, recursive: true });
		const rest = names.filter((n) => !n.startsWith(`${name}.`));
		if (rest.length > 0)
			ctx.notice?.(
				`${this.id}: cancelled; the program left ${rest.join(", ")} in its work folder`,
			);
	}

	protected async exchange<Res>(
		name: string,
		request: object,
		ctx: RunContext,
	): Promise<Res> {
		const files: ExchangeFiles = {
			request: join(ctx.workDir, `${name}.request.json`),
			result: join(ctx.workDir, `${name}.result.json`),
		};
		writeFileSync(files.request, `${JSON.stringify(request, null, 1)}\n`, {
			mode: 0o600,
		});
		const argv = this.command(files);
		let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
		try {
			proc = Bun.spawn(argv, {
				stdin: "ignore",
				stdout: "pipe",
				stderr: "pipe",
				// the pinned ffmpeg/ffprobe for the program and what it starts (#1114)
				env: { ...ffmpegEnv(process.env), ...this.env() },
				// own process group (setsid): cancel and cleanup signal the group, so descendants go too
				detached: true,
			});
		} catch (error) {
			throw new ProviderError(
				"tool_missing",
				`${this.id}: cannot start the local tool ${argv[0]} (${safeExternalText(error)})`,
			);
		}
		const pgid = proc.pid;
		liveGroups.add(pgid);
		const abort = () => {
			void stopGroup(pgid);
		};
		ctx.signal?.addEventListener("abort", abort, { once: true });
		if (ctx.signal?.aborted) abort();
		const log: string[] = [];
		const out = pump(proc.stdout, (line) => {
			const progress = parseProgress(line);
			if (progress) ctx.progress?.(progress.fraction, progress.message);
			else log.push(line);
		});
		const err = pump(proc.stderr, () => {});
		// The program's exit code decides; a descendant that inherited the pipes must not keep the job running.
		const code = await proc.exited;
		await Promise.all([out.drain(DRAIN_MS), err.drain(DRAIN_MS)]);
		ctx.signal?.removeEventListener("abort", abort);
		const left = groupPids(pgid);
		if (left.length > 0) {
			await stopGroup(pgid);
			ctx.notice?.(
				`${this.id}: ${argv[0]} left process(es) ${left.join(", ")} running after it exited; stopped (SIGTERM, then SIGKILL after ${graceMs()} ms)`,
			);
		}
		liveGroups.delete(pgid);
		if (ctx.signal?.aborted) {
			this.#cleanAfterCancel(name, ctx);
			throw new ProviderError("cancelled", `${this.id}: cancelled`, true);
		}
		if (code !== 0) {
			const tail = safeExternalTail([...log, err.text()].join("\n"), 8, 600);
			throw new ProviderError(
				"provider_failed",
				`${this.id}: ${argv[0]} exited ${code}${tail ? `: ${tail}` : ""}`,
			);
		}
		if (!existsSync(files.result))
			throw new ProviderError(
				"no_result",
				`${this.id}: the local tool wrote no result file`,
			);
		try {
			return JSON.parse(readFileSync(files.result, "utf8")) as Res;
		} catch (error) {
			throw new ProviderError(
				"bad_result",
				`${this.id}: the local tool wrote invalid JSON (${safeExternalText(error)})`,
			);
		}
	}
}

/** A local provider whose program is one PEP 723 script run by `uv run`; it needs `uv` and the pinned ffmpeg. */
export abstract class UvScriptProvider extends LocalProvider {
	/** Absolute path of the script. */
	protected abstract readonly script: string;
	/** A requirement `uv run --with` adds beside the script's own header, when it has one. */
	protected readonly uvWith?: string;

	protected command(files: ExchangeFiles): string[] {
		return [
			"uv",
			"run",
			"--quiet",
			...(this.uvWith ? ["--with", this.uvWith] : []),
			"--script",
			this.script,
			files.request,
			files.result,
		];
	}

	override async available(): Promise<{ ok: boolean; reason?: string }> {
		if (!onPath("uv")) return { ok: false, reason: UV_MISSING };
		const ffmpeg = ffmpegMissing();
		if (ffmpeg) return { ok: false, reason: ffmpeg };
		return { ok: true };
	}
}

function parseProgress(
	line: string,
): { fraction: number; message?: string } | undefined {
	if (!line.startsWith("{")) return undefined;
	try {
		const v = JSON.parse(line) as { progress?: unknown; message?: unknown };
		if (typeof v.progress !== "number") return undefined;
		return {
			fraction: Math.max(0, Math.min(1, v.progress)),
			...(typeof v.message === "string" ? { message: v.message } : {}),
		};
	} catch {
		return undefined;
	}
}

/** Hugging Face hub cache folder ($HF_HUB_CACHE, $HF_HOME/hub, or ~/.cache/huggingface/hub). */
export function hfHubCache(env: NodeJS.ProcessEnv = process.env): string {
	if (env.HF_HUB_CACHE) return env.HF_HUB_CACHE;
	if (env.HF_HOME) return join(env.HF_HOME, "hub");
	return join(env.HOME ?? "", ".cache", "huggingface", "hub");
}

/** Repos of `weights` that are not in the local Hugging Face cache (empty = all present). */
export function missingWeights(
	weights: readonly string[] = [],
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	const hub = hfHubCache(env);
	return weights.filter(
		(repo) =>
			!existsSync(
				join(hub, `models--${repo.replaceAll("/", "--")}`, "snapshots"),
			),
	);
}

/**
 * What a person without uv reads, on the screen and from the CLI. The local Python providers and 모델 받기 run through it,
 * and the app does not bring it (apps/desktop/README.md), so the sentence says how to get it.
 */
export const UV_MISSING =
	"uv가 없습니다. 터미널에서 `brew install uv`로 설치하세요 (https://docs.astral.sh/uv)";

/** Absolute path of a program on PATH, or undefined. Bun alone would look in the PATH this process started with. */
export function onPath(name: string): string | undefined {
	return Bun.which(name, { PATH: process.env.PATH ?? "" }) ?? undefined;
}
