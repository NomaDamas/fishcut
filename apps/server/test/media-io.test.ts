// Media I/O (#499): one hash per file per operation, and a guard so a replaced or truncated file never answers
// from a stale hash. The counters in `mediaIo` are the same numbers the bench prints.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	appendFileSync,
	copyFileSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { Daemon } from "../src/daemon.ts";
import {
	fileGuard,
	guardHolds,
	hashFile,
	MediaCache,
	type MediaMetadata,
	mediaIo,
	resetMediaIo,
} from "../src/media-cache.ts";
import { WaveformCache } from "../src/waveform.ts";

const REPO = resolve(import.meta.dir, "../../..");
const CLIP = join(REPO, "scripts/proof/bench/compositor/fixtures/clip-a.mp4");
const sha = (path: string) =>
	new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");
const META: MediaMetadata = {
	has_video: true,
	has_audio: false,
	has_alpha: false,
	rotation: 0,
	container: "x",
};

let root: string;
beforeAll(() => {
	root = mkdtempSync(join("/tmp", "fc-mediaio."));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Put the same mtime (to the nanosecond the file system keeps) back on `path`. */
function sameMtime(path: string, like: string) {
	const { mtime, atime } = require("node:fs").statSync(like);
	utimesSync(path, atime, mtime);
}

describe("file guard", () => {
	test("a same-size, same-mtime rewrite of the ends or a new inode fails the guard; an untouched file holds", async () => {
		const file = join(root, "g.bin");
		writeFileSync(file, Buffer.alloc(20_000, 1));
		const hashed = await hashFile(file);
		expect(guardHolds(file, hashed.guard)).toBe(true);

		const stamp = join(root, "g.stamp");
		copyFileSync(file, stamp); // carries the mtime of now; the next lines restore the original
		const original = fileGuard(file);
		writeFileSync(file, Buffer.alloc(20_000, 2)); // same size, other bytes
		utimesSync(
			file,
			new Date(Number(BigInt(original.mtime_ns) / 1_000_000n)),
			new Date(Number(BigInt(original.mtime_ns) / 1_000_000n)),
		);
		expect(guardHolds(file, hashed.guard)).toBe(false);

		// replaced by another file with the same bytes and mtime: other inode
		writeFileSync(file, Buffer.alloc(20_000, 1));
		const first = fileGuard(file);
		const twin = join(root, "g.twin");
		writeFileSync(twin, Buffer.alloc(20_000, 1));
		sameMtime(twin, file);
		renameSync(twin, file);
		expect(fileGuard(file).ino).not.toBe(first.ino);
		expect(guardHolds(file, first)).toBe(false);
	});

	test("a truncated file fails the guard and a missing one does too", async () => {
		const file = join(root, "t.bin");
		writeFileSync(file, Buffer.alloc(50_000, 7));
		const hashed = await hashFile(file);
		truncateSync(file, 49_000);
		expect(guardHolds(file, hashed.guard)).toBe(false);
		rmSync(file);
		expect(guardHolds(file, hashed.guard)).toBe(false);
	});
});

describe("MediaCache.get", () => {
	// a488f09f3 (#499): reused hashes must agree with the bytes after same-length head or tail rewrites, even with identical filesystem timestamps.
	test("reusing a media hash follows edits across sizes and both ends", async () => {
		const stamp = new Date("2025-01-01T00:00:00.000Z");
		for (const size of [1, 4095, 4096, 4097, 16_384]) {
			const path = join(root, `edge-${size}.bin`);
			const bytes = Buffer.alloc(size);
			writeFileSync(path, bytes);
			utimesSync(path, stamp, stamp);
			const cache = new MediaCache(
				join(root, `edge-cache-${size}`),
				async () => META,
			);
			for (const offset of [
				0,
				size - 1,
				Math.min(4095, size - 1),
				Math.max(0, size - 4096),
			]) {
				const old = await hashFile(path);
				resetMediaIo();
				expect((await cache.get(path, undefined, old)).sha256).toBe(sha(path));
				expect(mediaIo.hash_calls).toBe(0);
				bytes[offset] = (bytes[offset] ?? 0) + 1;
				writeFileSync(path, bytes);
				utimesSync(path, stamp, stamp);
				expect(fileGuard(path).mtime_ns).toBe(old.guard.mtime_ns);
				const fresh = await cache.get(path, undefined, old);
				expect(mediaIo.hash_calls).toBe(1);
				expect(fresh.sha256).toBe(sha(path));
				expect(fresh.sha256).not.toBe(old.sha256);
			}
		}
	});

	test("a hash handed in is used while the guard holds: one hash, one probe", async () => {
		const file = join(root, "m1.bin");
		writeFileSync(file, Buffer.alloc(30_000, 3));
		let probes = 0;
		const cache = new MediaCache(join(root, "c1"), async () => {
			probes++;
			return META;
		});
		const hashed = await hashFile(file);
		resetMediaIo();
		const got = await cache.get(file, undefined, hashed);
		expect(got.sha256).toBe(hashed.sha256);
		expect(mediaIo.hash_calls).toBe(0);
		expect(probes).toBe(1);
		const again = await cache.get(file);
		expect(again.cached).toBe(true);
		expect(probes).toBe(1);
	});

	test("an untimed photo container cached before codecs were stored is probed once again", async () => {
		const file = join(root, "old-picture-cache.bin");
		writeFileSync(file, "fixture");
		const photo = { ...META, container: "mov,mp4,m4a,3gp,3g2,mj2" };
		const dir = join(root, "old-picture-cache");
		const first = await new MediaCache(dir, async () => photo).get(file);
		expect(first.cached).toBe(false);
		const current = new MediaCache(dir, async () => ({
			...photo,
			video_codec: "hevc",
		}));
		const upgraded = await current.get(file);
		expect(upgraded.cached).toBe(false);
		expect(upgraded.metadata.video_codec).toBe("hevc");
		expect((await current.get(file)).cached).toBe(true);
	});

	test("the file replaced after it was hashed (same size, same mtime) is hashed again, never answered from the old hash", async () => {
		const file = join(root, "m2.bin");
		writeFileSync(file, Buffer.alloc(30_000, 4));
		const cache = new MediaCache(join(root, "c2"), async () => META);
		const hashed = await hashFile(file);
		const before = fileGuard(file);
		writeFileSync(file, Buffer.alloc(30_000, 5));
		const ms = new Date(Number(BigInt(before.mtime_ns) / 1_000_000n));
		utimesSync(file, ms, ms);
		resetMediaIo();
		const got = await cache.get(file, undefined, hashed);
		expect(mediaIo.hash_calls).toBe(1);
		expect(got.sha256).toBe(sha(file));
		expect(got.sha256).not.toBe(hashed.sha256);
	});

	test("a truncated file is hashed again with its real length", async () => {
		const file = join(root, "m3.bin");
		writeFileSync(file, Buffer.alloc(30_000, 6));
		const cache = new MediaCache(join(root, "c3"), async () => META);
		const hashed = await hashFile(file);
		truncateSync(file, 10_000);
		const got = await cache.get(file, undefined, hashed);
		expect(got.bytes).toBe(10_000);
		expect(got.sha256).toBe(sha(file));
	});

	test("a file that grows while it is read is refused, not hashed as a state that never existed", async () => {
		const file = join(root, "m4.bin");
		writeFileSync(file, Buffer.alloc(5_000_000, 1));
		const racing = hashFile(file);
		appendFileSync(file, Buffer.alloc(1000, 2));
		// either the stream saw the old size (hash of a real state) or the guard refuses; never a silent mix
		const outcome = await racing.then(
			(h) => h,
			(e: Error) => e,
		);
		if (outcome instanceof Error) expect(outcome.message).toMatch(/changed/);
		else expect([5_000_000, 5_001_000]).toContain(outcome.bytes);
	});
});

// V1 8aab55ce0 / 4cc248d22: replacing a placed media file must invalidate its identity before the next preview.
// Reopen the current metadata cache after every change so the test also exercises its persistent entries.
test("content identity and metadata follow successive replacements of a clip across cache reopenings", async () => {
	const file = join(root, "revised-clip.dat");
	const cacheDir = join(root, "revised-cache");
	const known = new Set<string>();
	let probes = 0;
	const probe = async (path: string) => {
		probes++;
		return { ...META, width: 10 + (readFileSync(path)[0] ?? 0) };
	};
	for (const width of [3, 5, 1, 5, 3, 7, 1, 2]) {
		const data = Uint8Array.from({ length: 2048 }, (_, i) => (i + width) % 251);
		writeFileSync(file, data);
		const digest = new Bun.CryptoHasher("sha256").update(data).digest("hex");
		const cached = await new MediaCache(cacheDir, probe).get(file);
		expect(cached.sha256).toBe(digest);
		expect(cached.metadata.width).toBe(width + 10);
		expect(cached.cached).toBe(known.has(digest));
		known.add(digest);
		expect(probes).toBe(known.size);
	}
});

describe("waveform cache trusts the document's hash only for the document's length", () => {
	test("a truncated file does not answer from the entry stored under the claimed hash", async () => {
		const file = join(root, "w.bin");
		writeFileSync(file, Buffer.alloc(40_000, 9));
		const claimed = sha(file);
		let decodes = 0;
		const cache = new WaveformCache(join(root, "cw"), async (_path, push) => {
			decodes++;
			push(new Float32Array(16_000).fill(0.5));
		});
		const first = await cache.get(file, claimed, 40_000);
		expect(first.sha256).toBe(claimed);
		resetMediaIo();
		await cache.get(file, claimed, 40_000); // untouched: no read at all
		expect(mediaIo.hash_calls).toBe(0);
		expect(decodes).toBe(1);

		truncateSync(file, 20_000);
		const second = await cache.get(file, claimed, 40_000);
		expect(mediaIo.hash_calls).toBe(1);
		expect(second.sha256).toBe(sha(file));
		expect(second.sha256).not.toBe(claimed);
		expect(decodes).toBe(2);
	});
});

describe("import hashes each file once", () => {
	let daemon: Daemon;
	let projectId: string;
	let projectDir: string;
	beforeAll(async () => {
		daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
		daemon.start();
		projectDir = join(root, "proj");
		const opened = await fetch("http://localhost/api/projects/open", {
			method: "POST",
			body: JSON.stringify({ path: projectDir, create: true, name: "io" }),
			unix: daemon.socketPath,
		} as RequestInit);
		projectId = ((await opened.json()) as { project: { id: string } }).project
			.id;
	});
	afterAll(async () => {
		await daemon?.stop();
	});
	const upload = async (name: string, bytes: Buffer) => {
		const r = await fetch(
			`http://localhost/api/projects/${projectId}/import?name=${encodeURIComponent(name)}`,
			{
				method: "POST",
				body: bytes,
				headers: { "content-type": "application/octet-stream" },
				unix: daemon.socketPath,
			} as RequestInit,
		);
		return { status: r.status, body: (await r.json()) as { path: string } };
	};

	test("a new file is hashed once and probed once; the same bytes again hash twice (upload and the file already there) and probe zero times", async () => {
		const bytes = readFileSync(CLIP);
		resetMediaIo();
		const a = await upload("one.mp4", bytes);
		expect(a.status).toBe(200);
		expect(mediaIo.hash_calls).toBe(1);
		expect(mediaIo.probe_spawns).toBe(1);
		expect(mediaIo.hash_bytes).toBe(bytes.byteLength);

		resetMediaIo();
		const b = await upload("one.mp4", bytes);
		expect(b.status).toBe(200);
		expect(b.body.path).toBe(a.body.path);
		expect(mediaIo.hash_calls).toBe(2); // the upload and the file that stays; no third read for the metadata
		expect(mediaIo.probe_spawns).toBe(0);
	});
});
