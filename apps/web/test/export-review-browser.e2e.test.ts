// proof: heavy browser

import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import { electronTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { renderFrames } from "../../server/src/export/render.ts";
import { timecodeOf } from "../src/shared/lib/time.ts";

function run(args: string[]) {
	const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
	if (result.exitCode) throw new Error(new TextDecoder().decode(result.stderr));
	return result.stdout;
}
electronTest(
	"real selected cover excludes other tracks and exact 60fps pictures agree in preview/export",
	async () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-export-regression-"));
		let server: ReturnType<typeof Bun.serve> | undefined;
		let browser: BrowserSession | undefined;
		try {
			const clip = join(dir, "clip.mp4");
			const pixels = new Uint8Array(160 * 180 * 3 * 6);
			for (let f = 0; f < 6; f++)
				for (let p = 0; p < 160 * 180; p++)
					pixels[(f * 160 * 180 + p) * 3 + (f === 0 ? 0 : 2)] = 255;
			await Bun.write(join(dir, "input.rgb"), pixels);
			run([
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-f",
				"rawvideo",
				"-pix_fmt",
				"rgb24",
				"-s",
				"160x180",
				"-r",
				"60",
				"-i",
				join(dir, "input.rgb"),
				"-c:v",
				"libx264",
				"-crf",
				"0",
				"-pix_fmt",
				"yuv420p",
				clip,
			]);
			const built = await Bun.build({
				entrypoints: [
					join(import.meta.dir, "export-review-browser-fixture.tsx"),
				],
				target: "browser",
				tsconfig: join(import.meta.dir, "../tsconfig.json"),
			});
			if (!built.success) throw new Error(built.logs.join("\n"));
			server = Bun.serve({
				port: 0,
				hostname: "127.0.0.1",
				async fetch(req) {
					const path = new URL(req.url).pathname;
					if (path === "/app.js")
						return new Response(built.outputs[0], {
							headers: { "Content-Type": "application/javascript" },
						});
					if (path === "/clip.mp4") return new Response(Bun.file(clip));
					if (path === "/api/export/options")
						return Response.json({ codecs: [{ id: "h264", available: true }] });
					if (path === "/cover.png")
						return new Response(
							Uint8Array.from(
								atob(
									"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8S8AAAAASUVORK5CYII=",
								),
								(c) => c.charCodeAt(0),
							),
							{ headers: { "Content-Type": "image/png" } },
						);
					return new Response(
						'<div id="root"></div><script type="module" src="/app.js"></script>',
						{ headers: { "Content-Type": "text/html" } },
					);
				},
			});
			browser = await openBrowser({ outDir: join(dir, "screens") });
			await browser.page.goto(server.url.href);
			await browser.page.waitForFunction(
				() =>
					document.querySelector('[data-testid="export-cover"] img') !== null,
			);
			expect(await browser.page.getByTestId("export-folder").innerText()).toBe(
				"/fixture-results/selected",
			);
			const picture = await browser.page
				.locator('[data-testid="export-cover"] img')
				.evaluate(async (img: HTMLImageElement) => {
					await img.decode();
					const c = document.createElement("canvas");
					c.width = 320;
					c.height = 180;
					const ctx = c.getContext("2d");
					if (!ctx) throw new Error("fixture canvas missing");
					ctx.drawImage(img, 0, 0);
					return Array.from(ctx.getImageData(160, 90, 1, 1).data);
				});
			expect(picture).toEqual([255, 0, 0, 255]);
			expect(
				await browser.page.getByTestId("export-estimate").innerText(),
			).toContain("길이: 2초");
			await browser.page.getByTestId("export-cover-edit").click();
			// 4e7eeaf0b: cover timestamps use the project's frame clock, including between whole seconds and at the end.
			const position = browser.page.getByTestId("export-cover-time");
			for (const key of [
				"Home",
				"ArrowRight",
				"ArrowRight",
				"End",
				"ArrowLeft",
			]) {
				await position.press(key);
				const time = Number(await position.inputValue());
				expect(await position.locator("..").innerText()).toContain(
					timecodeOf(time, { num: 30, den: 1 }),
				);
			}

			await browser.page.getByTestId("export-cover-kind-image").click();
			await browser.page.getByTestId("export-cover-image-cover").click();
			await browser.page.getByTestId("export-resolution").click();
			await browser.page.getByTestId("export-resolution-option-720p").click();
			await browser.page.getByTestId("export-start").click();
			expect(await browser.page.evaluate(() => window.exported)).toMatchObject({
				segment_id: "selected",
				cover_asset: "cover",
			});
			const actual = (await browser.page.evaluate(() =>
				window.renderVideo(),
			)) as { doc: VideoDocument; pixels: number[][] };
			expect(actual.pixels[0]?.[0]).toBeGreaterThan(245);
			expect(actual.pixels[0]?.[2]).toBeLessThan(10);
			expect(actual.pixels[1]?.[2]).toBeGreaterThan(245);
			expect(actual.pixels[1]?.[0]).toBeLessThan(10);
			const out = join(dir, "export.mkv");
			const workDir = join(dir, "work");
			mkdirSync(workDir);
			const render = await renderFrames({
				doc: actual.doc,
				sources: { clip: { file: clip, kind: "video", alpha: false } },
				fontDirs: [],
				mode: "export",
				kind: "lossless",
				out,
				frames: [0],
				workDir,
			});
			const rgba = run([
				FFMPEG,
				"-v",
				"error",
				"-i",
				out,
				"-frames:v",
				"1",
				"-f",
				"rawvideo",
				"-pix_fmt",
				"rgba",
				"pipe:1",
			]);
			const exported = [80, 240].map((x) =>
				Array.from(rgba.slice((90 * 320 + x) * 4, (90 * 320 + x) * 4 + 4)),
			);
			// Browser and Electron Chromium versions can differ in YUV conversion.
			// Assert the actual source-frame identity independently in both real runtimes.
			expect(exported[0]?.[0]).toBeGreaterThan(245);
			expect(exported[0]?.[2]).toBeLessThan(10);
			expect(exported[1]?.[2]).toBeGreaterThan(245);
			expect(exported[1]?.[0]).toBeLessThan(10);
			const wrong = await browser.page.evaluate(() => window.renderVideo(true));
			expect(wrong.pixels[0]?.[0]).toBeLessThan(10);
			expect(wrong.pixels[1]?.[2]).toBeLessThan(10);
			expect(browser.errors).toEqual([]);
			console.log(
				JSON.stringify({
					dir,
					chromium: browser.chromiumVersion,
					electron: render.electron,
					exportChrome: render.chrome,
					wrongFrameControl: wrong.pixels,
					preview: actual.pixels,
					exported,
					selectedCover: picture,
				}),
			);
		} finally {
			await browser?.close();
			server?.stop(true);
			if (process.env.FISHCUT_E2E_KEEP !== "1")
				rmSync(dir, { recursive: true, force: true });
		}
	},
	90000,
);
