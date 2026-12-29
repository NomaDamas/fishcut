import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildPublishingMetricsRead,
	type PublishRecord,
} from "../../../packages/core/publishing/index.ts";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

// #1840, #2657. The calendar holds every video of every day as a button of its own, however many a day has, and pressing
// a day keeps that day's videos in the table, whatever was pressed before.
browserTest(
	"the calendar keeps every day's videos reachable and a day keeps only its own",
	async () => {
		const days = [
			{ day: "2026-05-04", count: 0 },
			{ day: "2026-05-05", count: 2 },
			{ day: "2026-05-06", count: 3 },
			{ day: "2026-05-07", count: 4 },
			{ day: "2026-05-08", count: 5 },
			{ day: "2026-05-09", count: 8 },
		];
		const account = {
			id: "calendar-channel",
			name: "Calendar",
			platform: "youtube" as const,
			connected: true,
			createdAt: "2026-05-01T12:00:00Z",
		};
		const record = (
			name: string,
			at: string,
			folder: string,
		): PublishRecord => ({
			id: name,
			channelId: account.id,
			project: folder,
			platform: account.platform,
			filename: `${name}.mp4`,
			sha256: name,
			bytes: 1,
			title: name,
			privacy: "public" as const,
			postId: name,
			url: `https://example.invalid/watch/${name}`,
			status: "complete" as const,
			approval: "fixture",
			createdAt: at,
		});
		const records: PublishRecord[] = [
			...days.flatMap(({ day, count }) =>
				Array.from({ length: count }, (_, i) =>
					// a project of its own: posts of one project are one video
					record(`${day}-${i}`, `${day}T12:0${i}:00Z`, `/fixture/${day}-${i}`),
				),
			),
			// two titles of one project on one day: one video (#2657)
			record("pair-first", "2026-05-09T12:30:00Z", "/fixture/pair"),
			record("pair-second", "2026-05-09T12:31:00Z", "/fixture/pair"),
		];
		const model = buildPublishingMetricsRead(
			[account],
			records,
			{},
			undefined,
			// the daemon names a record's project folder the same way for every record of it
			(folder) => ({ key: folder.replace("/fixture/", "") }),
		);
		const root = mkdtempSync(join(tmpdir(), "fishcut-calendar-"));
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
					await page.route("**/api/publishing/metrics*", (r) =>
						r.fulfill({ json: model }),
					);
					await page.goto(`${await daemon.launchUrl()}#/metrics`);
					await page.getByTestId("metrics-range-all").click();
					await page.getByTestId("metrics-view-calendar").click();
					const day = (key: string) => page.getByTestId(`metrics-day-${key}`);
					const tiles = (key: string) =>
						day(key).locator("..").locator('[data-testid^="metrics-tile-"]');
					/** The videos of a day by their titles: the posts of one project are one, named by its first. */
					const titlesOf = (key: string) => [
						...new Map(
							records
								.filter((r) => r.createdAt.startsWith(key))
								.toReversed()
								.map((r) => [r.project, r.title]),
						).values(),
					];
					const total = records.length - 1;
					/** The titles of the table's rows, the list opened in full. */
					const listed = async () => {
						const more = page.getByTestId("metrics-more");
						if (
							(await more.count()) &&
							(await more.getAttribute("aria-expanded")) === "false"
						)
							await more.click();
						return page
							.getByTestId("metrics-table")
							.locator("tbody th button")
							.allInnerTexts();
					};
					expect(await page.getByTestId("metrics-shown").innerText()).toBe(
						`영상 ${total}편`,
					);
					for (const width of [390, 1280]) {
						await page.setViewportSize({ width, height: 900 });
						for (const { day: key, count } of days) {
							// a day without videos has nothing to press
							if (count === 0) {
								expect(await tiles(key).count()).toBe(0);
								continue;
							}
							const names = await tiles(key).evaluateAll((buttons) =>
								buttons.map((b) => b.getAttribute("aria-label") ?? ""),
							);
							expect(
								names.map((name) => name.split(",")[0]).toSorted(),
							).toEqual(titlesOf(key).toSorted());
							for (const tile of await tiles(key).all())
								expect(await tile.isVisible()).toBe(true);
							// by the keyboard: the date, then each of its videos
							await day(key).focus();
							for (const tile of await tiles(key).all()) {
								await page.keyboard.press("Tab");
								expect(
									await tile.evaluate((el) => el === document.activeElement),
								).toBe(true);
							}
							await day(key).click();
							expect(await day(key).getAttribute("aria-pressed")).toBe("true");
							expect((await listed()).toSorted()).toEqual(
								titlesOf(key).toSorted(),
							);
						}
						expect(
							await page.evaluate(
								() => document.documentElement.scrollWidth <= window.innerWidth,
							),
						).toBe(true);
						// pressing the pressed day again gives every video back
						await day(days.at(-1)?.day ?? "").click();
						expect((await listed()).length).toBe(total);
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
