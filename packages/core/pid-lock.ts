// A published lock contains its owner's PID. Competing stale-owner takeovers need a kernel lock of their own:
// SQLite's short write transaction serializes them and is automatically released if the reaper dies mid-takeover.
import { Database } from "bun:sqlite";
import {
	constants,
	copyFileSync,
	linkSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export function pidAlive(pid: number): boolean {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function readHolder(path: string): number | undefined {
	try {
		const info = lstatSync(path);
		if (!info.isFile()) throw new Error(`not a regular PID lock: ${path}`);
		const pid = Number(readFileSync(path, "utf8").trim());
		if (Number.isSafeInteger(pid) && pid > 0) return pid;
		// A non-linking filesystem (or an older writer) can briefly expose an empty file before writing its PID.
		return Date.now() - info.mtimeMs < 60_000 ? -1 : 0;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

/** Read-only preflight. A newly created empty PID file is busy until its writer has had time to finish. */
export function livePidLock(path: string): number | undefined {
	const pid = readHolder(path);
	return pid === -1 || (pid !== undefined && pidAlive(pid)) ? pid : undefined;
}

function install(path: string): boolean {
	const tmp = `${path}.${process.pid}-${crypto.randomUUID()}`;
	writeFileSync(tmp, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
	try {
		try {
			linkSync(tmp, path);
		} catch (error) {
			if (
				!["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM"].includes(
					(error as NodeJS.ErrnoException).code ?? "",
				)
			)
				throw error;
			copyFileSync(tmp, path, constants.COPYFILE_EXCL);
		}
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw error;
	} finally {
		unlinkSync(tmp);
	}
}

/** Returns undefined on acquisition or the live holder's PID (-1 while an earlier writer is publishing its PID). */
export function acquirePidLock(
	path: string,
	reentrant = true,
): number | undefined {
	mkdirSync(dirname(path), { recursive: true });
	if (install(path)) return undefined;
	const pid = livePidLock(path);
	if (pid !== undefined)
		return reentrant && pid === process.pid ? undefined : pid;
	// Normal acquisition and release never create a database. All recoveries in this directory share one stable
	// inode. Unlinking that inode would separate a newcomer from other processes waiting on the previous inode.
	const recovery = join(dirname(path), ".pid-lock-recovery.sqlite");
	const info = lstatSync(recovery, { throwIfNoEntry: false });
	if (info && !info.isFile())
		throw new Error(`invalid PID recovery database: ${recovery}`);
	const db = new Database(recovery, { create: true });
	try {
		db.exec("PRAGMA busy_timeout=5000");
		return db
			.transaction(() => {
				const owner = readHolder(path);
				if (owner === -1 || (owner !== undefined && pidAlive(owner)))
					return reentrant && owner === process.pid ? undefined : owner;
				if (owner !== undefined) unlinkSync(path);
				if (install(path)) return undefined;
				const winner = readHolder(path);
				return reentrant && winner === process.pid ? undefined : (winner ?? -1);
			})
			.immediate();
	} finally {
		db.close();
	}
}

export function releasePidLock(path: string): void {
	if (readHolder(path) === process.pid) unlinkSync(path);
}
