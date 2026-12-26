// These are the exact Graph field names used in CLI params, the approval hash and the
// form fields of both reel upload paths. No defaults are added to older approvals.
import { INSTAGRAM_USERNAME } from "../discovery/follow.ts";
import { defined } from "../kernel/index.ts";
import { COMMENT_MAX_CHARS, INSTAGRAM_ID } from "./instagram-graph.ts";
import { PublishError } from "./types.ts";

export type InstagramReelOptions = {
	readonly trial_params?: {
		readonly graduation_strategy: "MANUAL" | "SS_PERFORMANCE";
	};
	readonly cover_url?: string;
	readonly thumb_offset?: number;
	readonly collaborators?: readonly string[];
	readonly share_to_feed?: boolean;
	readonly audio_configuration?: {
		readonly audio_id: string;
		readonly audio_volume?: number;
		readonly video_volume?: number;
	};
};

export const INSTAGRAM_REEL_KEYS = [
	"trial_params",
	"cover_url",
	"thumb_offset",
	"collaborators",
	"share_to_feed",
	"audio_configuration",
] as const satisfies readonly (keyof InstagramReelOptions)[];

export type InstagramAudioQuery = {
	readonly audio_type: "music" | "original_sound";
	readonly search_query?: string;
};
export type InstagramAudio = {
	readonly audio_id: string;
	readonly audio_type: InstagramAudioQuery["audio_type"];
	readonly title: string;
	readonly display_artist?: string;
	readonly ig_username?: string;
	readonly duration_in_ms?: number;
	readonly on_platform_audio_preview_link?: string;
};
export type InstagramCommentAction = {
	readonly media_id: string;
	readonly comment_id: string;
	readonly action: "reply" | "hide" | "unhide" | "delete";
	readonly message?: string;
};

function invalid(reason: string): never {
	throw new PublishError("bad_params", `Instagram: ${reason}`);
}

function checkedObject(
	value: unknown,
	keys: readonly string[],
	name: string,
): Record<string, unknown> {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		Object.keys(value).some((k) => !keys.includes(k))
	)
		return invalid(`${name} must be an object with only ${keys.join(", ")}`);
	return value as Record<string, unknown>;
}

function id(value: unknown, name: string): string {
	if (typeof value !== "string" || !INSTAGRAM_ID.test(value))
		return invalid(`${name} must be a numeric ID string`);
	return value;
}

function volume(value: unknown): number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 1 ||
		value > 100
	)
		return invalid(
			"audio_volume and video_volume must be integers from 1 to 100",
		);
	return value;
}

function cover(value: unknown): string {
	// Meta fetches the image. It will also be printed in the review and stored in a
	// schedule, so do not accept credentials or signed query strings.
	if (
		typeof value === "string" &&
		/^[\x21-\x7e]+$/.test(value) &&
		URL.canParse(value)
	) {
		const url = new URL(value);
		if (
			url.protocol === "https:" &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash &&
			!url.port &&
			url.hostname.includes(".") &&
			!/(\.localhost|\.local|\.internal|\.\d+)\.?$/.test(url.hostname)
		)
			return url.href;
	}
	return invalid(
		"cover_url must be a public HTTPS image URL without credentials, query or fragment",
	);
}

function usernames(value: unknown): string[] {
	if (
		!Array.isArray(value) ||
		value.length < 1 ||
		value.length > 3 ||
		value.some(
			(s) =>
				typeof s !== "string" ||
				!INSTAGRAM_USERNAME.test(s) ||
				/(^\.|\.$|\.\.)/.test(s),
		)
	)
		return invalid(
			"collaborators must be one to three Instagram usernames without @",
		);
	if (new Set(value.map((s) => s.toLowerCase())).size !== value.length)
		return invalid("collaborators must be distinct");
	return [...value];
}

function trial(value: unknown): InstagramReelOptions["trial_params"] {
	const { graduation_strategy } = checkedObject(
		value,
		["graduation_strategy"],
		"trial_params",
	);
	if (
		graduation_strategy !== "MANUAL" &&
		graduation_strategy !== "SS_PERFORMANCE"
	)
		return invalid(
			"trial_params.graduation_strategy must be MANUAL or SS_PERFORMANCE",
		);
	return { graduation_strategy };
}

function audio(value: unknown): InstagramReelOptions["audio_configuration"] {
	const { audio_id, audio_volume, video_volume } = checkedObject(
		value,
		["audio_id", "audio_volume", "video_volume"],
		"audio_configuration",
	);
	return {
		audio_id: id(audio_id, "audio_id"),
		...defined({
			audio_volume: given(audio_volume, volume),
			video_volume: given(video_volume, volume),
		}),
	};
}

