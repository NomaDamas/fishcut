// proof: heavy browser
// 지표 on a phone (#2520, #2657): every control that can be pressed is 44px high and wide where a finger lands, not only
// where it is drawn, in each state that brings new controls. The bars and the days of a graph are as narrow as their number
// makes them: there, no tap between the first and the last one is lost, and over a long 전체 every bar is still drawn. The
// answers are invented (metrics-fixture.ts, and a long one made here).
import { expect } from "bun:test";
import type { Locator, Page } from "playwright";
import { buildPublishingMetricsRead } from "../../../packages/core/publishing/index.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import {
	metricsFixture,
	pictureSvg,
	syncFixture,
	withCurves,
} from "./metrics-fixture.ts";
import { PHONE, remoteSetup, TAILNET } from "./remote-setup.ts";

/** The controls of 지표 that a finger cannot take at 44px, each with what it does take. A graph's columns are not among them. */
const tooSmall = (page: Page): Promise<string[]> =>
	page.getByTestId("metrics-page").evaluate((root) => {
		const found: string[] = [];
		const controls = root.querySelectorAll<HTMLElement>(
			"button:not([data-bar]), a[href], select, summary, [role=tab]",
		);
		for (const el of controls) {
			if (getComputedStyle(el).pointerEvents === "none") continue;
			if (el.closest('[data-testid="metrics-graph-day"]')) continue;
			el.scrollIntoView({ block: "center", inline: "center" });
			const box = el.getBoundingClientRect();
			if (!box.width || !box.height) continue;
			const x = box.left + box.width / 2;
			const y = box.top + box.height / 2;
			/** How far the control is still hit from the middle of its box, going one way. */
			const reach = (dx: number, dy: number) => {
				let n = 0;
				while (n < 44) {
					const at = document.elementFromPoint(
						x + dx * (n + 1),
						y + dy * (n + 1),
					);
					if (!at || !el.contains(at)) break;
					n++;
				}
				return n;
			};
			// the room need not be centred on what is drawn: a calendar day's date button takes its whole day
			const height = reach(0, -1) + reach(0, 1) + 1;
			const width = reach(-1, 0) + reach(1, 0) + 1;
			if (height < 44 || width < 44)
				found.push(
					`${el.dataset.testid ?? el.textContent?.trim()} ${width}x${height}`,
				);
		}
		return found;
	});

/** The places across a graph, from its first column to its last, where a tap lands on none. */
const lostTaps = (page: Page, graph: string): Promise<string[]> =>
	page.getByTestId(graph).evaluate((root) => {
		root.scrollIntoView({ block: "center" });
		const columns = [...root.querySelectorAll<HTMLElement>("button")];
		const first = columns[0]?.getBoundingClientRect();
		const last = columns.at(-1)?.getBoundingClientRect();
		if (!first || !last) return ["no columns"];
		const lost: string[] = [];
		for (let x = first.left + 1; x < last.right - 1; x += 2)
			if (!document.elementFromPoint(x, first.top + 4)?.closest("button"))
				lost.push(x.toFixed(0));
		return lost;
	});

