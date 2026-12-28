// The daemon's channel analysis sync (glossary 동기화, #1674): what the timer syncs and when (YouTube and TikTok, never
// Instagram), what a person's press does, one sync per channel at a time, and the routes. The services are the fake
// platform server on 127.0.0.1; nothing real is called, and the keychain is a memory vault.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CHANNEL_SYNC_INTERVAL_MS,
	CHANNEL_SYNC_RETRY_MS,
	type Channel,
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
	INSTAGRAM_SYNC_REQUESTS_MAX,
	MemoryVault,
	mergeInsights,
	Publisher,
	saveCredentials,
} from "@fishcut/core/publishing";
import {
	CANARY,
	type FakeServer,
	startFakePlatforms,
} from "../../../packages/core/publishing/test/fake-platform-server.ts";
import { Daemon } from "../src/daemon.ts";
import {
	ChannelSync,
	channelSyncRoute,
} from "../src/publishing/channel-sync.ts";
import { publishFailure } from "../src/publishing/publishing.ts";

const dirs: string[] = [];
let fake: FakeServer;
let sync: ChannelSync | undefined;
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
afterEach(() => {
	sync?.stop();
	fake?.stop();
});

const clock = { t: Date.parse("2026-11-24T09:00:00.000Z") };

function setup(
	options: ConstructorParameters<typeof ChannelSync>[1] = {},
	modes: Parameters<typeof startFakePlatforms>[0] = {},
) {
	clock.t = Date.parse("2026-11-24T09:00:00.000Z");
	fake = startFakePlatforms(modes);
	const dir = mkdtempSync(join(tmpdir(), "fishcut-channel-sync-"));
	dirs.push(dir);
	const vault = new MemoryVault();
	const publisher = new Publisher({
		dir: join(dir, "publishing"),
		vault,
		now: () => clock.t,
		env: {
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
		} as NodeJS.ProcessEnv,
	});
	const add = (id: string, platform: Channel["platform"]) => {
		publisher.store.saveChannel({
			id,
			platform,
			name: `${platform}-${id}`,
			createdAt: "2026-10-01T00:00:00.000Z",
		});
		saveCredentials(
			vault,
			id,
			platform === "youtube"
				? {
						platform,
						channelId: "UCfakechannel0001",
						refreshToken: CANARY.ytRefresh,
						app: "own",
					}
				: platform === "tiktok"
					? {
							platform,
							channelId: "tt-open-1",
							refreshToken: CANARY.ttRefresh1,
							app: "own",
						}
					: {
							platform,
							channelId: "17841400000000001",
							pageId: "page1",
							pageToken: CANARY.igPage,
							app: "own",
						},
		);
	};
	fake.catalog.ytVideos = [
		{
			id: "vidOne000001",
			title: "One",
			publishedAt: new Date(clock.t - 86_400_000).toISOString(),
			privacy: "public",
			views: 10,
			likes: 1,
			comments: 0,
			seconds: 30,
			report: { seconds: 10, percent: 50 },
		},
	];
	fake.catalog.ttVideos = [
		{
			id: "7000000000000000001",
			title: "t",
			createdAt: Math.floor(clock.t / 1000) - 3600,
			views: 5,
			likes: 1,
			comments: 0,
			shares: 0,
		},
	];
	fake.catalog.igMedia = [
		{
			id: "179000000001",
			caption: "c",
			productType: "REELS",
			mediaType: "VIDEO",
			timestamp: new Date(clock.t - 86_400_000).toISOString(),
			likes: 3,
			comments: 1,
		},
	];
	sync = new ChannelSync(publisher, {
		now: () => clock.t,
		auto: false,
		gapMs: 0,
		...options,
	});
	return { publisher, add, dir };
}
const graph = () => fake.log.filter((l) => l.includes("/graph/"));
// Instagram's first read of the one reel: the list, the followers, the reel's insights, every account insight and the comments
// of the one post that has any (#1771). A later read the same day (a press too) asks the account insights no more: they keep
// their cadence (about a day, a week); a person's press asks the comments again, the timer once a day.
const INSTAGRAM_FIRST_READ =
	2 +
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL +
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS +
	1;
const INSTAGRAM_LATER_READ = 2 + INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL + 1;

