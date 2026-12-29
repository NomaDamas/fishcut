// The 지표 page (#1216, #2197) on a real daemon and headless Chromium. Three states:
//   empty:        no channel; the page is reached from the home sidebar's 지표 item and offers the way to 설정 > 게시 채널
//   connected:    a connected channel with nothing observed yet says so when it is chosen
//   with metrics: a connected YouTube channel's videos (publish records and the imported analysis) in one table, private
//                 posts listed and not counted (#901, #2323), a video row that opens its observations as one line
//                 (retention included, missing numbers as status words), and a YouTube channel without its token shows
//                 no numbers (#336)
// A fourth state (#1674, 동기화): the toolbar button reads both fake channels. The Instagram channel's own button (on its
// chosen view) reads only Instagram within its request bound.
// The daemon's publishing state is written before it starts (a seed folder copied into its data folder) and its tokens go
// to a throwaway keychain service (macOS), so no service is called.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator } from "playwright";
import {
	buildPublishingMetricsRead,
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
	INSTAGRAM_SYNC_REQUESTS_MAX,
	KeychainVault,
	type MetricSnapshot,
	PublishingStore,
	type PublishRecord,
	saveCredentials,
	tokenAccount,
} from "../../../packages/core/publishing/index.ts";
import {
	CANARY,
	startFakePlatforms,
} from "../../../packages/core/publishing/test/fake-platform-server.ts";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { pickChannel, pickTone } from "./metrics-picks.ts";

setDefaultTimeout(120_000);

const SERVICE = `fishcut-test-metrics-ui-${process.pid}-${Date.now()}`;
const temps: string[] = [];
afterAll(() => {
	if (process.platform === "darwin")
		for (let i = 0; i < 10; i++)
			if (
				Bun.spawnSync(["security", "delete-generic-password", "-s", SERVICE], {
					stdout: "ignore",
					stderr: "ignore",
				}).exitCode !== 0
			)
				break;
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

browserTest(
	"metrics page: the empty state, reached from the home sidebar",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "metrics-ui."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		const browser = await openBrowser({
			outDir: join(tmp, "shots"),
			viewport: { width: 800, height: 700 },
		});
		try {
			await browser.page.goto(`${await daemon.launchUrl()}#/library`);
			await browser.page.getByTestId("nav-metrics").click();
			await browser.page.getByRole("heading", { name: "지표" }).waitFor();
			expect(new URL(browser.page.url()).hash).toBe("#/metrics");
			// the channel list arrives after the heading
			await browser.page.getByText("연결된 채널이 없습니다.").waitFor();
			expect(
				await browser.page.getByText("연결된 채널이 없습니다.").count(),
			).toBe(1);
			expect(
				await browser.page.evaluate(
					() => document.documentElement.scrollWidth <= 800,
				),
			).toBe(true);
			// M5: the way to connect one is on the page; with no channel there is no period and no 동기화
			const connect = browser.page.getByTestId("metrics-connect");
			expect(await connect.isVisible()).toBe(true);
			expect(await browser.page.getByTestId("metrics-range").count()).toBe(0);
			expect(await browser.page.getByTestId("metrics-sync-all").count()).toBe(
				0,
			);
			expect(browser.errors).toEqual([]);
			await browser.shot("metrics-empty.png");
			await connect.click();
			await browser.page.waitForFunction(() =>
				location.hash.includes("publishing"),
			);
		} finally {
			await browser.close();
			await daemon.stop();
		}
	},
);

// Observation times are relative to now: the daemon drops YouTube data older than 30 days (YOUTUBE_DATA_MAX_AGE_MS,
// packages/core/publishing/store.ts), so fixed dates would make this test fail once they age out.
const daysAgo = (days: number): string =>
	new Date(Date.now() - days * 86_400_000).toISOString();
const AT = daysAgo(5);
const AT_MID = daysAgo(4);
const AT_LAST = daysAgo(3);
const record = (
	id: string,
	channelId: string,
	title: string,
	extra: Partial<PublishRecord> = {},
): PublishRecord => ({
	id,
	// a project of its own: posts of one project are one video (#2657)
	project: `/p/${id}`,
	channelId,
	platform: "youtube",
	filename: "short.mp4",
	sha256: id,
	bytes: 1,
	title,
	privacy: "public",
	postId: `post-${id}`,
	url: `https://www.youtube.com/shorts/post-${id}`,
	status: "complete",
	approval: "a",
	createdAt: AT,
	...extra,
});
const snap = (
	recordId: string,
	fetchedAt: string,
	values: MetricSnapshot["values"],
	gaps: MetricSnapshot["gaps"] = [],
): MetricSnapshot => ({
	recordId,
	platform: "youtube",
	fetchedAt,
	values,
	gaps,
});

/** The publishing folder the daemon starts with: three channels, their records, observations and an imported analysis. */
function seed(dir: string): void {
	const store = new PublishingStore(join(dir, "publishing"));
	store.saveChannel({
		id: "yt-main",
		platform: "youtube",
		name: "Main channel",
		account: { id: "UC-main", title: "Main on YouTube" },
		createdAt: AT,
	});
	store.saveChannel({
		id: "ig-new",
		platform: "instagram",
		name: "New gram",
		createdAt: AT,
	});
	store.saveChannel({
		id: "yt-old",
		platform: "youtube",
		name: "Old channel",
		account: { id: "UC-old", title: "Old on YouTube" },
		createdAt: AT,
	});
	store.saveRecord(record("r-pub", "yt-main", "Launch short"));
	const liveDate = daysAgo(1);
	store.saveRecord(
		record("live-only", "yt-main", "Live only", { createdAt: liveDate }),
	);
	store.saveSnapshot(snap("live-only", liveDate, { views: 75 }));
	store.saveRecord(
		record("r-month", "yt-main", "Older public post", {
			createdAt: daysAgo(21),
		}),
	);
	store.saveSnapshot(
		snap("r-month", AT_LAST, { views: 300 }, [
			{ metric: "likes", reason: "scope_missing" },
		]),
	);
	store.saveRecord(
		record("r-priv", "yt-main", "Private test", { privacy: "private" }),
	);
	store.saveRecord(record("r-now-private", "yt-main", "Former public post"));
	store.saveSnapshot(snap("r-now-private", AT_LAST, { views: 5000 }));
	store.saveRecord(record("r-old", "yt-old", "Withheld short"));
	store.saveSnapshot(
		snap("r-pub", AT_MID, { views: 800, likes: 20 }, [
			{ metric: "comments", reason: "scope_missing" },
		]),
	);
	store.saveSnapshot(
		snap("r-pub", AT_LAST, {
			views: 1200,
			likes: 30,
			comments: 4,
			retentionPercent: 62.5,
		}),
	);
	store.saveSnapshot(snap("r-priv", AT_LAST, { views: 999, likes: 9 }));
	store.saveSnapshot(snap("r-old", AT_LAST, { views: 4321 }));
	const video = (id: string, title: string, privacyStatus?: string) => ({
		id: `youtube:${id}`,
		platform: "youtube" as const,
		videoId: id,
		channelId: "yt-main",
		title,
		publishedAt: AT,
		seenAt: AT,
		...(privacyStatus ? { privacyStatus } : {}),
		observations: [
			{
				recordId: `youtube:${id}`,
				platform: "youtube" as const,
				fetchedAt: AT_LAST,
				values: {
					views:
						privacyStatus === "public"
							? 500
							: privacyStatus === undefined
								? 200
								: 7000,
				},
				gaps: [],
			},
		],
		retention: [],
	});
	store.saveChannelAnalysis({
		version: 1,
		importedAt: AT,
		channels: [
			{
				channelId: "yt-main",
				videos: [
					video("post-r-pub", "Imported duplicate", "public"),
					video("v-pub", "Imported public", "public"),
					video("v-priv", "Imported private", "private"),
					video("post-r-now-private", "Now private", "private"),
					video("v-row", "Imported old row"),
				],
				stats: [{ fetchedAt: AT, followers: 321 }],
				errors: [],
			},
			{
				channelId: "yt-old",
				videos: [video("v-old", "Imported withheld", "public")],
				stats: [],
				errors: [],
			},
		],
		unmapped: [],
	});
}

// 71b8e6e61: the totals include unknown imported visibility, label that count, and leave out known private and unlisted
// videos, which stay in the list as rows of their own without a multiple or a colour (#2323, #2657).
browserTest(
	"the metrics overview counts every public or unknown video exactly once across visibility combinations",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "metrics-visibility."));
		temps.push(tmp);
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: await buildWeb(join(tmp, "dist")) },
		});
		const browser = await openBrowser({ outDir: join(tmp, "shots") });
		const page = browser.page;
		const time = "2026-05-10T00:00:00.000Z";
		const account = {
			id: "metrics-channel",
			name: "Channel",
			platform: "youtube" as const,
			connected: true,
			createdAt: time,
		};
		let model = buildPublishingMetricsRead([account], [], {});
		try {
			await page.route("**/api/publishing/metrics*", (route) =>
				route.fulfill({ json: model }),
			);
			await page.goto(await daemon.launchUrl());
			for (let mask = 0; mask < 8; mask++) {
				const statuses = [
					"public",
					mask & 1 ? "public" : "private",
					mask & 2 ? undefined : "unlisted",
					mask & 4 ? "private" : undefined,
				];
				const videos = statuses.map((privacyStatus, i) => ({
					id: `video-${i}`,
					platform: account.platform,
					videoId: String(i),
					channelId: account.id,
					title: `Video ${i}`,
					publishedAt: time,
					seenAt: time,
					...(privacyStatus ? { privacyStatus } : {}),
					observations: [snap(String(i), time, { views: 10 ** i })],
					retention: [],
				}));
				model = buildPublishingMetricsRead(
					[account],
					[],
					{},
					{
						version: 1,
						importedAt: time,
						channels: [
							{ channelId: account.id, videos, stats: [], errors: [] },
						],
						unmapped: [],
					},
				);
				if (mask === 0) await page.goto(`${daemon.url}/#/metrics`);
				else await page.reload();
				await page.getByTestId("metrics-summary").waitFor();
				const counted = videos.filter(
					(v) => !v.privacyStatus || v.privacyStatus === "public",
				);
				const hidden = videos.length - counted.length;
				const views = counted
					.reduce((sum, v) => sum + (v.observations[0]?.values.views ?? 0), 0)
					.toLocaleString("ko-KR");
				expect(await page.getByTestId("metrics-views").innerText()).toBe(views);
				expect(await page.getByTestId("metrics-counted").innerText()).toBe(
					`영상 ${counted.length}편, 게시물 ${counted.length}개.`,
				);
				const unknown = statuses.filter((value) => value === undefined).length;
				expect(
					await page.getByTestId("metrics-unknown").allTextContents(),
				).toEqual(unknown ? [`공개 범위 모름 ${unknown}`] : []);
				// every video is a row; the heading counts the counted ones and says how many it leaves out
				const table = page.getByTestId("metrics-table");
				expect(await table.locator("tbody tr[data-testid]").count()).toBe(
					videos.length,
				);
				expect(await page.getByTestId("metrics-shown").innerText()).toBe(
					`영상 ${counted.length}편`,
				);
				expect(
					await page.getByTestId("metrics-uncounted").allTextContents(),
				).toEqual(hidden ? [`비공개와 일부 공개 ${hidden}개 제외`] : []);
				const muted = table.locator("tbody tr[data-uncounted]");
				expect(await muted.count()).toBe(hidden);
				for (const row of await muted.all()) {
					expect(await row.locator("em").innerText()).toMatch(
						/^(비공개|일부 공개)$/,
					);
					expect(await row.getAttribute("data-tone")).toBeNull();
					expect(
						await row.locator('td[data-column="multiple"]').innerText(),
					).toBe("–");
				}
				// 평소 rests on the counted videos, from four of them on
				expect(
					await page.getByTestId("metrics-baseline").innerText(),
				).toContain(
					counted.length >= 4 ? "영상 4편의 조회 중간값" : "4편 이상",
				);
			}
		} finally {
			await browser.close();
			await daemon.stop();
		}
	},
);

