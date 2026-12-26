// Time pointer movement until the timeline's hover line and the preview canvas show the corresponding frame.
// bun apps/web/test/timeline-hover-bench.ts [existing-web-dist]
// Uses a temporary project and a separate daemon. Timings describe DOM/canvas updates before display refresh.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import type { Page } from "playwright";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { buildWeb } from "../build.ts";

const CLIPS = 1000;
const FPS = 30;
const kinds = createDefaultKinds();

function writeCaptions(dir: string) {
	const asset = createAsset(kinds, {
		id: "asset_text",
		kind: "text",
		props: { text: "caption" },
	});
	const segments = Array.from({ length: CLIPS }, (_, i) =>
		createSegment(kinds, {
			id: `seg_${i}`,
			kind: "text",
			asset_id: asset.id,
			at_us: i * 100_000,
			duration_us: 100_000,
		}),
	);
	const doc = {
		...createDocument({
			name: "Timeline scrub",
			canvas: { width: 360, height: 640, fps: { num: FPS, den: 1 } },
		}),
		assets: [asset],
		tracks: [
			createTrack({
				id: "trk_caption",
				type: "visual",
				name: "자막",
				layer: 0,
				segments,
			}),
		],
	};
	mkdirSync(dir);
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
	return doc.id;
}

function measure(page: Page) {
	return page.evaluate(async (fps) => {
		const scroll = document.querySelector('[data-testid="timeline-scroll"]');
		const ruler = document.querySelector(".tl-ruler");
		const canvas = document.querySelector('[data-testid="preview-canvas"]');
		if (!scroll || !ruler || !canvas)
			throw new Error("timeline or preview missing");
		const box = ruler.getBoundingClientRect();
		const line = () =>
			scroll
				.querySelector('[data-testid="hover-line"]')
				?.getAttribute("data-time-us");
		const samples: { lineMs: number; previewMs: number }[] = [];
		for (let i = 0; i < 60; i++) {
			await new Promise<void>((r) => requestAnimationFrame(() => r()));
			const previous = line();
			const start = performance.now();
			const sample = await new Promise<{ lineMs: number; previewMs: number }>(
				(done, reject) => {
					let lineMs: number | undefined;
					const observer = new MutationObserver(() => {
						const time = line();
						if (!time || time === previous) return;
						lineMs ??= performance.now() - start;
						if (
							Number(canvas.getAttribute("data-frame")) !==
							Math.floor((Number(time) * fps) / 1e6)
						)
							return;
						clearTimeout(timer);
						observer.disconnect();
						done({ lineMs, previewMs: performance.now() - start });
					});
					const timer = setTimeout(() => {
						observer.disconnect();
						reject(new Error("hover did not reach the preview"));
					}, 4000);
					observer.observe(scroll, {
						subtree: true,
						childList: true,
						attributes: true,
						attributeFilter: ["data-time-us"],
					});
					observer.observe(canvas, {
						attributes: true,
						attributeFilter: ["data-frame"],
					});
					ruler.dispatchEvent(
						new PointerEvent("pointermove", {
							bubbles: true,
							buttons: 0,
							clientX: box.left + 10 + ((i * 17) % 520),
							clientY: box.top + 5,
						}),
					);
				},
			);
			samples.push(sample);
		}
		return samples;
	}, FPS);
}

const tmp = mkdtempSync(join(tmpdir(), "fishcut-hover-"));
try {
	const project = join(tmp, "project");
	const id = writeCaptions(project);
	const dist = Bun.argv[2]
		? resolve(Bun.argv[2])
		: await buildWeb(join(tmp, "dist"));
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: dist },
	});
	try {
		await daemon.socketJson("/api/projects/open", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ path: project }),
		});
		const browser = await openBrowser({ outDir: tmp });
		try {
			await browser.page.goto(await daemon.launchUrl());
			await browser.page.goto(`${daemon.url}/#/p/${id}`);
			await browser.page
				.locator(`[data-segment-id="seg_${CLIPS - 1}"]`)
				.waitFor({ state: "attached" });
			const samples = await measure(browser.page);
			assert.deepEqual(browser.errors, []);
			console.log(
				JSON.stringify({
					chromium: browser.chromiumVersion,
					clips: CLIPS,
					samples,
				}),
			);
		} finally {
			await browser.close();
		}
	} finally {
		await daemon.stop();
	}
} finally {
	rmSync(tmp, { recursive: true, force: true });
}
