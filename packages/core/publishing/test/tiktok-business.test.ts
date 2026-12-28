import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeyService } from "../../providers/key-service.ts";
import { MemoryKeyStore } from "../../providers/keys.ts";
import { Publisher } from "../publisher.ts";
import { readTikTokBusiness } from "../tiktok-business.ts";
import { MemoryVault, saveCredentials } from "../vault.ts";
import { CANARY, startFakePlatforms } from "./fake-platform-server.ts";

const CHANNEL = "ch_tiktok";
const TOKEN = "fake-tiktok-business-token";
const VIDEO = "7000000000000000001";
const SECOND = "7000000000000000002";
const NOW = Date.parse("2026-12-11T00:00:00Z");
const base =
	"https://business-api.tiktok.com/open_api/v1.3/business/video/list/";
const env = {
	FISHCUT_KEY_STORE: "memory",
	FISHCUT_TIKTOK_BUSINESS_CHANNEL_ID: CHANNEL,
	FISHCUT_TIKTOK_BUSINESS_ID: "other-app-open-id",
	TIKTOK_BUSINESS_API_KEY: TOKEN,
	// This data source never follows an overridden address with a real credential.
	FISHCUT_API_BASE_TIKTOK_BUSINESS: "https://example.invalid",
} as NodeJS.ProcessEnv;

function mock(requests: Request[], ...answers: Response[]): typeof fetch {
	return (async (input, init) => {
		requests.push(
			new Request(
				input instanceof Request ? input.url : input.toString(),
				init,
			),
		);
		const res = answers.shift();
		if (!res) throw new Error("unexpected network call");
		return res;
	}) as typeof fetch;
}

function read(request: typeof fetch, config = env, tables = true) {
	return readTikTokBusiness(
		{ env: config, channelId: CHANNEL, fetch: request },
		[VIDEO, SECOND],
		NOW,
		tables,
	);
}

