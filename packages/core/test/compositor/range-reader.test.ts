// #1341: sample bytes by range, bounded memory, and the index of a fragmented HEVC file read from its boxes alone.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	demuxMp4,
	demuxMp4Ranged,
	type RangeFetch,
	RangeReader,
} from "../../compositor/index.ts";
import { FFMPEG, FFPROBE } from "../../ffmpeg/index.ts";

const temp = mkdtempSync(join(tmpdir(), "range-reader-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function ffmpeg(args: string[]): void {
	const r = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		...args,
	]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
}

/** A RangeFetch over a local file that counts what it served. */
function fileFetch(path: string) {
	const bytes = readFileSync(path);
	const served = { calls: 0, bytes: 0, largest: 0 };
	const fetch: RangeFetch = async (from, to) => {
		const out = new Uint8Array(
			bytes.subarray(from, Math.min(to + 1, bytes.length)),
		);
		served.calls++;
		served.bytes += out.length;
		served.largest = Math.max(served.largest, out.length);
		return out;
	};
	return { fetch, served, total: bytes.length, bytes };
}

interface Packet {
	pos: number;
	size: number;
	key: boolean;
	pts: number;
	dts: number;
}
function packets(path: string): Packet[] {
	const r = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-select_streams",
		"v:0",
		"-show_entries",
		"packet=pos,size,flags,pts_time,dts_time",
		"-of",
		"json",
		path,
	]);
	const j = JSON.parse(new TextDecoder().decode(r.stdout)) as {
		packets: {
			pos: string;
			size: string;
			flags: string;
			pts_time: string;
			dts_time: string;
		}[];
	};
	return j.packets
		.map((p) => ({
			pos: Number(p.pos),
			size: Number(p.size),
			key: p.flags.includes("K"),
			pts: Number(p.pts_time),
			dts: Number(p.dts_time),
		}))
		.sort((a, b) => a.dts - b.dts);
}

const SRC = [
	"-f",
	"lavfi",
	"-i",
	"testsrc=duration=3:size=128x96:rate=30",
	"-pix_fmt",
	"yuv420p",
];

describe("demuxMp4Ranged", () => {
	test("H.264 in a plain mp4: the same samples as the whole-file demuxer", async () => {
		const f = join(temp, "avc.mp4");
		ffmpeg([
			...SRC,
			"-c:v",
			"libx264",
			"-bf",
			"0",
			"-g",
			"15",
			"-movflags",
			"+faststart",
			f,
		]);
		const got = fileFetch(f);
		const ranged = await demuxMp4Ranged(got.fetch, got.total);
		const whole = demuxMp4(new Uint8Array(got.bytes));
		expect(ranged.samples).toEqual(whole.samples);
		expect(ranged.codec).toBe(whole.codec);
		// the index only: far less than the file was read for it
		expect(got.served.bytes).toBeLessThan(got.total);
	});

	test("fragmented HEVC with B-frames: every sample's place, size, key flag and presentation time match ffprobe", async () => {
		const f = join(temp, "hevc-frag.mp4");
		ffmpeg([
			...SRC,
			"-c:v",
			"libx265",
			"-tag:v",
			"hvc1",
			"-x265-params",
			"bframes=4:keyint=15:log-level=error",
			"-movflags",
			"frag_keyframe+empty_moov+default_base_moof",
			f,
		]);
		const got = fileFetch(f);
		const t = await demuxMp4Ranged(got.fetch, got.total);
		expect(t.codec.startsWith("hvc1.")).toBe(true);
		const want = packets(f);
		expect(t.samples).toHaveLength(want.length);
		t.samples.forEach((s, i) => {
			const w = want[i] as Packet;
			expect(s.offset).toBe(w.pos);
			expect(s.size).toBe(w.size);
			expect(s.key).toBe(w.key);
			expect(s.cts / t.timescale).toBeCloseTo(w.pts, 4);
			expect(s.dts / t.timescale).toBeCloseTo(w.dts, 4);
		});
		// B-frames: presentation order differs from decode order
		expect(
			t.samples.some(
				(s, i) => i > 0 && s.cts < (t.samples[i - 1] as { cts: number }).cts,
			),
		).toBe(true);
	});
});

