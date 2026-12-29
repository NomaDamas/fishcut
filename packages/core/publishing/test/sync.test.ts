// Channel analysis sync (glossary 동기화, #1674) against the fake platform server: each service's list, numbers, followers and
// retention are read again and merged into the channel analysis; imported rows and observations stay; a failure of one
// channel keeps its data; the request counts each service gets are fixed; the 30-day rule still applies. No real service.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CAPTION_MAX_CHARS,
	CHANNEL_SYNC_INTERVAL_MS,
	CHANNEL_SYNC_RETRY_MS,
	type Channel,
	type ChannelAnalysis,
	channelSyncStatuses,
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_BACKFILL_MEDIA_PER_SYNC,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
	INSTAGRAM_SYNC_COMMENTS_MAX,
	INSTAGRAM_SYNC_FALLBACK_REQUESTS,
	INSTAGRAM_SYNC_INSIGHTS_MAX,
	INSTAGRAM_SYNC_REQUESTS_MAX,
	latestChannelStat,
	latestFollowers,
	MemoryVault,
	OBSERVE_OLD_EVERY_MS,
	Publisher,
	type PublishRecord,
	readCredentials,
	saveCredentials,
	shouldObserve,
	syncDueAt,
	YOUTUBE_RETENTION_PER_SYNC,
} from "../index.ts";
import {
	type ChannelRead,
	listIsWhole,
	listReach,
	mergeChannelRead,
	type RecordedPost,
	readYouTube,
	retentionToRead,
	type SyncedVideo,
} from "../sync.ts";
import type { YouTube } from "../youtube.ts";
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
	options: { fetch?: typeof fetch } = {},
) {
	clock.t = Date.now();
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

const importedRow = (
	channelId: string,
	over: Partial<ChannelAnalysis["videos"][number]> = {},
): ChannelAnalysis["videos"][number] => ({
	id: "youtube:vidImported01",
	platform: "youtube",
	videoId: "vidImported01",
	channelId,
	title: "Imported title",
	publishedAt: ago(20 * DAY),
	seenAt: ago(3 * DAY),
	verifiedAt: ago(3 * DAY),
	contentType: "short",
	project: "/some/project",
	privacyStatus: "public",
	observations: [
		{
			recordId: "youtube:vidImported01",
			platform: "youtube",
			fetchedAt: ago(3 * DAY),
			values: { views: 10 },
			gaps: [],
		},
	],
	retention: [],
	...over,
});

function analysisOf(store: Publisher["store"], channelId: string) {
	return store
		.channelAnalysis()
		?.channels.find((c) => c.channelId === channelId);
}

describe("YouTube", () => {
	// 5e4c9783e: curve selection has a bounded request size even when a catalog has more unseen public videos.
	test("each limit selects the newest unread public curves before older due reads, independent of catalog order", () => {
		const day = 86_400_000;
		const now = Date.UTC(2026, 11, 1);
		const date = (daysAgo: number) =>
			new Date(now - daysAgo * day).toISOString();
		for (const size of [1, 9, 20, 21, 48]) {
			const videos: SyncedVideo[] = [];
			const lastRead = new Map<string, string>();
			const unread: string[] = [];
			const due: string[] = [];
			for (let i = 0; i < size; i++) {
				const videoId = `clip-${i}`;
				const privacyStatus = i % 4 === 0 ? "private" : "public";
				videos.push({
					videoId,
					title: videoId,
					publishedAt: date(i + 1),
					privacyStatus,
				});
				if (i % 3 === 1) lastRead.set(videoId, date(100 + i));
				if (i % 3 === 2) lastRead.set(videoId, date(0));
				if (privacyStatus === "private" || i % 3 === 2) continue;
				if (i % 3 === 0) unread.push(videoId);
				else due.unshift(videoId);
			}
			const expected = [...unread, ...due];
			for (const limit of [0, 1, 3, 20, 21, size + 1]) {
				for (const order of [videos, [...videos].reverse()]) {
					const selected = retentionToRead(order, lastRead, now, limit);
					expect(selected.map((video) => video.videoId)).toEqual(
						expected.slice(0, limit),
					);
				}
			}
		}
	});

	test("new videos get rows, every video an observation, followers a stat; an imported row keeps what it has", async () => {
		const { publisher, store, channel } = setup();
		const ch = channel("yt-1", "youtube");
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(9 * DAY),
			channels: [
				{
					channelId: "yt-1",
					videos: [
						importedRow("yt-1", {
							videoId: "vidOne000001",
							id: "youtube:vidOne000001",
						}),
					],
					stats: [{ fetchedAt: ago(3 * DAY), followers: 900 }],
					errors: [{ scope: "followers", reason: "not_available" }],
				},
			],
			unmapped: [],
		});
		fake.catalog.ytVideos = [
			yt("vidOne000001"),
			yt("vidNew000002", { privacy: "unlisted" }),
		];
		fake.catalog.ytSubscribers = 1234;
		const result = await publisher.syncChannel(ch.id, { manual: true });
		expect(result).toMatchObject({
			status: "synced",
			listed: 2,
			added: 1,
			observed: 2,
			errors: [],
		});
		const row = analysisOf(store, "yt-1");
		expect(row?.videos.map((v) => v.videoId)).toEqual([
			"vidOne000001",
			"vidNew000002",
		]);
		// the imported row: its own keys and its old observation stay, the new observation is appended
		const old = row?.videos[0];
		expect(old).toMatchObject({
			id: "youtube:vidOne000001",
			contentType: "short",
			project: "/some/project",
			title: "Title vidOne000001",
			privacyStatus: "public",
		});
		expect(old?.observations).toHaveLength(2);
		expect(old?.observations[0]?.values).toEqual({ views: 10 });
		expect(old?.observations[1]?.values).toMatchObject({
			views: 1000,
			likes: 50,
			comments: 5,
			avgWatchSeconds: 20,
			retentionPercent: 55,
		});
		expect(old?.seenAt).toBe(iso(clock.t));
		expect(old?.verifiedAt).toBe(iso(clock.t));
		// the new row
		const fresh = row?.videos[1];
		expect(fresh).toMatchObject({
			id: "youtube:vidNew000002",
			platform: "youtube",
			channelId: "yt-1",
			privacyStatus: "unlisted",
			durationSeconds: 45,
			url: "https://www.youtube.com/watch?v=vidNew000002",
		});
		// followers appended; the errors of the last run replace the imported ones
		expect(row?.stats.map((s) => s.followers)).toEqual([900, 1234]);
		expect(row?.errors).toEqual([]);
		expect(row?.sync).toEqual({
			attemptedAt: iso(clock.t),
			syncedAt: iso(clock.t),
			listed: 2,
			added: 1,
		});
		// the import's own time stays
		expect(store.channelAnalysis()?.importedAt).toBe(ago(9 * DAY));
	});

	// bc9273e16: cache hits and misses for individual videos are independent of list order and neighbouring fields.
	test.each(Array.from({ length: 8 }, (_, n) => n))(
		"a mixed YouTube catalog keeps the first known publication date across refreshes (mask %i)",
		async (mask) => {
			const { publisher, store, channel } = setup();
			channel("yt-1", "youtube");
			const saved = ago(18 * DAY);
			const serviceDate = ago(3 * DAY);
			const firstSync = iso(clock.t);
			const ids = ["old00000001", "new00000002"];
			store.saveChannelAnalysis({
				version: 1,
				channels: [
					{
						channelId: "yt-1",
						stats: [],
						errors: [],
						videos: [
							importedRow("yt-1", {
								id: `youtube:${ids[0]}`,
								videoId: ids[0],
								publishedAt: saved,
							}),
						],
					},
				],
				unmapped: [],
			});
			const ordered = ids.map((id, i) =>
				yt(id, { publishedAt: mask & (1 << i) ? serviceDate : undefined }),
			);
			fake.catalog.ytVideos = mask & 4 ? ordered.toReversed() : ordered;
			const expected = ids.map((_, i) =>
				mask & (1 << i) ? serviceDate : i === 0 ? saved : firstSync,
			);
			for (let run = 0; run < 2; run++) {
				if (run > 0) {
					clock.t += DAY;
					fake.catalog.ytVideos = ordered
						.toReversed()
						.map((v) => ({ ...v, publishedAt: undefined }));
				}
				const reportsBefore = fake.state.ytReports.length;
				const result = await publisher.syncChannel("yt-1", { manual: true });
				expect(result.status).toBe("synced");
				const rows = analysisOf(store, "yt-1")?.videos ?? [];
				expect(rows).toHaveLength(2);
				expect(
					ids.map((id) => rows.find((v) => v.videoId === id)?.publishedAt),
				).toEqual(expected);
				const queriedCurves = fake.state.ytReports
					.slice(reportsBefore)
					.filter((q) => q.startsWith("elapsedVideoTimeRatio video=="));
				for (const [i, id] of ids.entries()) {
					expect(
						queriedCurves.includes(`elapsedVideoTimeRatio video==${id}`),
					).toBe(run === 0 && !!(mask & (1 << i)));
				}
			}
		},
	);

	test("a video the service gives no publish time for keeps its stored time; a new one takes the time of the sync and no retention curve is asked for it", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "yt-1",
					videos: [
						importedRow("yt-1", {
							videoId: "vidOne000001",
							id: "youtube:vidOne000001",
							publishedAt: ago(20 * DAY),
						}),
					],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		});
		fake.catalog.ytVideos = [
			yt("vidOne000001", { publishedAt: undefined }),
			yt("vidNew000002", { publishedAt: undefined }),
		];
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r).toMatchObject({ status: "synced", listed: 2, added: 1 });
		const row = analysisOf(store, "yt-1");
		const by = (id: string) => row?.videos.find((v) => v.videoId === id);
		expect(by("vidOne000001")?.publishedAt).toBe(ago(20 * DAY));
		expect(by("vidNew000002")?.publishedAt).toBe(iso(clock.t));
		expect(row?.videos.some((v) => v.publishedAt.startsWith("1970"))).toBe(
			false,
		);
		// a curve is read for a video whose time is known; these two have none this run
		expect(row?.videos.every((v) => v.retention.length === 0)).toBe(true);
	});

	test("the file may start from nothing: no import, no importedAt", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		await publisher.syncChannel("yt-1", { manual: true });
		const state = store.channelAnalysis();
		expect(state?.importedAt).toBeUndefined();
		expect(state?.channels[0]?.videos).toHaveLength(1);
	});

	test("a second sync adds an observation and a follower stat, no row twice, and the errors are replaced not piled up", async () => {
		const { publisher, store, channel } = setup({
			ytAnalytics: "scope_missing",
		});
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		await publisher.syncChannel("yt-1", { manual: true });
		clock.t += 6 * HOUR;
		await publisher.syncChannel("yt-1", { manual: true });
		const row = analysisOf(store, "yt-1");
		expect(row?.videos).toHaveLength(1);
		expect(row?.videos[0]?.observations).toHaveLength(2);
		expect(row?.stats).toHaveLength(2);
		expect(row?.errors).toEqual([
			{ scope: "analytics", reason: "scope_missing" },
		]);
		// the numbers that need Analytics say why they are missing
		expect(row?.videos[0]?.observations[1]?.gaps).toEqual([
			{ metric: "avgWatchSeconds", reason: "scope_missing" },
			{ metric: "retentionPercent", reason: "scope_missing" },
		]);
		// a refused report means no curve is asked
		expect(fake.state.ytReports.filter((r) => r.startsWith("elapsed"))).toEqual(
			[],
		);
	});

	test("the list is read page by page, details 50 at a time, one report, and curves only for public videos, newest first", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytPageSize = 2;
		fake.catalog.ytVideos = [
			yt("vidPublic0001", { publishedAt: ago(1 * DAY) }),
			yt("vidPrivate001", { privacy: "private" }),
			yt("vidPublic0002", { publishedAt: ago(3 * DAY) }),
			yt("vidPublic0003", { publishedAt: ago(2 * DAY) }),
			yt("vidNoReport01", { report: undefined, publishedAt: ago(4 * DAY) }),
		];
		const result = await publisher.syncChannel("yt-1", { manual: true });
		expect(result.status).toBe("synced");
		const pages = fake.log.filter((l) => l === "GET /youtube/v3/playlistItems");
		expect(pages).toHaveLength(3);
		expect(fake.state.ytDetailCalls).toBe(1);
		expect(fake.state.ytReports.filter((r) => r === "video")).toHaveLength(1);
		const curves = fake.state.ytReports.filter((r) => r.startsWith("elapsed"));
		expect(curves).toEqual([
			"elapsedVideoTimeRatio video==vidPublic0001",
			"elapsedVideoTimeRatio video==vidPublic0003",
			"elapsedVideoTimeRatio video==vidPublic0002",
			"elapsedVideoTimeRatio video==vidNoReport01",
		]);
		const row = analysisOf(store, "yt-1");
		const by = (id: string) => row?.videos.find((v) => v.videoId === id);
		expect(by("vidPublic0001")?.retention[0]?.points).toEqual([
			{ elapsed: 0.01, ratio: 1 },
			{ elapsed: 0.5, ratio: 0.6 },
			{ elapsed: 1, ratio: 0.3 },
		]);
		expect(by("vidPrivate001")?.retention).toEqual([]);
		// a video the report has no row for says so instead of a made-up number
		expect(
			by("vidNoReport01")?.observations[0]?.values.retentionPercent,
		).toBeUndefined();
		expect(by("vidNoReport01")?.observations[0]?.gaps).toEqual([
			{ metric: "avgWatchSeconds", reason: "not_available" },
			{ metric: "retentionPercent", reason: "not_available" },
		]);
	});

	test("curves: at most the per-sync limit, a young video again on every sync, a settled one after a week", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = Array.from(
			{ length: YOUTUBE_RETENTION_PER_SYNC + 3 },
			(_, i) =>
				yt(`vidMany${String(i).padStart(5, "0")}`, {
					publishedAt: ago((i + 1) * HOUR),
				}),
		);
		await publisher.syncChannel("yt-1", { manual: true });
		expect(
			fake.state.ytReports.filter((r) => r.startsWith("elapsed")),
		).toHaveLength(YOUTUBE_RETENTION_PER_SYNC);
		// the next sync reads the three that have none first
		fake.state.ytReports.length = 0;
		clock.t += 6 * HOUR;
		await publisher.syncChannel("yt-1", { manual: true });
		const again = fake.state.ytReports.filter((r) => r.startsWith("elapsed"));
		expect(again).toHaveLength(YOUTUBE_RETENTION_PER_SYNC);
		expect(new Set(again.slice(0, 3).map((r) => r.split("==")[1]))).toEqual(
			new Set(
				[0, 1, 2].map(
					(i) =>
						`vidMany${String(YOUTUBE_RETENTION_PER_SYNC + i).padStart(5, "0")}`,
				),
			),
		);
		expect(
			analysisOf(store, "yt-1")?.videos.filter((v) => v.retention.length === 0),
		).toHaveLength(0);
	});

	test("a video an old row has and the complete list no longer names is marked missing and stays; it comes back when listed", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(9 * DAY),
			channels: [
				{
					channelId: "yt-1",
					videos: [importedRow("yt-1")],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		});
		fake.catalog.ytVideos = [yt("vidOther00001")];
		await publisher.syncChannel("yt-1", { manual: true });
		const gone = analysisOf(store, "yt-1")?.videos.find(
			(v) => v.videoId === "vidImported01",
		);
		expect(gone?.missing).toBe(true);
		expect(gone?.observations).toHaveLength(1);
		// not refreshed: the 30-day rule counts from the last time it was seen
		expect(gone?.seenAt).toBe(ago(3 * DAY));
		fake.catalog.ytVideos = [yt("vidOther00001"), yt("vidImported01")];
		await publisher.syncChannel("yt-1", { manual: true });
		const back = analysisOf(store, "yt-1")?.videos.find(
			(v) => v.videoId === "vidImported01",
		);
		expect(back?.missing).toBeUndefined();
		expect(back?.observations).toHaveLength(2);
	});

	test("the 30-day rule still applies: what a sync saw lasts 30 days from the sync, what it did not see goes at its own date", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "yt-1",
					videos: [importedRow("yt-1", { seenAt: ago(20 * DAY) })],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		});
		fake.catalog.ytVideos = [yt("vidSeen000001")];
		await publisher.syncChannel("yt-1", { manual: true });
		publisher.expireStoredData(clock.t + 11 * DAY);
		// 20 + 11 days since the imported row was last seen: gone. The synced row is 11 days old: kept
		expect(analysisOf(store, "yt-1")?.videos.map((v) => v.videoId)).toEqual([
			"vidSeen000001",
		]);
		publisher.expireStoredData(clock.t + 31 * DAY);
		expect(analysisOf(store, "yt-1")?.videos).toEqual([]);
	});

	test("a young video is observed on every sync, an old one about once a day, a person's sync always", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [
			yt("vidYoung00001", { publishedAt: ago(1 * DAY) }),
			yt("vidOld0000001", { publishedAt: ago(40 * DAY) }),
		];
		await publisher.syncChannel("yt-1", { manual: false });
		for (let i = 0; i < 3; i++) {
			clock.t += 6 * HOUR;
			await publisher.syncChannel("yt-1", { manual: false });
		}
		const count = (id: string) =>
			analysisOf(store, "yt-1")?.videos.find((v) => v.videoId === id)
				?.observations.length;
		expect(count("vidYoung00001")).toBe(4);
		// 0 h, then none at 6, 12, 18 h
		expect(count("vidOld0000001")).toBe(1);
		clock.t += 6 * HOUR;
		await publisher.syncChannel("yt-1", { manual: false });
		expect(count("vidOld0000001")).toBe(2);
		clock.t += 6 * HOUR;
		await publisher.syncChannel("yt-1", { manual: true });
		expect(count("vidOld0000001")).toBe(3);
		expect(
			shouldObserve(
				{ fetchedAt: ago(OBSERVE_OLD_EVERY_MS - 1) },
				ago(40 * DAY),
				clock.t,
				false,
			),
		).toBe(false);
	});

	test("a refused token fails the channel and keeps everything it had; another channel is not held up", async () => {
		const { publisher, store, channel, vault } = setup({
			ytRefresh: "invalid_grant",
		});
		channel("yt-1", "youtube");
		channel("tt-1", "tiktok");
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(9 * DAY),
			channels: [
				{
					channelId: "yt-1",
					videos: [importedRow("yt-1")],
					stats: [{ fetchedAt: ago(3 * DAY), followers: 900 }],
					errors: [],
					sync: { attemptedAt: ago(7 * HOUR), syncedAt: ago(7 * HOUR) },
				},
			],
			unmapped: [],
		});
		fake.catalog.ttVideos = [
			{
				id: "7000000000000000001",
				title: "tt one",
				createdAt: Math.floor(clock.t / 1000) - 3600,
				views: 5,
				likes: 1,
				comments: 0,
				shares: 0,
			},
		];
		const yt1 = await publisher.syncChannel("yt-1", { manual: true });
		const tt1 = await publisher.syncChannel("tt-1", { manual: true });
		expect(yt1).toMatchObject({
			status: "failed",
			error: { code: "token_rejected" },
			errors: [{ scope: "sync", reason: "token_rejected" }],
		});
		expect(tt1.status).toBe("partial");
		const row = analysisOf(store, "yt-1");
		expect(row?.videos).toHaveLength(1);
		expect(row?.videos[0]?.observations).toHaveLength(1);
		expect(row?.stats).toHaveLength(1);
		// the code people and programs act on, and the answer behind it (#2223)
		expect(row?.errors).toEqual([
			{
				scope: "sync",
				reason: "token_rejected",
				service: { name: "YouTube", httpStatus: 400, reason: "invalid_grant" },
			},
		]);
		// the last time the list was read is still the last time it was read
		expect(row?.sync).toEqual({
			attemptedAt: iso(clock.t),
			syncedAt: ago(7 * HOUR),
		});
		// the failed message holds neither a token nor the service's words
		expect(JSON.stringify(yt1)).not.toContain(CANARY.ytRefresh);
		expect(readCredentials(vault, "yt-1")?.platform).toBe("youtube");
	});

	test("a channel with no token in the keychain fails with not_connected and is recorded", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube", false);
		const r = await publisher.syncChannel("yt-1", { manual: false });
		expect(r).toMatchObject({
			status: "failed",
			error: { code: "not_connected" },
		});
		expect(analysisOf(store, "yt-1")?.errors).toEqual([
			{ scope: "sync", reason: "not_connected" },
		]);
		expect(fake.log).toEqual([]);
	});

	test("a token that answers for another channel is refused", async () => {
		const { publisher, channel, vault } = setup();
		channel("yt-1", "youtube");
		saveCredentials(vault, "yt-1", {
			platform: "youtube",
			channelId: "UCsomeoneelse000",
			refreshToken: CANARY.ytRefresh,
			app: "own",
		});
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r).toMatchObject({
			status: "failed",
			error: { code: "identity_mismatch" },
		});
	});

	test("a hidden subscriber count adds no stat; a service that is down fails without erasing", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		fake.catalog.ytSubscribers = "hidden";
		await publisher.syncChannel("yt-1", { manual: true });
		expect(analysisOf(store, "yt-1")?.stats).toEqual([]);
		fake.modes.ytData = "server_error";
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r).toMatchObject({
			status: "failed",
			error: { code: "service_error" },
		});
		expect(analysisOf(store, "yt-1")?.videos).toHaveLength(1);
		fake.modes.ytData = "quota";
		expect(
			(await publisher.syncChannel("yt-1", { manual: true })).error?.code,
		).toBe("rate_limited");
	});
});

