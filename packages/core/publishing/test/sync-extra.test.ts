// What a sync reads that needs a permission beyond the video list (#1771), against the fake platform server: YouTube's
// thumbnail impressions and click-through rate (Reporting API), YouTube revenue (opt-in permission), and Instagram comment
// text. Each part fails on its own into `errors`, is asked about once a day, keeps its blocks in the channel's insights file
// (#1770), follows the 30-day rule and goes with the channel on a disconnect. No real service.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Channel,
	COMMENTS_BLOCK,
	cutComments,
	detailOf,
	emptyDetail,
	INSTAGRAM_COMMENTS_PERMISSION,
	INSTAGRAM_OPTIONAL_PERMISSIONS,
	INSTAGRAM_SYNC_COMMENTS_MAX,
	INSTAGRAM_SYNC_REQUESTS_MAX,
	InstagramComments,
	isSyncWarning,
	MemoryVault,
	NEVER_PRESERVED_BLOCKS,
	NOT_MONETIZED_RECHECK_MS,
	Publisher,
	parseReachCsv,
	partErrors,
	readExtras,
	saveCredentials,
	withDetail,
	YOUTUBE_ANALYTICS_SCOPE,
	YOUTUBE_MONETARY_SCOPE,
	YOUTUBE_SCOPES,
	YouTube,
	YouTubeExtra,
} from "../index.ts";
import oauth from "../oauth.json" with { type: "json" };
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
const dayOf = (offsetDays: number) =>
	iso(clock.t - offsetDays * DAY).slice(0, 10);

const YT_ACCOUNT = "UCfakechannel0001";
const IG_ACCOUNT = "17841400000000001";
const UPLOAD =
	"https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly";
const WITH_ANALYTICS = `${UPLOAD} ${YOUTUBE_ANALYTICS_SCOPE}`;
const WITH_REVENUE = `${WITH_ANALYTICS} ${YOUTUBE_MONETARY_SCOPE}`;

function setup(
	modes: Parameters<typeof startFakePlatforms>[0] = {},
	options: { fetch?: typeof fetch } = {},
) {
	clock.t = Date.now();
	fake = startFakePlatforms(modes);
	const dir = mkdtempSync(join(tmpdir(), "fishcut-extra-"));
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
		platform: "youtube" | "instagram",
		connectedAt?: string,
	): Channel => {
		const c: Channel = {
			id,
			platform,
			name: `${platform} ${id}`,
			createdAt: ago(60 * DAY),
			...(connectedAt ? { connectedAt } : {}),
		};
		publisher.store.saveChannel(c);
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
	return { dir, publisher, vault, channel, store: publisher.store, env };
}

const yt = (id: string) => ({
	id,
	title: `Title ${id}`,
	publishedAt: ago(40 * DAY),
	privacy: "public" as const,
	views: 1000,
	likes: 50,
	comments: 5,
	seconds: 45,
	report: { seconds: 20, percent: 55 },
});
const reachReport = (
	id: string,
	dayOffset: number,
	createdHoursAgo: number,
	rows: { video: string; impressions: number; ctr: number }[],
) => ({
	id,
	day: dayOf(dayOffset),
	createTime: ago(createdHoursAgo * HOUR),
	rows,
});
const reachCalls = () =>
	fake.extra.reportingCalls.filter(
		(c) =>
			c.path.startsWith("GET /reporting/") ||
			c.path.startsWith("POST /reporting/"),
	);
const revenueCalls = () =>
	fake.extra.reportingCalls.filter((c) => c.path === "analytics-revenue");

