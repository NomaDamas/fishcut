// Derived media (#1328): a picture file the browser compositor cannot decode, turned into one it can, kept next to the
// media cache and keyed by the source file's identity. A video in a codec Chromium has no decoder for (ProRes, PNG or
// Animation in .mov, DNxHD and others CapCut accepts) becomes H.264 (the frame-exact WebCodecs path). With alpha it is
// one stream of double height, color premultiplied on top and alpha as gray below (compositor/alpha-stack.ts):
// Chromium's VideoDecoder cannot decode VP9 alpha (#1347), so a VP9 alpha WebM is derived the same way (ffmpeg reads
// its alpha with libvpx-vp9). Every video with alpha then draws frame-exact through WebCodecs. The pinned ffmpeg does
// the work (packages/core/ffmpeg/README.md).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { head, sniffedExtension } from "@fishcut/core/capcut/media-check";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import { runCapture } from "@fishcut/core/ffmpeg/audio";
import { truthy } from "@fishcut/core/kernel";
import { SOUND_WHOLE_LIMIT_BYTES } from "@fishcut/core/planner";
import { safeExternalTail } from "@fishcut/core/providers";
import { ffprobe } from "./media-cache.ts";

/** Containers that carry alpha as a VP9 BlockAdditional: ffmpeg's native vp9 decoder drops it, libvpx-vp9 keeps it. */
const BLOCK_ALPHA = /webm|matroska/;
/** Picture codecs Chromium has no decoder for. */
const NO_DECODER =
	/^(prores|qtrle|png|dnxhd|ffv1|rawvideo|utvideo|cfhd|hap|huffyuv|targa|tiff|jpeg2000)$/;

/** What a file needs: nothing, or an H.264 copy (stacked alpha with `alpha`). */
export type Need = "none" | "alpha" | "plain";

const running = new Map<string, Promise<string>>();
/** Conversions that run at once: opening a project with many ProRes files must not start one x264 per file. */
export const MAX_CONVERSIONS = 2;
let active = 0;
/** The most conversions that ran at once since the daemon started (a test reads it). */
export const conversionStats = { peak: 0 };
const waiting: (() => void)[] = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
	if (active >= MAX_CONVERSIONS)
		await new Promise<void>((go) => waiting.push(go));
	else active++;
	conversionStats.peak = Math.max(conversionStats.peak, active);
	try {
		return await work();
	} finally {
		const next = waiting.shift();
		if (next) next();
		else active--;
	}
}
/** What a file needs, by file identity: a preview asks for many byte ranges of one file. */
const needs = new Map<string, Promise<{ need: Need; webm: boolean }>>();

export async function needOf(
	file: string,
): Promise<{ need: Need; webm: boolean }> {
	const st = statSync(file);
	const key = `${file}\0${st.size}\0${st.mtimeMs}`;
	let known = needs.get(key);
	if (!known) {
		known = ffprobe(file).then(
			(info): { need: Need; webm: boolean } => {
				const webm = BLOCK_ALPHA.test(info.container);
				if (!info.has_video) return { need: "none", webm };
				if (info.has_alpha) return { need: "alpha", webm };
				return {
					need: NO_DECODER.test(info.video_codec ?? "") ? "plain" : "none",
					webm,
				};
			},
			// a file ffprobe cannot read is handed on as it is: the browser (or the render) reports its own error. The
			// failure is not kept: a probe that failed once (a busy machine, a file still being written) tries again.
			() => {
				needs.delete(key);
				return { need: "none" as Need, webm: false };
			},
		);
		needs.set(key, known);
	}
	return known;
}

/** The name of a derived file: the source file's identity (path, size and mtime) and what was made of it. */
function keyOf(file: string, made: string): string {
	const st = statSync(file);
	return createHash("sha256")
		.update(`${file}\0${st.size}\0${st.mtimeMs}\0${made}`)
		.digest("hex")
		.slice(0, 32);
}

/** Where the derived file of `file` lives: the same file (same path, size and mtime) maps to the same name. */
export function derivedPath(
	dir: string,
	file: string,
	need: Need | "png",
): string {
	return join(
		dir,
		`${keyOf(file, `${need}-v3`)}.${need === "png" ? "png" : "mp4"}`,
	);
}

/**
 * A picture copy in the making, shared by everyone who asked for it. It runs under its own signal: one caller giving
 * up (an export cancelled) ends only that caller's wait, and the conversion stops when no caller is left.
 */
interface SharedCopy {
	readonly done: Promise<string>;
	readonly controller: AbortController;
	waiters: number;
	/** The conversion has ended (made, failed or stopped): leaving it then stops nothing. */
	finished: boolean;
}
const copies = new Map<string, SharedCopy>();

