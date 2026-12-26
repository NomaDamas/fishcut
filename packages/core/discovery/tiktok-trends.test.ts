// No keychain, network or TikTok account. The transport is a fixture and cannot call fetch.
import { expect, test } from "bun:test";
import type { DiscoveryRequest } from "./index.ts";
import { TIKTOK_DISCOVERY_KEY, TikTokTrendsProvider } from "./tiktok-trends.ts";

const advertiser = "1234567890123456789";
const token = "synthetic-discovery-grant";
const env = { FISHCUT_TIKTOK_ADVERTISER_ID: advertiser };
const signal = () => new AbortController().signal;
const request: DiscoveryRequest = {
	query: "#여행",
	platform: "tiktok",
	period: "month",
	country_code: "kr",
	limit: 10,
};
const tag = (id: string, name = "여행", country = "KR") => ({
	hashtag_id: id,
	hashtag_name: name,
	top_country_list: [country],
	views: 12000,
	posts: 321,
});
const clip = (id: string) => ({
	video_id: id,
	share_url: `https://www.tiktok.com/@sample/video/${id}?tracking=ignored`,
	embed_url: "https://ignored.invalid/123",
	views: 9999,
});
const ok = (list: unknown[]) => Response.json({ code: 0, data: { list } });

function fixture(respond: (url: URL) => Response) {
	const urls: URL[] = [];
	const reads: string[] = [];
	const provider = new TikTokTrendsProvider({
		env,
		keyPresent: () => true,
		keys: (name) => {
			reads.push(name);
			return name === TIKTOK_DISCOVERY_KEY ? token : undefined;
		},
		fetch: async (url, init) => {
			expect(init).toMatchObject({
				method: "GET",
				redirect: "error",
				credentials: "omit",
				headers: { "Access-Token": token },
			});
			expect(url.origin).toBe("https://business-api.tiktok.com");
			expect(url.href).not.toContain(token);
			expect(url.searchParams.get("advertiser_id")).toBe(advertiser);
			expect(url.searchParams.get("discovery_type")).toBe("HASHTAG");
			urls.push(url);
			return respond(url);
		},
	});
	return { provider, urls, reads };
}

test("an explicitly configured advertiser can search. Only matching official video links survive, with no inferred metrics", async () => {
	const { provider, urls, reads } = fixture((url) =>
		url.pathname.endsWith("/trending_list/")
			? ok([tag("1", "여행", "US"), tag("2", "other"), tag("3")])
			: ok([
					{
						hashtag_id: "3",
						top_video_list: [
							clip("8123123123123123123"),
							clip("8123123123123123123"),
							{ ...clip("55"), video_id: "12" },
							{
								video_id: "4",
								share_url: "https://example.com/@author/video/4",
							},
							{ video_id: "9", share_url: "https://www.instagram.com/reel/9/" },
							{
								video_id: "8",
								share_url: `https://www.tiktok.com/@${token}/video/8`,
							},
						],
					},
					{ hashtag_id: "1", top_video_list: [clip("6")] },
				]),
	);
	expect(provider.available()).toBe(true);
	expect(reads).toEqual([]);
	expect(urls).toEqual([]);
	const result = await provider.search(request, signal());
	expect(reads).toEqual([TIKTOK_DISCOVERY_KEY]);
	expect(urls.map((url) => url.pathname)).toEqual([
		"/open_api/v1.3/discovery/trending_list/",
		"/open_api/v1.3/discovery/video_list/",
	]);
	expect(urls[1]?.searchParams.get("hashtag_ids")).toBe('["3"]');
	for (const url of urls) {
		expect(url.searchParams.get("date_range")).toBe("30DAY");
		expect(url.searchParams.get("country_code")).toBe("KR");
	}
	expect(result.candidates).toHaveLength(1);
	expect(result.candidates[0]).toMatchObject({
		url: "https://www.tiktok.com/@sample/video/8123123123123123123",
		id: "tiktok:8123123123123123123",
		creator: null,
		thumbnail_url: null,
		published_at: null,
		metrics: { views: null, likes: null, comments: null, observed_at: null },
		evidence: { source: provider.id },
	});
	for (const value of [
		advertiser,
		token,
		"ignored.invalid",
		"tracking",
		"12000",
		"9999",
	])
		expect(JSON.stringify(result)).not.toContain(value);
});

