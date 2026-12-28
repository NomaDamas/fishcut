// Operations on an existing upload. Parse the same, closed set of fields for the approval and for the actual request.
import { imageExtension } from "../providers/image/signature.ts";
import {
	POST_FILE_BYTES as MEDIA_LIMIT,
	POST_FILE_MIB,
} from "./manage-limits.ts";
import { youtubePublishAt } from "./schedule.ts";
import { PublishError } from "./types.ts";

export const YOUTUBE_MANAGE_SCOPE =
	"https://www.googleapis.com/auth/youtube.force-ssl";
export const YOUTUBE_UPLOAD_SCOPE =
	"https://www.googleapis.com/auth/youtube.upload";

export type YouTubeAction = { video_id: string } & (
	| { action: "video_get" | "schedule_cancel" }
	| { action: "schedule_set"; publish_at: string }
	| {
			action: "metadata_update";
			title?: string;
			description?: string;
			tags?: string[];
			category_id?: string;
	  }
	| { action: "thumbnail_set"; image_base64: string }
	| { action: "caption_add"; language: string; name?: string; text: string }
	| {
			action: "comments_list";
			page_token?: string;
			status?: "published" | "heldForReview";
			parent_id?: string;
	  }
	| { action: "comment_add"; text: string; parent_id?: string }
	| {
			action: "comment_moderate";
			comment_id: string;
			status: "heldForReview" | "published" | "rejected";
	  }
);

function invalid(why: string): never {
	throw new PublishError("bad_params", `YouTube: ${why}`);
}

export function thumbnailImage(value: unknown) {
	if (
		typeof value !== "string" ||
		value.length > Math.ceil(MEDIA_LIMIT / 3) * 4
	)
		invalid(`image_base64 needs a JPEG or PNG up to ${POST_FILE_MIB} MiB`);
	const body = Buffer.from(value, "base64");
	if (
		body.length < 4 ||
		body.length > MEDIA_LIMIT ||
		body.toString("base64") !== value
	)
		invalid("invalid thumbnail size or base64");
	const kind = imageExtension(body);
	if (kind !== ".jpg" && kind !== ".png")
		invalid("expected a JPEG or PNG thumbnail");
	return { body, contentType: kind === ".jpg" ? "image/jpeg" : "image/png" };
}

export function parseYouTubeAction(
	value: unknown,
	now = Date.now(),
): YouTubeAction {
	if (!value || typeof value !== "object" || Array.isArray(value))
		invalid("expected an action object");
	const p = value as Record<string, unknown>;
	function fields(...allowed: string[]) {
		if (
			Object.keys(p).some(
				(k) => k !== "action" && k !== "video_id" && !allowed.includes(k),
			)
		)
			invalid("unexpected action field");
	}
	/** Refuses a text field that is given and is not what `ok` asks. */
	function given(
		value: unknown,
		ok: (text: string) => boolean,
		why: string,
	): void {
		if (value !== undefined && (typeof value !== "string" || !ok(value)))
			invalid(why);
	}
	const { action, video_id, text, status, parent_id } = p;
	if (typeof video_id !== "string" || !/^[\w-]{5,64}$/.test(video_id))
		invalid("invalid video_id");
	// A comma in an id would widen a moderation action to several comments.
	const isCommentId = (v: string) => /^[\w.-]{1,256}$/.test(v);
	given(parent_id, isCommentId, "invalid parent_id");
	switch (action) {
		case "video_get":
		case "schedule_cancel":
			fields();
			break;
		case "schedule_set":
			fields("publish_at");
			return {
				action,
				video_id,
				publish_at: youtubePublishAt(p.publish_at, now),
			};
		case "metadata_update": {
			fields("title", "description", "tags", "category_id");
			const { title, description, tags, category_id } = p;
			if ([title, description, tags, category_id].every((x) => x === undefined))
				invalid("no metadata to update");
			given(
				title,
				(t) => !!t.trim() && [...t].length <= 100 && !/[<>]/.test(t),
				"invalid title",
			);
			given(
				description,
				(t) => Buffer.byteLength(t) <= 5000 && !/[<>]/.test(t),
				"invalid description",
			);
			if (
				tags !== undefined &&
				(!Array.isArray(tags) ||
					tags.length > 500 ||
					tags.some(
						(t) => typeof t !== "string" || !t.trim() || /[<>]/.test(t),
					) ||
					tags.join(",").length > 500)
			)
				invalid("invalid tags");
			given(category_id, (t) => /^\d{1,10}$/.test(t), "invalid category_id");
			break;
		}
		case "thumbnail_set":
			fields("image_base64");
			thumbnailImage(p.image_base64);
			break;
		case "caption_add":
			fields("language", "name", "text");
			if (
				typeof p.language !== "string" ||
				!/^[a-z]{2,3}(-[a-z0-9]{1,8}){0,5}$/i.test(p.language)
			)
				invalid("invalid caption language");
			given(p.name, (t) => Buffer.byteLength(t) <= 150, "invalid caption name");
			if (
				typeof text !== "string" ||
				Buffer.byteLength(text) > MEDIA_LIMIT ||
				!/^(?:\d{2,}:)?\d{2}:\d{2}[,.]\d{3}[ \t]+-->[ \t]+(?:\d{2,}:)?\d{2}:\d{2}[,.]\d{3}/m.test(
					text,
				)
			)
				invalid(
					`expected timed SRT or WebVTT captions up to ${POST_FILE_MIB} MiB`,
				);
			break;
		case "comments_list":
			fields("page_token", "parent_id", "status");
			given(p.page_token, (t) => !!t && t.length <= 2048, "invalid page_token");
			if (
				status !== undefined &&
				(parent_id !== undefined ||
					(status !== "published" && status !== "heldForReview"))
			)
				invalid(
					"select published or heldForReview for top-level comments only",
				);
			break;
		case "comment_add":
			fields("text", "parent_id");
			if (typeof text !== "string" || !text.trim() || [...text].length > 10000)
				invalid("expected 1 to 10000 characters of comment text");
			break;
		case "comment_moderate":
			fields("comment_id", "status");
			given(p.comment_id ?? null, isCommentId, "invalid comment_id");
			if (
				status !== "published" &&
				status !== "heldForReview" &&
				status !== "rejected"
			)
				invalid("invalid moderation status");
			break;
		default:
			invalid("unknown video action");
	}
	return structuredClone(p) as YouTubeAction;
}
