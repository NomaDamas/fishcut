import { afterAll, describe, expect, test } from "bun:test";
import {
	accountKey,
	candidateAccount,
	FollowError,
	INSTAGRAM_FOLLOW_PROVIDER,
	parseFollowTarget,
	profileUrl,
	readAccount,
	YOUTUBE_FEED_PROVIDER,
} from "./follow.ts";
import { clearApiData, importedCandidate } from "./index.ts";
import { parseBusinessDiscovery } from "./instagram-follow.ts";
import { parseYoutubeFeed, YoutubeChannelFeed } from "./youtube-feed.ts";

const CHANNEL = "UCFixtureChannel00000001";
const OBSERVED = "2026-11-24T09:00:00.000Z";
const target = (input: string, platform?: "youtube" | "instagram" | "tiktok") =>
	parseFollowTarget(input, platform);
const code = (fn: () => unknown) => {
	try {
		fn();
	} catch (e) {
		return e instanceof FollowError ? e.code : `other:${e}`;
	}
	return "none";
};

describe("candidateAccount", () => {
	const youtube = importedCandidate("https://youtu.be/abcdefghijk");
	const page = `https://www.youtube.com/channel/${CHANNEL}`;

	test("a followed account's own video, a YouTube channel the API gave, a TikTok link", () => {
		expect(candidateAccount({ ...youtube, channel_url: page })).toEqual({
			id: `youtube:${CHANNEL}`,
			url: page,
		});
		expect(
			candidateAccount({ ...youtube, account: `youtube:${CHANNEL}` }),
		).toEqual({ id: `youtube:${CHANNEL}`, url: page });
		const reel = importedCandidate("https://www.instagram.com/reel/ABC_123/");
		expect(
			candidateAccount({ ...reel, account: "instagram:example_account" }),
		).toEqual({
			id: "instagram:example_account",
			url: "https://www.instagram.com/example_account/",
		});
		// the id an account is followed by, however the link writes the name
		expect(
			candidateAccount(
				importedCandidate("https://www.tiktok.com/@Example.Account/video/123"),
			),
		).toEqual({
			id: "tiktok:example.account",
			url: "https://www.tiktok.com/@example.account",
		});
	});

	test("a video that does not say whose it is has none", () => {
		expect(candidateAccount(youtube)).toBeUndefined();
		expect(candidateAccount({ ...youtube, channel_url: null })).toBeUndefined();
		expect(
			candidateAccount({ ...youtube, channel_url: "https://evil.test/@x" }),
		).toBeUndefined();
		expect(
			candidateAccount(
				importedCandidate("https://www.instagram.com/reel/ABC_123/"),
			),
		).toBeUndefined();
		// a name the service would not have given
		expect(
			candidateAccount(
				importedCandidate("https://www.tiktok.com/@a-b-c/video/123"),
			),
		).toBeUndefined();
	});
});

