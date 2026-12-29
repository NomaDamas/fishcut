// #1341: a video file over the whole-file limit is decoded from samples fetched by byte range. The limit is lowered
// here so a small real mp4 takes that path; the frames it yields must be exactly the frames of the whole-file path.
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { openVideoSource } from "../src/shared/lib/compositor/sources.ts";

const temp = mkdtempSync(join(tmpdir(), "preview-range-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const mp4 = join(temp, "clip.mp4");
const r = Bun.spawnSync([
	FFMPEG,
	"-hide_banner",
	"-v",
	"error",
	"-y",
	"-f",
	"lavfi",
	"-i",
	"testsrc=duration=2:size=64x48:rate=30",
	"-pix_fmt",
	"yuv420p",
	"-c:v",
	"libx264",
	"-bf",
	"0",
	"-g",
	"10",
	"-movflags",
	"+faststart",
	mp4,
]);
if (r.exitCode !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
let file = readFileSync(mp4);

/** What the page's fetch served: whole-file bodies and byte ranges. */
const served = { whole: 0, ranges: [] as number[] };
const realFetch = globalThis.fetch;
const realDecoder = globalThis.VideoDecoder;
const realChunk = globalThis.EncodedVideoChunk;
let fed: { timestamp: number; key: boolean; bytes: number[] }[] = [];

class Chunk {
	timestamp: number;
	type: string;
	data: Uint8Array;
	constructor(init: { type: string; timestamp: number; data: Uint8Array }) {
		this.timestamp = init.timestamp;
		this.type = init.type;
		this.data = init.data;
	}
}
/** Chunks a fake decoder holds before it releases the earliest in presentation order (B-frame reorder depth). */
let reorderDepth = 0;
class Decoder {
	state = "unconfigured";
	held: { timestamp: number }[] = [];
	static isConfigSupported = async () => ({ supported: true });
	constructor(readonly init: VideoDecoderInit) {}
	configure() {
		this.state = "configured";
	}
	decode(c: unknown) {
		const chunk = c as Chunk;
		fed.push({
			timestamp: chunk.timestamp,
			key: chunk.type === "key",
			bytes: Array.from(chunk.data.subarray(0, 8)),
		});
		this.held.push(chunk);
		this.held.sort((a, b) => a.timestamp - b.timestamp);
		while (this.held.length > reorderDepth)
			this.emit(this.held.shift() as { timestamp: number });
	}
	emit(c: { timestamp: number }) {
		this.init.output({
			timestamp: c.timestamp,
			displayWidth: 64,
			displayHeight: 48,
			close() {},
		} as unknown as VideoFrame);
	}
	flush = async () => {
		for (const c of this.held) this.emit(c);
		this.held = [];
	};
	close() {
		this.state = "closed";
	}
}

beforeEach(() => {
	reorderDepth = 0;
	served.whole = 0;
	served.ranges = [];
	fed = [];
	globalThis.VideoDecoder = Decoder as unknown as typeof VideoDecoder;
	globalThis.EncodedVideoChunk = Chunk as unknown as typeof EncodedVideoChunk;
	globalThis.fetch = (async (_url: string, init?: RequestInit) => {
		const range = new Headers(init?.headers).get("range");
		const headers = { "content-type": "video/mp4" };
		if (!range) {
			served.whole++;
			return new Response(file, { status: 200, headers });
		}
		const m = /bytes=(\d+)-(\d+)/.exec(range) as RegExpExecArray;
		const from = Number(m[1]);
		const to = Math.min(Number(m[2]), file.length - 1);
		served.ranges.push(to - from + 1);
		return new Response(file.subarray(from, to + 1), {
			status: 206,
			headers: {
				...headers,
				"content-range": `bytes ${from}-${to}/${file.length}`,
			},
		});
	}) as unknown as typeof fetch;
});
afterEach(() => {
	globalThis.fetch = realFetch;
	globalThis.VideoDecoder = realDecoder;
	globalThis.EncodedVideoChunk = realChunk;
});

async function frames(
	rangeChunkBytes?: number,
): Promise<{ stamps: number[]; fed: typeof fed }> {
	fed = [];
	const source = await openVideoSource(
		"http://daemon/media/a",
		undefined,
		rangeChunkBytes === undefined ? {} : { rangeChunkBytes },
	);
	const stamps: number[] = [];
	try {
		// forward, a jump ahead, and a seek back: every kind of request the preview makes
		for (const us of [
			0, 33_333, 500_000, 1_000_000, 1_500_000, 200_000, 1_966_666,
		]) {
			const pic = (await source.picture(us)) as unknown as {
				timestamp: number;
			};
			stamps.push(pic.timestamp);
		}
	} finally {
		source.close();
	}
	return { stamps, fed: [...fed] };
}

describe("an mp4 is read by byte range, whatever its size (#1305)", () => {
	test("the file is never fetched whole, and the frames are the exact ones", async () => {
		const got = await frames();
		expect(served.whole).toBe(0); // the file was never fetched whole
		expect(served.ranges).toEqual([file.length]); // index and all samples fit in the probe
		// the exact frame indices (30 fps): 0, 1, 15, 30, 45, 6, 59
		expect(got.stamps.map((t) => Math.round((t * 30) / 1e6))).toEqual([
			0, 1, 15, 30, 45, 6, 59,
		]);
	});

	test("samples beyond the probe still use bounded ranges", async () => {
		const original = file;
		const free = Buffer.alloc(128 * 1024);
		free.writeUInt32BE(free.length);
		free.write("free", 4);
		const offset = original.indexOf("mdat") - 4;
		const index = Buffer.from(original.subarray(0, offset));
		const stco = index.indexOf("stco");
		expect(stco).toBeGreaterThan(0);
		for (let i = 0; i < index.readUInt32BE(stco + 8); i++) {
			const pos = stco + 12 + i * 4;
			index.writeUInt32BE(index.readUInt32BE(pos) + free.length, pos);
		}
		file = Buffer.concat([index, free, original.subarray(offset)]);
		try {
			const got = await frames();
			expect(got.stamps.map((t) => Math.round((t * 30) / 1e6))).toEqual([
				0, 1, 15, 30, 45, 6, 59,
			]);
			expect(served.ranges[0]).toBe(65536);
			expect(served.ranges.length).toBeGreaterThan(1);
			expect(served.whole).toBe(0);
		} finally {
			file = original;
		}
	});
	test("no single request is larger than a chunk", async () => {
		await frames();
		expect(Math.max(...served.ranges)).toBeLessThanOrEqual(4 * 1024 * 1024);
	});
	test("uses the smaller range chunk requested by a mobile preview", async () => {
		const original = file;
		const free = Buffer.alloc(128 * 1024);
		free.writeUInt32BE(free.length);
		free.write("free", 4);
		const offset = original.indexOf("mdat") - 4;
		const index = Buffer.from(original.subarray(0, offset));
		const stco = index.indexOf("stco");
		for (let i = 0; i < index.readUInt32BE(stco + 8); i++) {
			const pos = stco + 12 + i * 4;
			index.writeUInt32BE(index.readUInt32BE(pos) + free.length, pos);
		}
		file = Buffer.concat([index, free, original.subarray(offset)]);
		try {
			await frames(1024);
			expect(served.ranges.length).toBeGreaterThan(1);
			expect(Math.max(...served.ranges.slice(1))).toBeLessThanOrEqual(1024);
			expect(served.whole).toBe(0);
		} finally {
			file = original;
		}
	});
});

describe("B-frames", () => {
	test("a B-frame file takes the WebCodecs path in the preview, whole and by range, with the frames of the presentation order (#1347)", async () => {
		const bf = join(temp, "bframes.mp4");
		const b = Bun.spawnSync([
			FFMPEG,
			"-hide_banner",
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"testsrc=duration=2:size=64x48:rate=30",
			"-pix_fmt",
			"yuv420p",
			"-c:v",
			"libx264",
			"-bf",
			"3",
			"-g",
			"20",
			"-movflags",
			"+faststart",
			bf,
		]);
		if (b.exitCode !== 0) throw new Error(`ffmpeg: ${b.stderr}`);
		const keep = file;
		file = readFileSync(bf);
		reorderDepth = 3;
		try {
			const run = async () => {
				const source = await openVideoSource("http://daemon/media/b");
				expect(source.constructor.name).toBe("WebCodecsSource");
				const stamps: number[] = [];
				try {
					for (const k of [0, 1, 2, 3, 4, 5, 6, 30, 31, 32, 59, 10, 11]) {
						const pic = (await source.picture((k * 1e6) / 30)) as unknown as {
							timestamp: number;
						};
						stamps.push(Math.round((pic.timestamp * 30) / 1e6));
					}
				} finally {
					source.close();
				}
				return stamps;
			};
			expect(await run()).toEqual([
				0, 1, 2, 3, 4, 5, 6, 30, 31, 32, 59, 10, 11,
			]);
		} finally {
			file = keep;
		}
	});
});