async function waitFor(
	out: string,
	job: SharedCopy,
	signal: AbortSignal | undefined,
): Promise<void> {
	job.waiters++;
	try {
		await new Promise<void>((resolve, reject) => {
			const stop = () => reject(signal?.reason);
			signal?.addEventListener("abort", stop, { once: true });
			job.done
				.then(
					() => resolve(),
					(error: unknown) => reject(error),
				)
				.finally(() => signal?.removeEventListener("abort", stop));
		});
	} finally {
		job.waiters--;
		if (job.waiters === 0 && !job.finished) {
			job.controller.abort();
			// a later caller starts a new copy instead of joining the stopped one
			if (copies.get(out) === job) copies.delete(out);
		}
	}
}

export interface Playable {
	readonly file: string;
	/** The picture carries alpha. */
	readonly alpha: boolean;
	/** The copy is a double-height stack (color over alpha): the compositor rebuilds the alpha (alpha-stack.ts). */
	readonly stacked: boolean;
	/** The file is a derived copy. */
	readonly derived: boolean;
}

/**
 * The file to hand the browser for a video: the file itself when the browser can decode it, else a copy made once
 * into `dir` (see the top of this file). Picture only: the sound of an export is decoded from the original.
 */
export async function playable(
	file: string,
	dir: string,
	signal?: AbortSignal,
): Promise<Playable> {
	const { need, webm } = await needOf(file);
	if (need === "none")
		return { file, alpha: false, stacked: false, derived: false };
	const alpha = need === "alpha";
	return {
		file: await pictureCopy(file, dir, need, webm, signal),
		alpha,
		stacked: alpha,
		derived: true,
	};
}

/** Chromium cannot decode TIFF and HEIF. Detect the original bytes so renamed photos and CapCut caches also work. */
export async function playableImage(
	file: string,
	dir: string,
	signal?: AbortSignal,
): Promise<string> {
	const extension =
		sniffedExtension(head(file, 12)) ?? extname(file).toLowerCase();
	if (!/^\.(?:tiff?|hei[cf])$/.test(extension)) return file;
	return pictureCopy(file, dir, "png", false, signal);
}

async function pictureCopy(
	file: string,
	dir: string,
	need: Exclude<Need, "none"> | "png",
	webm: boolean,
	signal?: AbortSignal,
): Promise<string> {
	const out = derivedPath(dir, file, need);
	if (!existsSync(out)) {
		// a caller that has already given up starts no conversion and joins none
		signal?.throwIfAborted();
		let job = copies.get(out);
		if (!job) {
			const controller = new AbortController();
			const made: SharedCopy = {
				controller,
				waiters: 0,
				finished: false,
				done: slot(() =>
					transcode(file, out, need, webm, controller.signal),
				).finally(() => {
					made.finished = true;
					if (copies.get(out) === made) copies.delete(out);
				}),
			};
			// every waiter may have left by the time it fails: the daemon must not see an unhandled rejection
			made.done.catch(() => {});
			copies.set(out, made);
			job = made;
		}
		await waitFor(out, job, signal);
	}
	return out;
}

const H264 = [
	"-c:v",
	"libx264",
	"-pix_fmt",
	"yuv420p",
	"-crf",
	"12",
	"-preset",
	"veryfast",
	"-movflags",
	"+faststart",
];

/** RGB sources (Animation, PNG in .mov): swscale would convert them with BT.601 and leave the copy untagged, and the
 *  browser decodes an untagged HD stream as BT.709 (green 255 came back 216, #1305). Name the matrix and tag the copy. */
const RGB_TO_709 = "scale=out_color_matrix=bt709:out_range=tv";
const TAG_709 = [
	"-colorspace",
	"bt709",
	"-color_primaries",
	"bt709",
	"-color_trc",
	"bt709",
	"-color_range",
	"tv",
];

/** Even width and height (yuv420; the added row and column are transparent), then color premultiplied over black
 *  above, alpha as limited-range gray below. */
function stackFilter(rgb: boolean): string {
	return (
		`[0:v:0]${rgb ? `${RGB_TO_709},` : ""}pad=ceil(iw/2)*2:ceil(ih/2)*2:color=black@0,format=yuva444p,split=2[x][y];` +
		"[x]premultiply=inplace=1,format=yuv444p[color];" +
		"[y]alphaextract,format=yuv444p[alpha];" +
		"[color][alpha]vstack,format=yuv420p[out]"
	);
}

