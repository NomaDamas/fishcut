// Shared by the review, the scheduler and the last check before a Direct Post (#1884).
import { PublishError } from "./types.ts";

export const TIKTOK_PRIVACY = [
	"PUBLIC_TO_EVERYONE",
	"MUTUAL_FOLLOW_FRIENDS",
	"FOLLOWER_OF_CREATOR",
	"SELF_ONLY",
] as const;
export type TikTokPrivacy = (typeof TIKTOK_PRIVACY)[number];
const isPrivacy = (value: unknown): value is TikTokPrivacy =>
	(TIKTOK_PRIVACY as readonly unknown[]).includes(value);

export interface DirectPostSettings {
	/** No default: the person picks one of the levels the account allows. */
	readonly privacyLevel: TikTokPrivacy;
	readonly allowComment: boolean;
	readonly allowDuet: boolean;
	readonly allowStitch: boolean;
	readonly isAiGenerated?: boolean;
	readonly videoCoverTimestampMs?: number;
	readonly brandContentToggle?: boolean;
	readonly brandOrganicToggle?: boolean;
	/** Older reviews omit this. Posting always requires explicit consent to this post's policies. */
	readonly consent?: boolean;
}
export type TikTokPostOptions =
	| { readonly mode: "inbox" }
	| { readonly mode: "direct"; readonly settings: DirectPostSettings };

export interface TikTokCreatorInfo {
	readonly nickname: string;
	readonly privacyLevelOptions: readonly TikTokPrivacy[];
	readonly maxVideoPostDurationSec: number;
	readonly commentDisabled: boolean;
	readonly duetDisabled: boolean;
	readonly stitchDisabled: boolean;
}

/** Discard unknown levels. Missing interaction flags must never give permission to enable them. */
export function parseTikTokCreatorInfo(
	d: Record<string, unknown>,
): TikTokCreatorInfo {
	const levels = Array.isArray(d.privacy_level_options)
		? d.privacy_level_options.filter(isPrivacy)
		: [];
	const nickname =
		typeof d.creator_nickname === "string"
			? d.creator_nickname.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim()
			: "";
	const max = d.max_video_post_duration_sec;
	if (
		!nickname ||
		!levels.length ||
		typeof max !== "number" ||
		!Number.isSafeInteger(max) ||
		max <= 0 ||
		typeof d.comment_disabled !== "boolean" ||
		typeof d.duet_disabled !== "boolean" ||
		typeof d.stitch_disabled !== "boolean"
	)
		throw new PublishError(
			"bad_answer",
			"TikTok creator info: the answer was incomplete",
		);
	return {
		nickname,
		privacyLevelOptions: levels,
		maxVideoPostDurationSec: max,
		commentDisabled: d.comment_disabled,
		duetDisabled: d.duet_disabled,
		stitchDisabled: d.stitch_disabled,
	};
}

/** Only the video transfer goes to an inbox. Do not silently drop settings meant for a Direct Post. */
export const TIKTOK_DIRECT_PARAMS = [
	"tiktok_privacy",
	"allow_comment",
	"allow_duet",
	"allow_stitch",
	"video_cover_timestamp_ms",
	"brand_content_toggle",
	"brand_organic_toggle",
	"tiktok_consent",
] as const;

const bad = (message: string) => new PublishError("bad_params", message);

export function parseTikTokOptions(
	params: Readonly<Record<string, unknown>>,
): TikTokPostOptions {
	const mode = params.tiktok_mode;
	if (mode === undefined || mode === "inbox") {
		const extra = TIKTOK_DIRECT_PARAMS.find((k) => params[k] !== undefined);
		if (extra) throw bad(`params.${extra} requires tiktok_mode direct`);
		return { mode: "inbox" };
	}
	if (mode !== "direct")
		throw bad("params.tiktok_mode must be inbox or direct");
	const flag = (key: string) => {
		const value = params[key];
		if (value !== undefined && typeof value !== "boolean")
			throw bad(`params.${key} must be true or false`);
		return value === true;
	};
	const level = params.tiktok_privacy;
	if (!isPrivacy(level))
		throw bad(
			`a Direct Post needs params.tiktok_privacy, one of ${TIKTOK_PRIVACY.join(", ")} (no default)`,
		);
	const cover = params.video_cover_timestamp_ms;
	if (cover !== undefined && typeof cover !== "number")
		throw bad("params.video_cover_timestamp_ms must be a number");
	const options: TikTokPostOptions = {
		mode,
		settings: {
			privacyLevel: level,
			allowComment: flag("allow_comment"),
			allowDuet: flag("allow_duet"),
			allowStitch: flag("allow_stitch"),
			brandContentToggle: flag("brand_content_toggle"),
			brandOrganicToggle: flag("brand_organic_toggle"),
			consent: flag("tiktok_consent"),
			...(cover === undefined ? {} : { videoCoverTimestampMs: cover }),
		},
	};
	const problems = tikTokProblems(options);
	if (problems.length) throw bad(problems.join("; "));
	return options;
}