// #2370, #2657: the top numbers follow the chosen channel and period, never the tone filter. The numbers themselves are
// worked out in packages/core/publishing/test/metrics-report.test.ts; this is the page showing them.
browserTest(
	"the top numbers follow the chosen channel and the period, never the tone filter",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "metrics-stats."));
		temps.push(tmp);
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: await buildWeb(join(tmp, "dist")) },
		});
		const browser = await openBrowser({ outDir: join(tmp, "shots") });
		const page = browser.page;
		const now = Date.now();
		const ago = (days: number) =>
			new Date(now - days * 86_400_000).toISOString();
		const channel = (
			id: string,
			platform: "youtube" | "instagram" | "tiktok",
		) => ({
			id,
			name: `Channel ${id}`,
			platform,
			connected: true,
			createdAt: ago(200),
		});
		const channels = [
			channel("yt", "youtube"),
			channel("ig", "instagram"),
			channel("tt", "tiktok"),
		];
		const video = (
			owner: (typeof channels)[number],
			id: string,
			daysAgo: number,
			values: MetricSnapshot["values"],
		) => ({
			id: `${owner.platform}:${id}`,
			platform: owner.platform,
			videoId: id,
			channelId: owner.id,
			title: `Video ${id}`,
			publishedAt: ago(daysAgo),
			seenAt: ago(daysAgo),
			...(owner.platform === "youtube" ? { privacyStatus: "public" } : {}),
			observations: [
				{
					recordId: `${owner.platform}:${id}`,
					platform: owner.platform,
					fetchedAt: ago(0.5),
					values,
					gaps: [],
				},
			],
			retention: [],
		});
		const [yt, ig, tt] = channels as [
			(typeof channels)[number],
			(typeof channels)[number],
			(typeof channels)[number],
		];
		const model = buildPublishingMetricsRead(
			channels,
			[],
			{},
			{
				version: 1,
				importedAt: ago(100),
				channels: [
					{
						channelId: "yt",
						videos: [
							video(yt, "y1", 2, {
								views: 100,
								shares: 1,
								retentionPercent: 50,
							}),
							video(yt, "y2", 9, {
								views: 100,
								shares: 1,
								retentionPercent: 60,
							}),
							video(yt, "y3", 16, {
								views: 100,
								shares: 2,
								retentionPercent: 70,
							}),
							video(yt, "y4", 23, { views: 1000, shares: 10 }),
							video(yt, "y5", 60, {
								views: 50,
								shares: 0,
								retentionPercent: 40,
							}),
						],
						stats: [
							{ fetchedAt: ago(100), followers: 1000 },
							{ fetchedAt: ago(3), followers: 1090 },
						],
						errors: [],
					},
					{
						channelId: "ig",
						videos: [
							video(ig, "i1", 3, {
								views: 300,
								shares: 6,
								reach: 1000,
								skipRate: 30,
							}),
							video(ig, "i2", 10, {
								views: 600,
								shares: 6,
								reach: 2000,
								skipRate: 50,
							}),
						],
						stats: [
							{ fetchedAt: ago(40), followers: 200 },
							{ fetchedAt: ago(1), followers: 230 },
						],
						errors: [],
					},
					{
						channelId: "tt",
						videos: [video(tt, "t1", 40, { views: 100, shares: 2 })],
						stats: [
							{ fetchedAt: ago(50), followers: 500 },
							{ fetchedAt: ago(1), followers: 520 },
						],
						errors: [],
					},
				],
				unmapped: [],
			},
		);
		/** One small number of the top as its lines: the name, the value, then the line under it. */
		const card = async (id: string) =>
			(await page.getByTestId(`metrics-stat-${id}`).innerText()).split("\n");
		const cards = () =>
			page
				.getByTestId("metrics-summary")
				.locator('[data-testid^="metrics-stat-"]')
				.evaluateAll((els) =>
					els.map((el) =>
						(el as HTMLElement).dataset.testid?.slice("metrics-stat-".length),
					),
				);
		const summary = () => page.getByTestId("metrics-summary").innerText();
		const views = () => page.getByTestId("metrics-views").innerText();
		const counted = () => page.getByTestId("metrics-counted").innerText();
		const hint = (id: string) =>
			page.getByTestId(`metrics-stat-${id}`).getAttribute("title");
		try {
			await page.route("**/api/publishing/metrics*", (route) =>
				route.fulfill({ json: model }),
			);
			// each channel was read on another day
			await page.route("**/api/publishing/sync", (route) =>
				route.fulfill({
					json: {
						channels: channels.map((c, i) => ({
							channelId: c.id,
							platform: c.platform,
							name: c.name,
							attemptedAt: ago(i + 1),
							syncedAt: ago(i + 1),
							listed: 1,
							added: 0,
							errors: [],
							counts: null,
							nextAutoAt: null,
						})),
						running: [],
						timer: false,
						interval_ms: 3_600_000,
						retry_ms: 3_600_000,
					},
				}),
			);
			await page.goto(await daemon.launchUrl());
			await page.goto(`${daemon.url}/#/metrics`);
			await page.getByTestId("metrics-summary").waitFor();

			// the head says when the chosen channel was last read, and over every channel the newest read (#2657)
			const readAt = page.getByTestId("metrics-sync-last");
			await readAt.getByText(/마지막으로 읽음/).waitFor();
			const newest = await readAt.innerText();
			await pickChannel(page, "ig");
			expect(await readAt.innerText()).toMatch(/마지막으로 읽음/);
			expect(await readAt.innerText()).not.toBe(newest);
			await pickChannel(page, "yt");
			expect(await readAt.innerText()).toBe(newest);
			await pickChannel(page, "all");

			// a video of the last 7 days: the page opens on 7일
			expect(
				await page.getByTestId("metrics-range-7").getAttribute("aria-selected"),
			).toBe("true");
			await page.getByTestId("metrics-range-all").click();

			// every channel, the whole time: three numbers beside the views, and the median is 평소 itself
			expect(await views()).toBe("2,350");
			expect(await counted()).toBe("영상 8편, 게시물 8개.");
			expect(await cards()).toEqual([
				"median-views",
				"posts-per-week",
				"follower-gain",
			]);
			expect(await card("median-views")).toEqual([
				"조회 중간값",
				"100",
				"이 값이 평소입니다",
			]);
			expect(await card("posts-per-week")).toEqual([
				"주당 게시",
				"0.9편",
				"마지막 게시 2일 전",
			]);
			const gain = await card("follower-gain");
			expect(gain.slice(0, 2)).toEqual(["팔로워 순증", "+140"]);
			// the readings begin after the start of the time: the first and the last day they begin are said
			expect(gain[2]).toMatch(/^영상 1편당 \+17\.5, .+~.+부터$/);

			// the tone buttons pick rows and leave the numbers
			const before = await summary();
			await pickTone(page, "high");
			expect(await page.getByTestId("metrics-shown").innerText()).toBe(
				"영상 3편",
			);
			expect(await summary()).toBe(before);
			await pickTone(page, "high");

			// the period: 28 days leave the two older videos and start the follower readings before the period
			await page.getByTestId("metrics-range-28").click();
			expect(await views()).toBe("2,200");
			expect(await counted()).toBe("영상 6편, 게시물 6개. 그 전 28일은 100");
			expect(await card("median-views")).toEqual([
				"조회 중간값",
				"200",
				"평소 100",
			]);
			expect(await card("posts-per-week")).toEqual([
				"주당 게시",
				"1.5편",
				"마지막 게시 2일 전",
			]);
			expect(await card("follower-gain")).toEqual([
				"팔로워 순증",
				"+140",
				"영상 1편당 +23.3",
			]);

			// one YouTube channel: five numbers, in its own words; the retention rests on 3 of its 4 videos
			await pickChannel(page, "yt");
			expect(await views()).toBe("1,300");
			expect(await counted()).toContain("영상 4편, 게시물 4개.");
			expect(await cards()).toEqual([
				"median-views",
				"posts-per-week",
				"follower-gain",
				"retention",
				"share-rate",
			]);
			expect(await card("median-views")).toEqual([
				"조회 중간값",
				"100",
				"평소 100",
			]);
			expect(await card("posts-per-week")).toEqual([
				"주당 게시",
				"1편",
				"마지막 게시 2일 전",
			]);
			expect(await card("follower-gain")).toEqual([
				"구독자 순증",
				"+90",
				"지금 1,090명, 영상 1편당 +22.5",
			]);
			expect(await card("retention")).toEqual([
				"시청 유지율",
				"60.0%",
				"평소 55.0%",
			]);
			expect(await hint("retention")).toContain("영상 4편 가운데 3편의 값");
			expect(await card("share-rate")).toEqual([
				"공유 비율",
				"1.00%",
				"평소 1.00%",
			]);
			expect(await hint("share-rate")).toContain("조회수로");

			// Instagram: the skip rate (lower is better) and the shares per reach; two videos are too few for 평소
			await pickChannel(page, "ig");
			expect(await card("follower-gain")).toEqual([
				"팔로워 순증",
				"+30",
				"지금 230명, 영상 1편당 +15",
			]);
			expect(await card("retention")).toEqual([
				"처음 3초 건너뜀",
				"40.0%",
				"평소 없음, 낮을수록 좋음",
			]);
			expect(await card("share-rate")).toEqual([
				"공유 비율",
				"0.45%",
				"평소 없음",
			]);
			expect(await hint("share-rate")).toContain("도달로");

			// TikTok posted nothing in 28 days: that is said, its sum is 0 and its medians are unknown, never 0
			await pickChannel(page, "tt");
			expect(await page.getByTestId("metrics-none").innerText()).toBe(
				"이 기간에 올린 영상이 없습니다.",
			);
			expect(await views()).toBe("0");
			expect((await card("median-views"))[1]).toBe("미확인");

			// TikTok gives no retention number, so that one is not shown
			await page.getByTestId("metrics-range-all").click();
			expect(await cards()).toEqual([
				"median-views",
				"posts-per-week",
				"follower-gain",
				"share-rate",
			]);
			expect(await card("share-rate")).toEqual([
				"공유 비율",
				"2.00%",
				"평소 없음",
			]);
		} finally {
			await browser.close();
			await daemon.stop();
		}
	},
);

