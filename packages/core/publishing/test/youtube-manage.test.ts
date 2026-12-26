import { expect, test } from "bun:test";
import {
	parseYouTubeAction,
	YOUTUBE_MANAGE_SCOPE,
	YOUTUBE_MONETARY_SCOPE,
	YOUTUBE_SCOPES,
	YouTube,
	type YouTubeAction,
} from "../youtube.ts";

const video_id = "test-video1";
const channelId = "UC-test";
const publish_at = "2034-05-01T00:00:00.000Z";
const token = "fake-access-token";
const scopes = [...YOUTUBE_SCOPES.split(" "), YOUTUBE_MANAGE_SCOPE];
const png =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZcAAAAASUVORK5CYII=";
const image = { shortsAspectRatio: { url: "https://i.ytimg.com/a.jpg" } };
function video() {
	return {
		id: video_id,
		etag: "etag-before",
		snippet: {
			title: "Old",
			description: "Original",
			tags: ["keep"],
			categoryId: "22",
			defaultLanguage: "ko",
			defaultAudioLanguage: "ko-KR",
			channelId,
			thumbnails: image,
		},
		status: {
			privacyStatus: "private",
			publishAt: publish_at,
			embeddable: true,
			publicStatsViewable: false,
			license: "creativeCommon",
			selfDeclaredMadeForKids: false,
			uploadStatus: "processed",
		},
		processingDetails: { processingStatus: "succeeded" },
	};
}
const videos = (v: unknown = video()) => ({ items: [v] });
const comment = (opts: Record<string, unknown> = {}) => ({
	id: "comment-1",
	snippet: {
		videoId: video_id,
		textDisplay: "Text",
		likeCount: 1,
		moderationStatus: "published",
		...opts,
	},
});
const thread = {
	snippet: {
		videoId: video_id,
		topLevelComment: comment(),
		totalReplyCount: 2,
	},
};

function fake(...responses: unknown[]) {
	const calls: Request[] = [];
	const clock = { time: Date.parse("2030-01-01T00:00:00Z") };
	const yt = new YouTube(
		{ clientId: "test" },
		{
			now: () => clock.time,
			env: {
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_API_BASE_YOUTUBE: "http://127.0.0.1:10712",
			},
			fetch: (async (input, init) => {
				calls.push(new Request(String(input), init));
				const next = responses.shift();
				if (next instanceof Error) throw next;
				if (next instanceof Response) return next;
				return Response.json(next ?? {});
			}) as typeof fetch,
		},
	);
	return {
		calls,
		yt,
		clock,
		run: (a: YouTubeAction, grants = scopes) =>
			yt.manage(token, channelId, a, grants),
	};
}

test("manage is opt-in and composes with revenue without changing the existing upload grant", () => {
	const { yt } = fake();
	const auth = (opts = {}) =>
		new URL(
			yt.authorizeUrl({
				redirectUri: "http://127.0.0.1/",
				state: "state",
				challenge: "challenge",
				...opts,
			}),
		).searchParams.get("scope");
	expect(auth()).toEqual(YOUTUBE_SCOPES);
	expect(auth({ manage: true })).toEqual(
		`${YOUTUBE_SCOPES} ${YOUTUBE_MANAGE_SCOPE}`,
	);
	expect(auth({ manage: true, revenue: true })).toEqual(
		`${YOUTUBE_SCOPES} ${YOUTUBE_MONETARY_SCOPE} ${YOUTUBE_MANAGE_SCOPE}`,
	);
});

test("closed input shapes: reject wrong IDs, widened moderation, malformed media, unsupported actions and past or ambiguous dates", () => {
	for (const data of [
		{ action: "schedule_set", publish_at: "2024-02-29T12:00:00" },
		{ action: "schedule_set", publish_at: "2024-02-29T12:00:00Z" },
		{ action: "schedule_set", publish_at: "2031-02-29T12:00:00Z" },
		{ action: "metadata_update" },
		{ action: "metadata_update", title: "<bad>" },
		{ action: "metadata_update", tags: [5] },
		{ action: "video_get", video_id: "one,two" },
		{ action: "video_get", privacy: "public" },
		{ action: "thumbnail_set", image_base64: "dGVzdA==" },
		{ action: "thumbnail_set", image_base64: `${png}!` },
		{ action: "caption_add", language: "en", text: "no timing" },
		{ action: "comment_add", text: " " },
		{ action: "comment_moderate", comment_id: "id,more", status: "published" },
		{ action: "comments_list", status: "heldForReview", parent_id: "another" },
		{ action: "ab_test" },
	])
		expect(() =>
			parseYouTubeAction(
				{ video_id, ...data },
				Date.parse("2030-01-01T00:00:00Z"),
			),
		).toThrow();
});

