// Imported project files are replaceable directory entries. Their shared bytes live on a read-only inode.
import {
	type BigIntStats,
	chmodSync,
	constants,
	linkSync,
	lstatSync,
	mkdirSync,
	renameSync,
	rmSync,
} from "node:fs";
import { copyFile, open } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Hard links are unavailable between volumes and on some filesystems. A private project copy still works. */
export function cannotHardLink(error: unknown): boolean {
	return [
		"EXDEV",
		"EMLINK",
		"ENOTSUP",
		"EOPNOTSUPP",
		"ENOSYS",
		"EPERM",
	].includes((error as NodeJS.ErrnoException).code ?? "");
}

function objectsDirectory(workspace: string): string {
	mkdirSync(workspace, { recursive: true, mode: 0o700 });
	let dir = workspace;
	for (const name of ["assets", "objects"]) {
		dir = join(dir, name);
		try {
			mkdirSync(dir, { mode: 0o700 });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			if (!lstatSync(dir).isDirectory())
				throw new Error(`workspace asset directory is invalid: ${dir}`);
		}
	}
	return dir;
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
	return (
		a.dev === b.dev &&
		a.ino === b.ino &&
		a.size === b.size &&
		a.mtimeNs === b.mtimeNs
	);
}

async function digestOf(file: string): Promise<string> {
	const hash = new Bun.CryptoHasher("sha256");
	const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		for await (const chunk of handle.createReadStream({ autoClose: false }))
			hash.update(chunk);
	} finally {
		await handle.close();
	}
	return hash.digest("hex");
}

/** Another importer may have finished sharing this very project file while we were copying or hashing it. */
async function checkReplacedSource(
	file: string,
	object: string,
	sha256: string,
): Promise<void> {
	const now = lstatSync(file, { bigint: true });
	const stored = lstatSync(object, { bigint: true, throwIfNoEntry: false });
	if (
		stored?.isFile() &&
		sameFile(now, stored) &&
		(stored.mode & 0o222n) === 0n &&
		(await digestOf(file)) === sha256
	)
		return;
	throw new Error(`workspace asset changed while being stored: ${file}`);
}

/** Share an ordinary, completed project file. The optional digest belongs to the caller's validated input. */
export async function shareAssetFile(
	file: string,
	workspaceRoot: string,
	digest?: string,
	link: typeof linkSync = linkSync,
): Promise<void> {
	const source = lstatSync(file, { bigint: true });
	if (!source.isFile())
		throw new Error(`workspace asset is not a regular file: ${file}`);
	const sha256 = digest ?? (await digestOf(file));
	if (!/^[0-9a-f]{64}$/.test(sha256))
		throw new Error("invalid workspace asset digest");
	const objects = objectsDirectory(workspaceRoot);
	const object = join(objects, sha256);
	let published: BigIntStats | undefined;
	if (!lstatSync(object, { throwIfNoEntry: false })) {
		// Publish a fully written, private inode. Making the caller's inode read-only could change other hard
		// links outside this project. FICLONE is cheap on APFS and copyFile falls back to copying elsewhere.
		const staged = join(objects, `.asset-${crypto.randomUUID()}.tmp`);
		try {
			await copyFile(
				file,
				staged,
				constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL,
			);
			if (!sameFile(source, lstatSync(file, { bigint: true })))
				return checkReplacedSource(file, object, sha256);
			chmodSync(staged, 0o444);
			try {
				link(staged, object);
				published = lstatSync(staged, { bigint: true });
			} catch (error) {
				if (cannotHardLink(error)) return;
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}
		} finally {
			rmSync(staged, { force: true });
		}
	}
	// Verify a pre-existing object, including one published by another worker while our copy was in flight.
	const current = lstatSync(object, { bigint: true });
	if (!current.isFile())
		throw new Error(`workspace asset object is invalid: ${object}`);
	if (sameFile(current, source) && (current.mode & 0o222n) === 0n) return;
	// The freshly published inode already has the digest of the source. An existing inode still needs a read.
	if (!published || !sameFile(current, published)) {
		if ((await digestOf(object)) !== sha256)
			throw new Error(`workspace asset object is invalid: ${object}`);
	}
	const linked = join(dirname(file), `.asset-${crypto.randomUUID()}.tmp`);
	try {
		try {
			link(object, linked);
		} catch (error) {
			if (cannotHardLink(error)) return;
			throw error;
		}
		if (!sameFile(current, lstatSync(linked, { bigint: true })))
			throw new Error(`workspace asset changed while being linked: ${file}`);
		if (!sameFile(source, lstatSync(file, { bigint: true })))
			return checkReplacedSource(file, object, sha256);
		if ((current.mode & 0o222n) !== 0n) chmodSync(linked, 0o444);
		renameSync(linked, file);
	} finally {
		rmSync(linked, { force: true });
	}
}