browserTest(
	"a picture the daemon fetches while the page is open appears without leaving it, and the page stops asking when none comes",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "metrics-pictures."));
		temps.push(tmp);
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: await buildWeb(join(tmp, "dist")) },
		});
		const browser = await openBrowser({ outDir: join(tmp, "shots") });
		const page = browser.page;
		const time = "2026-05-10T00:00:00.000Z";
		const account = {
			id: "gram",
			name: "Gram",
			platform: "instagram" as const,
			connected: true,
			createdAt: time,
		};
		const answer = (pictures: number) => {
			const model = buildPublishingMetricsRead(
				[account],
				[],
				{},
				{
					version: 1,
					importedAt: time,
					channels: [
						{
							channelId: account.id,
							videos: ["a", "b"].map((id) => ({
								id: `instagram:${id}`,
								platform: account.platform,
								videoId: id,
								channelId: account.id,
								title: `Reel ${id}`,
								url: `https://www.instagram.com/reel/${id}/`,
								publishedAt: time,
								seenAt: time,
								observations: [snap(id, time, { views: 10 })],
								retention: [],
							})),
							stats: [],
							errors: [],
						},
					],
					unmapped: [],
				},
			);
			return {
				...model,
				channel_analysis: model.channel_analysis && {
					...model.channel_analysis,
					channels: model.channel_analysis.channels.map((channel) => ({
						...channel,
						videos: channel.videos.map((video, i) =>
							i < pictures
								? {
										...video,
										picture:
											"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
									}
								: video,
						),
					})),
				},
			};
		};
		let pictures = 0;
		let reads = 0;
		try {
			await page.clock.install();
			await page.route("**/api/publishing/metrics*", (route) => {
				reads++;
				return route.fulfill({ json: answer(pictures) });
			});
			await page.goto(await daemon.launchUrl());
			await page.goto(`${daemon.url}/#/metrics`);
			const shown = page.getByTestId("metrics-table").locator("img");
			await page.getByTestId("metrics-video-a").waitFor();
			expect(await shown.count()).toBe(0);
			pictures = 1;
			await page.clock.runFor(16_000);
			await shown.first().waitFor();
			// the other one never comes: two more reads, then none
			for (let i = 0; i < 6; i++) {
				await page.clock.runFor(16_000);
				await Bun.sleep(150);
			}
			expect(reads).toBe(4);
			// the other one's frame says it has none
			expect(
				await page
					.getByTestId("metrics-video-b")
					.locator(".metrics-picture")
					.innerText(),
			).toBe("그림 없음");
			// and the words stand inside the table's small frame
			expect(
				await page
					.getByTestId("metrics-video-b")
					.locator(".metrics-picture")
					.evaluate((el) => {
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
					}),
			).toBe(true);
			// the calendar shows the same picture in the post's day; the tile keeps the title in its name (#2340)
			await page.getByTestId("metrics-view-calendar").click();
			const tile = page.getByTestId("metrics-tile-a");
			await tile.waitFor();
			const name = await tile.getAttribute("aria-label");
			expect(name).toMatch(/^Reel a, .*조회 10/);
			expect(await tile.getAttribute("title")).toBe(name);
			expect(await tile.locator("img").count()).toBe(1);
			expect(
				await page.getByTestId("metrics-tile-b").locator("img").count(),
			).toBe(0);
		} finally {
			await browser.close();
			await daemon.stop();
		}
	},
);

