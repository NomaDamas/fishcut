// What Google's refusals mean for a person, from its own documentation (read 2026-12-16):
//   YouTube: https://developers.google.com/youtube/v3/docs/errors (videos.insert and the general errors)
//   Drive:   https://developers.google.com/workspace/drive/api/guides/handle-errors
//   OAuth:   https://developers.google.com/identity/protocols/oauth2/native-app and RFC 6749 section 5.2 (`error`)
// A reason that is not here has no sentence: the error names it as it came and says that its meaning is not documented here.
import { afterFix, later, type Meaning, type ServiceFacts } from "./failure.ts";
import { sentValues, serviceFacts } from "./http.ts";

/**
 * The reasons Google's error answer gives (`error.errors[].reason`, and `error.details[].reason` of the newer shape): a
 * 403 can be a quota or a rate limit as well as a missing permission, and only the reason tells them apart.
 */
export function refusalReasons(body: Record<string, unknown>): string[] {
	const error = body.error as
		| { errors?: unknown; details?: unknown }
		| undefined;
	return [error?.errors, error?.details].flatMap((list) =>
		Array.isArray(list)
			? list.flatMap((e) => {
					const reason = (e as { reason?: unknown } | null)?.reason;
					return typeof reason === "string" ? [reason] : [];
				})
			: [],
	);
}

/** The facts of one answer of Google: the HTTP status and the first reason (the OAuth endpoint's is `error` itself). */
export function googleFacts(
	name: string,
	response: Pick<Response, "status" | "headers">,
	body: Record<string, unknown>,
	url: string | URL,
	init?: RequestInit,
): ServiceFacts {
	return serviceFacts(
		name,
		response,
		{
			reason:
				typeof body.error === "string" ? body.error : refusalReasons(body)[0],
		},
		sentValues(url, init),
	);
}

const MEANING: Readonly<Record<string, Meaning>> = {
	uploadLimitExceeded: later(
		"the channel reached the number of videos it may upload for now",
	),
	quotaExceeded: later(
		"the app's daily quota is used up (it starts again at midnight Pacific time)",
	),
	dailyLimitExceeded: later("the app's daily limit is used up"),
	rateLimitExceeded: later("too many requests in a short time"),
	userRateLimitExceeded: later(
		"too many requests by this account in a short time",
	),
	sharingRateLimitExceeded: later("the account shared too many files for now"),
	forbidden: afterFix("the request is not allowed for this account"),
	forbiddenPrivacySetting: afterFix(
		"the privacy setting is not valid for this video",
	),
	insufficientPermissions: afterFix(
		"the connection lacks a permission this needs; connect the channel again",
	),
	youtubeSignupRequired: afterFix("this Google account has no YouTube channel"),
	invalidTitle: afterFix("the title is empty or not valid"),
	invalidDescription: afterFix("the description is not valid"),
	invalidTags: afterFix("the tags are not valid"),
	invalidCategoryId: afterFix("the category id is not valid"),
	invalidPublishAt: afterFix("the scheduled publishing time is not valid"),
	invalidVideoMetadata: afterFix("the video's details are not valid"),
	uploadTooLarge: afterFix("the video is too large"),
	storageQuotaExceeded: afterFix("the Google Drive is full"),
	domainPolicy: afterFix("the Google Workspace domain does not allow this app"),
	numChildrenInNonRootLimitExceeded: afterFix(
		"the folder holds as many files as Google Drive allows",
	),
	invalid_grant: afterFix("the connection ended (revoked or expired)"),
	invalid_client: afterFix("the app client's id or secret is wrong"),
};

/** What a reason of Google means, or undefined when its documentation does not say (and the reason stands alone). */
export const googleMeaning = (reason: string | undefined) =>
	reason && Object.hasOwn(MEANING, reason) ? MEANING[reason] : undefined;