describe("reach: thumbnail impressions and click-through rate (Reporting API)", () => {
	test("the first sync makes the job once and 'no report yet' is quiet; the reports of the next day are read, and the next listing asks only for newer ones", async () => {
		const { publisher, store, channel } = setup();
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001"), yt("vidTwo000002")];

		const first = await publisher.syncChannel(ch.id, { manual: true });
		expect(first).toMatchObject({ status: "synced", errors: [] });
		expect(fake.extra.jobs).toHaveLength(1);
		expect(fake.extra.jobs[0]).toMatchObject({
			reportTypeId: "channel_reach_basic_a1",
		});
		expect(store.channelDetail(ch.id)?.runs.reach?.outcome).toBe("pending");
		expect(store.channelDetail(ch.id)?.reach?.jobId).toBe("job-1");
		// a second sync within the day neither lists nor makes a job
		const calls = reachCalls().length;
		clock.t += 6 * HOUR;
		const again = await publisher.syncChannel(ch.id, { manual: false });
		expect(again).toMatchObject({ status: "synced", errors: [] });
		expect(reachCalls()).toHaveLength(calls);

		// two days on: the first two reports exist
		clock.t += 2 * DAY;
		fake.extra.reports = [
			reachReport("r1", 3, 20, [
				{ video: "vidOne000001", impressions: 500, ctr: 0.04 },
				{ video: "vidTwo000002", impressions: 100, ctr: 0.1 },
			]),
			reachReport("r2", 2, 10, [
				{ video: "vidOne000001", impressions: 650, ctr: 0.05 },
			]),
		];
		const read = await publisher.syncChannel(ch.id, { manual: false });
		expect(read).toMatchObject({ status: "synced", errors: [] });
		expect(fake.extra.jobs).toHaveLength(1);
		// the job's first listing and this one both start from the beginning: nothing was read before
		expect(fake.extra.createdAfter).toEqual([null, null]);
		const reach = store.channelDetail(ch.id)?.reach;
		expect(Object.keys(reach?.days ?? {}).sort()).toEqual([dayOf(3), dayOf(2)]);
		expect(reach?.days[dayOf(3)]?.videos).toEqual({
			vidOne000001: { impressions: 500, ctr: 0.04 },
			vidTwo000002: { impressions: 100, ctr: 0.1 },
		});
		expect(reach?.reportsAfter).toBe(fake.extra.reports[1]?.createTime);
		expect(store.channelDetail(ch.id)?.runs.reach?.outcome).toBe("ok");

		// the next day: one new report and one day YouTube made again; the listing starts after the newest one read
		clock.t += DAY;
		fake.extra.reports = [
			...fake.extra.reports,
			reachReport("r1b", 3, 1, [
				{ video: "vidOne000001", impressions: 520, ctr: 0.041 },
			]),
			reachReport("r3", 1, 2, [
				{ video: "vidTwo000002", impressions: 80, ctr: 0.2 },
			]),
		];
		fake.extra.downloads = 0;
		await publisher.syncChannel(ch.id, { manual: false });
		expect(fake.extra.createdAfter.at(-1)).toBe(reach?.reportsAfter ?? "");
		expect(fake.extra.downloads).toBe(2);
		const next = store.channelDetail(ch.id)?.reach;
		// a day made again is replaced whole, not mixed
		expect(next?.days[dayOf(3)]?.videos).toEqual({
			vidOne000001: { impressions: 520, ctr: 0.041 },
		});
		expect(next?.days[dayOf(1)]?.videos.vidTwo000002).toEqual({
			impressions: 80,
			ctr: 0.2,
		});
		// the channel analysis holds none of it
		expect(
			readFileSync(join(store.dir, "channel-analysis.json"), "utf8"),
		).not.toContain("impressions");
	});

	test("the job list includes the system-managed ones, and a job another device made a moment ago (409 on create) is used, not an error", async () => {
		const { publisher, store, channel } = setup({ ytReach: "race" });
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		fake.extra.jobs = [
			{
				id: "job-other-device",
				reportTypeId: "channel_reach_basic_a1",
				name: "made elsewhere",
				createTime: ago(DAY),
			},
		];
		const r = await publisher.syncChannel(ch.id, { manual: true });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		expect(fake.extra.jobQueries).toEqual(["true", "true"]);
		expect(store.channelDetail(ch.id)?.reach?.jobId).toBe("job-other-device");
		expect(fake.extra.jobs).toHaveLength(1);
	});

	test("it is asked about once a day: syncs in between send no Reporting request, and its error stays in the channel's errors", async () => {
		const { publisher, store, channel } = setup({ ytReach: "api_disabled" });
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		const a = await publisher.syncChannel(ch.id, { manual: false });
		expect(a).toMatchObject({
			status: "partial",
			errors: [{ scope: "reach", reason: "api_disabled" }],
		});
		const sent = reachCalls().length;
		for (const hours of [6, 12, 18]) {
			clock.t += 6 * HOUR;
			const r = await publisher.syncChannel(ch.id, { manual: false });
			expect(r).toMatchObject({
				status: "partial",
				errors: [{ scope: "reach", reason: "api_disabled" }],
			});
			expect(hours).toBeGreaterThan(0);
		}
		expect(reachCalls()).toHaveLength(sent);
		expect(
			store.channelAnalysis()?.channels.find((c) => c.channelId === ch.id)
				?.errors,
		).toEqual([{ scope: "reach", reason: "api_disabled" }]);
		// a day later it is asked again, and the switched-on API clears the error
		fake.modes.ytReach = "pending";
		clock.t += 7 * HOUR;
		const later = await publisher.syncChannel(ch.id, { manual: false });
		expect(later).toMatchObject({ status: "synced", errors: [] });
		expect(partErrors(store.channelDetail(ch.id))).toEqual([]);
	});

	test("a connection made before the permission existed is `needs_reconnect` with no request, and that is a note: the sync stays `synced`; a reconnect reads at once", async () => {
		const { publisher, store, channel } = setup({ ytScopes: UPLOAD });
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r).toMatchObject({
			status: "synced",
			errors: [{ scope: "reach", reason: "needs_reconnect" }],
		});
		// the line stays on the syncs in between (it is asked of the stored outcome, not of the service)
		clock.t += 6 * HOUR;
		expect(await publisher.syncChannel(ch.id, { manual: false })).toMatchObject(
			{
				status: "synced",
				errors: [{ scope: "reach", reason: "needs_reconnect" }],
			},
		);
		expect(isSyncWarning({ reason: "needs_reconnect" })).toBe(false);
		expect(isSyncWarning({ reason: "scope_missing" })).toBe(true);
		expect(reachCalls()).toHaveLength(0);
		// the ordinary read is whole: the list and its numbers are stored
		expect(
			store.channelAnalysis()?.channels.find((c) => c.channelId === ch.id)
				?.videos,
		).toHaveLength(1);
		// connected again (the refresh now reports the permission): read at once, with no day wait
		clock.t += HOUR;
		fake.modes.ytScopes = WITH_ANALYTICS;
		store.saveChannel({ ...ch, connectedAt: iso(clock.t) });
		const after = await publisher.syncChannel(ch.id, { manual: false });
		expect(after).toMatchObject({ status: "synced", errors: [] });
		expect(fake.extra.jobs).toHaveLength(1);
	});

	test("a monetary-only grant can read reach and reports a disabled Reporting API without asking to reconnect", async () => {
		const { publisher, channel } = setup({
			ytScopes: YOUTUBE_MONETARY_SCOPE,
			ytReach: "api_disabled",
		});
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		const r = await publisher.syncChannel(ch.id, { manual: true });
		expect(r.errors).toContainEqual({ scope: "reach", reason: "api_disabled" });
		expect(reachCalls().length).toBeGreaterThan(0);
	});
	// a4ba8095f (#1771): omitted scopes permit checking reach but never opt the channel into revenue.
	test.each([false, true])(
		"omitted scopes keep reach available and revenue opt-in across syncs (manual=%p)",
		async (manual) => {
			const { publisher, store, channel } = setup({ ytScopes: "omit" });
			const ch = channel("yt-1", "youtube");
			fake.catalog.ytVideos = [yt("vidOne000001")];
			for (const elapsed of [0, 6 * HOUR, DAY + HOUR]) {
				clock.t += elapsed;
				const r = await publisher.syncChannel(ch.id, { manual });
				expect(r.errors).toEqual([]);
				expect(fake.extra.jobs).toHaveLength(1);
				expect(store.channelDetail(ch.id)?.runs.revenue).toBeUndefined();
			}
		},
	);
	test("a refresh answer that does not list the scopes is not read as a refusal: reach asks the service, revenue stays silent", async () => {
		const { publisher, store, channel } = setup({ ytScopes: "omit" });
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		expect(fake.extra.jobs).toHaveLength(1);
		expect(partErrors(store.channelDetail(ch.id))).toEqual([]);
		expect(store.channelDetail(ch.id)?.runs.revenue).toBeUndefined();
	});

	test("a refusal from the service with the permission held is `scope_missing` too, and a failed download keeps the days already read and is tried again at the next sync", async () => {
		const { publisher, store, channel } = setup({ ytReach: "scope_missing" });
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		expect(await publisher.syncChannel(ch.id, { manual: false })).toMatchObject(
			{
				status: "partial",
				errors: [{ scope: "reach", reason: "scope_missing" }],
			},
		);

		const reportDay = dayOf(3);
		fake.modes.ytReach = "download_fail";
		fake.extra.jobs = [
			{
				id: "job-9",
				reportTypeId: "channel_reach_basic_a1",
				name: "x",
				createTime: ago(5 * DAY),
			},
		];
		fake.extra.reports = [
			reachReport("r1", 3, 30, [
				{ video: "vidOne000001", impressions: 5, ctr: 0.5 },
			]),
		];
		clock.t += 21 * HOUR;
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r).toMatchObject({
			status: "partial",
			errors: [{ scope: "reach", reason: "service_error" }],
		});
		// the job made before is used, not made again
		expect(fake.extra.jobs).toHaveLength(1);
		expect(store.channelDetail(ch.id)?.reach?.jobId).toBe("job-9");
		expect(store.channelDetail(ch.id)?.reach?.reportsAfter).toBeUndefined();

		// a transient failure is not held back for a day
		fake.modes.ytReach = "ok";
		clock.t += 6 * HOUR;
		const ok = await publisher.syncChannel(ch.id, { manual: false });
		expect(ok).toMatchObject({ status: "synced", errors: [] });
		expect(store.channelDetail(ch.id)?.reach?.days[reportDay]).toBeDefined();
	});

	test("a quota or a rate limit is a 403 too: it is `rate_limited`, tried again at the next sync, never `scope_missing` or `api_disabled`", async () => {
		for (const mode of ["quota", "user_rate"] as const) {
			const { publisher, channel } = setup({ ytReach: mode });
			const ch = channel("yt-1", "youtube");
			fake.catalog.ytVideos = [yt("vidOne000001")];
			const r = await publisher.syncChannel(ch.id, { manual: false });
			expect(r).toMatchObject({
				status: "partial",
				errors: [{ scope: "reach", reason: "rate_limited" }],
			});
			// a transient failure is not held back for a day
			fake.modes.ytReach = "pending";
			clock.t += HOUR;
			expect(
				await publisher.syncChannel(ch.id, { manual: false }),
			).toMatchObject({ status: "synced", errors: [] });
			fake.stop();
		}
	});

	test("a stored job the service no longer has (404) is looked up again and the reports are read from the start", async () => {
		const { publisher, store, channel } = setup();
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		// the first sync made job-1 and read reports up to `reportsAfter`
		fake.extra.jobs = [
			{
				id: "job-old",
				reportTypeId: "channel_reach_basic_a1",
				name: "x",
				createTime: ago(5 * DAY),
			},
		];
		fake.extra.reports = [
			reachReport("r1", 4, 30, [
				{ video: "vidOne000001", impressions: 40, ctr: 0.1 },
			]),
		];
		await publisher.syncChannel(ch.id, { manual: true });
		const before = store.channelDetail(ch.id)?.reach;
		expect(before?.jobId).toBe("job-old");
		expect(before?.reportsAfter).toBeDefined();
		// the job is deleted and a new one exists, whose reports are all newer than `reportsAfter`
		fake.extra.jobs = [
			{
				id: "job-new",
				reportTypeId: "channel_reach_basic_a1",
				name: "y",
				createTime: ago(HOUR),
			},
		];
		const newDay = dayOf(2);
		const oldDay = dayOf(4);
		fake.extra.reports = [
			reachReport("r9", 2, 2, [
				{ video: "vidOne000001", impressions: 90, ctr: 0.2 },
			]),
		];
		fake.extra.createdAfter.length = 0;
		clock.t += 21 * HOUR;
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		const after = store.channelDetail(ch.id)?.reach;
		expect(after?.jobId).toBe("job-new");
		// the first listing used the stored position and met a 404; the one after it starts from the beginning
		expect(fake.extra.createdAfter).toEqual([
			before?.reportsAfter ?? null,
			null,
		]);
		expect(after?.reportsAfter).toBe(fake.extra.reports[0]?.createTime);
		expect(after?.days[newDay]?.videos.vidOne000001).toEqual({
			impressions: 90,
			ctr: 0.2,
		});
		// what was read from the old job is data and stays
		expect(after?.days[oldDay]).toBeDefined();
	});

	test("a stored job answered with a 403 is looked up again too: the job is taken from the list, and a permission that is really missing is still `scope_missing`", async () => {
		const { publisher, store, channel } = setup({ ytReach: "job_forbidden" });
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		fake.extra.jobs = [
			{
				id: "job-new",
				reportTypeId: "channel_reach_basic_a1",
				name: "y",
				createTime: ago(HOUR),
			},
		];
		// a stored job the account no longer has, with a position in its reports
		store.updateChannelDetail(ch.id, () => ({
			...emptyDetail(ch.id),
			reach: {
				jobId: "job-gone",
				jobCreatedAt: ago(9 * DAY),
				reportsAfter: ago(2 * DAY),
				days: {},
			},
		}));
		const day = dayOf(2);
		fake.extra.reports = [
			reachReport("r5", 2, 2, [
				{ video: "vidOne000001", impressions: 10, ctr: 0.3 },
			]),
		];
		const r = await publisher.syncChannel(ch.id, { manual: true });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		const reach = store.channelDetail(ch.id)?.reach;
		expect(reach?.jobId).toBe("job-new");
		expect(reach?.days[day]?.videos.vidOne000001).toEqual({
			impressions: 10,
			ctr: 0.3,
		});
		// the old position went with the old job
		expect(fake.extra.createdAfter).toEqual([expect.any(String), null]);
		fake.stop();

		// a permission that is really missing: the same retry ends in `scope_missing`, and no job is made on its account
		const none = setup({ ytReach: "scope_missing" });
		const b = none.channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		none.store.updateChannelDetail(b.id, () => ({
			...emptyDetail(b.id),
			reach: { jobId: "job-gone", days: {} },
		}));
		const refused = await none.publisher.syncChannel(b.id, { manual: true });
		expect(refused).toMatchObject({
			status: "partial",
			errors: [{ scope: "reach", reason: "scope_missing" }],
		});
		expect(fake.extra.jobs).toHaveLength(0);
	});

	test("a report that unpacks to more than the size cap is `bad_answer`, not read", async () => {
		const { publisher, channel } = setup({ ytReach: "gzip_bomb" });
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		fake.extra.jobs = [
			{
				id: "job-1",
				reportTypeId: "channel_reach_basic_a1",
				name: "x",
				createTime: ago(5 * DAY),
			},
		];
		fake.extra.reports = [
			reachReport("r1", 3, 30, [
				{ video: "vidOne000001", impressions: 5, ctr: 0.5 },
			]),
		];
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r).toMatchObject({
			status: "partial",
			errors: [{ scope: "reach", reason: "bad_answer" }],
		});
	});

	test("a report's download address that is not the Reporting API's is refused before any token is sent", async () => {
		const seen: string[] = [];
		const spy: typeof fetch = ((
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			seen.push(
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url,
			);
			return fetch(input, init);
		}) as typeof fetch;
		const { publisher, store, channel } = setup(
			{ ytReach: "evil_url" },
			{ fetch: spy },
		);
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		fake.extra.jobs = [
			{
				id: "job-1",
				reportTypeId: "channel_reach_basic_a1",
				name: "x",
				createTime: ago(5 * DAY),
			},
		];
		fake.extra.reports = [
			reachReport("r1", 3, 30, [
				{ video: "vidOne000001", impressions: 5, ctr: 0.5 },
			]),
		];
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r).toMatchObject({
			status: "partial",
			errors: [{ scope: "reach", reason: "bad_answer" }],
		});
		expect(seen.some((u) => u.includes("evil.example"))).toBe(false);
		// the address is never kept
		expect(JSON.stringify(store.channelDetail(ch.id))).not.toContain(
			"evil.example",
		);
	});

	test("the 30-day rule cuts reach days read before the cutoff, and a disconnect deletes the whole file", async () => {
		const { publisher, store, channel } = setup();
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		fake.extra.jobs = [
			{
				id: "job-1",
				reportTypeId: "channel_reach_basic_a1",
				name: "x",
				createTime: ago(5 * DAY),
			},
		];
		fake.extra.reports = [
			reachReport("r1", 3, 30, [
				{ video: "vidOne000001", impressions: 5, ctr: 0.5 },
			]),
		];
		await publisher.syncChannel(ch.id, { manual: false });
		expect(
			Object.keys(store.channelDetail(ch.id)?.reach?.days ?? {}),
		).toHaveLength(1);
		publisher.expireStoredData(clock.t + 10 * DAY);
		expect(
			Object.keys(store.channelDetail(ch.id)?.reach?.days ?? {}),
		).toHaveLength(1);
		publisher.expireStoredData(clock.t + 31 * DAY);
		expect(
			Object.keys(store.channelDetail(ch.id)?.reach?.days ?? {}),
		).toHaveLength(0);
		// the run is as old as the days it read, so it goes with them and the next sync asks again at once
		expect(store.channelDetail(ch.id)?.runs.reach).toBeUndefined();

		await publisher.disconnect(ch.id);
		expect(store.channelDetail(ch.id)).toBeUndefined();
		expect(
			existsSync(join(store.dir, "channel-insights", `${ch.id}.json`)),
		).toBe(false);
	});

	test("a sync that finds the channel gone while it was reading writes no detail file", async () => {
		const { publisher, store, channel } = setup();
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		expect(
			store.updateChannelDetail("nobody", (d) => d ?? emptyDetail("nobody")),
		).toBe(false);
		await publisher.syncChannel(ch.id, { manual: false });
		store.removeChannel(ch.id);
		expect(
			store.updateChannelDetail(ch.id, (d) => d ?? emptyDetail(ch.id)),
		).toBe(false);
		expect(
			readdirSync(join(store.dir, "channel-insights")).filter((n) =>
				n.startsWith("nobody"),
			),
		).toEqual([]);
	});

	test("the CSV is read by column name: extra columns, quoted fields, a header-only day, both date shapes; a report with no video column is refused", () => {
		const days = parseReachCsv(
			[
				"video_thumbnail_impressions_ctr,date,channel_id,video_id,video_thumbnail_impressions,new_metric",
				'0.05,20261110,UC1,"vidAAAAA1",300,9',
				"0.1,2026-11-11,UC1,vidBBBBB2,50,",
				",20261110,UC1,vidCCCCC3,,",
			].join("\r\n"),
		);
		expect(days.get("2026-11-10")).toEqual({
			vidAAAAA1: { impressions: 300, ctr: 0.05 },
		});
		expect(days.get("2026-11-11")).toEqual({
			vidBBBBB2: { impressions: 50, ctr: 0.1 },
		});
		expect(parseReachCsv("date,channel_id,video_id\n").size).toBe(0);
		expect(() => parseReachCsv("a,b\n1,2")).toThrow(/no date and video/);
	});

	test("one row for each combination of the other dimensions: a video's day is the sum of its rows, and its rate the mean weighted by impressions", () => {
		const header =
			"date,channel_id,video_id,live_or_on_demand,subscribed_status,country_code,video_thumbnail_impressions,video_thumbnail_impressions_ctr";
		const days = parseReachCsv(
			[
				header,
				"20261110,UC1,vidAAAAA1,on_demand,subscribed,US,100,0.10",
				"20261110,UC1,vidAAAAA1,on_demand,unsubscribed,KR,300,0.02",
				"20261110,UC1,vidAAAAA1,live,unsubscribed,KR,0,0.50",
				"20261110,UC1,vidBBBBB2,on_demand,subscribed,US,0,0.5",
				"20261110,UC1,vidBBBBB2,on_demand,subscribed,KR,0,0.1",
				"20261111,UC1,vidAAAAA1,on_demand,subscribed,US,40,0.05",
			].join("\n"),
		);
		// 100 x 0.10 + 300 x 0.02 = 16 over 400 impressions; a row with no impressions weighs nothing
		expect(days.get("2026-11-10")?.vidAAAAA1).toEqual({
			impressions: 400,
			ctr: 0.04,
		});
		// no impressions at all that day: the plain mean of the rates, not a division by nothing
		expect(days.get("2026-11-10")?.vidBBBBB2?.impressions).toBe(0);
		expect(days.get("2026-11-10")?.vidBBBBB2?.ctr).toBeCloseTo(0.3, 10);
		// the other day is not mixed with this one
		expect(days.get("2026-11-11")?.vidAAAAA1).toEqual({
			impressions: 40,
			ctr: 0.05,
		});
	});
});

