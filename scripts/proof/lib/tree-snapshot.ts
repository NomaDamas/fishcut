// A snapshot of a folder tree to prove it was not touched: every file's size and sha256. Folders and empty
// folders count too (a file created in a reference folder shows up as `added`). Library only.
//   const before = snapshotTree(dir); ...; diffSnapshots(before, snapshotTree(dir)) -> [] when unchanged
// Files over `maxHashBytes` (default 64 MB) are fingerprinted by size and mtime instead of content, so a real
// project folder with big assets stays cheap to check; the entry says which one it used.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type TreeSnapshot = ReadonlyMap<string, string>;

export function snapshotTree(
	root: string,
	options: { maxHashBytes?: number } = {},
): TreeSnapshot {
	const limit = options.maxHashBytes ?? 64 * 1024 * 1024;
	const out = new Map<string, string>();
	const walk = (dir: string, rel: string): void => {
		for (const name of readdirSync(dir).sort()) {
			const path = join(dir, name);
			const key = rel === "" ? name : `${rel}/${name}`;
			const st = lstatSync(path);
			if (st.isDirectory()) {
				out.set(`${key}/`, "dir");
				walk(path, key);
			} else if (st.isSymbolicLink()) out.set(key, "symlink");
			else if (st.size <= limit)
				out.set(
					key,
					`${st.size}:sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`,
				);
			else out.set(key, `${st.size}:mtime:${Math.round(st.mtimeMs)}`);
		}
	};
	walk(root, "");
	return out;
}

/** What differs between two snapshots, one line per path (empty = identical). */
export function diffSnapshots(a: TreeSnapshot, b: TreeSnapshot): string[] {
	const out: string[] = [];
	for (const [key, value] of a) {
		const other = b.get(key);
		if (other === undefined) out.push(`removed ${key}`);
		else if (other !== value) out.push(`changed ${key}`);
	}
	for (const key of b.keys()) if (!a.has(key)) out.push(`added ${key}`);
	return out;
}