describe("parseFollowTarget", () => {
	test("YouTube channel links, the feed address and a bare id give the channel id", () => {
		for (const input of [
			CHANNEL,
			`https://www.youtube.com/channel/${CHANNEL}`,
			`youtube.com/channel/${CHANNEL}/videos`.replace("/videos", ""),
			`https://m.youtube.com/channel/${CHANNEL}`,
			`https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL}`,
		])
			expect(target(input)).toEqual({
				platform: "youtube",
				account_id: CHANNEL,
				profile_url: `https://www.youtube.com/channel/${CHANNEL}`,
			});
	});
	test("a YouTube @handle link needs a lookup; a video or legacy link is refused with the reason", () => {
		expect(target("https://www.youtube.com/@fixture_channel")).toEqual({
			platform: "youtube",
			handle: "fixture_channel",
		});
		expect(target("@fixture_channel", "youtube")).toEqual({
			platform: "youtube",
			handle: "fixture_channel",
		});
		for (const bad of [
			"https://www.youtube.com/watch?v=abcdefghijk",
			"https://www.youtube.com/shorts/abcdefghijk",
			"https://www.youtube.com/c/Someone",
			"https://www.youtube.com/user/someone",
			"https://www.youtube.com/channel/UCshort",
		])
			expect(code(() => target(bad))).toBe("needs_channel_id");
	});
	test("Instagram and TikTok profiles are lowercased and need the right shape", () => {
		expect(target("https://www.instagram.com/Fixture_Channel/")).toEqual({
			platform: "instagram",
			account_id: "fixture_channel",
			profile_url: "https://www.instagram.com/fixture_channel/",
		});
		expect(target("instagram.com/fixture.user_1")).toMatchObject({
			account_id: "fixture.user_1",
		});
		expect(target("@Someone", "tiktok")).toEqual({
			platform: "tiktok",
			account_id: "someone",
			profile_url: "https://www.tiktok.com/@someone",
		});
		expect(target("https://www.tiktok.com/@Someone?lang=ko")).toMatchObject({
			platform: "tiktok",
			account_id: "someone",
		});
		for (const bad of [
			"https://www.instagram.com/reel/ABC_123/",
			"https://www.instagram.com/p/ABC_123/",
			"https://www.instagram.com/explore/",
			"https://www.instagram.com/",
			"https://www.tiktok.com/@someone/video/123456",
			"https://www.tiktok.com/discover",
		])
			expect(code(() => target(bad))).toBe("bad_target");
	});
	test("a bare @name needs the platform; hostile links and mismatched platforms are refused", () => {
		expect(code(() => target("@someone"))).toBe("platform_required");
		for (const bad of [
			Object.assign(new URL("https://www.instagram.com/someone/"), {
				username: "fixture",
			}).href,
			"https://www.instagram.com:444/someone/",
			"file:///etc/passwd",
			"https://instagram.com.evil.test/someone/",
			"https://example.com/@someone",
			"",
			"two words",
		])
			expect(code(() => target(bad))).toBe("bad_target");
		expect(
			code(() => target("https://www.instagram.com/someone/", "tiktok")),
		).toBe("bad_target");
		expect(code(() => parseFollowTarget(12))).toBe("bad_target");
	});
});

describe("readAccount", () => {
	const row = {
		id: accountKey("instagram", "someone"),
		platform: "instagram",
		account_id: "someone",
		name: null,
		created_at: OBSERVED,
		checked_at: null,
		attempted_at: null,
		added: 0,
		error: null,
		seen: ["instagram:AAA"],
	};
	test("a good row is read and a bad one is dropped, not the file", () => {
		expect(readAccount(row)?.profile_url).toBe(
			profileUrl("instagram", "someone"),
		);
		expect(readAccount({ ...row, id: "instagram:other" })).toBeNull();
		expect(readAccount({ ...row, platform: "vimeo" })).toBeNull();
		expect(readAccount(null)).toBeNull();
		expect(readAccount({ ...row, error: { code: 1 } })?.error).toBeNull();
		expect(readAccount({ ...row, seen: [1, "a"] })?.seen).toEqual(["a"]);
	});
});

