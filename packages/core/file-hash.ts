// File contents, independent of path and metadata. Node-only: keep this out of browser entry points.
import { createHash } from "node:crypto";
import { closeSync, createReadStream, openSync, readSync } from "node:fs";

/** Hash synchronously for callers that assemble a recipe or import a draft before returning. */
export function sha256FileSync(path: string): string {
	const hash = createHash("sha256");
	const fd = openSync(path, "r");
	try {
		const buffer = Buffer.allocUnsafe(256 * 1024);
		for (;;) {
			const count = readSync(fd, buffer, 0, buffer.length, null);
			if (count === 0) break;
			hash.update(buffer.subarray(0, count));
		}
		return hash.digest("hex");
	} finally {
		closeSync(fd);
	}
}

/** Count the bytes actually read, including when a file changes size while streaming. */
export async function sha256File(
	path: string,
): Promise<{ sha256: string; bytes: number }> {
	const hash = createHash("sha256");
	let bytes = 0;
	for await (const chunk of createReadStream(path)) {
		hash.update(chunk);
		bytes += chunk.length;
	}
	return { sha256: hash.digest("hex"), bytes };
}
