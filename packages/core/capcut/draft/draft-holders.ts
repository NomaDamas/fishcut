// Inspect open files before writing a CapCut draft. No result from an earlier edit authorizes a write.
import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, resolve } from "node:path";

/** A process with a file of the draft open, as `lsof -F pc` names it. */
export interface Holder {
	readonly pid: string;
	/** The command name `lsof` gives (`CapCut`, `mdworker_shared`); empty when it gave none. */
	readonly command: string;
}

const TIMEOUT_MS = 8000;
const MAC_LSOF = "/usr/sbin/lsof";

function args(dir: string, pids?: string): string[] {
	return [
		...(pids ? ["-a", "-p", pids] : []),
		"-F",
		"pc",
		"+c",
		"0",
		"+D",
		dir,
	];
}

/**
 * The holders in `lsof -F pc` output, without this process and without `lsof` itself: an `lsof` of the same folder
 * running at the same time (the daemon's lookup for another request, a CLI checking the draft) has the folder's
 * directories open while it walks them, and is not a program editing the draft.
 */
function holdersIn(stdout: string): Holder[] {
	const found = new Map<string, string>();
	let pid = "";
	for (const line of stdout.split("\n")) {
		if (line.startsWith("p")) {
			pid = line.slice(1).trim();
			if (/^\d+$/.test(pid) && Number(pid) !== process.pid) found.set(pid, "");
		} else if (line.startsWith("c") && found.has(pid)) {
			const command = line.slice(1).trim();
			if (command === "lsof") found.delete(pid);
			else found.set(pid, command);
		}
	}
	return [...found]
		.map(([id, command]) => ({ pid: id, command }))
		.sort((a, b) => Number(a.pid) - Number(b.pid));
}

/** lsof exits 1 for unmatched file or PID selections, including successful partial matches with stdout. */
function validExit(code: unknown, stderr: string): boolean {
	return (code === 0 || code === 1) && stderr.trim() === "";
}

/** Synchronous CLI check. An unreadable or failed scan must not mean the folder is free. */
export function holdersOf(dir: string): Holder[] | undefined {
	const r = spawnSync("lsof", args(dir), {
		encoding: "utf8",
		timeout: TIMEOUT_MS,
	});
	if (
		r.error ||
		r.signal ||
		typeof r.stdout !== "string" ||
		!validExit(r.status, r.stderr)
	)
		return undefined;
	return holdersIn(r.stdout);
}

function scan(
	program: string,
	dir: string,
	pids?: string,
): Promise<string | undefined> {
	return new Promise((done) => {
		execFile(
			program,
			args(dir, pids),
			{ timeout: TIMEOUT_MS },
			(error, stdout, stderr) => {
				done(
					!error?.signal &&
						!error?.killed &&
						validExit(error ? error.code : 0, stderr)
						? stdout
						: undefined,
				);
			},
		);
	});
}

/** The PID sample is only a balancing hint. Unknown and newly created PIDs always enter the complement. */
export async function scanPidGroups(
	program: string,
	dir: string,
	subset: string[],
): Promise<Holder[] | undefined> {
	const [included, rest] = await Promise.all([
		scan(program, dir, subset.join(",")),
		scan(program, dir, subset.map((id) => `^${id}`).join(",")),
	]);
	return included === undefined || rest === undefined
		? undefined
		: holdersIn(`${included}
${rest}`);
}

function pidSubset(): Promise<string[] | undefined> {
	return new Promise((done) => {
		execFile(
			"/bin/ps",
			["-axo", "pid="],
			{ timeout: 500, maxBuffer: 32 * 1024 },
			(error, stdout) => {
				if (error) return done(undefined);
				const pids = stdout.trim().split(/\s+/);
				if (pids.length < 2 || !pids.every((pid) => /^[1-9]\d*$/.test(pid)))
					return done(undefined);
				done(pids.filter((_, i) => i % 2 === 0));
			},
		);
	});
}

let splitInFlight = false;

/** Only split Apple's system lsof, and only one lookup per process, to bound extra CPU across projects. */
export async function lookupHolders(
	dir: string,
): Promise<Holder[] | undefined> {
	if (process.platform === "darwin" && !splitInFlight) {
		const executable = process.env.PATH?.split(delimiter)
			.map((path) => resolve(path || ".", "lsof"))
			.find((path) => existsSync(path));
		if (executable === MAC_LSOF) {
			splitInFlight = true;
			try {
				const subset = await pidSubset();
				if (subset) return await scanPidGroups(MAC_LSOF, dir, subset);
			} finally {
				splitInFlight = false;
			}
		}
	}
	const out = await scan("lsof", dir);
	return out === undefined ? undefined : holdersIn(out);
}
