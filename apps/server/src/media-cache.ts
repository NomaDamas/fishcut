// Decode/metadata cache keyed by the asset's sha256 (#499 skeleton). The bytes are hashed once per call (that
// is the key), ffprobe runs once per distinct content: the same bytes under another path or in another project
// reuse the stored metadata. Entries are JSON files `<dir>/<sha256>.json`, written atomically. Decoded frames
// will live under the same key when the compositor needs them.
import {
	closeSync,
	existsSync,
	openSync,
	readFileSync,
	readSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import {
	displayRotation,
	FFPROBE,
	hasAlpha,
	shownSize,
} from "@fishcut/core/ffmpeg";
import { runCapture } from "@fishcut/core/ffmpeg/audio";
import { atomicWriteFile } from "./storage.ts";

export interface MediaMetadata {
	/** Container duration, integer microseconds. */
	readonly duration_us?: number;
	/** The picture size as shown: a clip stored sideways with a 90 or 270 degree display matrix swaps the coded size. */
	readonly width?: number;
	readonly height?: number;
	/** Degrees clockwise the file's display matrix turns the stored picture to show it upright: 0, 90, 180 or 270. */
	readonly rotation: number;
	readonly has_video: boolean;
	readonly has_audio: boolean;
	/** The picture carries alpha (an alpha pixel format, or VP9/WebM `alpha_mode=1`). */
	readonly has_alpha: boolean;
	/** The first picture stream's codec (ffprobe `codec_name`, e.g. "prores"); absent in entries from before it was kept. */
	readonly video_codec?: string;
	/** The container (ffprobe `format_name`, e.g. "mov,mp4,m4a,3gp,3g2,mj2"). */
	readonly container: string;
}

export interface CachedMedia {
	readonly sha256: string;
	readonly bytes: number;
	readonly metadata: MediaMetadata;
	/** True when the metadata came from the cache (no ffprobe this time). */
	readonly cached: boolean;
}

export type Prober = (path: string) => Promise<MediaMetadata>;

/**
 * What a file looked like when it was hashed: device, inode, size, mtime in ns, and a digest of its first and last
 * 4 KiB. A truncation changes the size, a replacement changes the inode, a same-mtime in-place rewrite of the ends
 * changes the sample. It is a cheap guard (one stat + two small reads) for reusing a hash inside one operation,
 * not a proof of the bytes in the middle: a hash that must be true is computed again.
 */
export interface FileGuard {
	readonly dev: string;
	readonly ino: string;
	readonly size: number;
	readonly mtime_ns: string;
	readonly ends: string;
}

export interface HashedFile {
	readonly sha256: string;
	readonly bytes: number;
	readonly guard: FileGuard;
}

/** Counters for the media I/O bench and tests (#499). Reset with `resetMediaIo()`. */
export const mediaIo = {
	hash_calls: 0,
	hash_bytes: 0,
	guard_checks: 0,
	probe_spawns: 0,
};

export function resetMediaIo(): void {
	for (const key of Object.keys(mediaIo) as (keyof typeof mediaIo)[])
		mediaIo[key] = 0;
}

const END_SAMPLE = 4096;

export function fileGuard(path: string): FileGuard {
	const st = statSync(path, { bigint: true });
	const size = Number(st.size);
	const hasher = new Bun.CryptoHasher("sha256");
	const fd = openSync(path, "r");
	try {
		const buf = Buffer.alloc(END_SAMPLE);
		const head = readSync(fd, buf, 0, END_SAMPLE, 0);
		hasher.update(buf.subarray(0, head));
		if (size > END_SAMPLE) {
			const at = Math.max(END_SAMPLE, size - END_SAMPLE);
			const tail = readSync(fd, buf, 0, END_SAMPLE, at);
			hasher.update(buf.subarray(0, tail));
		}
	} finally {
		closeSync(fd);
	}
	return {
		dev: String(st.dev),
		ino: String(st.ino),
		size,
		mtime_ns: String(st.mtimeNs),
		ends: hasher.digest("hex"),
	};
}

/** True when `path` still looks like the file `guard` was taken from. False when it is gone. */
export function guardHolds(path: string, guard: FileGuard): boolean {
	mediaIo.guard_checks++;
	try {
		const now = fileGuard(path);
		return (Object.keys(now) as (keyof FileGuard)[]).every(
			(key) => now[key] === guard[key],
		);
	} catch {
		return false;
	}
}

/**
 * sha256 of a file, streamed, with the guard of what was read. `onProgress` gets the fraction read. Throws when
 * the size changed while it was read (the hash would belong to no file state).
 */
export async function hashFile(
	path: string,
	onProgress?: (fraction: number) => void,
): Promise<HashedFile> {
	mediaIo.hash_calls++;
	const size = statSync(path).size;
	const hasher = new Bun.CryptoHasher("sha256");
	let read = 0;
	for await (const chunk of Bun.file(path).stream()) {
		hasher.update(chunk);
		read += chunk.byteLength;
		mediaIo.hash_bytes += chunk.byteLength;
		onProgress?.(size > 0 ? read / size : 1);
	}
	const guard = fileGuard(path);
	if (read !== size || guard.size !== size)
		throw new Error(`${path} changed while it was read`);
	return { sha256: hasher.digest("hex"), bytes: read, guard };
}

export async function ffprobe(
	path: string,
	visualUpload = false,
): Promise<MediaMetadata> {
	mediaIo.probe_spawns++;
	const { code, stdout, stderr } = await runCapture([
		FFPROBE,
		...(visualUpload
			? [
					"-protocol_whitelist",
					"file",
					"-format_whitelist",
					"png_pipe,jpeg_pipe,webp_pipe,gif,mov,matroska,webm",
				]
			: []),
		"-v",
		"error",
		"-print_format",
		"json",
		"-show_format",
		"-show_streams",
		path,
	]);
	if (code !== 0)
		throw new Error(`ffprobe failed (${code}): ${stderr.trim().slice(0, 200)}`);
	const info = JSON.parse(new TextDecoder().decode(stdout)) as {
		format?: { duration?: string; format_name?: string };
		streams?: {
			codec_type?: string;
			codec_name?: string;
			width?: number;
			height?: number;
			pix_fmt?: string;
			tags?: { alpha_mode?: string; ALPHA_MODE?: string; rotate?: string };
			disposition?: { attached_pic?: number };
			side_data_list?: { side_data_type?: string; rotation?: number }[];
		}[];
	};
	const streams = info.streams ?? [];
	const video = streams.find(
		(s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1,
	);
	const seconds = Number(info.format?.duration);
	const rotation = video ? displayRotation(video) : 0;
	const shown = video && shownSize(video);
	return {
		...(Number.isFinite(seconds) && seconds > 0
			? { duration_us: Math.round(seconds * 1_000_000) }
			: {}),
		...(shown ? { width: shown.width, height: shown.height } : {}),
		rotation,
		has_video: video !== undefined,
		has_audio: streams.some((s) => s.codec_type === "audio"),
		has_alpha: video !== undefined && hasAlpha(video),
		...(video?.codec_name ? { video_codec: video.codec_name } : {}),
		container: info.format?.format_name ?? "",
	};
}

export { hasAlpha } from "@fishcut/core/ffmpeg";

export class MediaCache {
	constructor(
		readonly dir: string,
		private readonly probe: Prober = ffprobe,
	) {}

	entryPath(sha256: string): string {
		return join(this.dir, `${sha256}.json`);
	}

	read(sha256: string): MediaMetadata | undefined {
		const file = this.entryPath(sha256);
		if (!existsSync(file)) return undefined;
		try {
			const { metadata } = JSON.parse(readFileSync(file, "utf8")) as {
				metadata: MediaMetadata;
			};
			// An untimed MOV may be a HEIF/AVIF photo. Older entries have no codec to distinguish it.
			if (
				metadata.has_video &&
				!metadata.duration_us &&
				!metadata.video_codec &&
				(metadata.container === "image2" ||
					metadata.container?.split(",").includes("mov"))
			)
				return undefined;
			// Entries from before `has_alpha`, `container` or `rotation` existed are probed again.
			return typeof metadata.has_alpha === "boolean" &&
				typeof metadata.container === "string" &&
				typeof metadata.rotation === "number"
				? metadata
				: undefined;
		} catch {
			return undefined; // a broken entry is probed again and rewritten
		}
	}

	/**
	 * Metadata of the file at `path`, keyed by its sha256. One hash per call: `known` is a hash the caller took
	 * of this very file earlier in the same operation (import hashes the upload once); it is used only while its
	 * guard still holds, otherwise the file is hashed again.
	 */
	async get(
		path: string,
		onProgress?: (fraction: number) => void,
		known?: HashedFile,
	): Promise<CachedMedia> {
		const hashed =
			known && guardHolds(path, known.guard)
				? known
				: await hashFile(path, onProgress);
		const { sha256, bytes } = hashed;
		const hit = this.read(sha256);
		if (hit) return { sha256, bytes, metadata: hit, cached: true };
		const metadata = await this.probe(path);
		atomicWriteFile(
			this.entryPath(sha256),
			`${JSON.stringify({ sha256, bytes, metadata }, null, 2)}\n`,
		);
		return { sha256, bytes, metadata, cached: false };
	}
}
