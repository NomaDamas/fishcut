// One file identity for the approval, recorded hash and bytes sent by an upload.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, statSync, unlinkSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { FFPROBE } from "../ffmpeg/index.ts";
import { defined } from "../kernel/index.ts";
import type { FileInfo } from "./review.ts";
import { type Payload, PublishError } from "./types.ts";

/**
 * The video's length in seconds from the pinned ffprobe (packages/core/ffmpeg/README.md; never PATH), or undefined when it
 * cannot be read (ffprobe is not built, the file is not a video): a review then says "unknown" and the service decides.
 */
export type DurationProbe = (
	path: string,
	signal?: AbortSignal,
) => Promise<number | undefined>;

export const probeDuration: DurationProbe = (path, signal) =>
	probeInput(path, "ignore", signal);

async function probeInput(
	path: string,
	stdin: "ignore" | number,
	signal?: AbortSignal,
): Promise<number | undefined> {
	try {
		const proc = Bun.spawn(
			[
				FFPROBE,
				"-v",
				"error",
				"-show_entries",
				"format=duration",
				"-of",
				"csv=p=0",
				path,
			],
			{ stdout: "pipe", stderr: "ignore", stdin, signal, timeout: 20_000 },
		);
		const text = await new Response(proc.stdout).text();
		if ((await proc.exited) !== 0) return undefined;
		const n = Number.parseFloat(text.trim());
		return Number.isFinite(n) && n > 0 ? n : undefined;
	} catch {
		// no ffprobe, or it could not run: the length is unknown, and the review says so where a length matters
		return undefined;
	}
}

async function fingerprint(
	path: string,
	copy?: FileHandle,
	signal?: AbortSignal,
) {
	if (!statSync(path).isFile())
		throw new PublishError("no_file", "the file to publish is not a file");
	const hash = createHash("sha256");
	let bytes = 0;
	for await (const chunk of createReadStream(path, {
		signal,
		highWaterMark: 1024 * 1024,
	})) {
		const buffer = chunk as Buffer;
		if (copy) {
			let offset = 0;
			while (offset < buffer.length) {
				signal?.throwIfAborted();
				const { bytesWritten } = await copy.write(
					buffer,
					offset,
					buffer.length - offset,
					bytes + offset,
				);
				if (bytesWritten === 0) throw new Error("snapshot write stopped");
				offset += bytesWritten;
			}
		}
		hash.update(buffer);
		bytes += buffer.length;
	}
	return { name: basename(path), bytes, sha256: hash.digest("hex") };
}

export async function hashFile(
	path: string,
	probe: DurationProbe = probeDuration,
): Promise<FileInfo> {
	const file = await fingerprint(path);
	return { ...file, ...defined({ durationSeconds: await probe(path) }) };
}

export function filePayload(
	source: string | FileHandle,
	size: number,
): Payload {
	if (typeof source === "string") {
		const file = Bun.file(source);
		return {
			size,
			read: async (offset, length) =>
				new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
		};
	}
	// ffprobe may have moved the shared cursor. Each retry and range read uses an explicit position.
	return {
		size,
		async read(offset, length) {
			const buffer = new Uint8Array(length);
			let used = 0;
			while (used < length) {
				const { bytesRead } = await source.read(
					buffer,
					used,
					length - used,
					offset + used,
				);
				if (!bytesRead) break;
				used += bytesRead;
			}
			return buffer.subarray(0, used);
		},
	};
}

/** The private file has no name before the first video byte is copied. Even SIGKILL releases its storage. */
export async function withUploadSnapshot<T>(
	path: string,
	probe: DurationProbe | undefined,
	send: (file: FileInfo, payload: Payload) => Promise<T>,
	signal?: AbortSignal,
): Promise<T> {
	signal?.throwIfAborted();
	const temporary = join(tmpdir(), `fishcut-upload-${randomUUID()}`);
	const handle = await open(temporary, "wx+", 0o600);
	try {
		unlinkSync(temporary);
		const file = await fingerprint(path, handle, signal);
		signal?.throwIfAborted();
		// On macOS and Linux, /dev/fd/0 gives ffprobe a seekable descriptor inherited as its stdin.
		const durationSeconds =
			probe && probe !== probeDuration
				? await probe(`/dev/fd/${handle.fd}`, signal)
				: await probeInput("/dev/fd/0", handle.fd, signal);
		signal?.throwIfAborted();
		return await send(
			{ ...file, ...defined({ durationSeconds }) },
			filePayload(handle, file.bytes),
		);
	} finally {
		await handle.close();
	}
}
