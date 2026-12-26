// Metrics (glossary 게시 지표) and the history of the saved words, against the fake platform server: the numbers each service
// gives (YouTube views, likes, comments and retention; Instagram insights with saves; TikTok counts), what is said when a
// service does not give one (a scope the sign-in lacks, an API switched off, a metric a post does not have), snapshots kept
// one per fetch, and one history step per saved edit. No real service.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Channel,
	COPY_RESTORE_LABEL,
	MemoryVault,
	Publisher,
	type PublishRequest,
	TIKTOK_DIRECT_SCOPES,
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

function setup(modes: Parameters<typeof startFakePlatforms>[0] = {}) {
	fake = startFakePlatforms(modes);
	const dir = mkdtempSync(join(tmpdir(), "fishcut-metrics-"));
	dirs.push(dir);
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
		vault: new MemoryVault(),
		env,
		...(modes.ttScopes?.includes("video.publish")
			? { probeDuration: async () => 10 }
			: {}),
		poll: { interval: 0, attempts: 5 },
		wait: async () => {},
		notReadyWait: 0,
	});
	return { dir, publisher };
}

const copy = {
	title: "A test short",
	description: "Words.",
	tags: [],
	pinnedComment: "",
};
const req = (
	channel: Channel,
	extra: Partial<PublishRequest> = {},
): PublishRequest => ({
	channel,
	copy,
	privacy: "private",
	madeForKids: false,
	containsSyntheticMedia: false,
	...extra,
});
async function browse(url: string) {
	const hop = await fetch(url, { redirect: "manual" });
	await fetch(hop.headers.get("location") ?? "");
}
async function until<T>(f: () => T | undefined): Promise<T> {
	for (let i = 0; i < 200; i++) {
		const v = f();
		if (v) return v;
		await Bun.sleep(10);
	}
	throw new Error("timed out");
}
async function connected(
	p: Publisher,
	platform: "youtube" | "tiktok",
): Promise<Channel> {
	const c = await p.startConnect(platform);
	await browse(c.authorizeUrl);
	const done = await until(() =>
		p.connection(c.id)?.status === "waiting" ? undefined : p.connection(c.id),
	);
	return p.store.channel(done.channel?.id ?? "") as Channel;
}
async function instagram(p: Publisher): Promise<Channel> {
	const c = await p.startConnect("instagram");
	const state = new URL(c.authorizeUrl).searchParams.get("state");
	const done = await p.completeInstagram(
		c.id,
		`https://www.facebook.com/connect/login_success.html#access_token=${CANARY.igUser}&state=${state}`,
	);
	return p.store.channel(done.channel?.id ?? "") as Channel;
}
async function published(
	p: Publisher,
	dir: string,
	channel: Channel,
	extra: Partial<PublishRequest> = {},
) {
	const path = join(dir, "short.mp4");
	writeFileSync(
		path,
		new Uint8Array(4096).map((_, i) => i % 251),
	);
	const r = req(channel, extra);
	const { review } = await p.review(r, path);
	return p.upload(r, path, review.hash, { project: "/p" });
}

