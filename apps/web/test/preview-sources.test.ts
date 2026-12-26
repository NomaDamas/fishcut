import { afterEach, describe, expect, test } from "bun:test";
import type { Mp4Track } from "@fishcut/core/compositor";
import { WebCodecsSource } from "../src/shared/lib/compositor/sources.ts";

const originalDecoder = globalThis.VideoDecoder;
const originalChunk = globalThis.EncodedVideoChunk;
const decoders: FakeDecoder[] = [];
class FakeDecoder {
	state: CodecState = "unconfigured";
	constructor(readonly callbacks: VideoDecoderInit) {
		decoders.push(this);
	}
	configure() {
		this.state = "configured";
	}
	decode() {}
	flush() {
		return Promise.resolve();
	}
	close() {
		this.state = "closed";
	}
}
function installDecoder() {
	decoders.length = 0;
	globalThis.VideoDecoder = FakeDecoder as unknown as typeof VideoDecoder;
	globalThis.EncodedVideoChunk =
		class {} as unknown as typeof EncodedVideoChunk;
}
afterEach(() => {
	globalThis.VideoDecoder = originalDecoder;
	globalThis.EncodedVideoChunk = originalChunk;
});
const track: Mp4Track = {
	codec: "avc1.42001e",
	description: new Uint8Array(),
	width: 16,
	height: 16,
	rotation: 0,
	timescale: 30,
	samples: Array.from({ length: 10 }, (_, i) => ({
		offset: i,
		size: 1,
		dts: i,
		cts: i,
		duration: 1,
		key: i === 0,
	})),
};
async function settled(promise: Promise<unknown>) {
	return Promise.race([
		promise.then(
			() => "resolved",
			() => "rejected",
		),
		Bun.sleep(70).then(() => "pending"),
	]);
}
describe("preview decoder request lifetime", () => {
	// 9a218b060 (#1151): every caller for the same frame settles, even when one decoder generation ends with work outstanding.
	test("decoder completion, error and close settle every waiter for the requested samples", async () => {
		for (const copies of [1, 2, 5]) {
			for (const ending of ["output", "error", "close"]) {
				installDecoder();
				const source = new WebCodecsSource(track, new Uint8Array(10));
				try {
					const times = [0, 33_333, 66_667].flatMap((time) =>
						Array<number>(copies).fill(time),
					);
					const pending = times.map((at) => settled(source.picture(at)));
					const decoder = decoders[0];
					if (!decoder) throw Error("missing decoder");
					if (ending === "output") {
						for (const timestamp of [...new Set(times)].reverse())
							decoder.callbacks.output({
								timestamp,
								close() {},
							} as unknown as VideoFrame);
					} else if (ending === "error")
						decoder.callbacks.error(
							new DOMException("fixture", "EncodingError"),
						);
					else source.close();
					expect(await Promise.all(pending)).toEqual(
						times.map(() => (ending === "output" ? "resolved" : "rejected")),
					);
				} finally {
					source.close();
				}
			}
		}
	});

	test("decoder error rejects a pending frame instead of keeping the preview pump waiting", async () => {
		installDecoder();
		const source = new WebCodecsSource(track, new Uint8Array(10));
		const pending = source.picture(0);
		const status = settled(pending);
		decoders[0]?.callbacks.error(
			new DOMException("synthetic decode error", "EncodingError"),
		);
		try {
			expect(await status).toBe("rejected");
		} finally {
			source.close();
		}
	});
	test("closing an asset settles pending picture requests", async () => {
		installDecoder();
		const source = new WebCodecsSource(track, new Uint8Array(10));
		const pending = source.picture(0);
		const status = settled(pending);
		source.close();
		expect(await status).toBe("rejected");
	});
	test("a completed flush without the requested frame rejects instead of awaiting an event that cannot arrive", async () => {
		installDecoder();
		const source = new WebCodecsSource(track, new Uint8Array(10));
		try {
			expect(await settled(source.picture(0))).toBe("rejected");
		} finally {
			source.close();
		}
	});
	for (const ending of ["error", "close"] as const)
		test(`${ending} also settles a pending decoder flush`, async () => {
			installDecoder();
			const source = new WebCodecsSource(track, new Uint8Array(10));
			const pending = source.picture(0);
			const decoder = decoders[0];
			if (!decoder) throw new Error("missing fake decoder");
			decoder.flush = () => new Promise<void>(() => {});
			const status = settled(pending);
			await Bun.sleep(45);
			if (ending === "error")
				decoder.callbacks.error(
					new DOMException("decode failed", "EncodingError"),
				);
			else source.close();
			try {
				expect(await status).toBe("rejected");
			} finally {
				source.close();
			}
		});
	test("concurrent requests for one decoded sample both settle", async () => {
		installDecoder();
		const source = new WebCodecsSource(track, new Uint8Array(10));
		try {
			const one = source.picture(0);
			const two = source.picture(0);
			const statuses = [settled(one), settled(two)];
			decoders[0]?.callbacks.output({
				timestamp: 0,
				close() {},
			} as unknown as VideoFrame);
			expect(await Promise.all(statuses)).toEqual(["resolved", "resolved"]);
		} finally {
			source.close();
		}
	});

	test("forward frames reuse one decoder and a released backward seek resets at the keyframe", async () => {
		installDecoder();
		const source = new WebCodecsSource(track, new Uint8Array(10));
		const frame = (timestamp: number) =>
			({ timestamp, close() {} }) as unknown as VideoFrame;
		try {
			const first = source.picture(0);
			decoders[0]?.callbacks.output(frame(0));
			await first;
			const next = source.picture(33_334);
			decoders[0]?.callbacks.output(frame(33_333));
			await next;
			expect(decoders).toHaveLength(1);
			source.release(33_334);
			const backward = source.picture(0);
			expect(decoders).toHaveLength(2);
			decoders[1]?.callbacks.output(frame(0));
			await backward;
		} finally {
			source.close();
		}
	});
});