// A feed shaped like the real one (yt: and media: namespaces), with a Short, a normal video, an entity in a title, a
// CDATA title and an entry that cannot be read.
const feed = (channel = CHANNEL) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <link rel="self" href="http://www.youtube.com/feeds/videos.xml?channel_id=${channel}"/>
 <id>yt:channel:${channel.slice(2)}</id>
 <yt:channelId>${channel.slice(2)}</yt:channelId>
 <title>Fixture Channel</title>
 <link rel="alternate" href="https://www.youtube.com/channel/${channel}"/>
 <author>
  <name>Fixture Channel</name>
  <uri>https://www.youtube.com/channel/${channel}</uri>
 </author>
 <published>2020-01-01T00:00:00+00:00</published>
 <entry>
  <id>yt:video:aaaaaaaaaaa</id>
  <yt:videoId>aaaaaaaaaaa</yt:videoId>
  <yt:channelId>${channel.slice(2)}</yt:channelId>
  <title>Green &amp; screen &lt;3 &#127775;</title>
  <link rel="alternate" href="https://www.youtube.com/shorts/aaaaaaaaaaa"/>
  <author><name>Fixture Channel</name><uri>https://www.youtube.com/channel/${channel}</uri></author>
  <published>2026-11-23T10:20:30+00:00</published>
  <updated>2026-11-24T01:02:03+00:00</updated>
  <media:group>
   <media:title>Green &amp; screen</media:title>
   <media:content url="https://www.youtube.com/v/aaaaaaaaaaa?version=3" type="application/x-shockwave-flash" width="640" height="390"/>
   <media:thumbnail url="https://i2.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg" width="480" height="360"/>
   <media:description>desc</media:description>
   <media:community>
    <media:starRating count="321" average="5.00" min="1" max="5"/>
    <media:statistics views="123456"/>
   </media:community>
  </media:group>
 </entry>
 <entry>
  <id>yt:video:bbbbbbbbbbb</id>
  <yt:videoId>bbbbbbbbbbb</yt:videoId>
  <title><![CDATA[Plain <video> & more]]></title>
  <link rel='alternate' href='https://www.youtube.com/watch?v=bbbbbbbbbbb'/>
  <published>2026-11-20T00:00:00+00:00</published>
  <media:group>
   <media:community><media:statistics views="0"/></media:community>
  </media:group>
 </entry>
 <entry>
  <id>yt:video:ccccccccccc</id>
  <yt:videoId>ccccccccccc</yt:videoId>
  <title>No numbers</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=zzzzzzzzzzz"/>
  <published>not a date</published>
 </entry>
 <entry>
  <id>yt:video:broken</id>
  <yt:videoId>x</yt:videoId>
  <title>Broken</title>
 </entry>