test("native metadata update preserves other writable fields, sends no status and re-reads the target under the same token", async () => {
	const updated = video();
	updated.snippet.title = "New title";
	const { run, calls } = fake(videos(), updated, videos(updated));
	expect(
		await run({ video_id, action: "metadata_update", title: "New title" }),
	).toMatchObject({ title: "New title", publish_at });
	expect(calls.map((c) => c.method)).toEqual(["GET", "PUT", "GET"]);
	for (const req of calls)
		expect(req.headers.get("authorization")).toBe(`Bearer ${token}`);
	expect(calls[1]?.headers.get("if-match")).toBe("etag-before");
	expect(calls[1]?.url).toContain("videos?part=snippet");
	expect(await calls[1]?.json()).toEqual({
		id: video_id,
		snippet: {
			title: "New title",
			description: "Original",
			tags: ["keep"],
			categoryId: "22",
			defaultLanguage: "ko",
			defaultAudioLanguage: "ko-KR",
		},
	});
});

test("video_get discovers the native time without extra scopes. Reschedule and cancel only change publishAt", async () => {
	const start = await fake(videos()).run({ video_id, action: "video_get" }, []);
	expect(start).toMatchObject({
		video_id,
		publish_at,
		processing_status: "succeeded",
	});
	for (const action of ["schedule_set", "schedule_cancel"] as const) {
		const newTime =
			action === "schedule_set" ? "2033-04-05T00:00:00.000Z" : undefined;
		const changed = {
			...video(),
			status: { ...video().status, publishAt: newTime },
		};
		const { calls, run } = fake(videos(), changed, videos(changed));
		const result = await run(
			action === "schedule_set"
				? { video_id, action, publish_at: "2033-04-05T09:00:00+09:00" }
				: { video_id, action },
		);
		expect(result).toMatchObject({
			privacy: "private",
			publish_at: newTime ?? null,
		});
		expect(calls[1]?.url).toContain("videos?part=status");
		expect(await calls[1]?.json()).toEqual({
			id: video_id,
			status: {
				privacyStatus: "private",
				...(newTime ? { publishAt: newTime } : {}),
				embeddable: true,
				publicStatsViewable: false,
				license: "creativeCommon",
				selfDeclaredMadeForKids: false,
			},
		});
	}
});

test("refuses missing grant, wrong owner, public video or a deadline crossed during the lookup", async () => {
	const denied = fake();
	const cancel = { video_id, action: "schedule_cancel" } as const;
	await expect(
		denied.run(cancel, YOUTUBE_SCOPES.split(" ")),
	).rejects.toMatchObject({ code: "scope_missing" });
	await expect(
		denied.yt.manage(token, channelId, cancel),
	).rejects.toMatchObject({ code: "scope_missing" });
	expect(denied.calls).toHaveLength(0);
	for (const wrong of ["channel", "privacy", "time"]) {
		const item = video();
		if (wrong === "channel") item.snippet.channelId = "other";
		if (wrong === "privacy") item.status.privacyStatus = "public";
		const { run, calls, clock } = fake(videos(item));
		const pending = run({ video_id, action: "schedule_set", publish_at });
		clock.time = Date.parse(publish_at);
		await expect(pending).rejects.toMatchObject({ code: "bad_params" });
		expect(calls).toHaveLength(1);
	}
});

test("Shorts thumbnail is a binary image on the existing processed video and never a second video upload", async () => {
	const action = {
		video_id,
		action: "thumbnail_set",
		image_base64: png,
	} as const;
	const notReady = video();
	notReady.processingDetails.processingStatus = "processing";
	const blocked = fake(videos(notReady));
	await expect(blocked.run(action)).rejects.toMatchObject({ code: "refused" });
	expect(blocked.calls).toHaveLength(1);
	const { calls, run } = fake(videos(), { items: [image] }, videos());
	expect(await run(action, YOUTUBE_SCOPES.split(" "))).toMatchObject({
		thumbnail_url: image.shortsAspectRatio.url,
	});
	expect(calls[1]?.url).toContain(
		"/upload/youtube/v3/thumbnails/set?videoId=test-video1&uploadType=media",
	);
	expect(calls[1]?.headers.get("content-type")).toBe("image/png");
	const bytes = await calls[1]?.arrayBuffer();
	expect(bytes && Buffer.from(bytes).toString("base64")).toBe(png);
});

test("caption_add sends a timed multipart track and confirms it by id on the same video", async () => {
	const track = {
		id: "caption-1",
		snippet: {
			videoId: video_id,
			language: "ko",
			name: "한국어",
			status: "syncing",
		},
	};
	const { calls, run } = fake(videos(), track, { items: [track] });
	const text = "1\n00:00:00,000 --> 00:00:02,000\n안녕하세요!\n";
	expect(
		await run({
			video_id,
			action: "caption_add",
			language: "ko",
			text,
			name: "한국어",
		}),
	).toMatchObject({ caption_id: track.id, status: "syncing" });
	expect(calls[1]?.url).toContain(
		"/upload/youtube/v3/captions?part=snippet&uploadType=multipart",
	);
	expect(calls[1]?.headers.get("content-type")).toContain("multipart/related");
	expect(await calls[1]?.text()).toContain(text);
	expect(calls[2]?.url).toContain("id=caption-1");
});

