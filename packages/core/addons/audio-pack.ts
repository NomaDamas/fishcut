// The shared audio pack's install, link and check (README.md next to this file, docs/glossary.md 애드온; #2265): the one
// implementation that `fishcut library install|link|check` runs, in fishcut.app and in a checkout (./fishcut sends those
// three here; `library pack`, which makes a pack, stays in scripts/tools/library_pack.py). Node only, bun's standard
// library and the `gh` program for the download; no Python.
//   - pack.json (next to the audio index) pins the release: tag, archive name, its sha256 and size, and every file's
//     path, size and sha256. It must name exactly the rows of index.jsonl (readPackManifest).
//   - install puts the verified files into the data folder's audio-pack addon <addons>/audio-pack/<key>. The source is
//     a local archive (--archive), else this checkout's own verified files from before the data folder (no network),
//     else the pinned private release through gh. Everything is unpacked and checked in a new `.install-*` folder next
//     to the addon and moved there in one rename; what is already at the addon is never replaced.
//   - link makes a folder the person already has the addon: <addon>/{sfx,bgm,src} link to it. A real folder with files
//     is never replaced. Without a pack.json (a public export with its own index) it links into the checkout's audio
//     folder as before; never into a packed program folder (the app's is signed).
//   - check hashes every file the way the daemon finds it (libraryAudioFile: the addon, then next to the index).
// The archive is read as a stream: regular files only, each name and size checked against pack.json before its bytes
// are written, PAX headers for long or non-ASCII names (library_pack.py writes PAX), no links or other entries.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	closeSync,
	copyFileSync,
	createReadStream,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { createGunzip } from "node:zlib";
import contract from "./addons.json" with { type: "json" };
import {
	addonDir,
	audioPackDir,
	audioPackKey,
	libraryAudioFile,
} from "./index.ts";

const PACK = contract.addons["audio-pack"];
/** The repository the release is downloaded from, whatever former name a pack.json says (they all moved here). */
export const AUDIO_PACK_REPOSITORY = PACK.repository;
const REPOSITORIES = new Set([PACK.repository, ...PACK.former_repositories]);
/** What `library link` connects: the sound folders and the original-source folder of an index. */
const LINKED = ["sfx", "bgm", "src"] as const;

/** A pack or an install that would replace the person's data; the message says what to do. */
export class AudioPackError extends Error {
	/** The release could not be downloaded: the caller names the ways without it (link, --archive). */
	readonly download: boolean;
	constructor(message: string, options: { download?: boolean } = {}) {
		super(message);
		this.download = options.download ?? false;
	}
}

export interface PackFile {
	readonly id: string;
	readonly path: string;
	readonly byteLength: number;
	readonly sha256: string;
	readonly license: string;
}

export interface PackManifest {
	readonly tag: string;
	readonly asset: string;
	readonly sha256: string;
	readonly byteLength: number;
	readonly repository: string;
	readonly files: readonly PackFile[];
}

const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const ASSET = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.tar\.gz$/;
const HEX64 = /^[0-9a-f]{64}$/;
const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const matches = (v: unknown, shape: RegExp): v is string =>
	typeof v === "string" && shape.test(v);
const isSize = (v: unknown): v is number =>
	typeof v === "number" && Number.isInteger(v) && v > 0;

/** A pack path: `sfx/...` or `bgm/...`, already normal (no empty, `.` or `..` part), no `\`, `:` or NUL. */
function packPath(value: unknown): string {
	if (typeof value !== "string" || /[\\:\0]/.test(value))
		throw new AudioPackError("Invalid audio pack path");
	const parts = value.split("/");
	if (
		parts.length < 2 ||
		(parts[0] !== "sfx" && parts[0] !== "bgm") ||
		parts.some((p) => p === "" || p === "." || p === "..")
	)
		throw new AudioPackError(`Invalid audio pack path: ${value}`);
	return value;
}

