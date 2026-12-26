// What a draft may make Fishcut copy (security row 21, #1321). A draft is untrusted input: drafts and templates are
// shared, and a crafted one can name any local file (keys, documents) as its "media". Import copies a file into the
// project only when all of these hold; anything else is left where it is and the 조각 comes in as kind `capcut`
// with the reason `not-supported: media rejected <why>`.
//   1. A path inside the draft folder (`##_draftpath_placeholder_..##/x`, or a relative path) resolves with realpath
//      and must stay inside the draft folder's realpath: `..` and symlinks that leave the folder are rejected.
//   2. The real path is a regular file whose extension is in the allow lists below.
//   3. The content confirms it: images by magic bytes, video and audio by the pinned ffprobe (a stream of that kind).
// Content is checked on the copy Fishcut made, not on the original, so a file swapped between the check and the copy
// cannot get in. Node only.

import { spawnSync } from "node:child_process";
import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { FFPROBE, ffmpegMissing } from "../ffmpeg/index.ts";
import { systemCause, withCause } from "../protocol/failure.ts";
import { safeExternalTail } from "../providers/error-text.ts";
import {
	AUDIO_EXTENSIONS,
	IMAGE_EXTENSIONS,
	SNIFFED_EXTENSIONS,
	VIDEO_EXTENSIONS,
} from "./media-extensions.ts";

export { SNIFFED_EXTENSIONS };

const ALLOWED = new Set<string>([
	...VIDEO_EXTENSIONS,
	...AUDIO_EXTENSIONS,
	...IMAGE_EXTENSIONS,
	...SNIFFED_EXTENSIONS,
]);

export type MediaKind = "video" | "photo" | "audio";

/** CapCut's prefix for a path inside the draft folder (`capcut check` reads a path the same way). */
export const PLACEHOLDER = /^##_draftpath_placeholder_[0-9A-Fa-f-]+_##\/?/;

export type Located =
	| { readonly status: "ok"; readonly real: string }
	| { readonly status: "missing" }
	| { readonly status: "rejected"; readonly why: string };

const rejected = (why: string): Located => ({ status: "rejected", why });

function inside(root: string, file: string): boolean {
	const rel = relative(root, file);
	return (
		rel !== "" &&
		!rel.startsWith(`..${sep}`) &&
		rel !== ".." &&
		!isAbsolute(rel)
	);
}

/** Steps 1 and 2: where the file really is, and whether it may be considered at all. No content is read. */
export function locateMedia(raw: string, draftRoot: string): Located {
	if (raw === "") return { status: "missing" };
	const placeholder = PLACEHOLDER.exec(raw);
	const inDraft = placeholder !== null || !isAbsolute(raw);
	let target: string;
	if (inDraft) {
		const rest = placeholder ? raw.slice(placeholder[0].length) : raw;
		if (rest.split("/").includes(".."))
			return rejected("path leaves the draft folder (..)");
		target = join(draftRoot, rest);
	} else target = raw;
	let real: string;
	try {
		real = realpathSync(target);
	} catch (error) {
		const why = systemCause(error);
		// a file that is there and may not be read is not a missing one
		return why === "ENOENT" || why === "ENOTDIR"
			? { status: "missing" }
			: rejected(withCause("the file cannot be read", error));
	}
	if (inDraft) {
		let rootReal: string;
		try {
			rootReal = realpathSync(draftRoot);
		} catch {
			return rejected("draft folder cannot be resolved");
		}
		if (!inside(rootReal, real))
			return rejected("path leaves the draft folder (symbolic link)");
	}
	const st = statSync(real);
	if (!st.isFile()) return rejected("not a regular file");
	const ext = extname(real).toLowerCase();
	if (!ALLOWED.has(ext))
		return rejected(
			`extension ${ext === "" ? "(none)" : ext} is not a media type`,
		);
	const nameExt = extname(raw).toLowerCase();
	if (nameExt !== "" && !ALLOWED.has(nameExt))
		return rejected(`extension ${nameExt} is not a media type`);
	return { status: "ok", real };
}

export function head(file: string, n: number): Buffer {
	const fd = openSync(file, "r");
	try {
		const buf = Buffer.alloc(n);
		const got = readSync(fd, buf, 0, n, 0);
		return buf.subarray(0, got);
	} finally {
		closeSync(fd);
	}
}

const HEIF_BRANDS = ["heic", "heix", "hevc", "hevx", "mif1", "msf1", "heif"];

/** The file extension of the picture type the first bytes show, or undefined when they are no allowed picture. */
export function sniffedExtension(b: Buffer): string | undefined {
	if (!looksLikeImage(b)) return undefined;
	const s = (from: number, text: string) =>
		b.subarray(from, from + text.length).toString("latin1") === text;
	if (b[0] === 0x89) return ".png";
	if (b[0] === 0xff) return ".jpg";
	if (s(0, "GIF8")) return ".gif";
	if (s(0, "RIFF")) return ".webp";
	if (s(0, "BM")) return ".bmp";
	if (s(4, "ftyp")) return ".heic";
	return ".tif";
}