describe("TikTok", () => {
	const video = (i: number) => ({
		id: `70000000000000${String(i).padStart(5, "0")}`,
		title: `Short ${i}\nsecond line`,
		createdAt: Math.floor(clock.t / 1000) - i * 3600,
		views: 100 + i,
		likes: 10,
		comments: 2,
		shares: 1,
	});

	test("lists the account's videos page by page with their counts, keeps the rotated refresh token, and says why followers are missing for a connection made before the sign-in asked for user.info.stats", async () => {
		const { publisher, store, channel, vault } = setup();
		channel("tt-1", "tiktok");
		fake.catalog.ttVideos = Array.from({ length: 45 }, (_, i) => video(i));
		const r = await publisher.syncChannel("tt-1", { manual: true });
		expect(r).toMatchObject({
			status: "partial",
			listed: 45,
			added: 45,
			observed: 45,
			errors: [{ scope: "followers", reason: "scope_missing" }],
		});
		expect(fake.state.ttListCursors).toEqual([undefined, 20, 40]);
		const row = analysisOf(store, "tt-1");
		expect(row?.videos[0]).toMatchObject({
			id: "tiktok:7000000000000000000",
			title: "Short 0",
			caption: "Short 0\nsecond line",
			contentType: "video",
			url: "https://www.tiktok.com/@fake/video/7000000000000000000",
		});
		expect(row?.videos[0]?.observations[0]?.values).toEqual({
			views: 100,
			likes: 10,
			comments: 2,
			shares: 1,
		});
		expect(row?.stats).toEqual([]);
		// TikTok replaces the refresh token on each refresh: the new one is what the keychain holds now
		expect(
			(readCredentials(vault, "tt-1") as { refreshToken: string }).refreshToken,
		).toBe(CANARY.ttRefresh2);
		// the account is asked for a count only when its scope was granted: no request for it here
		expect(fake.log.filter((l) => l === "GET /v2/user/info/")).toEqual([]);
	});

	test("with the stats scope the follower count is read and appended", async () => {
		const { publisher, store, channel } = setup({
			ttScopes: "user.info.basic,video.upload,video.list,user.info.stats",
		});
		channel("tt-1", "tiktok");
		fake.catalog.ttVideos = [video(0)];
		fake.catalog.ttFollowers = 777;
		const r = await publisher.syncChannel("tt-1", { manual: true });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		expect(analysisOf(store, "tt-1")?.stats.map((s) => s.followers)).toEqual([
			777,
		]);
		fake.modes.ttStats = "scope_missing";
		clock.t += HOUR;
		const again = await publisher.syncChannel("tt-1", { manual: true });
		expect(again.errors).toMatchObject([
			{ scope: "followers", reason: "scope_missing" },
		]);
		expect(analysisOf(store, "tt-1")?.stats).toHaveLength(1);
	});

	// bc9273e16, 1ecfa56ef: a whole-list failure must preserve prior observations and the last successful sync on every retry.
	test.each(["scope_missing", "rate_limited", "server_error"] as const)(
		"repeated TikTok list failures (%s) preserve the stored catalog",
		async (failure) => {
			const { publisher, store, channel } = setup({ ttList: failure });
			channel("tt-1", "tiktok");
			const syncedAt = ago(2 * DAY);
			for (const size of [0, 1, 5]) {
				const videos = Array.from({ length: size }, (_, i) =>
					importedRow("tt-1", {
						id: `tiktok:cached${i}`,
						platform: "tiktok",
						videoId: `cached${i}`,
					}),
				);
				const stats = [{ fetchedAt: syncedAt, followers: 20 + size }];
				store.saveChannelAnalysis({
					version: 1,
					channels: [
						{
							channelId: "tt-1",
							videos,
							stats,
							errors: [],
							sync: { syncedAt, attemptedAt: syncedAt },
						},
					],
					unmapped: [],
				});
				for (const manual of [true, false]) {
					clock.t += DAY;
					const result = await publisher.syncChannel("tt-1", { manual });
					expect(result.status).toBe("failed");
					if (!result.error)
						throw new Error("failed list did not report its reason");
					const cached = analysisOf(store, "tt-1");
					expect(cached?.videos).toEqual(videos);
					expect(cached?.stats).toEqual(stats);
					expect(cached?.sync?.syncedAt).toBe(syncedAt);
					expect(cached?.sync?.attemptedAt).toBe(iso(clock.t));
					expect(cached?.errors).toMatchObject([
						{ scope: "sync", reason: result.error.code },
					]);
				}
			}
		},
	);

	test("a connection without video.list fails the list, records the reason, and keeps what it had", async () => {
		const { publisher, store, channel } = setup({ ttList: "scope_missing" });
		channel("tt-1", "tiktok");
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(9 * DAY),
			channels: [
				{
					channelId: "tt-1",
					videos: [
						importedRow("tt-1", {
							platform: "tiktok",
							id: "tiktok:old",
							videoId: "old",
						}),
					],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		});
		const r = await publisher.syncChannel("tt-1", { manual: true });
		expect(r).toMatchObject({
			status: "failed",
			error: { code: "scope_missing" },
		});
		const row = analysisOf(store, "tt-1");
		expect(row?.videos).toHaveLength(1);
		expect(row?.videos[0]?.missing).toBeUndefined();
		// a refused list is a failure of the whole sync: the stored data stays and the reason is `sync`'s, as for any failed sync
		expect(row?.errors).toEqual([{ scope: "sync", reason: "scope_missing" }]);
		expect(row?.stats).toEqual([]);
		expect(row?.sync?.syncedAt).toBeUndefined();
		expect(row?.sync?.attemptedAt).toBeDefined();
		expect(r.errors).toEqual([{ scope: "sync", reason: "scope_missing" }]);
		// nothing else was asked of an account that cannot be read
		expect(fake.log.filter((l) => l === "GET /v2/user/info/")).toEqual([]);
		expect(JSON.stringify(row)).not.toContain(CANARY.ttAccess);
	});

	// bc9273e16 (#1674): each TikTok row keeps its full caption and its own title, or the first caption line as fallback.
	test("the title/description fallback is independent of adjacent TikTok posts and line count", async () => {
		const { publisher, store, channel } = setup();
		channel("tt-1", "tiktok");
		const inputs = ["", "제목", "first\nsecond"].flatMap((title) =>
			["", "본문", "alpha\nbeta\ngamma"]
				.filter((description) => title || description)
				.map((description) => ({ title, description })),
		);
		fake.catalog.ttVideos = inputs.map((pair, i) => ({ ...video(i), ...pair }));
		await publisher.syncChannel("tt-1", { manual: true });
		const rows = analysisOf(store, "tt-1")?.videos;
		for (const [i, { title, description }] of inputs.entries()) {
			const caption = description || title;
			const row = rows?.find((r) => r.videoId === video(i).id);
			expect(row, JSON.stringify(inputs[i])).toMatchObject({
				title: (title || caption).split("\n")[0],
				caption,
			});
		}
	});
	test("the description is the caption and a video without a title takes its first line; with no description the title is the caption", async () => {
		const { publisher, store, channel } = setup();
		channel("tt-1", "tiktok");
		fake.catalog.ttVideos = [
			{ ...video(0), title: "", description: "First line\nrest of it" },
			{ ...video(1), title: "Own title", description: "What was written" },
			{ ...video(2), title: "Only a title\nsecond line" },
		];
		await publisher.syncChannel("tt-1", { manual: true });
		const row = analysisOf(store, "tt-1");
		expect(
			row?.videos.map((v) => [v.title, (v as { caption?: string }).caption]),
		).toEqual([
			["First line", "First line\nrest of it"],
			["Own title", "What was written"],
			["Only a title", "Only a title\nsecond line"],
		]);
		// the list asks for the description field
		expect(fake.log.some((l) => l.includes("/v2/video/list/"))).toBe(true);
	});

	test("a video the service gives no creation time for keeps its stored time; a new one takes the time of the sync, never 1970", async () => {
		const { publisher, store, channel } = setup();
		channel("tt-1", "tiktok");
		const stored = importedRow("tt-1", {
			platform: "tiktok",
			id: `tiktok:${video(1).id}`,
			videoId: video(1).id,
			publishedAt: ago(12 * DAY),
		});
		store.saveChannelAnalysis({
			version: 1,
			channels: [
				{ channelId: "tt-1", videos: [stored], stats: [], errors: [] },
			],
			unmapped: [],
		});
		fake.catalog.ttVideos = [
			{ ...video(1), createdAt: undefined },
			{ ...video(2), createdAt: undefined },
		];
		await publisher.syncChannel("tt-1", { manual: true });
		const row = analysisOf(store, "tt-1");
		const by = (id: string) => row?.videos.find((v) => v.videoId === id);
		expect(by(video(1).id)?.publishedAt).toBe(ago(12 * DAY));
		expect(by(video(2).id)?.publishedAt).toBe(iso(clock.t));
		expect(row?.videos.some((v) => v.publishedAt.startsWith("1970"))).toBe(
			false,
		);
	});

	test("a rate limit or a failing service is a failed sync of the channel with its code", async () => {
		const { publisher, channel } = setup({ ttList: "rate_limited" });
		channel("tt-1", "tiktok");
		expect(
			(await publisher.syncChannel("tt-1", { manual: true })).error?.code,
		).toBe("rate_limited");
		fake.modes.ttList = "server_error";
		clock.t += HOUR;
		expect(
			(await publisher.syncChannel("tt-1", { manual: true })).error?.code,
		).toBe("service_error");
	});
});