/** The rows of the audio index, not yet parsed; undefined without an index. */
function indexLines(audioDir: string): string[] | undefined {
	const index = join(audioDir, "index.jsonl");
	if (!existsSync(index)) return undefined;
	return readFileSync(index, "utf8")
		.split("\n")
		.filter((line) => line.trim());
}

/** id -> [path without `audio/`, license] of every row of the audio index next to pack.json. */
function indexEntries(audioDir: string): Map<string, [string, string]> {
	const lines = indexLines(audioDir);
	if (!lines)
		throw new AudioPackError(
			"No packages/core/library/audio/index.jsonl. Public exports use their own sounds; see packages/core/library/README.md",
		);
	const entries = new Map<string, [string, string]>();
	const paths = new Set<string>();
	for (const line of lines) {
		const row: unknown = JSON.parse(line);
		if (!isRecord(row))
			throw new AudioPackError("Audio index contains an invalid entry");
		const { id, path = "" } = row;
		if (
			typeof id !== "string" ||
			!id ||
			entries.has(id) ||
			typeof path !== "string" ||
			!path.startsWith("audio/")
		)
			throw new AudioPackError(
				"Audio index contains an invalid or duplicate entry",
			);
		const rel = packPath(path.slice("audio/".length));
		paths.add(rel);
		entries.set(id, [rel, String(row.license ?? "unknown")]);
	}
	if (entries.size === 0 || paths.size !== entries.size)
		throw new AudioPackError(
			"Audio index is empty or contains duplicate paths",
		);
	return entries;
}

/**
 * The pack.json next to the audio index in `audioDir`, every field checked and its files equal to the index rows
 * (ids, paths, licenses). Throws AudioPackError: no pack.json (a public export), an invalid one, or one for another index.
 */
export function readPackManifest(audioDir: string): PackManifest {
	const file = join(audioDir, PACK.manifest);
	if (!existsSync(file))
		throw new AudioPackError(
			"No shared audio pack in this program folder. See packages/core/library/README.md for indexing your own sounds",
		);
	let data: unknown;
	try {
		data = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		throw new AudioPackError("Invalid shared audio pack manifest");
	}
	if (
		!isRecord(data) ||
		data.schema !== PACK.pack_schema ||
		typeof data.repository !== "string" ||
		!REPOSITORIES.has(data.repository) ||
		!matches(data.tag, NAME) ||
		!matches(data.asset, ASSET) ||
		!matches(data.sha256, HEX64) ||
		!isSize(data.byteLength) ||
		data.byteLength >= 2 ** 31 ||
		!Array.isArray(data.files) ||
		data.files.length === 0
	)
		throw new AudioPackError("Invalid shared audio pack manifest");
	const files: PackFile[] = [];
	const ids = new Set<string>();
	const paths = new Set<string>();
	for (const entry of data.files as unknown[]) {
		if (!isRecord(entry)) throw new AudioPackError("Invalid audio pack file");
		const path = packPath(entry.path);
		const { id, byteLength, sha256 } = entry;
		if (
			typeof id !== "string" ||
			ids.has(id) ||
			paths.has(path) ||
			!isSize(byteLength) ||
			!matches(sha256, HEX64)
		)
			throw new AudioPackError("Invalid or duplicate audio pack file");
		ids.add(id);
		paths.add(path);
		files.push({
			id,
			path,
			byteLength,
			sha256,
			license: String(entry.license ?? "unknown"),
		});
	}
	const index = indexEntries(audioDir);
	const same =
		index.size === files.length &&
		files.every((f) => {
			const row = index.get(f.id);
			return row !== undefined && row[0] === f.path && row[1] === f.license;
		});
	if (!same)
		throw new AudioPackError(
			"Audio pack does not match this program folder's index. Update the checkout and its pack together",
		);
	return {
		tag: data.tag,
		asset: data.asset,
		sha256: data.sha256,
		byteLength: data.byteLength,
		repository: data.repository,
		files,
	};
}