browserTest(
	"지표 on a phone: every control takes a finger at 44px, and no tap between two columns of a graph is lost",
	async () => {
		const setup = await remoteSetup();
		try {
			const context = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
				reducedMotion: "reduce",
			});
			const page = await context.newPage();
			const answer = metricsFixture();
			// one video of a single post has no picture, so its frames say so
			const bare = answer.channel_analysis?.channels
				.flatMap((channel) => channel.videos)
				.find((video) => video.title === "방금 올린 영상");
			if (!bare) throw new Error("the fixture changed");
			delete (bare as { picture?: string }).picture;
			// TikTok's own numbers of a video open under 「시청 분석」, which is one more thing to press
			for (const channel of answer.channel_analysis?.channels ?? [])
				if (channel.channelId === "tt-a")
					for (const video of channel.videos)
						for (const read of video.observations) read.values.reach = 120;
			await page.route("**/api/publishing/metrics*", (route) =>
				route.fulfill({ json: answer }),
			);
			await page.route("**/api/publishing/sync", (route) =>
				route.fulfill({ json: syncFixture() }),
			);
			await page.route("**/api/publishing/pictures/**", (route) =>
				route.fulfill({
					contentType: "image/svg+xml",
					body: pictureSvg(new URL(route.request().url()).pathname),
				}),
			);
			await page.goto(`${setup.origin}/`);
			await page.getByTestId("phone-sidebar").tap();
			await page.getByTestId("nav-metrics").tap();
			await page.getByTestId("channel-analysis").waitFor();
			expect(await tooSmall(page)).toEqual([]);
			// 「그림 없음」 stands inside the frame, on the line and in the opened detail (#2657)
			const row = page.getByTestId(`metrics-video-${bare.videoId}`);
			const framed = (frame: Locator) =>
				frame.evaluate((el) => {
					const range = document.createRange();
					range.selectNodeContents(el);
					const words = range.getBoundingClientRect();
					const frame = el.getBoundingClientRect();
					return (
						words.left >= frame.left &&
						words.right <= frame.right &&
						words.top >= frame.top &&
						words.bottom <= frame.bottom
					);
				});
			expect(await framed(row.locator("> button .metrics-picture"))).toBe(true);
			await row.locator("> button").tap();
			expect(
				await framed(
					row.getByTestId("metrics-detail").locator(".metrics-picture"),
				),
			).toBe(true);
			await row.locator("> button").tap();
			// a phone has nothing to hover: a sum of some of the posts says so in words
			expect(
				await page.getByTestId("metrics-views-partial").innerText(),
			).toContain("더한 값");

			// a pressed tone adds the button that takes it off
			await page.getByTestId("metrics-tone-low").tap();
			await page.getByTestId("metrics-filter-clear-tone").waitFor();
			expect(await tooSmall(page)).toEqual([]);
			await page.getByTestId("metrics-filter-clear-tone").tap();

			await page.getByTestId("metrics-view-day").tap();
			await page.getByTestId("metrics-graph-day").waitFor();
			expect(await tooSmall(page)).toEqual([]);
			expect(await lostTaps(page, "metrics-graph-day")).toEqual([]);
			// the first day of the period is a part of a day, and says from when
			expect(
				await page
					.locator('[data-testid^="metrics-day-"]')
					.first()
					.getAttribute("aria-label"),
			).toContain("부터");
			// a pressed tone keeps the other tones of each day, faint
			await page.getByTestId("metrics-tone-low").tap();
			expect(
				await page
					.getByTestId("metrics-graph-day")
					.locator('span[data-tone="middle"][data-faded]')
					.count(),
			).toBeGreaterThan(0);
			await page.getByTestId("metrics-tone-low").tap();

			// the calendar: a day is pressed as a whole, and its own button to take it off comes with it
			await page.getByTestId("metrics-view-calendar").tap();
			await page
				.locator('[data-testid^="metrics-day-"]:not([disabled])')
				.last()
				.tap();
			await page.getByTestId("metrics-filter-clear-day").waitFor();
			expect(await tooSmall(page)).toEqual([]);
			await page.getByTestId("metrics-filter-clear-day").tap();

			await page
				.locator('[data-testid^="metrics-video-"] > button')
				.first()
				.tap();
			await page.getByTestId("metrics-detail").waitFor();
			expect(await tooSmall(page)).toEqual([]);

			await page.getByTestId("metrics-range-28").tap();
			await page.getByTestId("metrics-view-video").tap();
			expect(await lostTaps(page, "metrics-graph-video")).toEqual([]);

			await page.getByTestId("metrics-channel-tt-a").tap();
			await page
				.locator('[data-testid^="metrics-video-"] > button')
				.first()
				.tap();
			await page.locator('[data-testid^="tiktok-metrics-"] summary').waitFor();
			expect(await tooSmall(page)).toEqual([]);
			// an order no video of the channel has a number for is not offered
			const orders = await page
				.getByTestId("metrics-order")
				.locator("option")
				.allInnerTexts();
			expect(orders).toContain("조회 많은 순");
			expect(orders).not.toContain("평균 시청 긴 순");
			// a tone none of the next channel's videos has leaves a sentence, not a bare list
			await page.getByTestId("metrics-tone-low").tap();
			await page.getByTestId("metrics-channel-ig-b").tap();
			await page.getByTestId("metrics-no-match").waitFor();
		} finally {
			await setup.close();
		}
	},
	90_000,
);

