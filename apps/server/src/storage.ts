// Atomic file writes: write a temp file next to the target, fsync it, rename it over the target. A reader (or
// a crash) sees the old bytes or the new bytes, never half a file.
import {
	closeSync,
	copyFileSync,
	fsyncSync,
	mkdirSync,
	openSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

export function atomicWriteFile(
	path: string,
	data: string | Uint8Array,
	mode = 0o644,
): void {
	const dir = dirname(path);
	mkdirSync(dir, { recursive: true });
	const tmp = join(
		dir,
		`.${basename(path)}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`,
	);
	// "wx": a fresh file, so `mode` applies (an existing file would keep its own mode).
	const fd = openSync(tmp, "wx", mode);
	try {
		writeFileSync(fd, data);
		fsyncSync(fd);
	} catch (error) {
		closeSync(fd);
		rmSync(tmp, { force: true });
		throw error;
	}
	closeSync(fd);
	try {
		renameSync(tmp, path);
	} catch (error) {
		rmSync(tmp, { force: true });
		throw error;
	}
}

/** True for the error a rename gives when the two paths are on different volumes: the caller copies instead. */
export const otherVolume = (error: unknown): boolean =>
	(error as NodeJS.ErrnoException).code === "EXDEV";

/** Renames a file, or copies it and removes the first when the two folders are on different volumes. */
export function moveFile(from: string, to: string): void {
	try {
		renameSync(from, to);
	} catch (error) {
		if (!otherVolume(error)) throw error;
		copyFileSync(from, to);
		rmSync(from, { force: true });
	}
}

export {
	acquirePidLock,
	pidAlive,
	releasePidLock,
} from "@fishcut/core/pid-lock";