test("browsing takes at most ten country-eligible tags, one batch, interleaved and clipped to the requested limit", async () => {
	const ids = Array.from({ length: 20 }, (_, i) => String(i + 1));
	const { provider, urls } = fixture((url) =>
		url.pathname.endsWith("/trending_list/")
			? ok(ids.map((id) => tag(id, `tag${id}`, "US")))
			: ok(
					ids.map((id) => ({
						hashtag_id: id,
						top_video_list: [clip(id), clip(`${id}01`)],
					})),
				),
	);
	const result = await provider.search(
		{
			...request,
			query: "*",
			limit: 3,
			period: "week",
			country_code: undefined,
		},
		signal(),
	);
	expect(result.candidates.map((c) => c.source_id)).toEqual(["1", "2", "3"]);
	expect(urls).toHaveLength(2);
	expect(urls[1]?.searchParams.get("hashtag_ids")).toBe(
		JSON.stringify(ids.slice(0, 10)),
	);
	expect(urls[1]?.searchParams.get("date_range")).toBe("7DAY");
	expect(urls[1]?.searchParams.get("country_code")).toBe("US");
});

test("unsupported queries, unmatched countries, absent grants, fake-only and cancellation never trigger a video search", async () => {
	const { provider, urls } = fixture(() => ok([tag("1", "여행", "JP")]));
	for (const change of [
		{ query: "two tags" },
		{ country_code: "USA" },
		{ period: "year" as const },
		{ period: "all" as const },
	]) {
		await expect(
			provider.search({ ...request, ...change }, signal()),
		).rejects.toMatchObject({ code: "bad_response" });
	}
	expect(urls).toHaveLength(0);
	const none = await provider.search(request, signal());
	expect(none.candidates).toEqual([]);
	expect(none.warnings).toHaveLength(1);
	expect(urls).toHaveLength(1);
	let calls = 0;
	for (const config of [{}, env, { ...env, FISHCUT_API_FAKE_ONLY: "1" }]) {
		const unavailable = new TikTokTrendsProvider({
			env: config,
			keyPresent: () => false,
			keys: () => undefined,
			fetch: async () => {
				calls++;
				return ok([]);
			},
		});
		expect(unavailable.available()).toBe(false);
		await expect(unavailable.search(request, signal())).rejects.toThrow();
	}
	expect(calls).toBe(0);
	const controller = new AbortController();
	const canceled = fixture(() => {
		controller.abort();
		return ok([tag("1")]);
	});
	await expect(
		canceled.provider.search(request, controller.signal),
	).rejects.toThrow();
	expect(canceled.urls).toHaveLength(1);
});

test("refusals, redirects, bad data and partial responses never leak service text or credentials, and are not retried", async () => {
	for (const [respond, code] of [
		[() => new Response(token, { status: 403 }), "key_rejected"],
		[() => new Response(token, { status: 429 }), "rate_limited"],
		[() => Response.redirect("https://ignored.invalid/"), "bad_response"],
		[() => Response.json({ code: 40001, message: token }), "bad_response"],
		[() => Response.json({ code: 0, data: { list: token } }), "bad_response"],
		[() => new Response("x".repeat(4 * 1024 * 1024 + 1)), "bad_response"],
		[
			() => {
				throw new Error(token);
			},
			"unreachable",
		],
	] as const) {
		const { provider, urls } = fixture(respond);
		await expect(provider.search(request, signal())).rejects.toMatchObject({
			code,
			message: expect.not.stringContaining(token),
		});
		expect(urls).toHaveLength(1);
	}
	const { provider, urls } = fixture((url) =>
		url.pathname.endsWith("/trending_list/")
			? ok([tag("1")])
			: new Response(token, { status: 401 }),
	);
	await expect(provider.search(request, signal())).rejects.toMatchObject({
		code: "key_rejected",
	});
	expect(urls).toHaveLength(2);
});