describe("Instagram", () => {
	const media = (
		i: number,
		productType: "REELS" | "FEED" = "REELS",
		ageDays = i,
	) => ({
		id: `1790000${String(i).padStart(5, "0")}`,
		caption: `Reel ${i}\nmore`,
		productType,
		mediaType: (productType === "REELS" ? "VIDEO" : "IMAGE") as
			| "VIDEO"
			| "IMAGE",
		timestamp: ago(ageDays * DAY),
		likes: 20 + i,
		comments: i,
	});
	const graphCalls = () => fake.log.filter((l) => l.includes("/graph/"));

	// 31281d908: only answered backfill posts are marked for this run; the next sync spends its bounded budget on new posts.
	test("successful old-post insight batches mark precisely the posts answered in each run", async () => {
		for (const count of [1, 5, 8, 13]) {
			const { publisher, store, channel } = setup();
			const id = `ig-backfill-${count}`;
			channel(id, "instagram");
			const posts = Array.from({ length: count }, (_, i) =>
				media(i, i % 2 === 0 ? "FEED" : "REELS", 48 + i),
			);
			fake.catalog.igMedia = posts;
			const marked = new Map<string, string>();
			try {
				for (
					let run = 0;
					run < Math.ceil(count / INSTAGRAM_BACKFILL_MEDIA_PER_SYNC) + 1;
					run++
				) {
					clock.t += DAY;
					const start = fake.state.igInsightsAsked.length;
					await publisher.syncChannel(id, { manual: true });
					const read = new Set(fake.state.igInsightsAsked.slice(start));
					const pending = posts
						.filter((p) => !marked.has(p.id))
						.slice(0, INSTAGRAM_BACKFILL_MEDIA_PER_SYNC);
					expect(read).toEqual(new Set(pending.map((p) => p.id)));
					for (const p of pending) marked.set(p.id, iso(clock.t));
					const saved = analysisOf(store, id)?.videos ?? [];
					expect(saved).toHaveLength(count);
					for (const p of saved)
						expect(p.insightsAttemptedAt).toBe(marked.get(p.videoId));
				}
			} finally {
				fake.stop();
			}
		}
	});
	test("the bound is computed from its parts, and the sync that reaches every part asks exactly the requests that are not fallbacks", async () => {
		expect(INSTAGRAM_SYNC_REQUESTS_MAX).toBe(
			2 +
				INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL * INSTAGRAM_SYNC_INSIGHTS_MAX +
				INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL *
					INSTAGRAM_BACKFILL_MEDIA_PER_SYNC +
				INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS +
				INSTAGRAM_SYNC_FALLBACK_REQUESTS +
				// the comment text of #1771
				INSTAGRAM_SYNC_COMMENTS_MAX,
		);
		const { publisher, store, channel } = setup();
		channel("ig-1", "instagram");
		// the newest ten reels, five more reels nobody asked about, and two the sync leaves for the next time
		fake.catalog.igMedia = Array.from({ length: 17 }, (_, i) =>
			media(i, "REELS", i + 1),
		);
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r).toMatchObject({
			status: "synced",
			listed: 17,
			added: 17,
			observed: 17,
		});
		// no field was refused, so the two asks again of the bound were not needed
		expect(graphCalls()).toHaveLength(
			INSTAGRAM_SYNC_REQUESTS_MAX - INSTAGRAM_SYNC_FALLBACK_REQUESTS,
		);
		// the requests of one reel (its metric groups) for each of the fifteen: the number the screen and the CLI say
		expect(fake.state.igInsightsAsked).toHaveLength(
			INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL *
				(INSTAGRAM_SYNC_INSIGHTS_MAX + INSTAGRAM_BACKFILL_MEDIA_PER_SYNC),
		);
		expect(fake.state.igAccountAsked).toHaveLength(
			INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
		);
		expect(new Set(fake.state.igInsightsAsked)).toEqual(
			new Set(Array.from({ length: 15 }, (_, i) => media(i).id)),
		);
		const row = analysisOf(store, "ig-1");
		const by = (id: string) => row?.videos.find((v) => v.videoId === id);
		expect(by(media(0).id)?.observations[0]?.values).toMatchObject({
			likes: 80,
			comments: 5,
			views: 900,
			reach: 700,
			shares: 3,
			saves: 11,
			avgWatchSeconds: 7.5,
			watchTotalSeconds: 120,
			skipRate: 25,
			totalInteractions: 99,
			reposts: 2,
		});
		// a reel the one-time fill read has its numbers and is marked, so it is not asked again; one it did not reach has neither
		expect(by(media(12).id)?.observations[0]?.values.reach).toBe(700);
		expect(by(media(12).id)?.insightsAttemptedAt).toBe(iso(clock.t));
		expect(by(media(16).id)?.insightsAttemptedAt).toBeUndefined();
		// a post whose insights were not asked still gets the list's likes and comments
		expect(by(media(16).id)?.observations[0]?.values).toEqual({
			likes: 36,
			comments: 16,
		});
		expect(by(media(0).id)).toMatchObject({
			contentType: "reel",
			url: expect.stringContaining("/reel/"),
		});
		expect(row?.stats.map((s) => s.followers)).toEqual([321]);
	});

	test("a refusal that every later request would get ends the insights: later posts keep the list's numbers, the reason is recorded", async () => {
		for (const [mode, reason] of [
			["rate", "rate_limited"],
			["permission", "scope_missing"],
		] as const) {
			const { publisher, store, channel } = setup({ igMediaInsights: mode });
			channel("ig-1", "instagram");
			fake.catalog.igMedia = Array.from({ length: 5 }, (_, i) =>
				media(i, "REELS", i + 1),
			);
			const r = await publisher.syncChannel("ig-1", { manual: true });
			expect(r.status).toBe("partial");
			expect(r.errors).toEqual([{ scope: "insights", reason }]);
			// one insights request asked (its first group), then none
			expect(fake.state.igInsightsAsked).toHaveLength(1);
			expect(graphCalls()).toHaveLength(3);
			const row = analysisOf(store, "ig-1");
			expect(row?.videos).toHaveLength(5);
			expect(row?.videos.every((v) => v.observations.length === 1)).toBe(true);
			expect(row?.videos.at(-1)?.observations[0]?.values).toEqual({
				likes: 20 + 4 * 1,
				comments: 4,
			});
			// the numbers of the reel that was asked, and those of the group that was not, carry the refusal's own reason
			// (never `not_available`); a post that was not asked has no gaps to name
			const asked = row?.videos[0]?.observations[0]?.gaps ?? [];
			expect(asked).toHaveLength(7);
			expect(asked.every((g) => g.reason === reason)).toBe(true);
			expect(row?.videos.at(-1)?.observations[0]?.gaps).toEqual([]);
			fake.stop();
		}
	});

	test("a rejected token fails the sync and keeps the data; a missing permission for followers is only a recorded gap", async () => {
		const a = setup({ igMedia: "token" });
		a.channel("ig-1", "instagram");
		a.store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "ig-1",
					videos: [],
					stats: [{ fetchedAt: ago(DAY), followers: 5 }],
					errors: [],
				},
			],
			unmapped: [],
		});
		const r = await a.publisher.syncChannel("ig-1", { manual: true });
		expect(r).toMatchObject({
			status: "failed",
			error: { code: "token_rejected" },
		});
		expect(analysisOf(a.store, "ig-1")?.stats).toHaveLength(1);
		fake.stop();
		const b = setup({ igFollowers: "permission" });
		b.channel("ig-1", "instagram");
		fake.catalog.igMedia = [media(1)];
		const ok = await b.publisher.syncChannel("ig-1", { manual: true });
		expect(ok).toMatchObject({
			status: "partial",
			errors: [
				{ scope: "followers", reason: "scope_missing" },
				{ scope: "insights", reason: "scope_missing" },
			],
			added: 1,
		});
	});

	test("a follower count refused for too many calls or a missing permission ends the insights before any is asked", async () => {
		for (const [mode, reason] of [
			["rate", "rate_limited"],
			["permission", "scope_missing"],
		] as const) {
			const { publisher, store, channel } = setup({ igFollowers: mode });
			channel("ig-1", "instagram");
			fake.catalog.igMedia = Array.from({ length: 4 }, (_, i) =>
				media(i, "REELS", i + 1),
			);
			const r = await publisher.syncChannel("ig-1", { manual: true });
			expect(r.status).toBe("partial");
			expect(r.errors).toMatchObject([
				{ scope: "followers", reason },
				{ scope: "insights", reason },
			]);
			// the media list and the follower count only: no insights request at all. A permission refusal of the follower
			// request is asked once more without the added fields (#1766) before it is reported; a rate limit is not
			expect(fake.state.igInsightsAsked).toEqual([]);
			expect(graphCalls()).toHaveLength(mode === "permission" ? 3 : 2);
			const row = analysisOf(store, "ig-1");
			expect(row?.videos).toHaveLength(4);
			expect(row?.videos[0]?.observations[0]).toMatchObject({
				values: { likes: 20, comments: 0 },
				gaps: [],
			});
			expect(row?.stats).toEqual([]);
			fake.stop();
		}
	});

	test("a sync the timer runs asks no insights for a reel the merge will not observe: old ones once a day, young and new ones every time", async () => {
		const { publisher, store, channel } = setup();
		channel("ig-1", "instagram");
		const young = [media(1, "REELS", 1), media(2, "REELS", 2)];
		const old = [media(3, "REELS", 10), media(4, "REELS", 20)];
		fake.catalog.igMedia = [...young, ...old];
		// the first sync has no observation of any reel: all four are asked, two requests each
		await publisher.syncChannel("ig-1", { manual: false });
		expect(fake.state.igInsightsAsked).toHaveLength(
			4 * INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
		);
		const count = (id: string) =>
			analysisOf(store, "ig-1")?.videos.find((v) => v.videoId === id)
				?.observations.length;
		// six hours on: the young reels again, the old ones were observed lately and are left alone
		fake.state.igInsightsAsked.length = 0;
		fake.log.length = 0;
		clock.t += 6 * HOUR;
		await publisher.syncChannel("ig-1", { manual: false });
		expect(new Set(fake.state.igInsightsAsked)).toEqual(
			new Set(young.map((m) => m.id)),
		);
		expect(graphCalls()).toHaveLength(
			2 + young.length * INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
		);
		expect(young.map((m) => count(m.id))).toEqual([2, 2]);
		expect(old.map((m) => count(m.id))).toEqual([1, 1]);
		// a reel that appeared since is new to the file: asked whatever its age
		fake.catalog.igMedia = [...young, ...old, media(5, "REELS", 25)];
		fake.state.igInsightsAsked.length = 0;
		clock.t += 6 * HOUR;
		await publisher.syncChannel("ig-1", { manual: false });
		expect(fake.state.igInsightsAsked).toContain(media(5).id);
		expect(fake.state.igInsightsAsked).not.toContain(old[0]?.id as string);
		// 20 hours after the old ones were seen they are due again (the new reel was seen 8 hours ago: not yet); a person's
		// sync asks all of them
		fake.state.igInsightsAsked.length = 0;
		clock.t += 8 * HOUR;
		await publisher.syncChannel("ig-1", { manual: false });
		expect(new Set(fake.state.igInsightsAsked)).toEqual(
			new Set([...young, ...old].map((m) => m.id)),
		);
		fake.state.igInsightsAsked.length = 0;
		clock.t += HOUR;
		await publisher.syncChannel("ig-1", { manual: true });
		expect(new Set(fake.state.igInsightsAsked).size).toBe(5);
		expect(count(media(5).id)).toBe(2);
	});

	test("a sync of an Instagram channel by the daemon's own rules still stops at a refusal and stays within the request bound", async () => {
		const { publisher, store, channel } = setup({ igMediaInsights: "rate" });
		channel("ig-1", "instagram");
		fake.catalog.igMedia = Array.from({ length: 14 }, (_, i) =>
			media(i, "REELS", i + 1),
		);
		const r = await publisher.syncChannel("ig-1", { manual: false });
		expect(r).toMatchObject({
			status: "partial",
			errors: [{ scope: "insights", reason: "rate_limited" }],
		});
		// the media list, the followers, and the one reel that got the refusal (its groups stop at the first)
		expect(graphCalls().length).toBeLessThanOrEqual(
			INSTAGRAM_SYNC_REQUESTS_MAX,
		);
		expect(fake.state.igInsightsAsked).toHaveLength(1);
		expect(analysisOf(store, "ig-1")?.videos).toHaveLength(14);
	});
});

