import { afterAll, describe, expect, test } from "bun:test";
import {
	clearApiData,
	DiscoveryProviderError,
	type DiscoveryRequest,
	importedCandidate,
	observedBy,
} from "./index.ts";
import {
	isoDurationSeconds,
	nextPacificMidnight,
	YOUTUBE_DATA_KEY,
	YoutubeDataApiProvider,
} from "./youtube.ts";

// A fake YouTube Data API on this machine: every test answers from `reply`, and `seen` records each request.
const KEY = "fixture-key-value";
const seen: URL[] = [];
let reply: (url: URL) => Response = () => Response.json({ items: [] });
const server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(req) {
		const url = new URL(req.url);
		seen.push(url);
		return reply(url);
	},
});
afterAll(() => server.stop(true));
const base = `http://127.0.0.1:${server.port}/youtube/v3`;
const now = Date.parse("2026-11-15T12:00:00.000Z");
const provider = (key: string | null = KEY) =>
	new YoutubeDataApiProvider({
		keys: (name) =>
			name === YOUTUBE_DATA_KEY ? (key ?? undefined) : undefined,
		baseUrl: base,
		env: { FISHCUT_API_FAKE_ONLY: "1" },
		now: () => now,
	});
const request: DiscoveryRequest = {
	query: "개발자 브이로그",
	platform: "youtube",
	period: "week",
	limit: 3,
};
const signal = () => new AbortController().signal;
const CHANNEL = "UCFixtureChannel00000001";
const video = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	snippet: {
		title: `Video ${id}`,
		channelId: CHANNEL,
		channelTitle: "Fixture channel",
		publishedAt: "2026-11-12T03:04:05Z",
		thumbnails: {
			high: { url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` },
		},
	},
	statistics: { viewCount: "12345", commentCount: "7" },
	contentDetails: { duration: "PT45S" },
	...extra,
});
const searchHit = (id: string) => ({
	id: { kind: "youtube#video", videoId: id },
	snippet: {
		title: `Snippet ${id}`,
		channelId: CHANNEL,
		channelTitle: "Fixture channel",
	},
});
const googleError = (status: number, reason: string, headers = {}) =>
	Response.json(
		{
			error: {
				code: status,
				message: `refused ${KEY}`,
				errors: [{ reason, domain: "youtube.quota" }],
			},
		},
		{ status, headers },
	);
const failure = (p: Promise<unknown>) =>
	p.then(
		() => {
			throw new Error("expected a refusal");
		},
		(e) => e as DiscoveryProviderError,
	);

describe("YouTube Data API search", () => {
	test("search.list then one batched videos.list; API facts kept, unknowns stay null", async () => {
		seen.length = 0;
		reply = (url) =>
			url.pathname.endsWith("/search")
				? Response.json({
						items: [
							searchHit("aaaaaaaaaaa"),
							searchHit("bbbbbbbbbbb"),
							searchHit("aaaaaaaaaaa"),
							{ id: { kind: "youtube#channel", channelId: "UCx" } },
						],
					})
				: Response.json({
						items: [
							video("aaaaaaaaaaa"),
							video("bbbbbbbbbbb", {
								statistics: {},
								snippet: {
									title: "Hidden stats",
									channelId: "https://evil.test/channel",
									thumbnails: {
										high: { url: "https://evil.test/x.jpg" },
									},
								},
							}),
						],
					});
		const result = await provider().search(request, signal());
		const rows = Array.isArray(result) ? result : result.candidates;
		expect(rows.map((c) => c.source_id)).toEqual([
			"aaaaaaaaaaa",
			"bbbbbbbbbbb",
		]);
		const [a, b] = rows;
		expect(a?.url).toBe("https://www.youtube.com/watch?v=aaaaaaaaaaa");
		expect(a?.metrics.views).toBe(12345);
		expect(a?.metrics.likes).toBeNull();
		expect(a?.metrics.comments).toBe(7);
		expect(a?.metrics.outlier).toBeNull();
		expect(a?.duration_s).toBe(45);
		expect(a?.channel_url).toBe(`https://www.youtube.com/channel/${CHANNEL}`);
		expect(b?.channel_url).toBeUndefined();
		expect(a?.published_at).toBe("2026-11-12T03:04:05.000Z");
		expect(a?.thumbnail_url).toBe(
			"https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg",
		);
		expect(a?.evidence.short_form).toBe("unknown");
		expect(a?.api_data?.fetched_at).toBe(new Date(now).toISOString());
		expect(a?.api_data?.fields).toContain("metrics");
		expect(b?.metrics.views).toBeNull();
		expect(b?.metrics.observed_at).toBeNull();
		expect(b?.thumbnail_url).toBeNull();
		expect(seen).toHaveLength(2);
		const [search, videos] = seen;
		expect(search?.searchParams.get("type")).toBe("video");
		expect(search?.searchParams.get("videoDuration")).toBe("short");
		expect(search?.searchParams.get("maxResults")).toBe("3");
		expect(search?.searchParams.get("q")).toBe("개발자 브이로그");
		expect(search?.searchParams.get("publishedAfter")).toBe(
			new Date(now - 7 * 86_400_000).toISOString(),
		);
		expect(search?.searchParams.get("key")).toBe(KEY);
		expect(videos?.pathname).toEndWith("/videos");
		expect(videos?.searchParams.get("id")).toBe("aaaaaaaaaaa,bbbbbbbbbbb");
		expect(videos?.searchParams.get("part")).toBe(
			"snippet,statistics,contentDetails",
		);
		// maxResults is not a parameter of videos.list with `id`
		expect(videos?.searchParams.has("maxResults")).toBe(false);
	});

	test("a quarter asks for the last 90 days", async () => {
		seen.length = 0;
		reply = () => Response.json({ items: [] });
		await provider().search({ ...request, period: "quarter" }, signal());
		expect(seen[0]?.searchParams.get("publishedAfter")).toBe(
			new Date(now - 90 * 86_400_000).toISOString(),
		);
	});

	test("period all sends no publishedAfter; an empty answer is no candidates and no videos call", async () => {
		seen.length = 0;
		reply = () => Response.json({ items: [] });
		expect(
			await provider().search({ ...request, period: "all" }, signal()),
		).toEqual([]);
		expect(seen).toHaveLength(1);
		expect(seen[0]?.searchParams.has("publishedAfter")).toBe(false);
	});

	test("quota refusal names the Pacific midnight reset and never the key", async () => {
		reply = () => googleError(403, "quotaExceeded");
		const error = await failure(provider().search(request, signal()));
		expect(error).toBeInstanceOf(DiscoveryProviderError);
		expect(error.code).toBe("quota_exceeded");
		expect(error.retry_at).toBe(nextPacificMidnight(now));
		expect(error.message).not.toContain(KEY);
	});

	test("rate refusal waits Retry-After; a bad key is rejected without echoing it", async () => {
		reply = () =>
			googleError(429, "rateLimitExceeded", { "retry-after": "30" });
		const rate = await failure(provider().search(request, signal()));
		expect(rate.code).toBe("rate_limited");
		expect(rate.retry_at).toBe(now + 30_000);
		reply = () => googleError(400, "badRequest");
		const bad = await failure(provider().search(request, signal()));
		expect(bad.code).toBe("key_rejected");
		expect(bad.retry_at).toBeUndefined();
		expect(`${bad.message} ${JSON.stringify(bad)}`).not.toContain(KEY);
		expect(bad.message).not.toContain("127.0.0.1");
		reply = () => googleError(403, "accessNotConfigured");
		expect(
			(await failure(provider().search(request, signal()))).message,
		).toContain("not enabled");
	});

	test("a videos.list failure keeps the snippets the search already paid for and says why", async () => {
		reply = (url) =>
			url.pathname.endsWith("/search")
				? Response.json({ items: [searchHit("ccccccccccc")] })
				: new Response("oops", { status: 500 });
		const result = await provider().search(request, signal());
		expect(Array.isArray(result)).toBe(false);
		if (Array.isArray(result)) return;
		expect(result.candidates[0]?.title).toBe("Snippet ccccccccccc");
		expect(result.candidates[0]?.metrics.views).toBeNull();
		expect(result.warnings[0]).toContain("조회수와 길이를 읽지 못했습니다");
	});

	test("no key: no request; the fake-only switch refuses a remote address", async () => {
		seen.length = 0;
		const p = provider(null);
		expect(p.available()).toBe(false);
		expect((await failure(p.search(request, signal()))).code).toBe(
			"key_missing",
		);
		expect(seen).toHaveLength(0);
		const remote = new YoutubeDataApiProvider({
			keys: () => KEY,
			env: { FISHCUT_API_FAKE_ONLY: "1" },
		});
		expect((await failure(remote.search(request, signal()))).code).toBe(
			"unreachable",
		);
	});

	test("refresh reads stored ids again in batches of 50 and leaves out the ones the API no longer returns", async () => {
		seen.length = 0;
		reply = (url) =>
			Response.json({
				items: (url.searchParams.get("id") ?? "")
					.split(",")
					.filter((id) => !id.endsWith("x"))
					.map((id) => video(id)),
			});
		const ids = Array.from(
			{ length: 51 },
			(_, i) => `${String(i).padStart(10, "0")}${i === 3 ? "x" : "a"}`,
		);
		const found = await provider().refresh(ids, signal());
		expect(found).toHaveLength(50);
		expect(found.some((c) => c.source_id === ids[3])).toBe(false);
		expect(seen).toHaveLength(2);
	});

	test("duration and quota reset helpers", () => {
		expect(isoDurationSeconds("PT1M5S")).toBe(65);
		expect(isoDurationSeconds("PT2H")).toBe(7200);
		expect(isoDurationSeconds("P1DT1S")).toBe(86401);
		expect(isoDurationSeconds("PT")).toBeNull();
		expect(isoDurationSeconds("45")).toBeNull();
		// 2026-11-15 12:00 UTC is 04:00 PST (UTC-8): the next reset is 2026-11-16 08:00 UTC
		expect(new Date(nextPacificMidnight(now)).toISOString()).toBe(
			"2026-11-16T08:00:00.000Z",
		);
		// a DST change between now and the next midnight takes that midnight's offset
		// 2026-11-01 01:00 PDT -> 2026-11-02 00:00 PST = 08:00 UTC (not 07:00)
		expect(
			new Date(
				nextPacificMidnight(Date.parse("2026-11-01T08:00:00Z")),
			).toISOString(),
		).toBe("2026-11-02T08:00:00.000Z");
		// 2026-03-08 01:00 PST -> 2026-03-09 00:00 PDT = 07:00 UTC (not 08:00)
		expect(
			new Date(
				nextPacificMidnight(Date.parse("2026-03-08T09:00:00Z")),
			).toISOString(),
		).toBe("2026-03-09T07:00:00.000Z");
		// in July (PDT, UTC-7) the reset is 07:00 UTC
		expect(
			new Date(
				nextPacificMidnight(Date.parse("2026-07-01T10:00:00Z")),
			).toISOString(),
		).toBe("2026-07-02T07:00:00.000Z");
	});
});

