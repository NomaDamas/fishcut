import { expect, test } from "bun:test";
import { frameBufferOf } from "../src/export/page/cache-payload.ts";

test("cache hit payload reaches the frame sink as an exact ArrayBuffer", () => {
	const source = new Uint8Array([9, 8, 7, 6, 5]);
	const view = source.subarray(1, 4);
	const buffer = frameBufferOf(view);

	expect(buffer).toBeInstanceOf(ArrayBuffer);
	expect([...new Uint8Array(buffer)]).toEqual([8, 7, 6]);
});
