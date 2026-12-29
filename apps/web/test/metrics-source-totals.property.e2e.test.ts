import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildPublishingMetricsRead,
	type MetricSnapshot,
	type PublishRecord,
} from "@fishcut/core/publishing";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { pickChannel } from "./metrics-picks.ts";

const initial = "2026-02-14T12:00:00Z";
const at = (offset: number) =>
	new Date(Date.parse(initial) + offset * 60_000).toISOString();
const account = {
	id: "fixture",
	name: "Synthetic channel",
	platform: "youtube" as const,
	connected: true,
	createdAt: initial,
};
const record = (id: string): PublishRecord => ({
	id,
	channelId: account.id,
	// a project of its own: posts of one project are one video
	project: `/fixture/${id}`,
	platform: account.platform,
	filename: `${id}.mp4`,
	bytes: 1,
	sha256: id,
	title: id,
	privacy: "public",
	postId: id,
	status: "complete",
	approval: "fixture",
	createdAt: initial,
});
const sample = (
	recordId: string,
	fetchedAt: string,
	views: number,
): MetricSnapshot => ({
	recordId,
	fetchedAt,
	platform: account.platform,
	values: { views },
	gaps: [],
});

// f7a62d9db, c574d3640 (#1822): local-only and listed-only posts both count; a duplicate counts once with the newest known visibility, and its observations from both sources are one per instant (#2197: the count moved from the totals to the video row).
browserTest(
	"channel totals reconcile publication records and current platform readings at every visibility and time ordering",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fishcut-metrics-source-totals-"));
		try {
			const web = await buildWeb(join(root, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: web },
			});
			try {
				const browser = await openBrowser({ outDir: join(root, "out") });
				try {
					const page = browser.page;
					let model = buildPublishingMetricsRead([account], [], {});
					await page.route("**/api/publishing/metrics*", (r) =>
						r.fulfill({ json: model }),
					);
					await page.goto(await daemon.launchUrl());
					for (const visibility of [
						"public",
						"private",
						"unlisted",
						undefined,
					]) {
						for (const relative of [-1, 0, 1]) {
							const listed = (
								id: string,
								views: number,
								privacyStatus?: string,
							) => ({
								id,
								videoId: id,
								channelId: account.id,
								platform: account.platform,
								title: id,
								publishedAt: initial,
								seenAt: at(1),
								...(privacyStatus ? { privacyStatus } : {}),
								observations: [sample(id, at(1), views)],
								retention: [],
							});
							model = buildPublishingMetricsRead(
								[account],
								[record("local"), record("both")],
								{
									local: [sample("local", at(1), 7)],
									both: [sample("both", at(1 + relative), 11)],
								},
								{
									version: 1,
									importedAt: at(3),
									channels: [
										{
											channelId: account.id,
											videos: [
												listed("both", 31, visibility),
												listed("listed", 5, "public"),
											],
											stats: [],
											errors: [],
										},
									],
									unmapped: [],
								},
							);
							if (new URL(page.url()).hash === "#/metrics") await page.reload();
							else await page.goto(`${daemon.url}/#/metrics`);
							await page.getByTestId("metrics-range-all").click();
							const visible =
								visibility === undefined || visibility === "public";
							const views = 7 + 5 + (visible ? (relative < 0 ? 31 : 11) : 0);
							const expectTotals = async () => {
								const videos = visible ? 3 : 2;
								expect(
									await page.getByTestId("metrics-views").innerText(),
								).toBe(String(views));
								expect(
									await page.getByTestId("metrics-counted").innerText(),
								).toBe(`영상 ${videos}편, 게시물 ${videos}개.`);
							};
							await expectTotals();
							await pickChannel(page, "fixture");
							await expectTotals();
							// the duplicate is one row, counted or listed by its newest known visibility
							const row = page.getByTestId("metrics-video-both");
							expect(await row.count()).toBe(1);
							expect(await row.getAttribute("data-uncounted")).toBe(
								visible ? null : "true",
							);
							// the duplicate's observations from both sources: one per instant (the same instant counts once)
							await row.getByRole("button").click();
							await page.getByTestId("metrics-card-more").click();
							expect(
								await page.getByTestId("metrics-observations-both").innerText(),
							).toContain(`관측 ${relative === 0 ? 1 : 2}회`);
						}
					}
				} finally {
					await browser.close();
				}
			} finally {
				await daemon.stop();
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	},
	90_000,
);
