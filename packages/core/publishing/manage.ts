// A change to an existing post has its own single-use review. Keep only a digest in
// memory, never the image, captions, comment or access token. A restart invalidates it.
import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, type Json } from "../kernel/index.ts";
import { INSTAGRAM_ID } from "./instagram-graph.ts";
import {
	type InstagramAudioQuery,
	type InstagramCommentAction,
	parseInstagramAudioQuery,
	parseInstagramCommentAction,
} from "./instagram-options.ts";
import { POST_REVIEW_MINUTES } from "./manage-limits.ts";
import { type Channel, PublishError } from "./types.ts";
import { parseYouTubeAction, type YouTubeAction } from "./youtube-action.ts";

type Action =
	| { platform: "youtube"; params: YouTubeAction }
	| {
			platform: "instagram";
			params:
				| InstagramCommentAction
				| { action: "comments_list"; media_id: string }
				| { action: "audio_search"; query: InstagramAudioQuery };
	  }
	| { platform: "tiktok"; params: { action: "creator_info" } };

const sha256 = (data: string | Uint8Array) =>
	createHash("sha256").update(data).digest("hex");
const bad = (s: string): never => {
	throw new PublishError("bad_params", s);
};
export function parsePostAction(
	channel: Channel,
	value: unknown,
	read: boolean,
	now: number,
): Action {
	if (!value || typeof value !== "object" || Array.isArray(value))
		return bad("params must be an action object");
	const { action, ...rest } = value as Record<string, unknown>;
	if (
		typeof action !== "string" ||
		read !==
			["video_get", "comments_list", "creator_info", "audio_search"].includes(
				action,
			)
	)
		return bad("Choose a read action for get, or a change for review/apply");
	const platform = channel.platform;
	if (platform === "youtube")
		return { platform, params: parseYouTubeAction(value, now) };
	if (platform === "instagram") {
		if (action === "audio_search")
			return {
				platform,
				params: { action, query: parseInstagramAudioQuery(rest) },
			};
		if (action === "comments_list") {
			if (
				Object.keys(rest).length !== 1 ||
				typeof rest.media_id !== "string" ||
				!INSTAGRAM_ID.test(rest.media_id)
			)
				return bad("comments_list needs an Instagram media_id");
			return { platform, params: { action, media_id: rest.media_id } };
		}
		return { platform, params: parseInstagramCommentAction(value) };
	}
	if (action === "creator_info" && Object.keys(rest).length === 0)
		return { platform, params: { action } };
	return bad("TikTok only supports reading creator_info here");
}

function signature(channel: Channel, action: Action) {
	const target = {
		channel: channel.id,
		account: channel.account?.id ?? null,
		connected: channel.connectedAt ?? null,
		...action,
	};
	return sha256(canonicalJson(target as unknown as Json));
}

export class PostReviews {
	readonly #reviews = new Map<string, { signature: string; until: number }>();
	prepare(channel: Channel, action: Action, now: number) {
		const digest = signature(channel, action);
		const hash = sha256(randomUUID() + digest);
		const lines = [
			`channel: ${JSON.stringify(channel.name)} (${channel.platform}, ${channel.id})`,
			`account: ${channel.account?.id ?? "-"}`,
		];
		for (const [k, v] of Object.entries(action.params)) {
			if (k === "image_base64" && typeof v === "string") {
				const bytes = Buffer.from(v, "base64");
				lines.push(`thumbnail: ${bytes.length} bytes, sha256 ${sha256(bytes)}`);
			} else lines.push(`${k}: ${JSON.stringify(v)}`);
		}
		const op = action.params;
		if (op.action === "delete")
			lines.push("Permanently delete the selected Instagram comment.");
		if (op.action === "comment_moderate" && op.status === "rejected")
			lines.push("Permanently reject this comment and hide its replies.");
		for (const [k, v] of this.#reviews)
			if (v.until <= now) this.#reviews.delete(k);
		if (this.#reviews.size >= 100)
			throw new PublishError(
				"busy",
				"Too many unexpired post reviews. Try again later.",
			);
		const until = now + POST_REVIEW_MINUTES * 60_000;
		this.#reviews.set(hash, { signature: digest, until });
		return { hash, lines, expires_at: new Date(until).toISOString() };
	}
	consume(channel: Channel, action: Action, approval: unknown, now: number) {
		if (typeof approval !== "string" || !approval)
			throw new PublishError(
				"approval_required",
				"Review the change and supply its approval hash",
			);
		const review = this.#reviews.get(approval);
		if (
			!review ||
			review.until <= now ||
			review.signature !== signature(channel, action)
		)
			throw new PublishError(
				"approval_mismatch",
				"The change, channel or approval changed, expired or was already used. Check the service before reviewing again.",
			);
		this.#reviews.delete(approval);
	}
}
