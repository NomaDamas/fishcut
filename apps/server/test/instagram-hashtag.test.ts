import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	INSTAGRAM_HASHTAG_PROVIDER,
	INSTAGRAM_HASHTAG_QUOTA,
} from "@fishcut/core/discovery";
import { instagramHashtag } from "@fishcut/core/discovery/instagram-hashtag";
import {
	MemoryVault,
	Publisher,
	saveCredentials,
} from "@fishcut/core/publishing";
import {
	loadDiscoveryRegistry,
	ReferenceDiscoveryService,
} from "../src/reference-discovery.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const clean of cleanup.splice(0)) clean();
});

const token = "FAKE_HASHTAG_CANARY";
const tags = Array.from({ length: INSTAGRAM_HASHTAG_QUOTA }, (_, i) => ({
	id: String(500 + i),
	name: `tag${i}`,
}));
const reel = {
	id: "12",
	media_type: "VIDEO",
	permalink: "https://www.instagram.com/reel/post1/",
	timestamp: new Date().toISOString(),
	like_count: 0,
	comments_count: 7,
	caption: "A caption\npartial",
	username: "somebody",
	media_url: token,
};
function setup(responses: unknown[], hashtags = true, connected = true) {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-tag-"));
	const vault = new MemoryVault();
	const calls: {
		path: string;
		params: Record<string, string>;
		auth: string | null;
	}[] = [];
	const publisher = new Publisher({
		dir: join(dir, "publishing"),
		vault,
		env: {
			FISHCUT_API_BASE_INSTAGRAM: "http://127.0.0.1:63345",
			FISHCUT_API_FAKE_ONLY: "1",
			FISHCUT_INSTAGRAM_APP_ID: "123456789",
			FISHCUT_INSTAGRAM_APP_SECRET: "fake",
			FISHCUT_INSTAGRAM_CONFIG_ID: "981098",
		},
		fetch: (async (input: string | URL | Request, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			calls.push({
				path: url.pathname,
				params: Object.fromEntries(url.searchParams),
				auth: new Headers(init?.headers).get("Authorization"),
			});
			const reply = responses.shift();
			if (typeof reply === "function") return reply(init?.signal);
			if (!reply) throw new Error(token);
			return Response.json(reply);
		}) as typeof fetch,
	});
	const channel = {
		id: "ch_test",
		platform: "instagram" as const,
		account: { id: "88", title: "IG" },
		name: "creator",
		createdAt: new Date().toISOString(),
	};
	publisher.store.saveChannel(channel);
	saveCredentials(vault, channel.id, {
		platform: "instagram",
		channelId: "88",
		pageId: "1",
		pageToken: "page",
		userToken: token,
		hashtags,
		audio: true,
	});
	const registry = loadDiscoveryRegistry({
		connected: () => connected,
		read: (tag, signal) => publisher.instagramHashtag(tag, signal),
	});
	const build = () =>
		new ReferenceDiscoveryService(dir, registry, {
			readers: {
				instagram: {
					connected: () => connected,
					read: async () => {
						throw Error("no business discovery request");
					},
				},
			},
		});
	const service = build();
	cleanup.push(() => {
		service.stop();
		rmSync(dir, { recursive: true, force: true });
	});
	const run = async (query: string, period = "all") => {
		const s = service.start({ platform: "instagram", query, period });
		for (let i = 0; i < 100 && s.status === "running"; i++) await Bun.sleep(2);
		return service.search(s.id);
	};
	return {
		service,
		run,
		calls,
		disconnect: () => {
			connected = false;
			service.stop();
			const next = build();
			cleanup.push(() => next.stop());
			return next;
		},
		disk: () => readFileSync(join(dir, "reference-discovery.json"), "utf8"),
	};
}
test("Instagram hashtag search requests only a single tag, never a keyword, without emojis", () => {
	expect(instagramHashtag(" #스튜디오_1 ")).toBe("스튜디오_1");
	for (const wrong of [
		"",
		"##tag",
		"one two",
		"#tag 😀",
		"🥲",
		"tag/2",
		"tag&token=42",
	])
		expect(() => instagramHashtag(wrong)).toThrow();
});
test("search on demand with a user token, skip non-reels and duplicates, never persist paging, user or media URLs", async () => {
	const { service, run, calls, disk, disconnect } = setup([
		{ data: tags.slice(0, 5) },
		{ data: [{ id: "555" }] },
		{
			data: [
				reel,
				reel,
				{ ...reel, permalink: "https://www.instagram.com/p/other/" },
				{
					...reel,
					caption: token,
					permalink: "https://www.instagram.com/reel/leak/",
				},
				{ ...reel, media_type: "IMAGE" },
				{
					...reel,
					permalink: "https://www.instagram.com/reel/old/",
					timestamp: "2001-01-02",
				},
			],
			paging: { next: token },
		},
	]);
	expect(
		service.providers().find((p) => p.id === INSTAGRAM_HASHTAG_PROVIDER)
			?.available,
	).toBe(true);
	service.saved();
	expect(calls).toHaveLength(0);
	const search = await run("#Travel", "week");
	expect(search.error).toBeNull();
	expect(search.candidate_ids).toEqual(["instagram:post1"]);
	expect(search.warnings?.join(" ")).toContain("인기 게시물");
	expect(calls.map((c) => c.path)).toEqual([
		"/graph/88/recently_searched_hashtags",
		"/graph/ig_hashtag_search",
		"/graph/555/top_media",
	]);
	expect(calls.every((c) => c.auth === `Bearer ${token}`)).toBe(true);
	expect(calls[1]?.params).toEqual({ user_id: "88", q: "travel" });
	expect(calls[2]?.params.fields).toBe(
		"id,media_type,permalink,caption,timestamp,like_count,comments_count",
	);
	const candidate = service.candidate("instagram:post1");
	expect(candidate).toMatchObject({
		creator: null,
		title: "A caption",
		metrics: { likes: 0, comments: 7, views: null },
		api_data: { provider: INSTAGRAM_HASHTAG_PROVIDER },
	});
	service.save(candidate.id, { user_notes: "keep" });
	service.saved();
	expect(calls).toHaveLength(3);
	expect(disk()).not.toContain(token);
	expect(disk()).not.toContain("somebody");
	expect(disconnect().candidate(candidate.id)).toMatchObject({
		title: reel.permalink,
		user_notes: "keep",
		metrics: { likes: null, comments: null, views: null },
	});
});
test("a full rolling quota permits a previously searched hashtag, and blocks any new one before lookup", async () => {
	const fresh = setup([{ data: tags }]);
	expect((await fresh.run("new")).error).toContain("30");
	expect(fresh.calls).toHaveLength(1);
	const old = setup([{ data: tags }, { data: [reel] }]);
	expect((await old.run("TAG7")).status).toBe("completed");
	expect(old.calls.map((c) => c.path)).toEqual([
		"/graph/88/recently_searched_hashtags",
		"/graph/507/top_media",
	]);
});
test("when the top page has no Reel links, query the same hashtag's recent page once, with the same limits and privacy", async () => {
	const image = {
		id: "11",
		media_type: "IMAGE",
		permalink: "https://www.instagram.com/p/photo/",
	};
	const other = { ...reel, permalink: "https://www.instagram.com/p/video/" };
	const { run, calls, service, disk } = setup([
		{ data: tags.slice(0, 1) },
		{ data: [{ id: "551" }] },
		{ data: [...Array(49).fill(image), other], paging: { next: token } },
		{
			data: [
				reel,
				reel,
				other,
				{
					...reel,
					caption: token,
					permalink: "https://www.instagram.com/reel/exposed/",
				},
				{
					...reel,
					permalink: "https://www.instagram.com/reel/old/",
					timestamp: "2001-01-01",
				},
				...Array(45).fill(image),
				{ ...reel, permalink: "https://www.instagram.com/reel/overflow/" },
			],
			paging: { next: token },
		},
	]);
	const result = await run("#coding", "month");
	expect(result.status).toBe("completed");
	expect(calls.map((c) => c.path)).toEqual([
		"/graph/88/recently_searched_hashtags",
		"/graph/ig_hashtag_search",
		"/graph/551/top_media",
		"/graph/551/recent_media",
	]);
	expect(calls[3]?.params).toEqual(calls[2]?.params);
	expect(calls[3]?.params.limit).toBe("50");
	expect(calls[3]?.auth).toBe(calls[2]?.auth ?? "");
	expect(result.candidate_ids).toEqual(["instagram:post1"]);
	expect(result.warnings?.join(" ")).toContain("최신 게시물");
	expect(result.warnings?.join(" ")).toContain("게시일");
	const c = service.candidate("instagram:post1");
	expect(c.evidence.source).toBe("instagram-hashtag:recent_media");
	expect(c.evidence.limitations.join(" ")).toContain("최신 게시물");
	expect(c.api_data?.provider).toBe(INSTAGRAM_HASHTAG_PROVIDER);
	expect(disk()).not.toContain(token);
	expect(disk()).not.toContain("somebody");
});
test("a top Reel outside the requested period does not trigger a recent-media request", async () => {
	const { run, calls } = setup([
		{ data: tags },
		{ data: [{ ...reel, timestamp: "2001-01-01" }] },
	]);
	const result = await run("tag0", "week");
	expect(result.candidate_ids).toEqual([]);
	expect(result.status).toBe("completed");
	expect(calls).toHaveLength(2);
});
test("a quarter keeps what was posted in the last 90 days", async () => {
	const ago = (days: number) =>
		new Date(Date.now() - days * 86_400_000).toISOString();
	const posted = (days: number) =>
		setup([{ data: tags }, { data: [{ ...reel, timestamp: ago(days) }] }]).run(
			"tag0",
			"quarter",
		);
	expect((await posted(89)).candidate_ids).toHaveLength(1);
	expect((await posted(91)).candidate_ids).toHaveLength(0);
});
test("an empty top page may use the recent page once, even when that page is also empty", async () => {
	const { run, calls } = setup([{ data: tags }, { data: [] }, { data: [] }]);
	const result = await run("tag0");
	expect(result.status).toBe("completed");
	expect(result.candidate_ids).toEqual([]);
	expect(result.warnings?.join(" ")).toContain("최신 게시물");
	expect(calls.map((c) => c.path)).toEqual([
		"/graph/88/recently_searched_hashtags",
		"/graph/500/top_media",
		"/graph/500/recent_media",
	]);
});
test("failures, malformed responses and a missing hashtag do not trigger fallback or follow paging", async () => {
	for (const top of [
		{ error: { code: 4 } },
		{ error: { code: 10 } },
		{ error: { code: 190 } },
		{ error: { code: 80002 } },
		{},
		{ data: {} },
		{ data: [null] },
		{ data: [{}] },
		{ data: [{ media_type: "UNKNOWN" }] },
		{ data: [{ media_type: "VIDEO", permalink: "bad" }] },
		{ data: [{ ...reel, caption: token }] },
		undefined,
	]) {
		const { run, calls } = setup([{ data: tags }, top, { data: [reel] }]);
		expect((await run("tag7")).status).toBe("failed");
		expect(calls.map((c) => c.path)).toEqual([
			"/graph/88/recently_searched_hashtags",
			"/graph/507/top_media",
		]);
	}
	const missing = setup([{ data: [] }, { data: [] }]);
	expect((await missing.run("hello")).candidate_ids).toEqual([]);
	expect(missing.calls).toHaveLength(2);
	const refused = setup([
		{ data: tags },
		{ data: [] },
		{ error: { code: 10 } },
	]);
	expect((await refused.run("tag7")).status).toBe("failed");
	expect(refused.calls).toHaveLength(3);
});
test("a valid top result survives a malformed sibling without another request", async () => {
	const { run, calls } = setup([{ data: tags }, { data: [null, reel] }]);
	const result = await run("tag1");
	expect(result.candidate_ids).toEqual(["instagram:post1"]);
	expect(calls).toHaveLength(2);
});
test("audio-only consent never authorizes hashtag search and missing app access stops immediately", async () => {
	const off = setup([], false);
	expect((await off.run("travel")).error).toContain("다시 연결");
	expect(off.calls).toHaveLength(0);
	const missing = setup([{ error: { code: 10, message: token } }]);
	expect((await missing.run("travel")).error).toContain(
		"Instagram Public Content Access",
	);
	expect(missing.calls).toHaveLength(1);
	expect(missing.disk()).not.toContain(token);
	const network = setup([]);
	expect((await network.run("travel")).status).toBe("failed");
	expect(network.disk()).not.toContain(token);
});
test("cancel the in-flight quota check without performing another Graph request", async () => {
	const { service, calls } = setup([
		(signal: AbortSignal) =>
			new Promise((_res, reject) =>
				signal.addEventListener("abort", () => reject(new Error(token))),
			),
	]);
	const search = service.start({ query: "tag", platform: "instagram" });
	service.cancel(search.id);
	await Bun.sleep(10);
	expect(search.status).toBe("canceled");
	expect(calls).toHaveLength(1);
});