describe("one sync at a time, and what a sync leaves alone", () => {
	test("the channel's lock is held for the token only: an upload can take it while the list is being read", async () => {
		let lockFreeDuringRead: boolean | undefined;
		let holder: Publisher | undefined;
		const forward: typeof fetch = ((
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			const url = String(input instanceof Request ? input.url : input);
			if (
				url.includes("/playlistItems") &&
				holder &&
				lockFreeDuringRead === undefined
			) {
				lockFreeDuringRead = true;
				return holder.store
					.withLock("yt-1", async () => "got it")
					.then(() => fetch(input, init));
			}
			return fetch(input, init);
		}) as typeof fetch;
		const { publisher, channel } = setup({}, { fetch: forward });
		holder = publisher;
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r.status).toBe("synced");
		expect(lockFreeDuringRead).toBe(true);
		expect(existsLock(publisher, "yt-1")).toBe(false);
	});

	test("a channel disconnected during the reads is not brought back by the merge", async () => {
		let publisherRef: Publisher | undefined;
		const forward: typeof fetch = ((
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			if (
				String(input instanceof Request ? input.url : input).includes(
					"/playlistItems",
				)
			)
				publisherRef?.store.removeChannel("yt-1");
			return fetch(input, init);
		}) as typeof fetch;
		const { publisher, store, channel } = setup({}, { fetch: forward });
		publisherRef = publisher;
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r).toMatchObject({
			status: "skipped",
			error: { code: "no_channel" },
		});
		expect(store.channelAnalysis()).toBeNull();
	});

	test("a channel whose connection another job holds is skipped without a record", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		let result: Awaited<ReturnType<Publisher["syncChannel"]>> | undefined;
		await store.withLock("yt-1", async () => {
			// the same process holds it, so the sync waits its short turn and gives up
			result = await publisher.syncChannel("yt-1", { manual: true });
		});
		expect(result).toMatchObject({
			status: "skipped",
			error: { code: "busy" },
		});
		expect(store.channelAnalysis()).toBeNull();
		expect(fake.log).toEqual([]);
	}, 15_000);

	test("no token or key reaches the stored file or the answers", async () => {
		const { publisher, dir, channel } = setup();
		channel("yt-1", "youtube");
		channel("tt-1", "tiktok");
		channel("ig-1", "instagram");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		fake.catalog.ttVideos = [
			{
				id: "7000000000000000001",
				title: "t",
				createdAt: 1,
				views: 1,
				likes: 1,
				comments: 1,
				shares: 1,
			},
		];
		fake.catalog.igMedia = [
			{
				id: "179000000001",
				caption: "c",
				productType: "REELS",
				mediaType: "VIDEO",
				timestamp: ago(DAY),
				likes: 1,
				comments: 1,
			},
		];
		const results = [
			await publisher.syncChannel("yt-1", { manual: true }),
			await publisher.syncChannel("tt-1", { manual: true }),
			await publisher.syncChannel("ig-1", { manual: true }),
		];
		const text =
			JSON.stringify(results) +
			readFileSync(join(dir, "publishing", "channel-analysis.json"), "utf8");
		for (const secret of Object.values(CANARY))
			expect(text).not.toContain(secret);
	});
});

function existsLock(publisher: Publisher, id: string): boolean {
	try {
		readFileSync(join(publisher.store.dir, "locks", id));
		return true;
	} catch {
		return false;
	}
}