/** Whether the first bytes are those of a picture type on the allow list. */
export function looksLikeImage(b: Buffer): boolean {
	const s = (from: number, text: string) =>
		b.subarray(from, from + text.length).toString("latin1") === text;
	if (
		b.length >= 8 &&
		b
			.subarray(0, 8)
			.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
	)
		return true;
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
		return true;
	if (s(0, "GIF87a") || s(0, "GIF89a")) return true;
	if (s(0, "RIFF") && s(8, "WEBP")) return true;
	if (s(0, "BM")) return true;
	if (
		b.length >= 4 &&
		(b.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0x00])) ||
			b.subarray(0, 4).equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2a])))
	)
		return true;
	if (
		s(4, "ftyp") &&
		HEIF_BRANDS.includes(b.subarray(8, 12).toString("latin1"))
	)
		return true;
	return false;
}

/** The kinds of stream the pinned ffprobe finds in the file, or why it cannot read it. */
function streamsOf(file: string): { streams: string[] } | { error: string } {
	const missing = ffmpegMissing();
	if (missing) return { error: `ffprobe is not available (${missing})` };
	const r = spawnSync(
		FFPROBE,
		[
			"-v",
			"error",
			"-show_entries",
			"stream=codec_type",
			"-of",
			"json",
			`file:${file}`,
		],
		{ encoding: "utf8", timeout: 20_000, maxBuffer: 1024 * 1024 },
	);
	if (r.status !== 0)
		return {
			error: r.error
				? withCause("ffprobe could not read it", r.error)
				: `ffprobe cannot read it as media (exit ${r.status ?? r.signal}${r.stderr.trim() ? `: ${safeExternalTail(r.stderr)}` : ""})`,
		};
	try {
		const j = JSON.parse(r.stdout) as { streams?: { codec_type?: string }[] };
		return { streams: (j.streams ?? []).map((s) => s.codec_type ?? "") };
	} catch {
		return { error: "ffprobe gave no stream list" };
	}
}

const ALPHA_PIX_FMTS =
	/^(yuva|rgba|bgra|argb|abgr|gbrap|ya8|ya16|rgba64|bgra64)/;

/** Whether the first picture stream of a video file carries alpha (an alpha pixel format, or WebM `alpha_mode=1`). */
export function videoHasAlpha(file: string): boolean {
	if (ffmpegMissing()) return false;
	const r = spawnSync(
		FFPROBE,
		[
			"-v",
			"error",
			"-select_streams",
			"v:0",
			"-show_entries",
			"stream=pix_fmt:stream_tags=alpha_mode",
			"-of",
			"json",
			`file:${file}`,
		],
		{ encoding: "utf8", timeout: 20_000, maxBuffer: 1024 * 1024 },
	);
	if (r.status !== 0) return false;
	try {
		const s = (
			JSON.parse(r.stdout) as {
				streams?: { pix_fmt?: string; tags?: { alpha_mode?: string } }[];
			}
		).streams?.[0];
		return ALPHA_PIX_FMTS.test(s?.pix_fmt ?? "") || s?.tags?.alpha_mode === "1";
	} catch {
		return false;
	}
}

/** Step 3: undefined when the content is what the material says it is, else why not. */
export function contentProblem(
	file: string,
	kind: MediaKind,
): string | undefined {
	if (kind === "photo")
		return looksLikeImage(head(file, 16))
			? undefined
			: "content is not a picture";
	const r = streamsOf(file);
	if ("error" in r) return r.error;
	return r.streams.includes(kind === "video" ? "video" : "audio")
		? undefined
		: `content has no ${kind === "video" ? "video" : "audio"} stream`;
}

/**
 * For `capcut resources`: the same checks on an absolute path where it is, with the kind guessed from the extension
 * (a picture extension -> picture magic bytes, anything else -> a video or audio stream). Undefined = acceptable or
 * not there; a string = why import would refuse it.
 */
export function rejectionOf(path: string): string | undefined {
	const at = locateMedia(path, "/");
	if (at.status === "missing") return undefined;
	if (at.status === "rejected") return at.why;
	if (
		[...IMAGE_EXTENSIONS, ...SNIFFED_EXTENSIONS].includes(
			extname(at.real).toLowerCase() as never,
		)
	)
		return contentProblem(at.real, "photo");
	const r = streamsOf(at.real);
	if ("error" in r) return r.error;
	return r.streams.some((t) => t === "video" || t === "audio")
		? undefined
		: "content has no video or audio stream";
}
