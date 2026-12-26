import { afterEach, describe, expect, test } from "bun:test";
import { FrameRenderer } from "../src/shared/lib/compositor/frame-renderer.ts";
import { VideoElementSource } from "../src/shared/lib/compositor/sources.ts";
import {
	previewDocument,
	recordingCanvas,
} from "./preview-renderer-fixture.ts";

const originalFetch = globalThis.fetch;
const originalDocument = Object.getOwnPropertyDescriptor(
	globalThis,
	"document",
);
class FakeVideo extends EventTarget {
	muted = false;
	preload = "";
	playsInline = false;
	src = "";
	readyState = 0;
	currentTime = 0;
	error: { message: string } | null = null;
	removeAttribute() {
		this.src = "";
	}
	load() {}
}
function install() {
	const el = new FakeVideo();
	Object.defineProperty(globalThis, "document", {
		value: { createElement: () => el },
		configurable: true,
		writable: true,
	});
	return el;
}
afterEach(() => {
	globalThis.fetch = originalFetch;
	if (originalDocument)
		Object.defineProperty(globalThis, "document", originalDocument);
	else Reflect.deleteProperty(globalThis, "document");
});
const settled = (p: Promise<unknown>) =>
	Promise.race([
		p.then(
			() => "resolved",
			() => "rejected",
		),
		Bun.sleep(70).then(() => "pending"),
	]);
describe("fallback video request lifetime", () => {
	test("close before loadeddata settles queued picture requests", async () => {
		install();
		const source = new VideoElementSource("fixture.webm");
		const status = settled(source.picture(0));
		source.close();
		expect(await status).toBe("rejected");
	});
	for (const action of ["close", "error"] as const)
		test(`${action} while seeking settles the pending picture`, async () => {
			const el = install();
			const source = new VideoElementSource("fixture.webm");
			const status = settled(source.picture(100_000));
			el.readyState = 2;
			el.dispatchEvent(new Event("loadeddata"));
			await Bun.sleep(0);
			if (action === "close") source.close();
			else {
				el.error = { message: "synthetic media error" };
				el.dispatchEvent(new Event("error"));
			}
			try {
				expect(await status).toBe("rejected");
			} finally {
				source.close();
			}
		});
	test("closing a pending fallback decode lets the renderer pump draw the latest document", async () => {
		install();
		globalThis.fetch = Object.assign(
			async () =>
				new Response(new Uint8Array([0]), {
					headers: { "content-type": "video/webm" },
				}),
			{ preconnect: originalFetch.preconnect },
		);
		const base = previewDocument(1, { path: "old.webm" });
		const old = {
			...base,
			assets: base.assets.map((m) => ({
				...m,
				kind: "video",
				props: { ...m.props, duration_us: 2_000_000, has_audio: false },
			})),
			tracks: base.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) => ({
					...s,
					kind: "video",
					source: { in_us: 0, out_us: 2_000_000 },
				})),
			})),
		};
		const { canvas } = recordingCanvas();
		const errors: unknown[] = [];
		let finish: (() => void) | undefined;
		const done = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const renderer = new FrameRenderer({
			canvas,
			mediaUrl: (id) => id,
			onDrawn: (f) => {
				if (f.frame === 1) finish?.();
			},
			onError: (e) => errors.push(e),
		});
		try {
			renderer.setDocument(old, {});
			renderer.request(0);
			await Bun.sleep(0);
			renderer.setDocument(previewDocument(1), {});
			renderer.request(1);
			expect(await settled(done)).toBe("resolved");
			expect(errors).toEqual([]);
		} finally {
			renderer.dispose();
		}
	});

	test("sequential alpha frames use the playing decoder instead of seeking every frame", async () => {
		const el = install();
		let seeks = 0;
		let callbacks = 0;
		Object.assign(el, {
			play: async () => undefined,
			requestVideoFrameCallback: (
				callback: (now: number, metadata: { mediaTime: number }) => void,
			) => {
				callbacks++;
				queueMicrotask(() => callback(0, { mediaTime: 0.134 }));
				return callbacks;
			},
		});
		const originalCurrentTime = Object.getOwnPropertyDescriptor(
			FakeVideo.prototype,
			"currentTime",
		);
		Object.defineProperty(el, "currentTime", {
			get: () => 0.101,
			set: () => {
				seeks++;
			},
		});
		const source = new VideoElementSource("fixture.webm");
		el.readyState = 2;
		el.dispatchEvent(new Event("loadeddata"));
		try {
			const first = source.picture(100_000);
			await Bun.sleep(0);
			el.dispatchEvent(new Event("seeked"));
			await first;
			await source.picture(133_333);
			expect(seeks).toBe(1);
			expect(callbacks).toBe(1);
		} finally {
			if (originalCurrentTime)
				Object.defineProperty(el, "currentTime", originalCurrentTime);
			source.close();
		}
	});

	test("sequential seeks and repeated source time seek to the instant the export page seeks to (#1305)", async () => {
		const el = install();
		const source = new VideoElementSource("fixture.webm");
		el.readyState = 2;
		el.dispatchEvent(new Event("loadeddata"));
		try {
			const pending = source.picture(100_000);
			await Bun.sleep(0);
			expect(el.currentTime).toBe(0.101); // source time + 1 ms, as page.ts seeks
			el.dispatchEvent(new Event("seeked"));
			expect(await pending).toBe(el as unknown as CanvasImageSource);
			expect(await source.picture(100_000)).toBe(
				el as unknown as CanvasImageSource,
			);
		} finally {
			source.close();
		}
	});
});
