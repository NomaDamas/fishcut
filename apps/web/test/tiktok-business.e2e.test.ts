import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildPublishingMetricsRead,
	type MetricSnapshot,
} from "@fishcut/core/publishing";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { pickChannel } from "./metrics-picks.ts";

browserTest(
	"TikTok Business displays only available numbers and identifies missing Business permission separately",
	async () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-business-ui-"));
		let daemon: DaemonSession | undefined;
		let browser: BrowserSession | undefined;
		try {
			daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: await buildWeb(join(dir, "web")),
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_KEYCHAIN_SERVICE: `fishcut-test-${crypto.randomUUID()}`,
					FISHCUT_PROJECTS_DIR: join(dir, "projects"),
					PI_CODING_AGENT_DIR: join(dir, "pi"),
				},
			});
			browser = await openBrowser({
				outDir: join(dir, "screens"),
				viewport: { width: 800, height: 700 },
			});
			const { page } = browser;
			const now = new Date().toISOString();
			const channel = {
				id: "ch_tiktok",
				platform: "tiktok" as const,
				name: "Example account",
				connected: true,
				createdAt: now,
			};
			const video = (videoId: string, values: MetricSnapshot["values"]) => ({
				id: `tiktok:${videoId}`,
				channelId: channel.id,
				videoId,
				platform: channel.platform,
				title: `Example ${videoId}`,
				publishedAt: now,
				seenAt: now,
				retention: [],
				observations: [
					{
						recordId: videoId,
						platform: channel.platform,
						fetchedAt: now,
						values,
						gaps: [],
					},
				],
			});
			const answer = buildPublishingMetricsRead(
				[channel],
				[],
				{},
				{
					version: 1,
					unmapped: [],
					channels: [
						{
							channelId: channel.id,
							stats: [],
							errors: [],
							videos: [
								video("1", {
									views: 15,
									avgWatchSeconds: 4.25,
									completionPercent: 63.7,
									saves: 0,
								}),
								video("2", { views: 5 }),
							],
						},
					],
				},
			);
			await page.route("**/api/publishing/metrics*", (route) =>
				route.fulfill({ json: answer }),
			);
			await page.route("**/api/publishing/sync", (route) =>
				route.fulfill({
					json: {
						ok: true,
						channels: [
							{
								channelId: channel.id,
								platform: "tiktok",
								name: channel.name,
								attemptedAt: now,
								syncedAt: now,
								listed: 2,
								added: 0,
								errors: [{ scope: "tiktok_business", reason: "scope_missing" }],
								nextAutoAt: null,
							},
						],
						running: [],
						queued: [],
						timer: false,
					},
				}),
			);
			await page.goto(await daemon.launchUrl());
			await page.goto(`${daemon.url}/#/metrics`);
			await pickChannel(page, "ch_tiktok");
			// the TikTok numbers are among all the numbers of the picked video's card (#2197, #2658)
			await page
				.getByTestId("metrics-video-1")
				.getByRole("button", { pressed: false })
				.click();
			await page.getByTestId("metrics-card-more").click();
			const detail = page.getByTestId("tiktok-metrics-1");
			await detail.locator("summary").click();
			expect(await detail.getAttribute("open")).not.toBeNull();
			const stats = await detail.locator("dl").innerText();
			expect(stats).toContain("평균 시청(초)");
			expect(stats).toContain("4.25");
			expect(stats).toContain("완주율(%)");
			expect(stats).toContain("63.7");
			expect(stats).not.toContain("도달");
			expect(await detail.locator("dd").allTextContents()).toContain("0");
			expect(await page.getByTestId("tiktok-metrics-2").count()).toBe(0);
			const sync = page.getByTestId("metrics-sync-ch_tiktok");
			await sync
				.getByText(/비즈니스|TikTok Business/)
				.waitFor({ timeout: 5000 });
			expect(await sync.innerText()).toContain("영상 분석 권한");
			expect(
				await sync.getByRole("button", { name: "게시 채널 설정" }).count(),
			).toBe(0);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	},
	60000,
);