/** A year of one video a day on one invented channel: far more bars and days than a phone has room for. */
function longAnswer(days: number, now = Date.now()) {
	const channel = {
		id: "yt-long",
		platform: "youtube" as const,
		name: "Harbor Clips",
		createdAt: new Date(now - (days + 1) * 86_400_000).toISOString(),
		connected: true,
	};
	return buildPublishingMetricsRead(
		[channel],
		[],
		{},
		{
			version: 1,
			channels: [
				{
					channelId: channel.id,
					stats: [],
					errors: [],
					videos: Array.from({ length: days }, (_, i) => {
						const at = new Date(now - (i + 2) * 86_400_000).toISOString();
						return {
							id: `youtube:long-${i}`,
							platform: "youtube" as const,
							videoId: `long-${i}`,
							channelId: channel.id,
							title: `긴 기간의 영상 ${i + 1}`,
							publishedAt: at,
							seenAt: at,
							privacyStatus: "public" as const,
							retention: [],
							observations: [
								{
									recordId: `youtube:long-${i}`,
									platform: "youtube" as const,
									fetchedAt: new Date(now).toISOString(),
									values: { views: 100 + ((i * 37) % 900) },
									gaps: [],
								},
							],
						};
					}),
				},
			],
			unmapped: [],
		},
	);
}

/** The narrowest drawn part among `parts` of a graph, in px. */
const narrowest = (page: Page, graph: string, parts: string): Promise<number> =>
	page
		.getByTestId(graph)
		.evaluate(
			(root, selector) =>
				Math.min(
					...[...root.querySelectorAll(selector)].map(
						(el) => el.getBoundingClientRect().width,
					),
				),
			parts,
		);

browserTest(
	"지표 on a phone: over a year, every bar of both graphs is at least 1px wide",
	async () => {
		const setup = await remoteSetup();
		try {
			const context = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
				reducedMotion: "reduce",
			});
			const page = await context.newPage();
			const answer = longAnswer(365);
			await page.route("**/api/publishing/metrics*", (route) =>
				route.fulfill({ json: answer }),
			);
			await page.route("**/api/publishing/sync", (route) =>
				route.fulfill({ json: syncFixture() }),
			);
			await page.goto(`${setup.origin}/`);
			await page.getByTestId("phone-sidebar").tap();
			await page.getByTestId("nav-metrics").tap();
			await page.getByTestId("metrics-range-all").tap();
			await page.getByTestId("metrics-graph-video").waitFor();
			expect(
				await page
					.getByTestId("metrics-graph-video")
					.locator("button[data-bar]")
					.count(),
			).toBe(365);
			expect(
				await narrowest(page, "metrics-graph-video", "button[data-bar] > span"),
			).toBeGreaterThanOrEqual(0.99);

			await page.getByTestId("metrics-view-day").tap();
			await page.getByTestId("metrics-graph-day").waitFor();
			expect(
				await narrowest(page, "metrics-graph-day", "span[data-tone]"),
			).toBeGreaterThanOrEqual(0.99);
		} finally {
			await setup.close();
		}
	},
	90_000,
);