describe("what the timer syncs", () => {
	test("every connected channel that is due: YouTube, TikTok and Instagram (#1750)", async () => {
		const { add, publisher } = setup();
		add("yt", "youtube");
		add("tt", "tiktok");
		add("ig", "instagram");
		await sync?.syncDue();
		// Instagram's list, the followers, the insights of its one reel and of the account: no more than the bound
		expect(graph()).toHaveLength(INSTAGRAM_FIRST_READ);
		expect(graph().length).toBeLessThanOrEqual(INSTAGRAM_SYNC_REQUESTS_MAX);
		expect(fake.log.some((l) => l.includes("/youtube/v3/"))).toBe(true);
		expect(fake.log.some((l) => l.includes("/v2/video/list/"))).toBe(true);
		const rows = publisher.store.channelAnalysis()?.channels;
		expect(rows?.map((c) => c.channelId).sort()).toEqual(["ig", "tt", "yt"]);
		// the timer's sync is not a person's: an old video's observation is not forced
		expect(rows?.every((c) => c.sync?.attemptedAt)).toBe(true);
	});

	test("a channel that was synced is not synced again before six hours, then it is", async () => {
		const { add } = setup();
		add("yt", "youtube");
		await sync?.syncDue();
		const reads = () => fake.state.ytDetailCalls;
		expect(reads()).toBe(1);
		clock.t += CHANNEL_SYNC_INTERVAL_MS - 60_000;
		await sync?.syncDue();
		expect(reads()).toBe(1);
		clock.t += 120_000;
		await sync?.syncDue();
		expect(reads()).toBe(2);
	});

	test("after a failure that may pass it tries again in an hour; after one a person must fix, in six", async () => {
		const { add } = setup({}, { ytData: "server_error" });
		add("yt", "youtube");
		add("tt", "tiktok");
		fake.modes.ttList = "scope_missing";
		await sync?.syncDue();
		const listed = () =>
			fake.log.filter((l) => l === "GET /youtube/v3/channels").length;
		expect(listed()).toBe(1);
		clock.t += CHANNEL_SYNC_RETRY_MS + 1000;
		fake.modes.ytData = "ok";
		await sync?.syncDue();
		// the service failure (YouTube) came back in an hour; TikTok's refused scope did not
		expect(listed()).toBe(2);
		const ttLists = () =>
			fake.log.filter((l) => l === "POST /v2/video/list/").length;
		expect(ttLists()).toBe(1);
		clock.t += CHANNEL_SYNC_INTERVAL_MS;
		await sync?.syncDue();
		expect(ttLists()).toBe(2);
	});

	test("with the timer on, Instagram is read once on the first look and not again before six hours", async () => {
		const { add } = setup({ auto: true, tickMs: 15, startDelayMs: 5 });
		add("yt", "youtube");
		add("ig", "instagram");
		fake.modes.ytData = "ok";
		const until = Date.now() + 3000;
		while (graph().length < INSTAGRAM_FIRST_READ && Date.now() < until)
			await Bun.sleep(10);
		expect(fake.state.ytDetailCalls).toBe(1);
		expect(graph()).toHaveLength(INSTAGRAM_FIRST_READ);
		// more ticks than one, the clock where it was: nothing is due, so no request more for either service
		await Bun.sleep(150);
		expect(graph()).toHaveLength(INSTAGRAM_FIRST_READ);
		expect(fake.state.ytDetailCalls).toBe(1);
		expect(sync?.status().timer).toBe(true);
	});

	test("reading what is due touches no token for a channel that is not due, and the status poll spawns no keychain call (#1650)", async () => {
		const { add, publisher } = setup();
		add("yt", "youtube");
		add("ig", "instagram");
		await sync?.syncDue();
		let tokens = 0;
		let checks = 0;
		const vault = publisher.vault;
		const get = vault.get.bind(vault);
		vault.get = (account: string) => {
			tokens++;
			return get(account);
		};
		// the policy's counter: every way to ask the keychain whether a token is there
		vault.has = () => {
			checks++;
			return true;
		};
		vault.hasAsync = async () => {
			checks++;
			return true;
		};
		await sync?.syncDue();
		// nothing is due: no token is read
		expect(tokens).toBe(0);
		// a cold cache: the YouTube channel's numbers are withheld, Instagram's stay, and not one check ran inside the reads
		const polls = Array.from({ length: 20 }, () =>
			sync?.status().channels.map((c) => [c.channelId, c.counts !== null]),
		);
		expect(polls[0]).toEqual([
			["yt", false],
			["ig", true],
		]);
		expect(
			polls.every((p) => JSON.stringify(p) === JSON.stringify(polls[0])),
		).toBe(true);
		expect(checks).toBe(0);
		// the cache is filled off the poll, with one check for the one channel, however many polls asked
		await publisher.connectionChecksSettled();
		expect(checks).toBe(1);
		expect(tokens).toBe(0);
		// from then on the YouTube numbers show, and the polls ask the keychain nothing more
		for (let i = 0; i < 20; i++)
			expect(sync?.status().channels.map((c) => c.counts !== null)).toEqual([
				true,
				true,
			]);
		await publisher.connectionChecksSettled();
		expect(checks).toBe(1);
		expect(tokens).toBe(0);
	});

	test("a YouTube channel whose token is gone shows no counts in the status; the others' stay (#336)", async () => {
		const { add, publisher } = setup();
		add("yt", "youtube");
		add("ig", "instagram");
		await sync?.syncDue();
		const counts = () =>
			Object.fromEntries(
				(sync?.status().channels ?? []).map((c) => [c.channelId, c.counts]),
			);
		counts();
		await publisher.connectionChecksSettled();
		expect(counts().yt).not.toBeNull();
		// the token goes (another program deleted it) and the next sync finds out: the cache forgets what it knew, and the
		// numbers stay withheld after the cache is filled again, with the answer "not connected"
		publisher.vault.delete("fishcut-token:yt");
		const failed = await sync?.sync("yt", true);
		expect(failed?.status).toBe("failed");
		expect(counts().yt).toBeNull();
		await publisher.connectionChecksSettled();
		expect(counts().yt).toBeNull();
		expect(counts().ig).not.toBeNull();
	});

	// 1ecfa56ef: the normal sync-status read only shows YouTube aggregates for connected accounts.
	test("stored counts follow the platform and each channel's connection across all three-platform masks", async () => {
		const { publisher, add } = setup();
		const rows = [];
		const expected = new Map<string, number | null>();
		const platforms = ["youtube", "instagram", "tiktok"] as const;
		for (let mask = 0; mask < 8; mask++)
			for (const [bit, platform] of platforms.entries()) {
				const id = `${platform}-${mask}`;
				const connected = (mask & (1 << bit)) !== 0;
				if (connected) add(id, platform);
				else
					publisher.store.saveChannel({
						id,
						platform,
						name: id,
						createdAt: new Date(clock.t).toISOString(),
					});
				const followers = 100 * mask + bit;
				rows.push({
					channelId: id,
					videos: [],
					stats: [{ followers, fetchedAt: new Date(clock.t).toISOString() }],
					errors: [],
				});
				expected.set(
					id,
					platform === "youtube" && !connected ? null : followers,
				);
			}
		publisher.store.saveChannelAnalysis({
			version: 1,
			channels: rows,
			unmapped: [],
		});
		sync?.status();
		await publisher.connectionChecksSettled();
		const actual = new Map(
			sync
				?.status()
				.channels.map((c) => [c.channelId, c.counts?.followers ?? null]),
		);
		expect(actual).toEqual(expected);
		expect(fake.log).toEqual([]);
	});
	test("a keychain that cannot be read withholds the YouTube numbers and does not fail the status; an unlocked one shows them again", async () => {
		const { add, publisher } = setup();
		add("yt", "youtube");
		await sync?.syncDue();
		const vault = publisher.vault;
		const has = vault.has.bind(vault);
		vault.has = () => {
			throw new Error("the keychain is locked");
		};
		const shown = () => sync?.status().channels[0]?.counts !== null;
		expect(shown()).toBe(false);
		await publisher.connectionChecksSettled();
		expect(shown()).toBe(false);
		// a not-connected answer is asked again after a short wait, not after the connected answer's few minutes
		vault.has = has;
		clock.t += 31_000;
		expect(shown()).toBe(false);
		await publisher.connectionChecksSettled();
		expect(shown()).toBe(true);
	});

	test("a connected answer lasts a few minutes: a polled status shows it meanwhile, then asks once more off the poll without ever hiding the numbers", async () => {
		const { add, publisher } = setup();
		add("yt", "youtube");
		await sync?.syncDue();
		let checks = 0;
		const vault = publisher.vault;
		vault.has = () => {
			checks++;
			return true;
		};
		const shown = () => sync?.status().channels[0]?.counts !== null;
		shown();
		await publisher.connectionChecksSettled();
		expect(checks).toBe(1);
		clock.t += 4 * 60_000;
		expect(shown()).toBe(true);
		await publisher.connectionChecksSettled();
		expect(checks).toBe(1);
		clock.t += 2 * 60_000;
		// older than the lifetime: the old answer still shows, and a new one is asked for off this call
		expect(shown()).toBe(true);
		expect(checks).toBe(1);
		await publisher.connectionChecksSettled();
		expect(checks).toBe(2);
	});
});