const given = <T>(value: unknown, read: (value: unknown) => T) =>
	value === undefined ? undefined : read(value);

/** Extract only Instagram fields from the shared publish params. Refuse a misspelled trial flag before a public upload. */
export function parseInstagramOptions(
	params: Record<string, unknown>,
): InstagramReelOptions | undefined {
	if (
		Object.keys(params).some(
			(k) => k !== "trial_params" && /trial|graduation_strategy/i.test(k),
		)
	)
		return invalid(
			"use trial_params with graduation_strategy for a trial reel",
		);
	const {
		trial_params,
		cover_url,
		thumb_offset,
		collaborators,
		share_to_feed,
		audio_configuration,
	} = params;
	if (cover_url !== undefined && thumb_offset !== undefined)
		return invalid("choose cover_url or thumb_offset");
	if (
		thumb_offset !== undefined &&
		(typeof thumb_offset !== "number" ||
			!Number.isSafeInteger(thumb_offset) ||
			thumb_offset < 0)
	)
		return invalid(
			"thumb_offset must be a nonnegative integer in milliseconds",
		);
	if (share_to_feed !== undefined && typeof share_to_feed !== "boolean")
		return invalid("share_to_feed must be true or false");

	// the trial flag and the audio are checked before the cover and the names
	const checkedTrial = given(trial_params, trial);
	const checkedAudio = given(audio_configuration, audio);
	const options: InstagramReelOptions = defined({
		trial_params: checkedTrial,
		cover_url: given(cover_url, cover),
		thumb_offset,
		collaborators: given(collaborators, usernames),
		share_to_feed,
		audio_configuration: checkedAudio,
	});
	return Object.keys(options).length ? options : undefined;
}

export function instagramReelFields(
	options?: InstagramReelOptions,
): Record<string, string> {
	const fields: Record<string, string> = {};
	if (!options) return fields;
	for (const key of INSTAGRAM_REEL_KEYS) {
		const v = options[key];
		if (v !== undefined)
			fields[key] = typeof v === "string" ? v : JSON.stringify(v);
	}
	return fields;
}

export function instagramReviewLines(options?: InstagramReelOptions): string[] {
	const lines = Object.entries(instagramReelFields(options)).map(
		([key, value]) => `Instagram ${key}: ${value}`,
	);
	if (options?.trial_params)
		lines.push(
			options.trial_params.graduation_strategy === "MANUAL"
				? "Trial reel: shown to non-followers first. Share with followers manually in Instagram."
				: "Trial reel: Instagram can automatically share with followers based on performance.",
		);
	if (options?.audio_configuration)
		lines.push(
			"Instagram adds the selected audio at publication. Unspecified volumes default to 100.",
		);
	return lines;
}

export function parseInstagramAudioQuery(value: unknown): InstagramAudioQuery {
	const { audio_type, search_query } = checkedObject(
		value,
		["audio_type", "search_query"],
		"audio query",
	);
	if (audio_type !== "music" && audio_type !== "original_sound")
		return invalid("audio_type must be music or original_sound");
	if (search_query === undefined) return { audio_type };
	if (
		typeof search_query !== "string" ||
		!search_query.trim() ||
		search_query.length > 500 ||
		/[\r\n]/.test(search_query)
	)
		return invalid(
			"search_query must be one line of text up to 500 characters",
		);
	return { audio_type, search_query: search_query.trim() };
}

export function parseInstagramCommentAction(
	value: unknown,
): InstagramCommentAction {
	const input = checkedObject(
		value,
		["media_id", "comment_id", "action", "message"],
		"comment action",
	);
	const media_id = id(input.media_id, "media_id");
	const comment_id = id(input.comment_id, "comment_id");
	const { action, message } = input;
	if (action === "reply") {
		if (
			typeof message !== "string" ||
			!message.trim() ||
			[...message].length > COMMENT_MAX_CHARS ||
			message.includes("\0")
		)
			return invalid(
				`a reply needs message text up to ${COMMENT_MAX_CHARS} characters`,
			);
		return { media_id, comment_id, action, message };
	}
	if (action !== "hide" && action !== "unhide" && action !== "delete")
		return invalid("comment action must be reply, hide, unhide or delete");
	if (message !== undefined) return invalid("message applies only to a reply");
	return { media_id, comment_id, action };
}
