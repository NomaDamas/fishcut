import { describe, expect, test } from "bun:test";
import { Writable } from "node:stream";

const { writeFrame } = require("../src/export/page/write-frame.cjs") as {
	writeFrame: (stdin: Writable, rgba: ArrayBuffer) => Promise<void>;
};

describe("export frame writes", () => {
	test("rejects immediately when ffmpeg input is already closed", async () => {
		const stdin = new Writable({
			write: (_chunk, _encoding, callback) => callback(),
		});
		stdin.on("error", () => {});
		stdin.destroy();

		await expect(writeFrame(stdin, new ArrayBuffer(4))).rejects.toThrow(
			"ffmpeg input is not writable",
		);
	});

	test("two queued frames preserve byte order and each waits for its own write callback", async () => {
		const received: number[] = [];
		const callbacks: (() => void)[] = [];
		const stdin = new Writable({
			highWaterMark: 1,
			write: (chunk, _encoding, callback) => {
				received.push(chunk[0]);
				callbacks.push(callback);
			},
		});
		const finished: number[] = [];
		const first = writeFrame(stdin, Uint8Array.of(1).buffer).then(() =>
			finished.push(1),
		);
		const second = writeFrame(stdin, Uint8Array.of(2).buffer).then(() =>
			finished.push(2),
		);
		expect(received).toEqual([1]);
		expect(finished).toEqual([]);
		callbacks.shift()?.();
		await first;
		expect(received).toEqual([1, 2]);
		expect(finished).toEqual([1]);
		callbacks.shift()?.();
		await second;
		expect(finished).toEqual([1, 2]);
		stdin.end();
	});

	test("rejects an asynchronous stream write error", async () => {
		const failure = new Error("synthetic ffmpeg stdin failure");
		const stdin = new Writable({
			write: (_chunk, _encoding, callback) => {
				setTimeout(() => callback(failure), 0);
			},
		});
		// The renderer's process-level handler consumes this event; keep the unit test's stream equivalent.
		stdin.on("error", () => {});

		await expect(writeFrame(stdin, new ArrayBuffer(4))).rejects.toBe(failure);
	});
});