describe("what a person's press does", () => {
	test("the button for all channels reads Instagram too (a bounded number of requests), and so does a named press", async () => {
		const { add } = setup();
		add("yt", "youtube");
		add("ig", "instagram");
		const all = await channelSyncRoute(
			"POST",
			["api", "publishing", "sync"],
			async () => ({}),
			sync as ChannelSync,
		);
		expect(all).toMatchObject({
			ok: true,
			results: [
				{ channelId: "yt", status: "synced" },
				{ channelId: "ig", status: "synced", added: 1 },
			],
		});
		// the answer has no list of channels left out any more
		expect(all).not.toHaveProperty("manual_only");
		// the list, the followers, the insights of the one reel and of the account
		expect(graph()).toHaveLength(INSTAGRAM_FIRST_READ);
		const one = await channelSyncRoute(
			"POST",
			["api", "publishing", "sync"],
			async () => ({ channel: "instagram-ig" }),
			sync as ChannelSync,
		);
		expect(one).toMatchObject({
			results: [{ channelId: "ig", status: "synced", added: 0 }],
		});
		expect(one).not.toHaveProperty("manual_only");
		expect(graph()).toHaveLength(INSTAGRAM_FIRST_READ + INSTAGRAM_LATER_READ);
	});

	test("two presses on one channel are one sync", async () => {
		const { add } = setup();
		add("yt", "youtube");
		const [a, b] = await Promise.all([
			sync?.sync("yt", true),
			sync?.sync("yt", true),
		]);
		expect(a).toBe(b as typeof a);
		expect(fake.state.ytDetailCalls).toBe(1);
		expect(sync?.active).toBe(0);
	});

	test("a press that finds the timer's sync running runs after it and observes every video; a timer that finds a press running joins it", async () => {
		const { add, publisher } = setup();
		add("yt", "youtube");
		// an old video that was observed an hour ago: the timer's sync leaves it alone, a press does not
		fake.catalog.ytVideos[0] = {
			...(fake.catalog.ytVideos[0] as (typeof fake.catalog.ytVideos)[number]),
			publishedAt: new Date(clock.t - 30 * 86_400_000).toISOString(),
		};
		publisher.store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "yt",
					videos: [
						{
							id: "youtube:vidOne000001",
							platform: "youtube",
							videoId: "vidOne000001",
							channelId: "yt",
							title: "One",
							publishedAt: new Date(clock.t - 30 * 86_400_000).toISOString(),
							seenAt: new Date(clock.t - 3_600_000).toISOString(),
							observations: [
								{
									recordId: "youtube:vidOne000001",
									platform: "youtube",
									fetchedAt: new Date(clock.t - 3_600_000).toISOString(),
									values: { views: 1 },
									gaps: [],
								},
							],
							retention: [],
						},
					],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		});
		const timer = sync?.sync("yt", false);
		const press = sync?.sync("yt", true);
		const joined = sync?.sync("yt", false);
		const [a, b, c] = await Promise.all([timer, press, joined]);
		expect(a).not.toBe(b as typeof a);
		// the timer's sync did not observe the old video; the press that waited for it did
		expect(a?.observed).toBe(0);
		expect(b?.observed).toBe(1);
		// a request that came while the press was queued joins the press
		expect(c).toBe(b as typeof c);
		expect(fake.state.ytDetailCalls).toBe(2);
		expect(sync?.active).toBe(0);
		expect(
			publisher.store.channelAnalysis()?.channels[0]?.videos[0]?.observations,
		).toHaveLength(2);
	});

	test("a batch reports only the current reader, exposes remaining channels and clears the queue", async () => {
		const { add } = setup();
		add("one", "youtube");
		add("two", "tiktok");
		const service = sync as ChannelSync;
		const batch = service.syncAll();
		try {
			expect(service.status().running).toEqual(["one"]);
			expect(service.status().queued).toEqual(["two"]);
		} finally {
			await batch;
		}
		expect(service.status().running).toEqual([]);
		expect(service.status().queued).toEqual([]);
	});

	test("a channel disconnected while the button reads the first one is left out; the others are still read", async () => {
		const { add, publisher } = setup();
		add("yt1", "youtube");
		add("tt1", "tiktok");
		const real = publisher.syncChannel.bind(publisher);
		let calls = 0;
		publisher.syncChannel = async (ref, options) => {
			// the second channel goes away after the first was read, before its turn
			if (++calls === 1) publisher.store.removeChannel("tt1");
			return real(ref, options);
		};
		const all = await (sync as ChannelSync).syncAll();
		expect(all.results.map((r) => [r.channelId, r.status])).toEqual([
			["yt1", "synced"],
		]);
	});

	test("a channel that does not exist is the publishing error `no_channel`, a bad channel value is refused", async () => {
		setup();
		const error = await channelSyncRoute(
			"POST",
			["api", "publishing", "sync"],
			async () => ({ channel: "nope" }),
			sync as ChannelSync,
		).catch((e) => e);
		expect(error).toMatchObject({ name: "PublishError", code: "no_channel" });
		expect(publishFailure(error).body).toMatchObject({ code: "no_channel" });
		await expect(
			channelSyncRoute(
				"POST",
				["api", "publishing", "sync"],
				async () => ({ channel: 3 }),
				sync as ChannelSync,
			),
		).rejects.toMatchObject({ body: { code: "bad_params" } });
	});

	test("the status answers from the stored files: last attempt, errors, the next time (Instagram's too)", async () => {
		const { add } = setup({
			auto: true,
			tickMs: 3_600_000,
			startDelayMs: 3_600_000,
		});
		add("yt", "youtube");
		add("ig", "instagram");
		await sync?.sync("yt", true);
		const status = (await channelSyncRoute(
			"GET",
			["api", "publishing", "sync"],
			async () => ({}),
			sync as ChannelSync,
		)) as unknown as ReturnType<ChannelSync["status"]>;
		expect(status.timer).toBe(true);
		expect(status.interval_ms).toBe(CHANNEL_SYNC_INTERVAL_MS);
		const [yt, ig] = status.channels;
		expect(yt).toMatchObject({
			channelId: "yt",
			attemptedAt: new Date(clock.t).toISOString(),
			nextAutoAt: new Date(clock.t + CHANNEL_SYNC_INTERVAL_MS).toISOString(),
			errors: [],
		});
		// never synced: due at the next look
		expect(ig).toMatchObject({
			channelId: "ig",
			attemptedAt: null,
			nextAutoAt: new Date(clock.t).toISOString(),
		});
		expect(status.channels.some((c) => "auto" in c)).toBe(false);
	});
});

