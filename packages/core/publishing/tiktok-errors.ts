// What TikTok's words mean for a person, from its own documentation (read 2026-12-16):
//   init        https://developers.tiktok.com/doc/content-posting-api-reference-direct-post and
//               https://developers.tiktok.com/doc/content-posting-api-reference-upload-video (`error.code`)
//   status      https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status (`fail_reason`)
//   every call  https://developers.tiktok.com/doc/tiktok-api-v2-error-handling (`error.code`, and `log_id` for support)
// A word that is not here has no sentence: the error names it as it came and says that its meaning is not documented here.
import { afterFix, later, type Meaning, type ServiceFacts } from "./failure.ts";
import { sentValues, serviceFacts } from "./http.ts";

export function tikTokFacts(
	response: Pick<Response, "status" | "headers">,
	body: Record<string, unknown>,
	url: string | URL,
	init?: RequestInit,
): ServiceFacts {
	// the API answers `{error: {code, message, log_id}}`, the token endpoint `{error, error_description, log_id}`
	const error = body.error as { code?: unknown; log_id?: unknown } | string;
	const object = error && typeof error === "object" ? error : undefined;
	const reason = object ? object.code : error;
	return serviceFacts(
		"TikTok",
		response,
		{
			...(reason === "ok" ? {} : { reason }),
			traceId: object?.log_id ?? body.log_id,
		},
		sentValues(url, init),
	);
}

const MEANING: Readonly<Record<string, Meaning>> = {
	// init
	spam_risk_too_many_posts: later(
		"the account reached TikTok's daily limit of posts made through apps",
	),
	spam_risk_user_banned_from_posting: afterFix(
		"TikTok does not let this account post now",
	),
	spam_risk_too_many_pending_share: afterFix(
		"the inbox already holds 5 drafts of the last 24 hours that were not posted; post or delete them in TikTok",
	),
	reached_active_user_cap: later(
		"the app reached its daily number of accounts that may post; try again the next day",
	),
	unaudited_client_can_only_post_to_private_accounts: afterFix(
		"the app is not audited by TikTok and may post only to a private account",
	),
	privacy_level_option_mismatch: afterFix(
		"the privacy level is not one this account offers",
	),
	invalid_param: afterFix("a setting is not valid"),
	invalid_params: afterFix("a setting is not valid"),
	// status: `fail_reason`
	file_format_check_failed: afterFix(
		"this type of video file is not supported",
	),
	duration_check_failed: afterFix("the video's length is not allowed"),
	frame_rate_check_failed: afterFix("the video's frame rate is not supported"),
	picture_size_check_failed: afterFix("the picture's size is not supported"),
	internal: later("a part of TikTok's server failed"),
	internal_error: later("TikTok's server failed"),
	auth_removed: afterFix(
		"the account took the app's permission away while the video was being handled; connect the channel again",
	),
	publish_cancelled: { text: "the post was canceled", retry: "now" },
	spam_risk: afterFix("TikTok's risk check refused the post"),
	spam_risk_text: afterFix("TikTok's risk check refused the post's words"),
};

/** What a word of TikTok means, or undefined when its documentation does not say (and the word stands alone). */
export const tikTokMeaning = (word: unknown) =>
	typeof word === "string" && Object.hasOwn(MEANING, word)
		? MEANING[word]
		: undefined;