// #2657: posts of one title are one video. A press on its bar brings its row into view and opens every post of it; a
// press on a day keeps that day's videos in the table.
browserTest(
	"a video of several posts is one row, opened from the graph with each of its posts",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "metrics-grouped."));
		temps.push(tmp);
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: await buildWeb(join(tmp, "dist")) },
		});
		const browser = await openBrowser({
			outDir: join(tmp, "shots"),
			viewport: { width: 1280, height: 700 },
		});
		const page = browser.page;
		const channels = (["youtube", "instagram"] as const).map((platform) => ({
			id: platform,
			name: `Channel ${platform}`,
			platform,
			connected: true,
			createdAt: daysAgo(100),
		}));
		const video = (
			platform: "youtube" | "instagram",
			id: string,
			title: string,
			days: number,
			views: number,
		) => ({
			id: `${platform}:${id}`,
			platform,
			videoId: id,
			channelId: platform,
			title,
			url: `https://example.invalid/watch/${id}`,
			publishedAt: daysAgo(days),
			seenAt: daysAgo(days),
			...(platform === "youtube" ? { privacyStatus: "public" } : {}),
			observations: [snap(id, daysAgo(0.5), { views })],
			retention: [],
		});
		const model = buildPublishingMetricsRead(
			channels,
			[],
			{},
			{
				version: 1,
				importedAt: daysAgo(1),
				channels: [
					{
						channelId: "youtube",
						videos: [
							video("youtube", "both-yt", "Both places", 30, 700),
							...Array.from({ length: 8 }, (_, i) =>
								video("youtube", `v${i}`, `Single ${i}`, 20 - i, 100 + i),
							),
						],
						stats: [],
						errors: [],
					},
					{
						channelId: "instagram",
						videos: [video("instagram", "both-ig", "Both places", 29, 300)],
						stats: [],
						errors: [],
					},
				],
				unmapped: [],
			},
		);
		try {
			await page.emulateMedia({ reducedMotion: "reduce" });
			await page.route("**/api/publishing/metrics*", (route) =>
				route.fulfill({ json: model }),
			);
			await page.goto(await daemon.launchUrl());
			await page.goto(`${daemon.url}/#/metrics`);
			const rows = page
				.getByTestId("metrics-table")
				.locator("tbody tr[data-testid]");
			const row = page.getByTestId("metrics-video-both-yt");
			const bar = page.getByTestId("metrics-bar-both-yt");
			// no video in the last 7 days: the page opens on the next period that has one
			await page.getByTestId("metrics-summary").waitFor();
			expect(
				await page
					.getByTestId("metrics-range-28")
					.getAttribute("aria-selected"),
			).toBe("true");
			await page.getByTestId("metrics-range-all").click();
			await bar.waitFor();
			// nine videos out of ten posts, seven rows of them: the oldest is past the seventh
			expect(await rows.count()).toBe(7);
			expect(await row.count()).toBe(0);
			expect(await page.getByTestId("metrics-more").innerText()).toBe(
				"전체 9편 보기",
			);
			await bar.click();
			expect(await bar.getAttribute("aria-pressed")).toBe("true");
			// the card stands in the dock, so the table is left as it was and the pressed bar stays on screen
			await page.getByTestId("metrics-card").waitFor();
			expect(await rows.count()).toBe(7);
			expect(await row.count()).toBe(0);
			expect(
				await bar.evaluate((el) => {
					const r = el.getBoundingClientRect();
					return r.top >= 0 && r.bottom <= window.innerHeight;
				}),
			).toBe(true);
			// the person opens the list: the picked video's row is marked
			await page.getByTestId("metrics-more").click();
			expect(await row.getAttribute("data-picked")).toBe("true");
			// its views are both posts' views, and the card tells each post with its service, views and link
			expect(await row.locator('td[data-column="views"]').innerText()).toBe(
				"1,000",
			);
			expect(await row.getByRole("img").count()).toBe(2);
			for (const [id, service, channel, views] of [
				["both-yt", "YouTube", "Channel youtube", "700"],
				["both-ig", "Instagram", "Channel instagram", "300"],
			] as const) {
				const post = page.getByTestId(`metrics-card-post-${id}`);
				expect(await post.getByRole("img", { name: service }).count()).toBe(1);
				expect(await post.innerText()).toContain(channel);
				expect(await post.locator("strong").innerText()).toBe(views);
				const link = post.getByRole("link", {
					name: `${service} ${channel} 원본 열기`,
				});
				expect(await link.getAttribute("href")).toBe(
					`https://example.invalid/watch/${id}`,
				);
			}
			// one link to each original
			expect(
				await page
					.getByTestId("metrics-card")
					.getByRole("link", { name: /원본 열기/ })
					.count(),
			).toBe(2);
			// a picked and a hovered row have one ground, the sorted cell too
			const grounds = (of: Locator) =>
				of.evaluate((el) =>
					["date", "views"].map(
						(column) =>
							getComputedStyle(
								el.querySelector(`td[data-column="${column}"]`) as Element,
							).backgroundColor,
					),
				);
			const [sorted, beside] = await grounds(row);
			expect(sorted).toBe(beside);
			const other = page.getByTestId("metrics-video-v0");
			await other.hover();
			const [hovered, hoveredBeside] = await grounds(other);
			expect(hovered).toBe(hoveredBeside);
			// the graph is one tab stop; the arrows walk its bars and Enter opens one
			await bar.focus();
			await page.keyboard.press("ArrowRight");
			const next = page.getByTestId("metrics-bar-v0");
			expect(await next.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			await page.keyboard.press("Enter");
			expect(
				await page.getByTestId("metrics-video-v0").getAttribute("data-picked"),
			).toBe("true");
			expect(await page.getByTestId("metrics-card").count()).toBe(1);
			// a day keeps only the videos posted on it, and a second press gives the others back
			await page.getByTestId("metrics-view-day").click();
			const day = page.locator(
				'[data-testid="metrics-graph-day"] button:not([disabled])',
			);
			await day.last().click();
			expect(await page.getByTestId("metrics-shown").innerText()).toBe(
				"영상 1편",
			);
			await day.last().click();
			expect(await page.getByTestId("metrics-shown").innerText()).toBe(
				"영상 9편",
			);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser.close();
			await daemon.stop();
		}
	},
);