describe("the tables of one channel (#1770)", () => {
	const insightsRoute = (ref: string) =>
		channelSyncRoute(
			"GET",
			["api", "publishing", "sync", "insights", encodeURIComponent(ref)],
			async () => ({}),
			sync as ChannelSync,
		) as Promise<{
			schema: string;
			channel: { id: string; name: string; withheld: boolean };
			summary: {
				readAt: string;
				videos: number;
				videoBlocks: number;
			} | null;
			insights: {
				channel: Record<string, unknown>;
				videos: Record<string, Record<string, unknown>>;
			} | null;
		}>;

	test("a press fills each channel's own file; the route answers from it, by id or by name", async () => {
		const { add, publisher } = setup();
		add("yt", "youtube");
		add("ig", "instagram");
		// before any sync there is no file: an answer with nothing in it, not an error
		expect(await insightsRoute("yt")).toMatchObject({
			schema: "fishcut-channel-insights/1",
			channel: { id: "yt", withheld: false },
			summary: null,
			insights: null,
		});
		await (sync as ChannelSync).syncAll();
		const yt = await insightsRoute("yt");
		expect(yt.summary?.videoBlocks).toBeGreaterThan(0);
		expect(yt.summary?.readAt).toBe(new Date(clock.t).toISOString());
		expect(Object.keys(yt.insights?.channel ?? {})).toContain("traffic");
		expect(Object.keys(yt.insights?.videos.vidOne000001 ?? {})).toContain(
			"daily",
		);
		const ig = await insightsRoute("instagram-ig");
		expect(ig.channel.id).toBe("ig");
		expect(Object.keys(ig.insights?.channel ?? {})).toEqual(
			expect.arrayContaining(["accounts_engaged", "follower_demographics_age"]),
		);
		// the daily numbers are in the channel's file, not in channel-analysis.json
		expect(JSON.stringify(publisher.store.channelAnalysis())).not.toContain(
			"follower_demographics",
		);
		await expect(insightsRoute("nope")).rejects.toMatchObject({
			body: { code: "no_channel" },
		});
	});

	test("the status read opens no insights file", async () => {
		const { add, publisher } = setup();
		add("yt", "youtube");
		add("ig", "instagram");
		await (sync as ChannelSync).syncAll();
		let opened = 0;
		const real = publisher.store.channelInsights.bind(publisher.store);
		publisher.store.channelInsights = (id) => {
			opened++;
			return real(id);
		};
		sync?.status();
		await channelSyncRoute(
			"GET",
			["api", "publishing", "sync"],
			async () => ({}),
			sync as ChannelSync,
		);
		expect(opened).toBe(0);
		// a read of one channel's tables opens files (the 30-day rule looks at them first); the status read never did
		await insightsRoute("yt");
		expect(opened).toBeGreaterThan(0);
	});

	test("the route asks the keychain about the one channel only, asynchronously and once (not one program per channel, #1650)", async () => {
		const { add, publisher } = setup();
		add("yt", "youtube");
		add("yt2", "youtube");
		add("ig", "instagram");
		await (sync as ChannelSync).syncAll();
		const vault = publisher.vault;
		let blocking = 0;
		const asked: string[] = [];
		vault.has = () => {
			blocking++;
			return true;
		};
		vault.hasAsync = async (account: string) => {
			asked.push(account);
			return true;
		};
		const answer = await insightsRoute("yt");
		expect(answer.channel.withheld).toBe(false);
		expect(blocking).toBe(0);
		expect(asked).toEqual(["fishcut-token:yt"]);
		// the answer is remembered: a second read asks nothing
		await insightsRoute("yt");
		expect(asked).toHaveLength(1);
	});

	test("a YouTube channel whose token is gone shows none of its tables", async () => {
		const { add, publisher } = setup();
		add("yt", "youtube");
		await (sync as ChannelSync).syncAll();
		publisher.vault.has = () => false;
		const answer = await insightsRoute("yt");
		expect(answer.channel.withheld).toBe(true);
		expect(answer.channel.name).not.toContain("youtube-yt");
		expect(answer.insights).toBeNull();
		expect(answer.summary).toBeNull();
	});
});

