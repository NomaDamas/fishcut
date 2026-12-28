import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REGISTRY } from "./registry.ts";
import type { AcEntry, AcResult, Runner } from "./types.ts";

export interface ProofOptions {
	readonly root: string;
	/** AC numbers to run; empty = all of them. */
	readonly only: readonly number[];
	readonly skipProof?: boolean;
	/** AC-2 only: also measure the noise floor and the broken controls. */
	readonly calibrate?: boolean;
	readonly run?: Runner;
	/** Other entries (tests). */
	readonly registry?: readonly AcEntry[];
	readonly now?: () => Date;
	/** Report folder under the root (the capcut Proof's `.capcut-proof`; the remake Proof's `.remake-proof`). */
	readonly dirName?: string;
	/** Folder name inside it (default: the timestamp), so a caller that started a daemon there shares the folder. */
	readonly stampName?: string;
}

export interface ProofLine {
	readonly ac: number;
	readonly pass: boolean;
	readonly line: string;
	readonly ms: number;
}

export interface ProofReport {
	readonly started: string;
	readonly root: string;
	readonly run_dir: string;
	readonly requested: readonly number[];
	readonly passed: boolean;
	readonly results: readonly (ProofLine & { detail_file: string })[];
}

const KILL_GRACE_MS = 3_000;
const DRAIN_MS = 2_000;
const activeGroups = new Set<number>();
let signalsHooked = false;

function killGroup(pid: number, signal: NodeJS.Signals): void {
	try {
		// a negative pid is the whole process group: the child and every process it started
		process.kill(-pid, signal);
	} catch {
		// the group is already gone
	}
}

function hookSignals(): void {
	if (signalsHooked) return;
	signalsHooked = true;
	// children run in their own process groups, so the terminal's Ctrl-C does not reach them: pass it on
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.on(signal, () => {
			for (const pid of activeGroups) killGroup(pid, "SIGKILL");
			process.exit(130);
		});
}

/**
 * Default runner: Bun.spawn in its own process group with a wall-clock timeout. When the time runs out the whole group
 * gets SIGTERM, SIGKILL after a grace period, and the output pipes are drained for a short time only, so a stuck
 * grandchild can neither hang the run nor stay behind.
 */
export const spawnRunner: Runner = async (command, options) => {
	const started = Date.now();
	hookSignals();
	const child = Bun.spawn([...command], {
		cwd: options.cwd,
		env: { ...process.env, ...options.env },
		stdout: "pipe",
		stderr: "pipe",
		detached: true,
	});
	activeGroups.add(child.pid);
	let stdout = "";
	let stderr = "";
	const decoder = new TextDecoder();
	const drain = async (
		stream: ReadableStream<Uint8Array>,
		into: (text: string) => void,
	) => {
		try {
			for await (const chunk of stream)
				into(decoder.decode(chunk, { stream: true }));
		} catch {
			// the pipe was closed under us
		}
	};
	const reading = Promise.all([
		drain(child.stdout, (t) => {
			stdout += t;
		}),
		drain(child.stderr, (t) => {
			stderr += t;
		}),
	]);
	let timedOut = false;
	const timers: ReturnType<typeof setTimeout>[] = [];
	if (options.timeoutMs)
		timers.push(
			setTimeout(() => {
				timedOut = true;
				killGroup(child.pid, "SIGTERM");
				timers.push(
					setTimeout(() => killGroup(child.pid, "SIGKILL"), KILL_GRACE_MS),
				);
			}, options.timeoutMs),
		);
	const code = await child.exited;
	// the child has ended; whatever it left in its group is ended too before the pipes are read to their end
	killGroup(child.pid, "SIGKILL");
	await Promise.race([reading, Bun.sleep(timedOut ? DRAIN_MS : 10_000)]);
	for (const t of timers) clearTimeout(t);
	activeGroups.delete(child.pid);
	return { code, stdout, stderr, timedOut, ms: Date.now() - started };
};

/** `20261117T031500Z`: the report folder name. */
export function stamp(date: Date): string {
	return date
		.toISOString()
		.replace(/\.\d+Z$/, "Z")
		.replace(/[-:]/g, "");
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export async function runProof(options: ProofOptions): Promise<ProofReport> {
	const registry = options.registry ?? REGISTRY;
	const selected =
		options.only.length === 0
			? registry
			: registry.filter((e) => options.only.includes(e.id));
	const started = (options.now ?? (() => new Date()))();
	const runDir = join(
		options.root,
		options.dirName ?? ".capcut-proof",
		options.stampName ?? stamp(started),
	);
	mkdirSync(runDir, { recursive: true });
	const run = options.run ?? spawnRunner;
	const results: (ProofLine & { detail_file: string })[] = [];
	for (const entry of selected) {
		const t0 = Date.now();
		let outcome: AcResult;
		try {
			outcome = await entry.check({
				root: options.root,
				runDir,
				run,
				skipProof: options.skipProof === true,
				calibrate: options.calibrate === true,
			});
		} catch (error) {
			// a check that throws is a FAIL with the error, never a crash of the whole run
			outcome = {
				pass: false,
				summary: `check crashed: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
		const detailFile = `ac-${entry.id}.json`;
		writeFileSync(
			join(runDir, detailFile),
			`${JSON.stringify({ ac: entry.id, title: entry.title, pass: outcome.pass, summary: outcome.summary, detail: outcome.detail ?? null }, null, 2)}\n`,
		);
		results.push({
			ac: entry.id,
			pass: outcome.pass,
			line: `${outcome.pass ? "PASS" : "FAIL"} AC-${entry.id} ${oneLine(outcome.summary)}`,
			ms: Date.now() - t0,
			detail_file: detailFile,
		});
	}
	const report: ProofReport = {
		started: started.toISOString(),
		root: options.root,
		run_dir: runDir,
		requested: selected.map((e) => e.id),
		passed: results.length > 0 && results.every((r) => r.pass),
		results,
	};
	writeFileSync(
		join(runDir, "report.json"),
		`${JSON.stringify(report, null, 2)}\n`,
	);
	return report;
}