test("comment pages, comment, reply, and moderation are scoped to one video and verified after each write", async () => {
	const page = fake(videos(), { items: [thread], nextPageToken: "more" });
	expect(
		await page.run({ video_id, action: "comments_list", page_token: "first" }),
	).toMatchObject({
		comments: [{ id: "comment-1", text: "Text", reply_count: 2 }],
		next_page_token: "more",
	});
	expect(page.calls[1]?.url).toContain("pageToken=first");
	const adding = fake(videos(), thread, { items: [comment()] });
	expect(
		await adding.run({ video_id, action: "comment_add", text: "Text" }),
	).toMatchObject({ comment_id: "comment-1" });
	expect(adding.calls[1]?.url).toContain("/commentThreads?");
	const reply = { ...comment({ parentId: "comment-1" }), id: "comment-2" };
	const replying = fake(videos(), { items: [comment()] }, reply, {
		items: [reply],
	});
	expect(
		await replying.run({
			video_id,
			action: "comment_add",
			parent_id: "comment-1",
			text: "Text",
		}),
	).toMatchObject({ comment_id: "comment-2" });
	expect(await replying.calls[2]?.json()).toEqual({
		snippet: { textOriginal: "Text", parentId: "comment-1" },
	});
	const moderation = fake(
		videos(),
		{ items: [comment()] },
		new Response(null, { status: 204 }),
		{ items: [comment({ moderationStatus: "heldForReview" })] },
	);
	expect(
		await moderation.run({
			video_id,
			action: "comment_moderate",
			comment_id: "comment-1",
			status: "heldForReview",
		}),
	).toMatchObject({ status: "heldForReview" });
	expect(moderation.calls[2]?.url).toContain(
		"comments/setModerationStatus?id=comment-1&moderationStatus=heldForReview",
	);
});

test("no cross-video writes, ambiguous writes and failed confirmation do not retry or expose credentials", async () => {
	const wrong = fake(videos(), { items: [comment({ videoId: "other" })] });
	await expect(
		wrong.run({
			video_id,
			action: "comment_moderate",
			comment_id: "comment-1",
			status: "rejected",
		}),
	).rejects.toMatchObject({ code: "bad_params" });
	expect(wrong.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
	for (const responses of [
		[thread, { items: [] }],
		[thread, new Error(token)],
		[new Error(token)],
		[new Response(token, { status: 503 })],
	]) {
		const { calls, run } = fake(videos(), ...responses);
		await expect(
			run({ video_id, action: "comment_add", text: "Text" }),
		).rejects.toMatchObject({ code: "upload_uncertain", uncertain: true });
		expect(calls.filter((r) => r.method === "POST")).toHaveLength(1);
	}
	const refused = fake(videos(), new Response(token, { status: 412 }));
	await expect(
		refused.run({ video_id, action: "schedule_cancel" }),
	).rejects.toMatchObject({ code: "refused", uncertain: false });
});

test("moderation requires explicit confirmation and never retries when a rejected comment disappears", async () => {
	const op = {
		video_id,
		action: "comment_moderate",
		comment_id: "comment-1",
		status: "rejected",
	} as const;
	for (const fresh of [
		{ items: [] },
		{ items: [comment()] },
		new Response(null, { status: 404 }),
		new Error(token),
	]) {
		const { calls, run } = fake(
			videos(),
			{ items: [comment()] },
			new Response(null, { status: 204 }),
			fresh,
		);
		await expect(run(op)).rejects.toMatchObject({
			code: "upload_uncertain",
			uncertain: true,
		});
		expect(calls.map((c) => c.method)).toEqual(["GET", "GET", "POST", "GET"]);
	}
	const unchanged = fake(videos(), { items: [comment()] });
	expect(await unchanged.run({ ...op, status: "published" })).toMatchObject({
		unchanged: true,
	});
	expect(unchanged.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
});

test("video writes require ownership and matching fresh fields; no retry of an ambiguous PUT or a stale thumbnail", async () => {
	const edit = {
		video_id,
		action: "metadata_update",
		title: "New title",
	} as const;
	const thumb = {
		video_id,
		action: "thumbnail_set",
		image_base64: png,
	} as const;
	const foreign = video();
	foreign.snippet.channelId = "other";
	for (const action of [edit, thumb]) {
		const { calls, run } = fake(videos(foreign));
		await expect(run(action)).rejects.toMatchObject({ code: "bad_params" });
		expect(calls.map((c) => c.method)).toEqual(["GET"]);
		for (const outcome of [
			new Error(token),
			{ items: [{ high: { url: "https://i.ytimg.com/another.jpg" } }] },
		]) {
			const attempt = fake(videos(), outcome, videos());
			await expect(attempt.run(action)).rejects.toMatchObject({
				code: "upload_uncertain",
				uncertain: true,
			});
			expect(attempt.calls.filter((c) => c.method !== "GET")).toHaveLength(1);
		}
	}
});
