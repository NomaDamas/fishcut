// All requests are intercepted. The fake-only switch also prohibits a real service URL.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Instagram } from "../instagram.ts";
import {
	type InstagramCommentAction,
	type InstagramReelOptions,
	instagramReviewLines,
	parseInstagramAudioQuery,
	parseInstagramCommentAction,
	parseInstagramOptions,
} from "../instagram-options.ts";
import { Publisher } from "../publisher.ts";
import { type PublishRequest, review } from "../review.ts";
import { MemoryVault, readCredentials } from "../vault.ts";
import { CANARY, startFakePlatforms } from "./fake-platform-server.ts";

const account = { igUserId: "123", pageToken: "FAKE_PAGE_CANARY" };
const userToken = "FAKE_USER_CANARY";
const media = { id: "456", owner: { id: account.igUserId } };
const comment = {
	id: "777",
	media: { id: media.id },
	text: "a comment",
	hidden: false,
};
const target = { media_id: media.id, comment_id: comment.id };
const options: InstagramReelOptions = {
	trial_params: { graduation_strategy: "MANUAL" },
	thumb_offset: 0,
	share_to_feed: false,
	collaborators: ["artist.one", "artist_two"],
	audio_configuration: { audio_id: "998", audio_volume: 20, video_volume: 80 },
};
const req: PublishRequest = {
	channel: {
		id: "c",
		name: "test",
		platform: "instagram",
		account: { id: "123", title: "creator" },
		createdAt: "2026-10-10T10:00:00Z",
	},
	copy: { title: "trial", description: "", tags: [], pinnedComment: "" },
	privacy: "public",
	containsSyntheticMedia: false,
	madeForKids: false,
};
const file = {
	name: "reel.mp4",
	bytes: 8,
	sha256: "01".repeat(32),
	durationSeconds: 5,
};

function scripted(...responses: unknown[]) {
	const calls: {
		path: string;
		method: string;
		fields: Record<string, string>;
		auth: string | null;
	}[] = [];
	const client = new Instagram(
		{ appId: "test", appSecret: "fake", configId: "test" },
		{
			env: {
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_API_BASE_INSTAGRAM: "http://127.0.0.1:63344",
			},
			poll: { interval: 0, attempts: 1 },
			fetch: (async (input: string | URL | Request, init?: RequestInit) => {
				const url = new URL(
					input instanceof Request ? input.url : String(input),
				);
				const body = init?.body;
				calls.push({
					path: url.pathname,
					method: init?.method ?? "GET",
					fields: Object.fromEntries(
						body instanceof URLSearchParams ? body : url.searchParams,
					),
					auth: new Headers(init?.headers).get("Authorization"),
				});
				const next = responses.shift();
				if (next instanceof Error) throw next;
				if (next === undefined) throw new Error("unexpected request");
				return next instanceof Response ? next : Response.json(next);
			}) as typeof fetch,
		},
	);
	return { client, calls };
}