describe("RangeReader", () => {
	const f = join(temp, "blob.bin");
	const data = new Uint8Array(5 * 1024 * 1024).map(
		(_, i) => (i * 31 + (i >> 8)) & 0xff,
	);
	Bun.write(f, data);

	// #1305, 848bfe505. A direct slice is an independent oracle across chunk boundaries and cache evictions.
	test("varying sample ranges, chunk sizes and cache capacity always return the original file slice", async () => {
		const bytes = Uint8Array.from(
			{ length: 4099 },
			(_, i) => (i * 13 + (i >> 3)) % 253,
		);
		const fetch: RangeFetch = async (from, to) => bytes.slice(from, to + 1);
		for (const chunk of [31, 64, 513]) {
			for (const maxChunks of [2, 3, 5]) {
				const reader = new RangeReader(fetch, bytes.length, {
					chunk,
					maxChunks,
				});
				for (const edge of [1, 4, 0, 5, 2, 3]) {
					for (const delta of [-1, 0, 1]) {
						const start = Math.max(0, chunk * edge + delta);
						for (const size of [1, chunk, chunk + 1, maxChunks * chunk + 1]) {
							const length = Math.min(size, bytes.length - start);
							expect(
								await reader.read(start, length),
								JSON.stringify({ chunk, maxChunks, start, length }),
							).toEqual(bytes.slice(start, start + length));
							expect(reader.stats.resident).toBeLessThanOrEqual(maxChunks);
						}
					}
				}
			}
		}
	});

	test("reads exactly the bytes of the file, across chunk edges, and never holds more than its bound", async () => {
		const got = fileFetch(f);
		const r = new RangeReader(got.fetch, got.total, {
			chunk: 64 * 1024,
			maxChunks: 4,
		});
		for (const [offset, size] of [
			[0, 10],
			[65530, 20],
			[200_000, 100_000],
			[5 * 1024 * 1024 - 5, 5],
			[1000, 1],
			[64 * 1024 * 3, 64 * 1024 * 2],
		] as const) {
			expect(
				Buffer.from(await r.read(offset, size)).equals(
					Buffer.from(data.subarray(offset, offset + size)),
				),
			).toBe(true);
		}
		// a sweep over the whole file in 30 KB samples: resident chunks stay within the bound, each fetch is one chunk
		for (let at = 0; at < got.total; at += 30_000)
			await r.read(at, Math.min(30_000, got.total - at));
		expect(r.stats.peakResident).toBeLessThanOrEqual(4);
		expect(got.served.largest).toBeLessThanOrEqual(64 * 1024);
	});

	test("a sample larger than the cache is read straight and keeps nothing; prefetch fills ahead without waiting", async () => {
		const got = fileFetch(f);
		const r = new RangeReader(got.fetch, got.total, {
			chunk: 1024,
			maxChunks: 4,
		});
		const big = await r.read(100, 10_000);
		expect(
			Buffer.from(big).equals(Buffer.from(data.subarray(100, 10_100))),
		).toBe(true);
		expect(r.stats.resident).toBe(0);
		r.prefetch(50_000, 100_000);
		await Bun.sleep(20);
		expect(r.stats.resident).toBeGreaterThan(0);
		expect(r.stats.resident).toBeLessThanOrEqual(2); // prefetch takes at most half the cache
	});

	test("the file size is never read into memory by the demuxer: a 3 GiB sparse file", async () => {
		const sparse = join(temp, "sparse.mp4");
		ffmpeg([
			...SRC,
			"-c:v",
			"libx264",
			"-bf",
			"0",
			"-movflags",
			"+faststart",
			sparse,
		]);
		const { truncateSync } = await import("node:fs");
		truncateSync(sparse, 3 * 1024 ** 3);
		expect(statSync(sparse).size).toBe(3 * 1024 ** 3);
		const { openSync, readSync, closeSync } = await import("node:fs");
		const fd = openSync(sparse, "r");
		let largest = 0;
		try {
			const fetch: RangeFetch = async (from, to) => {
				const out = new Uint8Array(to - from + 1);
				const n = readSync(fd, out, 0, out.length, from);
				largest = Math.max(largest, n);
				return out.subarray(0, n);
			};
			const t = await demuxMp4Ranged(fetch, 3 * 1024 ** 3);
			expect(t.samples).toHaveLength(90);
			expect(largest).toBeLessThan(1024 * 1024);
		} finally {
			closeSync(fd);
		}
	});

	test("a fragmented MP4 read whole (under the whole-file limit) has its samples, as the ranged reader finds them (#1305)", async () => {
		const f = join(temp, "frag-whole.mp4");
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"testsrc=s=128x96:r=30:d=2",
			"-pix_fmt",
			"yuv420p",
			"-c:v",
			"libx264",
			"-g",
			"15",
			"-movflags",
			"frag_keyframe+empty_moov+default_base_moof",
			f,
		]);
		const whole = demuxMp4(new Uint8Array(readFileSync(f)));
		const { fetch } = fileFetch(f);
		const ranged = await demuxMp4Ranged(fetch, statSync(f).size);
		expect(whole.samples.length).toBe(60);
		expect(whole.samples).toEqual(ranged.samples);
	});

	test("an index with no sample at all is refused, so the caller falls back to <video> instead of failing every frame", () => {
		const f = join(temp, "frag-empty.mp4");
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"testsrc=s=128x96:r=30:d=1",
			"-pix_fmt",
			"yuv420p",
			"-c:v",
			"libx264",
			"-movflags",
			"frag_keyframe+empty_moov",
			f,
		]);
		const bytes = new Uint8Array(readFileSync(f));
		// keep the moov box only
		const view = new DataView(bytes.buffer);
		let p = 0;
		let moovEnd = 0;
		while (p + 8 <= bytes.length) {
			const size = view.getUint32(p);
			if (String.fromCharCode(...bytes.subarray(p + 4, p + 8)) === "moov")
				moovEnd = p + size;
			p += size;
		}
		expect(() => demuxMp4(bytes.subarray(0, moovEnd))).toThrow("no samples");
	});
});