// 5a95268c9, e8e9e4eb4 (#1211): the next quota reset is the first instant of the next Pacific calendar day, across DST changes.
test("a Pacific quota reset crosses exactly one date boundary", () => {
	const date = new Intl.DateTimeFormat("en-US", {
		timeZone: "America/Los_Angeles",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	});
	const dayMs = 86_400_000;
	// Walk each calendar date, including both clock changes, year-end and leap day. At 08:30 UTC the two clock changes are still ahead.
	for (
		let now = Date.UTC(2024, 0, 1, 8, 30);
		now < Date.UTC(2027, 0, 1);
		now += dayMs
	) {
		const reset = nextPacificMidnight(now);
		const instant = new Date(now).toISOString();
		expect(reset > now && reset - now <= 25 * 3_600_000, instant).toBe(true);
		expect(date.format(reset - 1), instant).toBe(date.format(now));
		expect(date.format(reset), instant).not.toBe(date.format(now));
	}
});

test("clearing API data leaves a provider-owned marker so the next search refills the numbers", () => {
	const c = importedCandidate("https://www.youtube.com/watch?v=aaaaaaaaaaa");
	c.title = "API title";
	c.channel_url = `https://www.youtube.com/channel/${CHANNEL}`;
	c.metrics = {
		...c.metrics,
		views: 9,
		observed_at: new Date(now).toISOString(),
	};
	c.evidence = { ...c.evidence, source: "youtube-data-api:videos.list" };
	c.api_data = {
		provider: "youtube-data-api",
		fetched_at: new Date(now).toISOString(),
		fields: ["title", "channel_url", "metrics"],
	};
	clearApiData(c, "aged out");
	expect(c.title).toBe(c.url);
	expect(c.channel_url).toBeNull();
	expect(c.metrics.views).toBeNull();
	expect(c.evidence.source).toBe("youtube-data-api:cleared");
	expect(observedBy(c.evidence.source, "youtube-data-api")).toBe(true);
	expect(observedBy("youtube-data-api", "youtube-data-api")).toBe(true);
	expect(observedBy("youtube-data-api-x:1", "youtube-data-api")).toBe(false);
	expect(c.api_data).toBeUndefined();
});
