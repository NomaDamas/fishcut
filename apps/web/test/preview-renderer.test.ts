import { describe, expect, spyOn, test } from "bun:test";
import { hashPlan, Planner } from "@fishcut/core/planner";
import { FrameRenderer } from "../src/shared/lib/compositor/frame-renderer.ts";
import { LutCache } from "../src/shared/lib/compositor/lut-cache.ts";
import {
	countedAssets,
	previewDocument,
	recordingCanvas,
} from "./preview-renderer-fixture.ts";

describe("preview asset snapshot", () => {
	test("restores a native cache hit without running the Chromium draw", async () => {
		let fills = 0;
		let puts = 0;
		let reserves = 0;
		let publishes = 0;
		let reservedKey:
			| {
					document_revision?: string;
					font_fingerprint?: string;
					draw_width?: number;
					draw_height?: number;
			  }
			| undefined;
		const context = {
			save() {},
			restore() {},
			transform() {},
			fillRect() {
				fills++;
			},
			fillText() {},
			strokeText() {},
			drawImage() {},
			createImageData(width: number, height: number) {
				return { data: new Uint8ClampedArray(width * height * 4) };
			},
			putImageData() {
				puts++;
			},
			getImageData() {
				return { data: new Uint8ClampedArray(320 * 180 * 4) };
			},
		};
		const canvas = {
			width: 0,
			height: 0,
			getContext() {
				return context;
			},
		} as unknown as HTMLCanvasElement;
		const renderer = new FrameRenderer({
			canvas,
			mediaUrl: (id) => id,
			renderCache: async ({ op, key }) => {
				if (op === "reserve") {
					reserves++;
					reservedKey = key;
					return {
						enabled: true,
						status: "hit",
						cache_hit: true,
						payload: new Uint8Array(320 * 180 * 4),
					};
				}
				publishes++;
				return {
					enabled: true,
					status: "published",
					cache_hit: false,
					payload: null,
				};
			},
		});
		try {
			renderer.setDocument(previewDocument(1), {}, undefined, {
				revision: "42",
				fonts: "one",
			});
			await renderer.draw(0);
			expect(reserves).toBe(1);
			expect(reservedKey).toMatchObject({
				document_revision: "42",
				font_fingerprint: "one",
				draw_width: 320,
				draw_height: 180,
			});
			expect(puts).toBe(1);
			expect(publishes).toBe(0);
			expect(fills).toBe(0);
		} finally {
			renderer.dispose();
		}
	});

	test("publishes a Chromium miss and keeps drawing when the cache is unavailable", async () => {
		const calls: string[] = [];
		const payloadLengths: number[] = [];
		const { canvas } = recordingCanvas();
		const renderer = new FrameRenderer({
			canvas,
			mediaUrl: (id) => id,
			renderCache: async ({ op, payload }) => {
				calls.push(op);
				if (payload) payloadLengths.push(payload.byteLength);
				if (op === "reserve")
					return {
						enabled: true,
						status: "leader",
						cache_hit: false,
						payload: null,
					};
				return {
					enabled: true,
					status: "published",
					cache_hit: false,
					payload: null,
				};
			},
		});
		try {
			renderer.setDocument(previewDocument(1), {});
			const drawn = await renderer.draw(0);
			expect(drawn?.frame).toBe(0);
			expect(calls).toEqual(["reserve", "publish"]);
			expect(payloadLengths).toEqual([320 * 180 * 4]);
		} finally {
			renderer.dispose();
		}
	});

	test("cancels a leader reservation when publishing the Chromium fallback fails", async () => {
		const calls: string[] = [];
		const { canvas } = recordingCanvas();
		const renderer = new FrameRenderer({
			canvas,
			mediaUrl: (id) => id,
			renderCache: async ({ op }) => {
				calls.push(op);
				if (op === "reserve")
					return {
						enabled: true,
						status: "leader",
						cache_hit: false,
						payload: null,
					};
				if (op === "publish") throw new Error("cache unavailable");
				return {
					enabled: true,
					status: "canceled",
					cache_hit: false,
					payload: null,
				};
			},
		});
		try {
			renderer.setDocument(previewDocument(1), {});
			await renderer.draw(0);
			expect(calls).toEqual(["reserve", "publish", "cancel"]);
		} finally {
			renderer.dispose();
		}
	});

	test("publishes Chromium pixels when the native candidate fails exact parity", async () => {
		let published: Uint8Array | undefined;
		const { canvas } = recordingCanvas();
		const renderer = new FrameRenderer({
			canvas,
			mediaUrl: (id) => id,
			renderSolid: async () => ({
				enabled: true,
				status: "rendered",
				cache_hit: false,
				payload: new Uint8Array(320 * 180 * 4).fill(1),
			}),
			renderCache: async ({ op, payload }) => {
				if (op === "reserve")
					return {
						enabled: true,
						status: "leader",
						cache_hit: false,
						payload: null,
					};
				if (op === "publish") published = payload;
				return {
					enabled: true,
					status: "published",
					cache_hit: false,
					payload: null,
				};
			},
		});
		try {
			renderer.setDocument(previewDocument(1), {});
			await renderer.draw(0);
			expect(published).toBeDefined();
			expect(published?.every((value) => value === 0)).toBe(true);
		} finally {
			renderer.dispose();
		}
	});

	test("a daemon that keeps no frames is asked once, and its answer costs the next frames nothing", async () => {
		const off = {
			enabled: false,
			status: "disabled",
			cache_hit: false,
			payload: null,
		};
		for (const withSolid of [false, true]) {
			const asked: string[] = [];
			const { canvas, reads } = recordingCanvas();
			const renderer = new FrameRenderer({
				canvas,
				mediaUrl: (id) => id,
				renderCache: async ({ op }) => {
					asked.push(op);
					return off;
				},
				...(withSolid
					? {
							renderSolid: async () => {
								asked.push("solid");
								return off;
							},
						}
					: {}),
			});
			try {
				renderer.setDocument(previewDocument(1), {});
				for (let frame = 0; frame < 5; frame++)
					expect((await renderer.draw(frame))?.frame).toBe(frame);
				// an edit brings a new document to the same renderer: still off
				renderer.setDocument(previewDocument(1), {});
				await renderer.draw(6);
				expect(asked).toHaveLength(1);
				expect(reads()).toBe(0);
			} finally {
				renderer.dispose();
			}
		}
	});

	test("a cache that cannot be asked is not asked again for every frame", async () => {
		for (const refused of ["renderCache", "renderSolid"] as const) {
			let asked = 0;
			const { canvas, reads } = recordingCanvas();
			const renderer = new FrameRenderer({
				canvas,
				mediaUrl: (id) => id,
				[refused]: async () => {
					asked++;
					throw new Error("403 remote_route_forbidden");
				},
			});
			try {
				renderer.setDocument(previewDocument(1), {});
				for (let frame = 0; frame < 5; frame++)
					expect((await renderer.draw(frame))?.frame).toBe(frame);
				expect(asked).toBe(1);
				expect(reads()).toBe(0);
			} finally {
				renderer.dispose();
			}
		}
	});

	test("a preview without the cache, a phone's, never reads the canvas back", async () => {
		const { canvas, reads } = recordingCanvas();
		const renderer = new FrameRenderer({ canvas, mediaUrl: (id) => id });
		try {
			renderer.setDocument(previewDocument(1), {});
			for (let frame = 0; frame < 3; frame++) await renderer.draw(frame);
			expect(reads()).toBe(0);
		} finally {
			renderer.dispose();
		}
	});

	test("an edit brings its revision and fonts to the renderer that is there", async () => {
		const keys: string[] = [];
		const { canvas } = recordingCanvas();
		const renderer = new FrameRenderer({
			canvas,
			mediaUrl: (id) => id,
			renderCache: async ({ op, key }) => {
				if (op === "reserve")
					keys.push(`${key.document_revision} ${key.font_fingerprint}`);
				return {
					enabled: true,
					status: op === "reserve" ? "leader" : "published",
					cache_hit: false,
					payload: null,
				};
			},
		});
		try {
			const doc = previewDocument(1);
			renderer.setDocument(doc, {}, undefined, { revision: "1", fonts: "a" });
			await renderer.draw(0);
			renderer.setDocument(doc, {}, undefined, { revision: "2", fonts: "b" });
			await renderer.draw(0);
			// a card preview's document is no committed revision
			renderer.setDocument(doc, {});
			await renderer.draw(0);
			// each new document also draws the last frame again by itself
			expect([...new Set(keys)]).toEqual(["1 a", "2 b", `${doc.id} none`]);
		} finally {
			renderer.dispose();
		}
	});

	test("a pending font holds the first paint and a replacement document cancels that paint", async () => {
		const gate = Promise.withResolvers<void>();
		const frames: number[] = [];
		const renderer = new FrameRenderer({
			canvas: recordingCanvas().canvas,
			mediaUrl: (id) => id,
			onDrawn: (f) => frames.push(f.frame),
		});
		try {
			renderer.setDocument(previewDocument(1), {}, gate.promise);
			renderer.request(0);
			await Bun.sleep(0);
			expect(frames).toEqual([]);
			renderer.setDocument(previewDocument(1), {});
			await renderer.requestReady(1, new AbortController().signal);
			gate.resolve();
			await Bun.sleep(0);
			expect(frames).toEqual([1]);
		} finally {
			gate.resolve();
			renderer.dispose();
		}
	});

	for (const count of [8, 4000, 10000])
		test(`draws do not rescan ${count} media-bin assets`, async () => {
			const counted = countedAssets(previewDocument(count));
			const { canvas } = recordingCanvas();
			const renderer = new FrameRenderer({ canvas, mediaUrl: (id) => id });
			try {
				const oracle = new Planner(previewDocument(count));
				renderer.setDocument(counted.doc, {});
				counted.reset();
				for (let frame = 0; frame < 12; frame++) {
					const result = await renderer.draw(frame);
					expect(result?.plan_hash).toBe(hashPlan(oracle.frame(frame)));
				}
				console.log(
					`PREVIEW_ASSET_VISITS assets=${count} frames=12 draw_asset_reads=${counted.visits}`,
				);
				expect(counted.visits).toBe(0);
			} finally {
				renderer.dispose();
			}
		});
	// V1 #343, 7e2551fb7: changing where the next picture starts also changes which picture owns earlier frames.
	test("revising a cut redraws the expected picture on both sides of its old and new boundary", async () => {
		const base = previewDocument(2);
		const first = base.tracks[0]?.segments[0];
		const other = base.assets[1];
		if (!first || !other) throw new Error("two picture fixture");
		const withCut = (cut: number) => ({
			...base,
			assets: base.assets.map((a) =>
				a === other ? { ...a, props: { ...a.props, color: "#fedcba" } } : a,
			),
			tracks: base.tracks.map((t) => ({
				...t,
				segments: [
					{ ...first, duration_us: cut },
					{
						...first,
						id: "second",
						asset_id: other.id,
						at_us: cut,
						duration_us: 2_000_000 - cut,
					},
				],
			})),
		});
		const { canvas } = recordingCanvas();
		const renderer = new FrameRenderer({ canvas, mediaUrl: (id) => id });
		try {
			let oldFrame = 15;
			renderer.setDocument(withCut(500_000), {});
			for (const newFrame of [27, 5, 33, 12, 24]) {
				const cut = Math.ceil((newFrame * 1e6) / 30);
				const doc = withCut(cut);
				const oracle = new Planner(doc);
				renderer.setDocument(doc, {});
				for (const frame of [oldFrame - 1, oldFrame, newFrame - 1, newFrame]) {
					const plan = oracle.frame(frame);
					expect(plan.ops.map((op) => op.segment_id)).toEqual([
						frame < newFrame ? first.id : "second",
					]);
					expect((await renderer.draw(frame))?.plan_hash).toBe(hashPlan(plan));
				}
				oldFrame = newFrame;
			}
		} finally {
			renderer.dispose();
		}
	});

	test("request pump coalesces intervening playhead updates and avoids duplicate completed frames", async () => {
		const { canvas } = recordingCanvas();
		const frames: number[] = [];
		let finish: (() => void) | undefined;
		const done = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const renderer = new FrameRenderer({
			canvas,
			mediaUrl: (id) => id,
			onDrawn: (f) => {
				frames.push(f.frame);
				if (f.frame === 5) finish?.();
			},
		});
		try {
			renderer.setDocument(previewDocument(8), {});
			renderer.request(0);
			renderer.request(1);
			renderer.request(2);
			renderer.request(5);
			await done;
			expect(frames).toEqual([0, 5]);
			renderer.request(5);
			await Promise.resolve();
			expect(frames).toEqual([0, 5]);
		} finally {
			renderer.dispose();
		}
	});
	test("readiness joins a pending frame and reports the composited target only once", async () => {
		const { canvas } = recordingCanvas();
		const shown: number[] = [];
		const renderer = new FrameRenderer({
			canvas,
			mediaUrl: (id) => id,
			onDrawn: (f) => shown.push(f.frame),
		});
		const { signal } = new AbortController();
		try {
			renderer.setDocument(previewDocument(8), {});
			renderer.request(3);
			await Promise.all([
				renderer.requestReady(3, signal),
				renderer.requestReady(3, signal),
			]);
			await renderer.requestReady(3, signal);
			expect(shown).toEqual([3]);
			await expect(
				renderer.requestReady(4, AbortSignal.abort()),
			).rejects.toThrow();
			expect(shown).toEqual([3]);
		} finally {
			renderer.dispose();
		}
	});
	test("seeking during a stalled passive fetch aborts it and paints only the requested frame", async () => {
		const originalFetch = globalThis.fetch;
		const originalBitmap = globalThis.createImageBitmap;
		const started = Promise.withResolvers<void>();
		let requests = 0,
			aborted = false;
		globalThis.fetch = Object.assign(
			async (_url: RequestInfo | URL, init?: RequestInit) => {
				if (++requests === 1) {
					started.resolve();
					await new Promise<void>((_, reject) =>
						init?.signal?.addEventListener(
							"abort",
							() => {
								aborted = true;
								reject(new DOMException("aborted", "AbortError"));
							},
							{ once: true },
						),
					);
				}
				return new Response("picture");
			},
			{ preconnect: originalFetch.preconnect },
		);
		globalThis.createImageBitmap = (async () => ({
			width: 320,
			height: 180,
			close() {},
		})) as typeof createImageBitmap;
		const frames: number[] = [];
		const renderer = new FrameRenderer({
			canvas: recordingCanvas().canvas,
			mediaUrl: (id) => id,
			onDrawn: (f) => frames.push(f.frame),
		});
		try {
			renderer.setDocument(previewDocument(1, { path: "held.png" }), {});
			renderer.request(0);
			await started.promise;
			await renderer.requestReady(1, new AbortController().signal);
			expect(aborted).toBe(true);
			expect(requests).toBe(2);
			expect(frames).toEqual([1]);
		} finally {
			renderer.dispose();
			globalThis.fetch = originalFetch;
			globalThis.createImageBitmap = originalBitmap;
		}
	});
	test("returning to the painted frame while another frame decodes settles without repainting", async () => {
		const oldFetch = globalThis.fetch;
		const started = Promise.withResolvers<void>();
		let aborted = false;
		globalThis.fetch = Object.assign(
			(_url: RequestInfo | URL, init?: RequestInit) =>
				new Promise<Response>((_, reject) => {
					init?.signal?.addEventListener(
						"abort",
						() => {
							aborted = true;
							reject(new DOMException("aborted", "AbortError"));
						},
						{ once: true },
					);
					started.resolve();
				}),
			{ preconnect: oldFetch.preconnect },
		);
		const frames: number[] = [];
		const renderer = new FrameRenderer({
			canvas: recordingCanvas().canvas,
			mediaUrl: (id) => id,
			onDrawn: (f) => frames.push(f.frame),
		});
		try {
			const doc = previewDocument(1, { path: "held.png" });
			renderer.setDocument(
				{
					...doc,
					tracks: doc.tracks.map((t) => ({
						...t,
						segments: t.segments.map((s) => ({ ...s, at_us: 33_334 })),
					})),
				},
				{},
			);
			const signal = new AbortController().signal;
			await renderer.requestReady(0, signal);
			renderer.request(2);
			await started.promise;
			await renderer.requestReady(0, signal);
			expect(aborted).toBe(true);
			expect(frames).toEqual([0]);
		} finally {
			renderer.dispose();
			globalThis.fetch = oldFetch;
		}
	}, 1000);
	test("a genuine document replacement invalidates LUT misses once, independently of frame count", async () => {
		const reset = spyOn(LutCache.prototype, "reset");
		const renderer = new FrameRenderer({
			canvas: recordingCanvas().canvas,
			mediaUrl: (id) => id,
		});
		try {
			const doc = previewDocument(1);
			renderer.setDocument(doc, {});
			const initial = reset.mock.calls.length;
			await renderer.requestReady(0, new AbortController().signal);
			renderer.setDocument(doc, {});
			await renderer.requestReady(1, new AbortController().signal);
			expect(reset.mock.calls.length).toBe(initial);
			renderer.setDocument({ ...doc }, {});
			await renderer.requestReady(2, new AbortController().signal);
			expect(reset.mock.calls.length).toBe(initial + 1);
		} finally {
			renderer.dispose();
			reset.mockRestore();
		}
	});
	test("public planner update refreshes the cached asset index only when the document snapshot changes", async () => {
		const { canvas } = recordingCanvas();
		const renderer = new FrameRenderer({ canvas, mediaUrl: (id) => id });
		try {
			const first = previewDocument(8);
			renderer.setDocument(first, {});
			const next = {
				...previewDocument(8),
				assets: previewDocument(8).assets.map((m) => ({
					...m,
					id: m.id === "shown" ? "replaced" : m.id,
				})),
				tracks: first.tracks.map((t) => ({
					...t,
					segments: t.segments.map((s) => ({ ...s, asset_id: "replaced" })),
				})),
			};
			renderer.planner?.update(next, ["shown-segment"]);
			const result = await renderer.draw(0);
			expect(result?.plan_hash).toBe(hashPlan(new Planner(next).frame(0)));
		} finally {
			renderer.dispose();
		}
	});

	// V1 8aab55ce0, 4cc248d22: any changed asset path or content hash invalidates an outstanding decode.
	const relinks = ["old.png", "new.png", "다른 그림.png"].flatMap((path) =>
		["0", "1", "f"]
			.filter((sha) => path !== "old.png" || sha !== "0")
			.map((sha) => ({ path, sha })),
	);
	for (const change of relinks)
		test(`pending decode discards old frame and reopens ${change.path}, hash ${change.sha} under the same id`, async () => {
			const beforeFetch = globalThis.fetch;
			const beforeBitmap = globalThis.createImageBitmap;
			const closed: string[] = [];
			const fetched: string[] = [];
			let release: (() => void) | undefined;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			globalThis.fetch = Object.assign(
				async (input: RequestInfo | URL) => {
					const url = String(input);
					fetched.push(url);
					if (fetched.length === 1) await gate;
					return new Response(url);
				},
				{ preconnect: beforeFetch.preconnect },
			);
			globalThis.createImageBitmap = (async (input: ImageBitmapSource) => {
				if (!(input instanceof Blob)) throw new Error("fixture expects Blob");
				const id = await input.text();
				return {
					id,
					close() {
						closed.push(id);
					},
				} as unknown as ImageBitmap;
			}) as typeof createImageBitmap;
			const { canvas, pictures } = recordingCanvas();
			let version = "old";
			const renderer = new FrameRenderer({
				canvas,
				mediaUrl: (id) => `${version}/${id}`,
			});
			try {
				renderer.setDocument(previewDocument(1, { path: "old.png" }), {});
				const old = renderer.draw(0);
				version = "new";
				renderer.setDocument(
					previewDocument(1, { path: change.path, sha: change.sha }),
					{},
				);
				release?.();
				expect(await old).toBeUndefined();
				const fresh = await renderer.draw(0);
				expect(fresh?.frame).toBe(0);
				expect(fetched).toEqual(["old/shown", "new/shown"]);
				expect(pictures).toHaveLength(1);
				expect(pictures[0]).toMatchObject({ id: "new/shown" });
				await Promise.resolve();
				expect(closed).toContain("old/shown");
				renderer.setDocument(
					{ ...previewDocument(1), assets: [], tracks: [] },
					{},
				);
				await Bun.sleep(0);
				expect(closed).toContain("new/shown");
			} finally {
				renderer.dispose();
				globalThis.fetch = beforeFetch;
				globalThis.createImageBitmap = beforeBitmap;
			}
		});
});