describe("metrics", () => {
	test("YouTube: views, likes, comments and retention; shares, saves and reach are named as not given", async () => {
		const { publisher, dir } = setup();
		const record = await published(
			publisher,
			dir,
			await connected(publisher, "youtube"),
		);
		const snap = await publisher.fetchMetrics(record.id);
		expect(snap.values).toEqual({
			views: 1234,
			likes: 56,
			comments: 7,
			retentionPercent: 62.5,
			avgWatchSeconds: 18,
		});
		expect(snap.gaps.map((g) => `${g.metric}:${g.reason}`).sort()).toEqual([
			"reach:not_available",
			"saves:not_available",
			"shares:not_available",
		]);
		expect(publisher.store.snapshots(record.id)).toHaveLength(1);
	});

	test("YouTube: retention needs a scope the sign-in lacks, or an API that is switched off: said, the rest still given", async () => {
		for (const [mode, reason] of [
			["scope_missing", "scope_missing"],
			["api_disabled", "api_disabled"],
		] as const) {
			const { publisher, dir } = setup({ ytAnalytics: mode });
			const record = await published(
				publisher,
				dir,
				await connected(publisher, "youtube"),
			);
			const snap = await publisher.fetchMetrics(record.id);
			expect(snap.values.views).toBe(1234);
			expect(snap.gaps).toContainEqual({ metric: "retentionPercent", reason });
			expect(snap.values.retentionPercent).toBeUndefined();
			fake.stop();
		}
	});

	test("every fetch is one snapshot, kept in order", async () => {
		const { publisher, dir } = setup();
		const record = await published(
			publisher,
			dir,
			await connected(publisher, "youtube"),
		);
		await publisher.fetchMetrics(record.id);
		await publisher.fetchMetrics(record.id);
		const all = publisher.store.allSnapshots();
		expect(all[record.id]).toHaveLength(2);
		expect(
			(all[record.id]?.[0]?.fetchedAt ?? "") <=
				(all[record.id]?.[1]?.fetchedAt ?? ""),
		).toBe(true);
	});

	test("Instagram: insights with saves and the average watch time in seconds; a missing metric is a gap, a refused permission is scope_missing", async () => {
		const { publisher, dir } = setup();
		const record = await published(publisher, dir, await instagram(publisher));
		const snap = await publisher.fetchMetrics(record.id);
		expect(snap.values).toEqual({
			views: 900,
			reach: 700,
			likes: 80,
			comments: 5,
			shares: 3,
			saves: 11,
			avgWatchSeconds: 7.5,
		});
		fake.stop();

		const b = setup({ igInsights: "no_saves" });
		const r2 = await published(
			b.publisher,
			b.dir,
			await instagram(b.publisher),
		);
		const s2 = await b.publisher.fetchMetrics(r2.id);
		expect(s2.values.saves).toBeUndefined();
		expect(s2.gaps).toContainEqual({
			metric: "saves",
			reason: "not_available",
		});
		fake.stop();

		const c = setup({ igInsights: "permission" });
		const r3 = await published(
			c.publisher,
			c.dir,
			await instagram(c.publisher),
		);
		const s3 = await c.publisher.fetchMetrics(r3.id);
		expect(s3.values).toEqual({});
		expect(s3.gaps.filter((g) => g.reason === "scope_missing").length).toBe(7);
		expect(JSON.stringify(s3)).not.toContain(CANARY.igPage);
		fake.stop();

		// `publish.metrics` asks every group of a reel even after one was refused for too many calls (only the channel
		// analysis sync stops early, #1674): the reel's two groups are two requests, and each number says why it is missing
		// (#2223: a limit that passes is not "the service does not give it")
		const d = setup({ igInsights: "rate" });
		const r4 = await published(
			d.publisher,
			d.dir,
			await instagram(d.publisher),
		);
		const s4 = await d.publisher.fetchMetrics(r4.id);
		expect(fake.state.igInsightsAsked).toEqual(["1800001", "1800001"]);
		for (const metric of [
			"views",
			"reach",
			"likes",
			"comments",
			"shares",
			"saves",
			"avgWatchSeconds",
		] as const)
			expect(s4.gaps).toContainEqual({ metric, reason: "rate_limited" });
	});

	test("TikTok: a Direct Post has counts; an inbox draft has no post yet, so nothing is asked; a missing scope is said", async () => {
		const ttScopes = TIKTOK_DIRECT_SCOPES.join(",");
		const { publisher, dir } = setup({ ttScopes });
		const channel = await connected(publisher, "tiktok");
		const direct = await published(publisher, dir, channel, {
			tiktok: {
				mode: "direct",
				settings: {
					privacyLevel: "SELF_ONLY",
					consent: true,
					allowComment: true,
					allowDuet: false,
					allowStitch: false,
				},
			},
		});
		const snap = await publisher.fetchMetrics(direct.id);
		expect(snap.values).toEqual({
			views: 4321,
			likes: 210,
			comments: 12,
			shares: 9,
		});
		fake.stop();

		const b = setup();
		const ch = await connected(b.publisher, "tiktok");
		const inbox = await published(b.publisher, b.dir, ch);
		expect(inbox.postId).toBeUndefined();
		expect(inbox.publishId).toBe("ttpub1");
		const s2 = await b.publisher.fetchMetrics(inbox.id);
		expect(s2.gaps).toEqual([{ metric: "all", reason: "no_post_id" }]);
		expect(fake.log.some((l) => l.includes("/v2/video/query/"))).toBe(false);
		fake.stop();

		const c = setup({ ttQuery: "scope_missing", ttScopes });
		const ch3 = await connected(c.publisher, "tiktok");
		const d3 = await published(c.publisher, c.dir, ch3, {
			tiktok: {
				mode: "direct",
				settings: {
					privacyLevel: "SELF_ONLY",
					consent: true,
					allowComment: true,
					allowDuet: false,
					allowStitch: false,
				},
			},
		});
		const s3 = await c.publisher.fetchMetrics(d3.id);
		expect(s3.gaps).toContainEqual({ metric: "all", reason: "scope_missing" });
		expect(JSON.stringify(s3)).not.toContain(CANARY.ttAccess);
	});

	test("nothing to read for a publish that did not finish, or a record that is not there", async () => {
		const { publisher } = setup();
		await expect(publisher.fetchMetrics("pub_nope")).rejects.toMatchObject({
			code: "no_record",
		});
		publisher.store.saveRecord({
			id: "pub_x",
			project: "/p",
			channelId: "c",
			platform: "youtube",
			filename: "a",
			sha256: "s",
			bytes: 1,
			title: "t",
			privacy: "private",
			status: "uncertain",
			approval: "a",
			createdAt: new Date().toISOString(),
		});
		await expect(publisher.fetchMetrics("pub_x")).rejects.toMatchObject({
			code: "not_published",
		});
	});

	test("a refused token ends the fetch with token_rejected and no snapshot", async () => {
		const { publisher, dir } = setup();
		const record = await published(
			publisher,
			dir,
			await connected(publisher, "youtube"),
		);
		fake.modes.ytRefresh = "invalid_grant";
		await expect(publisher.fetchMetrics(record.id)).rejects.toMatchObject({
			code: "token_rejected",
		});
		expect(publisher.store.snapshots(record.id)).toHaveLength(0);
	});
});

