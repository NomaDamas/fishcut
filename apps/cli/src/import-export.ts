// The CLI may read a local file explicitly named by the user. It stages that file in the output directory reported
// by the daemon. A project-relative path or an output basename identifies the selected file on the daemon.
//   copy       never a move: the original stays byte-identical
//   names      an existing export is never overwritten: the same bytes are reused, other bytes get `<name>-2.mp4`, `-3`...
//   faststart  an MP4 whose `moov` is after `mdat` is rewritten without re-encoding (`-c copy -movflags +faststart`,
//              the pinned ffmpeg): Instagram only takes `moov` first (.agents/skills/fishcut/references/instagram-publish.md)
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	closeSync,
	copyFileSync,
	existsSync,
	linkSync,
	lstatSync,
	openSync,
	readSync,
	realpathSync,
	rmSync,
	statSync,
} from "node:fs";
import {
	basename,
	dirname,
	extname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { sha256FileSync } from "@fishcut/core/file-hash";
import { isPortablePath } from "@fishcut/core/kernel";
import {
	ensureOutputDirectory,
	existingOutputDirectory,
	isFinishedResultName,
} from "@fishcut/core/protocol/output-folder";
import { CliFailure, failure } from "./client.ts";

export interface ImportedFile {
	/** The file as the caller named it, resolved to an absolute path. */
	readonly from: string;
	/** Location of the copy, relative when it is inside the project. */
	readonly to: string;
	/** The copy was rewritten with `moov` first (no re-encoding). */
	readonly faststart: boolean;
	/** An export with exactly these bytes was already there: nothing was written. */
	readonly reused: boolean;
}

export interface ResolvedFile {
	/** A project-relative file, or the absolute location of a copy in the result folder. */
	readonly file: string;
	/** An external result is sent to the daemon by kind and basename. */
	readonly resultFolder?: "renders" | "publish";
	readonly imported?: ImportedFile;
}

export type RunFfmpeg = (args: string[]) => Promise<void>;

export type Moov = "first" | "last" | "none" | "not-mp4";

/** Where `moov` sits among the top-level boxes: reads only each box header, never the media. */
export function moovPlace(path: string): Moov {
	const fd = openSync(path, "r");
	try {
		const size = statSync(path).size;
		const head = Buffer.alloc(16);
		let pos = 0;
		let first = true;
		let sawMdat = false;
		while (pos + 8 <= size) {
			if (readSync(fd, head, 0, 16, pos) < 8) break;
			const type = head.toString("latin1", 4, 8);
			if (first && type !== "ftyp") return "not-mp4";
			first = false;
			let len = head.readUInt32BE(0);
			if (len === 1) len = Number(head.readBigUInt64BE(8));
			else if (len === 0) len = size - pos;
			if (type === "moov") return sawMdat ? "last" : "first";
			if (type === "mdat") sawMdat = true;
			if (len < 8) break;
			pos += len;
		}
		return first ? "not-mp4" : "none";
	} finally {
		closeSync(fd);
	}
}

/** The pinned ffmpeg (packages/core/ffmpeg): the rewrite runs nowhere else. */
export const pinnedFfmpeg: RunFfmpeg = async (args) => {
	const missing = ffmpegMissing();
	if (missing) throw failure("ffmpeg_missing", missing);
	await new Promise<void>((done, fail) => {
		const child = spawn(FFMPEG, args, { stdio: ["ignore", "ignore", "pipe"] });
		let err = "";
		child.stderr.on("data", (d) => {
			err = (err + String(d)).slice(-600);
		});
		child.on("error", fail);
		child.on("close", (code) =>
			code === 0 ? done() : fail(new Error(`ffmpeg exited ${code}: ${err}`)),
		);
	});
};

const inside = (root: string, path: string) =>
	path === root || path.startsWith(root + sep);

/** The first reading of `--file`: a portable path that is a file in the project wins; `null` otherwise. */
export function fileInProject(root: string, input: string): string | null {
	if (!isPortablePath(input)) return null;
	const here = resolve(root, input);
	return existsSync(here) && statSync(here).isFile() ? here : null;
}

/**
 * `--file` as the daemon wants it. Inside the project (a portable path that is a file there, or an absolute or
 * caller-relative path that lands there) it is returned as a project-relative path. A completed file already in the
 * project's result folders is selected there. Other files, including moov-last outside MP4s, are staged in publish/.
 * `abs` is the caller's path resolved against the CLI's own cwd (`~` expanded).
 */
export async function resolvePublishFile(
	input: string,
	abs: string,
	project: {
		readonly path: string;
		readonly output_path: string;
		readonly publish_dir: string;
	},
	run: RunFfmpeg = pinnedFfmpeg,
): Promise<ResolvedFile> {
	const root = realpathSync(project.path);
	if (fileInProject(root, input)) return { file: input };
	if (!existsSync(abs))
		throw failure(
			"no_file",
			`${input} is not a file (looked in the project and at ${abs})`,
		);
	const source = realpathSync(abs);
	if (!statSync(source).isFile())
		throw failure("no_file", `${abs} is not a file`);
	if (inside(root, source))
		return { file: relative(root, source).split(sep).join("/") };
	// A completed result is already in a daemon-owned location. A moov-last file still needs the faststart copy.
	const name = basename(source);
	const publishName = name.replaceAll("\\", "_");
	if (!isFinishedResultName(publishName))
		throw failure("bad_file", `${name} is not a completed result filename`);
	const place = moovPlace(source);
	if (place === "none")
		throw failure(
			"bad_file",
			`${source} is an MP4 without a moov box (an unfinished or damaged file)`,
		);
	if (place !== "last" && name === publishName) {
		for (const [kind, dir] of [
			["renders", project.output_path],
			["publish", project.publish_dir],
		] as const) {
			if (dir && dirname(source) === existingOutputDirectory(dir))
				return { file: source, resultFolder: kind };
		}
	}
	const r = await importExport(
		source,
		root,
		project.publish_dir,
		publishName,
		place === "last",
		run,
	);
	// Report the original path as the caller named it, even through a symlink.
	return r.imported ? { ...r, imported: { ...r.imported, from: abs } } : r;
}

/** An outside file is staged in the project's result folder, rewriting MP4 to faststart when needed. */
async function importExport(
	source: string,
	projectDir: string,
	outputDir: string,
	publishName: string,
	needsFaststart: boolean,
	run: RunFfmpeg,
): Promise<ResolvedFile> {
	if (!outputDir || !isAbsolute(outputDir))
		throw failure(
			"no_file",
			"the daemon did not report the project result folder",
		);
	let folder: string;
	try {
		folder = ensureOutputDirectory(outputDir);
	} catch (error) {
		throw failure(
			"bad_file",
			`could not prepare the publish folder: ${(error as Error).message}`,
		);
	}
	const ext = extname(publishName);
	const stem = basename(publishName, ext);
	const staged = join(
		folder,
		`.${stem}-${randomBytes(4).toString("hex")}.importing`,
	);
	try {
		if (needsFaststart) {
			const muxer = /^\.mov$/i.test(ext) ? "mov" : "mp4";
			try {
				await run([
					"-v",
					"error",
					"-y",
					"-i",
					source,
					"-map",
					"0:v",
					"-map",
					"0:a?",
					"-map_metadata",
					"0",
					"-c",
					"copy",
					"-movflags",
					"+faststart",
					"-f",
					muxer,
					staged,
				]);
			} catch (e) {
				if (e instanceof CliFailure) throw e;
				throw failure(
					"remux_failed",
					`could not rewrite ${source} with moov first: ${(e as Error).message}`,
				);
			}
			if (moovPlace(staged) !== "first")
				throw failure(
					"remux_failed",
					`${source}: moov is still last after the rewrite`,
				);
		} else {
			copyFileSync(source, staged);
		}
		const digest = sha256FileSync(staged);
		for (let n = 1; ; n++) {
			const name = n === 1 ? `${stem}${ext}` : `${stem}-${n}${ext}`;
			const dest = join(folder, name);
			const to = inside(projectDir, dest)
				? relative(projectDir, dest).split(sep).join("/")
				: dest;
			const existing = lstatSync(dest, { throwIfNoEntry: false });
			if (existing) {
				if (!existing.isFile() || sha256FileSync(dest) !== digest) continue;
			} else {
				try {
					linkSync(staged, dest); // never overwrite a name that appeared meanwhile
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
					throw error;
				}
			}
			return {
				file: to,
				...(isAbsolute(to) ? { resultFolder: "publish" as const } : {}),
				imported: {
					from: source,
					to,
					faststart: needsFaststart,
					reused: existing !== undefined,
				},
			};
		}
	} finally {
		rmSync(staged, { force: true });
	}
}

/** One line for the person: which file went where and what was done to it. */
export function importLine(i: ImportedFile): string {
	return i.reused
		? `imported ${i.from} -> ${i.to}: the same file was already there, reused (original untouched)`
		: `imported ${i.from} -> ${i.to}: ${i.faststart ? "copied and rewritten with moov first, no re-encoding" : "copied"} (original untouched)`;
}
