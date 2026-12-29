// The series and breakdowns a sync reads beyond the lists (#1770), against the fake platform server: each report is its own
// request and fails alone, the tables go to the channel's own file (never to channel-analysis.json), the 30-day rule
// covers the YouTube ones, the cadence keeps the request counts fixed. No real service.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Channel,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_POST,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
	isDetailChannelBlock,
	MemoryVault,
	Publisher,
	saveCredentials,
	YOUTUBE_INSIGHTS_VIDEOS_PER_SYNC,
} from "../index.ts";
import {
	CANARY,
	type FakeServer,
	startFakePlatforms,
} from "./fake-platform-server.ts";

const dirs: string[] = [];
let fake: FakeServer;
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
afterEach(() => fake?.stop());

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const clock = { t: Date.now() };
const iso = (ms: number) => new Date(ms).toISOString();
const ago = (ms: number) => iso(clock.t - ms);

const YT_ACCOUNT = "UCfakechannel0001";
const IG_ACCOUNT = "17841400000000001";
const TT_ACCOUNT = "tt-open-1";

function setup(
	modes: Parameters<typeof startFakePlatforms>[0] = {},
	options: { fetch?: typeof fetch; at?: number } = {},
) {
	clock.t = options.at ?? Date.now();
	fake = startFakePlatforms(modes);
	const dir = mkdtempSync(join(tmpdir(), "fishcut-sync-"));
	dirs.push(dir);
	const vault = new MemoryVault();
	const env = {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_YOUTUBE: fake.url,
		FISHCUT_API_BASE_INSTAGRAM: fake.url,
		FISHCUT_API_BASE_TIKTOK: fake.url,
		FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
		FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
		FISHCUT_YOUTUBE_CLIENT_SECRET: CANARY.ytSecret,
		FISHCUT_INSTAGRAM_APP_ID: "123456789",
		FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
		FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
		FISHCUT_TIKTOK_CLIENT_KEY: "tt-key-1",
		FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
	} as NodeJS.ProcessEnv;
	const publisher = new Publisher({
		dir: join(dir, "publishing"),
		vault,
		env,
		now: () => clock.t,
		...(options.fetch ? { fetch: options.fetch } : {}),
	});
	const channel = (
		id: string,
		platform: Channel["platform"],
		connected = true,
	): Channel => {
		const c: Channel = {
			id,
			platform,
			name: `${platform} ${id}`,
			createdAt: ago(60 * DAY),
		};
		publisher.store.saveChannel(c);
		if (connected)
			saveCredentials(
				vault,
				id,
				platform === "youtube"
					? {
							platform,
							channelId: YT_ACCOUNT,
							refreshToken: CANARY.ytRefresh,
							app: "own",
						}
					: platform === "tiktok"
						? {
								platform,
								channelId: TT_ACCOUNT,
								refreshToken: CANARY.ttRefresh1,
								app: "own",
							}
						: {
								platform,
								channelId: IG_ACCOUNT,
								pageId: "page1",
								pageToken: CANARY.igPage,
								app: "own",
							},
			);
		return c;
	};
	return { dir, publisher, vault, channel, store: publisher.store };
}

const yt = (
	id: string,
	patch: Partial<FakeServer["catalog"]["ytVideos"][number]> = {},
): FakeServer["catalog"]["ytVideos"][number] => ({
	id,
	title: `Title ${id}`,
	publishedAt: ago(2 * DAY),
	privacy: "public",
	views: 1000,
	likes: 50,
	comments: 5,
	seconds: 45,
	report: { seconds: 20, percent: 55 },
	...patch,
});

function analysisOf(store: Publisher["store"], channelId: string) {
	return store
		.channelAnalysis()
		?.channels.find((c) => c.channelId === channelId);
}
const insightsFile = (dir: string, channelId: string) =>
	join(dir, "publishing", "channel-insights", `${channelId}.json`);
const asked = (prefix: string) =>
	fake.state.ytReports.filter((r) => r.startsWith(prefix));

