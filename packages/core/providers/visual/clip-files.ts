// Helpers the visual provider programs share (composition-cli.ts, manim-cli.ts, stage3d-cli.ts): walk a folder the
// program copies into its work folder without following links, check the copy holds no link, hash a file, read a
// rendered clip back with ffprobe, and run `main` as the program's entry.
// Program side only (Bun.spawnSync, node:fs).
import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { FFPROBE } from "../../ffmpeg/index.ts";

/** Most files and bytes a copied folder may hold; a folder past this is not copied. */
export const MAX_FILES = 20_000;
export const MAX_BYTES = 4 * 1024 ** 3;

export function fail(message: string): never {
	throw new Error(message);
}

/** The entry of a program: `bun <name> <request.json> <result.json>` runs `main`; a failure prints its message and exits 1. */
export function runProgram(
	name: string,
	main: (requestPath: string, resultPath: string) => Promise<number>,
): void {
	const [request, result] = process.argv.slice(2);
	if (!request || !result) {
		console.error(`usage: bun ${name} <request.json> <result.json>`);
		process.exit(2);
	}
	main(request, result).then(
		(code) => process.exit(code),
		(error: unknown) => {
			console.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
		},
	);
}

/** `path` is `root` or inside it (both real, absolute). */
export function within(path: string, root: string): boolean {
	const rel = relative(root, path);
	return (
		rel === "" ||
		!(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
	);
}

export interface FolderEntry {
	/** Path relative to the folder (the name in the copy). */
	readonly rel: string;
	/** Real path of the file to read (a symbolic link resolves to its target). */
	readonly source: string;
}

/**
 * The files of a folder (`root` is its real path), walked without following links and sorted: a symbolic link to a
 * file inside the folder is copied as that file; a link that leaves the folder, a link to a folder and anything that
 * is not a regular file stop the run, so nothing outside the folder reaches the copy. Top-level names in `skip` are
 * left out. Caps the count and bytes. `what` names the folder in errors ("the composition folder").
 */
export function folderFiles(
	root: string,
	what: string,
	skip: ReadonlySet<string> = new Set(),
	at = "",
	seen = { count: 0, bytes: 0 },
): FolderEntry[] {
	const list: FolderEntry[] = [];
	for (const name of readdirSync(join(root, at)).sort()) {
		if (!at && skip.has(name)) continue;
		const rel = at ? `${at}/${name}` : name;
		const path = join(root, rel);
		const st = lstatSync(path);
		if (st.isDirectory()) {
			list.push(...folderFiles(root, what, skip, rel, seen));
			continue;
		}
		let source = path;
		let size = st.size;
		if (st.isSymbolicLink()) {
			const real = realpathSync(path);
			if (!within(real, root))
				fail(`${rel} is a symbolic link to ${real}, outside ${what}`);
			const target = statSync(real);
			if (!target.isFile())
				fail(
					`${rel} is a symbolic link to a folder; link files only, inside ${what}`,
				);
			source = real;
			size = target.size;
		} else if (!st.isFile()) fail(`${rel} is not a regular file`);
		seen.count += 1;
		seen.bytes += size;
		if (seen.count > MAX_FILES)
			fail(`${what} has more than ${MAX_FILES} files`);
		if (seen.bytes > MAX_BYTES)
			fail(`${what} holds more than ${MAX_BYTES} bytes`);
		list.push({ rel, source });
	}
	return list;
}

/** Throws when a symbolic link (or anything but folders and regular files) is in `dir`, walked without following. */
export function assertNoLinks(dir: string, at = ""): void {
	for (const name of readdirSync(join(dir, at))) {
		const rel = at ? `${at}/${name}` : name;
		const st = lstatSync(join(dir, rel));
		if (st.isDirectory()) assertNoLinks(dir, rel);
		else if (!st.isFile())
			fail(`the render copy has ${rel}, which is not a regular file`);
	}
}

export { sha256FileSync as sha256File } from "../../file-hash.ts";

export interface ProbedClip {
	readonly w: number;
	readonly h: number;
	readonly fps: number;
	readonly frames: number;
	/** The WebM `alpha_mode` tag is 1. */
	readonly alphaTag: boolean;
	readonly audio: boolean;
}

/** Size, frame rate and counted frames of a clip's first video stream, and whether it has sound (ffprobe). */
export function probeClip(
	file: string,
	options: { stage3d?: boolean } = {},
): ProbedClip {
	const run = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-count_frames",
		...(options.stage3d ? [] : ["-select_streams", "v:0"]),
		"-show_entries",
		"format=duration,format_name:stream=codec_name,width,height,r_frame_rate,nb_read_frames:stream_tags=alpha_mode",
		"-of",
		"json",
		file,
	]);
	if (run.exitCode !== 0)
		fail(`ffprobe cannot read ${file}: ${run.stderr.toString().trim()}`);
	const data = JSON.parse(run.stdout.toString()) as {
		format?: { duration?: string; format_name?: string };
		streams?: {
			codec_name?: string;
			width?: number;
			height?: number;
			r_frame_rate?: string;
			nb_read_frames?: string;
			tags?: { alpha_mode?: string; ALPHA_MODE?: string };
		}[];
	};
	const stream = data.streams?.[0];
	if (!stream) fail(`${file} has no video stream`);
	const [num, den] = (stream.r_frame_rate ?? "0/1").split("/").map(Number);
	const fps = den ? (num ?? 0) / den : 0;
	const frames = Number(stream.nb_read_frames ?? 0);
	if (!stream.width || !stream.height || !(fps > 0) || !(frames > 0))
		fail(`${file} is not a readable clip (ffprobe: ${JSON.stringify(stream)})`);
	const alphaTag =
		(stream.tags?.alpha_mode ?? stream.tags?.ALPHA_MODE ?? "") === "1";
	if (options.stage3d) {
		if (
			run.stderr.length ||
			data.format?.format_name !== "matroska,webm" ||
			data.streams?.length !== 1 ||
			stream.codec_name !== "vp9" ||
			!alphaTag
		)
			fail(`${file} must be a single VP9 alpha WebM stream without audio`);
		return {
			w: stream.width,
			h: stream.height,
			fps,
			frames,
			alphaTag,
			audio: false,
		};
	}
	const audio = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-select_streams",
		"a",
		"-show_entries",
		"stream=index",
		"-of",
		"csv=p=0",
		file,
	]);
	return {
		w: stream.width,
		h: stream.height,
		fps,
		frames,
		alphaTag,
		audio: audio.exitCode === 0 && audio.stdout.toString().trim() !== "",
	};
}
