import { expect, test } from "bun:test";
import { loadFonts } from "../src/shared/lib/compositor/fonts.ts";

// Restore host descriptors even under Bun, which may not provide these DOM globals.
function replace(target: object, key: string, value: unknown): () => void {
	const previous = Object.getOwnPropertyDescriptor(target, key);
	Object.defineProperty(target, key, {
		configurable: true,
		writable: true,
		value,
	});
	return () => {
		if (previous) Object.defineProperty(target, key, previous);
		else Reflect.deleteProperty(target, key);
	};
}

test("a stalled face is evicted after timeout, and only the recovered face is registered", async () => {
	const font = { family: "Cold face", weight: 400, url: "/synthetic-font" };
	let attempts = 0,
		decodes = 0,
		added = 0;
	const signals: AbortSignal[] = [];
	let finishSlow = () => {};
	const restoreFetch = replace(
		globalThis,
		"fetch",
		async (_url: string, init: RequestInit) => {
			attempts++;
			if (init.signal) signals.push(init.signal);
			return new Response(new Uint8Array([1, 2, 3]));
		},
	);
	const restoreFace = replace(
		globalThis,
		"FontFace",
		class {
			async load() {
				if (++decodes === 1)
					await new Promise<void>((r) => {
						finishSlow = r;
					});
				return this;
			}
		},
	);
	const restoreDoc = replace(globalThis, "document", {
		fonts: {
			add: () => {
				added++;
			},
		},
	});
	// Shorten the deadline for this test without changing the production loader interface.
	const timer = globalThis.setTimeout;
	const restoreTimer = replace(
		globalThis,
		"setTimeout",
		(fn: () => void, ms: number) => timer(fn, Math.min(ms, 30)),
	);
	try {
		const first = loadFonts([font]);
		const cancel = new AbortController();
		const second = loadFonts([font], cancel.signal);
		cancel.abort();
		await expect(second).rejects.toHaveProperty("name", "AbortError");
		expect(attempts).toBe(1);
		expect(signals[0]?.aborted).toBe(false);
		await expect(first).rejects.toHaveProperty("name", "TimeoutError");
		expect(signals[0]?.aborted).toBe(true);
		await loadFonts([font]);
		expect(attempts).toBe(2);
		expect(added).toBe(1);
		finishSlow();
		await Promise.resolve();
		await loadFonts([font]);
		expect(attempts).toBe(2);
		expect(added).toBe(1);
	} finally {
		restoreTimer();
		finishSlow();
		restoreDoc();
		restoreFace();
		restoreFetch();
	}
});

test("replacing a face keeps the last good one and stale completions never take its slot", async () => {
	const installed = new Set<{ url: string }>();
	const family = "Versioned face";
	const font = (url: string) => [{ family, weight: 600, url }];
	const readB = Promise.withResolvers<void>();
	const finishB = Promise.withResolvers<void>();
	let slowB = true;
	const fetches: string[] = [];
	const restoreFetch = replace(globalThis, "fetch", async (url: string) => {
		fetches.push(url);
		return url === "broken"
			? new Response("", { status: 404 })
			: new Response(url);
	});
	const restoreFace = replace(
		globalThis,
		"FontFace",
		class {
			url: string;
			constructor(_family: string, data: ArrayBuffer) {
				this.url = new TextDecoder().decode(data);
			}
			async load() {
				if (this.url === "B" && slowB) {
					slowB = false;
					readB.resolve();
					await finishB.promise;
				}
				return this;
			}
		},
	);
	const restoreDoc = replace(globalThis, "document", { fonts: installed });
	const active = () => [...installed].map((face) => face.url);
	try {
		await loadFonts(font("A"));
		const superseded = loadFonts(font("B"));
		const rejected = superseded.catch((error: unknown) => error);
		await readB.promise;
		expect(active()).toEqual(["A"]);
		await loadFonts(font("A")); // restore while B is still decoding
		expect(await rejected).toHaveProperty("name", "AbortError");
		await loadFonts(font("C"));
		finishB.resolve();
		await Promise.resolve();
		expect(active()).toEqual(["C"]);
		await expect(loadFonts(font("broken"))).rejects.toThrow("404");
		expect(active()).toEqual(["C"]);
		await loadFonts(font("A"));
		await loadFonts(font("B"));
		await loadFonts(font("A"));
		expect(active()).toEqual(["A"]);
		expect(fetches).toEqual(["A", "B", "C", "broken", "A", "B", "A"]);
	} finally {
		finishB.resolve();
		restoreDoc();
		restoreFace();
		restoreFetch();
	}
});