describe("Instagram reel approval and delivery", () => {
	test("every optional setting changes the approval and is included in the review", () => {
		const base = review(req, file);
		expect(
			parseInstagramOptions({ channel: "instagram", title: "trial" }),
		).toBeUndefined();
		expect(instagramReviewLines()).toEqual([]);
		for (const [key, value] of Object.entries({
			...options,
			cover_url: "https://cdn.example/cover.jpg",
		})) {
			const result = review(
				{ ...req, instagram: parseInstagramOptions({ [key]: value }) },
				file,
			);
			expect(result.hash).not.toBe(base.hash);
			expect(result.lines.join("\n")).toContain(key);
		}
		const a = review({ ...req, instagram: options }, file);
		const b = review(
			{
				...req,
				instagram: {
					...options,
					trial_params: { graduation_strategy: "SS_PERFORMANCE" },
				},
			},
			file,
		);
		expect(a.hash).not.toBe(b.hash);
		expect(a.lines.join("\n")).toContain("MANUAL");
		expect(b.lines.join("\n")).toContain("SS_PERFORMANCE");
		expect(
			review({ ...req, instagram: { thumb_offset: 5000 } }, file).problems.join(
				" ",
			),
		).toContain("thumb_offset");
	});
	test("reject malformed and ambiguous params rather than falling back to a public reel", () => {
		for (const bad of [
			{ trial_reels: true },
			{ trial_params: "MANUAL" },
			{ trial_params: { graduation_strategy: "other" } },
			{ trial_params: { graduation_strategy: "MANUAL", unexpected: true } },
			{ share_to_feed: "true" },
			{ thumb_offset: -1 },
			{ thumb_offset: 1.9 },
			{ thumb_offset: 0, cover_url: "https://cdn.example/1" },
			{ collaborators: ["a", "b", "c", "d"] },
			{ collaborators: ["a", "A"] },
			{ collaborators: ["@name"] },
			{ cover_url: "http://files.example/image" },
			{ cover_url: "https://localhost/cover" },
			{ cover_url: "https://127.0.0.1/cover" },
			{ cover_url: "https://fishcut-fixture:test-only@workspace.invalid/" },
			{ cover_url: "https://files.example/cover?access_token=test" },
			{ audio_configuration: { audio_id: 1234 } },
			{ audio_configuration: { audio_id: "1234", audio_volume: 0 } },
			{ audio_configuration: { audio_id: "1234", video_volume: 101 } },
			{ audio_configuration: { audio_id: "1234", extra: true } },
		])
			expect(() => parseInstagramOptions(bad)).toThrow();
	});

	for (const direct of [true, false]) {
		test(
			direct
				? "resumable upload sends trial and audio configuration"
				: "video_url upload sends cover and automatic graduation",
			async () => {
				const { client, calls } = scripted(
					{ id: "10" },
					...(direct ? [{ success: true }] : []),
					{ status_code: "FINISHED" },
					{ id: "12345" },
					{ permalink: "https://www.instagram.com/reel/demo/" },
				);
				const instagram: InstagramReelOptions = direct
					? options
					: {
							trial_params: { graduation_strategy: "SS_PERFORMANCE" },
							cover_url: "https://cdn.example/thumbnail.png",
							audio_configuration: { audio_id: "4423" },
						};
				const result = direct
					? await client.upload(
							account,
							"caption",
							{ size: 1, read: async () => new Uint8Array([1]) },
							() => {},
							{ instagram, isAiGenerated: true },
						)
					: await client.uploadFromUrl(
							account,
							"caption",
							"https://files.example/reel.mp4",
							() => {},
							{ instagram, isAiGenerated: true },
						);
				expect(result.mediaId).toBe("12345");
				expect(calls[0]).toMatchObject({
					path: "/graph/123/media",
					method: "POST",
					auth: `Bearer ${account.pageToken}`,
					fields: {
						media_type: "REELS",
						caption: "caption",
						is_ai_generated: "true",
						trial_params: JSON.stringify(instagram.trial_params),
						audio_configuration: JSON.stringify(instagram.audio_configuration),
						...(direct
							? {
									thumb_offset: "0",
									share_to_feed: "false",
									collaborators: '["artist.one","artist_two"]',
									upload_type: "resumable",
								}
							: {
									video_url: "https://files.example/reel.mp4",
									cover_url: "https://cdn.example/thumbnail.png",
								}),
					},
				});
				expect(
					calls.filter((c) => c.path.endsWith("/media_publish")),
				).toHaveLength(1);
			},
		);
	}
});