describe("YouTube reports", () => {
	// eee2991e1: the public listing owns the counts, while Analytics supplies additional watch measurements.
	test("each sync keeps the listing counts when the Analytics report has a different view total", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		for (const generation of [0, 1]) {
			const catalog = [0, 1, 1856].map((base, i) =>
				yt(`vidCount0000${i}`, {
					views: base + generation,
					likes: i + generation,
					comments: 2 * i + generation,
				}),
			);
			fake.catalog.ytVideos = catalog;
			await publisher.syncChannel("yt-1", { manual: true });
			for (const [i, expected] of catalog.entries()) {
				const video = analysisOf(store, "yt-1")?.videos.find(
					(v) => v.videoId === expected.id,
				);
				const observation = video?.observations.find(
					(o) => o.fetchedAt === iso(clock.t),
				);
				// The fixture's top-videos rows report views 10, 20, 30 and watch minutes 13, 23, 33.
				expect(observation?.values).toMatchObject({
					// the report's own views stand beside the public count, never in its place
					reportedViews: 10 * (i + 1),
					views: expected.views,
					likes: expected.likes,
					comments: expected.comments,
					watchMinutes: 10 * (i + 1) + 3,
				});
			}
			clock.t += DAY;
		}
	});
	// 31281d908 (#1770): a missing traffic table cannot starve later videos, and each successful daily table keeps its own refresh time.
	test.each([14, 15, 16, 33])(
		"successive automatic batches cover %i videos despite one unavailable table",
		async (n) => {
			const { publisher, store, channel } = setup({
				ytReportFail: { insightTrafficSourceType: "bad_request" },
			});
			const ch = channel("yt-fair", "youtube");
			const start = clock.t;
			const ids = Array.from(
				{ length: n },
				(_, i) => `video${String(i).padStart(6, "0")}`,
			);
			fake.catalog.ytVideos = ids.map((id, i) =>
				yt(id, { publishedAt: ago((i + 1) * HOUR) }),
			);
			const cap = YOUTUBE_INSIGHTS_VIDEOS_PER_SYNC;
			for (let used = 0; used < n; used += cap) {
				const count = Math.min(cap, n - used);
				fake.state.ytReports.length = 0;
				await publisher.syncChannel(ch.id, { manual: false });
				expect(asked("more day")).toHaveLength(count);
				const read = store.channelInsights(ch.id)?.videos ?? {};
				expect(
					Object.keys(read)
						.filter((id) => read[id]?.daily !== undefined)
						.sort(),
				).toEqual(ids.slice(0, used + count).sort());
				expect(
					ids.slice(used, used + count).map((id) => read[id]?.daily?.readAt),
				).toEqual(Array(count).fill(iso(clock.t)));
				clock.t += HOUR;
			}
			// Recent public videos are eligible again after 20 hours (the daily scheduler's allowance).
			clock.t = start + 20 * HOUR - 1;
			fake.state.ytReports.length = 0;
			await publisher.syncChannel(ch.id, { manual: false });
			expect(asked("more day")).toHaveLength(0);
			clock.t = start + 20 * HOUR;
			await publisher.syncChannel(ch.id, { manual: false });
			expect(asked("more day")).toHaveLength(Math.min(n, cap));
		},
	);
	test("the daily numbers, traffic sources and breakdowns go to the channel's own file; the analysis file keeps the list and the latest numbers", async () => {
		const { dir, publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne0000001"), yt("vidTwo0000002")];
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		const file = store.channelInsights("yt-1");
		expect(file).toMatchObject({
			version: 1,
			channelId: "yt-1",
			platform: "youtube",
		});
		// one video: its days and its sources, from the request that named it
		const one = file?.videos.vidOne0000001;
		expect(one?.daily?.columns).toEqual([
			"day",
			"views",
			"engagedViews",
			"likes",
			"comments",
			"shares",
			"estimatedMinutesWatched",
			"subscribersGained",
			"subscribersLost",
		]);
		expect(one?.daily?.rows).toHaveLength(3);
		expect(one?.daily?.rows[0]?.[0]).toBe("2026-11-20");
		expect(one?.daily?.readAt).toBe(new Date(clock.t).toISOString());
		expect(one?.traffic?.columns).toEqual([
			"insightTrafficSourceType",
			"views",
			"engagedViews",
			"estimatedMinutesWatched",
		]);
		expect(one?.traffic?.rows.map((x) => x[0])).toEqual([
			"SHORTS",
			"YT_SEARCH",
		]);
		// the channel as a whole
		expect(
			Object.keys(file?.channel ?? {})
				.filter((k) => !isDetailChannelBlock(k))
				.sort(),
		).toEqual([
			"countries",
			"demographics",
			"subscribed",
			"traffic",
			"videos_subscribed",
		]);
		expect(file?.channel.countries?.rows.map((x) => x[0])).toEqual([
			"US",
			"KR",
		]);
		expect(file?.channel.demographics?.rows).toHaveLength(4);
		expect(file?.channel.videos_subscribed?.columns).toEqual([
			"video",
			"subscribedStatus",
			"views",
			"engagedViews",
		]);
		expect(
			file?.channel.videos_subscribed?.rows.map((x) => `${x[0]} ${x[1]}`),
		).toEqual([
			"vidOne0000001 SUBSCRIBED",
			"vidTwo0000002 SUBSCRIBED",
			"vidOne0000001 UNSUBSCRIBED",
			"vidTwo0000002 UNSUBSCRIBED",
		]);
		// the latest numbers are in the analysis, in the observation the sync already wrote, and the content type is on the row
		const row = store
			.channelAnalysis()
			?.channels.find((c) => c.channelId === "yt-1");
		const video = row?.videos.find((v) => v.videoId === "vidOne0000001");
		expect(video?.creatorContentType).toBe("SHORTS");
		expect(video?.observations[0]?.values).toMatchObject({
			views: 1000,
			engagedViews: expect.any(Number),
			shares: expect.any(Number),
			watchMinutes: expect.any(Number),
			subscribersGained: expect.any(Number),
			subscribersLost: expect.any(Number),
		});
		// and none of the tables is in the analysis file
		const analysisText = readFileSync(
			join(dir, "publishing", "channel-analysis.json"),
			"utf8",
		);
		expect(analysisText).not.toContain("insightTrafficSourceType");
		expect(analysisText).not.toContain("age18-24");
		expect(existsSync(insightsFile(dir, "yt-1"))).toBe(true);
	});

	test("a report the service refuses is one error and ends that report only; every other report is read", async () => {
		const { publisher, store, channel } = setup({
			ytReportFail: { day: "bad_request" },
		});
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [
			yt("vidOne0000001"),
			yt("vidTwo0000002"),
			yt("vidThree00003"),
		];
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r.status).toBe("partial");
		// one error for the three videos, not three
		expect(r.errors).toMatchObject([
			{ scope: "video_daily", reason: "bad_request" },
		]);
		expect(asked("more day")).toHaveLength(1);
		const file = store.channelInsights("yt-1");
		expect(file?.videos.vidOne0000001?.daily).toBeUndefined();
		// the others: traffic of all three, the channel's breakdowns, the curve's other columns
		expect(Object.keys(file?.videos ?? {})).toHaveLength(3);
		expect(file?.videos.vidTwo0000002?.traffic).toBeDefined();
		expect(file?.channel.countries).toBeDefined();
		expect(asked("detail ")).toHaveLength(3);
		// the stored list says the error as the analysis does for any other
		expect(store.channelAnalysis()?.channels[0]?.errors).toEqual(r.errors);
	});

	test("too many calls end every report at once, with one error; the data the sync already had stays", async () => {
		const { publisher, store, channel } = setup({
			ytReportFail: { country: "rate_limited" },
		});
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne0000001")];
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r.errors).toMatchObject([
			{ scope: "channel_countries", reason: "rate_limited" },
		]);
		// the breakdowns after it and the videos' reports were not asked
		expect(asked("more ageGroup")).toHaveLength(0);
		expect(asked("more day")).toHaveLength(0);
		expect(store.channelInsights("yt-1")?.channel.traffic).toBeDefined();
		expect(store.channelAnalysis()?.channels[0]?.videos).toHaveLength(1);
	});

	test("an account whose first report is refused gets that one error and none of the new reports are asked", async () => {
		const { publisher, store, channel } = setup({
			ytAnalytics: "scope_missing",
		});
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne0000001")];
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r.errors).toEqual([{ scope: "analytics", reason: "scope_missing" }]);
		// none of #1770's tables (the blocks of #1771's reads are in the same file)
		expect(
			Object.keys(store.channelInsights("yt-1")?.channel ?? {}).filter(
				(k) => !isDetailChannelBlock(k),
			),
		).toEqual([]);
		expect(fake.state.ytReports).toHaveLength(0);
	});

	test("cadence: a timer sync a few hours later reads only the video totals again, a day later reads the blocks again; a person's press always reads", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne0000001")];
		// the totals (latest numbers of every video) are read on every sync; the blocks follow the cadence
		const blocks = () =>
			asked("more").filter(
				(r) => !r.startsWith("more video,creatorContentType"),
			);
		await publisher.syncChannel("yt-1", { manual: false });
		const first = blocks().length;
		expect(first).toBeGreaterThan(0);
		fake.state.ytReports.length = 0;
		clock.t += 6 * HOUR;
		await publisher.syncChannel("yt-1", { manual: false });
		expect(blocks()).toHaveLength(0);
		expect(asked("more video,creatorContentType")).toHaveLength(1);
		clock.t += 15 * HOUR;
		fake.state.ytReports.length = 0;
		await publisher.syncChannel("yt-1", { manual: false });
		expect(blocks().length).toBe(first);
		fake.state.ytReports.length = 0;
		await publisher.syncChannel("yt-1", { manual: true });
		expect(blocks().length).toBe(first);
		expect(
			store.channelInsights("yt-1")?.videos.vidOne0000001?.daily?.readAt,
		).toBe(new Date(clock.t).toISOString());
	});

	test("at most the per-sync number of videos are read, the next sync takes the ones that were not", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		const n = YOUTUBE_INSIGHTS_VIDEOS_PER_SYNC + 5;
		fake.catalog.ytVideos = Array.from({ length: n }, (_, i) =>
			yt(`vidMany${String(i).padStart(5, "0")}`, {
				publishedAt: ago((i + 1) * HOUR),
			}),
		);
		await publisher.syncChannel("yt-1", { manual: false });
		expect(asked("more day")).toHaveLength(YOUTUBE_INSIGHTS_VIDEOS_PER_SYNC);
		expect(asked("more insightTrafficSourceType video==")).toHaveLength(
			YOUTUBE_INSIGHTS_VIDEOS_PER_SYNC,
		);
		fake.state.ytReports.length = 0;
		clock.t += 6 * HOUR;
		await publisher.syncChannel("yt-1", { manual: false });
		// the five that have none, and nothing that was read six hours ago
		expect(asked("more day")).toHaveLength(5);
		expect(
			Object.keys(store.channelInsights("yt-1")?.videos ?? {}).length,
		).toBe(n);
	});

	test("a report that always fails for the videos does not keep the same fifteen in front: a video counts as read when one of its tables was", async () => {
		const { publisher, store, channel } = setup({
			ytReportFail: { insightTrafficSourceType: "bad_request" },
		});
		channel("yt-1", "youtube");
		const n = YOUTUBE_INSIGHTS_VIDEOS_PER_SYNC + 5;
		fake.catalog.ytVideos = Array.from({ length: n }, (_, i) =>
			yt(`vidFail${String(i).padStart(5, "0")}`, {
				publishedAt: ago((i + 1) * HOUR),
			}),
		);
		await publisher.syncChannel("yt-1", { manual: false });
		// the traffic report (per video) is refused at once; the daily numbers of fifteen videos came
		expect(asked("more day")).toHaveLength(YOUTUBE_INSIGHTS_VIDEOS_PER_SYNC);
		fake.state.ytReports.length = 0;
		clock.t += 6 * HOUR;
		await publisher.syncChannel("yt-1", { manual: false });
		// the five with no table at all come next, not the fifteen again
		expect(asked("more day")).toHaveLength(5);
		expect(
			Object.keys(store.channelInsights("yt-1")?.videos ?? {}).length,
		).toBe(n);
	});

	test("the content type of a video stays when this sync's totals report did not cover it", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne0000001")];
		await publisher.syncChannel("yt-1", { manual: true });
		const type = () =>
			analysisOf(store, "yt-1")?.videos.find(
				(v) => v.videoId === "vidOne0000001",
			)?.creatorContentType;
		expect(type()).toBe("SHORTS");
		// the totals report fails in the next sync: the list answers again (the video is rewritten from it) and the stored
		// content type, which only that report gives, is not lost with it
		fake.modes.ytReportFail = { "video,creatorContentType": "bad_request" };
		clock.t += 6 * HOUR;
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r.errors).toContainEqual(
			expect.objectContaining({
				scope: "video_totals",
				reason: "bad_request",
			}),
		);
		expect(type()).toBe("SHORTS");
	});

	test("an unsupported totals query falls back once and keeps both numeric totals and the previously observed content type", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne0000001")];
		await publisher.syncChannel("yt-1", { manual: true });
		fake.state.ytReports.length = 0;
		fake.modes.ytReportFail = {
			"video,creatorContentType": "unsupported_query",
		};
		clock.t += 6 * HOUR;
		const result = await publisher.syncChannel("yt-1", { manual: true });
		expect(result.errors?.some((e) => e.scope === "video_totals")).toBe(false);
		expect(fake.state.ytReports.filter((r) => r === "more video")).toHaveLength(
			1,
		);
		const row = analysisOf(store, "yt-1")?.videos[0];
		expect(row?.creatorContentType).toBe("SHORTS");
		expect(row?.observations.at(-1)?.values).toMatchObject({
			engagedViews: expect.any(Number),
			shares: expect.any(Number),
		});
	});

	test.each([
		["bad_request", "bad_request"],
		["quota", "rate_limited"],
		["scope_missing", "scope_missing"],
		["rate_limited", "rate_limited"],
	] as const)(
		"totals %s preserves its reason without fallback",
		async (failure, reason) => {
			const { publisher, channel } = setup();
			channel("yt-1", "youtube");
			fake.catalog.ytVideos = [yt("vidOne0000001")];
			fake.modes.ytReportFail = { "video,creatorContentType": failure };
			expect(
				(await publisher.syncChannel("yt-1", { manual: true })).errors,
			).toContainEqual(
				expect.objectContaining({ scope: "video_totals", reason }),
			);
			expect(
				fake.state.ytReports.filter((r) => r === "more video"),
			).toHaveLength(0);
		},
	);

	test("a quota refusal of the video-only fallback stops the totals report and retains base observations", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne0000001")];
		fake.modes.ytReportFail = {
			"video,creatorContentType": "unsupported_query",
			video: "quota",
		};
		const result = await publisher.syncChannel("yt-1", { manual: true });
		expect(
			result.errors?.filter((e) => e.scope === "video_totals"),
		).toMatchObject([{ scope: "video_totals", reason: "rate_limited" }]);
		expect(fake.state.ytReports.filter((r) => r === "more video")).toHaveLength(
			1,
		);
		expect(
			analysisOf(store, "yt-1")?.videos[0]?.observations[0]?.values.views,
		).toBe(1000);
	});

	test("a video past the window or not public is not read", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [
			yt("vidOld0000001", { publishedAt: ago(120 * DAY) }),
			yt("vidPriv000001", { privacy: "private" }),
			yt("vidGood000001"),
		];
		await publisher.syncChannel("yt-1", { manual: true });
		const videos = store.channelInsights("yt-1")?.videos ?? {};
		// the old one has the curve's other columns (its retention curve is read as before) and no daily numbers
		expect(Object.keys(videos).sort()).toEqual([
			"vidGood000001",
			"vidOld0000001",
		]);
		expect(videos.vidGood000001?.daily).toBeDefined();
		expect(videos.vidOld0000001?.daily).toBeUndefined();
		expect(videos.vidOld0000001?.traffic).toBeUndefined();
		expect(videos.vidPriv000001).toBeUndefined();
	});
});