describe("TikTok Business analytics", () => {
	test("the account token is an independent optional key; setting it never calls a service", async () => {
		const store = new MemoryKeyStore();
		const service = new KeyService({ env: {} as NodeJS.ProcessEnv, store });
		const name = "TIKTOK_BUSINESS_API_KEY";
		expect(service.set(name, TOKEN).present).toBe(true);
		expect(service.row(name).check.kind).toBe("unsupported");
		expect(await service.check(name)).toBeNull();
		expect(JSON.stringify(service.list())).not.toContain(TOKEN);
	});

	test("no read for an unbound channel, incomplete setup, no videos or fake-only transport", async () => {
		const requests: Request[] = [];
		const request = mock(requests);
		expect(
			await read(request, {
				...env,
				FISHCUT_TIKTOK_BUSINESS_CHANNEL_ID: "ch_other",
			}),
		).toBeUndefined();
		expect(
			await readTikTokBusiness(
				{ env, channelId: CHANNEL, fetch: request },
				[],
				NOW,
				true,
			),
		).toBeUndefined();
		for (const key of [
			"TIKTOK_BUSINESS_API_KEY",
			"FISHCUT_TIKTOK_BUSINESS_ID",
		]) {
			expect((await read(request, { ...env, [key]: "" }))?.failure).toBe(
				"business_setup",
			);
		}
		expect(
			(await read(request, { ...env, FISHCUT_API_FAKE_ONLY: "1" }))?.failure,
		).toBe("real_call_blocked");
		expect(requests).toHaveLength(0);
	});

	test("exact video IDs only; pagination, fractions and zeros are preserved, malformed fields become gaps", async () => {
		const requests: Request[] = [];
		const result = await read(
			mock(
				requests,
				Response.json({
					code: 0,
					data: {
						has_more: true,
						cursor: 1000,
						videos: [
							{ item_id: "7000000000000000000", reach: 9000 },
							{ item_id: Number(VIDEO), reach: 1200 },
							{
								item_id: VIDEO,
								total_time_watched: 4.3,
								average_time_watched: null,
								full_video_watched_rate: 0,
								reach: 0,
								profile_views: -1,
								impression_sources: [
									{ impression_source: TOKEN, percentage: 1 },
									{ impression_source: "For You", percentage: 0.4 },
								],
								audience_genders: [{ gender: "M", percentage: 1.2 }],
								video_view_retention: [{ second: "1", percentage: 0.78 }],
							},
						],
					},
				}),
				Response.json({
					code: 0,
					data: {
						has_more: false,
						videos: [
							{ item_id: VIDEO, reach: 9999 },
							{ item_id: SECOND, full_video_watched_rate: 2, favorites: 3.2 },
						],
					},
				}),
			),
		);
		expect(requests).toHaveLength(2);
		const url = new URL(requests[0]?.url ?? "");
		expect(url.origin + url.pathname).toBe(base);
		expect(url.searchParams.get("business_id")).toBe("other-app-open-id");
		expect(url.searchParams.get("fields")).toContain("video_view_retention");
		expect(url.href).not.toContain(TOKEN);
		expect(requests[0]?.headers.get("Access-Token")).toBe(TOKEN);
		expect(requests[0]?.redirect).toBe("error");
		expect(new URL(requests[1]?.url ?? "").searchParams.get("cursor")).toBe(
			"1000",
		);
		expect(result?.rows.size).toBe(2);
		expect(result?.rows.get(VIDEO)?.values).toEqual({
			watchTotalSeconds: 4.3,
			completionPercent: 0,
			reach: 0,
		});
		expect(result?.rows.get(VIDEO)?.gaps).toContainEqual({
			metric: "avgWatchSeconds",
			reason: "not_available",
		});
		expect(result?.rows.get(SECOND)?.values).toEqual({});
		expect(result?.insights.map((w) => [w.id, w.block.rows])).toEqual([
			["impression_sources", [["For You", 0.4]]],
			["video_view_retention", [[1, 0.78]]],
		]);
		expect(JSON.stringify(result?.insights)).not.toContain(TOKEN);
	});

	test("a rejected next page stops immediately, preserving prior page results and marking gaps", async () => {
		const calls: Request[] = [];
		const result = await read(
			mock(
				calls,
				Response.json({
					code: 0,
					data: {
						has_more: true,
						cursor: 34,
						videos: [{ item_id: VIDEO, average_time_watched: 5.8 }],
					},
				}),
				Response.json({ message: TOKEN }, { status: 429 }),
			),
			env,
			false,
		);
		expect(result?.failure).toBe("rate_limited");
		expect(result?.rows.get(VIDEO)?.values).toEqual({ avgWatchSeconds: 5.8 });
		expect(result?.rows.get(SECOND)?.gaps).toContainEqual({
			metric: "completionPercent",
			reason: "rate_limited",
		});
		expect(JSON.stringify(result)).not.toContain(TOKEN);
		expect(calls).toHaveLength(2);
		expect(calls[0]?.url).not.toContain("impression_sources");
	});

	test("a Business permission refusal neither retries nor leaks the response", async () => {
		const requests: Request[] = [];
		const result = await read(
			mock(requests, Response.json({ code: 40001, message: TOKEN })),
		);
		expect(requests).toHaveLength(1);
		expect(result?.failure).toBe("scope_missing");
		expect(result?.rows.get(VIDEO)?.gaps).toContainEqual({
			metric: "avgWatchSeconds",
			reason: "scope_missing",
		});
		expect(JSON.stringify(result)).not.toContain(TOKEN);
	});

	test("a different catalog cannot contribute measurements or cause unbounded pagination", async () => {
		const requests: Request[] = [];
		const pages = Array.from({ length: 6 }, (_, i) =>
			Response.json({
				code: 0,
				data: {
					videos: [{ item_id: "88888", favorites: 99 }],
					cursor: 100 - i,
					has_more: true,
				},
			}),
		);
		const result = await read(mock(requests, ...pages));
		expect(requests).toHaveLength(5);
		expect(result?.failure).toBe("not_available");
		expect(result?.rows.get(VIDEO)?.values).toEqual({});
		expect(result?.rows.has("88888")).toBe(false);
	});

	test("repeated cursors and malformed pages fail closed without guessed measurements", async () => {
		const requests: Request[] = [];
		const same = () =>
			Response.json({
				code: 0,
				data: { videos: [], has_more: true, cursor: 42 },
			});
		expect((await read(mock(requests, same(), same())))?.failure).toBe(
			"bad_answer",
		);
		expect(requests).toHaveLength(2);
		expect(
			(await read(mock([], Response.json({ code: 0, data: {} }))))?.failure,
		).toBe("bad_answer");
	});

	test("publisher sync merges just the connected videos; an expired Business token leaves Display and historical data available", async () => {
		const fake = startFakePlatforms({
			ttScopes: "user.info.basic,video.upload,video.list,user.info.stats",
		});
		const dir = mkdtempSync(join(tmpdir(), "fishcut-business-"));
		try {
			const calls: Request[] = [];
			const business = mock(
				calls,
				Response.json({
					code: 0,
					data: {
						videos: [
							{
								item_id: VIDEO,
								full_video_watched_rate: 0.25,
								average_time_watched: 2.5,
								favorites: 3,
								reach: 4,
								new_followers: 1,
								profile_views: 2,
								total_time_watched: 20,
								audience_countries: [{ country: "KR", percentage: 0.75 }],
							},
						],
					},
				}),
				Response.json({ code: 40105, message: TOKEN }),
			);
			const request: typeof fetch = (async (input, init) => {
				const url = new URL(input instanceof Request ? input.url : input);
				if (url.origin === new URL(fake.url).origin) return fetch(input, init);
				return business(input, init);
			}) as typeof fetch;
			const vault = new MemoryVault();
			let now = NOW;
			const pub = new Publisher({
				dir,
				vault,
				fetch: request,
				now: () => now,
				env: {
					...env,
					FISHCUT_API_BASE_TIKTOK: fake.url,
					FISHCUT_TIKTOK_CLIENT_KEY: "tt-key-1",
					FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
				},
			});
			pub.store.saveChannel({
				id: CHANNEL,
				name: "Mock TikTok",
				platform: "tiktok",
				createdAt: new Date(now).toISOString(),
			});
			saveCredentials(vault, CHANNEL, {
				platform: "tiktok",
				channelId: "tt-open-1",
				refreshToken: CANARY.ttRefresh1,
				app: "own",
			});
			fake.catalog.ttVideos = [
				{
					id: VIDEO,
					title: "Example",
					views: 20,
					likes: 3,
					comments: 1,
					shares: 4,
				},
			];
			const first = await pub.syncChannel(CHANNEL, { manual: true });
			expect(first.status).toBe("synced");
			expect(calls[0]?.headers.get("Access-Token")).toBe(TOKEN);
			expect(calls[0]?.headers.get("authorization")).toBeNull();
			now += 3600_000;
			const second = await pub.syncChannel(CHANNEL, { manual: true });
			expect(second).toMatchObject({
				status: "partial",
				errors: [{ scope: "tiktok_business", reason: "token_rejected" }],
			});
			const analysis = pub.store.channelAnalysis();
			const history = analysis?.channels[0]?.videos[0]?.observations;
			expect(history).toHaveLength(2);
			expect(history?.[0]?.values).toEqual({
				views: 20,
				likes: 3,
				comments: 1,
				shares: 4,
				saves: 3,
				completionPercent: 25,
				avgWatchSeconds: 2.5,
				watchTotalSeconds: 20,
				follows: 1,
				profileVisits: 2,
				reach: 4,
			});
			expect(history?.[1]?.values).toEqual({
				views: 20,
				likes: 3,
				comments: 1,
				shares: 4,
			});
			const file = pub.store.channelInsights(CHANNEL);
			expect(file?.videos[VIDEO]?.audience_countries?.rows).toEqual([
				["KR", 0.75],
			]);
			expect(JSON.stringify([analysis, file, first, second])).not.toContain(
				TOKEN,
			);
			expect(calls).toHaveLength(2);
		} finally {
			fake.stop();
			rmSync(dir, { force: true, recursive: true });
		}
	});
});
