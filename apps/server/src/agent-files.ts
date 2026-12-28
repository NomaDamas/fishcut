// How the chat's file tools open what was decided and nothing else (#2572). A command that runs in the background can
// put a link in the place of a folder between the decision and the open. The decided path is fully resolved, so any link
// in it now was put there since: macOS refuses such an open itself (O_NOFOLLOW_ANY), before a file is made or emptied.
import { dlopen, FFIType } from "bun:ffi";
import { closeSync, constants, lstatSync, openSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { entry, within } from "./agent-places.ts";

/** `O_NOFOLLOW_ANY` of macOS's fcntl.h: no link in any part of the path. `O_NOFOLLOW` looks at the last part only. */
const NO_LINKS =
	process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW;

export const moved = () =>
	new Error("The file or a folder above it was replaced. Call the tool again.");
const refusedLink = (error: unknown) =>
	(error as NodeJS.ErrnoException).code === "ELOOP" ? moved() : error;

/** The decided file, opened once: reading and writing go through the same descriptor. */
export class DecidedFile {
	#handle: Promise<FileHandle> | undefined;
	constructor(
		private readonly path: string,
		private readonly flags: number,
	) {}

	open(): Promise<FileHandle> {
		this.#handle ??= open(
			this.path,
			this.flags | NO_LINKS | constants.O_NONBLOCK,
			0o666,
		).catch((error) => {
			throw refusedLink(error);
		});
		return this.#handle;
	}
	/** The file as it was when opened, so one that grows still ends. */
	async *chunks(signal: AbortSignal | undefined): AsyncIterable<Uint8Array> {
		const handle = await this.open();
		const { size } = await handle.stat();
		yield* handle.createReadStream({
			start: 0,
			...(size > 0 ? { end: size - 1 } : {}),
			...(signal ? { signal } : {}),
			autoClose: false,
		});
	}
	/** `linked`: it had another name when it was decided, so it may have one now. */
	async replace(content: string, linked: boolean): Promise<void> {
		const handle = await this.open();
		const file = await handle.stat();
		if (!file.isFile() || (file.nlink > 1 && !linked)) throw moved();
		// Emptied only now: the open does not (no O_TRUNC), since a file with another name opens too.
		await handle.truncate(0);
		const bytes = Buffer.from(content, "utf8");
		for (let at = 0; at < bytes.length; )
			at += (await handle.write(bytes, at, bytes.length - at, at)).bytesWritten;
	}
	async close(): Promise<void> {
		await this.#handle?.then(
			(handle) => handle.close(),
			() => {},
		);
	}
}

const mkdirat = (() => {
	let found: ((parent: number, name: string) => void) | undefined;
	return () => {
		if (found) return found;
		const { symbols } = dlopen(
			process.platform === "darwin"
				? "/usr/lib/libSystem.B.dylib"
				: "libc.so.6",
			{
				mkdirat: {
					args: [FFIType.i32, FFIType.ptr, FFIType.u16],
					returns: FFIType.i32,
				},
			},
		);
		found = (parent, name) =>
			void symbols.mkdirat(parent, Buffer.from(`${name}\0`), 0o777);
		return found;
	};
})();

/**
 * Makes the missing folders down to `folder`, one at a time, each in its open parent: whatever is put in the way
 * meanwhile, no folder appears anywhere else.
 */
export function makeFolders(folder: string): void {
	const missing: string[] = [];
	let at = folder;
	for (; !entry(at) && dirname(at) !== at; at = dirname(at))
		missing.unshift(basename(at));
	const enter = (path: string) => {
		try {
			return openSync(
				path,
				constants.O_RDONLY | constants.O_DIRECTORY | NO_LINKS,
			);
		} catch (error) {
			throw refusedLink(error);
		}
	};
	let parent = enter(at);
	try {
		for (const name of missing) {
			mkdirat()(parent, name);
			at = join(at, name);
			const next = enter(at); // fails when it could not be made
			closeSync(parent);
			parent = next;
		}
	} finally {
		closeSync(parent);
	}
}

/**
 * Runs something that opens `path` by its name (`ls`, and the programs behind `grep` and `find`) and gives its result
 * only when no folder on the way moved meanwhile. Moving a folder changes the time in its own entry (ctime), which no
 * program can set, so one that was swapped and put back shows too. Only the folders below `root` can be moved from the
 * sandbox. A folder that gets a new file looks the same as a moved one, hence the second and third try.
 */
export async function steadily<T>(
	root: string | undefined,
	path: string,
	run: () => Promise<T>,
): Promise<T> {
	const look = () => {
		if (!root || !within(root, path)) return "";
		let at = root;
		return relative(root, path)
			.split(sep)
			.filter(Boolean)
			.map((name) => {
				at = join(at, name);
				const it = lstatSync(at, { bigint: true, throwIfNoEntry: false });
				if (it?.isSymbolicLink()) throw moved();
				return `${it?.dev}:${it?.ino}:${it?.ctimeNs}`;
			})
			.join("/");
	};
	for (let left = 2; ; left--) {
		const before = look();
		const outcome = await run().then(
			(value) => ({ value }),
			(error: unknown) => ({ error }),
		);
		if (look() !== before) {
			if (left) continue;
			throw moved();
		}
		if ("error" in outcome) throw outcome.error;
		return outcome.value;
	}
}