describe("the history of the saved words", () => {
	test("one step per edit; a save that changes nothing is no step; restoring is a step too", () => {
		const { publisher } = setup();
		const base = {
			title: "",
			description: "",
			tags: [] as string[],
			pinnedComment: "",
		};
		expect(
			publisher.saveCopy("/p", { ...base, title: "One" }, "title"),
		).toEqual({ changed: true });
		expect(
			publisher.saveCopy("/p", { ...base, title: "One" }, "title"),
		).toEqual({ changed: false });
		publisher.saveCopy(
			"/p",
			{ ...base, title: "One", description: "d" },
			"description",
		);
		publisher.saveCopy(
			"/p",
			{ ...base, title: "One", description: "d", tags: ["a"] },
			"tags",
		);
		let h = publisher.copyOf("/p").history;
		expect(h.map((s) => s.label)).toEqual(["title", "description", "tags"]);
		publisher.restoreCopy("/p", 0);
		h = publisher.copyOf("/p").history;
		expect(h.map((s) => s.label)).toEqual([
			"title",
			"description",
			"tags",
			COPY_RESTORE_LABEL,
		]);
		expect(publisher.copyOf("/p").copy).toEqual({ ...base, title: "One" });
		expect(() => publisher.restoreCopy("/p", 9)).toThrow(/no step 9/);
		// another project has its own history
		expect(publisher.copyOf("/q")).toEqual({ copy: null, history: [] });
	});
});
