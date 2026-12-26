import { expect } from "bun:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { browserTest } from "./e2e-tools.ts";

type Sample = {
	nearZero: number;
	zero: number;
	minimumDifference: number;
	strongDifference: number;
	alpha: number[];
	offsetOutside: number[];
	offsetInside: number[];
	legacyScratchCalls: number;
	largestTile: number;
};

browserTest(
	"small backdrop blurs keep real source detail without seams",
	async () => {
		const bundle = await Bun.build({
			entrypoints: [
				fileURLToPath(new URL("./fixtures/backdrop.ts", import.meta.url)),
			],
			target: "browser",
		});
		const entry = bundle.outputs[0];
		if (!entry) throw new Error("missing backdrop browser fixture");
		const browser = await chromium.launch({ headless: true });
		try {
			const page = await browser.newPage({ offline: true });
			await page.addScriptTag({ content: await entry.text() });
			for (const [width, height] of [
				[1280, 720],
				[1920, 1080],
				[3840, 2160],
				[2160, 3840],
			] as const) {
				const pixels: Sample = await page.evaluate(
					`sampleBackdrop(${width},${height})`,
				);
				const size = `${width}x${height}`;
				expect(pixels.zero).toBeGreaterThan(75);
				expect(Math.abs(pixels.nearZero - pixels.zero), size).toBeLessThan(2);
				expect(pixels.minimumDifference, size).toBeLessThan(1.5);
				expect(pixels.strongDifference, size).toBeLessThan(2.5);
				expect(pixels.alpha[3]).toBe(128);
				expect(pixels.offsetOutside).toEqual([0, 0, 0, 0]);
				expect(pixels.offsetInside[3]).toBe(128);
				expect(pixels.legacyScratchCalls).toBe(0);
				if (Math.max(width, height) === 3840)
					expect(pixels.largestTile).toBeLessThan((width * height) / 2);
			}
		} finally {
			await browser.close();
		}
	},
	25_000,
);