function codecArgs(need: Exclude<Need, "none">, rgb: boolean): string[] {
	if (need === "alpha")
		return [
			"-filter_complex",
			stackFilter(rgb),
			"-map",
			"[out]",
			...H264,
			...(rgb ? TAG_709 : []),
		];
	// no B-frames: every sample's decode time is its presentation time
	return [
		"-map",
		"0:v:0",
		...(rgb ? ["-vf", `${RGB_TO_709},format=yuv420p`] : []),
		...H264,
		"-bf",
		"0",
		...(rgb ? TAG_709 : []),
	];
}

/**
 * Whether the first video stream stores RGB (not YUV): those need the matrix named (see RGB_TO_709). `unread` says why
 * ffprobe could not tell; the copy is then made as from YUV.
 */
async function storesRgb(
	file: string,
): Promise<{ rgb: boolean; unread?: string }> {
	const { code, stdout, stderr } = await runCapture([
		FFPROBE,
		"-v",
		"error",
		"-select_streams",
		"v:0",
		"-show_entries",
		"stream=pix_fmt",
		"-of",
		"csv=p=0",
		file,
	]);
	if (code !== 0) {
		const unread = `ffprobe could not read its colours (exit ${code}: ${safeExternalTail(stderr) || "no output"})`;
		console.error(`${basename(file)}: ${unread}`);
		return { rgb: false, unread };
	}
	const text = new TextDecoder().decode(stdout).trim();
	return { rgb: /^(rgb|bgr|argb|abgr|rgba|bgra|gbr|pal8)/.test(text) };
}

/** Runs ffmpeg into a temporary sibling and renames it to `out`; a run that fails leaves nothing and throws `failure`. */
async function convert(
	out: string,
	args: readonly string[],
	failure: (code: number, said: string) => string,
	signal: AbortSignal | undefined,
): Promise<string> {
	const tmp = `${out}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.part${extname(out)}`;
	const proc = Bun.spawn(
		[FFMPEG, "-hide_banner", "-v", "error", "-nostdin", "-y", ...args, tmp],
		{ stdout: "ignore", stderr: "pipe", ...truthy({ signal }) },
	);
	const [err, code] = await Promise.all([
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) {
		rmSync(tmp, { force: true });
		throw new Error(failure(code, err));
	}
	renameSync(tmp, out);
	return out;
}

async function transcode(
	file: string,
	out: string,
	need: Exclude<Need, "none"> | "png",
	webm: boolean,
	signal?: AbortSignal,
): Promise<string> {
	mkdirSync(dirname(out), { recursive: true });
	const still = need === "png";
	const colours = still ? { rgb: false } : await storesRgb(file);
	return convert(
		out,
		[
			// ffmpeg's native vp9 decoder drops the alpha of a WebM
			...(webm && need === "alpha" ? ["-c:v", "libvpx-vp9"] : []),
			...(still
				? ["-protocol_whitelist", "file", "-format_whitelist", "tiff_pipe,mov"]
				: []),
			"-i",
			file,
			"-an",
			"-fps_mode",
			"passthrough",
			...(need === "png"
				? ["-map", "0:v:0", "-frames:v", "1", "-c:v", "png"]
				: codecArgs(need, colours.rgb)),
		],
		(code, said) =>
			`ffmpeg could not make a browser-playable copy of ${basename(file)} (${code}): ${safeExternalTail(said) || "no output"}${colours.unread ? `; ${colours.unread}` : ""}`,
		signal,
	);
}

/**
 * The file the preview decodes for the sound of a video (#1305). The picture copy (`playable`) has no sound (`-an`),
 * so the sound never comes from it: a file up to `limit` is the original itself (the export decodes the same bytes);
 * a bigger one becomes a lossless 24-bit FLAC copy of its first audio stream, made once, so the preview does not
 * download gigabytes of picture to hear it. A file with no audio stream fails (the caller asked for a sound).
 */
export async function soundFile(
	file: string,
	dir: string,
	limit: number = SOUND_WHOLE_LIMIT_BYTES,
	signal?: AbortSignal,
): Promise<string> {
	if (statSync(file).size <= limit) return file;
	const out = join(dir, `${keyOf(file, "sound")}.flac`);
	if (existsSync(out)) return out;
	let job = running.get(out);
	if (!job) {
		job = slot(() => {
			mkdirSync(dirname(out), { recursive: true });
			return convert(
				out,
				[
					"-i",
					file,
					"-vn",
					"-map",
					"0:a:0",
					"-c:a",
					"flac",
					"-sample_fmt",
					"s32",
					"-bits_per_raw_sample",
					"24",
				],
				(code, said) =>
					`ffmpeg could not extract the sound of ${file} (${code}): ${said.trim().slice(0, 300)}`,
				signal,
			);
		}).finally(() => running.delete(out));
		running.set(out, job);
	}
	return job;
}