describe("status and when a sync is due", () => {
	// V1 #776, 55b0f2df2: re-reading the metrics page must never make a failed automatic sync due immediately.
	test("retry times follow the last attempt and failure type, independent of auxiliary gaps and their order", () => {
		for (let minute = 0; minute < 180; minute += 17) {
			const t = Date.UTC(2026, 0, 31, 23, minute);
			const attempt = { attemptedAt: new Date(t).toISOString() };
			for (const reason of ["network", "token_rejected"] as const) {
				const failure = { scope: "sync", reason } as const;
				const gap = { scope: "followers", reason: "scope_missing" } as const;
				const expected =
					t +
					(reason === "network"
						? CHANNEL_SYNC_RETRY_MS
						: CHANNEL_SYNC_INTERVAL_MS);
				for (const failures of [[failure], [gap, failure], [failure, gap]]) {
					expect(syncDueAt(attempt, failures)).toBe(expected);
				}
			}
		}
	});

	test("six hours after the last attempt; one hour after a failure that may pass; six after one a person must fix", () => {
		const at = "2026-11-24T00:00:00.000Z";
		const t = Date.parse(at);
		expect(syncDueAt(undefined, [])).toBe(0);
		expect(syncDueAt({ attemptedAt: at }, [])).toBe(
			t + CHANNEL_SYNC_INTERVAL_MS,
		);
		expect(
			syncDueAt({ attemptedAt: at }, [
				{ scope: "followers", reason: "scope_missing" },
			]),
		).toBe(t + CHANNEL_SYNC_INTERVAL_MS);
		expect(
			syncDueAt({ attemptedAt: at }, [{ scope: "sync", reason: "network" }]),
		).toBe(t + CHANNEL_SYNC_RETRY_MS);
		expect(
			syncDueAt({ attemptedAt: at }, [
				{ scope: "sync", reason: "token_rejected" },
			]),
		).toBe(t + CHANNEL_SYNC_INTERVAL_MS);
	});

	test("status reads stored data only, and every channel has a next time while the timer runs, Instagram too", () => {
		const now = Date.parse("2026-11-24T12:00:00.000Z");
		const rows = channelSyncStatuses(
			[
				{ id: "a", platform: "youtube", name: "A" },
				{ id: "b", platform: "instagram", name: "B" },
				{ id: "c", platform: "tiktok", name: "C" },
			],
			{
				version: 1,
				channels: [
					{
						channelId: "a",
						videos: [],
						stats: [],
						errors: [{ scope: "analytics", reason: "scope_missing" }],
						sync: {
							attemptedAt: "2026-11-24T10:00:00.000Z",
							syncedAt: "2026-11-24T10:00:00.000Z",
							listed: 3,
							added: 1,
						},
					},
				],
				unmapped: [],
			},
			now,
			true,
		);
		expect(rows[0]).toMatchObject({
			channelId: "a",
			attemptedAt: "2026-11-24T10:00:00.000Z",
			listed: 3,
			added: 1,
			nextAutoAt: "2026-11-24T16:00:00.000Z",
		});
		// never synced: due now, whatever the service
		expect(rows[1]).toMatchObject({ nextAutoAt: iso(now), attemptedAt: null });
		expect(rows[2]?.nextAutoAt).toBe(iso(now));
		expect(rows.some((r) => "auto" in r)).toBe(false);
		expect(
			channelSyncStatuses(
				[{ id: "a", platform: "youtube", name: "A" }],
				null,
				now,
				false,
			)[0]?.nextAutoAt,
		).toBeNull();
	});
});

