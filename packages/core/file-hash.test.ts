import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256File, sha256FileSync } from "./file-hash.ts";

test("sync and streaming file hashes cover the same bytes, including an empty file and a partial final chunk", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-file-hash-"));
	try {
		const path = join(dir, "input");
		for (const size of [0, 1, 4 * 1024 * 1024 + 17]) {
			const data = Buffer.alloc(size, 0x19);
			if (size) data[size - 1] = 0xfe;
			writeFileSync(path, data);
			const expected = createHash("sha256").update(data).digest("hex");
			expect(sha256FileSync(path)).toBe(expected);
			expect(await sha256File(path)).toEqual({ sha256: expected, bytes: size });
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
