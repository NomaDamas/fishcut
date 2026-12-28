// Followed accounts (glossary 팔로우 계정, #1650): registering YouTube, Instagram and TikTok accounts, reading their new
// videos into reference candidates, and what the daemon does by itself (only YouTube, only when due). Every read here
// answers from a fake: no real service is called.
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	type DiscoveryCandidate,
	DiscoveryProviderError,
	DiscoveryRegistry,
	importedCandidate,
} from "@fishcut/core/discovery";
import {
	FOLLOW_INTERVAL_MS,
	FOLLOW_KEEP_PER_ACCOUNT,
	FollowError,
	INSTAGRAM_FOLLOW_PROVIDER,
} from "@fishcut/core/discovery/follow";
import { parseYoutubeFeed } from "@fishcut/core/discovery/youtube-feed";
import { PublishError } from "@fishcut/core/publishing";
import { Daemon } from "../src/daemon.ts";
import type { FollowReaders } from "../src/followed-accounts.ts";
import { ReferenceDiscoveryService } from "../src/reference-discovery.ts";

const dirs: string[] = [];
const temp = () => {
	const p = mkdtempSync("/tmp/fishcut-follow-");
	dirs.push(p);
	return p;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const CHANNEL = "UCFixtureChannel00000001";
const ACCOUNT = `youtube:${CHANNEL}`;
const empty = () => new DiscoveryRegistry();
const ids = (n: number, from = 0) =>
	Array.from({ length: n }, (_, i) => `v${String(from + i).padStart(10, "0")}`);

/** A channel feed like YouTube's (15 newest uploads), as XML the real parser reads. */
function feedXml(videoIds: readonly string[], views = 100) {
	return `<feed xmlns:yt="y" xmlns:media="m" xmlns="a"><yt:channelId>${CHANNEL.slice(2)}</yt:channelId><title>Fixture channel</title>${videoIds
		.map(
			(id, i) =>
				`<entry><yt:videoId>${id}</yt:videoId><title>Video ${id}</title><link rel="alternate" href="https://www.youtube.com/shorts/${id}"/><author><name>Fixture channel</name></author><published>2026-11-${String(20 - (i % 15)).padStart(2, "0")}T00:00:00+00:00</published><media:group><media:community><media:statistics views="${views + i}"/></media:community></media:group></entry>`,
		)
		.join("")}</feed>`;
}
function youtubeFeed(current: { ids: string[]; views?: number }) {
	const calls: string[] = [];
	const reader: FollowReaders["youtube"] = {
		async read(channelId, account) {
			calls.push(channelId);
			if (channelId.endsWith("gone"))
				throw new FollowError("not_found", "채널을 찾을 수 없습니다");
			return parseYoutubeFeed(
				feedXml(current.ids, current.views),
				account,
				new Date().toISOString(),
			);
		},
	};
	return { reader, calls };
}
const reelAnswer = (name: string, codes: string[]) => ({
	business_discovery: {
		username: name,
		name: `Name of ${name}`,
		media: {
			data: codes.map((code, i) => ({
				id: String(i),
				permalink: `https://www.instagram.com/reel/${code}/`,
				media_product_type: "REELS",
				caption: `Caption ${code}`,
				timestamp: "2026-11-23T10:00:00+0000",
				like_count: 10 + i,
				comments_count: 1,
				view_count: 500 + i,
			})),
		},
	},
});
function instagramReader(
	options: {
		connected?: () => boolean;
		answer?: (name: string) => unknown;
	} = {},
) {
	const calls: string[] = [];
	const reader: NonNullable<FollowReaders["instagram"]> = {
		connected: options.connected ?? (() => true),
		async read(username) {
			calls.push(username);
			const answer = options.answer?.(username);
			if (answer instanceof Error) throw answer;
			return answer ?? reelAnswer(username, ["FIXTURE_001", "FIXTURE_002"]);
		},
	};
	return { reader, calls };
}
function service(
	dir: string,
	readers: Partial<FollowReaders>,
	options: { now?: () => number; auto?: boolean; gapMs?: number } = {},
) {
	return new ReferenceDiscoveryService(dir, empty(), {
		readers,
		options: { auto: false, gapMs: 0, ...options },
	});
}
const apiCode = (fn: () => Promise<unknown> | unknown) =>
	Promise.resolve()
		.then(fn)
		.then(
			() => "none",
			(e: { status?: number; body?: { code: string } }) =>
				`${e.status}:${e.body?.code}`,
		);

/** A Data API search provider that finds video v0000000000 with its own numbers and marker (the 30-day clock). */
function dataApiRegistry(at: string) {
	return new DiscoveryRegistry().register({
		id: "youtube-data-api",
		name: "fixture API",
		platforms: ["youtube"],
		available: () => true,
		limitation: "fixture",
		search: async () => {
			const c = importedCandidate(
				"https://www.youtube.com/shorts/v0000000000",
				at,
			);
			c.title = "API title";
			c.creator = "API channel";
			c.metrics = { ...c.metrics, views: 5, observed_at: at };
			c.evidence = {
				source: "youtube-data-api:videos.list",
				observed_at: at,
				short_form: "unknown",
				limitations: [],
			};
			c.api_data = {
				provider: "youtube-data-api",
				fetched_at: at,
				fields: ["title", "creator", "metrics"],
			};
			return [c];
		},
	});
}
async function runSearch(s: ReferenceDiscoveryService) {
	const run = s.start({ query: "x" });
	for (let i = 0; i < 100 && s.search(run.id).status === "running"; i++)
		await Bun.sleep(5);
	return run;
}

describe("YouTube accounts (channel feed)", () => {
	test("registering reads the feed once; the videos arrive tagged with the account", async () => {
		const feed = youtubeFeed({ ids: ids(15) });
		const s = service(temp(), { youtube: feed.reader });
		const r = await s.follow.follow({
			url: `https://www.youtube.com/channel/${CHANNEL}`,
		});
		expect(feed.calls).toEqual([CHANNEL]);
		expect(r.existing).toBe(false);
		expect(r.added).toBe(15);
		expect(r.account).toMatchObject({
			id: ACCOUNT,
			platform: "youtube",
			name: "Fixture channel",
			mode: "feed",
			candidates: 15,
			profile_url: `https://www.youtube.com/channel/${CHANNEL}`,
		});
		expect(r.account.checked_at).not.toBeNull();
		expect(r.account.error).toBeNull();
		const rows = s.follow.candidates(ACCOUNT);
		expect(rows).toHaveLength(15);
		expect(rows[0]?.account).toBe(ACCOUNT);
		expect(rows[0]?.evidence.source).toBe("youtube-channel-feed");
		// newest published first
		const dates = rows.map((c) => c.published_at ?? "");
		expect(dates).toEqual([...dates].sort().reverse());
		// not in the search results pool
		expect(s.results()).toHaveLength(0);
	});

	test("following the same account again changes nothing; a wrong channel is not registered", async () => {
		const feed = youtubeFeed({ ids: ids(3) });
		const s = service(temp(), { youtube: feed.reader });
		await s.follow.follow({ url: CHANNEL });
		const again = await s.follow.follow({
			url: `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL}`,
		});
		expect(again.existing).toBe(true);
		expect(again.added).toBe(0);
		expect(feed.calls).toHaveLength(1);
		expect(s.follow.list()).toHaveLength(1);
		expect(
			await apiCode(() => s.follow.follow({ url: "UCxxxxxxxxxxxxxxxxxxgone" })),
		).toBe("404:discovery_account_not_found");
		expect(s.follow.list()).toHaveLength(1);
	});

	test("a second read adds only what is new, once; the feed's same 15 are not announced again", async () => {
		const current = { ids: ids(15) };
		const feed = youtubeFeed(current);
		const s = service(temp(), { youtube: feed.reader });
		await s.follow.follow({ url: CHANNEL });
		const same = await s.follow.refresh(ACCOUNT);
		expect(same.added).toBe(0);
		expect(s.follow.candidates(ACCOUNT)).toHaveLength(15);
		current.ids = [...ids(2, 100), ...ids(15).slice(0, 13)];
		const fresh = await s.follow.refresh(ACCOUNT);
		expect(fresh.added).toBe(2);
		expect(s.follow.view(ACCOUNT).added).toBe(2);
		// the two that left the feed stay as candidates until the per-account limit
		expect(s.follow.candidates(ACCOUNT)).toHaveLength(17);
		// reading again the same feed announces nothing
		expect((await s.follow.refresh(ACCOUNT)).added).toBe(0);
	});

	test("numbers are the ones of the latest read", async () => {
		const current = { ids: ids(2), views: 100 };
		const feed = youtubeFeed(current);
		const s = service(temp(), { youtube: feed.reader });
		await s.follow.follow({ url: CHANNEL });
		expect(s.candidate("youtube:v0000000000").metrics.views).toBe(100);
		current.views = 5000;
		await s.follow.refresh(ACCOUNT);
		expect(s.candidate("youtube:v0000000000").metrics.views).toBe(5000);
	});

	test("an unsaved account candidate beyond the limit goes; saved ones and search results are untouched", async () => {
		const current = { ids: ids(15) };
		const feed = youtubeFeed(current);
		const s = service(temp(), { youtube: feed.reader });
		const search = s.import({
			url: "https://www.youtube.com/shorts/abcdefghijk",
		});
		await s.follow.follow({ url: CHANNEL });
		s.save("youtube:v0000000014", {});
		for (let round = 1; round <= 4; round++) {
			current.ids = ids(15, round * 15);
			await s.follow.refresh(ACCOUNT);
		}
		// 75 read, 30 kept unsaved + the saved one
		const held = s.follow.candidates(ACCOUNT);
		expect(held.filter((c) => !c.saved)).toHaveLength(FOLLOW_KEEP_PER_ACCOUNT);
		expect(held.some((c) => c.id === "youtube:v0000000014" && c.saved)).toBe(
			true,
		);
		expect(s.results().map((c) => c.id)).toEqual([search.id]);
	});

	test("a pruned video that is still in the feed comes back without being announced again", async () => {
		const current = { ids: ids(15) };
		const feed = youtubeFeed(current);
		const s = service(temp(), { youtube: feed.reader });
		await s.follow.follow({ url: CHANNEL });
		for (let round = 1; round <= 3; round++) {
			current.ids = ids(15, round * 15);
			await s.follow.refresh(ACCOUNT);
		}
		current.ids = ids(15);
		const back = await s.follow.refresh(ACCOUNT);
		expect(back.added).toBe(0);
	});

	test("a failed read is kept on the account and thrown; the next good read clears it", async () => {
		const current = { ids: ids(2) };
		const feed = youtubeFeed(current);
		let fail = false;
		const reader: FollowReaders["youtube"] = {
			read(channelId, account, signal) {
				if (fail)
					return Promise.reject(
						new FollowError("unreachable", "YouTube 피드에 닿지 못했습니다"),
					);
				return feed.reader.read(channelId, account, signal);
			},
		};
		const s = service(temp(), { youtube: reader });
		await s.follow.follow({ url: CHANNEL });
		fail = true;
		expect(await apiCode(() => s.follow.refresh(ACCOUNT))).toBe(
			"502:discovery_account_unreachable",
		);
		expect(s.follow.view(ACCOUNT).error?.code).toBe("unreachable");
		expect(s.follow.candidates(ACCOUNT)).toHaveLength(2);
		fail = false;
		await s.follow.refresh(ACCOUNT);
		expect(s.follow.view(ACCOUNT).error).toBeNull();
	});

	test("an @handle needs the Data API lookup; without it the person is told to paste the channel link", async () => {
		const feed = youtubeFeed({ ids: ids(1) });
		const none = service(temp(), {
			youtube: feed.reader,
			youtubeHandle: undefined,
		});
		expect(
			await apiCode(() =>
				none.follow.follow({
					url: "https://www.youtube.com/@fixture_channel",
				}),
			),
		).toBe("400:discovery_account_needs_channel_id");
		const asked: string[] = [];
		const s = service(temp(), {
			youtube: feed.reader,
			youtubeHandle: async (handle) => {
				asked.push(handle);
				return handle === "fixture_channel" ? CHANNEL : null;
			},
		});
		const r = await s.follow.follow({
			url: "https://www.youtube.com/@fixture_channel",
		});
		expect(r.account.id).toBe(ACCOUNT);
		expect(asked).toEqual(["fixture_channel"]);
		expect(
			await apiCode(() =>
				s.follow.follow({ url: "https://www.youtube.com/@fixture_nobody" }),
			),
		).toBe("404:discovery_account_not_found");
	});

	test("a video link, a legacy link and a bare @name are refused with the reason", async () => {
		const s = service(temp(), { youtube: youtubeFeed({ ids: [] }).reader });
		expect(
			await apiCode(() =>
				s.follow.follow({ url: "https://www.youtube.com/watch?v=abcdefghijk" }),
			),
		).toBe("400:discovery_account_needs_channel_id");
		expect(await apiCode(() => s.follow.follow({ url: "@someone" }))).toBe(
			"400:discovery_account_platform_required",
		);
		expect(
			await apiCode(() => s.follow.follow({ url: "x", platform: "vimeo" })),
		).toBe("400:bad_params");
	});
});

describe("candidates read into the existing store", () => {
	test("a feed read meets an imported link: the same candidate, the notes stay", async () => {
		const feed = youtubeFeed({ ids: ids(2) });
		const s = service(temp(), { youtube: feed.reader });
		s.import({
			url: "https://www.youtube.com/shorts/v0000000000",
			user_notes: "my judgment",
			interpretation: "hypothesis",
		});
		s.save("youtube:v0000000000", {});
		await s.follow.follow({ url: CHANNEL });
		const c = s.candidate("youtube:v0000000000");
		expect(c.user_notes).toBe("my judgment");
		expect(c.interpretation).toBe("hypothesis");
		expect(c.saved).toBe(true);
		// it was there before the account was followed: it stays what it was, outside the account's own list
		expect(c.account).toBeUndefined();
		expect(c.metrics.views).toBe(100);
		expect(c.title).toBe("Video v0000000000");
		expect([...s.saved()].filter((x) => x.id === c.id)).toHaveLength(1);
	});

	test("an agent's import beside feed numbers is not overwritten", async () => {
		const feed = youtubeFeed({ ids: ids(1) });
		const s = service(temp(), { youtube: feed.reader });
		const at = "2026-11-14T00:00:00.000Z";
		s.import({
			url: "https://www.youtube.com/shorts/v0000000000",
			metrics: { views: 777, observed_at: at },
			evidence: { source: "agent", observed_at: at },
		});
		await s.follow.follow({ url: CHANNEL });
		const c = s.candidate("youtube:v0000000000");
		expect(c.metrics.views).toBe(777);
		expect(c.evidence.source).toBe("agent");
	});

	test("a feed read never strips the 30-day marker of a candidate the Data API filled", async () => {
		const feed = youtubeFeed({ ids: ids(1) });
		const dir = temp();
		const at = new Date().toISOString();
		const registry = dataApiRegistry(at);
		const setup = {
			readers: { youtube: feed.reader },
			options: { auto: false, gapMs: 0 },
		};
		const s = new ReferenceDiscoveryService(dir, registry, setup);
		await runSearch(s);
		await s.follow.follow({ url: CHANNEL });
		const kept = s.candidate("youtube:v0000000000");
		// the Data API's numbers and its marker stay; the candidate was there first, so the feed does not tag it
		expect(kept.api_data?.provider).toBe("youtube-data-api");
		expect(kept.title).toBe("API title");
		expect(kept.metrics.views).toBe(5);
		expect(kept.account).toBeUndefined();
		s.stop();
		// the clock still runs: past 30 days the API data is cleared and the link stays
		const path = join(dir, "reference-discovery.json");
		const stored = JSON.parse(readFileSync(path, "utf8"));
		const row = stored.candidates.find(
			(c: DiscoveryCandidate) => c.id === "youtube:v0000000000",
		);
		expect(row.api_data.provider).toBe("youtube-data-api");
		row.api_data.fetched_at = new Date(
			Date.now() - 31 * 86_400_000,
		).toISOString();
		writeFileSync(path, JSON.stringify(stored));
		const later = new ReferenceDiscoveryService(dir, registry, setup);
		const cleared = later.candidate("youtube:v0000000000");
		expect(cleared.api_data).toBeUndefined();
		expect(cleared.title).toBe(cleared.url);
		expect(cleared.metrics.views).toBeNull();
		expect(cleared.account).toBeUndefined();
	});
});

describe("candidates and accounts that meet (review of #1660)", () => {
	const setup = (feed: ReturnType<typeof youtubeFeed>) => ({
		readers: { youtube: feed.reader },
		options: { auto: false, gapMs: 0 },
	});

	test("a Data API search that finds a followed account's video again keeps the tag", async () => {
		const feed = youtubeFeed({ ids: ids(2) });
		const s = new ReferenceDiscoveryService(
			temp(),
			dataApiRegistry(new Date().toISOString()),
			setup(feed),
		);
		await s.follow.follow({ url: CHANNEL });
		expect(s.candidate("youtube:v0000000000").account).toBe(ACCOUNT);
		const run = await runSearch(s);
		const found = s.candidate("youtube:v0000000000");
		// the search's numbers are the candidate's now, and it is still the account's
		expect(found.api_data?.provider).toBe("youtube-data-api");
		expect(found.account).toBe(ACCOUNT);
		expect(s.follow.candidates(ACCOUNT).map((c) => c.id)).toContain(found.id);
		expect(s.results().map((c) => c.id)).not.toContain(found.id);
		expect(s.results(run.id).map((c) => c.id)).toContain(found.id);
	});

	// f6e4f0f1d (#1650): following and unfollowing may remove feed-owned discoveries, while prior imports keep their origin.
	test("every subset imported before a follow survives an unfollow", async () => {
		const videos = ids(4);
		for (let mask = 0; mask < 1 << videos.length; mask++) {
			const imported = videos.filter((_, i) => mask & (1 << i));
			const feed = youtubeFeed({ ids: videos });
			const s = service(temp(), { youtube: feed.reader });
			try {
				for (const id of imported)
					s.import({ url: `https://www.youtube.com/shorts/${id}` });
				await s.follow.follow({ url: CHANNEL });
				expect(
					s.follow
						.candidates(ACCOUNT)
						.map((c) => c.id)
						.sort(),
					`mask ${mask}`,
				).toEqual(
					videos
						.filter((id) => !imported.includes(id))
						.map((id) => `youtube:${id}`)
						.sort(),
				);
				s.follow.unfollow(ACCOUNT);
				expect(
					s
						.results()
						.map((c) => c.id)
						.sort(),
					`mask ${mask}`,
				).toEqual(imported.map((id) => `youtube:${id}`).sort());
			} finally {
				s.stop();
			}
		}
	});

	test("candidates that were there before the account was followed keep their origin and survive unfollow", async () => {
		const feed = youtubeFeed({ ids: ids(4) });
		const s = service(temp(), { youtube: feed.reader });
		const url = (n: number) =>
			`https://www.youtube.com/shorts/v${String(n).padStart(10, "0")}`;
		// a person's import with notes, an import without notes, both unsaved
		s.import({ url: url(0), user_notes: "my notes" });
		s.import({ url: url(1) });
		await s.follow.follow({ url: CHANNEL });
		for (const n of [0, 1]) {
			const c = s.candidate(`youtube:v${String(n).padStart(10, "0")}`);
			expect(c.account).toBeUndefined();
			expect(s.results().map((r) => r.id)).toContain(c.id);
			expect(s.follow.candidates(ACCOUNT).map((r) => r.id)).not.toContain(c.id);
		}
		// the read made these two; a person wrote notes on one of them afterwards
		expect(s.candidate("youtube:v0000000002").account).toBe(ACCOUNT);
		s.import({ url: url(3), user_notes: "noted later" });
		s.follow.unfollow(ACCOUNT);
		expect(s.candidate("youtube:v0000000000").user_notes).toBe("my notes");
		expect(s.candidate("youtube:v0000000001").title).not.toBe("");
		// made by the read and left alone: gone; made by the read and noted: kept, without the tag
		expect(() => s.candidate("youtube:v0000000002")).toThrow();
		const noted = s.candidate("youtube:v0000000003");
		expect(noted.user_notes).toBe("noted later");
		expect(noted.account).toBeUndefined();
		expect(s.results().map((r) => r.id)).toEqual(
			expect.arrayContaining([
				"youtube:v0000000000",
				"youtube:v0000000001",
				"youtube:v0000000003",
			]),
		);
	});

	test("a feed read fills a candidate whose Data API numbers were cleared after 30 days", async () => {
		const dir = temp();
		const feed = youtubeFeed({ ids: ids(1) });
		const registry = dataApiRegistry(new Date().toISOString());
		const s = new ReferenceDiscoveryService(dir, registry, setup(feed));
		await runSearch(s);
		await s.follow.follow({ url: CHANNEL });
		s.stop();
		const path = join(dir, "reference-discovery.json");
		const stored = JSON.parse(readFileSync(path, "utf8"));
		for (const c of stored.candidates)
			if (c.api_data)
				c.api_data.fetched_at = new Date(
					Date.now() - 31 * 86_400_000,
				).toISOString();
		writeFileSync(path, JSON.stringify(stored));
		const later = new ReferenceDiscoveryService(dir, registry, setup(feed));
		const cleared = later.candidate("youtube:v0000000000");
		expect(cleared.evidence.source).toBe("youtube-data-api:cleared");
		expect(cleared.metrics.views).toBeNull();
		await later.follow.refresh(ACCOUNT);
		const filled = later.candidate("youtube:v0000000000");
		expect(filled.title).toBe("Video v0000000000");
		expect(filled.metrics.views).toBe(100);
		expect(filled.evidence.source).toBe("youtube-channel-feed");
		expect(filled.api_data).toBeUndefined();
	});

	test("the 50th place goes to one of two registrations that were reading at the same time", async () => {
		const gate = Promise.withResolvers<void>();
		const other = "UCaaaaaaaaaaaaaaaaaaaaaa";
		const reader: FollowReaders["youtube"] = {
			async read(_channel, account) {
				await gate.promise;
				return parseYoutubeFeed(
					feedXml(ids(1)),
					account,
					new Date().toISOString(),
				);
			},
		};
		const s = service(temp(), { youtube: reader });
		for (let i = 0; i < 49; i++)
			await s.follow.follow({ url: `@user${i}`, platform: "tiktok" });
		const a = s.follow.follow({ url: CHANNEL });
		const b = s.follow.follow({ url: other });
		gate.resolve();
		const settled = await Promise.allSettled([a, b]);
		expect(settled.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const refused = settled.find((r) => r.status === "rejected") as
			| PromiseRejectedResult
			| undefined;
		expect(refused?.reason?.body?.code).toBe("discovery_full");
		expect(s.follow.list()).toHaveLength(50);
	});

	test("a read that is canceled answers with its own code, not a plain error", async () => {
		const waits = (signal: AbortSignal) =>
			new Promise<never>((_, reject) =>
				signal.addEventListener("abort", () =>
					reject(new Error("Read canceled")),
				),
			);
		const feed = youtubeFeed({ ids: ids(1) });
		let slow = false;
		const reader: FollowReaders["youtube"] = {
			async read(channel, account, signal) {
				if (slow) return waits(signal);
				return feed.reader.read(channel, account, signal);
			},
		};
		const s = service(temp(), { youtube: reader });
		await s.follow.follow({ url: CHANNEL });
		slow = true;
		const refresh = apiCode(() => s.follow.refresh(ACCOUNT));
		await Bun.sleep(5);
		s.follow.unfollow(ACCOUNT);
		expect(await refresh).toBe("409:discovery_account_canceled");
		// the same while an account is being registered
		const registering = apiCode(() => s.follow.follow({ url: CHANNEL }));
		await Bun.sleep(5);
		s.follow.stop();
		expect(await registering).toBe("409:discovery_account_canceled");
	});

	test("an @handle while the Data API refuses calls says the wait, not the missing key, and makes no call", async () => {
		let calls = 0;
		const provider = {
			id: "youtube-data-api",
			name: "fixture API",
			platforms: ["youtube"] as const,
			available: () => true,
			limitation: "fixture",
			search: async () => [],
			channelIdForHandle: async () => {
				calls++;
				throw new DiscoveryProviderError(
					"quota_exceeded",
					"The daily quota is used up",
					Date.now() + 3 * 3_600_000,
				);
			},
		};
		const s = new ReferenceDiscoveryService(
			temp(),
			new DiscoveryRegistry().register(provider),
			setup(youtubeFeed({ ids: ids(1) })),
		);
		const url = "https://www.youtube.com/@fixture_channel";
		expect(await apiCode(() => s.follow.follow({ url }))).toBe(
			"429:discovery_account_rate_limited",
		);
		expect(calls).toBe(1);
		const again = await s.follow.follow({ url }).catch((e) => e);
		expect(again.body.code).toBe("discovery_account_rate_limited");
		expect(again.body.message).toContain("3시간");
		expect(again.body.message).not.toContain("API 키가 있어야");
		expect(calls).toBe(1);
		// and a missing key is still the missing key
		const keyless = new ReferenceDiscoveryService(
			temp(),
			new DiscoveryRegistry().register({
				...provider,
				available: () => false,
			}),
			setup(youtubeFeed({ ids: ids(1) })),
		);
		expect(await apiCode(() => keyless.follow.follow({ url }))).toBe(
			"400:discovery_account_needs_channel_id",
		);
	});

	test("reads do not look at the keychain unless Meta data is held", async () => {
		let looks = 0;
		const ig = instagramReader({
			connected: () => {
				looks++;
				return true;
			},
		});
		const feed = youtubeFeed({ ids: ids(2) });
		const s = service(temp(), { youtube: feed.reader, instagram: ig.reader });
		await s.follow.follow({ url: CHANNEL });
		for (let i = 0; i < 5; i++) {
			s.results();
			s.saved();
			s.searches();
			s.follow.list();
			s.candidate("youtube:v0000000000");
		}
		expect(looks).toBe(0);
		// with Meta data held the look is reused for a few seconds: a polling screen costs one
		await s.follow.follow({ url: "@someone", platform: "instagram" });
		await s.follow.refresh("instagram:someone");
		looks = 0;
		for (let i = 0; i < 20; i++) {
			s.results();
			s.follow.list();
		}
		expect(looks).toBeLessThanOrEqual(1);
	});
});

describe("Instagram accounts (Business Discovery, only when a person refreshes)", () => {
	test("registering and listing make no call", async () => {
		const ig = instagramReader();
		const s = service(temp(), { instagram: ig.reader });
		const r = await s.follow.follow({
			url: "https://www.instagram.com/Fixture_Channel/",
		});
		expect(r.account).toMatchObject({
			id: "instagram:fixture_channel",
			mode: "business_discovery",
			ready: true,
			checked_at: null,
			candidates: 0,
		});
		s.follow.list();
		s.follow.list();
		await s.follow.refreshDue();
		await s.follow.refreshFeeds();
		expect(ig.calls).toHaveLength(0);
	});

	test("one refresh is one call; the reels arrive as Meta API data with a 30-day marker", async () => {
		const ig = instagramReader();
		const s = service(temp(), { instagram: ig.reader });
		await s.follow.follow({ url: "instagram.com/fixture_channel" });
		const r = await s.follow.refresh("instagram:fixture_channel");
		expect(ig.calls).toEqual(["fixture_channel"]);
		expect(r.added).toBe(2);
		expect(r.account.name).toBe("Name of fixture_channel");
		const [first] = s.follow.candidates("instagram:fixture_channel");
		expect(first?.api_data?.provider).toBe(INSTAGRAM_FOLLOW_PROVIDER);
		expect(first?.metrics.views).toBeGreaterThanOrEqual(500);
		expect(first?.account).toBe("instagram:fixture_channel");
		expect(first?.thumbnail_url).toBeNull();
		// the same refresh again is another call, and announces nothing
		expect((await s.follow.refresh("instagram:fixture_channel")).added).toBe(0);
		expect(ig.calls).toHaveLength(2);
	});

	test("without a connected Instagram a refresh makes no call and says what to do", async () => {
		const ig = instagramReader({ connected: () => false });
		const s = service(temp(), { instagram: ig.reader });
		const r = await s.follow.follow({ url: "@someone", platform: "instagram" });
		expect(r.account.ready).toBe(false);
		expect(await apiCode(() => s.follow.refresh(r.account.id))).toBe(
			"409:discovery_account_not_connected",
		);
		expect(ig.calls).toHaveLength(0);
		const none = service(temp(), {});
		const a = await none.follow.follow({ url: "@x", platform: "instagram" });
		expect(a.account.ready).toBe(false);
		expect(await apiCode(() => none.follow.refresh(a.account.id))).toBe(
			"409:discovery_account_not_connected",
		);
	});

	test.each([
		["not_professional", 422],
		["scope_missing", 409],
		["token_rejected", 409],
		["rate_limited", 429],
		["network", 502],
		["refused", 502],
	] as const)(
		"Instagram refusal %s is stored on the account and thrown with status %s",
		async (code, status) => {
			const ig = instagramReader({
				answer: () =>
					new PublishError(code, "Instagram business discovery: words"),
			});
			const s = service(temp(), { instagram: ig.reader });
			await s.follow.follow({ url: "@someone", platform: "instagram" });
			const caught = await s.follow
				.refresh("instagram:someone")
				.catch(
					(e: { status: number; body: { code: string; message: string } }) => e,
				);
			expect((caught as { status: number }).status).toBe(status);
			const stored = s.follow.view("instagram:someone").error;
			expect(stored?.message).toContain("Instagram");
			expect(s.follow.view("instagram:someone").checked_at).toBeNull();
		},
	);

	test("a token Meta rejects clears what Business Discovery gave (the person took the access away)", async () => {
		let reject = false;
		const ig = instagramReader({
			answer: () =>
				reject
					? new PublishError(
							"token_rejected",
							"Instagram business discovery: refused",
						)
					: undefined,
		});
		const s = service(temp(), { instagram: ig.reader });
		await s.follow.follow({ url: "@someone", platform: "instagram" });
		await s.follow.refresh("instagram:someone");
		s.save("instagram:FIXTURE_001", { user_notes: "keep me" });
		reject = true;
		await s.follow.refresh("instagram:someone").catch(() => {});
		const c = s.candidate("instagram:FIXTURE_001");
		expect(c.api_data).toBeUndefined();
		expect(c.title).toBe(c.url);
		expect(c.metrics.views).toBeNull();
		expect(c.user_notes).toBe("keep me");
		expect(c.saved).toBe(true);
		expect(c.evidence.limitations.join(" ")).toContain("연결이 끊겨");
	});

	test("when no Instagram channel is connected any more, its data is cleared on the next read", async () => {
		let connected = true;
		const ig = instagramReader({ connected: () => connected });
		const s = service(temp(), { instagram: ig.reader });
		await s.follow.follow({ url: "@someone", platform: "instagram" });
		await s.follow.refresh("instagram:someone");
		expect(s.candidate("instagram:FIXTURE_001").api_data).toBeDefined();
		connected = false;
		// the connection state is reused for a few seconds like the provider state; a fresh service looks at once
		const dir = temp();
		const t = service(dir, { instagram: instagramReader().reader });
		await t.follow.follow({ url: "@someone", platform: "instagram" });
		await t.follow.refresh("instagram:someone");
		t.stop();
		const gone = service(dir, {
			instagram: instagramReader({ connected: () => false }).reader,
		});
		expect(gone.candidate("instagram:FIXTURE_001").api_data).toBeUndefined();
		expect(gone.candidate("instagram:FIXTURE_001").title).toContain(
			"instagram.com",
		);
	});

	test("a failed connection look is unknown, not disconnected: reads still answer, nothing is cleared, a refresh says why", async () => {
		let broken = false;
		const unreadable = () =>
			new PublishError(
				"keychain_unavailable",
				"the macOS keychain could not be read; unlock it or check its permissions",
			);
		const ig = instagramReader({
			connected: () => {
				if (broken) throw unreadable();
				return true;
			},
			answer: () => (broken ? unreadable() : undefined),
		});
		const s = service(temp(), { instagram: ig.reader });
		await s.follow.follow({ url: "@someone", platform: "instagram" });
		await s.follow.refresh("instagram:someone");
		expect(s.candidate("instagram:FIXTURE_001").api_data).toBeDefined();
		broken = true;
		expect(s.follow.instagramConnected(true)).toBeUndefined();
		// every ordinary read still answers and keeps what Meta gave
		expect(s.follow.list()[0]?.ready).toBe(false);
		expect(() => s.results()).not.toThrow();
		expect(s.candidate("instagram:FIXTURE_001").api_data).toBeDefined();
		// a refresh does not claim "not connected": the read under it reports the real reason
		const code = await apiCode(() => s.follow.refresh("instagram:someone"));
		expect(code).toContain("discovery_account_refused");
		expect(code).not.toContain("not_connected");
		expect(s.candidate("instagram:FIXTURE_001").api_data).toBeDefined();
	});

	test("Meta data older than 30 days is cleared with its own words; the link stays", async () => {
		const dir = temp();
		const ig = instagramReader();
		const s = service(dir, { instagram: ig.reader });
		await s.follow.follow({ url: "@someone", platform: "instagram" });
		await s.follow.refresh("instagram:someone");
		s.stop();
		const path = join(dir, "reference-discovery.json");
		const raw = JSON.parse(readFileSync(path, "utf8"));
		for (const c of raw.candidates)
			c.api_data.fetched_at = new Date(
				Date.now() - 31 * 86_400_000,
			).toISOString();
		writeFileSync(path, JSON.stringify(raw));
		const later = service(dir, { instagram: ig.reader });
		const c = later.candidate("instagram:FIXTURE_001");
		expect(c.api_data).toBeUndefined();
		expect(c.metrics.views).toBeNull();
		expect(c.url).toBe("https://www.instagram.com/reel/FIXTURE_001/");
		expect(c.evidence.limitations.join(" ")).toContain("Instagram API");
		expect(c.evidence.limitations.join(" ")).not.toContain("YouTube");
	});
});

describe("TikTok accounts (never read)", () => {
	test("registered with its open link; refresh only marks it checked; no reader is touched", async () => {
		const feed = youtubeFeed({ ids: [] });
		const ig = instagramReader();
		let now = Date.parse("2026-11-24T09:00:00Z");
		const s = service(
			temp(),
			{ youtube: feed.reader, instagram: ig.reader },
			{ now: () => now },
		);
		const r = await s.follow.follow({ url: "https://www.tiktok.com/@SomeOne" });
		expect(r.account).toMatchObject({
			id: "tiktok:someone",
			mode: "manual",
			profile_url: "https://www.tiktok.com/@someone",
			checked_at: null,
		});
		now += 86_400_000;
		const marked = await s.follow.refresh("tiktok:someone");
		expect(marked.account.checked_at).toBe("2026-11-25T09:00:00.000Z");
		expect(marked.added).toBe(0);
		expect(feed.calls).toHaveLength(0);
		expect(ig.calls).toHaveLength(0);
		// a video of that account is added by `discover import`, and counts as an ordinary candidate
		const c = s.import({ url: "https://www.tiktok.com/@someone/video/123456" });
		expect(c.platform).toBe("tiktok");
	});
});

describe("unfollowing, limits and the store", () => {
	test("unfollow removes unsaved candidates; saved ones stay without the tag", async () => {
		const feed = youtubeFeed({ ids: ids(3) });
		const s = service(temp(), { youtube: feed.reader });
		await s.follow.follow({ url: CHANNEL });
		s.save("youtube:v0000000001", { user_notes: "keep" });
		s.follow.unfollow(ACCOUNT);
		expect(s.follow.list()).toHaveLength(0);
		expect(s.saved().map((c) => c.id)).toEqual(["youtube:v0000000001"]);
		expect(s.saved()[0]?.account).toBeUndefined();
		expect(s.saved()[0]?.user_notes).toBe("keep");
		expect(() => s.candidate("youtube:v0000000000")).toThrow();
		expect(() => s.follow.view(ACCOUNT)).toThrow();
	});

	test("accounts, seen ids and the last read survive a restart; a bad row is dropped, the file is not quarantined", async () => {
		const dir = temp();
		const feed = youtubeFeed({ ids: ids(3) });
		const s = service(dir, { youtube: feed.reader });
		await s.follow.follow({ url: CHANNEL });
		s.follow.refresh(ACCOUNT).catch(() => {});
		s.stop();
		const path = join(dir, "reference-discovery.json");
		const raw = JSON.parse(readFileSync(path, "utf8"));
		expect(raw.version).toBe(1);
		raw.accounts.push({ id: "bad", platform: "vimeo" }, "junk");
		writeFileSync(path, JSON.stringify(raw));
		const reboot = service(dir, { youtube: feed.reader });
		expect(reboot.storeError).toBeNull();
		expect(reboot.follow.list().map((a) => a.id)).toEqual([ACCOUNT]);
		expect(reboot.follow.candidates(ACCOUNT)).toHaveLength(3);
		// the ids already announced are remembered: nothing is new
		expect((await reboot.follow.refresh(ACCOUNT)).added).toBe(0);
		expect(existsSync(path)).toBe(true);
	});

	test("a store without the accounts key opens as before", () => {
		const dir = temp();
		writeFileSync(
			join(dir, "reference-discovery.json"),
			JSON.stringify({ version: 1, candidates: [], searches: [] }),
		);
		const s = service(dir, {});
		expect(s.storeError).toBeNull();
		expect(s.follow.list()).toEqual([]);
	});

	test("at most 50 accounts", async () => {
		const s = service(temp(), {});
		for (let i = 0; i < 50; i++)
			await s.follow.follow({ url: `@user${i}`, platform: "tiktok" });
		expect(
			await apiCode(() =>
				s.follow.follow({ url: "@one.more", platform: "tiktok" }),
			),
		).toBe("409:discovery_full");
	});
});

describe("the daemon's own reads", () => {
	test("only YouTube accounts that are due are read; Instagram and TikTok never", async () => {
		let now = Date.parse("2026-11-24T09:00:00Z");
		const feed = youtubeFeed({ ids: ids(1) });
		const ig = instagramReader();
		const dir = temp();
		const s = service(
			dir,
			{ youtube: feed.reader, instagram: ig.reader },
			{ now: () => now },
		);
		await s.follow.follow({ url: CHANNEL });
		await s.follow.follow({ url: "@someone", platform: "instagram" });
		await s.follow.follow({ url: "@someone", platform: "tiktok" });
		expect(feed.calls).toHaveLength(1);
		await s.follow.refreshDue();
		expect(feed.calls).toHaveLength(1);
		now += FOLLOW_INTERVAL_MS - 1000;
		await s.follow.refreshDue();
		expect(feed.calls).toHaveLength(1);
		now += 2000;
		await s.follow.refreshDue();
		expect(feed.calls).toHaveLength(2);
		expect(ig.calls).toHaveLength(0);
		// a restart does not read again at once: the last attempt is stored
		s.stop();
		const reboot = service(
			dir,
			{ youtube: feed.reader, instagram: ig.reader },
			{ now: () => now + 60_000 },
		);
		await reboot.follow.refreshDue();
		expect(feed.calls).toHaveLength(2);
	});

	test("a failed read waits an hour, not six", async () => {
		let now = Date.parse("2026-11-24T09:00:00Z");
		let fail = false;
		const feed = youtubeFeed({ ids: ids(1) });
		const reader: FollowReaders["youtube"] = {
			read(channelId, account, signal) {
				if (fail)
					return Promise.reject(
						new FollowError("unreachable", "닿지 못했습니다"),
					);
				return feed.reader.read(channelId, account, signal);
			},
		};
		const s = service(temp(), { youtube: reader }, { now: () => now });
		await s.follow.follow({ url: CHANNEL });
		now += FOLLOW_INTERVAL_MS;
		fail = true;
		await s.follow.refreshDue();
		expect(s.follow.view(ACCOUNT).error?.code).toBe("unreachable");
		fail = false;
		now += 30 * 60_000;
		await s.follow.refreshDue();
		expect(s.follow.view(ACCOUNT).error).not.toBeNull();
		now += 31 * 60_000;
		await s.follow.refreshDue();
		expect(s.follow.view(ACCOUNT).error).toBeNull();
	});

	test("the timer is unref'd and stop() ends it", async () => {
		const s = new ReferenceDiscoveryService(temp(), empty(), {
			readers: { youtube: youtubeFeed({ ids: [] }).reader },
			options: { tickMs: 5, startDelayMs: 5, gapMs: 0 },
		});
		await s.follow.follow({ url: CHANNEL });
		s.stop();
		const after = s.follow.active;
		await Bun.sleep(30);
		expect(s.follow.active).toBe(after);
	});
});

describe("over the daemon's socket", () => {
	test("follow, list, refresh, candidates and unfollow, with the YouTube feed read from a fake feed server", async () => {
		const feedServer = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: (req) =>
				new URL(req.url).pathname === "/feeds/videos.xml"
					? new Response(feedXml(ids(4)))
					: new Response("no", { status: 404 }),
		});
		const saved = {
			FISHCUT_API_FAKE_ONLY: process.env.FISHCUT_API_FAKE_ONLY,
			FISHCUT_API_BASE_YOUTUBE_CHANNEL_FEED:
				process.env.FISHCUT_API_BASE_YOUTUBE_CHANNEL_FEED,
		};
		process.env.FISHCUT_API_FAKE_ONLY = "1";
		process.env.FISHCUT_API_BASE_YOUTUBE_CHANNEL_FEED = `http://127.0.0.1:${feedServer.port}`;
		const daemon = new Daemon({ dataDir: temp(), discoveryRegistry: empty() });
		await daemon.start();
		try {
			const call = async (path: string, body?: object) => {
				const response = await fetch(`http://localhost${path}`, {
					unix: daemon.socketPath,
					method: body ? "POST" : "GET",
					...(body
						? {
								body: JSON.stringify(body),
								headers: { "Content-Type": "application/json" },
							}
						: {}),
				});
				return (await response.json()) as Record<string, unknown> & {
					ok: boolean;
					error?: { code: string };
				};
			};
			const made = await call("/api/discover/accounts", {
				url: `https://www.youtube.com/channel/${CHANNEL}`,
			});
			expect(made.ok).toBe(true);
			expect(made.added).toBe(4);
			const id = encodeURIComponent(ACCOUNT);
			const list = (await call("/api/discover/accounts")) as unknown as {
				accounts: { id: string; candidates: number }[];
			};
			expect(list.accounts).toHaveLength(1);
			expect(list.accounts[0]?.candidates).toBe(4);
			const rows = (await call(
				`/api/discover/accounts/${id}/candidates`,
			)) as unknown as { candidates: DiscoveryCandidate[] };
			expect(rows.candidates).toHaveLength(4);
			const again = await call(`/api/discover/accounts/${id}/refresh`, {});
			expect(again.ok).toBe(true);
			expect(again.added).toBe(0);
			const all = (await call(
				"/api/discover/accounts/refresh",
				{},
			)) as unknown as {
				results: { id: string; ok: boolean; added: number }[];
			};
			expect(all.results).toEqual([{ id: ACCOUNT, ok: true, added: 0 }]);
			// Instagram is not connected on this daemon: a refresh is refused before any call
			await call("/api/discover/accounts", {
				url: "@someone",
				platform: "instagram",
			});
			const refused = await call(
				`/api/discover/accounts/${encodeURIComponent("instagram:someone")}/refresh`,
				{},
			);
			expect(refused.ok).toBe(false);
			expect(refused.error?.code).toBe("discovery_account_not_connected");
			const bad = await call("/api/discover/accounts", {
				url: "https://example.com/x",
			});
			expect(bad.ok).toBe(false);
			expect(bad.error?.code).toBe("discovery_account_bad_target");
			expect(
				(
					(await call(`/api/discover/accounts/${id}/unfollow`, {})) as {
						ok: boolean;
					}
				).ok,
			).toBe(true);
			const left = (await call("/api/discover/accounts")) as unknown as {
				accounts: unknown[];
			};
			expect(left.accounts).toHaveLength(1);
			expect(daemon.referenceDiscovery.busy).toBe(0);
		} finally {
			await daemon.stop();
			feedServer.stop(true);
			for (const [k, v] of Object.entries(saved))
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
		}
	});
});