// What a request that already goes out also carries, and what an answer already received used to drop (#1766).
describe("fields kept from requests that already go out", () => {
	const ttVideo = (i: number) => ({
		id: `70000000000000${String(i).padStart(5, "0")}`,
		title: `Short ${i}`,
		createdAt: Math.floor(clock.t / 1000) - i * 3600,
		views: 100 + i,
		likes: 10,
		comments: 2,
		shares: 1,
	});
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
	const TT_SCOPES = "user.info.basic,user.info.stats,video.upload,video.list";

	test("YouTube: the description, tags, category and languages of the answer already received are kept, with the channel's totals", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytTotals = { views: 98765, videos: 42 };
		fake.catalog.ytVideos = [
			yt("vidFree000001", {
				description: `  Line one\n${"x".repeat(CAPTION_MAX_CHARS + 500)}`,
				tags: ["shorts", " hook ", "", "ai"],
				categoryId: "22",
				defaultLanguage: "ko",
				defaultAudioLanguage: "ko-KR",
			}),
			yt("vidFree000002"),
		];
		const r = await publisher.syncChannel("yt-1", { manual: true });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		const row = analysisOf(store, "yt-1");
		const one = row?.videos.find((v) => v.videoId === "vidFree000001");
		expect(one).toMatchObject({
			tags: ["shorts", "hook", "ai"],
			categoryId: "22",
			defaultLanguage: "ko",
			defaultAudioLanguage: "ko-KR",
		});
		// the text is cut at the caption limit, not stored whole
		expect(one?.caption?.startsWith("Line one")).toBe(true);
		expect(one?.caption).toHaveLength(CAPTION_MAX_CHARS);
		// a video whose answer has none of them gets none of the keys
		const two = row?.videos.find((v) => v.videoId === "vidFree000002");
		for (const key of [
			"tags",
			"caption",
			"categoryId",
			"defaultLanguage",
			"defaultAudioLanguage",
		])
			expect(two).not.toHaveProperty(key);
		expect(row?.stats).toEqual([
			{
				fetchedAt: iso(clock.t),
				followers: 1000,
				totalViews: 98765,
				videoCount: 42,
			},
		]);
	});

	test("YouTube: a video rewritten from a newer answer loses what the answer no longer says, so no old text is kept past the 30-day rule", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytVideos = [
			yt("vidFree000001", {
				description: "First words",
				tags: ["old"],
				categoryId: "22",
			}),
		];
		await publisher.syncChannel("yt-1", { manual: true });
		fake.catalog.ytVideos = [yt("vidFree000001", { categoryId: "24" })];
		clock.t += 6 * HOUR;
		await publisher.syncChannel("yt-1", { manual: true });
		const row = analysisOf(store, "yt-1")?.videos[0];
		expect(row?.categoryId).toBe("24");
		expect(row).not.toHaveProperty("tags");
		expect(row).not.toHaveProperty("caption");
	});

	test("the 30-day rule removes the new YouTube fields with their row and their stat line, and leaves other services alone", () => {
		const { store, channel } = setup();
		channel("yt-1", "youtube");
		channel("tt-1", "tiktok");
		const row = (
			id: string,
			platform: "youtube" | "tiktok",
			over: object,
		): ChannelAnalysis["videos"][number] => ({
			...importedRow(platform === "youtube" ? "yt-1" : "tt-1", {
				platform,
				id: `${platform}:${id}`,
				videoId: id,
				seenAt: ago(40 * DAY),
				observations: [],
				...over,
			}),
		});
		store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "yt-1",
					videos: [
						row("oldYouTube1", "youtube", {
							tags: ["a"],
							caption: "d",
							categoryId: "22",
						}),
						row("newYouTube1", "youtube", {
							seenAt: ago(2 * DAY),
							tags: ["b"],
							caption: "e",
						}),
					],
					stats: [
						{
							fetchedAt: ago(40 * DAY),
							followers: 5,
							totalViews: 9,
							videoCount: 3,
						},
						{
							fetchedAt: ago(2 * DAY),
							followers: 6,
							totalViews: 10,
							videoCount: 4,
						},
					],
					errors: [],
				},
				{
					channelId: "tt-1",
					videos: [row("oldTikTok01", "tiktok", { height: 1920, width: 1080 })],
					stats: [{ fetchedAt: ago(40 * DAY), followers: 7, following: 1 }],
					errors: [],
				},
			],
			unmapped: [],
		});
		store.expireYouTubeData(clock.t);
		const after = store.channelAnalysis();
		const yt1 = after?.channels.find((c) => c.channelId === "yt-1");
		expect(yt1?.videos.map((v) => v.videoId)).toEqual(["newYouTube1"]);
		expect(yt1?.stats).toEqual([
			{ fetchedAt: ago(2 * DAY), followers: 6, totalViews: 10, videoCount: 4 },
		]);
		const tt1 = after?.channels.find((c) => c.channelId === "tt-1");
		expect(tt1?.videos[0]).toMatchObject({ height: 1920, width: 1080 });
		expect(tt1?.stats).toHaveLength(1);
	});

	// 1ecfa56ef: hidden subscribers never erase independently reported totals, and readers keep the last public subscriber count.
	test("every hidden-subscriber sync preserves the latest visible count and the newest channel totals", async () => {
		const { publisher, store, channel } = setup();
		for (const [i, prior] of [undefined, 0, 700].entries()) {
			const id = `yt-hidden-${i}`;
			channel(id, "youtube");
			fake.catalog.ytSubscribers = prior ?? "hidden";
			fake.catalog.ytTotals = { views: 0, videos: 0 };
			await publisher.syncChannel(id, { manual: true });
			for (const [views, videos] of [
				[0, 0],
				[9, 1],
				[1337, 7],
			] as const) {
				clock.t += DAY;
				fake.catalog.ytSubscribers = "hidden";
				fake.catalog.ytTotals = { views, videos };
				await publisher.syncChannel(id, { manual: true });
				const stats = analysisOf(store, id)?.stats ?? [];
				expect(latestChannelStat(stats)).toEqual({
					fetchedAt: iso(clock.t),
					totalViews: views,
					videoCount: videos,
				});
				expect(latestFollowers(stats) ?? null).toBe(prior ?? null);
			}
		}
	});

	test("YouTube: a hidden subscriber count still stores the channel's totals, on a line without followers, and the newest followers stay the old line's", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		fake.catalog.ytSubscribers = "hidden";
		fake.catalog.ytTotals = { views: 1, videos: 1 };
		fake.catalog.ytVideos = [yt("vidFree000001")];
		store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "yt-1",
					videos: [],
					stats: [{ fetchedAt: ago(DAY), followers: 800 }],
					errors: [],
				},
			],
			unmapped: [],
		});
		await publisher.syncChannel("yt-1", { manual: true });
		const stats = analysisOf(store, "yt-1")?.stats ?? [];
		expect(stats).toEqual([
			{ fetchedAt: ago(DAY), followers: 800 },
			{ fetchedAt: iso(clock.t), totalViews: 1, videoCount: 1 },
		]);
		expect(stats[1]).not.toHaveProperty("followers");
		// the line that has the followers is still the one a reader takes them from; the counts are the newest line's
		expect(latestFollowers(stats)).toBe(800);
		expect(latestChannelStat(stats)).toEqual(stats[1] ?? null);
		// a channel that never gave its subscribers has the totals alone
		fake.stop();
		const solo = setup();
		solo.channel("yt-2", "youtube");
		fake.catalog.ytSubscribers = "hidden";
		fake.catalog.ytTotals = { views: 1, videos: 1 };
		fake.catalog.ytVideos = [yt("vidFree000002")];
		await solo.publisher.syncChannel("yt-2", { manual: true });
		expect(analysisOf(solo.store, "yt-2")?.stats).toEqual([
			{ fetchedAt: iso(clock.t), totalViews: 1, videoCount: 1 },
		]);
	});

	test("TikTok: height, width, the AI mark and the embed address, and the account's following, likes and video counts, are kept", async () => {
		const { publisher, store, channel } = setup({ ttScopes: TT_SCOPES });
		channel("tt-1", "tiktok");
		fake.catalog.ttFollowers = 777;
		fake.catalog.ttUser = { following: 12, likes: 3456, videos: 31 };
		fake.catalog.ttVideos = [
			{
				...ttVideo(0),
				height: 1920,
				width: 1080,
				isAigc: false,
				embedLink: "https://www.tiktok.com/embed/v2/7000000000000000000",
			},
			{ ...ttVideo(1), isAigc: true },
			ttVideo(2),
		];
		const r = await publisher.syncChannel("tt-1", { manual: true });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		const row = analysisOf(store, "tt-1");
		expect(row?.videos[0]).toMatchObject({
			height: 1920,
			width: 1080,
			isAigc: false,
			embedLink: "https://www.tiktok.com/embed/v2/7000000000000000000",
		});
		expect(row?.videos[1]).toMatchObject({ isAigc: true });
		expect(row?.videos[1]).not.toHaveProperty("height");
		expect(row?.videos[2]).not.toHaveProperty("isAigc");
		expect(row?.stats).toEqual([
			{
				fetchedAt: iso(clock.t),
				followers: 777,
				following: 12,
				totalLikes: 3456,
				videoCount: 31,
			},
		]);
		// the requests are the ones before: the pages of the list, and one `user/info`
		expect(fake.log.filter((l) => l === "GET /v2/user/info/")).toHaveLength(1);
	});

	// 2104fbc4f (#1766): each reduced-field retry is independently reported while preserving both the list and the follower count.
	test.each(
		(["instagram", "tiktok"] as const).flatMap((platform) =>
			[0, 1, 2, 3].map((mask) => ({ platform, mask })),
		),
	)(
		"$platform reports exactly the field groups it retried (mask $mask)",
		async ({ platform, mask }) => {
			const refused: string[] = [];
			const forward = ((input: string | URL | Request, init?: RequestInit) => {
				const url = new URL(
					input instanceof Request ? input.url : String(input),
				);
				const fields = (url.searchParams.get("fields") ?? "").split(",");
				const list = fields.includes(
					platform === "tiktok" ? "height" : "shortcode",
				);
				const followers = fields.includes(
					platform === "tiktok" ? "following_count" : "follows_count",
				);
				if ((mask & 1 && list) || (mask & 2 && followers)) {
					refused.push(list ? "videos_fields" : "followers_fields");
					const error =
						platform === "tiktok"
							? { code: "invalid_params" }
							: {
									code: 100,
									message: "Tried accessing nonexisting field fixture",
								};
					return Promise.resolve(Response.json({ error }, { status: 400 }));
				}
				return fetch(input, init);
			}) as typeof fetch;
			const { publisher, store, channel } = setup(
				{ ttScopes: TT_SCOPES },
				{ fetch: forward },
			);
			channel("fields", platform);
			fake.catalog.igMedia = [igMedia(0)];
			fake.catalog.ttVideos = [ttVideo(0)];
			const expected = ["videos_fields", "followers_fields"].filter(
				(_scope, i) => mask & (1 << i),
			);
			const sync = await publisher.syncChannel("fields", { manual: true });
			const errors = expected.map((scope) => ({
				scope,
				reason: "fields_rejected",
			}));
			expect(refused).toEqual(expected);
			expect(sync).toMatchObject({
				listed: 1,
				status: mask ? "partial" : "synced",
				errors,
			});
			expect(analysisOf(store, "fields")?.errors).toEqual(errors);
			expect(
				analysisOf(store, "fields")?.stats?.at(-1)?.followers,
			).toBeGreaterThan(0);
		},
	);

	test("TikTok: a service that refuses the added fields still gives the list and the follower count, each asked again once without them", async () => {
		const { publisher, store, channel } = setup({
			ttScopes: TT_SCOPES,
			extraFields: "reject",
		});
		channel("tt-1", "tiktok");
		fake.catalog.ttFollowers = 55;
		fake.catalog.ttUser = { following: 1, likes: 2, videos: 3 };
		fake.catalog.ttVideos = [{ ...ttVideo(0), height: 1920 }];
		const r = await publisher.syncChannel("tt-1", { manual: true });
		// what was read without the added fields is said in `errors`, one entry for each request that was asked again
		expect(r).toMatchObject({
			status: "partial",
			listed: 1,
			errors: [
				{ scope: "videos_fields", reason: "fields_rejected" },
				{ scope: "followers_fields", reason: "fields_rejected" },
			],
		});
		expect(fake.state.extraFieldRefusals).toEqual([
			"POST /v2/video/list/",
			"GET /v2/user/info/",
		]);
		const row = analysisOf(store, "tt-1");
		expect(row?.videos).toHaveLength(1);
		expect(row?.videos[0]).not.toHaveProperty("height");
		expect(row?.stats).toEqual([{ fetchedAt: iso(clock.t), followers: 55 }]);
		// the numbers the list always gave are all there
		expect(row?.videos[0]?.observations[0]?.values).toMatchObject({
			views: 100,
		});
		// the stored `errors` and the status (what the screen and `publish sync status` read) say it too
		expect(row?.errors).toEqual([
			{ scope: "videos_fields", reason: "fields_rejected" },
			{ scope: "followers_fields", reason: "fields_rejected" },
		]);
		const statusErrors = channelSyncStatuses(
			store.state().channels,
			store.channelAnalysis(),
			clock.t,
			true,
		)[0]?.errors;
		expect(statusErrors).toEqual(row?.errors);
	});

	test("Instagram: the shortcode, reel flag, picture address (not a video's), audio type and AI mark, and the account's following and post counts, are kept", async () => {
		const { publisher, store, channel } = setup();
		channel("ig-1", "instagram");
		fake.catalog.igUser = { follows: 88, media: 140 };
		fake.catalog.igMedia = [
			igMedia(0, {
				shortcode: "Cabc123XYZ",
				isSharedToFeed: true,
				mediaUrl: "https://scontent.cdninstagram.com/video.mp4",
				mediaAudioType: "ORIGINAL_SOUND",
				isAiGenerated: false,
			}),
			igMedia(1, {
				productType: "FEED",
				mediaType: "IMAGE",
				shortcode: "Cdef456",
				mediaUrl: "https://scontent.cdninstagram.com/picture.jpg",
			}),
			igMedia(2, { productType: "FEED", mediaType: "IMAGE" }),
		];
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		const row = analysisOf(store, "ig-1");
		const by = (i: number) =>
			row?.videos.find((v) => v.videoId === igMedia(i).id);
		expect(by(0)).toMatchObject({
			shortcode: "Cabc123XYZ",
			isSharedToFeed: true,
			mediaAudioType: "ORIGINAL_SOUND",
			isAiGenerated: false,
		});
		// a video's `media_url` is the file: not kept
		expect(by(0)).not.toHaveProperty("mediaUrl");
		expect(by(1)).toMatchObject({
			shortcode: "Cdef456",
			mediaUrl: "https://scontent.cdninstagram.com/picture.jpg",
		});
		expect(by(2)).not.toHaveProperty("shortcode");
		expect(row?.stats).toEqual([
			{
				fetchedAt: iso(clock.t),
				followers: 321,
				following: 88,
				videoCount: 140,
			},
		]);
	});

	test("Instagram: a service that refuses the added fields still gives the list and the follower count; the bound grows by the two asks again, and only then", async () => {
		const { publisher, store, channel } = setup({ extraFields: "reject" });
		channel("ig-1", "instagram");
		fake.catalog.igUser = { follows: 1, media: 2 };
		fake.catalog.igMedia = [igMedia(0, { shortcode: "Cabc123XYZ" })];
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r).toMatchObject({
			status: "partial",
			listed: 1,
			errors: [
				{ scope: "videos_fields", reason: "fields_rejected" },
				{ scope: "followers_fields", reason: "fields_rejected" },
			],
		});
		expect(fake.state.extraFieldRefusals).toEqual([
			"GET /graph/<ig-user>/media",
			"GET /graph/<ig-user>",
		]);
		const row = analysisOf(store, "ig-1");
		expect(row?.videos[0]).not.toHaveProperty("shortcode");
		// the reel's insights were read all the same
		expect(row?.videos[0]?.observations[0]?.values).toMatchObject({
			views: 900,
		});
		expect(row?.stats).toEqual([{ fetchedAt: iso(clock.t), followers: 321 }]);
		const graph = fake.log.filter((l) => l.includes("/graph/")).length;
		expect(graph).toBe(
			2 +
				INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL +
				INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS +
				INSTAGRAM_SYNC_FALLBACK_REQUESTS +
				// the comments of the one post that has any (#1771)
				1,
		);
		// where nothing is refused the sync does not use the asks again
		fake.stop();
		const again = setup();
		again.channel("ig-2", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		const clean = await again.publisher.syncChannel("ig-2", { manual: true });
		expect(clean).toMatchObject({ status: "synced", errors: [] });
		expect(
			fake.log.filter((l) => l.includes("/graph/")).length,
		).toBeLessThanOrEqual(
			INSTAGRAM_SYNC_REQUESTS_MAX - INSTAGRAM_SYNC_FALLBACK_REQUESTS,
		);
	});

	test("Instagram: the worst case, every added field refused, fifteen reels with insights and every account insight due, is exactly the bound the screen and the CLI say", async () => {
		const { publisher, channel } = setup({ extraFields: "reject" });
		channel("ig-1", "instagram");
		fake.catalog.igMedia = Array.from({ length: 17 }, (_, i) =>
			igMedia(i, { timestamp: ago(DAY * (i + 1)) }),
		);
		await publisher.syncChannel("ig-1", { manual: true });
		expect(fake.log.filter((l) => l.includes("/graph/"))).toHaveLength(
			INSTAGRAM_SYNC_REQUESTS_MAX,
		);
	});

	test("TikTok: a missing scope is not asked again; Instagram's permission refusal is asked once more without the added fields, then reported as it is", async () => {
		const a = setup({ ttScopes: TT_SCOPES, ttList: "scope_missing" });
		a.channel("tt-1", "tiktok");
		await a.publisher.syncChannel("tt-1", { manual: true });
		expect(fake.log.filter((l) => l === "POST /v2/video/list/")).toHaveLength(
			1,
		);
		fake.stop();
		// the list is refused for the permission whatever it names: asked again without the added fields, refused again, and
		// the sync says the real reason, not the fields
		const b = setup({ igMedia: "permission" });
		b.channel("ig-1", "instagram");
		const r = await b.publisher.syncChannel("ig-1", { manual: true });
		expect(
			fake.log.filter((l) => l.includes("/graph/17841400000000001/media")),
		).toHaveLength(2);
		expect(r).toMatchObject({
			status: "failed",
			error: { code: "scope_missing" },
		});
		expect(JSON.stringify(r)).not.toContain("fields_rejected");
	});

	// 1ecfa56ef (#1766): a service error other than unknown fields is terminal, regardless of catalog size or manual refresh.
	test.each([0, 1, 11, 25])(
		"a refused TikTok list of %i rows is requested only once",
		async (size) => {
			const { publisher, channel } = setup({
				ttScopes: TT_SCOPES,
				extraFields: "other",
			});
			channel("tt-1", "tiktok");
			fake.catalog.ttVideos = Array.from({ length: size }, (_, i) =>
				ttVideo(i),
			);
			for (const manual of [true, false]) {
				fake.log.length = 0;
				const r = await publisher.syncChannel("tt-1", { manual });
				expect(r.status).toBe("failed");
				expect(
					fake.log.filter((s) => s === "POST /v2/video/list/"),
				).toHaveLength(1);
				expect(JSON.stringify(r)).not.toContain("fields_rejected");
			}
		},
	);
	test("a refusal that is not the added fields is not sent again, and is not called `fields_rejected` (Graph code 2, TikTok `invalid_request`)", async () => {
		const ig = setup({ extraFields: "other" });
		ig.channel("ig-1", "instagram");
		fake.catalog.igMedia = [igMedia(0)];
		const a = await ig.publisher.syncChannel("ig-1", { manual: true });
		// the list asked once, with the added fields, and failed as itself: nothing was read, nothing was asked again
		expect(fake.log.filter((l) => l.includes("/graph/"))).toHaveLength(1);
		expect(a).toMatchObject({ status: "failed", error: { code: "refused" } });
		expect(JSON.stringify(a)).not.toContain("fields_rejected");
		expect(analysisOf(ig.store, "ig-1")?.errors).toMatchObject([
			{ scope: "sync", reason: "refused" },
		]);
		fake.stop();
		const tt = setup({ ttScopes: TT_SCOPES, extraFields: "other" });
		tt.channel("tt-1", "tiktok");
		fake.catalog.ttVideos = [ttVideo(0)];
		const b = await tt.publisher.syncChannel("tt-1", { manual: true });
		expect(fake.log.filter((l) => l === "POST /v2/video/list/")).toHaveLength(
			1,
		);
		expect(b).toMatchObject({
			status: "failed",
			error: { code: "bad_request" },
		});
		expect(JSON.stringify(b)).not.toContain("fields_rejected");
	});

	test("TikTok: a later page that fails for another reason keeps the fields of the list and fails the sync; an invalid_params one reads that page without them", async () => {
		const many = setup({ ttScopes: TT_SCOPES, ttListPage2: "invalid_request" });
		many.channel("tt-1", "tiktok");
		fake.catalog.ttVideos = Array.from({ length: 25 }, (_, i) => ttVideo(i));
		const a = await many.publisher.syncChannel("tt-1", { manual: true });
		// page one, then page two once: the second page was not asked again with the fields taken out
		expect(fake.state.ttListCursors).toEqual([undefined, 20]);
		expect(a).toMatchObject({
			status: "failed",
			error: { code: "bad_request" },
		});
		expect(JSON.stringify(a)).not.toContain("fields_rejected");
		fake.stop();
		const bad = setup({ ttScopes: TT_SCOPES, ttListPage2: "invalid_params" });
		bad.channel("tt-1", "tiktok");
		fake.catalog.ttVideos = Array.from({ length: 25 }, (_, i) => ttVideo(i));
		const b = await bad.publisher.syncChannel("tt-1", { manual: true });
		expect(fake.state.ttListCursors).toEqual([undefined, 20, 20]);
		expect(b).toMatchObject({ listed: 25 });
		expect(b.errors).toContainEqual({
			scope: "videos_fields",
			reason: "fields_rejected",
		});
	});

	test("Instagram: a permission refusal of the list and of the account request is asked again without the added fields; the real list still comes, and the sync says which part was left out and why", async () => {
		const { publisher, store, channel } = setup({ extraFields: "permission" });
		channel("ig-1", "instagram");
		fake.catalog.igUser = { follows: 1, media: 2 };
		fake.catalog.igMedia = [igMedia(0, { shortcode: "Cabc123XYZ" })];
		const r = await publisher.syncChannel("ig-1", { manual: true });
		expect(r).toMatchObject({
			status: "partial",
			listed: 1,
			errors: [
				{ scope: "videos_fields", reason: "scope_missing" },
				{ scope: "followers_fields", reason: "scope_missing" },
			],
		});
		expect(fake.state.extraFieldRefusals).toEqual([
			"GET /graph/<ig-user>/media",
			"GET /graph/<ig-user>",
		]);
		const row = analysisOf(store, "ig-1");
		expect(row?.videos).toHaveLength(1);
		expect(row?.videos[0]).not.toHaveProperty("shortcode");
		expect(row?.stats).toEqual([{ fetchedAt: iso(clock.t), followers: 321 }]);
		// the same asks as for a refused field, so the bound already counts them
		expect(
			fake.log.filter((l) => l.includes("/graph/")).length,
		).toBeLessThanOrEqual(INSTAGRAM_SYNC_REQUESTS_MAX);
	});

	test("the sync status gives no counts for a channel the policy withholds (a YouTube channel whose token is gone), and a shown channel's stay (#336)", async () => {
		const { publisher, store, channel } = setup({ ttScopes: TT_SCOPES });
		channel("yt-1", "youtube");
		channel("tt-1", "tiktok");
		fake.catalog.ytVideos = [yt("vidFree000001")];
		fake.catalog.ttVideos = [ttVideo(0)];
		await publisher.syncChannel("yt-1", { manual: true });
		await publisher.syncChannel("tt-1", { manual: true });
		const asked: string[] = [];
		const status = (shown: (c: Pick<Channel, "id" | "platform">) => boolean) =>
			channelSyncStatuses(
				store.state().channels,
				store.channelAnalysis(),
				clock.t,
				true,
				(c) => {
					asked.push(c.id);
					return shown(c);
				},
			);
		const open = status(() => true);
		expect(open.map((c) => c.counts !== null)).toEqual([true, true]);
		const closed = status((c) => c.platform !== "youtube");
		expect(closed.find((c) => c.channelId === "yt-1")?.counts).toBeNull();
		expect(closed.find((c) => c.channelId === "tt-1")?.counts).not.toBeNull();
		// the policy is asked only for a channel that has numbers to show
		asked.length = 0;
		store.saveChannelAnalysis({
			version: 1,
			channels: [{ channelId: "yt-1", videos: [], stats: [], errors: [] }],
			unmapped: [],
		});
		status(() => false);
		expect(asked).toEqual([]);
	});

	test("an old file with none of the new keys is read and merged, and a row keeps the keys it already has", async () => {
		const { publisher, store, channel } = setup({ ttScopes: TT_SCOPES });
		channel("tt-1", "tiktok");
		fake.catalog.ttVideos = [ttVideo(0)];
		store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "tt-1",
					videos: [
						importedRow("tt-1", {
							platform: "tiktok",
							id: `tiktok:${ttVideo(0).id}`,
							videoId: ttVideo(0).id,
							height: 1280,
							someOldKey: "kept",
						}),
					],
					stats: [{ fetchedAt: ago(3 * DAY), followers: 100 }],
					errors: [],
				},
			],
			unmapped: [],
		});
		await publisher.syncChannel("tt-1", { manual: true });
		const row = analysisOf(store, "tt-1");
		// the service said nothing about the height this time: the stored one stays, so does an unknown key
		expect(row?.videos[0]).toMatchObject({ height: 1280, someOldKey: "kept" });
		expect(row?.stats[0]).toEqual({ fetchedAt: ago(3 * DAY), followers: 100 });
		expect(row?.stats[1]?.followers).toBe(250);
	});

	test("the status of a channel carries its newest counts, and null before any was read", async () => {
		const { publisher, store, channel } = setup({ ttScopes: TT_SCOPES });
		channel("tt-1", "tiktok");
		fake.catalog.ttUser = { following: 4, likes: 5, videos: 6 };
		fake.catalog.ttVideos = [ttVideo(0)];
		const before = channelSyncStatuses(
			store.state().channels,
			store.channelAnalysis(),
			clock.t,
			true,
		);
		expect(before[0]?.counts).toBeNull();
		await publisher.syncChannel("tt-1", { manual: true });
		clock.t += HOUR;
		fake.catalog.ttFollowers = 260;
		await publisher.syncChannel("tt-1", { manual: true });
		const after = channelSyncStatuses(
			store.state().channels,
			store.channelAnalysis(),
			clock.t,
			true,
		);
		expect(after[0]?.counts).toEqual({
			fetchedAt: iso(clock.t),
			followers: 260,
			following: 4,
			totalLikes: 5,
			videoCount: 6,
		});
	});
});

