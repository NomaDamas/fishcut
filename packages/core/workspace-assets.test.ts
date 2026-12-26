import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { shareAssetFile } from "./workspace-assets.ts";

let root: string;
let workspace: string;
let object: string;
const digest = new Bun.CryptoHasher("sha256").update("clip").digest("hex");
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "fc-ws-asset."));
	workspace = join(root, "workspace");
	object = join(workspace, "assets", "objects", digest);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("two concurrent imports share a read-only inode while the source of an old hard link stays editable", async () => {
	const source = join(root, "original");
	const one = join(root, "one");
	const two = join(root, "two");
	writeFileSync(source, "clip");
	linkSync(source, one);
	writeFileSync(two, "clip");
	await Promise.all([
		shareAssetFile(one, workspace),
		shareAssetFile(one, workspace),
		shareAssetFile(two, workspace),
	]);
	expect(statSync(one).ino).toBe(statSync(object).ino);
	expect(statSync(two).ino).toBe(statSync(object).ino);
	expect(statSync(object).mode & 0o222).toBe(0);
	expect(statSync(source).mode & 0o200).toBeTruthy();
	writeFileSync(source, "updated");
	expect(readFileSync(one, "utf8")).toBe("clip");
	expect(readdirSync(dirname(object))).toEqual([digest]);
});

test("corrupt regular files, dangling links, and links to matching bytes cannot supply shared content", async () => {
	const file = join(root, "clip");
	writeFileSync(file, "clip");
	mkdirSync(dirname(object), { recursive: true });
	writeFileSync(object, "junk");
	chmodSync(object, 0o444);
	await expect(shareAssetFile(file, workspace, digest)).rejects.toThrow(
		"invalid",
	);
	rmSync(object);
	symlinkSync(join(root, "absent"), object);
	await expect(shareAssetFile(file, workspace)).rejects.toThrow("invalid");
	rmSync(object);
	symlinkSync(file, object);
	await expect(shareAssetFile(file, workspace)).rejects.toThrow("invalid");
	expect(readFileSync(file, "utf8")).toBe("clip");
});

test("the object directories must be real directories inside the workspace", async () => {
	const file = join(root, "clip");
	const outside = join(root, "outside");
	writeFileSync(file, "clip");
	mkdirSync(workspace);
	mkdirSync(outside);
	symlinkSync(outside, join(workspace, "assets"));
	await expect(shareAssetFile(file, workspace)).rejects.toThrow(
		"directory is invalid",
	);
	expect(readdirSync(outside)).toEqual([]);
	expect(readFileSync(file, "utf8")).toBe("clip");
});

test("a project on a different volume keeps its verified copy", async () => {
	const file = join(root, "clip");
	writeFileSync(file, "clip");
	const inode = statSync(file).ino;
	await shareAssetFile(file, workspace, undefined, (from, to) => {
		if (from === object)
			throw Object.assign(new Error("different devices"), { code: "EXDEV" });
		linkSync(from, to);
	});
	expect(statSync(file).ino).toBe(inode);
	expect(readFileSync(file, "utf8")).toBe("clip");
	expect(readFileSync(object, "utf8")).toBe("clip");
	expect(existsSync(object)).toBe(true);
});