describe("the daemon", () => {
	test("routes on the socket: status, a sync of a channel without a token, and no channel", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "fishcut-sync-daemon-"));
		dirs.push(dataDir);
		const saved = process.env.FISHCUT_KEYCHAIN_SERVICE;
		process.env.FISHCUT_KEYCHAIN_SERVICE = `fishcut-test-sync-${process.pid}`;
		const daemon = new Daemon({ dataDir, channelSync: { auto: false } });
		await daemon.start();
		try {
			daemon.publisher.store.saveChannel({
				id: "yt",
				platform: "youtube",
				name: "yt",
				createdAt: "2026-10-01T00:00:00.000Z",
			});
			const call = async (method: string, body?: object) => {
				const response = await fetch("http://localhost/api/publishing/sync", {
					unix: daemon.socketPath,
					method,
					...(body
						? {
								body: JSON.stringify(body),
								headers: { "Content-Type": "application/json" },
							}
						: {}),
				});
				return (await response.json()) as Record<string, unknown> & {
					error?: { code: string };
				};
			};
			const status = (await call("GET")) as unknown as ReturnType<
				ChannelSync["status"]
			>;
			expect(status.timer).toBe(false);
			expect(status.channels[0]).toMatchObject({
				channelId: "yt",
				attemptedAt: null,
				nextAutoAt: null,
			});
			const gone = await call("POST", { channel: "nope" });
			expect(gone.ok).toBe(false);
			expect(gone.error?.code).toBe("no_channel");
			if (process.platform === "darwin") {
				const done = (await call("POST", { channel: "yt" })) as unknown as {
					results: { status: string; error?: { code: string } }[];
				};
				expect(done.results[0]).toMatchObject({
					status: "failed",
					error: { code: "not_connected" },
				});
			}
			expect(daemon.health()).toMatchObject({ ok: true });
		} finally {
			await daemon.stop();
			if (saved === undefined) delete process.env.FISHCUT_KEYCHAIN_SERVICE;
			else process.env.FISHCUT_KEYCHAIN_SERVICE = saved;
		}
	});

	test("the tables of a channel by a name with a space, as the daemon splits the path; a name that is not valid text is bad_params", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "fishcut-sync-daemon-"));
		dirs.push(dataDir);
		const daemon = new Daemon({ dataDir, channelSync: { auto: false } });
		await daemon.start();
		try {
			daemon.publisher.store.saveChannel({
				id: "ig-1",
				platform: "instagram",
				name: "Sync Instagram",
				createdAt: "2026-10-01T00:00:00.000Z",
			});
			daemon.publisher.store.updateChannelInsights("ig-1", (current) =>
				mergeInsights(current, "ig-1", "instagram", [
					{
						id: "accounts_engaged",
						mode: "replace",
						block: {
							readAt: "2026-11-25T09:00:00.000Z",
							columns: ["since", "until", "value"],
							rows: [["2026-11-18", "2026-11-25", 7]],
						},
					},
				]),
			);
			const get = async (path: string) => {
				const response = await fetch(`http://localhost${path}`, {
					unix: daemon.socketPath,
				});
				return {
					status: response.status,
					body: (await response.json()) as Record<string, unknown> & {
						channel?: { id: string };
						insights?: { channel: Record<string, unknown> };
						error?: { code: string };
					},
				};
			};
			const named = await get(
				`/api/publishing/sync/insights/${encodeURIComponent("Sync Instagram")}`,
			);
			expect(named.status).toBe(200);
			expect(named.body.channel?.id).toBe("ig-1");
			expect(Object.keys(named.body.insights?.channel ?? {})).toEqual([
				"accounts_engaged",
			]);
			const bad = await get("/api/publishing/sync/insights/%E0%A4%A");
			expect(bad.status).toBe(400);
			expect(bad.body.error?.code).toBe("bad_params");
			expect((await get("/api/publishing/sync/insights/nope")).status).toBe(
				404,
			);
		} finally {
			await daemon.stop();
		}
	});

	test("FISHCUT_CHANNEL_SYNC=off leaves the timer off", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "fishcut-sync-daemon-"));
		dirs.push(dataDir);
		process.env.FISHCUT_CHANNEL_SYNC = "off";
		try {
			const daemon = new Daemon({ dataDir });
			expect(daemon.channelSync.status().timer).toBe(false);
			daemon.channelSync.stop();
		} finally {
			process.env.FISHCUT_CHANNEL_SYNC = "off";
		}
		// the test preload turns the timer off for every test daemon; "on" is what a real daemon has
		process.env.FISHCUT_CHANNEL_SYNC = "on";
		try {
			const on = new Daemon({
				dataDir: mkdtempSync(join(tmpdir(), "fishcut-sync-daemon-")),
			});
			expect(on.channelSync.status().timer).toBe(true);
			on.channelSync.stop();
		} finally {
			process.env.FISHCUT_CHANNEL_SYNC = "off";
		}
	});
});
