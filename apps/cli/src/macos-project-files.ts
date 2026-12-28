// Darwin's copyfile.h and sys/xattr.h. Loaded only by workspace adoption on macOS. A killed CLI also stops
// the in-process copy; a retry can safely reuse the journal's staging directory without a surviving copier.
import { dlopen } from "bun:ffi";
import { linkSync, lstatSync } from "node:fs";
import { join } from "node:path";

const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
	copyfile: { args: ["cstring", "cstring", "ptr", "u32"], returns: "i32" },
	listxattr: { args: ["cstring", "ptr", "usize", "i32"], returns: "i64" },
	getxattr: {
		args: ["cstring", "cstring", "ptr", "usize", "u32", "i32"],
		returns: "i64",
	},
});
const COPYFILE_ALL = 0xf;
const COPYFILE_RECURSIVE = 1 << 15;
const COPYFILE_NOFOLLOW = (1 << 18) | (1 << 19);
const XATTR_NOFOLLOW = 1;
const cString = (value: string) => Buffer.from(`${value}\0`);

export function copyProject(from: string, to: string): void {
	// A trailing slash copies the contents and directory metadata into the existing journal-owned inode.
	const result = symbols.copyfile(
		cString(`${from}/`),
		cString(to),
		null,
		COPYFILE_ALL | COPYFILE_RECURSIVE | COPYFILE_NOFOLLOW,
	);
	if (result !== 0)
		throw new Error(
			`original retained: macOS could not copy ${from} to ${to} with its metadata`,
		);
}

function names(path: string): string[] {
	const file = cString(path);
	const size = Number(symbols.listxattr(file, null, 0, XATTR_NOFOLLOW));
	if (size === 0) return [];
	if (size < 0)
		throw new Error(`cannot read macOS extended attributes at ${path}`);
	const value = Buffer.allocUnsafe(size);
	if (Number(symbols.listxattr(file, value, size, XATTR_NOFOLLOW)) !== size)
		throw new Error(
			`macOS extended attributes changed or could not be read at ${path}`,
		);
	// Names are UTF-8 and NUL-delimited; spaces and newlines are valid in an attribute name.
	return value.toString("utf8", 0, size - 1).split("\0");
}

function digest(path: string, name: string): string {
	const file = cString(path),
		attr = cString(name);
	const size = Number(symbols.getxattr(file, attr, null, 0, 0, XATTR_NOFOLLOW));
	if (size < 0)
		throw new Error(`cannot read macOS attribute ${name} at ${path}`);
	const bytes = Buffer.allocUnsafe(size);
	if (
		size &&
		Number(symbols.getxattr(file, attr, bytes, size, 0, XATTR_NOFOLLOW)) !==
			size
	)
		throw new Error(
			`macOS attribute ${name} changed or could not be read at ${path}`,
		);
	return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/** All original attributes must be present on the destination, including those on a symlink rather than its target. */
export async function verifyAttributes(
	original: string,
	copy: string,
	hashFile: (path: string) => Promise<string>,
): Promise<void> {
	const before = names(original);
	if (!before.length) return;
	const after = new Set(names(copy));
	for (const name of before) {
		if (!after.has(name))
			throw new Error(
				`original retained because an extended attribute is missing (${name}): ${original}`,
			);
		// Named forks on regular files stream without an allocation or getxattr's 32-bit positioned-read limit.
		// For attributes on a symlink, the no-follow syscall always reads the link itself.
		const regularFork =
			name === "com.apple.ResourceFork" &&
			lstatSync(original).isFile() &&
			lstatSync(copy).isFile();
		const matches = regularFork
			? (await hashFile(join(original, "..namedfork", "rsrc"))) ===
				(await hashFile(join(copy, "..namedfork", "rsrc")))
			: digest(original, name) === digest(copy, name);
		if (!matches)
			throw new Error(
				`original retained because macOS attribute ${name} differs: ${original}`,
			);
	}
}

/** Finder tags, forks and other user attributes belong to this particular file, even when another file has the same bytes.
 * macOS may give every ordinary file a provenance attribute. Sharing is safe only if the candidate preserves its value. */
export function assetLink(
	file: string,
	shareableAccess: (path: string) => boolean,
): typeof linkSync | undefined {
	const provenance = "com.apple.provenance";
	const ordinary = (path: string): string | false | undefined => {
		const attributes = names(path);
		if (attributes.some((name) => name !== provenance)) return false;
		return attributes.length ? digest(path, provenance) : undefined;
	};
	const expected = ordinary(file);
	if (expected === false || !shareableAccess(file)) return undefined;
	const owner = lstatSync(file);
	return (candidate, to) => {
		if (typeof candidate !== "string")
			throw new TypeError("workspace asset path must be a string");
		const stored = lstatSync(candidate);
		if (
			stored.uid !== owner.uid ||
			stored.gid !== owner.gid ||
			!shareableAccess(candidate) ||
			ordinary(candidate) !== expected ||
			ordinary(file) !== expected
		)
			// shareAssetFile keeps the original private when this inode cannot supply a compatible hard link.
			throw Object.assign(new Error("workspace asset metadata differs"), {
				code: "ENOTSUP",
			});
		linkSync(candidate, to);
	};
}