</feed>`;

describe("parseYoutubeFeed", () => {
	const parsed = parseYoutubeFeed(feed(), `youtube:${CHANNEL}`, OBSERVED);
	test("channel name, id and the skipped entry", () => {
		expect(parsed.name).toBe("Fixture Channel");
		expect(parsed.channel_id).toBe(CHANNEL.slice(2));
		expect(parsed.candidates).toHaveLength(3);
		expect(parsed.skipped).toBe(1);
		expect(parsed.warnings).toHaveLength(1);
	});
	test("a Short keeps its /shorts/ link and confirms the short form", () => {
		const [short] = parsed.candidates;
		expect(short).toMatchObject({
			id: "youtube:aaaaaaaaaaa",
			url: "https://www.youtube.com/shorts/aaaaaaaaaaa",
			title: "Green & screen <3 \u{1F31F}",
			creator: "Fixture Channel",
			published_at: "2026-11-23T10:20:30.000Z",
			account: `youtube:${CHANNEL}`,
		});
		expect(short?.evidence).toMatchObject({
			source: YOUTUBE_FEED_PROVIDER,
			observed_at: OBSERVED,
			short_form: "confirmed",
		});
		expect(short?.metrics).toMatchObject({
			views: 123456,
			likes: null,
			comments: null,
			outlier: null,
			observed_at: OBSERVED,
		});
	});
	test("the thumbnail is built from the id on the allowed host, not read from the feed", () => {
		expect(parsed.candidates[0]?.thumbnail_url).toBe(
			"https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg",
		);
	});
	test("a feed entry is not API data: no api_data, no 30-day clock", () => {
		for (const c of parsed.candidates) expect(c.api_data).toBeUndefined();
	});
	test("zero views is an observed zero; missing views is unknown; CDATA is kept as written", () => {
		const [, plain, none] = parsed.candidates;
		expect(plain?.url).toBe("https://www.youtube.com/watch?v=bbbbbbbbbbb");
		expect(plain?.evidence.short_form).toBe("unknown");
		expect(plain?.metrics.views).toBe(0);
		expect(plain?.metrics.observed_at).toBe(OBSERVED);
		expect(plain?.title).toBe("Plain <video> & more");
		expect(none?.metrics.views).toBeNull();
		expect(none?.metrics.observed_at).toBeNull();
		expect(none?.published_at).toBeNull();
		// the link names another video: the id from yt:videoId wins
		expect(none?.url).toBe("https://www.youtube.com/watch?v=ccccccccccc");
	});
	test("a document type declaration or a non-feed answer is refused", () => {
		const bomb = `<?xml version="1.0"?><!DOCTYPE feed [<!ENTITY a "aaaa">]><feed></feed>`;
		expect(code(() => parseYoutubeFeed(bomb, "a", OBSERVED))).toBe(
			"bad_response",
		);
		expect(
			code(() => parseYoutubeFeed("<html>sorry</html>", "a", OBSERVED)),
		).toBe("bad_response");
	});
	test("a channel with no uploads is a valid empty feed", () => {
		const empty = `<feed><yt:channelId>${CHANNEL.slice(2)}</yt:channelId><title>Quiet</title></feed>`;
		const r = parseYoutubeFeed(empty, "a", OBSERVED);
		expect(r.candidates).toEqual([]);
		expect(r.name).toBe("Quiet");
	});
});

describe("YoutubeChannelFeed over a fake feed server", () => {
	const seen: URL[] = [];
	const seenHeaders: Headers[] = [];
	let reply: (url: URL) => Response = () => new Response(feed());
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			const url = new URL(req.url);
			seen.push(url);
			seenHeaders.push(req.headers);
			return reply(url);
		},
	});
	afterAll(() => server.stop(true));
	const reader = (env: NodeJS.ProcessEnv = { FISHCUT_API_FAKE_ONLY: "1" }) =>
		new YoutubeChannelFeed({
			baseUrl: `http://127.0.0.1:${server.port}`,
			env,
			now: () => Date.parse(OBSERVED),
		});
	const signal = () => new AbortController().signal;
	const account = `youtube:${CHANNEL}`;

	test("one GET of the feed address with the channel id; no key, no custom agent", async () => {
		const r = await reader().read(CHANNEL, account, signal());
		expect(r.candidates).toHaveLength(3);
		const url = seen.at(-1) as URL;
		expect(url.pathname).toBe("/feeds/videos.xml");
		expect(url.searchParams.get("channel_id")).toBe(CHANNEL);
		expect([...url.searchParams.keys()]).toEqual(["channel_id"]);
		const headers = seenHeaders.at(-1) as Headers;
		expect(headers.get("authorization")).toBeNull();
		expect(headers.get("cookie")).toBeNull();
	});
	test("404 is a missing channel; 429 and 5xx are said as they are; a redirect is not followed", async () => {
		reply = () => new Response("gone", { status: 404 });
		await expect(
			reader().read(CHANNEL, account, signal()),
		).rejects.toMatchObject({ code: "not_found" });
		reply = () => new Response("slow down", { status: 429 });
		await expect(
			reader().read(CHANNEL, account, signal()),
		).rejects.toMatchObject({ code: "rate_limited" });
		reply = () => new Response("oops", { status: 503 });
		await expect(
			reader().read(CHANNEL, account, signal()),
		).rejects.toMatchObject({ code: "unreachable" });
		reply = () =>
			new Response(null, {
				status: 302,
				headers: { location: "http://127.0.0.1:1/elsewhere" },
			});
		await expect(
			reader().read(CHANNEL, account, signal()),
		).rejects.toMatchObject({ code: "unreachable" });
		reply = () => new Response(feed());
	});
	test("a feed of another channel, a bad id and a huge answer are refused", async () => {
		reply = () => new Response(feed("UCaaaaaaaaaaaaaaaaaaaaaa"));
		await expect(
			reader().read(CHANNEL, account, signal()),
		).rejects.toMatchObject({ code: "bad_response" });
		await expect(
			reader().read("nope", account, signal()),
		).rejects.toMatchObject({
			code: "bad_target",
		});
		reply = () => new Response("x".repeat(3 * 1024 * 1024));
		await expect(
			reader().read(CHANNEL, account, signal()),
		).rejects.toMatchObject({ code: "bad_response" });
		reply = () => new Response(feed());
	});
	test("FISHCUT_API_FAKE_ONLY=1 refuses the real YouTube address before sending anything", async () => {
		const before = seen.length;
		const real = new YoutubeChannelFeed({
			env: { FISHCUT_API_FAKE_ONLY: "1" },
		});
		await expect(real.read(CHANNEL, account, signal())).rejects.toMatchObject({
			code: "unreachable",
		});
		expect(real.baseUrl).toBe("https://www.youtube.com");
		expect(seen.length).toBe(before);
	});
	test("the test address comes from FISHCUT_API_BASE_YOUTUBE_CHANNEL_FEED", () => {
		const r = new YoutubeChannelFeed({
			env: { FISHCUT_API_BASE_YOUTUBE_CHANNEL_FEED: "http://127.0.0.1:9/" },
		});
		expect(r.baseUrl).toBe("http://127.0.0.1:9");
	});
});

