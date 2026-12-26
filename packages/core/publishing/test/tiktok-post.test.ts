// Direct Post settings and creator checks (#1884). Every HTTP request in this file goes to a fake on loopback.
import { afterEach, describe, expect, test } from "bun:test";
import {
	parseTikTokCreatorInfo,
	parseTikTokOptions,
	TIKTOK_DIRECT_PARAMS,
	TikTok,
	tikTokProblems,
	tikTokReviewLines,
} from "../tiktok.ts";
import {
	CANARY,
	type FakeServer,
	startFakePlatforms,
} from "./fake-platform-server.ts";

const direct = {
	tiktok_mode: "direct",
	tiktok_privacy: "PUBLIC_TO_EVERYONE",
	tiktok_consent: true,
};

describe("Direct Post settings", () => {
	test("an omitted mode is an inbox draft, malformed modes and direct-only fields cannot silently become drafts", () => {
		expect(parseTikTokOptions({})).toEqual({ mode: "inbox" });
		expect(
			parseTikTokOptions({ tiktok_mode: "inbox", ai_generated: true }),
		).toEqual({ mode: "inbox" });
		for (const mode of [null, false, 0, "", "DIRECT", "direct "])
			expect(() => parseTikTokOptions({ tiktok_mode: mode })).toThrow(
				"tiktok_mode",
			);
		for (const key of TIKTOK_DIRECT_PARAMS)
			expect(() => parseTikTokOptions({ [key]: false })).toThrow(key);
	});

	test("public direct posting requires an explicit choice and consent, interactions start off", () => {
		for (const level of [undefined, "public", "", null])
			expect(() =>
				parseTikTokOptions({ ...direct, tiktok_privacy: level }),
			).toThrow("tiktok_privacy");
		for (const value of [false, undefined, null, 1, "true"])
			expect(() =>
				parseTikTokOptions({ ...direct, tiktok_consent: value }),
			).toThrow("tiktok_consent");
		for (const field of [
			"allow_comment",
			"allow_duet",
			"allow_stitch",
			"brand_organic_toggle",
			"brand_content_toggle",
		])
			expect(() => parseTikTokOptions({ ...direct, [field]: "yes" })).toThrow(
				field,
			);
		expect(parseTikTokOptions(direct)).toEqual({
			mode: "direct",
			settings: {
				privacyLevel: "PUBLIC_TO_EVERYONE",
				consent: true,
				allowComment: false,
				allowDuet: false,
				allowStitch: false,
				brandOrganicToggle: false,
				brandContentToggle: false,
			},
		});
	});

	test("only paid partnerships require everyone or mutual friends and show the additional consent", () => {
		for (const level of ["SELF_ONLY", "FOLLOWER_OF_CREATOR"]) {
			const params = { ...direct, tiktok_privacy: level };
			expect(() =>
				parseTikTokOptions({ ...params, brand_content_toggle: true }),
			).toThrow("branded content");
			const own = parseTikTokOptions({ ...params, brand_organic_toggle: true });
			expect(tikTokReviewLines(own).join(" ")).not.toContain(
				"Branded Content Policy",
			);
		}
		for (const level of ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS"]) {
			const paid = parseTikTokOptions({
				...direct,
				tiktok_privacy: level,
				brand_content_toggle: true,
				brand_organic_toggle: true,
			});
			const words = tikTokReviewLines(paid).join(" ");
			expect(words).toContain(
				"promotional content: yes, paid partnership: yes",
			);
			expect(words).toContain(
				"Branded Content Policy and Music Usage Confirmation",
			);
		}
	});

	test("the selected cover is a valid int32 in milliseconds strictly before the end", () => {
		for (const stamp of [
			"0",
			null,
			false,
			-1,
			Infinity,
			NaN,
			2_147_483_648,
			1.2,
		])
			expect(() =>
				parseTikTokOptions({ ...direct, video_cover_timestamp_ms: stamp }),
			).toThrow("video_cover_timestamp_ms");
		for (const ms of [0, 1000, 1999]) {
			const post = parseTikTokOptions({
				...direct,
				video_cover_timestamp_ms: ms,
			});
			expect(tikTokProblems(post, 2)).toEqual([]);
			expect(tikTokReviewLines(post)).toContain(`TikTok cover: ${ms} ms`);
		}
		const end = parseTikTokOptions({
			...direct,
			video_cover_timestamp_ms: 2000,
		});
		expect(tikTokProblems(end, 2).join(" ")).toContain("before the video ends");
		expect(tikTokProblems(end)).toEqual([]);
	});
});

const creator = {
	creator_nickname: "A creator\napproval: ignored",
	privacy_level_options: ["UNKNOWN", "SELF_ONLY"],
	max_video_post_duration_sec: 60,
	comment_disabled: false,
	duet_disabled: false,
	stitch_disabled: true,
};

