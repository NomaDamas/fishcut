// Reading a file inside a folder without ever leaving it: no link at any level, no second name (hard link) of a file
// that lives elsewhere, no device or pipe, and no more bytes than asked for.
import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	openSync,
	readFileSync,
	realpathSync,
	type Stats,
} from "node:fs";
import { join } from "node:path";
import { isPortablePath } from "@fishcut/core/kernel";

export class PlainFileError extends Error {
	constructor(
		readonly code: "bad_path" | "not_found" | "not_plain" | "too_large",
		message: string,
	) {
		super(message);
	}
}

/** The file at `path` under `root`, reached through real folders only. `root` itself may be a link. */
export function plainFile(
	root: string,
	path: string,
): { readonly file: string; readonly stat: Stats } {
	if (!isPortablePath(path) || /\p{Cc}/u.test(path))
		throw new PlainFileError(
			"bad_path",
			"The path must be relative, with / between names and no ..",
		);
	let file = realpathSync(root);
	let stat: Stats | undefined;
	const parts = path.split("/");
	for (const [i, part] of parts.entries()) {
		file = join(file, part);
		stat = lstatSync(file, { throwIfNoEntry: false });
		if (!stat) throw new PlainFileError("not_found", `${path} does not exist`);
		const last = i === parts.length - 1;
		if (last ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())
			throw new PlainFileError(
				"not_plain",
				`${path} is not an ordinary file in ordinary folders (links are refused)`,
			);
	}
	return { file, stat: stat as Stats };
}

export function readPlainFile(
	root: string,
	path: string,
	maxBytes: number,
): Buffer {
	const { file, stat } = plainFile(root, path);
	const fd = openSync(
		file,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const now = fstatSync(fd);
		if (!now.isFile() || now.ino !== stat.ino || now.dev !== stat.dev)
			throw new PlainFileError(
				"not_plain",
				`${path} changed while it was read`,
			);
		if (now.size > maxBytes)
			throw new PlainFileError(
				"too_large",
				`${path} has ${now.size} bytes; at most ${maxBytes} are read`,
			);
		return readFileSync(fd);
	} finally {
		closeSync(fd);
	}
}