/** The sha256 of a file, read as a stream. */
export async function fileSha256(path: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest("hex");
}

const statOf = (path: string) => {
	try {
		return statSync(path);
	} catch {
		return undefined;
	}
};
const lstatOf = (path: string) => {
	try {
		return lstatSync(path);
	} catch {
		return undefined;
	}
};

/** The file at `path` has the bytes of the pack's. */
const isPackFile = async (path: string, f: PackFile) =>
	statSync(path).size === f.byteLength && (await fileSha256(path)) === f.sha256;

/** `missing <path>` or `changed <path>` for every pack file `folder` lacks or holds with other bytes; [] when all match. */
export async function packProblems(
	folder: string,
	manifest: PackManifest,
): Promise<string[]> {
	const problems: string[] = [];
	for (const f of manifest.files) {
		const file = join(folder, f.path);
		if (!statOf(file)?.isFile()) problems.push(`missing ${f.path}`);
		else if (!(await isPackFile(file, f))) problems.push(`changed ${f.path}`);
	}
	return problems;
}

const unexpected = () =>
	new AudioPackError(
		"Audio archive has unexpected files, sizes or links; nothing was installed",
	);

/** An octal tar number field (NUL or space padded); base-256 and other values are refused. */
function octal(field: Buffer): number {
	const text = field
		.toString("latin1")
		.replace(/[\0 ]+$/, "")
		.trim();
	if (!/^[0-7]*$/.test(text)) throw unexpected();
	return text ? Number.parseInt(text, 8) : 0;
}

/** The records of a PAX header (`<length> <key>=<value>\n`). */
function paxRecords(data: Buffer): Map<string, string> {
	const out = new Map<string, string>();
	let at = 0;
	while (at < data.length) {
		const space = data.indexOf(0x20, at);
		const length =
			space === -1 ? Number.NaN : Number(data.toString("latin1", at, space));
		if (!Number.isInteger(length) || length <= 0 || at + length > data.length)
			throw unexpected();
		const record = data.toString("utf8", space + 1, at + length - 1);
		const eq = record.indexOf("=");
		if (eq === -1) throw unexpected();
		out.set(record.slice(0, eq), record.slice(eq + 1));
		at += length;
	}
	return out;
}

/** A NUL-terminated text of a tar header. */
function text(field: Buffer): string {
	const end = field.indexOf(0);
	return field.toString("utf8", 0, end === -1 ? field.length : end);
}

interface TarHeader {
	readonly type: string;
	readonly name: string;
	readonly size: number;
}

/** One 512-byte tar header; a block of zeros is the end of the archive. */
function tarHeader(block: Buffer): TarHeader | undefined {
	if (block.every((b) => b === 0)) return undefined;
	let sum = 0;
	for (let i = 0; i < 512; i++)
		sum += i >= 148 && i < 156 ? 0x20 : (block[i] ?? 0);
	if (octal(block.subarray(148, 156)) !== sum) throw unexpected();
	const prefix =
		block.toString("latin1", 257, 262) === "ustar"
			? text(block.subarray(345, 500))
			: "";
	const name = text(block.subarray(0, 100));
	return {
		type: String.fromCharCode(block[156] ?? 0),
		name: prefix ? `${prefix}/${name}` : name,
		size: octal(block.subarray(124, 136)),
	};
}

/**
 * Unpacks the pinned archive into the new folder `destination`: the archive's size and sha256 must be the pack's, every
 * entry a regular file whose name is a pack path (each once) and whose size is that file's, and every pack file must
 * come; then every written file is hashed. Throws AudioPackError and leaves the half-written folder to the caller.
 */