describe("posts gone from the channel (#2792)", () => {
	const NOW = Date.UTC(2026, 4, 30);
	const day = (d: number) => iso(Date.UTC(2026, 4, d));
	const row = (
		videoId: string,
		publishedAt: string,
		over: Partial<ChannelAnalysis["videos"][number]> = {},
	): ChannelAnalysis["videos"][number] => ({
		id: `instagram:${videoId}`,
		platform: "instagram",
		videoId,
		channelId: "ig-1",
		title: videoId,
		publishedAt,
		seenAt: publishedAt,
		observations: [],
		retention: [],
		...over,
	});
	const stored = (videos: ChannelAnalysis["videos"]): ChannelAnalysis => ({
		channelId: "ig-1",
		videos,
		stats: [],
		errors: [],
	});
	const listed = (
		ids: readonly string[],
		reach: number,
		videosRead = true,
	): ChannelRead => ({
		videos: [],
		listedIds: ids,
		videosRead,
		reach,
		errors: [],
	});
	const merge = (
		prev: ChannelAnalysis,
		read: ChannelRead,
		recorded: readonly RecordedPost[] = [],
	) =>
		mergeChannelRead(prev, read, {
			channelId: "ig-1",
			platform: "instagram",
			now: NOW,
			manual: true,
			recorded,
		}).row;
	const marked = (analysis: ChannelAnalysis | undefined) =>
		analysis?.videos.filter((v) => v.missing).map((v) => v.videoId);

	test("a list reaches everything when complete, a cut one back to the newest of its last five, and nothing when it runs oldest first or lacks a time", () => {
		const listed = Array.from({ length: 10 }, (_, i) => day(20 - i));
		const fifthFromEnd = Date.parse(day(15));
		expect(listReach(listed, false)).toBe(fifthFromEnd);
		expect(listReach(listed.toReversed(), true)).toBe(Number.NEGATIVE_INFINITY);
		// posts standing above their place: three at the front, one in the middle
		const moved = [day(1), day(2), day(3), ...listed];
		moved.splice(7, 0, day(4));
		expect(listReach(moved, false)).toBe(fifthFromEnd);
		// a list shorter than the two ends: the same posts are both, which is not oldest first
		expect(listReach([day(9), day(3)], false)).toBe(Date.parse(day(9)));
		// one such post in the last place takes the reach no further back than the next of the five
		expect(listReach([...listed, day(2)], false)).toBe(Date.parse(day(14)));
		for (const times of [
			listed.toReversed(),
			[day(9), undefined, day(3)],
			[day(9), "soon"],
			[],
		])
			expect(listReach(times, false)).toBe(Number.POSITIVE_INFINITY);
	});

	test("only a row newer than the reach is marked, it stays marked once newer posts push it out, and a list that names it takes the mark off", () => {
		const before = stored([
			row("older", day(1)),
			row("edge", day(5)),
			row("gone", day(7)),
			row("there", day(9)),
		]);
		expect(merge(before, listed([], 0, false)).videos).toEqual(before.videos);
		const first = merge(before, listed(["there"], Date.parse(day(5))));
		expect(marked(first)).toEqual(["gone"]);
		// the next list no longer reaches back to the post: the mark stays
		const later = merge(first, listed(["new"], Date.parse(day(20))));
		expect(marked(later)).toEqual(["gone"]);
		// named, though no row of this read is made from it (a YouTube id `videos.list` skips)
		const back = merge(later, listed(["gone"], Date.parse(day(20))));
		expect(marked(back)).toEqual([]);
		expect(back.videos.every((v) => !("missing" in v))).toBe(true);
	});

	test("a YouTube list cut short marks nothing, a whole one marks what it lacks", async () => {
		const details = new Map(
			["vidReach00001", "vidReach00002"].map((id, i) => [
				id,
				{ title: id, publishedAt: day(9 - i), values: {} },
			]),
		);
		// not listed and public since after everything that is: an old private upload can stand past the cut like this
		const before = stored([
			{ ...row("vidPast000001", day(20)), platform: "youtube" },
		]);
		const markedBy = async (complete: boolean) => {
			const read = await readYouTube({
				yt: {
					uploads: async () => ({
						channelId: YT_ACCOUNT,
						ids: [...details.keys()],
						complete,
					}),
					videoDetails: async () => details,
					topVideos: async () => "scope_missing",
				} as unknown as YouTube,
				accessToken: "token",
				accountId: YT_ACCOUNT,
				now: NOW,
				tables: false,
			});
			return marked(
				mergeChannelRead(before, read, {
					channelId: "ig-1",
					platform: "youtube",
					now: NOW,
					manual: true,
				}).row,
			);
		};
		expect(await markedBy(false)).toEqual([]);
		expect(await markedBy(true)).toEqual(["vidPast000001"]);
	});

	const reel = (n: number, ageHours: number) => ({
		id: `1791000${String(n).padStart(5, "0")}`,
		caption: `Reel ${n}`,
		productType: "REELS" as const,
		mediaType: "VIDEO" as const,
		timestamp: ago(ageHours * HOUR),
		likes: 1,
		comments: 0,
	});

	test("Instagram lists only the newest 50, and a recent post it stops naming is still marked", async () => {
		const { publisher, store, channel } = setup();
		channel("ig-1", "instagram");
		const posts = Array.from({ length: 53 }, (_, i) => reel(i, i + 1));
		fake.catalog.igMedia = posts;
		await publisher.syncChannel("ig-1", { manual: true });
		expect(marked(analysisOf(store, "ig-1"))).toEqual([]);
		const deleted = posts[3]?.id as string;
		fake.catalog.igMedia = posts.filter((p) => p.id !== deleted);
		await publisher.syncChannel("ig-1", { manual: true });
		expect(marked(analysisOf(store, "ig-1"))).toEqual([deleted]);
		// fifty newer posts push it out of the list: it stays marked, and nothing that fell out with it is marked
		fake.catalog.igMedia = [
			...Array.from({ length: 50 }, (_, i) => reel(100 + i, (i + 1) / 100)),
			...fake.catalog.igMedia,
		];
		await publisher.syncChannel("ig-1", { manual: true });
		expect(marked(analysisOf(store, "ig-1"))).toEqual([deleted]);
	});

	/** An Instagram channel whose 53 reels were synced once, an hour apart, the newest 50 of them listed. */
	const syncedReels = async () => {
		const { publisher, store, channel } = setup();
		channel("ig-1", "instagram");
		const posts = Array.from({ length: 53 }, (_, i) => reel(i, i + 1));
		fake.catalog.igMedia = posts;
		await publisher.syncChannel("ig-1", { manual: true });
		const resync = async (media: typeof posts) => {
			fake.catalog.igMedia = media;
			await publisher.syncChannel("ig-1", { manual: true });
			return marked(analysisOf(store, "ig-1"));
		};
		return { posts, resync };
	};

	test("old posts standing at the front and in the middle of Instagram's list do not stop the marking", async () => {
		const { posts, resync } = await syncedReels();
		const deleted = posts[3]?.id as string;
		const left = posts.filter((p) => p.id !== deleted);
		expect(
			await resync([
				reel(90, 900),
				reel(91, 901),
				reel(92, 902),
				...left.slice(0, 20),
				reel(93, 800),
				...left.slice(20),
			]),
		).toEqual([deleted]);
	});

	test("an old post moved into the last place of Instagram's list marks no live post behind the cut", async () => {
		const { posts, resync } = await syncedReels();
		expect(
			await resync([...posts.slice(0, 49), reel(90, 900), ...posts.slice(49)]),
		).toEqual([]);
	});

	test("an Instagram list cut short that runs oldest first marks nothing", async () => {
		const { posts, resync } = await syncedReels();
		// the newest three are what the cut takes, and they are live
		expect(await resync(posts.toReversed())).toEqual([]);
	});

	test("TikTok's list of the newest 100 marks a recent video it stops naming", async () => {
		const { publisher, store, channel } = setup();
		channel("tt-1", "tiktok");
		const videos = Array.from({ length: 104 }, (_, i) => ({
			id: `70000000000001${String(i).padStart(5, "0")}`,
			title: `Short ${i}`,
			createdAt: Math.floor(clock.t / 1000) - (i + 1) * 3600,
			views: 1,
			likes: 0,
			comments: 0,
			shares: 0,
		}));
		fake.catalog.ttVideos = videos;
		await publisher.syncChannel("tt-1", { manual: true });
		const deleted = videos[3]?.id as string;
		fake.catalog.ttVideos = videos.filter((v) => v.id !== deleted);
		await publisher.syncChannel("tt-1", { manual: true });
		expect(marked(analysisOf(store, "tt-1"))).toEqual([deleted]);
	});

	/** A channel with eight posts an hour apart, and syncs of it that the service answers with `named` and its own count. */
	const syncedEight = async (platform: Channel["platform"]) => {
		const { publisher, store, channel } = setup({
			ttScopes: "user.info.basic,user.info.stats,video.upload,video.list",
		});
		channel("c-1", platform);
		const count = (posts: number | undefined) => {
			if (posts === undefined) {
				delete fake.catalog.ytTotals;
				delete fake.catalog.igUser;
				delete fake.catalog.ttUser;
				return;
			}
			fake.catalog.ytTotals = { views: 1, videos: posts };
			fake.catalog.igUser = { follows: 1, media: posts };
			fake.catalog.ttUser = { following: 1, likes: 1, videos: posts };
		};
		const catalog = {
			youtube: () => fake.catalog.ytVideos,
			instagram: () => fake.catalog.igMedia,
			tiktok: () => fake.catalog.ttVideos,
		}[platform] as () => { id: string }[];
		const hours = Array.from({ length: 8 }, (_, i) => i + 1);
		const posts: { id: string }[] =
			platform === "youtube"
				? hours.map((h) =>
						yt(`vidEight0000${h}`, { publishedAt: ago(h * HOUR) }),
					)
				: platform === "instagram"
					? hours.map((h) => reel(h, h))
					: hours.map((h) => ({
							id: `700000000000000000${h}`,
							title: `Short ${h}`,
							createdAt: Math.floor(clock.t / 1000) - h * 3600,
							views: 1,
							likes: 0,
							comments: 0,
							shares: 0,
						}));
		/** A post this computer sent three days ago that no list ever named. */
		const record = () =>
			store.saveRecord(published("c-1", platform, "17929999999"));
		const sync = async (named: { id: string }[], counted?: number) => {
			catalog().splice(0, Number.POSITIVE_INFINITY, ...named);
			count(counted);
			const { status } = await publisher.syncChannel("c-1", { manual: true });
			expect(status).toBe("synced");
			const analysis = analysisOf(store, "c-1");
			return { rows: marked(analysis), posts: analysis?.missingPosts };
		};
		return { posts, record, sync, ids: posts.map((post) => post.id) };
	};

	test("a list without a next page is whole only when it holds as many posts as the service counts", () => {
		expect(listIsWhole(true, 8, 8)).toBe(true);
		// the service's count can leave out what its list holds (a private YouTube upload)
		expect(listIsWhole(true, 8, 5)).toBe(true);
		expect(listIsWhole(true, 7, 8)).toBe(false);
		expect(listIsWhole(false, 50, 50)).toBe(false);
		// an empty list is believed of a channel the service counts nothing in
		expect(listIsWhole(true, 0, 0)).toBe(true);
		expect(listIsWhole(true, 0, undefined)).toBe(false);
		expect(listIsWhole(true, 1, undefined)).toBe(true);
	});

	for (const platform of ["youtube", "instagram", "tiktok"] as const) {
		test(`${platform}: an empty answer marks no post, unless the service counts none`, async () => {
			const { posts, record, sync, ids } = await syncedEight(platform);
			const none = { rows: [], posts: undefined };
			expect(await sync(posts, 8)).toEqual(none);
			record();
			expect(await sync([], 8)).toEqual(none);
			// the count was not read either
			expect(await sync([])).toEqual(none);
			expect(await sync([], 0)).toEqual({
				rows: ids,
				posts: ["17929999999"],
			});
		});

		test(`${platform}: an answer shorter than the service's count marks no post past its end`, async () => {
			const { posts, sync, ids } = await syncedEight(platform);
			await sync(posts, 8);
			// six of the eight, and the newest but one is really gone
			const short = posts.slice(0, 7).filter((_, i) => i !== 1);
			const { rows } = await sync(short, 8);
			expect(rows).toEqual(platform === "youtube" ? [] : [ids[1] as string]);
			// the count agrees again: what the list lacks is gone
			const whole = posts.filter((_, i) => i !== 1);
			expect((await sync(whole, 7)).rows).toEqual([ids[1] as string]);
		});
	}

	test("a published post that has no row is kept by its id once it is a day old and inside the reach, until a list names it", () => {
		const recorded = [
			{ postId: "deleted", sentAt: iso(NOW - DAY) },
			{ postId: "young", sentAt: iso(NOW - DAY + 1) },
			{ postId: "beyond", sentAt: day(5) },
			{ postId: "named", sentAt: day(20) },
			{ postId: "rowed", sentAt: day(20) },
		];
		const before = stored([row("rowed", day(20))]);
		const first = merge(
			before,
			listed(["named"], Date.parse(day(5))),
			recorded,
		);
		expect(first.missingPosts).toEqual(["deleted"]);
		expect(marked(first)).toEqual(["rowed"]);
		// kept when the list no longer reaches back to it, and a list that was not read changes nothing
		const later = merge(first, listed([], Date.parse(day(29))), recorded);
		expect(later.missingPosts).toEqual(["deleted"]);
		expect(
			merge(later, listed(["deleted"], 0, false), recorded).missingPosts,
		).toEqual(["deleted"]);
		const back = merge(later, listed(["deleted"], Date.parse(day(29))));
		expect("missingPosts" in back).toBe(false);
	});

	const published = (
		channelId: string,
		platform: Channel["platform"],
		postId: string,
		over: Partial<PublishRecord> = {},
	): PublishRecord => ({
		id: `pub_${postId}`,
		project: "",
		channelId,
		platform,
		filename: "",
		sha256: "",
		bytes: 0,
		title: postId,
		privacy: "public",
		status: "complete",
		postId,
		approval: "",
		createdAt: ago(3 * DAY),
		...over,
	});

	test("a sync judges YouTube records of every visibility by the time they went out", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		for (const record of [
			published("yt-1", "youtube", "vidPublic0001"),
			published("yt-1", "youtube", "vidPrivate001", { privacy: "private" }),
			published("yt-1", "youtube", "vidFailed0001", { status: "failed" }),
			// made three days ago to go out an hour ago
			published("yt-1", "youtube", "vidLater00001", {
				publishAt: ago(HOUR),
			}),
		])
			store.saveRecord(record);
		fake.catalog.ytVideos = [yt("vidOther00001")];
		await publisher.syncChannel("yt-1", { manual: true });
		expect(analysisOf(store, "yt-1")?.missingPosts?.toSorted()).toEqual([
			"vidPrivate001",
			"vidPublic0001",
		]);
		fake.catalog.ytVideos.push(yt("vidPublic0001"));
		await publisher.syncChannel("yt-1", { manual: true });
		expect(analysisOf(store, "yt-1")?.missingPosts).toEqual(["vidPrivate001"]);
	});

	test("a sync judges only public records elsewhere, and a damaged record file does not fail it", async () => {
		const { dir, publisher, store, channel } = setup();
		channel("ig-1", "instagram");
		store.saveRecord(published("ig-1", "instagram", "17920000001"));
		store.saveRecord(
			published("ig-1", "instagram", "17920000002", { privacy: "private" }),
		);
		fake.catalog.igMedia = [reel(1, 1)];
		writeFileSync(join(dir, "publishing", "records", "broken.json"), "{");
		const failed = await publisher.syncChannel("ig-1", { manual: true });
		expect(failed.status).not.toBe("failed");
		expect(analysisOf(store, "ig-1")?.missingPosts).toBeUndefined();
		rmSync(join(dir, "publishing", "records", "broken.json"));
		await publisher.syncChannel("ig-1", { manual: true });
		expect(analysisOf(store, "ig-1")?.missingPosts).toEqual(["17920000001"]);
	});

	test("the 30-day cut keeps the listed ids, and a marked YouTube row it takes is listed by its id at the next sync", async () => {
		const { publisher, store, channel } = setup();
		channel("yt-1", "youtube");
		for (const id of ["vidPublic0001", "vidNeverSeen1"])
			store.saveRecord(published("yt-1", "youtube", id));
		fake.catalog.ytVideos = [yt("vidPublic0001"), yt("vidOther00001")];
		await publisher.syncChannel("yt-1", { manual: true });
		fake.catalog.ytVideos = [yt("vidOther00001")];
		await publisher.syncChannel("yt-1", { manual: true });
		expect(marked(analysisOf(store, "yt-1"))).toEqual(["vidPublic0001"]);
		clock.t += 31 * DAY;
		publisher.expireStoredData(clock.t);
		expect(analysisOf(store, "yt-1")?.videos).toEqual([]);
		expect(analysisOf(store, "yt-1")?.missingPosts).toEqual(["vidNeverSeen1"]);
		await publisher.syncChannel("yt-1", { manual: true });
		expect(analysisOf(store, "yt-1")?.missingPosts?.toSorted()).toEqual([
			"vidNeverSeen1",
			"vidPublic0001",
		]);
	});
});
