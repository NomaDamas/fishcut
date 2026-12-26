// What Meta's error numbers mean for an upload (#2223), only as Meta's own pages say it (read 2026-12-16):
//   - https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes
//     (the Instagram subcodes, each with the code Meta lists beside it)
//   - https://developers.facebook.com/docs/graph-api/guides/error-handling (the Graph codes without a subcode)
// Meta's sentences are not shown; the words here are Fishcut's. A number that is on neither page is not here and is shown
// as it is. Meta documents no limit of its own for trial reels: the pages name one limit, 100 posts in 24 hours through the
// API (https://developers.facebook.com/docs/instagram-platform/content-publishing), so a number that turns out to mean
// "too many trial reels" stays unmapped until Meta says so.
import { afterFix, later, type ServiceFacts } from "./failure.ts";
import {
	BUSINESS_DISCOVERY_RATE,
	isPermissionCode,
} from "./instagram-graph.ts";

export interface MetaMeaning {
	/** What it means, as the end of "Instagram said ...". */
	readonly text: string;
	readonly retry: "later" | "after_fix";
	/** Meta describes a failure of its own servers: it says nothing about whether the post was made. */
	readonly serverSide?: true;
}
const serverFailed = (text: string): MetaMeaning => ({
	...later(text),
	serverSide: true,
});

/** `error.error_subcode`. The comment is the `error.code` Meta's page lists with it. */
const SUBCODES: Readonly<Record<number, MetaMeaning>> = {
	// -2
	2207003: serverFailed("it took too long to download the video"),
	2207020: later("the uploaded video expired"),
	// -1
	2207001: serverFailed("Instagram's server failed"),
	2207032: serverFailed("the upload container could not be made"),
	2207053: serverFailed("the upload failed for an unknown reason"),
	// 1
	2207057: afterFix("the cover frame's time is outside the video"),
	// 4
	2207051: afterFix(
		"Meta took this for spam and restricts the action; stop sending and look at the account in the Instagram app",
	),
	// 9
	2207042: later(
		"the account reached the daily limit of posts through the API; try again the next day",
	),
	// 24
	2207006: afterFix(
		"the upload container was not found (a missing permission or an expired token)",
	),
	2207008: later(
		"the upload container does not exist or has expired (Meta calls it temporary)",
	),
	// 25
	2207050: afterFix(
		"the Instagram account is restricted by Meta; sign in to the Instagram app and complete any required action",
	),
	// 100
	2207023: afterFix("the media type is not one it knows"),
	2207040: afterFix("the caption has more than 20 @ tags"),
	// 352
	2207026: afterFix("this type of video file is not supported"),
	// 9004
	2207052: afterFix("it could not download the video from its address"),
	// 9007
	2207027: later("the video is not ready to be published"),
	// 36004
	2207010: afterFix("the caption is too long"),
};

const CODES: Readonly<Record<number, MetaMeaning>> = {
	1: serverFailed("an unknown error of Meta's API, possibly a temporary one"),
	2: serverFailed("Meta's service is temporarily down"),
	3: afterFix("the app lacks this capability"),
	190: afterFix("the access token is no longer valid; connect Instagram again"),
	368: later(
		"Meta blocks the action for now because of its policies; stop sending and look at the account in the Instagram app",
	),
	506: afterFix("the same post was just made; change it before posting again"),
};

/** Meta's documented meaning of a refusal, or undefined when its pages have none for these numbers. */
export function metaMeaning(
	facts: ServiceFacts | undefined,
): MetaMeaning | undefined {
	if (!facts) return undefined;
	// a subcode says more than its code: one that is not documented is not explained by the code beside it
	if (facts.subcode !== undefined && facts.code !== 190)
		return SUBCODES[facts.subcode];
	const code = facts.code;
	if (code === undefined) return undefined;
	if (BUSINESS_DISCOVERY_RATE.has(code))
		return later("too many API calls; wait before trying again");
	if (isPermissionCode(code))
		return afterFix(
			"the connection lacks a permission this needs; connect Instagram again",
		);
	return CODES[code];
}

/** `Meta code 9, subcode 2207042, HTTP 400, trace A6L...`, with `?` for a number Meta left out. */
export function metaNumbers(facts: ServiceFacts): string {
	return [
		`Meta code ${facts.code ?? "?"}, subcode ${facts.subcode ?? "?"}`,
		facts.httpStatus !== undefined ? `HTTP ${facts.httpStatus}` : "",
		facts.traceId ? `trace ${facts.traceId}` : "",
	]
		.filter(Boolean)
		.join(", ");
}