describe("revenue: opt-in at connect time", () => {
	test("a connection that did not choose it is silent: no request, no error, no file part", async () => {
		const { publisher, store, channel } = setup({ ytScopes: WITH_ANALYTICS });
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		fake.extra.revenue = { vidOne000001: 4.2 };
		const r = await publisher.syncChannel(ch.id, { manual: true });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		expect(revenueCalls()).toHaveLength(0);
		expect(store.channelDetail(ch.id)?.revenue).toBeUndefined();
	});

	test("with the permission, each reading is a snapshot of the per-video numbers and a later one does not overwrite it", async () => {
		const { publisher, store, channel } = setup({ ytScopes: WITH_REVENUE });
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		fake.extra.revenue = { vidOne000001: 4.2 };
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r).toMatchObject({ status: "synced", errors: [] });
		const first = store.channelDetail(ch.id)?.revenue?.snapshots;
		expect(first).toHaveLength(1);
		expect(first?.[0]).toMatchObject({
			currency: "USD",
			videos: {
				vidOne000001: { estimatedRevenue: 4.2, estimatedAdRevenue: 2.1 },
			},
		});
		// the report starts at the oldest video's day, so a row covers the video's whole life
		expect(first?.[0]?.startDate).toBe(dayOf(40));

		// within the day nothing is asked; the next day restated numbers are a second snapshot
		clock.t += 6 * HOUR;
		await publisher.syncChannel(ch.id, { manual: false });
		expect(revenueCalls()).toHaveLength(1);
		clock.t += 20 * HOUR;
		fake.extra.revenue = { vidOne000001: 5.5 };
		await publisher.syncChannel(ch.id, { manual: false });
		const both = store.channelDetail(ch.id)?.revenue?.snapshots ?? [];
		expect(both.map((s) => s.videos.vidOne000001?.estimatedRevenue)).toEqual([
			4.2, 5.5,
		]);
	});

	test("a rate limit is a 403 too: `rate_limited`, not `not_monetized`, and tried again at the next sync", async () => {
		const { publisher, store, channel } = setup({
			ytScopes: WITH_REVENUE,
			ytRevenue: "rate",
		});
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r).toMatchObject({
			status: "partial",
			errors: [{ scope: "revenue", reason: "rate_limited" }],
		});
		fake.modes.ytRevenue = "ok";
		fake.extra.revenue = { vidOne000001: 2 };
		clock.t += HOUR;
		expect(await publisher.syncChannel(ch.id, { manual: false })).toMatchObject(
			{ status: "synced", errors: [] },
		);
		expect(store.channelDetail(ch.id)?.revenue?.snapshots).toHaveLength(1);
	});

	test("a 403 with the permission held is `not_monetized` (not read from the words), asked again only after a week; choosing not to ask again clears it", async () => {
		const { publisher, store, channel } = setup({
			ytScopes: WITH_REVENUE,
			ytRevenue: "forbidden",
		});
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r).toMatchObject({
			status: "partial",
			errors: [{ scope: "revenue", reason: "not_monetized" }],
		});
		expect(store.channelDetail(ch.id)?.revenue).toBeUndefined();
		clock.t += 2 * DAY;
		await publisher.syncChannel(ch.id, { manual: false });
		expect(revenueCalls()).toHaveLength(1);
		clock.t += NOT_MONETIZED_RECHECK_MS;
		fake.modes.ytRevenue = "ok";
		fake.extra.revenue = { vidOne000001: 1 };
		const joined = await publisher.syncChannel(ch.id, { manual: false });
		expect(joined).toMatchObject({ status: "synced", errors: [] });
		expect(revenueCalls()).toHaveLength(2);

		// connected again without the permission: the revenue part is forgotten, not an error
		fake.modes.ytRevenue = "forbidden";
		clock.t += DAY;
		fake.modes.ytScopes = WITH_ANALYTICS;
		store.saveChannel({ ...ch, connectedAt: iso(clock.t) });
		const dropped = await publisher.syncChannel(ch.id, { manual: false });
		expect(dropped).toMatchObject({ status: "synced", errors: [] });
		expect(store.channelDetail(ch.id)?.runs.revenue).toBeUndefined();
	});

	test("an API that is switched off is `api_disabled`, not 'not monetized'; a refused query is `bad_request` and breaks nothing else", async () => {
		const { publisher, channel } = setup({
			ytScopes: WITH_REVENUE,
			ytRevenue: "api_disabled",
		});
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r).toMatchObject({
			status: "partial",
			errors: [{ scope: "revenue", reason: "api_disabled" }],
		});
		fake.modes.ytRevenue = "bad_request";
		clock.t += DAY;
		const b = await publisher.syncChannel(ch.id, { manual: false });
		expect(b).toMatchObject({
			status: "partial",
			errors: [{ scope: "revenue", reason: "bad_request" }],
			listed: 1,
		});
	});

	test("the sign-in asks the analytics permission by default and the revenue permission only when chosen", async () => {
		const { publisher } = setup();
		const url = (revenue?: boolean) =>
			new YouTube({
				clientId: "1234-abcd.apps.googleusercontent.com",
			}).authorizeUrl({
				redirectUri: "http://127.0.0.1:1/oauth/callback",
				state: "s",
				challenge: "c",
				...(revenue ? { revenue } : {}),
			});
		const scopeOf = (u: string) => new URL(u).searchParams.get("scope") ?? "";
		expect(scopeOf(url())).toBe(YOUTUBE_SCOPES);
		expect(scopeOf(url())).toContain(YOUTUBE_ANALYTICS_SCOPE);
		expect(scopeOf(url())).not.toContain("monetary");
		expect(scopeOf(url(true)).split(" ")).toEqual([
			...YOUTUBE_SCOPES.split(" "),
			YOUTUBE_MONETARY_SCOPE,
		]);
		// the revenue permission is a YouTube option only
		await expect(
			publisher.startConnect("tiktok", { revenue: true }),
		).rejects.toMatchObject({
			code: "bad_params",
		});
		const started = await publisher.startConnect("youtube", { revenue: true });
		expect(new URL(started.authorizeUrl).searchParams.get("scope")).toContain(
			YOUTUBE_MONETARY_SCOPE,
		);
		publisher.cancelConnect(started.id);
		const plain = await publisher.startConnect("youtube");
		expect(new URL(plain.authorizeUrl).searchParams.get("scope")).not.toContain(
			"monetary",
		);
		publisher.cancelConnect(plain.id);
	});
});

