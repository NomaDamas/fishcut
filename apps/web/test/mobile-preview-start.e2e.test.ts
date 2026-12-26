import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { frameStartUs } from "@fishcut/core/planner";
import type { Page } from "playwright";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { Daemon } from "../../server/src/daemon.ts";
import { buildWeb } from "../build.ts";
import { FIXTURE, writeFixtureProject } from "./fixture-project.ts";

// Count real browser animation ticks, including the ones on which a broken
// transport would advance while the composited picture is still unavailable.
async function animationTicks(page: Page, count: number) {
	await page.evaluate(async (ticks) => {
		for (let i = 0; i < ticks; i++)
			await new Promise<number>((resolve) => requestAnimationFrame(resolve));
	}, count);
}

async function observeFirstPicture(page: Page) {
	await page.getByTestId("preview-canvas").evaluate((element) => {
		const canvas = element as HTMLCanvasElement;
		const sample = document.createElement("canvas");
		sample.width = sample.height = 12;
		const ctx = sample.getContext("2d");
		if (!ctx) throw new Error("missing test canvas context");
		const observer = new MutationObserver(() => {
			// clip-a is an encoded testsrc2 pattern. Black or transparent
			// placeholders cannot count as the first frame of this video.
			ctx.drawImage(canvas, 0, 0, 12, 12);
			const { data } = ctx.getImageData(0, 0, 12, 12);
			for (let i = 0; i < data.length; i += 4) {
				const r = data[i] ?? 0;
				const g = data[i + 1] ?? 0;
				const b = data[i + 2] ?? 0;
				if (Math.max(r, g, b) - Math.min(r, g, b) > 60) {
					canvas.dataset.testFirstPictureFrame = canvas.dataset.frame ?? "";
					observer.disconnect();
					return;
				}
			}
		});
		observer.observe(canvas, {
			attributes: true,
			attributeFilter: ["data-drawn"],
		});
	});
}

async function checkFontRetry(page: Page, projectId: string) {
	const fontRequest = /\/api\/projects\/[^/]+\/fonts\//;
	let offline = true;
	await page.route(fontRequest, async (route) => {
		if (offline) await route.fulfill({ status: 503, body: "" });
		else await route.continue();
	});
	await page.locator(`button[data-project-id="${projectId}"]`).click();
	const preview = page.locator('section[aria-label="미리보기"]');
	await preview.getByRole("status").filter({ hasText: "503" }).waitFor();
	const play = page.getByTestId("play-toggle");
	expect(await play.getAttribute("data-playing")).toBe("0");
	expect(await page.getByTestId("timecode").getAttribute("data-time-us")).toBe(
		"0",
	);
	await observeFirstPicture(page);
	offline = false;
	const [retried] = await Promise.all([
		page.waitForResponse(
			(res) => fontRequest.test(res.url()) && res.status() === 200,
		),
		play.click(),
	]);
	expect(retried.ok()).toBe(true);
	const canvas = page.getByTestId("preview-canvas");
	await page.locator("[data-test-first-picture-frame]").waitFor();
	expect(await canvas.getAttribute("data-test-first-picture-frame")).toBe("0");
	await page.waitForFunction(
		() =>
			Number(
				document.querySelector<HTMLElement>('[data-testid="preview-canvas"]')
					?.dataset.frame,
			) > 1,
	);
	expect(await play.getAttribute("data-playing")).toBe("1");
	await play.click();
	console.log(
		`MOBILE_PREVIEW font_retry=200 first_color_frame=0 paused_us=${await page.getByTestId("timecode").getAttribute("data-time-us")}`,
	);
}

browserTest(
	"cold mobile playback waits for video, honors pause and seek, and retries an unavailable font",
	async () => {
		const root = mkdtempSync("/tmp/fishcut-first-play.");
		const projectDir = join(root, "projects", "test");
		writeFixtureProject(projectDir);
		const daemon = Daemon.launch({
			dataDir: root,
			projectsRoot: join(root, "projects"),
			webDir: await buildWeb(join(root, "web")),
			channelSync: { auto: false },
			phoneNetwork: () => ({ address: "127.0.0.1", identity: "test Wi-Fi" }),
		});
		const browser = await openBrowser({ outDir: root });
		try {
			const { id } = daemon.projects.open(projectDir).project;
			await browser.page.goto(daemon.launchUrl);
			for (const action of ["play", "cancel", "seek", "font-retry"] as const) {
				const context = await browser.browser.newContext({
					viewport: { width: 390, height: 844 },
					hasTouch: true,
					isMobile: true,
				});
				const page = await context.newPage();
				page.setDefaultTimeout(10000);
				const release = Promise.withResolvers<void>();
				const clipRequest = /\/media\/clip(?:\?|$)/;
				try {
					const invite = await browser.page.evaluate(async () => {
						const res = await fetch("/api/phone-pairing", { method: "POST" });
						if (!res.ok)
							throw new Error(
								`Could not prepare mobile workspace (${res.status})`,
							);
						return (await res.json()) as { url: string };
					});
					await page.goto(invite.url);
					await page.getByRole("button", { name: "이 휴대폰 연결" }).click();
					if (action === "font-retry") {
						await checkFontRetry(page, id);
						continue;
					}
					await page.route(clipRequest, async (route) => {
						await release.promise;
						await route.continue();
					});
					await Promise.all([
						page.waitForRequest(clipRequest),
						page.locator(`button[data-project-id="${id}"]`).click(),
					]);
					const play = page.getByTestId("play-toggle");
					// the phone has no timeline (#2091): the time at the line under the picture carries it
					const head = page.getByTestId("timecode");
					await play.waitFor();
					await head.waitFor();
					await observeFirstPicture(page);
					await play.click();
					await animationTicks(page, 8);
					const pendingTime = await head.getAttribute("data-time-us");
					expect(pendingTime).toBe("0");
					expect(await play.getAttribute("data-preparing")).toBe("1");
					expect(await play.getAttribute("aria-label")).toBe("재생 준비 취소");
					if (action === "cancel") await play.click();
					if (action === "seek") {
						// the phone has no frame buttons: one step of its line is one frame
						await page.getByTestId("phone-seek").press("ArrowRight");
						await animationTicks(page, 4);
						expect(await head.getAttribute("data-time-us")).toBe(
							String(frameStartUs(1, FIXTURE.fps)),
						);
					}
					release.resolve();
					await page.locator("[data-test-first-picture-frame]").waitFor();
					expect(
						await page
							.getByTestId("preview-canvas")
							.getAttribute("data-test-first-picture-frame"),
					).toBe(action === "seek" ? "1" : "0");
					if (action === "cancel") {
						await animationTicks(page, 8);
						expect(await head.getAttribute("data-time-us")).toBe("0");
						expect(await play.getAttribute("aria-label")).toBe("재생");
						await play.click();
					}
					await page.waitForFunction(
						() =>
							Number(
								document.querySelector<HTMLElement>(
									'[data-testid="preview-canvas"]',
								)?.dataset.frame,
							) > 1,
					);
					await play.click();
					const paused = Number(await head.getAttribute("data-time-us"));
					expect(paused).toBeGreaterThan(0);
					await animationTicks(page, 3);
					expect(Number(await head.getAttribute("data-time-us"))).toBe(paused);
					console.log(
						`MOBILE_PREVIEW action=${action} pending_us=${pendingTime} first_color_frame=${action === "seek" ? 1 : 0} paused_us=${paused}`,
					);
				} finally {
					release.resolve();
					await context.close();
				}
			}
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	60000,
);
