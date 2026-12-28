// #1347: one source class for preview and export. Over a real B-frame file and a decoder that reorders like a real one,
// every source time gives the frame of its presentation index, going forward, jumping and seeking back.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type DecodedFrame,
	demuxMp4,
	FrameDecodeError,
	type WebCodecsDeps,
	WebCodecsFrameSource,
} from "../../compositor/index.ts";
import { FFMPEG } from "../../ffmpeg/index.ts";

const temp = mkdtempSync(join(tmpdir(), "webcodecs-source-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const file = join(temp, "bframes.mp4");
const r = Bun.spawnSync([
	FFMPEG,
	"-hide_banner",
	"-v",
	"error",
	"-y",
	"-f",
	"lavfi",
	"-i",
	"testsrc=duration=3:size=64x48:rate=30",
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
	file,
]);
if (r.exitCode !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
const track = demuxMp4(new Uint8Array(readFileSync(file)));

/** A decoder that holds `depth` chunks and releases them in presentation order, like a hardware decoder with B-frames. */
function reorderingDeps(
	depth: number,
	log: { fed: number[]; created?: number },
	failFirstDecoder = false,
): WebCodecsDeps<unknown> {
	return {
		createDecoder: (init) => {
			log.created = (log.created ?? 0) + 1;
			const fails = failFirstDecoder && log.created === 1;
			let held: { timestamp: number }[] = [];
			const emit = (c: { timestamp: number }) =>
				init.output({
					timestamp: c.timestamp,
					displayWidth: 64,
					displayHeight: 48,
					close() {},
				} as DecodedFrame);
			return {
				state: "configured",
				configure() {},
				decode(chunk: never) {
					const c = chunk as { timestamp: number };
					if (fails) {
						queueMicrotask(() => init.error(new Error("codec reclaimed")));
						return;
					}
					log.fed.push(c.timestamp);
					held.push(c);
					held.sort((a, b) => a.timestamp - b.timestamp);
					while (held.length > depth)
						emit(held.shift() as { timestamp: number });
				},
				async flush() {
					for (const c of held) emit(c);
					held = [];
				},
				close() {},
			};
		},
		createChunk: (init) => ({ timestamp: init.timestamp, type: init.type }),
		makeCanvas: () => ({}) as never,
	};
}

describe("WebCodecsFrameSource with B-frames", () => {
	test("the file really has B-frames: decode order differs from presentation order", () => {
		expect(
			track.samples.some(
				(s, i) =>
					i > 0 && s.cts < (track.samples[i - 1] as { cts: number }).cts,
			),
		).toBe(true);
	});

	test("every source time gives the frame at its presentation index, forward, jumping and seeking back", async () => {
		const log = { fed: [] as number[] };
		const source = new WebCodecsFrameSource<{ timestamp: number }>(
			track,
			new Uint8Array(0),
			4,
			reorderingDeps(3, log),
		);
		const ts = track.timescale;
		const present = track.samples
			.map((s) => (s.cts * 1e6) / ts)
			.sort((a, b) => a - b);
		const at = async (k: number) => {
			const f = await source.picture(present[k] as number);
			return Math.round(f.timestamp);
		};
		try {
			for (const k of [
				0, 1, 2, 3, 4, 5, 6, 7, 40, 41, 42, 89, 10, 11, 12, 30, 29,
			]) {
				const stamp = await at(k);
				expect(stamp).toBe(Math.round(present[k] as number));
			}
			// the preview and the export ask the same times: the same index answers both
			expect(source.indexAt(present[12] as number)).toBe(12);
			expect(source.indexAt((present[12] as number) + 500)).toBe(12);
		} finally {
			source.close();
		}
	});

	// V1 7666d59c0: source presentation time and the output clock may advance at different rates.
	test("different output clocks and playback rates select the native B-frame at the source timestamp", async () => {
		const source = new WebCodecsFrameSource<{ timestamp: number }>(
			track,
			new Uint8Array(),
			4,
			reorderingDeps(3, { fed: [] }),
		);
		try {
			for (const outputRate of [24, 25, 30, 60])
				for (const speed of [0.5, 1, 1.5]) {
					for (const frame of [1, 3, 10, 15, 5]) {
						// Offset the sample into a native frame, away from the decoder's 1 ms timestamp tolerance.
						const sourceUs =
							14_000 + Math.round(((frame * 1e6) / outputRate) * speed);
						const native = Math.floor((sourceUs * 30) / 1e6);
						const timestamp = (await source.picture(sourceUs)).timestamp;
						expect(
							timestamp,
							JSON.stringify({ outputRate, speed, frame }),
						).toBe(Math.round((native * 1e6) / 30));
					}
				}
		} finally {
			source.close();
		}
	});

	test("a failing decoder rejects the waiting request; close rejects too", async () => {
		const deps: WebCodecsDeps<unknown> = {
			...reorderingDeps(3, { fed: [] }),
			createDecoder: (init) => ({
				state: "configured",
				configure() {},
				decode() {
					init.error(new Error("synthetic decode error"));
				},
				flush: () => new Promise<void>(() => {}),
				close() {},
			}),
		};
		const source = new WebCodecsFrameSource(track, new Uint8Array(0), 4, deps);
		await expect(source.picture(0)).rejects.toThrow("synthetic decode error");
		source.close();
		await expect(source.picture(0)).rejects.toThrow("closed");
	});

	test("an async presented frame cannot resolve after the source closes", async () => {
		let releasePresentation!: (value: { timestamp: number }) => void;
		let started!: () => void;
		const presentationStarted = new Promise<void>((resolve) => {
			started = resolve;
		});
		const presentation = new Promise<{ timestamp: number }>((resolve) => {
			releasePresentation = resolve;
		});
		const deps: WebCodecsDeps<unknown> = {
			createDecoder: (init) => ({
				state: "configured",
				configure() {},
				decode(chunk: never) {
					const c = chunk as { timestamp: number };
					init.output({
						timestamp: c.timestamp,
						displayWidth: 64,
						displayHeight: 48,
						close() {},
					} as DecodedFrame);
				},
				async flush() {},
				close() {},
			}),
			createChunk: (init) => ({ timestamp: init.timestamp }),
			makeCanvas: () => ({}) as never,
			present: () => {
				started();
				return presentation;
			},
		};
		const source = new WebCodecsFrameSource(
			track,
			new Uint8Array(readFileSync(file)),
			0,
			deps,
		);
		const pending = source.picture(0);
		await presentationStarted;
		source.close();
		releasePresentation({ timestamp: 0 });
		await expect(pending).rejects.toThrow("superseded");
	});

	test("seeking back does not leave an old release point that costs another decode from the keyframe (#1305)", async () => {
		const log = { fed: [] as number[], created: 0 };
		const source = new WebCodecsFrameSource<{ timestamp: number }>(
			track,
			new Uint8Array(0),
			4,
			reorderingDeps(3, log),
		);
		const present = track.samples
			.map((s) => (s.cts * 1e6) / track.timescale)
			.sort((a, b) => a - b);
		try {
			for (let k = 0; k <= 25; k++) {
				await source.picture(present[k] as number);
				source.release(present[k] as number);
			}
			expect(log.created).toBe(1);
			for (const k of [5, 6, 7, 8, 9]) {
				await source.picture(present[k] as number);
				source.release(present[k] as number);
			}
			expect(log.created).toBe(2); // one reset for the seek back, none for the frames after it
		} finally {
			source.close();
		}
	});

	// #1305, 81c355618. After a reclaimed decoder, monotonic reads and releases following a backward seek use one decoder.
	test("recovering then seeking backwards starts a fresh release window at each destination", async () => {
		const times = track.samples
			.map((s) => (s.cts * 1e6) / track.timescale)
			.sort((a, b) => a - b);
		for (const start of [21, 30, 43]) {
			for (const rewind of [0, 4, 11]) {
				const log = { fed: [] as number[], created: 0 };
				const source = new WebCodecsFrameSource<{ timestamp: number }>(
					track,
					new Uint8Array(),
					4,
					reorderingDeps(3, log, true),
				);
				try {
					await expect(source.picture(times[start] as number)).rejects.toThrow(
						"codec reclaimed",
					);
					for (let i = start; i < start + 5; i++) {
						const t = times[i] as number;
						expect((await source.picture(t)).timestamp).toBe(Math.round(t));
						source.release(t);
					}
					const before = log.created;
					for (let i = rewind; i < rewind + 5; i++) {
						const t = times[i] as number;
						expect((await source.picture(t)).timestamp).toBe(Math.round(t));
						source.release(t);
					}
					expect(log.created, JSON.stringify({ start, rewind })).toBe(
						before + 1,
					);
				} finally {
					source.close();
				}
			}
		}
	});

	test("a decoder error is reported for its frame, then the next request decodes again (#1305)", async () => {
		const log = { fed: [] as number[], created: 0 };
		const source = new WebCodecsFrameSource<{ timestamp: number }>(
			track,
			new Uint8Array(0),
			4,
			reorderingDeps(3, log, true),
		);
		const present = track.samples
			.map((s) => (s.cts * 1e6) / track.timescale)
			.sort((a, b) => a - b);
		try {
			await expect(source.picture(present[3] as number)).rejects.toThrow(
				"codec reclaimed",
			);
			const f = await source.picture(present[3] as number);
			expect(Math.round(f.timestamp)).toBe(Math.round(present[3] as number));
		} finally {
			source.close();
		}
	});
});

describe("a frame that does not come says which situation it was (#2222)", () => {
	type Init = Parameters<WebCodecsDeps<unknown>["createDecoder"]>[0];
	const deps = (
		decoder: (init: Init) => {
			state?: string;
			decodeQueueSize?: number;
			decode(chunk: { timestamp: number }): void;
			flush?(): Promise<void>;
		},
	): WebCodecsDeps<unknown> => ({
		createDecoder: (init) => {
			const d = decoder(init);
			return {
				state: d.state ?? "configured",
				...(d.decodeQueueSize === undefined
					? {}
					: { decodeQueueSize: d.decodeQueueSize }),
				configure() {},
				decode: d.decode as never,
				flush: d.flush ?? (async () => {}),
				close() {},
			};
		},
		createChunk: (init) => ({ timestamp: init.timestamp }),
		makeCanvas: () => ({}) as never,
	});
	const failure = async (
		d: WebCodecsDeps<unknown>,
		reader: ConstructorParameters<
			typeof WebCodecsFrameSource
		>[1] = new Uint8Array(0),
	) => {
		const source = new WebCodecsFrameSource(track, reader, 4, d, {
			file: "clip.mp4",
			asset_id: "asset_a",
		});
		try {
			const error = await source.picture(1_000_000).then(
				() => undefined,
				(e: unknown) => e,
			);
			expect(error).toBeInstanceOf(FrameDecodeError);
			return error as FrameDecodeError;
		} finally {
			source.close();
		}
	};

	test("decoder error: its name and message, the file, codec, size and time", async () => {
		const e = await failure(
			deps((init) => ({
				decodeQueueSize: 3,
				decode: () =>
					queueMicrotask(() =>
						init.error(new DOMException("Decoding error.", "EncodingError")),
					),
			})),
		);
		expect(e.code).toBe("frame_not_decoded");
		expect(e.retryable).toBe(true);
		expect(e.details).toMatchObject({
			step: "decode",
			reason: "decoder_error",
			file: "clip.mp4",
			asset_id: "asset_a",
			codec: track.codec,
			width: 64,
			height: 48,
			frame: 30,
			frame_time_us: 1_000_000,
			requested_us: 1_000_000,
			samples: 90,
			decode_queue_size: 3,
			last_output_frame: null,
			error: { name: "EncodingError", message: "Decoding error." },
		});
		expect(e.message).toContain("frame 30 was not decoded");
		expect(e.message).toContain("EncodingError: Decoding error.");
		expect(e.message).toContain("clip.mp4");
		expect(e.message).toContain("at 1.000 s");
		// plain JSON: it crosses the renderer page, the worker and the job record
		expect(JSON.parse(JSON.stringify(e.details))).toEqual(e.details as never);
	});

	test("a sample the decoder refuses at once is a decoder error too", async () => {
		const e = await failure(
			deps(() => ({
				decode() {
					throw new DOMException("not a key frame", "DataError");
				},
			})),
		);
		expect(e.details.reason).toBe("decoder_error");
		expect(e.details.error?.name).toBe("DataError");
	});

	test("stream finished without the frame: no decoder error is claimed", async () => {
		const e = await failure(deps(() => ({ decode() {} })));
		expect(e.details).toMatchObject({
			reason: "flushed_without_frame",
			flushed: true,
			next_sample: 90,
		});
		expect(e.details.error).toBeUndefined();
		expect(e.retryable).toBe(false);
	});

	test("a failed flush is a decoder error", async () => {
		const e = await failure(
			deps(() => ({
				decode() {},
				flush: () =>
					Promise.reject(new DOMException("flush failed", "EncodingError")),
			})),
		);
		expect(e.details.reason).toBe("decoder_error");
		expect(e.details.error?.message).toBe("flush failed");
	});

	test("the wait ran out: no error is claimed and the queue is reported", async () => {
		const real = performance.now.bind(performance);
		let ahead = 0;
		performance.now = () => real() + ahead;
		try {
			const pending = failure(
				deps(() => ({ decodeQueueSize: 7, decode() {} })),
			);
			await Bun.sleep(30);
			ahead = 6000;
			const e = await pending;
			expect(e.details).toMatchObject({
				reason: "deadline_exceeded",
				flushed: false,
				decode_queue_size: 7,
			});
			expect(e.details.wait_ms).toBeGreaterThan(5000);
			expect(e.details.error).toBeUndefined();
			expect(e.message).toContain("reported no error");
			expect(e.retryable).toBe(true);
		} finally {
			performance.now = real;
		}
	});

	test("bytes that cannot be read are not blamed on the decoder", async () => {
		const e = await failure(
			deps(() => ({ decode() {} })),
			{
				read: () => Promise.reject(new Error("EIO: i/o error, read")),
			},
		);
		expect(e.details.reason).toBe("read_failed");
		expect(e.details.error?.message).toContain("EIO");
		expect(e.message).toContain("could not be read");
	});

	test("a failure to copy a decoded frame keeps its own error", async () => {
		const source = new WebCodecsFrameSource(track, new Uint8Array(0), 4, {
			...reorderingDeps(0, { fed: [] }),
			present: () => Promise.reject(new Error("no canvas memory")),
		});
		await expect(source.picture(0)).rejects.toThrow(/^no canvas memory$/);
		source.close();
	});
});