describe("the 30-day rule and the file's life", () => {
	test("a block read more than 30 days ago is deleted, with the video that has no block left and the file that is empty; a fresh one stays", async () => {
		const { dir, publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne0000001")];
		await publisher.syncChannel("yt-1", { manual: true });
		const at = clock.t;
		// 29 days later the blocks are still there
		store.expireYouTubeData(at + 29 * DAY);
		expect(
			store.channelInsights("yt-1")?.videos.vidOne0000001?.daily,
		).toBeDefined();
		// a block read again at day 29 stays at day 40, the others go
		store.updateChannelInsights("yt-1", (cur) => {
			const base = cur as NonNullable<typeof cur>;
			const daily = base.videos.vidOne0000001?.daily as NonNullable<
				(typeof base.videos)[string]["daily"]
			>;
			return {
				...base,
				videos: {
					vidOne0000001: {
						...base.videos.vidOne0000001,
						daily: { ...daily, readAt: new Date(at + 29 * DAY).toISOString() },
					},
				},
			};
		});
		store.expireYouTubeData(at + 40 * DAY);
		const kept = store.channelInsights("yt-1");
		expect(Object.keys(kept?.videos.vidOne0000001 ?? {})).toEqual(["daily"]);
		expect(kept?.channel).toEqual({});
		// 61 days after the first read the last block is 32 days old: the file is gone
		store.expireYouTubeData(at + 62 * DAY);
		expect(existsSync(insightsFile(dir, "yt-1"))).toBe(false);
	});

	test("a disconnect deletes the file with the rest of the channel's data", async () => {
		const { dir, publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne0000001")];
		await publisher.syncChannel("yt-1", { manual: true });
		expect(existsSync(insightsFile(dir, "yt-1"))).toBe(true);
		store.removeChannelData("yt-1");
		expect(existsSync(insightsFile(dir, "yt-1"))).toBe(false);
	});

	test("the file of a YouTube channel the state no longer has is deleted by the rule; another platform's file is not", async () => {
		const { dir, store } = setup();
		const write = (id: string, platform: "youtube" | "instagram") =>
			store.updateChannelInsights(id, () => ({
				version: 1,
				channelId: id,
				platform,
				channel: {
					x: {
						readAt: new Date(clock.t).toISOString(),
						columns: ["a"],
						rows: [],
					},
				},
				videos: {},
			}));
		store.saveChannel({
			id: "yt-9",
			platform: "youtube",
			name: "gone",
			createdAt: ago(DAY),
		});
		store.saveChannel({
			id: "ig-9",
			platform: "instagram",
			name: "gone",
			createdAt: ago(DAY),
		});
		expect(write("yt-9", "youtube")).toBe(true);
		expect(write("ig-9", "instagram")).toBe(true);
		store.removeChannel?.("yt-9");
		store.removeChannel?.("ig-9");
		store.expireYouTubeData(clock.t);
		expect(existsSync(insightsFile(dir, "yt-9"))).toBe(false);
		expect(existsSync(insightsFile(dir, "ig-9"))).toBe(true);
	});

	test("nothing is written for a channel that is not in the state, and a file that cannot be read does not stop a sync", async () => {
		const { dir, publisher, store, channel } = setup();
		expect(store.updateChannelInsights("nope", (c) => c as never)).toBe(false);
		expect(store.channelInsights("../etc")).toBeUndefined();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne0000001")];
		await publisher.syncChannel("yt-1", { manual: true });
		writeFileSync(insightsFile(dir, "yt-1"), "{ not json");
		const r = await publisher.syncChannel("yt-1", { manual: true });
		// the list and the numbers were read and merged; the file could not take the tables
		expect(r.listed).toBe(1);
		expect(r.errors).toEqual([
			{ scope: "insights_file", reason: "storage_unavailable" },
		]);
		expect(store.channelAnalysis()?.channels[0]?.videos).toHaveLength(1);
		// the status says it too: the error is in the stored `errors`, not only in this answer
		expect(analysisOf(store, "yt-1")?.errors).toEqual([
			{ scope: "insights_file", reason: "storage_unavailable" },
		]);
		// and the next syncs do not send every report again for a file that cannot take them: only the numbers that go
		// into the observations are asked (the totals report), not the tables
		fake.state.ytReports.length = 0;
		clock.t += 6 * HOUR;
		const again = await publisher.syncChannel("yt-1", { manual: true });
		expect(again.errors).toEqual([
			{ scope: "insights_file", reason: "storage_unavailable" },
		]);
		expect(asked("more video,creatorContentType")).toHaveLength(1);
		const tableReports = fake.state.ytReports.filter(
			(r) =>
				(r.startsWith("more ") &&
					!r.startsWith("more video,creatorContentType")) ||
				r.startsWith("detail"),
		);
		expect(tableReports).toEqual([]);
		expect(readFileSync(insightsFile(dir, "yt-1"), "utf8")).toBe("{ not json");
		// the file is repaired by removing it: the next sync fills it again
		rmSync(insightsFile(dir, "yt-1"));
		await publisher.syncChannel("yt-1", { manual: true });
		expect(store.channelInsights("yt-1")?.channel.traffic).toBeDefined();
		expect(analysisOf(store, "yt-1")?.errors).toEqual([]);
	});
});

describe("Instagram insights", () => {
	const igMedia = (
		i: number,
		over: Partial<FakeServer["catalog"]["igMedia"][number]> = {},
	): FakeServer["catalog"]["igMedia"][number] => ({
		id: `1790000${String(i).padStart(5, "0")}`,
		caption: `Post ${i}`,
		productType: "REELS",
		mediaType: "VIDEO",
		timestamp: ago(DAY * (i + 1)),
		likes: 20 + i,
		comments: i,
		...over,
	});

	test("the account numbers are kept in the channel's file as readings: reach by follower type, follows and unfollows, link taps, accounts engaged, and the follower demographics", async () => {
		const { dir, publisher, store, channel } = setup();
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		const file = store.channelInsights("ig-1");
		expect(file).toMatchObject({ platform: "instagram" });
		expect(
			Object.keys(file?.channel ?? {})
				.filter((k) => !isDetailChannelBlock(k))
				.sort(),
		).toEqual([
			"accounts_engaged",
			"follower_demographics_age",
			"follower_demographics_city",
			"follower_demographics_country",
			"follower_demographics_gender",
			"follows_and_unfollows",
			"profile_links_taps",
			"reach_follow_type",
		]);
		const reach = file?.channel.reach_follow_type;
		expect(reach?.columns).toEqual(["since", "until", "follow_type", "value"]);
		expect(reach?.rows.map((x) => x[2])).toEqual(["FOLLOWER", "NON_FOLLOWER"]);
		// the first reading covers the last seven days and ends now
		expect(
			Date.parse(String(reach?.rows[0]?.[1])) -
				Date.parse(String(reach?.rows[0]?.[0])),
		).toBe(7 * DAY);
		expect(file?.channel.accounts_engaged?.columns).toEqual([
			"since",
			"until",
			"value",
		]);
		expect(file?.channel.accounts_engaged?.rows).toHaveLength(1);
		expect(file?.channel.follower_demographics_country?.columns).toEqual([
			"timeframe",
			"country",
			"value",
		]);
		expect(file?.channel.follower_demographics_country?.rows[0]).toEqual([
			"THIS_MONTH",
			"KR",
			100,
		]);
		// none of it is in the analysis file
		expect(
			readFileSync(join(dir, "publishing", "channel-analysis.json"), "utf8"),
		).not.toContain("NON_FOLLOWER");
		// Instagram's file is not under the 30-day rule
		store.expireYouTubeData(clock.t + 90 * DAY);
		expect(
			store.channelInsights("ig-1")?.channel.reach_follow_type,
		).toBeDefined();
	});

	// 345ee51f5 (#1770): repeated syncs of an unreadable table preserve its bytes and skip the account table requests.
	test("truncated account tables stay recoverable over manual and automatic syncs", async () => {
		const { dir, publisher, store, channel } = setup();
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		await publisher.syncChannel("ig-1", { manual: true });
		const path = insightsFile(dir, "ig-1");
		const original = readFileSync(path, "utf8");
		for (const length of [1, 10, Math.floor(original.length / 2)]) {
			const truncated = original.slice(0, length);
			writeFileSync(path, truncated);
			for (const manual of [true, false]) {
				fake.state.igAccountAsked.length = 0;
				clock.t += DAY;
				const r = await publisher.syncChannel("ig-1", { manual });
				expect(r.errors).toContainEqual({
					scope: "insights_file",
					reason: "storage_unavailable",
				});
				expect(analysisOf(store, "ig-1")?.errors).toEqual(r.errors);
				expect(readFileSync(path, "utf8")).toBe(truncated);
				expect(fake.state.igAccountAsked).toHaveLength(0);
			}
		}
	});
	test("an account file that cannot be read: the account insights are not asked and the error is stored", async () => {
		const { dir, publisher, store, channel } = setup();
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		await publisher.syncChannel("ig-1", { manual: true });
		expect(fake.state.igAccountAsked).toHaveLength(8);
		writeFileSync(insightsFile(dir, "ig-1"), "{ not json");
		fake.state.igAccountAsked.length = 0;
		clock.t += 6 * HOUR;
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r.errors).toEqual([
			{ scope: "insights_file", reason: "storage_unavailable" },
		]);
		expect(fake.state.igAccountAsked).toHaveLength(0);
		expect(analysisOf(store, "ig-1")?.errors).toEqual([
			{ scope: "insights_file", reason: "storage_unavailable" },
		]);
		// the list and the post numbers are still read
		expect(analysisOf(store, "ig-1")?.videos).toHaveLength(1);
	});

	// a fixed mid-day time: whole closed days are counted from the start of the UTC day
	const NOON = Date.parse("2026-11-24T09:00:00.000Z");

	// 31281d908 (#1770): manual and scheduled reads share one clock, including empty answers and long gaps across UTC calendar boundaries.
	test.each(
		[
			Date.UTC(2024, 1, 28, 23),
			Date.UTC(2026, 11, 31, 0),
			Date.UTC(2027, 0, 31, 12),
		].flatMap((start) => [false, true].map((empty) => ({ start, empty }))),
	)(
		"account reports keep closed UTC days and request cadence (start $start, empty $empty)",
		async ({ start, empty }) => {
			const { publisher, store, channel } = setup(
				{ igAccountEmpty: empty },
				{ at: start },
			);
			channel("ig-window", "instagram");
			const firstMidnight = Math.floor(start / DAY) * DAY;
			let previousEnd: number | undefined;
			for (const [elapsedDays, manual] of [
				[0, true],
				[2, false],
				[40, true],
			] as const) {
				clock.t = start + elapsedDays * DAY;
				fake.state.igAccountAsked.length = 0;
				await publisher.syncChannel("ig-window", { manual });
				const until = firstMidnight + elapsedDays * DAY;
				const since = Math.max(
					previousEnd ?? until - 7 * DAY,
					until - 30 * DAY,
				);
				const askedWindows = fake.state.igAccountAsked.filter((entry) =>
					entry.startsWith("accounts_engaged "),
				);
				expect(askedWindows).toHaveLength(1);
				expect(askedWindows[0]?.split(" ").slice(2)).toEqual([
					String(since / 1000),
					String(until / 1000),
				]);
				const block =
					store.channelInsights("ig-window")?.channel.accounts_engaged;
				expect(block?.readAt).toBe(iso(clock.t));
				expect(block?.until).toBe(empty ? undefined : iso(until));
				if (!empty) previousEnd = until;
				clock.t += 20 * HOUR - 1;
				fake.state.igAccountAsked.length = 0;
				await publisher.syncChannel("ig-window", { manual: !manual });
				expect(fake.state.igAccountAsked).toEqual([]);
			}
		},
	);

	test("a window covers whole closed days: the first reading is the seven days before today, the next starts where it ended, and none is asked before a day has closed", async () => {
		const { publisher, store, channel } = setup({}, { at: NOON });
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		await publisher.syncChannel("ig-1", { manual: false });
		const today = Date.parse("2026-11-24T00:00:00.000Z");
		const first = store.channelInsights("ig-1")?.channel.accounts_engaged;
		expect(first?.since).toBe(iso(today - 7 * DAY));
		expect(first?.until).toBe(iso(today));
		expect(first?.rows).toEqual([[iso(today - 7 * DAY), iso(today), 42]]);
		expect(fake.state.igAccountAsked).toHaveLength(8);
		// 21 hours later it is the next UTC day, one day has closed: one day is asked for, from where the last reading ended
		fake.state.igAccountAsked.length = 0;
		clock.t = NOON + 21 * HOUR;
		await publisher.syncChannel("ig-1", { manual: false });
		expect(fake.state.igAccountAsked).toHaveLength(4);
		const since = fake.state.igAccountAsked.map((q) => Number(q.split(" ")[2]));
		expect(new Set(since)).toEqual(new Set([today / 1000]));
		const engaged = store.channelInsights("ig-1")?.channel.accounts_engaged;
		expect(engaged?.rows.map((r) => [r[0], r[1]])).toEqual([
			[iso(today - 7 * DAY), iso(today)],
			[iso(today), iso(today + DAY)],
		]);
		// the audience is read again after a week
		clock.t = NOON + 8 * DAY;
		fake.state.igAccountAsked.length = 0;
		await publisher.syncChannel("ig-1", { manual: false });
		expect(fake.state.igAccountAsked).toHaveLength(8);
	});

	test("a person's press keeps the cadence of the account insights: the same hour asks nothing, and a day that has not closed is not asked", async () => {
		const { publisher, channel } = setup({}, { at: NOON });
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		await publisher.syncChannel("ig-1", { manual: true });
		expect(fake.state.igAccountAsked).toHaveLength(8);
		fake.state.igAccountAsked.length = 0;
		await publisher.syncChannel("ig-1", { manual: true });
		expect(fake.state.igAccountAsked).toHaveLength(0);
		// a day later in the same UTC day's hours: still no whole day to read
		clock.t = NOON + 20 * HOUR - 1;
		await publisher.syncChannel("ig-1", { manual: true });
		expect(fake.state.igAccountAsked).toHaveLength(0);
		// the next UTC day: the windows are due again, the audience is not
		clock.t = NOON + 21 * HOUR;
		await publisher.syncChannel("ig-1", { manual: true });
		expect(fake.state.igAccountAsked).toHaveLength(4);
	});

	test("an account group that answers with no rows is recorded as read, so it is not asked on every sync", async () => {
		const { publisher, store, channel } = setup(
			{ igAccountEmpty: true },
			{ at: NOON },
		);
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		await publisher.syncChannel("ig-1", { manual: false });
		const file = store.channelInsights("ig-1");
		// every group has its read time: none is "never read"
		for (const id of [
			"reach_follow_type",
			"follows_and_unfollows",
			"profile_links_taps",
			"accounts_engaged",
			"follower_demographics_age",
		])
			expect(file?.channel[id]?.readAt).toBe(iso(NOON));
		expect(file?.channel.accounts_engaged?.rows).toEqual([]);
		// no window is recorded for a reading that brought nothing: the next one starts as the first did
		expect(file?.channel.accounts_engaged?.until).toBeUndefined();
		expect(fake.state.igAccountAsked).toHaveLength(8);
		fake.state.igAccountAsked.length = 0;
		clock.t = NOON + 6 * HOUR;
		await publisher.syncChannel("ig-1", { manual: false });
		expect(fake.state.igAccountAsked).toHaveLength(0);
	});

	test("an account insight Instagram refuses is one error and ends that group only; each demographics breakdown is a group of its own", async () => {
		const { publisher, store, channel } = setup({
			igAccountFail: ["follows_and_unfollows", "follower_demographics:city"],
		});
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r.status).toBe("partial");
		// a city that fails does not take the age, the country and the gender with it
		expect(r.errors).toMatchObject([
			{ scope: "account_follows", reason: "refused" },
			{ scope: "account_demographics_city", reason: "refused" },
		]);
		expect(
			fake.state.igAccountAsked.filter((q) =>
				q.startsWith("follower_demographics"),
			),
		).toHaveLength(4);
		const file = store.channelInsights("ig-1");
		expect(file?.channel.reach_follow_type).toBeDefined();
		expect(file?.channel.profile_links_taps).toBeDefined();
		expect(file?.channel.follows_and_unfollows).toBeUndefined();
		expect(file?.channel.follower_demographics_city).toBeUndefined();
		for (const part of ["age", "country", "gender"])
			expect(file?.channel[`follower_demographics_${part}`]).toBeDefined();
	});

	// 31281d908 (#1770): any subset of unavailable demographic breakdowns leaves the other groups readable.
	test.each(Array.from({ length: 16 }, (_, i) => i))(
		"demographic report refusal mask %i",
		async (mask) => {
			const kinds = ["age", "city", "country", "gender"];
			const refused = kinds.filter((_, i) => mask & (1 << i));
			const { publisher, store, channel } = setup({
				igAccountFail: refused.map((kind) => `follower_demographics:${kind}`),
			});
			channel("ig-1", "instagram");
			const r = await publisher.syncChannel("ig-1", { manual: true });
			expect(r.errors.map((e) => e.scope).sort()).toEqual(
				refused.map((kind) => `account_demographics_${kind}`).sort(),
			);
			const file = store.channelInsights("ig-1");
			for (const kind of kinds)
				expect(
					file?.channel[`follower_demographics_${kind}`] !== undefined,
					kind,
				).toBe(!refused.includes(kind));
		},
	);

	test("a metric refused for the whole demographics asks each breakdown once and says it once each", async () => {
		const { publisher, channel } = setup({
			igAccountFail: ["follower_demographics"],
		});
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r.errors.map((e) => e.scope)).toEqual([
			"account_demographics_age",
			"account_demographics_city",
			"account_demographics_country",
			"account_demographics_gender",
		]);
		expect(
			fake.state.igAccountAsked.filter((q) =>
				q.startsWith("follower_demographics"),
			),
		).toHaveLength(4);
	});

	test("a permission or rate refusal of an account insight ends all the account insights, and the reels' numbers are as before", async () => {
		const { publisher, store, channel } = setup({
			igAccountFail: "permission",
		});
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r.errors).toMatchObject([
			{ scope: "account_reach", reason: "scope_missing" },
		]);
		expect(fake.state.igAccountAsked).toHaveLength(1);
		expect(store.channelInsights("ig-1")).toBeUndefined();
		expect(
			analysisOf(store, "ig-1")?.videos[0]?.observations[0]?.values.reach,
		).toBe(700);
	});

	test("a group of a post's insights that Instagram refuses fails alone: the views and reach, the watch time and the other groups still come", async () => {
		const { publisher, store, channel } = setup({
			igMetricFail: ["reels_skip_rate"],
		});
		channel("ig-1", "instagram");
		fake.catalog.igMedia = Array.from({ length: 5 }, (_, i) => igMedia(i));
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r.errors).toMatchObject([
			{ scope: "insights_skip_rate", reason: "not_available" },
		]);
		// asked on two posts without an answer, then over for this sync: not once per post
		expect(
			fake.state.igMetricsAsked.filter((m) => m === "reels_skip_rate"),
		).toHaveLength(2);
		const row = analysisOf(store, "ig-1");
		for (const v of row?.videos ?? []) {
			expect(v.observations[0]?.values).toMatchObject({
				views: 900,
				reach: 700,
				avgWatchSeconds: 7.5,
				watchTotalSeconds: 120,
				totalInteractions: 99,
			});
			expect(v.observations[0]?.values).not.toHaveProperty("skipRate");
			// the refused group is not a gap of the post's numbers
			expect(v.observations[0]?.gaps).toEqual([]);
		}
	});

	test("posts that never had insights are filled a few at a time, a feed post with its own groups; a post is asked once", async () => {
		const { publisher, store, channel } = setup();
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [
			...Array.from({ length: 10 }, (_, i) => igMedia(i)),
			igMedia(20, {
				productType: "FEED",
				mediaType: "IMAGE",
				timestamp: ago(12 * DAY),
			}),
			igMedia(21, {
				productType: "FEED",
				mediaType: "CAROUSEL_ALBUM",
				timestamp: ago(13 * DAY),
			}),
			igMedia(22, { timestamp: ago(40 * DAY) }),
			igMedia(23, { timestamp: ago(41 * DAY) }),
			igMedia(24, { timestamp: ago(42 * DAY) }),
			igMedia(25, { timestamp: ago(43 * DAY) }),
		];
		await publisher.syncChannel("ig-1", { manual: true });
		const row = () => analysisOf(store, "ig-1");
		const marked = () =>
			(row()?.videos ?? [])
				.filter((v) => v.insightsAttemptedAt)
				.map((v) => v.videoId)
				.sort();
		// the ten newest reels and the five posts that follow them
		expect(marked()).toHaveLength(15);
		const feed = row()?.videos.find((v) => v.videoId === igMedia(20).id);
		expect(feed?.contentType).toBe("feed");
		expect(feed?.observations[0]?.values).toMatchObject({
			views: 900,
			reach: 700,
			totalInteractions: 99,
			reposts: 2,
			follows: 4,
			profileVisits: 30,
		});
		// a feed post is not asked for a reel's numbers
		expect(feed?.observations[0]?.values).not.toHaveProperty("avgWatchSeconds");
		// a post that is not a reel costs the requests the constant says (counted from the groups), a reel its own
		expect(
			fake.state.igInsightsAsked.filter((id) => id === igMedia(20).id),
		).toHaveLength(INSTAGRAM_INSIGHTS_REQUESTS_PER_POST);
		expect(
			fake.state.igInsightsAsked.filter((id) => id === igMedia(0).id),
		).toHaveLength(INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL);
		expect(
			row()?.videos.find((v) => v.videoId === igMedia(25).id)
				?.insightsAttemptedAt,
		).toBeUndefined();
		// the next sync takes the one that is left; the reels under a week old are read on every sync as before, and no
		// older post is asked again
		fake.state.igInsightsAsked.length = 0;
		clock.t += 6 * HOUR;
		await publisher.syncChannel("ig-1", { manual: false });
		const young = Array.from({ length: 6 }, (_, i) => igMedia(i).id);
		expect(new Set(fake.state.igInsightsAsked)).toEqual(
			new Set([...young, igMedia(25).id]),
		);
		expect(marked()).toHaveLength(16);
		fake.state.igInsightsAsked.length = 0;
		clock.t += 6 * HOUR;
		await publisher.syncChannel("ig-1", { manual: false });
		expect(new Set(fake.state.igInsightsAsked)).toEqual(new Set(young));
	});

	const oldPost = (i: number, over = {}) =>
		igMedia(i, {
			productType: "FEED",
			mediaType: "IMAGE",
			timestamp: ago((60 + i) * DAY),
			...over,
		});
	const marked = (store: Publisher["store"]) =>
		(analysisOf(store, "ig-1")?.videos ?? [])
			.filter((v) => v.insightsAttemptedAt)
			.map((v) => v.videoId);

	test("a post that Instagram refuses with a code about the post is marked, so it is not asked again", async () => {
		const first = setup({
			igMetricFail: [
				"views",
				"reach",
				"likes",
				"comments",
				"shares",
				"saved",
				"follows",
				"total_interactions",
			],
		});
		first.channel("ig-1", "instagram");
		fake.catalog.igMedia = [oldPost(30)];
		await first.publisher.syncChannel("ig-1", { manual: true });
		expect(marked(first.store)).toEqual([oldPost(30).id]);
		fake.state.igInsightsAsked.length = 0;
		clock.t += 6 * HOUR;
		await first.publisher.syncChannel("ig-1", { manual: false });
		expect(fake.state.igInsightsAsked).toHaveLength(0);
	});

	test("a post that fails with no code of its own (a network failure, a service error) is not marked: the next sync asks it again", async () => {
		for (const how of ["network", "service_error"] as const) {
			fake?.stop();
			const t = setup({ igMediaRefuse: { [oldPost(31).id]: how } });
			t.channel("ig-1", "instagram");
			fake.catalog.igMedia = [oldPost(31)];
			await t.publisher.syncChannel("ig-1", { manual: true });
			expect(marked(t.store)).toEqual([]);
			fake.state.igInsightsAsked.length = 0;
			clock.t += 6 * HOUR;
			await t.publisher.syncChannel("ig-1", { manual: false });
			// asked again (the first group; the others of the post wait for an answer)
			expect(fake.state.igInsightsAsked.length).toBeGreaterThan(0);
			expect(marked(t.store)).toEqual([]);
		}
	});

	test("an old post refused for a permission is marked and does not stop the run: the next old post is still read, and no stop is recorded", async () => {
		const { publisher, store, channel } = setup({
			igMediaRefuse: { [oldPost(32).id]: "permission" },
		});
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [oldPost(32), oldPost(33)];
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(marked(store).sort()).toEqual(
			[oldPost(32).id, oldPost(33).id].sort(),
		);
		// the second post gave its numbers
		const second = analysisOf(store, "ig-1")?.videos.find(
			(v) => v.videoId === oldPost(33).id,
		);
		expect(second?.observations[0]?.values.views).toBe(900);
		expect(r.errors.find((e) => e.scope === "insights")).toBeUndefined();
		// the refused post was asked its first group only: a permission refusal ends that post's asking
		expect(
			fake.state.igInsightsAsked.filter((id) => id === oldPost(32).id),
		).toHaveLength(1);
		// and is not asked again
		fake.state.igInsightsAsked.length = 0;
		clock.t += 6 * HOUR;
		await publisher.syncChannel("ig-1", { manual: false });
		expect(fake.state.igInsightsAsked).not.toContain(oldPost(32).id);
	});

	test("a recent reel refused for a permission still stops the run, and is not marked", async () => {
		const { publisher, store, channel } = setup({
			igMediaRefuse: { [igMedia(0).id]: "permission" },
		});
		channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0), oldPost(34)];
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r.errors).toContainEqual({
			scope: "insights",
			reason: "scope_missing",
		});
		expect(marked(store)).toEqual([]);
		expect(fake.state.igInsightsAsked).not.toContain(oldPost(34).id);
	});

	test("a permission refusal of one extended group is that group's failure only: no stop, the other groups and posts are read", async () => {
		const { publisher, store, channel } = setup({
			igMetricPermission: ["reels_skip_rate"],
		});
		channel("ig-1", "instagram");
		fake.catalog.igMedia = Array.from({ length: 4 }, (_, i) => igMedia(i));
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r.errors).toMatchObject([
			{ scope: "insights_skip_rate", reason: "not_available" },
		]);
		for (const v of analysisOf(store, "ig-1")?.videos ?? []) {
			expect(v.observations[0]?.values).toMatchObject({
				views: 900,
				watchTotalSeconds: 120,
				totalInteractions: 99,
			});
			expect(v.observations[0]?.values).not.toHaveProperty("skipRate");
			expect(v.insightsAttemptedAt).toBeDefined();
		}
		// the group failed twice with no answer and is not asked for the other posts; the account insights were read
		expect(
			fake.state.igMetricsAsked.filter((m) => m === "reels_skip_rate"),
		).toHaveLength(2);
		expect(fake.state.igAccountAsked.length).toBeGreaterThan(0);
	});
});