describe("Instagram audio", () => {
	test("audio and hashtag opt-ins are independent and keep the User token exclusively in the vault", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-ig-audio-"));
		const fake = startFakePlatforms();
		try {
			const vault = new MemoryVault();
			const publisher = new Publisher({
				dir,
				vault,
				env: {
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_API_BASE_INSTAGRAM: fake.url,
					FISHCUT_INSTAGRAM_APP_ID: "123456789",
					FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
					FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
				},
			});
			for (const [audio, hashtags] of [
				[undefined, undefined],
				[true, false],
				[false, true],
				[true, true],
				[false, false],
			] as const) {
				const c = await publisher.startConnect("instagram", {
					audio,
					hashtags,
				});
				const state = new URL(c.authorizeUrl).searchParams.get("state");
				const connected = await publisher.completeInstagram(
					c.id,
					`https://www.facebook.com/connect/login_success.html#access_token=${CANARY.igUser}&state=${state}`,
				);
				expect(connected.status).toBe("connected");
				const id = connected.channel?.id ?? "";
				const saved = readCredentials(vault, id);
				if (saved?.platform !== "instagram")
					throw new Error("missing connection");
				expect(saved.pageToken).toBe(CANARY.igPage);
				expect(saved.userToken).toBe(
					audio || hashtags ? CANARY.igLong : undefined,
				);
				expect(saved.audio === true).toBe(audio === true);
				expect(saved.hashtags === true).toBe(hashtags === true);
				if (!hashtags)
					await expect(
						publisher.instagramHashtag("tag", new AbortController().signal),
					).rejects.toMatchObject({ code: "needs_reconnect" });
				const exposed = JSON.stringify([connected, publisher.store.state()]);
				for (const value of [CANARY.igLong, CANARY.igPage, CANARY.igUser])
					expect(exposed).not.toContain(value);
				if (!audio)
					await expect(
						publisher.manage(id, "get", {
							action: "audio_search",
							audio_type: "music",
						}),
					).rejects.toMatchObject({ code: "needs_reconnect" });
			}
		} finally {
			fake.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});
	test("missing user token fails before any network call, without falling back to the Page token", async () => {
		const { client, calls } = scripted();
		await expect(
			client.searchAudio(account, { audio_type: "music" }),
		).rejects.toMatchObject({ code: "needs_reconnect" });
		expect(calls).toHaveLength(0);
		for (const q of [
			{ audio_type: "video" },
			{ audio_type: "music", search_query: "   " },
			{ audio_type: "music", access_token: "bad" },
		])
			expect(() => parseInstagramAudioQuery(q)).toThrow();
	});
	test("music search and trending original sounds expose no token, download URL or outgoing host", async () => {
		const { client, calls } = scripted(
			{
				audio: [
					{
						audio_id: "564",
						title: "a song",
						audio_type: "music",
						display_artist: "a singer",
						duration_in_ms: 4000,
						download_url: "https://files.example/private",
						on_platform_audio_preview_link:
							"https://www.instagram.com/reels/audio/564/?x=1",
					},
				],
			},
			{
				audio: [
					{
						audio_id: "789",
						title: userToken,
						ig_username: "creator",
						on_platform_audio_preview_link: "https://malicious.example/preview",
					},
				],
			},
		);
		const ig = { igUserId: "123", userToken };
		expect(
			await client.searchAudio(ig, {
				audio_type: "music",
				search_query: " song one ",
			}),
		).toEqual([
			{
				audio_id: "564",
				title: "a song",
				audio_type: "music",
				display_artist: "a singer",
				duration_in_ms: 4000,
				on_platform_audio_preview_link:
					"https://www.instagram.com/reels/audio/564/",
			},
		]);
		expect(
			await client.searchAudio(ig, { audio_type: "original_sound" }),
		).toEqual([
			{
				audio_id: "789",
				title: "",
				audio_type: "original_sound",
				ig_username: "creator",
			},
		]);
		expect(calls[0]).toEqual({
			method: "GET",
			path: "/graph/ig_audio",
			fields: { user_id: "123", audio_type: "music", search_query: "song one" },
			auth: `Bearer ${userToken}`,
		});
		expect(calls[1]?.fields).toEqual({
			user_id: "123",
			audio_type: "original_sound",
		});
	});
});