const darwinBrowserTest =
	process.platform === "darwin" ? browserTest : browserTest.skip;

darwinBrowserTest(
	"metrics page: connected channels and their numbers",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "metrics-ui."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const seedDir = join(tmp, "seed");
		seed(seedDir);
		// yt-main and ig-new keep a token; yt-old lost it
		const vault = new KeychainVault({ FISHCUT_KEYCHAIN_SERVICE: SERVICE });
		vault.set(
			tokenAccount("yt-main"),
			JSON.stringify({
				platform: "youtube",
				channelId: "UC-main",
				refreshToken: "fake-test-value",
			}),
		);
		vault.set(
			tokenAccount("ig-new"),
			JSON.stringify({
				platform: "instagram",
				channelId: "ig-new",
				pageId: "page-1",
				pageToken: "fake-test-value",
			}),
		);
		const daemon = await startDaemon({
			attach: false,
			cmd: `bash -c 'cp -R ${seedDir}/publishing {data}/ && exec bun apps/server/main.ts --socket {socket} --port {port} --data-dir {data}'`,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_KEYCHAIN_SERVICE: SERVICE,
				FISHCUT_API_FAKE_ONLY: "1",
			},
		});
		const browser = await openBrowser({
			outDir: join(tmp, "shots"),
			viewport: { width: 1280, height: 900 },
		});
		const page = browser.page;
		try {
			await page.goto(await daemon.launchUrl());
			await page.goto(`${daemon.url}/#/metrics`);
			await page.getByTestId("channel-analysis").waitFor();
			// the numbers below are those of the whole time
			await page.getByTestId("metrics-range-all").click();
			const summary = page.getByTestId("metrics-summary");
			const views = page.getByTestId("metrics-views");
			const counted = page.getByTestId("metrics-counted");
			const table = page.getByTestId("metrics-table");
			const rows = table.locator("tbody tr[data-testid]");

			// the channel row: every channel first and pressed, each one with its service and followers (never its id), a
			// channel that has nothing yet, and a YouTube channel without its token with the service's name only
			const channelButton = (id: string) =>
				page.getByTestId(`metrics-channel-${id}`);
			expect(await channelButton("all").getAttribute("aria-pressed")).toBe(
				"true",
			);
			expect(await channelButton("ig-new").innerText()).toMatch(
				/New gram\s*0$/,
			);
			expect(await channelButton("yt-main").getAttribute("title")).toBe(
				"YouTube Main channel, 구독자 321",
			);
			expect(await channelButton("yt-old").innerText()).toContain("지표 숨김");
			// the channel list and 분석 범위 heads, the comparison table, the 관리 tab and the channel card are gone (plan A)
			for (const gone of ["분석 범위", "채널 비교", "Fishcut 게시 기록"])
				expect(await page.getByText(gone, { exact: true }).count()).toBe(0);
			expect(await page.getByTestId("metrics-view-manage").count()).toBe(0);

			// every channel: both distinct imported rows and the Fishcut post once. At the shared observation time, the
			// Fishcut record supplies the duplicate's counts.
			expect(await views.innerText()).toBe("2,275");
			expect(await counted.innerText()).toBe("영상 5편, 게시물 5개.");
			// M8: how often a number was read is not a performance number
			expect(await summary.innerText()).not.toContain("관측");
			expect(await page.getByTestId("metrics-unknown").innerText()).toBe(
				"공개 범위 모름 1",
			);
			// each row names the channel it went to
			const launch = table.getByTestId("metrics-video-post-r-pub");
			expect(
				await launch.getByRole("img", { name: "YouTube Main channel" }).count(),
			).toBe(1);
			expect(
				await table.getByRole("columnheader", { name: "평소 대비" }).count(),
			).toBe(1);
			// eef050dbd, 346223504: the totals count the live-only 75 views in every period and the 21-day-old post's 300 views
			// only in longer periods; the period is in the toolbar
			const periods = page.getByTestId("metrics-range").getByRole("tab");
			expect(
				await page.locator(".mac-toolbar").getByTestId("metrics-range").count(),
			).toBe(1);
			for (const tab of await periods.all()) {
				const range = await tab.getAttribute("data-item");
				await tab.click();
				const total = 1200 + 500 + 200 + 75 + (range === "7" ? 0 : 300);
				expect(await views.innerText()).toBe(total.toLocaleString("en-US"));
			}
			await page.getByRole("tab", { name: "최근 7일 게시 영상" }).click();
			expect(await counted.innerText()).toContain("영상 4편, 게시물 4개.");
			expect(await views.innerText()).toBe("1,975");
			for (const width of [761, 390]) {
				await page.setViewportSize({ width, height: 900 });
				expect(
					await page
						.locator(".metrics-page")
						.evaluate((el) => el.scrollWidth <= el.clientWidth),
				).toBe(true);
				expect(await summary.isVisible()).toBe(true);
			}
			await page.setViewportSize({ width: 1280, height: 900 });
			// a YouTube channel without its token shows no numbers
			const allBody = await page.locator("body").innerText();
			expect(allBody).not.toContain("Withheld short");
			expect(allBody).not.toContain("Imported withheld");
			expect(allBody).not.toContain("4,321");
			expect(allBody).not.toContain("Old channel");
			expect(allBody).not.toContain("Old on YouTube");
			expect(allBody).not.toContain("fake-test-value");
			await pickChannel(page, "yt-old");
			expect(
				await page.getByTestId("metrics-withheld-yt-old").innerText(),
			).toContain("지표 숨김: 연결 안 됨");
			// nor when it was last read (#336)
			expect(await page.getByTestId("metrics-sync-last").innerText()).toBe("");
			expect(await summary.count()).toBe(0);
			expect(await table.count()).toBe(0);
			// connected, nothing observed yet: said as such in every period, its sums unknown rather than 0
			await pickChannel(page, "ig-new");
			await page
				.getByText("아직 가져온 영상이나 확인된 게시 지표가 없습니다.")
				.waitFor();
			expect(await views.innerText()).toBe("미확인");
			expect(await table.count()).toBe(0);
			await pickChannel(page, "yt-main");
			expect(await channelButton("yt-main").getAttribute("aria-pressed")).toBe(
				"true",
			);
			// one channel: its totals count the public video and the row whose visibility v1 never read (#901):
			// the resolved 1,200, plus 500, 200 and 75 views; the private posts are listed but not counted (#2323)
			expect(await views.innerText()).toBe("1,975");
			expect(await page.getByTestId("metrics-unknown").innerText()).toBe(
				"공개 범위 모름 1",
			);
			expect(await summary.innerText()).not.toContain("8,200");
			expect(await page.getByTestId("metrics-shown").innerText()).toBe(
				"영상 4편",
			);
			expect(await page.getByTestId("metrics-uncounted").innerText()).toBe(
				"비공개와 일부 공개 3개 제외",
			);
			expect(await table.locator("tbody tr[data-uncounted]").count()).toBe(3);
			const body = await page.locator("body").innerText();
			expect(body).not.toContain("Older public post");
			expect(body).toContain("Imported private");
			expect(body).toContain("비공개");

			// 평소 names its channel and sample, over all time: 1,200, 500, 300, 200 and 75 -> 300
			expect(await page.getByTestId("metrics-baseline").innerText()).toBe(
				"평소는 Main channel 영상 5편의 조회 중간값 300회입니다. 낮음은 그 절반 이하, 높음은 두 배 이상입니다.",
			);
			// newest first; a press on a head sorts by it, the next one reverses it; a row without the value is last either way
			const column = (name: string) =>
				table.getByRole("columnheader", { name, exact: true });
			const order = () =>
				rows.evaluateAll((trs) =>
					trs.map((tr) => tr.getAttribute("data-testid")),
				);
			expect(await column("게시일").getAttribute("aria-sort")).toBe(
				"descending",
			);
			expect((await order())[0]).toBe("metrics-video-post-live-only");
			for (const direction of ["descending", "ascending"]) {
				await page.getByTestId("metrics-sort-views").click();
				expect(await column("조회").getAttribute("aria-sort")).toBe(direction);
				expect(await column("게시일").getAttribute("aria-sort")).toBeNull();
			}
			expect((await order())[0]).toBe("metrics-video-post-live-only");
			for (const direction of ["descending", "ascending"]) {
				await page.getByTestId("metrics-sort-likes").click();
				expect(await column("좋아요").getAttribute("aria-sort")).toBe(
					direction,
				);
				expect(await column("조회").getAttribute("aria-sort")).toBeNull();
				expect(
					(await order()).indexOf("metrics-video-post-live-only"),
				).toBeGreaterThan(0);
			}
			await page.getByTestId("metrics-sort-date").click();
			expect((await order())[0]).toBe("metrics-video-post-live-only");
			// the order stays through a filter, back again and another shape of the graph (#2333). By views, which is not the
			// order the table opens with, so that a reset would show
			await page.getByTestId("metrics-sort-views").click();
			const byViews = await order();
			expect(byViews[0]).not.toBe("metrics-video-post-live-only");
			await pickTone(page, "low");
			await pickTone(page, "low");
			await page.getByTestId("metrics-view-calendar").click();
			await page.getByTestId("metrics-view-video").click();
			expect(await column("조회").getAttribute("aria-sort")).toBe("descending");
			expect(await order()).toEqual(byViews);
			expect(await page.getByTestId("metrics-order").count()).toBe(0);
			// 1,200 over 300 is high and 75 is low
			expect(await launch.innerText()).toContain("4.0배");
			expect(await launch.innerText()).toContain("높음");
			expect(
				await table.getByTestId("metrics-video-post-live-only").innerText(),
			).toContain("낮음");
			// M3: a press on the row picks the video, whose card tells its observations when asked, and lets go again
			// the imported row's title wins over the publish record's ("Launch short") for the same post
			const open = launch.getByRole("button", { name: "Imported duplicate" });
			expect(await open.getAttribute("aria-pressed")).toBe("false");
			await open.click();
			expect(await open.getAttribute("aria-pressed")).toBe("true");
			await page.getByTestId("metrics-card-more").click();
			const detail = page.getByTestId("metrics-observations-post-r-pub");
			// the numbers stand first, each with its day after it
			expect(await detail.innerText()).toMatch(
				/관측 2회, 조회 800\(\d+\. \d+\.\)에서 1,200\(\d+\. \d+\.\)/,
			);
			expect(
				await detail.getByRole("img").getAttribute("aria-label"),
			).toContain("관측마다 조회수");
			// retention is read from retentionPercent
			expect(
				await page
					.getByTestId("metrics-value-post-r-pub-retentionPercent")
					.innerText(),
			).toContain("62.5");
			expect(
				await page.getByTestId("metrics-value-post-r-pub-comments").innerText(),
			).toContain("4");
			// a click on the row itself toggles too
			await launch.locator("td").nth(1).click();
			expect(await open.getAttribute("aria-pressed")).toBe("false");
			// 086372ee0: after horizontal scrolling, even the last column has visible, hit-testable content.
			for (const [width, height] of [
				[390, 700],
				[760, 600],
				[960, 700],
				[1280, 720],
				[1440, 900],
			] as const) {
				await page.setViewportSize({ width, height });
				const last = rows.first().getByRole("cell").last();
				const reach = () =>
					last.evaluate((el) => {
						el.scrollIntoView({ inline: "end", block: "center" });
						const r = el.getBoundingClientRect(),
							y = r.top + r.height / 2;
						const xs = [r.left + 2, r.right - 2];
						return (
							r.width > 4 &&
							r.left >= 0 &&
							r.right <= window.innerWidth + 1 &&
							xs.every((x) => el.contains(document.elementFromPoint(x, y)))
						);
					});
				// the button for the columns further right goes away once the table is at its end
				let reached = await reach();
				for (let i = 0; i < 20 && !reached; i++) {
					await Bun.sleep(50);
					reached = await reach();
				}
				expect(reached, `last metrics column at ${width}x${height}`).toBe(true);
				expect(await last.locator("svg, span").count()).toBeGreaterThan(0);
			}
			await page.setViewportSize({ width: 1280, height: 900 });
			await pickTone(page, "high");
			expect(await rows.count()).toBe(1);
			expect(await rows.first().innerText()).toContain("Imported duplicate");
			// all time holds eight rows: seven until 전체 is asked for, the button naming the videos
			await page.getByTestId("metrics-range-all").click();
			await page.getByTestId("metrics-filter-clear-tone").click();
			const more = page.getByTestId("metrics-more");
			expect(await more.innerText()).toBe("전체 5편 보기");
			expect(await rows.count()).toBe(7);
			await more.click();
			expect(await rows.count()).toBe(8);
			await more.click();
			expect(await rows.count()).toBe(7);
			// a missing number says why in words, never the raw code (the 21-day-old post read no likes)
			const month = table.getByTestId("metrics-video-post-r-month");
			await month.getByRole("button").click();
			await page.getByTestId("metrics-card-more").click();
			expect(
				await page.getByTestId("metrics-value-post-r-month-likes").innerText(),
			).toContain("권한 없음");
			expect(await page.locator("body").innerText()).not.toContain(
				"scope_missing",
			);
			// the calendar holds every counted video of a day as its picture, the title in its name (#2340); a press keeps the
			// day in the table or picks the video
			await page.getByRole("tab", { name: "최근 7일 게시 영상" }).click();
			await page.getByTestId("metrics-view-calendar").click();
			const live = page.getByRole("button", { name: /^Live only, / });
			expect(await live.isVisible()).toBe(true);
			expect(await live.getAttribute("title")).toBe(
				await live.getAttribute("aria-label"),
			);
			expect(
				await page.getByRole("button", { name: /^Imported private, / }).count(),
			).toBe(0);
			const busy = await page.evaluate((publishedAt) => {
				const date = new Date(publishedAt);
				return [
					date.getFullYear(),
					String(date.getMonth() + 1).padStart(2, "0"),
					String(date.getDate()).padStart(2, "0"),
				].join("-");
			}, AT);
			const date = page.getByTestId(`metrics-day-${busy}`);
			const tiles = date
				.locator("..")
				.locator('[data-testid^="metrics-tile-"]');
			expect(await tiles.count()).toBe(3);
			await date.focus();
			await page.keyboard.press("Tab");
			expect(
				await tiles.first().evaluate((el) => el === document.activeElement),
			).toBe(true);
			await page.keyboard.press("Enter");
			expect(await tiles.first().getAttribute("aria-pressed")).toBe("true");
			expect(await page.getByTestId("metrics-card").count()).toBe(1);
			await date.click();
			expect(await date.getAttribute("aria-pressed")).toBe("true");
			expect(await page.getByTestId("metrics-shown").innerText()).toBe(
				"영상 3편",
			);
			await page.setViewportSize({ width: 390, height: 900 });
			await page.locator("aside#ai-dock").waitFor({ state: "detached" });
			expect(await tiles.first().isVisible()).toBe(true);
			expect(
				await page
					.locator(".metrics-page")
					.evaluate((element) => element.scrollWidth <= element.clientWidth),
			).toBe(true);
			await page.setViewportSize({ width: 1280, height: 900 });
			await page.getByTestId("metrics-filter-clear-day").click();
			expect(await page.getByTestId("metrics-shown").innerText()).toBe(
				"영상 4편",
			);
			await pickChannel(page, "all");
			expect(await channelButton("all").getAttribute("aria-pressed")).toBe(
				"true",
			);
			expect(browser.errors).toEqual([]);
			await browser.shot("metrics-with-numbers.png");
		} finally {
			await browser.close();
			await daemon.stop();
		}
	},
);