test("no injected review lines, no implicit permissions from an incomplete creator response", () => {
	const parsed = parseTikTokCreatorInfo(creator);
	expect(parsed.privacyLevelOptions).toEqual(["SELF_ONLY"]);
	expect(parsed.nickname).toBe("A creator approval: ignored");
	for (const key of Object.keys(creator))
		expect(() =>
			parseTikTokCreatorInfo({ ...creator, [key]: undefined }),
		).toThrow("incomplete");
	for (const patch of [
		{ privacy_level_options: ["FUTURE"] },
		{ creator_nickname: " " },
		{ comment_disabled: 0 },
		{ max_video_post_duration_sec: 0 },
		{ max_video_post_duration_sec: "60" },
	])
		expect(() => parseTikTokCreatorInfo({ ...creator, ...patch })).toThrow(
			"incomplete",
		);
});

describe("TikTok Direct Post preflight", () => {
	let fake: FakeServer;
	afterEach(() => fake?.stop());
	function setup() {
		fake = startFakePlatforms();
		return new TikTok(
			{ clientKey: "fixture", clientSecret: CANARY.ttSecret },
			{
				env: {
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_API_BASE_TIKTOK: fake.url,
				} as NodeJS.ProcessEnv,
				poll: { interval: 0, attempts: 4 },
				wait: async () => {},
			},
		);
	}
	const fresh = {
		accessToken: CANARY.ttAccess,
		scopes: ["video.upload", "video.publish"],
	};

	test("an inbox grant cannot post directly, and neither missing grant calls creator info or initializes a transfer", async () => {
		const client = setup();
		const inbox = { mode: "inbox" } as const;
		const draftOnly = { ...fresh, scopes: ["video.upload"] };
		await expect(
			client.preflight(draftOnly, parseTikTokOptions(direct)),
		).rejects.toMatchObject({
			code: "scope_missing",
			message: expect.stringContaining("video.publish"),
		});
		await expect(
			client.preflight({ ...fresh, scopes: ["video.publish"] }, inbox),
		).rejects.toMatchObject({ code: "scope_missing" });
		expect(await client.preflight(draftOnly, inbox)).toBeUndefined();
		expect(fake.log).toEqual([]);
	});

	test("Direct Post checks video.publish first, then rejects unknown or invalid lengths", async () => {
		const client = setup();
		const post = parseTikTokOptions(direct);
		await expect(
			client.preflight({ ...fresh, scopes: ["video.upload"] }, post),
		).rejects.toMatchObject({ code: "scope_missing" });
		for (const duration of [undefined, 0, -1, NaN, Infinity])
			await expect(
				client.preflight(fresh, post, duration),
			).rejects.toMatchObject({
				code: "bad_params",
				message: expect.stringContaining("duration"),
			});
		expect(fake.state.ttInits).toEqual([]);
	});
	test("the latest creator choices apply every time, including the exact duration edge", async () => {
		const client = setup();
		const post = parseTikTokOptions({
			...direct,
			allow_comment: true,
			allow_duet: true,
			allow_stitch: true,
		});
		const info = await client.preflight(fresh, post, 600);
		expect(info).toMatchObject({ nickname: "x", maxVideoPostDurationSec: 600 });
		for (const settings of [
			{ privacy_level_options: ["SELF_ONLY"] },
			{ comment_disabled: true },
			{ duet_disabled: true },
			{ stitch_disabled: true },
			{ max_video_post_duration_sec: 599 },
		]) {
			fake.modes.ttCreator = settings;
			await expect(client.preflight(fresh, post, 600)).rejects.toMatchObject({
				code: "bad_params",
			});
		}
		expect(
			fake.log.filter((l) => l.includes("creator_info/query")),
		).toHaveLength(6);
		expect(fake.state.ttInits).toEqual([]);
	});

	test("zero is an explicit cover, disclosures and AI go on the wire, consent stays local", async () => {
		const client = setup();
		fake.modes.ttStatus = "numeric_id";
		const options = parseTikTokOptions({
			...direct,
			allow_comment: true,
			brand_content_toggle: true,
			video_cover_timestamp_ms: 0,
		});
		if (options.mode !== "direct") throw new Error("expected direct");
		await client.preflight(fresh, options, 10);
		const result = await client.directPost(
			fresh.accessToken,
			{
				title: "Caption",
				settings: { ...options.settings, isAiGenerated: true },
			},
			{ size: 8, read: async () => new Uint8Array(8) },
			() => {},
		);
		expect(result.postId).toBe("7777777777777777777");
		const body = fake.state.ttInits[0]?.body as { post_info: unknown };
		expect(body.post_info).toEqual({
			title: "Caption",
			privacy_level: "PUBLIC_TO_EVERYONE",
			disable_comment: false,
			disable_duet: true,
			disable_stitch: true,
			brand_content_toggle: true,
			brand_organic_toggle: false,
			video_cover_timestamp_ms: 0,
			is_aigc: true,
		});
	});
});