export async function unpackPack(
	archive: string,
	destination: string,
	manifest: PackManifest,
): Promise<void> {
	const st = statOf(archive);
	const pinned = `pack.json pins ${manifest.asset} of ${manifest.tag}: ${manifest.byteLength} bytes, sha256 ${manifest.sha256.slice(0, 12)}`;
	if (!st?.isFile())
		throw new AudioPackError(
			`Audio archive checksum mismatch: ${archive} is not a file (${pinned}); nothing was installed`,
		);
	const sha256 = await fileSha256(archive);
	if (st.size !== manifest.byteLength || sha256 !== manifest.sha256)
		throw new AudioPackError(
			`Audio archive checksum mismatch: ${archive} is ${st.size} bytes, sha256 ${sha256.slice(0, 12)}, but ${pinned}; nothing was installed`,
		);
	const expected = new Map(manifest.files.map((f) => [f.path, f]));
	const written = new Set<string>();
	const stream = createReadStream(archive).pipe(createGunzip());
	const chunks = (stream as AsyncIterable<Buffer>)[Symbol.asyncIterator]();
	let buffer: Buffer = Buffer.alloc(0);
	/** Hands on the next `size` bytes in the pieces they come in; an archive that ends before them is refused. */
	const read = async (size: number, take: (piece: Buffer) => void) => {
		for (let left = size; left > 0; ) {
			if (!buffer.length) {
				const next = await chunks.next();
				if (next.done) throw unexpected();
				buffer = next.value;
			}
			const piece = buffer.subarray(0, left);
			take(piece);
			buffer = buffer.subarray(piece.length);
			left -= piece.length;
		}
	};
	const bytes = async (size: number) => {
		const parts: Buffer[] = [];
		await read(size, (piece) => parts.push(piece));
		return Buffer.concat(parts);
	};
	const padding = (size: number) => bytes((512 - (size % 512)) % 512);
	let pax: Map<string, string> | undefined;
	try {
		for (;;) {
			const header = tarHeader(await bytes(512));
			if (!header) break;
			if (header.type === "x") {
				if (pax || header.size > 1 << 20) throw unexpected();
				pax = paxRecords(await bytes(header.size));
				await padding(header.size);
				continue;
			}
			const name = pax?.get("path") ?? header.name;
			const size = Number(pax?.get("size") ?? header.size);
			pax = undefined;
			const want = expected.get(name);
			// a regular file of the pack, once, with its pinned size; links, folders and anything else are refused
			if (
				(header.type !== "0" && header.type !== "\0") ||
				!want ||
				written.has(name) ||
				size !== want.byteLength
			)
				throw unexpected();
			written.add(name);
			const output = join(destination, want.path);
			mkdirSync(dirname(output), { recursive: true });
			const fd = openSync(output, "wx");
			try {
				await read(size, (piece) => writeSync(fd, piece));
			} finally {
				closeSync(fd);
			}
			await padding(size);
		}
	} catch (error) {
		if (error instanceof AudioPackError) throw error;
		throw new AudioPackError("Invalid audio archive; nothing was installed");
	} finally {
		stream.destroy();
	}
	if (written.size !== expected.size) throw unexpected();
	const problems = await packProblems(destination, manifest);
	if (problems.length)
		throw new AudioPackError(
			`Audio file checksum mismatch: ${problems[0]}; nothing was installed`,
		);
}

/** What `gh` answered: exit code (null when it timed out or was killed) and its output. */
export interface GhResult {
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
}
/** Runs gh with these arguments; null when there is no gh. */
export type Gh = (
	args: readonly string[],
	timeoutMs: number,
) => GhResult | null;

