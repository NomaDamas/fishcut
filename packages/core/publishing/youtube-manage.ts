// An operation always addresses an existing video, not a file to publish. No blind writes or automatic retries.
import { randomUUID } from "node:crypto";
import { canonicalJson, type Json } from "../kernel/json.ts";
import { truthy } from "../kernel/optional.ts";
import { networkWord } from "./http.ts";
import { PublishError } from "./types.ts";
import {
	parseYouTubeAction,
	thumbnailImage,
	YOUTUBE_MANAGE_SCOPE,
	YOUTUBE_UPLOAD_SCOPE,
	type YouTubeAction,
} from "./youtube-action.ts";

type Row = Record<string, unknown>;
type Write = {
	method: "PUT" | "POST";
	upload?: boolean;
	contentType?: string;
	body?: string | Uint8Array<ArrayBuffer>;
	etag?: string;
};
type Request = (
	resource: string,
	params: Record<string, string>,
	write?: Write,
) => Promise<Row>;

/** A change that may have been made: `cause` is what came (or did not) in the place of a confirmation. */
export function unknownWrite(cause?: unknown): PublishError {
	// a confirmation that failed inside (no answer, 5xx) already says it
	if (cause instanceof PublishError && cause.uncertain) return cause;
	const known = cause instanceof PublishError ? cause : undefined;
	return new PublishError(
		"upload_uncertain",
		`YouTube could not confirm this change${known ? ` (${known.message})` : cause ? ` (${networkWord(cause)})` : ""}. Check Studio before sending it again`,
		true,
		{
			step: "change",
			why: known?.failure?.why ?? "unconfirmed",
			published: "unknown",
			...truthy({ service: known?.failure?.service }),
		},
	);
}

function badAnswer(): never {
	throw new PublishError(
		"bad_answer",
		"YouTube did not return the expected resource",
	);
}
function row(v: unknown): Row {
	if (!v || typeof v !== "object" || Array.isArray(v)) badAnswer();
	return v as Row;
}
function items(body: Row) {
	if (!Array.isArray(body.items)) badAnswer();
	return body.items.map(row);
}
function idOf(item: Row) {
	if (typeof item.id !== "string" || !/^[\w.-]{1,256}$/.test(item.id))
		badAnswer();
	return item.id;
}
const refused = (why: string) => new PublishError("bad_params", why);
const text = (value: unknown) => (typeof value === "string" ? value : null);
const pick = (from: Row, names: readonly string[]): Row =>
	Object.fromEntries(names.map((name) => [name, from[name]]));
const json = (data: Row): Write => ({
	method: "POST",
	contentType: "application/json",
	body: JSON.stringify(data),
});

function thumbnails(source: unknown) {
	return Object.values(row(source ?? {})).flatMap((size) => {
		const url = text(row(size).url);
		return url?.startsWith("https://") ? [url] : [];
	});
}

// videos.update replaces just the requested part. Omitting writable fields can erase tags or reset the
// default audio language, license, embeds or public stats. Never send a read-only field from videos.list.
function videoParts(video: Row) {
	const s = row(video.snippet);
	const t = row(video.status);
	const snippet = pick(s, [
		"title",
		"categoryId",
		"description",
		"tags",
		"defaultLanguage",
		"defaultAudioLanguage",
	]);
	const status = pick(t, [
		"privacyStatus",
		"license",
		"embeddable",
		"publicStatsViewable",
		"selfDeclaredMadeForKids",
		"containsSyntheticMedia",
		"publishAt",
	]);
	const processing = text(row(video.processingDetails ?? {}).processingStatus);
	const urls = thumbnails(s.thumbnails);
	const view = {
		title: text(s.title),
		description: text(s.description),
		category_id: text(s.categoryId),
		tags: Array.isArray(s.tags)
			? s.tags.filter((v): v is string => typeof v === "string")
			: [],
		privacy: text(t.privacyStatus),
		publish_at: text(t.publishAt),
		processing_status: processing,
		thumbnail_url: urls[0] ?? null,
	};
	return { snippet, status, view, urls, etag: text(video.etag) };
}

