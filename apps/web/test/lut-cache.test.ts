// The preview's lookup cache (goal capcut-render row 51, #1307): a CapCut filter is an extension-less effect folder
// the daemon resolves to a file; the cache must decode it, report a table it cannot read once, and not keep a failure
// for good (L4).
import { expect, test } from "bun:test";
import { LutCache } from "../src/shared/lib/compositor/lut-cache.ts";

function vf(size: number): Uint8Array {
	const bytes = new Uint8Array(10 + size ** 3 * 12);
	bytes.set([0x56, 0x46, 0x5f, 0x56]);
	const dv = new DataView(bytes.buffer);
	for (const at of [4, 6, 8]) dv.setUint16(at, size, true);
	return bytes;
}

const answer = (body: Uint8Array | undefined) =>
	(async () =>
		body
			? new Response(body as unknown as BodyInit, { status: 200 })
			: new Response("nope", { status: 404 })) as unknown as typeof fetch;

test("an effect folder path decodes from the file the daemon sends", async () => {
	const missing: string[] = [];
	const cache = new LutCache(
		(p) => `/api/capcut-luts/file?path=${p}`,
		(p) => missing.push(p),
		answer(vf(2)),
	);
	const lut = await cache.get("Cache/effect/123/abc");
	expect(lut?.size).toBe(2);
	expect(missing).toEqual([]);
});

test("an unreadable table is drawn without and reported once", async () => {
	const missing: string[] = [];
	const cache = new LutCache(
		(p) => p,
		(p) => missing.push(p),
		answer(vf(2).subarray(0, 20)),
	);
	expect(await cache.get("Cache/effect/9/h")).toBeUndefined();
	expect(await cache.get("Cache/effect/9/h")).toBeUndefined();
	expect(missing).toEqual(["Cache/effect/9/h"]);
});

test("a failure is asked again after reset, a success is kept", async () => {
	let body: Uint8Array | undefined;
	let calls = 0;
	const fetchFile = (async () => {
		calls++;
		return body
			? new Response(body as unknown as BodyInit)
			: new Response("nope", { status: 404 });
	}) as unknown as typeof fetch;
	const missing: string[] = [];
	const cache = new LutCache(
		(p) => p,
		(p) => missing.push(p),
		fetchFile,
	);
	expect(await cache.get("Cache/effect/5/h")).toBeUndefined();
	body = vf(2);
	expect(await cache.get("Cache/effect/5/h")).toBeUndefined(); // still the kept failure
	await cache.reset();
	expect((await cache.get("Cache/effect/5/h"))?.size).toBe(2);
	const before = calls;
	await cache.reset();
	await cache.get("Cache/effect/5/h");
	expect(calls).toBe(before);
	expect(missing).toEqual(["Cache/effect/5/h"]);
});

test("a stalled optional LUT lets the cold picture draw, and reset can recover it", async () => {
	let attempts = 0;
	let signal: AbortSignal | null | undefined;
	const missing: string[] = [];
	const fetchFile = (async (_input: RequestInfo | URL, init?: RequestInit) => {
		attempts++;
		if (attempts === 1) {
			signal = init?.signal;
			// Some browser operations do not settle merely because fetch is aborted.
			return new Promise<Response>(() => {});
		}
		return new Response(vf(2) as unknown as BodyInit);
	}) as typeof fetch;
	const cache = new LutCache(
		(path) => path,
		(path) => missing.push(path),
		fetchFile,
		15,
	);
	const path = "Cache/effect/stalled";
	const first = cache.get(path);
	expect(cache.get(path)).toBe(first);
	expect(await first).toBeUndefined();
	expect(signal?.aborted).toBe(true);
	expect(await cache.get(path)).toBeUndefined();
	expect(attempts).toBe(1);
	expect(missing).toEqual([path]);
	await cache.reset();
	expect((await cache.get(path))?.size).toBe(2);
	expect(attempts).toBe(2);
});
