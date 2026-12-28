import { expect, test } from "bun:test";
import { clearApiData, importedCandidate } from "./index.ts";
import {
	addTikTokMetadata,
	readTikTokOEmbed,
	TIKTOK_OEMBED,
} from "./tiktok-oembed.ts";

const id = "7000000000000000001";
const link = `https://www.tiktok.com/@author/video/${id}`;
const sample = {
	type: "video",
	provider_name: "TikTok",
	embed_product_id: id,
	title: "  Our\r\n video ",
	author_name: "Creator",
	thumbnail_url: "https://external.invalid/image",
	html: "<iframe src='https://external.invalid'></iframe>",
	view_count: 12345,
};
const env = {} as NodeJS.ProcessEnv;

test("only the canonical TikTok link is sent to oEmbed without credentials. No markup, metrics or media URLs are taken", async () => {
	const calls: string[] = [];
	const answer = await readTikTokOEmbed(
		`http://m.tiktok.com/@author/video/${id}?tracking=discard#hidden`,
		{
			env,
			fetch: async (url, init) => {
				calls.push(url.href);
				expect(init).toMatchObject({
					method: "GET",
					redirect: "error",
					credentials: "omit",
					headers: { accept: "application/json" },
				});
				expect(init.signal).toBeInstanceOf(AbortSignal);
				expect(url.origin + url.pathname).toBe("https://www.tiktok.com/oembed");
				expect([...url.searchParams]).toEqual([["url", link]]);
				return Response.json(sample);
			},
		},
	);
	expect(calls).toHaveLength(1);
	expect(answer).toEqual({
		sourceId: id,
		title: "Our video",
		creator: "Creator",
	});
	const c = importedCandidate(link);
	addTikTokMetadata(c, answer);
	expect(c).toMatchObject({
		title: "Our video",
		creator: "Creator",
		thumbnail_url: null,
		metrics: { views: null, observed_at: null },
		api_data: { provider: TIKTOK_OEMBED, fields: ["title", "creator"] },
	});
	expect(JSON.stringify(c)).not.toContain("external.invalid");
	const first = c.api_data?.fetched_at;
	addTikTokMetadata(
		c,
		{ sourceId: id, creator: "Updated name" },
		"2030-01-01T00:00:00Z",
	);
	expect(c).toMatchObject({
		title: "Our video",
		creator: "Updated name",
		api_data: { fetched_at: first },
	});
	clearApiData(c, "expired");
	expect(c).toMatchObject({ title: link, creator: null });
});

test("public video links only, fake-only cannot accidentally issue an outbound request", async () => {
	let calls = 0;
	const fetch = async () => {
		calls++;
		return Response.json(sample);
	};
	for (const input of [
		link.replace("www.", "evil."),
		link.replace("www.", "me@www."),
		link.replace(".com/", ".com:8080/"),
		"https://vm.tiktok.com/x",
		"https://www.instagram.com/reel/ABC/",
		"https://www.youtube.com/shorts/abcdefghijk",
	]) {
		await expect(readTikTokOEmbed(input, { env, fetch })).rejects.toThrow();
	}
	await expect(
		readTikTokOEmbed(link, {
			env: { FISHCUT_API_FAKE_ONLY: "1" } as NodeJS.ProcessEnv,
			fetch,
		}),
	).rejects.toMatchObject({ code: "unreachable" });
	expect(calls).toBe(0);
});

test("metadata can be absent. Keep human fields, provenance and observed numbers distinct", async () => {
	const c = importedCandidate(link);
	const noDetails = await readTikTokOEmbed(link, {
		env,
		fetch: async () =>
			Response.json({
				type: "video",
				provider_name: "TikTok",
				embed_product_id: id,
				html: "ignored",
			}),
	});
	addTikTokMetadata(c, noDetails);
	expect(c.title).toBe(link);
	expect(c.creator).toBeNull();
	expect(c.evidence.limitations.join(" ")).toContain("반환하지 않았습니다");
	c.title = "My title";
	c.user_notes = "My notes";
	c.metrics.views = 10;
	c.metrics.observed_at = c.created_at;
	c.evidence.source = "manual";
	addTikTokMetadata(c, {
		sourceId: id,
		title: "Public title",
		creator: "Creator",
	});
	expect(c.api_data?.fields).toEqual(["creator"]);
	expect(c.evidence.source).toBe("manual");
	clearApiData(c, "expired");
	expect(c).toMatchObject({
		user_notes: "My notes",
		title: "My title",
		creator: null,
		metrics: { views: 10 },
	});
});

test("invalid responses and redirects fail safely without surfacing remote data", async () => {
	for (const response of [
		Response.redirect("https://external.invalid"),
		new Response("not JSON"),
		new Response("bad", { headers: { "content-type": "application/json" } }),
		Response.json({ ...sample, embed_product_id: "999" }),
		Response.json({ ...sample, type: "photo" }),
		Response.json({ ...sample, provider_name: "Example" }),
		Response.json({ ...sample, html: "x".repeat(65537) }),
	]) {
		await expect(
			readTikTokOEmbed(link, { env, fetch: async () => response }),
		).rejects.toMatchObject({ code: "bad_response" });
	}
	await expect(
		readTikTokOEmbed(link, {
			env,
			fetch: async () => new Response(null, { status: 429 }),
		}),
	).rejects.toMatchObject({ code: "rate_limited" });
	await expect(
		readTikTokOEmbed(link, {
			env,
			fetch: async () => {
				throw new Error("external.invalid");
			},
		}),
	).rejects.toMatchObject({
		code: "unreachable",
		message: expect.not.stringContaining("external.invalid"),
	});
});