browserTest(
	"지표 on a phone: the button of a failed read takes a finger at 44px",
	async () => {
		const setup = await remoteSetup();
		try {
			const context = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
				reducedMotion: "reduce",
			});
			const page = await context.newPage();
			await page.route("**/api/publishing/metrics*", (route) =>
				route.fulfill({
					status: 500,
					json: { error: { code: "test", message: "시험 오류" } },
				}),
			);
			await page.goto(`${setup.origin}/`);
			await page.getByTestId("phone-sidebar").tap();
			await page.getByTestId("nav-metrics").tap();
			await page.getByRole("button", { name: "다시 읽기" }).waitFor();
			expect(await tooSmall(page)).toEqual([]);
		} finally {
			await setup.close();
		}
	},
	90_000,
);

browserTest(
	"지표 on a phone: a tapped line of 시청 유지 opens its video at that second, with places a finger can take and nothing past the edge",
	async () => {
		const setup = await remoteSetup();
		try {
			const answer = withCurves(metricsFixture(), {
				"post-007": {
					seconds: 24,
					corners: [
						[0, 140],
						[3, 135],
						[8, 130],
						[10, 100],
						[14, 98],
						[16, 60],
						[24, 40],
					],
				},
			});
			// a video of this Mac's project: what it says and its editor are for the Mac's own window
			for (const channel of answer.channel_analysis?.channels ?? [])
				for (const video of channel.videos)
					if (video.videoId === "post-007")
						Object.assign(video, { project: { key: "one", id: "one" } });
			for (const width of [390, 360]) {
				const context = await setup.browser.browser.newContext({
					...PHONE,
					viewport: { width, height: 844 },
					extraHTTPHeaders: TAILNET,
					reducedMotion: "reduce",
				});
				const page = await context.newPage();
				let asked = 0;
				await page.route("**/api/publishing/captions*", (route) => {
					asked++;
					return route.abort();
				});
				await page.route("**/api/publishing/metrics*", (route) =>
					route.fulfill({ json: answer }),
				);
				await page.route("**/api/publishing/sync", (route) =>
					route.fulfill({ json: syncFixture() }),
				);
				await page.route("**/api/publishing/pictures/**", (route) =>
					route.fulfill({
						contentType: "image/svg+xml",
						body: pictureSvg(new URL(route.request().url()).pathname),
					}),
				);
				const overflow = () =>
					page
						.getByTestId("metrics-page")
						.evaluate((el) => [
							el.scrollWidth - el.clientWidth,
							document.documentElement.scrollWidth - window.innerWidth,
						]);
				await page.goto(`${setup.origin}/`);
				await page.getByTestId("phone-sidebar").tap();
				await page.getByTestId("nav-metrics").tap();
				await page.getByTestId("metrics-range-all").tap();
				await page.getByTestId("metrics-channel-yt-a").tap();
				await page.getByTestId("metrics-view-watch").tap();
				const surface = page.getByTestId("metrics-watch-surface");
				await surface.waitFor();
				expect(await tooSmall(page)).toEqual([]);
				expect(await overflow()).toEqual([0, 0]);

				// every order a phone offers works in this shape too, whose table has fewer columns
				const order = page.getByTestId("metrics-order");
				await order.selectOption({ label: "좋아요 많은 순" });
				expect(await order.inputValue()).toBe("likes");
				const likes = (
					await page
						.locator('[data-testid^="metrics-video-"] > button')
						.allInnerTexts()
				).map((words) =>
					Number(/좋아요 ([\d,]+)/.exec(words)?.[1]?.replaceAll(",", "")),
				);
				expect(likes.length).toBeGreaterThan(3);
				expect(likes).toEqual([...likes].sort((a, b) => b - a));
				expect(new Set(likes).size).toBeGreaterThan(1);
				await order.selectOption({ label: "최근 게시 순" });

				// at 8 seconds the line is at 130%, far over every other one
				await surface.scrollIntoViewIfNeeded();
				const plot = await surface.boundingBox();
				if (!plot) throw new Error("no graph");
				const seconds = Number(
					(
						await page
							.getByTestId("metrics-graph-watch")
							.locator("span[data-last]")
							.innerText()
					).replace("초", ""),
				);
				await page.touchscreen.tap(
					plot.x + (8 / seconds) * plot.width,
					plot.y + (1 - 130 / 150) * plot.height,
				);
				const detail = page.getByTestId("metrics-detail");
				await detail.waitFor();
				expect(
					await page
						.getByTestId("metrics-video-post-007")
						.getByTestId("metrics-detail")
						.count(),
				).toBe(1);
				const left = page.getByTestId("metrics-curve-left");
				expect(await left.innerText()).toMatch(/^8초에 129% 남음/);
				// the line's own head is on screen over its curve
				expect(
					await page
						.getByTestId("metrics-video-post-007")
						.locator("> button")
						.evaluate((el) => {
							const { left, top } = el.getBoundingClientRect();
							return el.contains(document.elementFromPoint(left + 60, top + 8));
						}),
				).toBe(true);
				expect(await tooSmall(page)).toEqual([]);
				expect(await overflow()).toEqual([0, 0]);

				// a tap on the curve and one on a place move the second
				const slider = page.getByTestId("metrics-curve-slider");
				await slider.scrollIntoViewIfNeeded();
				const curve = await slider.boundingBox();
				if (!curve) throw new Error("no slider");
				expect(curve.height).toBeGreaterThanOrEqual(44);
				await page.touchscreen.tap(
					curve.x + curve.width / 2,
					curve.y + curve.height / 2,
				);
				await left.filter({ hasText: /^12초에/ }).waitFor();
				await page.getByTestId("metrics-drop-14").tap();
				await left.filter({ hasText: /^14초에/ }).waitFor();
				// a finger that goes sideways over the curve drags the second, one that goes up scrolls the page
				const cdp = await context.newCDPSession(page);
				const drag = async (by: { x: number; y: number }) => {
					await slider.scrollIntoViewIfNeeded();
					const box = await slider.boundingBox();
					if (!box) throw new Error("no slider");
					const at = (part: number) => [
						{
							x: box.x + box.width / 4 + by.x * box.width * part,
							y: box.y + box.height / 2 + by.y * part,
						},
					];
					await cdp.send("Input.dispatchTouchEvent", {
						type: "touchStart",
						touchPoints: at(0),
					});
					for (let step = 1; step <= 8; step++)
						await cdp.send("Input.dispatchTouchEvent", {
							type: "touchMove",
							touchPoints: at(step / 8),
						});
					await cdp.send("Input.dispatchTouchEvent", {
						type: "touchEnd",
						touchPoints: [],
					});
					return box.y;
				};
				const stood = await drag({ x: 0.5, y: 0 });
				await left.filter({ hasText: /^18초에/ }).waitFor();
				expect((await slider.boundingBox())?.y).toBe(stood);
				const from = await drag({ x: 0, y: -160 });
				await until(
					async () => ((await slider.boundingBox())?.y ?? from) < from - 60,
					"the page goes with the finger",
				);
				expect(asked).toBe(0);
				expect(await page.getByTestId("metrics-curve-caption").count()).toBe(0);
				expect(await detail.innerText()).not.toContain("편집기에서");

				// a channel whose service gives no curve: the same place says why
				await page.getByTestId("metrics-channel-ig-a").tap();
				await page
					.locator('[data-testid^="metrics-video-"] > button')
					.first()
					.tap();
				expect(await detail.innerText()).toMatch(
					/^Instagram은 몇 초에 나갔는지를 주지 않습니다\./,
				);
				expect(await tooSmall(page)).toEqual([]);
				expect(await overflow()).toEqual([0, 0]);
				await context.close();
			}
		} finally {
			await setup.close();
		}
	},
	90_000,
);