describe("parseBusinessDiscovery", () => {
	const account = "instagram:fixture_channel";
	const answer = {
		business_discovery: {
			username: "fixture_channel",
			name: "Fixture Channel",
			media_count: 40,
			media: {
				data: [
					{
						id: "1",
						permalink: "https://www.instagram.com/reel/REELaaa_1/",
						media_type: "VIDEO",
						media_product_type: "REELS",
						caption: "First line\nsecond line #tag",
						timestamp: "2026-11-23T10:20:30+0000",
						like_count: 10,
						comments_count: 2,
						view_count: 900,
					},
					{
						id: "2",
						permalink: "https://www.instagram.com/p/POSTbbb/",
						media_type: "IMAGE",
						media_product_type: "FEED",
						timestamp: "2026-11-22T10:20:30+0000",
						like_count: 3,
					},
					{
						id: "3",
						permalink: "https://www.instagram.com/reel/REELccc_3/",
						media_product_type: "REELS",
						timestamp: "2026-11-21T10:20:30+0000",
						comments_count: 0,
					},
					{ id: "4", permalink: "https://evil.test/reel/x/" },
				],
			},
			id: "17841400000000009",
		},
		id: "17841400000000001",
	};
	test("reels become candidates with their counts; other posts are skipped and said", () => {
		const r = parseBusinessDiscovery(answer, account, OBSERVED);
		expect(r.name).toBe("Fixture Channel");
		expect(r.candidates.map((c) => c.id)).toEqual([
			"instagram:REELaaa_1",
			"instagram:REELccc_3",
		]);
		expect(r.warnings).toHaveLength(1);
		const [first, second] = r.candidates;
		expect(first).toMatchObject({
			url: "https://www.instagram.com/reel/REELaaa_1/",
			title: "First line",
			creator: "fixture_channel",
			published_at: "2026-11-23T10:20:30.000Z",
			account,
			thumbnail_url: null,
			duration_s: null,
		});
		expect(first?.metrics).toMatchObject({
			views: 900,
			likes: 10,
			comments: 2,
			observed_at: OBSERVED,
		});
		// a count the account hides is unknown, a real zero stays zero
		expect(second?.metrics).toMatchObject({
			views: null,
			likes: null,
			comments: 0,
		});
		expect(second?.title).toBe("https://www.instagram.com/reel/REELccc_3/");
	});
	test("the data is Meta API data: it carries api_data and the 30-day clearing removes it, keeping the link", () => {
		const [c] = parseBusinessDiscovery(answer, account, OBSERVED).candidates;
		expect(c?.api_data).toEqual({
			provider: INSTAGRAM_FOLLOW_PROVIDER,
			fetched_at: OBSERVED,
			fields: ["title", "creator", "published_at", "metrics"],
		});
		if (!c) throw new Error("no candidate");
		clearApiData(c, "30일이 지났습니다");
		expect(c.title).toBe(c.url);
		expect(c.creator).toBeNull();
		expect(c.published_at).toBeNull();
		expect(c.metrics.views).toBeNull();
		expect(c.url).toBe("https://www.instagram.com/reel/REELaaa_1/");
		expect(c.api_data).toBeUndefined();
	});
	test("an answer without business_discovery is refused", () => {
		expect(
			code(() => parseBusinessDiscovery({ id: "1" }, account, OBSERVED)),
		).toBe("bad_response");
		expect(code(() => parseBusinessDiscovery(null, account, OBSERVED))).toBe(
			"bad_response",
		);
		expect(
			parseBusinessDiscovery(
				{ business_discovery: { username: "x", media: { data: [] } } },
				account,
				OBSERVED,
			).candidates,
		).toEqual([]);
	});
});