// The seed of the sync test: one YouTube channel and one Instagram channel, both connected to the fake service's accounts,
// with no channel analysis yet (the first sync makes the file).
function seedSync(dir: string, vault: KeychainVault): void {
	const store = new PublishingStore(join(dir, "publishing"));
	store.saveChannel({
		id: "yt-sync",
		platform: "youtube",
		name: "Sync YouTube",
		account: { id: "UCfakechannel0001", title: "Fake channel" },
		createdAt: AT,
	});
	store.saveChannel({
		id: "ig-sync",
		platform: "instagram",
		name: "Sync Instagram",
		account: { id: "17841400000000001", title: "fake_ig" },
		createdAt: AT,
	});
	saveCredentials(vault, "yt-sync", {
		platform: "youtube",
		channelId: "UCfakechannel0001",
		refreshToken: CANARY.ytRefresh,
		app: "own",
	});
	saveCredentials(vault, "ig-sync", {
		platform: "instagram",
		channelId: "17841400000000001",
		pageId: "page1",
		pageToken: CANARY.igPage,
		app: "own",
	});
}

// covers(ui): publish-sync
describe("the 동기화 buttons of the 지표 page", () => {
	darwinBrowserTest(
		"the toolbar button reads every channel, Instagram within its request bound; a channel's own button reads that channel; each row says when and what",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "metrics-sync-ui."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const now = Date.now();
			const fake = startFakePlatforms();
			fake.catalog.ytVideos = [
				{
					id: "vidSyncUi0001",
					title: "Synced short",
					publishedAt: new Date(now - 86_400_000).toISOString(),
					privacy: "public",
					views: 4321,
					likes: 12,
					comments: 3,
					seconds: 30,
				},
			];
			fake.catalog.igMedia = [
				{
					id: "1790000000001",
					caption: "Synced reel",
					productType: "REELS",
					mediaType: "VIDEO",
					timestamp: new Date(now - 3_600_000).toISOString(),
					likes: 9,
					comments: 2,
				},
			];
			const seedDir = join(tmp, "seed");
			const vault = new KeychainVault({ FISHCUT_KEYCHAIN_SERVICE: SERVICE });
			seedSync(seedDir, vault);
			const graph = () => fake.log.filter((line) => line.includes("/graph/"));
			const daemon = await startDaemon({
				attach: false,
				cmd: `bash -c 'cp -R ${seedDir}/publishing {data}/ && exec bun apps/server/main.ts --socket {socket} --port {port} --data-dir {data}'`,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_KEYCHAIN_SERVICE: SERVICE,
					FISHCUT_API_FAKE_ONLY: "1",
					// the test presses the buttons; the daemon's own timer must not read the fake service meanwhile
					FISHCUT_CHANNEL_SYNC: "off",
					FISHCUT_API_BASE_YOUTUBE: fake.url,
					FISHCUT_API_BASE_INSTAGRAM: fake.url,
					FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
					FISHCUT_YOUTUBE_CLIENT_SECRET: CANARY.ytSecret,
					FISHCUT_INSTAGRAM_APP_ID: "123456789",
					FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
					FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
				},
			});
			const browser = await openBrowser({
				outDir: join(tmp, "shots"),
				viewport: { width: 1280, height: 900 },
			});
			const page = browser.page;
			try {
				await page.goto(await daemon.launchUrl());
				await page.goto(`${daemon.url}/#/metrics`);
				await page.getByTestId("channel-analysis").waitFor();
				const row = (id: string) => page.getByTestId(`metrics-sync-${id}`);
				/** Whether the channel's row comes after the numbers on the page (#2657). */
				const underNumbers = (id: string) =>
					row(id).evaluate((el) => {
						const numbers = document.querySelector(
							'[data-testid="metrics-summary"]',
						) as Element;
						return !!(
							numbers.compareDocumentPosition(el) &
							Node.DOCUMENT_POSITION_FOLLOWING
						);
					});
				// 전체 lists no channel while nothing went wrong; the toolbar says when the channels were last read (never)
				await page
					.getByTestId("metrics-sync-last")
					.getByText("아직 동기화하지 않음")
					.waitFor();
				expect(await row("yt-sync").count()).toBe(0);
				expect(await row("ig-sync").count()).toBe(0);
				// the toolbar's one button says Instagram's request bound, since an Instagram channel is connected
				expect(
					await page.getByTestId("metrics-sync-all").getAttribute("title"),
				).toContain(`최대 ${INSTAGRAM_SYNC_REQUESTS_MAX}번 묻습니다`);
				// a chosen channel has its own row: Instagram is told like the others (the test daemon's timer is off); its button
				// is the same word, and the request bound is a plain hint on it
				await pickChannel(page, "ig-sync");
				await row("ig-sync")
					.getByText(/아직 동기화하지 않음/)
					.waitFor();
				expect(await row("ig-sync").innerText()).toContain(
					"자동 동기화가 꺼져 있음",
				);
				expect(await row("ig-sync").innerText()).not.toContain("누를 때만");
				// nothing to act on or to wait for: the row stands under the page, the numbers first
				expect(await underNumbers("ig-sync")).toBe(true);
				const igButton = page.getByTestId("metrics-sync-button-ig-sync");
				expect((await igButton.innerText()).trim()).toBe("동기화");
				expect(await igButton.getAttribute("title")).toContain(
					`최대 ${INSTAGRAM_SYNC_REQUESTS_MAX}번 묻습니다`,
				);
				await pickChannel(page, "all");
				expect(await page.locator("body").innerText()).not.toContain(
					"Synced short",
				);

				// the toolbar button reads both channels: the fake sees Instagram's list, followers, the one reel's insights and
				// the account's (four read daily, four weekly)
				let metricsReads = 0;
				const curves: (string | null)[] = [];
				page.on("request", (request) => {
					const url = new URL(request.url());
					if (url.pathname !== "/api/publishing/metrics") return;
					metricsReads++;
					curves.push(url.searchParams.get("curves"));
				});
				await page.getByTestId("metrics-sync-all").click();
				const notice = page.getByTestId("metrics-sync-notice");
				await notice.waitFor();
				expect(await notice.innerText()).toContain(
					"2개 채널을 읽었습니다. 새 영상 2개",
				);
				expect(await notice.innerText()).not.toContain("누를 때만");
				await page
					.getByTestId("metrics-sync-last")
					.getByText(/마지막으로 읽음/)
					.waitFor();
				const firstRead =
					2 +
					INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL +
					INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS +
					// the comments of the one post that has any (#1771)
					1;
				expect(graph()).toHaveLength(firstRead);
				// the metrics were read again: both new videos are on the page, each chosen channel's row says what it read, and
				// nobody's token is anywhere
				await pickChannel(page, "yt-sync");
				await row("yt-sync")
					.getByText(/영상 1개, 새 영상 1개/)
					.waitFor();
				await page.getByText("Synced short").first().waitFor();
				await pickChannel(page, "ig-sync");
				await row("ig-sync")
					.getByText(/영상 1개, 새 영상 1개/)
					.waitFor();
				await page.getByText("Synced reel").first().waitFor();
				expect(await underNumbers("ig-sync")).toBe(true);
				// one press reads the metrics once, not once for the state it saw change and once more for the press
				expect(metricsReads).toBe(1);
				// the screen draws one curve a video and asks for no more (#2865)
				expect(curves).toEqual(["newest"]);
				const body = await page.locator("body").innerText();
				expect(body).not.toContain(CANARY.ytRefresh);
				expect(body).not.toContain(CANARY.igPage);
				// what a service did not give is words, never its code (a fake channel has no follower scope problem, so
				// the row has no error)
				expect(body).not.toContain("scope_missing");

				// the Instagram channel's own button reads that channel again: one list, one follower read, the reel's insights and
				// the comments; the account numbers keep their cadence (about a day, a week) and were read a minute ago
				// while it reads, the row does not move from under the pointer: it turns in its line and the focus stays on the
				// button, and no line appears above the numbers for it (#2657). The press is held so the read can be seen
				let release = () => {};
				let held = Promise.resolve();
				const hold = () => {
					held = new Promise<void>((resolve) => {
						release = resolve;
					});
				};
				await page.route("**/api/publishing/sync", async (route) => {
					if (route.request().method() === "POST") await held;
					await route.continue();
				});
				const focused = () =>
					page.evaluate(() =>
						document.activeElement?.getAttribute("data-testid"),
					);
				/** The press is over: the button takes another one. */
				const pressable = () =>
					page
						.locator(
							'[data-testid="metrics-sync-button-ig-sync"]:not([aria-disabled="true"])',
						)
						.waitFor();
				/** Presses the channel's button, looks at the page while it reads, and waits for the end of the press. */
				const pressAndWatch = async () => {
					hold();
					await igButton.scrollIntoViewIfNeeded();
					const at = await igButton.boundingBox();
					await igButton.click();
					await row("ig-sync")
						.getByText(/읽는 중/)
						.waitFor();
					expect(await underNumbers("ig-sync")).toBe(true);
					expect(
						await row("ig-sync").locator(".metrics-sync-text svg").count(),
					).toBe(1);
					expect(await page.getByTestId("metrics-sync-progress").count()).toBe(
						0,
					);
					expect(await focused()).toBe("metrics-sync-button-ig-sync");
					expect(await igButton.getAttribute("aria-disabled")).toBe("true");
					expect(await igButton.boundingBox()).toEqual(at);
					release();
					await pressable();
					await row("ig-sync")
						.getByText(/영상 1개, 새 영상 0개/)
						.waitFor();
					// nothing went wrong: the row is still where it was pressed, with the focus on its button
					expect(await focused()).toBe("metrics-sync-button-ig-sync");
					expect(await igButton.boundingBox()).toEqual(at);
				};
				// the toolbar's sentence is still above: the row's read neither replaces it nor takes it away
				const toolbars = await notice.innerText();
				await pressAndWatch();
				expect(await notice.innerText()).toBe(toolbars);
				// a screen with no such sentence: a full read of the channel makes none, its row says it
				await page.reload();
				await page.getByTestId("channel-analysis").waitFor();
				await pickChannel(page, "ig-sync");
				await row("ig-sync")
					.getByRole("status")
					.getByText(/영상 1개, 새 영상 0개/)
					.waitFor();
				await pressAndWatch();
				expect(await notice.count()).toBe(0);
				// a person's press asks the comments of the post that has any again (#1771), the timer once a day
				expect(graph()).toHaveLength(
					firstRead + 2 * (2 + INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL + 1),
				);
				// back on 전체, a channel that read without a problem has no row
				await pickChannel(page, "all");
				expect(await row("ig-sync").count()).toBe(0);
				expect(await row("yt-sync").count()).toBe(0);
				expect(browser.errors).toEqual([]);
				await browser.shot("metrics-sync.png");
			} finally {
				await browser.close();
				await daemon.stop();
				fake.stop();
			}
		},
	);
});