function commentView(item: Row, replies = 0) {
	const s = row(item.snippet);
	return {
		id: idOf(item),
		text: text(s.textOriginal) ?? text(s.textDisplay),
		author: text(s.authorDisplayName),
		like_count: typeof s.likeCount === "number" ? s.likeCount : null,
		reply_count: replies,
		status: text(s.moderationStatus),
		parent_id: text(s.parentId),
	};
}

async function listComments(
	call: Request,
	a: Extract<YouTubeAction, { action: "comments_list" }>,
) {
	const result = await call(a.parent_id ? "comments" : "commentThreads", {
		part: "snippet",
		textFormat: "plainText",
		maxResults: "50",
		...(a.parent_id
			? { parentId: a.parent_id }
			: {
					videoId: a.video_id,
					...truthy({ moderationStatus: a.status }),
				}),
		...truthy({ pageToken: a.page_token }),
	});
	const comments = items(result).map((i) => {
		const s = row(i.snippet);
		if (a.parent_id) {
			if (s.parentId !== a.parent_id) badAnswer();
			return commentView(i);
		}
		if (s.videoId !== a.video_id) badAnswer();
		return commentView(
			row(s.topLevelComment),
			typeof s.totalReplyCount === "number" ? s.totalReplyCount : 0,
		);
	});
	return { comments, next_page_token: text(result.nextPageToken) };
}

async function addCaption(
	call: Request,
	a: Extract<YouTubeAction, { action: "caption_add" }>,
) {
	const boundary = randomUUID();
	const snippet = {
		videoId: a.video_id,
		language: a.language,
		name: a.name ?? "",
	};
	const body = [
		`--${boundary}`,
		"Content-Type: application/json; charset=UTF-8",
		"",
		JSON.stringify({ snippet }),
		`--${boundary}`,
		"Content-Type: application/octet-stream",
		"",
		a.text,
		`--${boundary}--`,
		"",
	].join("\r\n");
	const inserted = await call(
		"captions",
		{ part: "snippet", uploadType: "multipart" },
		{
			method: "POST",
			upload: true,
			contentType: `multipart/related; boundary=${boundary}`,
			body,
		},
	);
	const id = idOf(inserted);
	const fresh = await call("captions", {
		part: "snippet",
		videoId: a.video_id,
		id,
	});
	const track = row(items(fresh).find((c) => c.id === id)?.snippet);
	if (
		track.videoId !== a.video_id ||
		track.language !== a.language ||
		(track.name ?? "") !== snippet.name
	)
		badAnswer();
	return { caption_id: id, status: text(track.status) };
}