/** Runs the `gh` on PATH. */
export const runGh: Gh = (args, timeoutMs) => {
	if (!Bun.which("gh", { PATH: process.env.PATH ?? "" })) return null;
	const r = spawnSync("gh", [...args], {
		encoding: "utf8",
		timeout: timeoutMs,
	});
	return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

/** The release could not be had; the caller names the ways without it. */
const noDownload = (message: string) =>
	new AudioPackError(message, { download: true });

/**
 * Downloads the pinned release archive with gh into `destination` and returns its path. The release is only ever taken
 * from the private development repository (whatever former name pack.json says), and only while gh can see it is
 * private. A release that is not there says so (gh: release not found).
 */
export function downloadPack(
	manifest: PackManifest,
	destination: string,
	gh: Gh = runGh,
): string {
	const repo = AUDIO_PACK_REPOSITORY;
	const visible = gh(["api", `repos/${repo}`, "--jq", ".private"], 60_000);
	if (!visible)
		throw noDownload(
			"GitHub CLI is required: install gh, run gh auth login, then retry library install",
		);
	if (visible.code !== 0 || visible.stdout.trim() !== "true")
		throw noDownload(
			`Cannot access private ${repo}. Check gh auth status and ask the owner for repository access`,
		);
	const got = gh(
		[
			"release",
			"download",
			manifest.tag,
			"--repo",
			repo,
			"--pattern",
			manifest.asset,
			"--dir",
			destination,
		],
		300_000,
	);
	if (got?.code !== 0) {
		if (got && /release not found/i.test(got.stderr))
			throw noDownload(
				`The release ${manifest.tag} that pack.json pins is not published in ${repo} (gh: release not found); nothing was installed`,
			);
		throw noDownload(
			`Could not download audio release ${manifest.tag}. Check repository access and retry`,
		);
	}
	return join(destination, manifest.asset);
}

/** The folder, or its sfx/, bgm/ or src/, is a link to a folder of the person's own (`library link`). */
function linked(folder: string): boolean {
	return [folder, ...LINKED.map((n) => join(folder, n))].some(
		(p) => lstatOf(p)?.isSymbolicLink() ?? false,
	);
}

const present = (path: string) => lstatOf(path) !== undefined;

export interface InstallOptions {
	/** The audio folder whose pack.json and index.jsonl pin the pack (the program folder's packages/core/library/audio). */
	readonly audioDir: string;
	readonly env?: NodeJS.ProcessEnv;
	/** A local copy of the release archive; without it, a verified checkout copy, else the release through gh. */
	readonly archive?: string;
	readonly gh?: Gh;
	/** Tests: the download, and the move that publishes the install (to race another installer). */
	readonly download?: (manifest: PackManifest, destination: string) => string;
	readonly rename?: (from: string, to: string) => void;
}

export interface InstallResult {
	/** The data folder's audio-pack addon folder. */
	readonly dir: string;
	/** Where the files came from; `present` when a complete install or link was already there. */
	readonly source: "present" | "archive" | "checkout" | "release";
}

/**
 * Puts the verified pack into the data folder's audio-pack addon folder. What is already there is never replaced: a
 * complete install or link is kept as it is, an incomplete one is reported and kept.
 */
export async function installPack(
	opts: InstallOptions,
): Promise<InstallResult> {
	const env = opts.env ?? process.env;
	const manifest = readPackManifest(opts.audioDir);
	const target = addonDir("audio-pack", audioPackKey(manifest), env);
	if (present(target)) {
		const problems = await packProblems(target, manifest);
		if (!problems.length) return { dir: target, source: "present" };
		const what = linked(target)
			? "linked to your own audio folder"
			: "an incomplete or changed install";
		throw new AudioPackError(
			`${target} is ${what} (${problems[0]}); it was preserved. Check it with library check, or move it away and install again`,
		);
	}
	const raced = () =>
		new AudioPackError(
			`Another installation or link created ${target} while this one ran; it was preserved`,
		);
	mkdirSync(dirname(target), { recursive: true });
	const stage = mkdtempSync(join(dirname(target), ".install-"));
	try {
		const payload = join(stage, "audio");
		mkdirSync(payload);
		let source: InstallResult["source"];
		if (
			!opts.archive &&
			!(await packProblems(opts.audioDir, manifest)).length
		) {
			// a checkout's own verified files from before the data folder: copied, no network
			for (const f of manifest.files) {
				mkdirSync(dirname(join(payload, f.path)), { recursive: true });
				copyFileSync(join(opts.audioDir, f.path), join(payload, f.path));
			}
			const problems = await packProblems(payload, manifest);
			if (problems.length)
				throw new AudioPackError(
					`Audio file checksum mismatch while copying: ${problems[0]}; nothing was installed`,
				);
			source = "checkout";
		} else {
			const archive = opts.archive
				? resolve(expandHome(opts.archive))
				: (opts.download ?? ((m, d) => downloadPack(m, d, opts.gh)))(
						manifest,
						stage,
					);
			await unpackPack(archive, payload, manifest);
			source = opts.archive ? "archive" : "release";
		}
		// another install or link may have published this same version while this one ran
		if (present(target)) {
			if ((await packProblems(target, manifest)).length) throw raced();
			return { dir: target, source: "present" };
		}
		try {
			(opts.rename ?? renameSync)(payload, target);
		} catch (error) {
			// a concurrently published, complete copy of this exact pack is the same install
			if (
				!statOf(target)?.isDirectory() ||
				(await packProblems(target, manifest)).length
			)
				throw error instanceof AudioPackError ? error : raced();
		}
		return { dir: target, source };
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}

function expandHome(path: string): string {
	if (path === "~") return homedir();
	if (path.startsWith("~/")) return join(homedir(), path.slice(2));
	return path;
}

const real = (path: string): string => {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
};

export interface LinkLine {
	/** The link (in the addon, or in the checkout's audio folder without a pack.json). */
	readonly link: string;
	readonly to: string;
	readonly already: boolean;
}

export interface LinkResult {
	/** Where the links are: the audio-pack addon folder, or the audio folder itself without a pack.json. */
	readonly dir: string;
	readonly links: readonly LinkLine[];
}

/** <dstRoot>/<name> -> <src>/<name>. A real folder with files is refused before anything changes; links are replaced. */
function linkFolders(
	dstRoot: string,
	src: string,
	names: readonly string[],
): LinkLine[] {
	for (const n of names) {
		const dst = join(dstRoot, n);
		const l = lstatOf(dst);
		if (
			l &&
			!l.isSymbolicLink() &&
			(!l.isDirectory() || readdirSync(dst).length > 0)
		)
			throw new AudioPackError(
				`${dst} is a real folder with files (an installed pack or your own audio); move it away first (nothing was changed)`,
			);
	}
	mkdirSync(dstRoot, { recursive: true });
	const lines: LinkLine[] = [];
	for (const n of names) {
		const dst = join(dstRoot, n);
		const to = join(src, n);
		const l = lstatOf(dst);
		if (l?.isSymbolicLink()) {
			if (real(dst) === real(to)) {
				lines.push({ link: dst, to, already: true });
				continue;
			}
			unlinkSync(dst);
		} else if (l?.isDirectory()) rmdirSync(dst);
		try {
			symlinkSync(to, dst, "dir");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			if (!lstatOf(dst)?.isSymbolicLink() || real(dst) !== real(to))
				throw new AudioPackError(
					`${dst} changed while connecting audio; the new entry was preserved`,
				);
		}
		lines.push({ link: dst, to, already: false });
	}
	return lines;
}

/**
 * Makes `folder` (with sfx/ and/or bgm/) the data folder's audio-pack addon: <addon>/{sfx,bgm,src} link to it. Without
 * a pack.json the links go into `audioDir` itself (a checkout with its own index), never into a packed program folder.
 */
export function linkPack(opts: {
	readonly audioDir: string;
	readonly folder: string;
	readonly env?: NodeJS.ProcessEnv;
	/** The program folder is fishcut.app's (programBuild): it is never written. */
	readonly packed?: boolean;
}): LinkResult {
	const env = opts.env ?? process.env;
	if (!existsSync(join(opts.audioDir, "index.jsonl")))
		throw new AudioPackError(
			"no packages/core/library/audio/index.jsonl, so there is nothing to link (nothing was changed); index your own sounds instead (packages/core/library/README.md)",
		);
	const src = real(expandHome(opts.folder));
	if (!statOf(src)?.isDirectory())
		throw new AudioPackError(`${opts.folder}: not a directory`);
	if (src === real(opts.audioDir))
		throw new AudioPackError(
			`${opts.folder} is this program folder's own packages/core/library/audio; library install copies its verified files into the data folder, or link the folder its sfx/ and bgm/ point to`,
		);
	const names = LINKED.filter((n) => statOf(join(src, n))?.isDirectory());
	if (!names.some((n) => n === "sfx" || n === "bgm"))
		throw new AudioPackError(`${src} has neither sfx/ nor bgm/`);
	const pack = audioPackDir(opts.audioDir, env);
	if (!pack) {
		if (opts.packed)
			throw new AudioPackError(
				"this program folder has no shared audio pack (no pack.json) and is the app's, so nothing is linked into it; index your own sounds in a checkout (packages/core/library/README.md)",
			);
		return {
			dir: opts.audioDir,
			links: linkFolders(opts.audioDir, src, names),
		};
	}
	const packReal = real(pack);
	if (src === packReal || src.startsWith(`${packReal}${sep}`))
		throw new AudioPackError(
			`${src} is the data folder's own audio pack folder`,
		);
	return { dir: pack, links: linkFolders(pack, src, names) };
}

/** How many index rows have a file on this machine, found as the daemon finds it; null without an index. */
export function indexedAudio(
	audioDir: string,
	env: NodeJS.ProcessEnv = process.env,
): { total: number; missing: string[] } | null {
	const lines = indexLines(audioDir);
	if (!lines) return null;
	const pack = audioPackDir(audioDir, env);
	const missing = lines
		.map((l) => String((JSON.parse(l) as { path?: unknown }).path ?? ""))
		.filter((p) => libraryAudioFile(audioDir, p, env, pack) === undefined);
	return { total: lines.length, missing };
}

export interface CheckResult {
	/** The data folder's audio-pack addon folder. */
	readonly dir: string;
	readonly total: number;
	readonly verified: number;
	/** `missing <path>` or `changed <path> (<file>)`. */
	readonly errors: readonly string[];
	/** Verified files per place: the addon folder, or "this program folder" (files next to the index). */
	readonly places: Readonly<Record<string, number>>;
}

/** Hashes every pack file where the daemon finds it (the addon first, then next to the index); no network. */
export async function checkPack(opts: {
	readonly audioDir: string;
	readonly env?: NodeJS.ProcessEnv;
}): Promise<CheckResult> {
	const env = opts.env ?? process.env;
	const manifest = readPackManifest(opts.audioDir);
	const dir = addonDir("audio-pack", audioPackKey(manifest), env);
	const errors: string[] = [];
	const places: Record<string, number> = {};
	for (const f of manifest.files) {
		const file = libraryAudioFile(opts.audioDir, `audio/${f.path}`, env, dir);
		if (!file) {
			errors.push(`missing ${f.path}`);
			continue;
		}
		if (!(await isPackFile(file, f))) {
			errors.push(`changed ${f.path} (${file})`);
			continue;
		}
		const where = file.startsWith(`${dir}${sep}`) ? dir : "this program folder";
		places[where] = (places[where] ?? 0) + 1;
	}
	return {
		dir,
		total: manifest.files.length,
		verified: manifest.files.length - errors.length,
		errors,
		places,
	};
}

/**
 * The sound folders a checkout still has next to its index from before the data folder (sfx/, bgm/ as links or
 * folders): the daemon reads the addon first, and the person may remove them.
 */
export function oldCheckoutAudio(audioDir: string): string[] {
	return ["sfx", "bgm"]
		.map((n) => join(audioDir, n))
		.filter((p) => {
			const l = lstatOf(p);
			return !!l && (l.isSymbolicLink() || l.isDirectory());
		});
}