describe("comments: Instagram comment text", () => {
	// a post with no comment is a feed post: the insights of a reel (the fake's) always say five, and they win over the list's count
	const post = (i: number, comments: number, ageDays = i + 1) => ({
		id: String(1800100 + i),
		caption: `Post ${i}`,
		productType: comments === 0 ? ("FEED" as const) : ("REELS" as const),
		mediaType: comments === 0 ? ("IMAGE" as const) : ("VIDEO" as const),
		timestamp: ago(ageDays * DAY),
		likes: 10,
		comments,
	});
	const comment = (id: string, text: string, ageHours = 5) => ({
		id,
		text,
		timestamp: ago(ageHours * HOUR),
		like_count: 2,
		username: "someone_else",
	});

	test("the newest posts that have comments are read, text kept in the insights file only and the writer not at all, a later read replaces a post's list, and the cap counts requests", async () => {
		const { publisher, store, channel } = setup();
		const ch = channel("ig-1", "instagram");
		fake.catalog.igMedia = [
			...Array.from({ length: 13 }, (_, i) => post(i, 2)),
		];
		for (const m of fake.catalog.igMedia)
			fake.extra.comments[m.id] = [
				comment(`c-${m.id}-1`, `first words on ${m.id}`),
				comment(`c-${m.id}-2`, `second words on ${m.id}`, 2),
			];
		const r = await publisher.syncChannel(ch.id, { manual: true });
		expect(r.errors).not.toContainEqual(
			expect.objectContaining({ scope: "comments" }),
		);
		// one request per post, the newest ten of the posts that have comments
		expect(fake.extra.commentsAsked).toHaveLength(INSTAGRAM_SYNC_COMMENTS_MAX);
		expect(fake.extra.commentsAsked.map((c) => c.media)).toEqual(
			Array.from(
				{ length: INSTAGRAM_SYNC_COMMENTS_MAX },
				(_, i) => post(i, 2).id,
			),
		);
		const graph = fake.log.filter((l) => l.includes("/graph/"));
		expect(graph.length).toBeLessThanOrEqual(INSTAGRAM_SYNC_REQUESTS_MAX);
		const detail = store.channelDetail(ch.id);
		expect(Object.keys(detail?.comments ?? {})).toHaveLength(
			INSTAGRAM_SYNC_COMMENTS_MAX,
		);
		expect(detail?.comments?.[post(0, 2).id]?.comments[0]).toEqual({
			id: `c-${post(0, 2).id}-1`,
			text: `first words on ${post(0, 2).id}`,
			timestamp: expect.any(String),
			likeCount: 2,
			hidden: false,
		});
		// the writer's name is never kept (third parties): not in the file, not in the working shape
		expect(
			readFileSync(
				join(store.dir, "channel-insights", `${ch.id}.json`),
				"utf8",
			),
		).not.toContain("someone_else");
		// the words stay out of everything else: the channel analysis, the sync's own answer
		expect(
			readFileSync(join(store.dir, "channel-analysis.json"), "utf8"),
		).not.toContain("first words");
		expect(JSON.stringify(r)).not.toContain("first words");
		expect(JSON.stringify(r)).not.toContain("someone_else");

		// a day later one comment was deleted on Instagram: the list is replaced, not appended to
		clock.t += 21 * HOUR;
		const id0 = post(0, 2).id;
		fake.extra.comments[id0] = [
			comment(`c-${id0}-2`, `second words on ${id0}`, 2),
		];
		await publisher.syncChannel(ch.id, { manual: false });
		expect(
			store.channelDetail(ch.id)?.comments?.[id0]?.comments.map((c) => c.id),
		).toEqual([`c-${id0}-2`]);
	});

	test("it is asked about once a day (a person's press asks again)", async () => {
		const { publisher, channel } = setup();
		const ch = channel("ig-1", "instagram");
		fake.catalog.igMedia = [post(0, 2)];
		fake.extra.comments[post(0, 2).id] = [comment("c1", "hello")];
		await publisher.syncChannel(ch.id, { manual: false });
		expect(fake.extra.commentsAsked).toHaveLength(1);
		clock.t += 6 * HOUR;
		await publisher.syncChannel(ch.id, { manual: false });
		expect(fake.extra.commentsAsked).toHaveLength(1);
		clock.t += HOUR;
		await publisher.syncChannel(ch.id, { manual: true });
		expect(fake.extra.commentsAsked).toHaveLength(2);
		clock.t += 21 * HOUR;
		await publisher.syncChannel(ch.id, { manual: false });
		expect(fake.extra.commentsAsked).toHaveLength(3);
	});

	test("a connection without the permission is `scope_missing`, stays reported on the syncs in between, and a reconnect asks at once", async () => {
		const { publisher, store, channel } = setup({ igComments: "permission" });
		const ch = channel("ig-1", "instagram");
		fake.catalog.igMedia = [post(0, 2), post(1, 2)];
		const a = await publisher.syncChannel(ch.id, { manual: false });
		expect(a).toMatchObject({
			status: "partial",
			errors: [{ scope: "comments", reason: "scope_missing" }],
		});
		// one refusal ends the asking: it would be the same for every post
		expect(fake.extra.commentsAsked).toHaveLength(1);
		clock.t += 6 * HOUR;
		const b = await publisher.syncChannel(ch.id, { manual: false });
		expect(b).toMatchObject({
			status: "partial",
			errors: [{ scope: "comments", reason: "scope_missing" }],
		});
		expect(fake.extra.commentsAsked).toHaveLength(1);

		fake.modes.igComments = "ok";
		fake.extra.comments[post(0, 2).id] = [comment("c1", "hello")];
		clock.t += HOUR;
		store.saveChannel({ ...ch, connectedAt: iso(clock.t) });
		const c = await publisher.syncChannel(ch.id, { manual: false });
		expect(c).toMatchObject({ status: "synced", errors: [] });
		expect(
			store.channelDetail(ch.id)?.comments?.[post(0, 2).id]?.comments,
		).toHaveLength(1);
	});

	test("too many calls stops the asking with `rate_limited`; a sync whose insights already met a refusal does not ask for comments at all", async () => {
		const first = setup({ igComments: "rate" });
		const a = first.channel("ig-1", "instagram");
		fake.catalog.igMedia = [post(0, 2), post(1, 2)];
		expect(
			await first.publisher.syncChannel(a.id, { manual: false }),
		).toMatchObject({
			errors: [{ scope: "comments", reason: "rate_limited" }],
		});
		expect(fake.extra.commentsAsked).toHaveLength(1);
		fake.stop();

		const second = setup({ igMediaInsights: "rate" });
		const b = second.channel("ig-1", "instagram");
		fake.catalog.igMedia = [post(0, 2), post(1, 2)];
		const r = await second.publisher.syncChannel(b.id, { manual: true });
		expect(r.errors).toEqual([{ scope: "insights", reason: "rate_limited" }]);
		expect(fake.extra.commentsAsked).toHaveLength(0);
	});

	test("Graph that does not know a field is asked once more with the plain fields, inside the request cap; one post's own refusal does not stop the others", async () => {
		const { publisher, store, channel } = setup({ igComments: "fields" });
		const ch = channel("ig-1", "instagram");
		fake.catalog.igMedia = [post(0, 2), post(1, 2), post(2, 2)];
		for (const m of fake.catalog.igMedia)
			fake.extra.comments[m.id] = [
				{ id: `c${m.id}`, text: "plain", timestamp: ago(HOUR) },
			];
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r.errors).toEqual([]);
		// the first post: the full fields (refused), then the plain ones; the others start with the plain ones
		expect(
			fake.extra.commentsAsked.map((c) => c.fields.includes("hidden")),
		).toEqual([true, false, false, false]);
		expect(
			store.channelDetail(ch.id)?.comments?.[post(0, 2).id]?.comments[0],
		).toEqual({
			id: `c${post(0, 2).id}`,
			text: "plain",
			timestamp: expect.any(String),
			likeCount: 0,
			hidden: false,
		});

		const other = setup({ igComments: "other" });
		const o = other.channel("ig-1", "instagram");
		fake.catalog.igMedia = [post(0, 2), post(1, 2)];
		const refused = await other.publisher.syncChannel(o.id, { manual: false });
		expect(refused.errors).toMatchObject([
			{ scope: "comments", reason: "refused" },
		]);
		expect(fake.extra.commentsAsked).toHaveLength(2);
	});

	test("Graph code 2, HTTP 429 and HTTP 5xx with no Graph code end the asking like a rate limit and are tried again at the next sync", async () => {
		const expected = {
			service: "service_error",
			http_429: "rate_limited",
			http_500: "service_error",
		} as const;
		for (const [mode, reason] of Object.entries(expected)) {
			const { publisher, store, channel } = setup({
				igComments: mode as keyof typeof expected,
			});
			const ch = channel("ig-1", "instagram");
			fake.catalog.igMedia = [post(0, 2), post(1, 2), post(2, 2)];
			const r = await publisher.syncChannel(ch.id, { manual: false });
			expect(r.errors).toMatchObject([{ scope: "comments", reason }]);
			// the first refusal ends the asking: the other posts would meet the same
			expect(fake.extra.commentsAsked).toHaveLength(1);
			// not held back for a day
			fake.modes.igComments = "ok";
			fake.extra.comments[post(0, 2).id] = [comment("c1", "hello")];
			clock.t += HOUR;
			const again = await publisher.syncChannel(ch.id, { manual: false });
			expect(again).toMatchObject({ status: "synced", errors: [] });
			expect(
				store.channelDetail(ch.id)?.comments?.[post(0, 2).id]?.comments,
			).toHaveLength(1);
			fake.stop();
		}
	});

	test("what Instagram lists now decides what stays: a post with no comments gets an empty list, a post no longer listed is dropped, a post past the cap keeps its list", async () => {
		const { env } = setup();
		const row = (videoId: string, comments: number | undefined) => ({
			videoId,
			publishedAt: ago(DAY),
			...(comments === undefined
				? {}
				: { observation: { fetchedAt: iso(clock.t), values: { comments } } }),
		});
		const stored = (id: string) => ({
			fetchedAt: ago(2 * DAY),
			comments: [
				{
					id: `c-${id}`,
					text: `words on ${id}`,
					timestamp: ago(3 * DAY),
					likeCount: 1,
					hidden: false,
				},
			],
		});
		const prev = {
			...emptyDetail("ch_unit"),
			comments: {
				"1800900": stored("1800900"),
				"1800901": stored("1800901"),
				"1800902": stored("1800902"),
				"1800903": stored("1800903"),
			},
		};
		fake.extra.comments["1800901"] = [comment("c-new", "fresh")];
		const read = await readExtras({
			access: {
				kind: "instagram",
				account: { igUserId: IG_ACCOUNT, pageToken: CANARY.igPage },
			},
			clients: {
				youtube: new YouTubeExtra({ env }),
				comments: new InstagramComments({ env }),
			},
			channelId: "ch_unit",
			// 1800900 now has none; 1800901 has some; 1800902 is listed without a count (nothing is known: keep its list);
			// 1800903 is not listed any more
			read: {
				videos: [
					row("1800900", 0),
					row("1800901", 2),
					row("1800902", undefined),
				],
				errors: [],
			} as unknown as Parameters<typeof readExtras>[0]["read"],
			prev,
			now: clock.t,
			manual: true,
		});
		const next = read.change?.(prev);
		expect(Object.keys(next?.comments ?? {}).sort()).toEqual([
			"1800900",
			"1800901",
			"1800902",
		]);
		expect(next?.comments?.["1800900"]?.comments).toEqual([]);
		expect(next?.comments?.["1800901"]?.comments.map((c) => c.id)).toEqual([
			"c-new",
		]);
		expect(next?.comments?.["1800902"]?.comments.map((c) => c.id)).toEqual([
			"c-1800902",
		]);
	});

	test("a post is read only when its numbers say it has comments", async () => {
		const { env } = setup();
		const row = (videoId: string, comments: number, daysAgo: number) => ({
			videoId,
			publishedAt: ago(daysAgo * DAY),
			observation: { fetchedAt: iso(clock.t), values: { comments } },
		});
		const read = await readExtras({
			access: {
				kind: "instagram",
				account: { igUserId: IG_ACCOUNT, pageToken: CANARY.igPage },
			},
			clients: {
				youtube: new YouTubeExtra({ env }),
				comments: new InstagramComments({ env }),
			},
			channelId: "ch_unit",
			read: {
				videos: [
					row("1800900", 0, 1),
					row("1800901", 3, 2),
					row("1800902", 0, 3),
				],
				errors: [],
			} as unknown as Parameters<typeof readExtras>[0]["read"],
			prev: undefined,
			now: clock.t,
			manual: false,
		});
		expect(fake.extra.commentsAsked.map((c) => c.media)).toEqual(["1800901"]);
		expect(read.errors).toEqual([]);
	});

	test("comment text goes with the file: 30 days and a disconnect", async () => {
		const { publisher, store, channel } = setup();
		const ch = channel("ig-1", "instagram");
		fake.catalog.igMedia = [post(1, 1)];
		fake.extra.comments[post(1, 1).id] = [comment("c1", "kept for a while")];
		await publisher.syncChannel(ch.id, { manual: false });
		expect(fake.extra.commentsAsked.map((c) => c.media)).toEqual([
			post(1, 1).id,
		]);
		publisher.expireStoredData(clock.t + 10 * DAY);
		expect(
			Object.keys(store.channelDetail(ch.id)?.comments ?? {}),
		).toHaveLength(1);
		publisher.expireStoredData(clock.t + 31 * DAY);
		expect(
			Object.keys(store.channelDetail(ch.id)?.comments ?? {}),
		).toHaveLength(0);

		await publisher.syncChannel(ch.id, { manual: true });
		expect(
			Object.keys(store.channelDetail(ch.id)?.comments ?? {}),
		).toHaveLength(1);
		// a channel with an account is what a disconnect preserves (#1769); one without has nothing kept
		store.saveChannel({ ...ch, account: { id: IG_ACCOUNT, title: "ig" } });
		const answer = await publisher.disconnect(ch.id);
		expect(
			existsSync(join(store.dir, "channel-insights", `${ch.id}.json`)),
		).toBe(false);
		// the comment text is other people's words: the file kept for a reconnect (#1769, the #1770 side's rule) holds none of it
		expect(answer.preserved).toBeDefined();
		const kept = readdirSync(join(store.dir, "preserved")).map((n) =>
			readFileSync(join(store.dir, "preserved", n), "utf8"),
		);
		expect(kept).toHaveLength(1);
		expect(kept[0]).not.toContain("kept for a while");
		expect(kept[0]).not.toContain("someone_else");
	});

	test("no token, secret or canary is in any detail file", async () => {
		const { publisher, store, channel } = setup({ ytScopes: WITH_REVENUE });
		const y = channel("yt-1", "youtube");
		const i = channel("ig-1", "instagram");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		fake.catalog.igMedia = [post(0, 1)];
		fake.extra.comments[post(0, 1).id] = [comment("c1", "words")];
		fake.extra.revenue = { vidOne000001: 1 };
		fake.extra.jobs = [
			{
				id: "job-1",
				reportTypeId: "channel_reach_basic_a1",
				name: "x",
				createTime: ago(5 * DAY),
			},
		];
		fake.extra.reports = [
			reachReport("r1", 3, 30, [
				{ video: "vidOne000001", impressions: 5, ctr: 0.5 },
			]),
		];
		await publisher.syncChannel(y.id, { manual: true });
		await publisher.syncChannel(i.id, { manual: true });
		const dir = join(store.dir, "channel-insights");
		const files = readdirSync(dir);
		expect(files.sort()).toEqual(["ig-1.json", "yt-1.json"]);
		for (const f of files) {
			const text = readFileSync(join(dir, f), "utf8");
			for (const secret of Object.values(CANARY))
				expect(text).not.toContain(secret);
		}
	});
});