describe("the CLI", () => {
	test("follow, accounts, feed, refresh, unfollow reach the same daemon; no real service is called", async () => {
		const feedServer = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => new Response(feedXml(ids(2))),
		});
		const saved = {
			FISHCUT_API_FAKE_ONLY: process.env.FISHCUT_API_FAKE_ONLY,
			FISHCUT_API_BASE_YOUTUBE_CHANNEL_FEED:
				process.env.FISHCUT_API_BASE_YOUTUBE_CHANNEL_FEED,
		};
		process.env.FISHCUT_API_FAKE_ONLY = "1";
		process.env.FISHCUT_API_BASE_YOUTUBE_CHANNEL_FEED = `http://127.0.0.1:${feedServer.port}`;
		const dir = temp();
		const daemon = new Daemon({ dataDir: dir, discoveryRegistry: empty() });
		await daemon.start();
		const cli = async (...args: string[]) => {
			const proc = Bun.spawn(
				[
					process.execPath,
					"apps/cli/main.ts",
					"--data-dir",
					dir,
					"--keep-daemon",
					"discover",
					...args,
					"--json",
				],
				{
					cwd: process.cwd(),
					stdout: "pipe",
					stderr: "pipe",
					env: process.env,
				},
			);
			const out = await new Response(proc.stdout).text();
			return { code: await proc.exited, out: JSON.parse(out || "{}") };
		};
		try {
			const made = await cli(
				"follow",
				`https://www.youtube.com/channel/${CHANNEL}`,
			);
			expect(made.code).toBe(0);
			expect(made.out.added).toBe(2);
			const listed = await cli("accounts");
			expect(listed.out.accounts[0].id).toBe(ACCOUNT);
			expect((await cli("feed", ACCOUNT)).out.candidates).toHaveLength(2);
			const refreshed = await cli("refresh", ACCOUNT);
			expect(refreshed.code).toBe(0);
			expect(refreshed.out.added).toBe(0);
			expect((await cli("refresh")).out.results[0]).toMatchObject({ ok: true });
			const tiktok = await cli("follow", "@someone", "--platform", "tiktok");
			expect(tiktok.out.account.id).toBe("tiktok:someone");
			expect(
				(await cli("refresh", "tiktok:someone")).out.account.checked_at,
			).not.toBeNull();
			const ig = await cli("follow", "https://www.instagram.com/someone/");
			expect((await cli("refresh", ig.out.account.id)).code).not.toBe(0);
			const bad = await cli("follow");
			expect(bad.code).not.toBe(0);
			expect((await cli("unfollow", ACCOUNT)).code).toBe(0);
			expect((await cli("accounts")).out.accounts).toHaveLength(2);
		} finally {
			await daemon.stop();
			feedServer.stop(true);
			for (const [k, v] of Object.entries(saved))
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
		}
	});
});

test("an account's read that could not be saved is in the daemon's log with its cause", async () => {
	const dir = temp();
	const feed = youtubeFeed({ ids: ids(2) });
	const s = service(dir, { youtube: feed.reader });
	await s.follow.follow({ url: CHANNEL });
	const file = join(dir, "reference-discovery.json");
	rmSync(file, { force: true });
	mkdirSync(file);
	const log = spyOn(console, "error").mockImplementation(() => {});
	try {
		await s.follow.refresh(ACCOUNT);
		expect(log.mock.calls).toEqual([
			[
				"the followed accounts could not be saved",
				expect.stringMatching(/EISDIR|ENOTEMPTY|EEXIST/),
			],
		]);
	} finally {
		log.mockRestore();
	}
});
