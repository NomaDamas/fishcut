import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { createDocument } from "@fishcut/core/document";

let page: string;
beforeAll(async () => {
	const bundle = await Bun.build({
		entrypoints: [join(import.meta.dir, "../src/export/page/page.ts")],
		target: "browser",
		format: "iife",
	});
	const [script] = bundle.outputs;
	if (!bundle.success || !script)
		throw new Error(bundle.logs.map(String).join("\n"));
	page = await script.text();
});

// Exercise the production render loop, with an empty picture and an encoder whose write callbacks the test controls.
function render(width: number, height: number, failOnDispatch?: number) {
	const doc = createDocument({
		name: "queue",
		canvas: { width, height, fps: { num: 30, den: 1 } },
	});
	const frames = [0, 1, 2, 3];
	const writes: number[] = [];
	const acknowledgements: ReturnType<typeof Promise.withResolvers<void>>[] = [];
	const progress: number[] = [];
	let sampled = 0;
	const window = {
		fishcutHost: {
			job: async () => ({
				doc,
				sources: {},
				frames,
				mode: "export",
				fonts: [],
				table: {},
			}),
			frame: (rgba: ArrayBuffer) => {
				const index = new Uint8Array(rgba)[0] as number;
				if (index === failOnDispatch) throw new Error("dispatch failed");
				writes.push(index);
				const ack = Promise.withResolvers<void>();
				acknowledgements.push(ack);
				return ack.promise;
			},
			progress: (done: number) => progress.push(done),
		},
		fishcutRender: () => Promise.resolve({ frames: 0 }),
	};
	class OffscreenCanvas {
		getContext() {
			return {
				save() {},
				restore() {},
				fillRect() {},
				getImageData() {
					return { data: Uint8Array.of(sampled++) };
				},
			};
		}
	}
	runInNewContext(page, {
		window,
		OffscreenCanvas,
		performance,
		TextEncoder,
		TextDecoder,
	});
	return {
		result: window.fishcutRender(),
		writes,
		acknowledgements,
		progress,
		sampled: () => sampled,
	};
}

for (const [width, height, limit] of [
	[1080, 1920, 3],
	[2160, 3840, 1],
] as const) {
	test(`the ${width}x${height} renderer waits at ${limit} pending writes and drains its tail`, async () => {
		const r = render(width, height);
		await setImmediate();
		expect(r.writes).toHaveLength(limit);
		expect(r.sampled()).toBe(limit + 1);
		expect(r.progress).toEqual([]);
		for (let i = 0; i < 4; i++) {
			r.acknowledgements[i]?.resolve();
			await setImmediate();
			expect(r.writes).toHaveLength(Math.min(4, i + 1 + limit));
		}
		expect((await r.result).frames).toBe(4);
		expect(r.progress).toEqual([1, 2, 3, 4]);
		expect(r.writes).toEqual([0, 1, 2, 3]);
	});
}

test("the renderer propagates write failure with another frame already in flight", async () => {
	const r = render(1080, 1920);
	await setImmediate();
	expect(r.writes).toEqual([0, 1, 2]);
	const failure = r.result.then(
		() => null,
		(error: Error) => error.message,
	);
	r.acknowledgements[0]?.reject(new Error("write failure"));
	r.acknowledgements[1]?.reject(new Error("encoder closed"));
	r.acknowledgements[2]?.reject(new Error("encoder closed"));
	expect(await failure).toBe("write failure");
	expect(r.writes).toEqual([0, 1, 2]);
	expect(r.progress).toEqual([]);
});

test("a synchronous IPC failure aborts the render while a previous write is still pending", async () => {
	const r = render(1080, 1920, 1);
	const failure = r.result.then(
		() => null,
		(error: Error) => error.message,
	);
	expect(await failure).toBe("dispatch failed");
	expect(r.writes).toEqual([0]);
	r.acknowledgements[0]?.reject(new Error("renderer gone"));
	await setImmediate();
	expect(r.progress).toEqual([]);
});