describe("the optional Meta permissions and the detail file's rules", () => {
	test("`instagram_manage_comments` is an optional permission: in `metaOptionalPermissions`, in no required list", () => {
		expect(INSTAGRAM_COMMENTS_PERMISSION).toBe("instagram_manage_comments");
		expect(oauth.metaOptionalPermissions).toContain(
			INSTAGRAM_COMMENTS_PERMISSION,
		);
		expect(oauth.metaOptionalPermissions).toContain(
			"instagram_manage_insights",
		);
		expect([...INSTAGRAM_OPTIONAL_PERMISSIONS]).toEqual(
			oauth.metaOptionalPermissions,
		);
		for (const p of oauth.metaOptionalPermissions)
			expect(oauth.metaPermissions).not.toContain(p);
	});

	test("the parts are blocks of the one insights file: the other blocks of #1770 survive every change, and what was written reads back whole", () => {
		const other = {
			readAt: "2026-01-02T00:00:00.000Z",
			columns: ["day", "views"],
			rows: [["2026-01-01", 5]] as (string | number)[][],
		};
		const file = {
			version: 1 as const,
			channelId: "c",
			platform: "youtube" as const,
			channel: { traffic: other },
			videos: { vid1: { daily: other } },
		};
		const detail = {
			...emptyDetail("c"),
			runs: {
				reach: { attemptedAt: "2026-01-03T00:00:00.000Z", outcome: "ok" },
				comments: {
					attemptedAt: "2026-01-03T00:00:00.000Z",
					outcome: "scope_missing",
				},
			},
			reach: {
				jobId: "job1",
				jobCreatedAt: "2026-01-01T00:00:00.000Z",
				reportsAfter: "2026-01-02T05:00:00.000Z",
				days: {
					"2026-01-01": {
						fetchedAt: "2026-01-03T00:00:00.000Z",
						videos: { vid1: { impressions: 100, ctr: 0.04 } },
					},
					// a day with nothing in it is still a day that was read
					"2026-01-02": { fetchedAt: "2026-01-03T00:00:00.000Z", videos: {} },
				},
			},
			revenue: {
				snapshots: [
					{
						fetchedAt: "2026-01-03T10:00:00.000Z",
						startDate: "2025-06-01",
						endDate: "2026-01-03",
						currency: "USD" as const,
						videos: { vid1: { estimatedRevenue: 4.2, cpm: 3.1 } },
					},
				],
			},
			comments: {
				m1: {
					fetchedAt: "2026-01-03T00:00:00.000Z",
					comments: [
						{
							id: "c1",
							text: "hello",
							timestamp: "2026-01-02T00:00:00.000Z",
							likeCount: 3,
							hidden: true,
						},
					],
				},
			},
		};
		const written = withDetail(file, "c", "youtube", detail);
		expect(written.channel.traffic).toBe(other);
		expect(written.videos.vid1?.daily).toBe(other);
		expect(detailOf(written, "c")).toEqual(detail);
		// a second change keeps the others and drops what the new detail no longer has
		const next = withDetail(written, "c", "youtube", emptyDetail("c"));
		expect(Object.keys(next.channel)).toEqual(["traffic"]);
		expect(Object.keys(next.videos)).toEqual(["vid1"]);
		expect(detailOf(next, "c")).toEqual(emptyDetail("c"));
		expect(detailOf(undefined, "c")).toBeUndefined();
	});

	test("`cutComments` returns the same object when nothing is old and cuts only the comment text by its own read time", () => {
		const old = "2026-01-02T00:00:00.000Z";
		const fresh = "2026-01-06T00:00:00.000Z";
		const table = (readAt: string) => ({
			readAt,
			columns: ["id", "text", "timestamp", "like_count", "hidden"],
			rows: [["c1", "hi", old, 0, 0]] as (string | number)[][],
		});
		const account = {
			readAt: old,
			columns: ["day", "n"],
			rows: [["2026-01-01", 1]] as (string | number)[][],
		};
		const file = {
			version: 1 as const,
			channelId: "c",
			platform: "instagram" as const,
			channel: { reach_follow_type: account },
			videos: {
				m1: { comments: table(old) },
				m2: { comments: table(fresh), insights: account },
				m3: { comments: table(old), insights: account },
			},
		};
		expect(cutComments(file, "2026-01-01T00:00:00.000Z")).toBe(file);
		const cut = cutComments(file, "2026-01-04T00:00:00.000Z");
		// the account numbers are not comment text: they stay with their own rule
		expect(cut?.channel.reach_follow_type).toBe(account);
		expect(Object.keys(cut?.videos ?? {})).toEqual(["m2", "m3"]);
		expect(Object.keys(cut?.videos.m3 ?? {})).toEqual(["insights"]);
		expect(Object.keys(cut?.videos.m2 ?? {})).toEqual(["comments", "insights"]);
		const empty = {
			...file,
			channel: {},
			videos: { m1: { comments: table(old) } },
		};
		expect(cutComments(empty, "2026-01-04T00:00:00.000Z")).toBeUndefined();
	});

	test("`cutComments` cuts a comments block that is not the shape this build writes, like an old one, and keeps the rest", () => {
		const account = {
			readAt: "2026-01-02T00:00:00.000Z",
			columns: ["day", "n"],
			rows: [["2026-01-01", 1]] as (string | number)[][],
		};
		const file = {
			version: 1 as const,
			channelId: "c",
			platform: "instagram" as const,
			channel: {},
			videos: {
				// `rows` is not an array: not a block this build wrote
				m1: {
					comments: {
						readAt: "2026-01-06T00:00:00.000Z",
						columns: [],
						rows: "x",
					},
				},
				m2: { insights: account },
			},
		};
		const cut = cutComments(
			file as unknown as Parameters<typeof cutComments>[0],
			"2026-01-04T00:00:00.000Z",
		);
		expect(Object.keys(cut?.videos ?? {})).toEqual(["m2"]);
		expect(cut?.videos.m2?.insights).toBe(account);
	});

	test("`detailOf` skips a block of its own that is damaged, never throws, and the comment text is never preserved", () => {
		const good = {
			readAt: "2026-01-02T00:00:00.000Z",
			columns: ["video_id", "impressions", "ctr"],
			rows: [["vidOne000001", 5, 0.5]] as (string | number)[][],
		};
		const file = {
			version: 1 as const,
			channelId: "c",
			platform: "youtube" as const,
			channel: {
				"reach_2026-01-01": good,
				"reach_2026-01-02": null,
				run_reach: {
					readAt: "2026-01-02T00:00:00.000Z",
					columns: [1],
					rows: [],
				},
			},
			videos: {},
		};
		const detail = detailOf(
			file as unknown as Parameters<typeof detailOf>[0],
			"c",
		);
		expect(detail).toBeDefined();
		expect(Object.keys(detail?.reach?.days ?? {})).toEqual(["2026-01-01"]);
		expect(detail?.runs.reach).toBeUndefined();
		// what a disconnect may not keep is named once, on the #1770 side, and holds the comment text's block name
		expect(NEVER_PRESERVED_BLOCKS).toContain(COMMENTS_BLOCK);
	});

	test("the Instagram comment cut never throws: a damaged neighbor file is skipped (the YouTube cut deletes it), a good file is cut in the same pass", async () => {
		const { publisher, store, channel } = setup();
		const ch = channel("ig-1", "instagram");
		const media = {
			id: "17900000000000001",
			caption: "Post",
			productType: "REELS" as const,
			mediaType: "VIDEO" as const,
			timestamp: ago(DAY),
			likes: 10,
			comments: 1,
		};
		fake.catalog.igMedia = [media];
		fake.extra.comments[media.id] = [
			{
				id: "c1",
				text: "old words",
				timestamp: ago(5 * HOUR),
				like_count: 2,
				username: "someone_else",
			},
		];
		await publisher.syncChannel(ch.id, { manual: false });
		expect(
			Object.keys(store.channelDetail(ch.id)?.comments ?? {}),
		).toHaveLength(1);
		const dir = join(store.dir, "channel-insights");
		await Bun.write(join(dir, "ig-damaged.json"), "{ not json");
		await Bun.write(join(dir, "notes.txt"), "not a file of this store");
		// the Instagram cut alone (as `expireStoredData` calls it after the YouTube one): damaged bytes are left to that cut
		expect(() =>
			store.expireInstagramComments(clock.t + 31 * DAY),
		).not.toThrow();
		expect(existsSync(join(dir, "ig-damaged.json"))).toBe(true);
		expect(
			Object.keys(store.channelDetail(ch.id)?.comments ?? {}),
		).toHaveLength(0);
		// the full pass: the damaged file goes (derived data), the note that is not ours stays
		expect(() => publisher.expireStoredData(clock.t + 31 * DAY)).not.toThrow();
		expect(existsSync(join(dir, "ig-damaged.json"))).toBe(false);
		expect(existsSync(join(dir, "notes.txt"))).toBe(true);
		// a missing folder is nothing to cut
		rmSync(dir, { recursive: true, force: true });
		expect(() =>
			store.expireInstagramComments(clock.t + 31 * DAY),
		).not.toThrow();
	});

	test("a damaged insights file is the sync's own `insights_file` error, these parts wait for a file they can use, and the sync still finishes", async () => {
		const { publisher, store, channel } = setup();
		const ch = channel("yt-1", "youtube");
		fake.catalog.ytVideos = [yt("vidOne000001")];
		await publisher.syncChannel(ch.id, { manual: false });
		const file = join(store.dir, "channel-insights", `${ch.id}.json`);
		await Bun.write(file, "{ not json");
		clock.t += DAY;
		const before = reachCalls().length;
		const r = await publisher.syncChannel(ch.id, { manual: false });
		expect(r.status).toBe("partial");
		// the file cannot be read: it says so once (#1770), and the parts that need it are not asked for nothing
		expect(r.errors).toEqual([
			{ scope: "insights_file", reason: "storage_unavailable" },
		]);
		expect(reachCalls()).toHaveLength(before);
		expect(r.listed).toBe(1);
	});
});
