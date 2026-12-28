// An automatic output never replaces an occupied path. A previous output may be reused
// without writing it, after the caller verifies its provenance and the completed bytes.
import { dlopen, read } from "bun:ffi";
import {
	closeSync,
	constants,
	copyFileSync,
	fstatSync,
	linkSync,
	lstatSync,
	mkdtempSync,
	openSync,
	readSync,
	renameSync,
	rmdirSync,
	rmSync,
	type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import { getSystemErrorName } from "node:util";
import { cannotHardLink } from "@fishcut/core/workspace-assets";

export interface OutputFile {
	readonly staged: string;
	readonly target: string;
	readonly previous: Stats | undefined;
}

export function existingFile(path: string): Stats | undefined {
	return lstatSync(path, { throwIfNoEntry: false });
}

export function sameFile(a: Stats | undefined, b: Stats | undefined): boolean {
	return (
		a !== undefined &&
		b !== undefined &&
		a.dev === b.dev &&
		a.ino === b.ino &&
		a.size === b.size &&
		a.mtimeMs === b.mtimeMs
	);
}

/** Read regular files in bounded chunks; compare the opened file to the inspected entry. */
export function sameOutput(
	staged: string,
	target: string,
	expected: Stats,
): boolean {
	const source = openSync(staged, "r");
	let destination: number | undefined;
	try {
		const size = fstatSync(source).size;
		if (size !== expected.size) return false;
		try {
			destination = openSync(
				target,
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
		} catch {
			return false;
		}
		if (!sameFile(expected, fstatSync(destination))) return false;
		const left = Buffer.allocUnsafe(Math.min(size, 256 * 1024));
		const right = Buffer.allocUnsafe(left.length);
		for (let at = 0; at < size; ) {
			const length = Math.min(size - at, left.length);
			const count = readSync(source, left, 0, length, at);
			if (
				!count ||
				readSync(destination, right, 0, count, at) !== count ||
				!left.subarray(0, count).equals(right.subarray(0, count))
			)
				return false;
			at += count;
		}
		return sameFile(expected, fstatSync(destination));
	} finally {
		closeSync(source);
		if (destination !== undefined) closeSync(destination);
	}
}

// sys/stdio.h: Darwin's RENAME_EXCL publishes a completed sibling atomically even on volumes
// without hard links. A volume with neither operation cannot safely publish an automatic name.
const darwin =
	process.platform === "darwin"
		? dlopen("/usr/lib/libSystem.B.dylib", {
				renamex_np: { args: ["cstring", "cstring", "u32"], returns: "i32" },
				__error: { args: [], returns: "ptr" },
			}).symbols
		: null;
function moveExclusive(from: string, to: string): void {
	if (darwin) {
		const src = Buffer.from(`${from}\0`),
			dst = Buffer.from(`${to}\0`);
		const errorNumber = darwin.__error();
		if (!errorNumber) throw new Error("cannot read macOS error number");
		if (darwin.renamex_np(src, dst, 4) === 0) return;
		const code = getSystemErrorName(-read.i32(errorNumber));
		if (!["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EINVAL"].includes(code))
			throw Object.assign(new Error(`${code}: cannot install ${to}`), { code });
	}
	linkSync(from, to);
	rmSync(from);
}

function installExclusive(source: string, target: string): Stats {
	// Keep the original staged file for another candidate if a sibling is already in use.
	const temp = join(dirname(target), `.fishcut-${crypto.randomUUID()}.install`);
	try {
		try {
			linkSync(source, temp);
		} catch (error) {
			if (!cannotHardLink(error)) throw error;
			copyFileSync(
				source,
				temp,
				constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
			);
		}
		const identity = lstatSync(temp);
		moveExclusive(temp, target);
		return identity;
	} finally {
		rmSync(temp, { force: true });
	}
}

/** Move a claim into a private folder before removing it. If a replacement won the
 * timing window, put it back exclusively; preserve both files if its name is taken again. */
function releaseClaim(path: string, ours: Stats): void {
	if (!sameFile(ours, existingFile(path))) return;
	const holding = mkdtempSync(join(dirname(path), ".fishcut-claim-"));
	const moved = join(holding, "output");
	try {
		try {
			renameSync(path, moved);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
			throw error;
		}
		if (!sameFile(ours, existingFile(moved))) {
			try {
				moveExclusive(moved, path);
				return;
			} catch (error) {
				throw new Error(
					`another writer changed ${path} during cleanup; its previous contents are preserved at ${moved}`,
					{ cause: error },
				);
			}
		}
		rmSync(moved);
	} finally {
		if (!existingFile(moved)) rmdirSync(holding);
	}
}

/** Returns false when a competing writer wins. Only free names are installed. For a
 * verified identical existing entry, checking its identity again is the entire operation. */
export function publishFiles(files: readonly OutputFile[]): Stats[] | false {
	const installed = new Map<string, Stats>();
	let done = false;
	try {
		for (const { staged, target, previous } of files) {
			if (previous) continue;
			try {
				installed.set(target, installExclusive(staged, target));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
				throw error;
			}
		}
		const identities: Stats[] = [];
		for (const { target, previous } of files) {
			const identity = previous ?? installed.get(target);
			if (!identity || !sameFile(identity, existingFile(target))) return false;
			identities.push(identity);
		}
		done = true;
		return identities;
	} finally {
		if (!done) for (const [path, ours] of installed) releaseClaim(path, ours);
	}
}