/** TikTok requires the Music Usage Confirmation on every post and its Branded Content Policy for paid partnerships. */
const policy = (branded: boolean | undefined) =>
	branded
		? "TikTok's Branded Content Policy and Music Usage Confirmation"
		: "TikTok's Music Usage Confirmation";

export function tikTokProblems(
	options: TikTokPostOptions,
	durationSeconds?: number,
	creator?: TikTokCreatorInfo,
): string[] {
	if (options.mode === "inbox") return [];
	const s = options.settings;
	const problems: string[] = [];
	if (!isPrivacy(s.privacyLevel))
		problems.push("a Direct Post needs a privacy level the person picked");
	if (s.consent !== true)
		problems.push(
			`a Direct Post needs the person's agreement to ${policy(s.brandContentToggle)} (tiktok_consent)`,
		);
	if (
		s.brandContentToggle &&
		s.privacyLevel !== "PUBLIC_TO_EVERYONE" &&
		s.privacyLevel !== "MUTUAL_FOLLOW_FRIENDS"
	)
		problems.push(
			"TikTok branded content can be shared only with everyone or mutual friends",
		);
	const cover = s.videoCoverTimestampMs;
	if (cover !== undefined) {
		if (!Number.isInteger(cover) || cover < 0 || cover > 2_147_483_647)
			problems.push("video_cover_timestamp_ms must be a nonnegative int32");
		else if (durationSeconds !== undefined && cover >= durationSeconds * 1000)
			problems.push(
				"video_cover_timestamp_ms must identify a frame before the video ends",
			);
	}
	if (creator) {
		if (!creator.privacyLevelOptions.includes(s.privacyLevel))
			problems.push(
				"TikTok no longer allows this privacy level for this account",
			);
		if (s.allowComment && creator.commentDisabled)
			problems.push("TikTok comments are disabled for this account");
		if (s.allowDuet && creator.duetDisabled)
			problems.push("TikTok Duet is disabled for this account");
		if (s.allowStitch && creator.stitchDisabled)
			problems.push("TikTok Stitch is disabled for this account");
		if (
			durationSeconds === undefined ||
			!Number.isFinite(durationSeconds) ||
			durationSeconds <= 0
		)
			problems.push(
				"TikTok Direct Post needs a measured video duration. Check ffprobe and review the file again.",
			);
		else if (durationSeconds > creator.maxVideoPostDurationSec)
			problems.push(
				`this TikTok account allows videos up to ${creator.maxVideoPostDurationSec} seconds`,
			);
	}
	return problems;
}

export function tikTokReviewLines(
	options: TikTokPostOptions,
	creator?: TikTokCreatorInfo,
): string[] {
	if (options.mode === "inbox") return [];
	const s = options.settings;
	return [
		...(creator
			? [
					`TikTok creator: ${creator.nickname} (up to ${creator.maxVideoPostDurationSec} s)`,
				]
			: []),
		`TikTok cover: ${s.videoCoverTimestampMs === undefined ? "first frame" : `${s.videoCoverTimestampMs} ms`}`,
		`TikTok promotional content: ${s.brandOrganicToggle ? "yes" : "no"}, paid partnership: ${s.brandContentToggle ? "yes" : "no"}`,
		`Agreed to ${policy(s.brandContentToggle)}: ${s.consent ? "yes" : "no"}`,
	];
}