describe("Instagram comment ownership and confirmation", () => {
	const reply: InstagramCommentAction = {
		...target,
		action: "reply",
		message: "안녕하세요",
	};
	test("reject invalid targets and unexpected message text", () => {
		for (const bad of [
			{ ...reply, comment_id: "../../id" },
			{ ...reply, media_id: 4 },
			{ ...reply, message: "   " },
			{ ...reply, message: "a".repeat(2201) },
			{ ...reply, action: "delete" },
			{ ...reply, action: "custom" },
			{ ...reply, extra: 1 },
		])
			expect(() => parseInstagramCommentAction(bad)).toThrow();
	});
	test("comment list checks the media owner and omits usernames", async () => {
		const { client, calls } = scripted(media, {
			data: [
				{
					...comment,
					username: "hidden",
					timestamp: "2026-11-10T14:00:00Z",
					like_count: 3,
				},
			],
		});
		expect(await client.listComments(account, media.id)).toEqual([
			{
				id: "777",
				text: "a comment",
				timestamp: "2026-11-10T14:00:00.000Z",
				likeCount: 3,
				hidden: false,
			},
		]);
		expect(calls.map((c) => c.path)).toEqual([
			"/graph/456",
			"/graph/456/comments",
		]);
	});
	test("reply is verified against the requested parent, media and text", async () => {
		const { client, calls } = scripted(
			media,
			comment,
			{ id: "778" },
			{
				id: "778",
				parent_id: "777",
				media: { id: "456" },
				text: reply.message,
			},
		);
		expect(await client.manageComment(account, reply)).toEqual({
			id: "778",
			action: "reply",
			verified: true,
		});
		expect(calls[2]).toMatchObject({
			method: "POST",
			path: "/graph/777/replies",
			fields: { message: reply.message },
		});
		expect(calls[3]?.path).toBe("/graph/778");
	});
	test("refuse mismatched media and comments, or a permission refusal, before writing", async () => {
		for (const responses of [
			[{ ...media, owner: { id: "999" } }],
			[media, { ...comment, media: { id: "999" } }],
		]) {
			const { client, calls } = scripted(...responses);
			await expect(client.manageComment(account, reply)).rejects.toMatchObject({
				code: "refused",
			});
			expect(calls.every((c) => c.method === "GET")).toBe(true);
		}
		for (const [code, expected] of [
			[200, "scope_missing"],
			[190, "token_rejected"],
			[4, "rate_limited"],
		] as const) {
			const { client, calls } = scripted({
				error: { code, message: account.pageToken },
			});
			await expect(client.manageComment(account, reply)).rejects.toMatchObject({
				code: expected,
			});
			expect(calls).toHaveLength(1);
		}
	});
	test("no retries if the reply was lost, refused without a clear answer or readback mismatches", async () => {
		for (const responses of [
			[new Error(account.pageToken)],
			[Response.json({}, { status: 408 })],
			[Response.json({}, { status: 503 })],
			[{}],
			[
				{ id: "778" },
				{
					id: "778",
					parent_id: "123",
					media: { id: "456" },
					text: reply.message,
				},
			],
			[{ id: "778" }, { error: { code: 190 } }],
		]) {
			const { client, calls } = scripted(media, comment, ...responses);
			await expect(client.manageComment(account, reply)).rejects.toMatchObject({
				code: "comment_uncertain",
				uncertain: true,
			});
			expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
		}
	});
	test("stop on an account restriction or missing permission, without exposing a token", async () => {
		for (const [error, code] of [
			[{ code: 25, error_subcode: 2207050 }, "account_restricted"],
			[{ code: 10 }, "scope_missing"],
			[{ code: 613 }, "rate_limited"],
		] as const) {
			const { client, calls } = scripted(media, comment, {
				error: { ...error, message: account.pageToken },
			});
			const failure = await client
				.manageComment(account, reply)
				.catch((e: unknown) => e);
			expect(failure).toMatchObject({ code, uncertain: false });
			expect(String(failure)).not.toContain(account.pageToken);
			expect(calls).toHaveLength(3);
		}
	});
	test("hide and unhide confirm the state and skip a redundant write", async () => {
		for (const hide of [true, false]) {
			const action = hide ? "hide" : "unhide";
			const { client, calls } = scripted(
				media,
				{ ...comment, hidden: !hide },
				{ success: true },
				{ ...comment, hidden: hide },
			);
			expect(
				await client.manageComment(account, { ...target, action }),
			).toEqual({ id: "777", action, verified: true });
			expect(calls[2]).toMatchObject({
				path: "/graph/777",
				method: "POST",
				fields: { hide: String(hide) },
			});
		}
		const noop = scripted(media, comment);
		await noop.client.manageComment(account, { ...target, action: "unhide" });
		expect(noop.calls).toHaveLength(2);
	});
	test("deletion requires a complete list before and after, with the target removed", async () => {
		const deletion = { ...target, action: "delete" as const };
		const listed = { data: [{ id: "777" }] };
		const { client, calls } = scripted(
			media,
			comment,
			listed,
			{ success: true },
			{ data: [] },
		);
		expect(await client.manageComment(account, deletion)).toEqual({
			id: "777",
			action: "delete",
			verified: true,
		});
		expect(calls[3]).toMatchObject({ path: "/graph/777", method: "DELETE" });
		const partial = scripted(media, comment, {
			...listed,
			paging: { next: "https://example.com/next" },
		});
		await expect(
			partial.client.manageComment(account, deletion),
		).rejects.toMatchObject({ code: "refused" });
		expect(partial.calls.every((c) => c.method === "GET")).toBe(true);
		const unverified = scripted(
			media,
			comment,
			listed,
			{ success: true },
			listed,
		);
		await expect(
			unverified.client.manageComment(account, deletion),
		).rejects.toMatchObject({ code: "comment_uncertain", uncertain: true });
		expect(unverified.calls.filter((c) => c.method === "DELETE")).toHaveLength(
			1,
		);
	});
});