export async function manageVideo(
	channelId: string,
	input: YouTubeAction,
	scopes: readonly string[] | undefined,
	now: () => number,
	request: Request,
): Promise<Record<string, Json>> {
	const a = parseYouTubeAction(input, now());
	const { action, video_id } = a;
	const base = { action, video_id };
	const readOnly =
		action === "video_get" ||
		(action === "comments_list" && a.status !== "heldForReview");
	const required =
		action === "thumbnail_set" ? YOUTUBE_UPLOAD_SCOPE : YOUTUBE_MANAGE_SCOPE;
	if (!readOnly && !scopes?.includes(required))
		throw new PublishError(
			"scope_missing",
			required === YOUTUBE_MANAGE_SCOPE
				? "Reconnect YouTube and allow managing videos and comments"
				: "Reconnect YouTube and allow uploads",
		);

	let sent = false;
	const call: Request = async (resource, params, write) => {
		const result = await request(resource, params, write);
		if (write) sent = true;
		return result;
	};
	const video = async () => {
		const result = await call("videos", {
			part: "snippet,status,processingDetails",
			id: video_id,
		});
		const item = items(result).find((v) => v.id === video_id);
		if (!item || !channelId || row(item.snippet).channelId !== channelId)
			throw refused("YouTube did not find this video on the selected channel");
		return videoParts(item);
	};
	const comment = async (id: string) => {
		const result = await call("comments", {
			part: "snippet",
			id,
			textFormat: "plainText",
		});
		const item = items(result).find((c) => c.id === id);
		if (!item || row(item.snippet).videoId !== video_id)
			throw refused("YouTube did not find this comment on the selected video");
		return commentView(item);
	};
	const current = await video();
	try {
		if (
			"parent_id" in a &&
			a.parent_id &&
			(await comment(a.parent_id)).parent_id
		)
			throw refused("Choose a top-level comment");
		switch (a.action) {
			case "video_get":
				return { ...base, ...current.view };
			case "comments_list":
				return { ...base, ...(await listComments(call, a)) };
			case "comment_add": {
				const reply = a.parent_id;
				const content = reply
					? { parentId: reply, textOriginal: a.text }
					: {
							videoId: video_id,
							topLevelComment: { snippet: { textOriginal: a.text } },
						};
				const posted = await call(
					reply ? "comments" : "commentThreads",
					{ part: "snippet" },
					json({ snippet: content }),
				);
				const id = idOf(
					reply ? posted : row(row(posted.snippet).topLevelComment),
				);
				const fresh = await comment(id);
				if (fresh.parent_id !== (reply ?? null)) badAnswer();
				return { ...base, comment_id: id, status: fresh.status };
			}
			case "comment_moderate": {
				const done = { ...base, comment_id: a.comment_id, status: a.status };
				if ((await comment(a.comment_id)).status === a.status)
					return { ...done, unchanged: true };
				await call(
					"comments/setModerationStatus",
					{ id: a.comment_id, moderationStatus: a.status },
					{ method: "POST" },
				);
				// The 204 response has no resource. Even a missing rejected comment
				// cannot prove the requested state. Never repeat this write.
				if ((await comment(a.comment_id)).status !== a.status) badAnswer();
				return done;
			}
			case "caption_add":
				return { ...base, ...(await addCaption(call, a)) };
			case "thumbnail_set": {
				if (current.view.processing_status !== "succeeded")
					throw new PublishError(
						"refused",
						"Wait until YouTube finishes processing the video before setting its thumbnail",
					);
				const image = thumbnailImage(a.image_base64);
				const response = await call(
					"thumbnails/set",
					{ videoId: video_id, uploadType: "media" },
					{ method: "POST", upload: true, ...image },
				);
				const uploaded = items(response).flatMap(thumbnails);
				const fresh = await video();
				if (!uploaded.some((url) => fresh.urls.includes(url))) badAnswer();
				return { ...base, ...fresh.view };
			}
			case "metadata_update":
			case "schedule_set":
			case "schedule_cancel": {
				const { snippet, status, etag } = current;
				const updateSnippet = a.action === "metadata_update";
				if (updateSnippet) {
					snippet.title = a.title ?? snippet.title;
					snippet.categoryId = a.category_id ?? snippet.categoryId;
					snippet.description = a.description ?? snippet.description;
					snippet.tags = a.tags ?? snippet.tags;
					if (!text(snippet.title) || !text(snippet.categoryId)) badAnswer();
				} else {
					if (status.privacyStatus !== "private")
						throw refused("Only a private video can be scheduled");
					if (a.action === "schedule_cancel" && !status.publishAt)
						throw refused("This video has no scheduled release");
					// A past publishAt can immediately make the video public. Check again after the lookup.
					if (a.action === "schedule_set" && Date.parse(a.publish_at) <= now())
						throw refused("The scheduled release time has passed");
					status.publishAt =
						a.action === "schedule_set" ? a.publish_at : undefined;
				}
				const part = updateSnippet ? "snippet" : "status";
				const target = updateSnippet ? snippet : status;
				await call(
					"videos",
					{ part },
					{
						...json({ id: video_id, [part]: target }),
						method: "PUT",
						etag: etag ?? undefined,
					},
				);
				const fresh = await video();
				for (const [key, value] of Object.entries(target)) {
					const actual = (fresh[part] as Row)[key];
					if (
						key === "publishAt" &&
						value &&
						actual &&
						Date.parse(String(value)) === Date.parse(String(actual))
					)
						continue;
					if (
						key === "tags" &&
						Array.isArray(value) &&
						!value.length &&
						actual === undefined
					)
						continue;
					if (canonicalJson(value) !== canonicalJson(actual)) badAnswer();
				}
				return { ...base, ...fresh.view };
			}
		}
	} catch (error) {
		// Failed confirmation does not mean the write failed. Retrying a comment would duplicate it.
		if (sent) throw unknownWrite(error);
		throw error;
	}
}
