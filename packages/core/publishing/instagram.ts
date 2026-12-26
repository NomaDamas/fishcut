// Instagram (Graph API, Facebook Login for Business). Two sign-ins: with the built-in app client the Fishcut auth relay
// (relay.ts) takes Meta's code on its HTTPS callback, trades it there for a checked long-lived user token and sends the
// browser back to a one-time server on 127.0.0.1 with that answer encrypted to this sign-in's key (#1121); with your own app the sign-in lands on a Facebook page with the
// token after `#` and the person pastes that address (Meta's redirect must be HTTPS, which a local server on a random port
// is not). Then the Pages
// the person manages with their linked Instagram accounts. A Page token from a long-lived user token does not expire and is
// the connection token. A reel goes up as a resumable container, is polled until FINISHED, then published once.
// Request shape from https://developers.facebook.com/docs/instagram-platform/content-publishing (2026-11); the tests run
// against a fake server; a real post waits for the person's request.
import { randomBytes } from "node:crypto";
import { INSTAGRAM_USERNAME } from "../discovery/follow.ts";
import { INSTAGRAM_HASHTAG_QUOTA } from "../discovery/index.ts";
import {
	type InstagramHashtagEdge,
	instagramHashtag,
	instagramHashtagCandidates,
} from "../discovery/instagram-hashtag.ts";
import { FIELDS_REJECTED, type FieldsResent } from "./analysis.ts";
import {
	type Endpoints,
	endpoints,
	type Fetcher,
	guardedFetch,
} from "./endpoints.ts";
import {
	atStep,
	type FailureCheck,
	factsText,
	failureOf,
	type ServiceFacts,
	type StoredFailure,
} from "./failure.ts";
import {
	answered,
	countOf,
	httpsOf,
	listOf,
	networkWord,
	numberOf,
	readAnswer,
	rejectionWords,
	sentValues,
	serviceFacts,
	sleep,
	textOf,
	totalOf,
	unanswered,
	withQuery,
	wordOf,
} from "./http.ts";
import { INSIGHT_WORD } from "./insights.ts";
import { instagramAudioResults } from "./instagram-audio.ts";
import {
	INSTAGRAM_COMMENTS_PERMISSION,
	InstagramComments,
	manageInstagramComment,
	uncertainInstagramComment,
	verifyInstagramMediaOwner,
} from "./instagram-comments.ts";
import {
	type MetaMeaning,
	metaMeaning,
	metaNumbers,
} from "./instagram-errors.ts";
import {
	BUSINESS_DISCOVERY_RATE,
	INSTAGRAM_ID as DIGITS,
	type InstagramRequest,
	isPermissionCode,
} from "./instagram-graph.ts";
import {
	type InstagramAudioQuery,
	type InstagramCommentAction,
	type InstagramReelOptions,
	instagramReelFields,
	parseInstagramAudioQuery,
	parseInstagramCommentAction,
	parseInstagramOptions,
} from "./instagram-options.ts";

export {
	BUSINESS_DISCOVERY_RATE,
	isPermissionCode,
} from "./instagram-graph.ts";

import { defined, truthy } from "../kernel/index.ts";
import {
	CORE_INSIGHT_GROUPS,
	INSTAGRAM_EXTRA_GROUPS,
	type InsightGroup,
} from "./instagram-groups.ts";
import oauth from "./oauth.json" with { type: "json" };
import type { AuthRelay } from "./relay.ts";
import {
	type GapReason,
	type MetricName,
	type Payload,
	PublishError,
} from "./types.ts";
import type { ClientOptions } from "./youtube.ts";

export const LOGIN_REDIRECT =
	"https://www.facebook.com/connect/login_success.html";
const PERMISSIONS = oauth.metaPermissions;
/** media_publish answers that mean nothing was published, whatever the container says. */
const REFUSED = new Set([2207042, 2207051, 2207050, 190]);
const NOT_READY = 2207027;
/** How often the container is asked after a publish without a clear answer, before it is taken at its word. */
const CONTAINER_LOOKS = 2;
/**
 * Container states that, by Meta's page, come before publishing: ready to be, or never finished
 * (https://developers.facebook.com/docs/instagram-platform/content-publishing, "container publishing status").
 */
const NOT_PUBLISHED = new Set(["FINISHED", "ERROR", "EXPIRED"]);
/** What a publish that went through can still report in `config_issue` and `caption_add_on_attachment_status` (the media_publish reference). */
const PARTIAL: Readonly<Record<string, string>> = {
	CAPTION_NOT_ATTACHED: "it has no caption",
	USER_TAGGING_FAILURE: "the people are not tagged",
	POLL_CREATION_FAILURE: "the poll was not added",
	PROMPT_CREATION_FAILURE: "the prompt was not added",
};
/** Graph codes for a failure of the service itself ("unknown error", "service temporarily unavailable"): not an answer about the post. */
const GRAPH_TRANSIENT = new Set([1, 2]);
export const REEL_MAX_BYTES = 300 * 1000 * 1000;
/**
 * The longest reel the direct upload (`upload_type=resumable`, rupload) takes, in seconds (#1591). Measured 2026-11-20 on a
 * real account: 45 s and 50 s pass, 57, 59, 61, 75 and 80 s fail with HTTP 400 `ProcessingFailedError`, whatever the size
 * or bitrate. The same 80 s video finishes as a `video_url` container, so the limit belongs to the direct path only. The
 * exact edge between 50 s and 57 s is not measured: 50 is the last length known to pass.
 */
export const INSTAGRAM_DIRECT_MAX_SECONDS = 50;

/**
 * The state in a pasted sign-in address (its fragment), or undefined for a bare token or text that is not an address. A
 * caller that must tie the paste to one waiting sign-in compares it before anything else (`Publisher.completeInstagram`).
 */
export function pastedState(pasted: string): string | undefined {
	try {
		return (
			new URLSearchParams(new URL(pasted.trim()).hash.slice(1)).get("state") ??
			undefined
		);
	} catch {
		// not an address: the caller refuses the paste in words that do not repeat it (it may hold a token)
		return undefined;
	}
}

export interface OwnMetaApp {
	readonly appId: string;
	readonly appSecret: string;
	readonly configId: string;
}
/** Your own Meta app, or the built-in one whose ids and secret only the Fishcut auth relay holds. */
export type MetaApp = OwnMetaApp | { readonly relay: AuthRelay };
export interface InstagramAccount {
	readonly igUserId: string;
	readonly username: string;
	readonly pageId: string;
	readonly pageName: string;
	readonly pageToken: string;
	/** The Audio API uses a Facebook User token. Keep it with the Page token in the vault only. */
	readonly userToken?: string;
}
/** One post of the connected account as its media list shows it (#1674); a field Graph left out is absent. */
export interface InstagramMedia {
	readonly id: string;
	readonly caption: string;
	/** `REELS`, `FEED`, or what else Graph names. */
	readonly productType: string;
	/** `IMAGE`, `VIDEO`, `CAROUSEL_ALBUM`. */
	readonly mediaType: string;
	readonly permalink?: string;
	readonly thumbnailUrl?: string;
	readonly timestamp: string;
	readonly likes?: number;
	readonly comments?: number;
	/** The media node's own fields the list also asks for since #1766; each is absent when Graph left it out. */
	readonly shortcode?: string;
	/** Reels only: whether the reel also went to the feed. */
	readonly isSharedToFeed?: boolean;
	/** The picture's address; never set for a video (its `thumbnail_url` stands for it). */
	readonly mediaUrl?: string;
	/** `ORIGINAL_SOUND` or another audio type Graph names (a video's audio). */
	readonly mediaAudioType?: string;
	/** Whether the post carries the AI label. */
	readonly isAiGenerated?: boolean;
}
/** What the account node says about its own counts (the one request that gave the follower count). */
export interface InstagramAccountStats {
	/** The request with the added fields was sent again for the follower count alone, and why (#1766). */
	readonly fieldsResent?: FieldsResent;
	readonly followers?: number;
	readonly following?: number;
	readonly mediaCount?: number;
}
/** What the media list has asked for since #1674. */
const MEDIA_FIELDS =
	"id,caption,media_type,media_product_type,permalink,thumbnail_url,timestamp,like_count,comments_count";
/**
 * The media node's own fields the list also asks for since #1766 (https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media).
 * They ride on the list request that already goes out; Graph answers a request that names an unknown field with an error
 * for the whole request, so `mediaList` asks again without them when it is refused (`refused`), and they cannot take the
 * list (and with it the sync) away.
 */
const MEDIA_EXTRA_FIELDS =
	"shortcode,is_shared_to_feed,media_url,media_audio_type,is_ai_generated";
export type InsightsStop = "scope_missing" | "rate_limited";

/** The metric of a media insight as a number of ours: its name and what Instagram's value is divided by (milliseconds to seconds). */
const INSIGHT_METRICS: Record<string, { name: MetricName; per?: number }> = {
	views: { name: "views" },
	reach: { name: "reach" },
	likes: { name: "likes" },
	comments: { name: "comments" },
	shares: { name: "shares" },
	saved: { name: "saves" },
	ig_reels_avg_watch_time: { name: "avgWatchSeconds", per: 1000 },
	ig_reels_video_view_total_time: { name: "watchTotalSeconds", per: 1000 },
	reels_skip_rate: { name: "skipRate" },
	total_interactions: { name: "totalInteractions" },
	reposts: { name: "reposts" },
	follows: { name: "follows" },
	profile_visits: { name: "profileVisits" },
};
export interface InstagramOptions extends ClientOptions {
	/** A look at a processing reel every 5 seconds for up to five minutes. */
	readonly poll?: { interval: number; attempts: number };
	readonly wait?: (ms: number) => Promise<void>;
	/** Waits between "not ready" publish answers. */
	readonly notReadyWait?: number;
}
/** `unreadable`: an answer came without a Graph error in it (a proxy's page, a body that broke off). */
type Graph = {
	code?: number;
	subcode?: number;
	status?: number;
	unreadable?: true;
};
/** What the Graph answer behind an error said; undefined when there was none, or the error is not `Instagram.#graph`'s. */
const graphOf = (error: unknown) =>
	(error as { graph?: Graph } | undefined)?.graph;
/** Meta's numbers and what they mean, or that nothing is documented for them. */
const explained = (facts: ServiceFacts) => {
	const meaning = metaMeaning(facts);
	return `${metaNumbers(facts)}${meaning ? `: ${meaning.text}` : ", a number Fishcut has no documented meaning for"}`;
};
const isRestricted = (graph: Graph | undefined) =>
	graph?.code === 25 && graph.subcode === 2207050;
/** What a finished publish returns; `warning` says what did not come with it. */
export interface PublishedReel {
	mediaId?: string;
	permalink?: string;
	warning?: StoredFailure;
}
type UploadOptions = {
	isAiGenerated?: boolean;
	instagram?: InstagramReelOptions;
};
/** The account a Page token publishes and reads for. */
type Account = { igUserId: string; pageToken: string };
type Answer = Record<string, unknown>;

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
/** A sign-in that cannot go on. */
const signIn = (message: string, code = "login_failed") =>
	new PublishError(code, `Instagram sign-in: ${message}`);
const lacksPermissions = (missing: readonly string[]) =>
	signIn(`the token lacks ${missing.join(", ")}`, "scope_missing");

/** Why a number is missing when the request failed for no limit and no permission: silence and a failed service are not "not given". */
const gapOf = (graph: Graph | undefined): GapReason =>
	graph === undefined
		? "no_answer"
		: (graph.status ?? 0) >= 500 || GRAPH_TRANSIENT.has(graph.code ?? 0)
			? "service_error"
			: "not_available";
/** A container state as Graph names it; anything else is not shown. */
const stateWord = (value: unknown) => wordOf(value, /^[A-Z_]{1,40}$/);
/** A note about a reel that IS published, as the record keeps it. */
const stored = (
	error: PublishError,
	step: "publish" | "confirm",
): StoredFailure => ({
	code: error.code,
	message: error.message,
	failure: failureOf(error, { step, published: "yes" }),
});

export class Instagram {
	readonly #app: MetaApp;
	readonly #fetch: Fetcher;
	readonly ep: Endpoints;
	readonly #now: () => number;
	readonly #poll: { interval: number; attempts: number };
	readonly #wait: (ms: number) => Promise<void>;
	readonly #notReady: number;
	readonly #comments: InstagramComments;
	constructor(app: MetaApp, options: InstagramOptions = {}) {
		const env = options.env ?? process.env;
		this.#app = app;
		this.#fetch = guardedFetch(options.fetch, env);
		this.ep = endpoints("instagram", env);
		this.#now = options.now ?? Date.now;
		this.#poll = options.poll ?? { interval: 5_000, attempts: 60 };
		this.#wait = options.wait ?? sleep;
		this.#notReady = options.notReadyWait ?? 10_000;
		this.#comments = new InstagramComments(options);
	}

	/** The relay of the built-in app client, or undefined for your own app. */
	get relay(): AuthRelay | undefined {
		return "relay" in this.#app ? this.#app.relay : undefined;
	}

	#own(): OwnMetaApp {
		if ("relay" in this.#app)
			throw new PublishError(
				"bad_params",
				"the built-in Instagram app signs in through the auth relay",
			);
		return this.#app;
	}

	/** Your own app's sign-in dialog and the state that ties a pasted address to this sign-in. */
	authorize(): { authorizeUrl: string; state: string } {
		const own = this.#own();
		const state = randomBytes(32).toString("base64url");
		const url = withQuery(this.ep.authorize, {
			client_id: own.appId,
			redirect_uri: LOGIN_REDIRECT,
			state,
			config_id: own.configId,
			response_type: "token",
		});
		return { authorizeUrl: url.toString(), state };
	}

	#url(path: string, params: Record<string, string>): URL {
		return withQuery(`${this.ep.api}/${path}`, params);
	}

	/** One read with a token. */
	#get(
		token: string,
		path: string,
		params: Record<string, string>,
		code: string,
		doing: string,
	): Promise<Answer> {
		const init = { headers: bearer(token) };
		return this.#graph(this.#url(path, params), init, code, doing);
	}

	/** A Graph answer's JSON; a failure carries the Graph code, and its sentence only in `said`, for the caller to tell a refusal from silence. */
	async #graph(
		url: string | URL,
		init: RequestInit,
		code: string,
		doing: string,
	): Promise<Answer> {
		const response = await answered(
			() => this.#fetch(url, init),
			(error) => unanswered(code, doing, "Instagram", error),
		);
		const { body, unreadable } = await readAnswer(response);
		if (!response.ok || unreadable || "error" in body) {
			const g = body.error as
				| {
						code?: unknown;
						error_subcode?: unknown;
						fbtrace_id?: unknown;
						is_transient?: unknown;
						message?: unknown;
						error_user_msg?: unknown;
				  }
				| undefined;
			const facts = serviceFacts(
				"Instagram",
				response,
				{
					code: g?.code,
					subcode: g?.error_subcode,
					traceId: g?.fbtrace_id,
					transient: g?.is_transient,
					sentence: g?.error_user_msg || g?.message,
				},
				sentValues(url, init),
			);
			const rejected = response.status === 401 || facts.code === 190;
			const meaning = metaMeaning(facts);
			const nameless = facts.code === undefined;
			throw Object.assign(
				new PublishError(
					rejected ? "token_rejected" : code,
					nameless
						? `${doing}: the service answered without an error number (HTTP ${response.status}${unreadable ? ", the answer could not be read" : ""})`
						: `${doing}: the service refused the request (${explained(facts)})`,
					false,
					{
						why: meaning
							? meaning.serverSide
								? "service_failed"
								: "refused"
							: !nameless
								? "unmapped"
								: response.status >= 500
									? "service_failed"
									: rejected
										? "refused"
										: "unreadable",
						retry:
							meaning?.retry ??
							(response.status >= 500 || nameless ? "later" : "cause_unknown"),
						service: facts,
					},
				),
				{
					graph: {
						status: response.status,
						...defined({ code: facts.code, subcode: facts.subcode }),
						...(nameless ? { unreadable: true as const } : {}),
					} as Graph,
				},
			);
		}
		return body;
	}

	#tokenFrom(pasted: string, state: string): string {
		const bad = () =>
			signIn(
				"no sign-in answer in the pasted address; paste the whole address after signing in",
			);
		if (/^[A-Za-z0-9]{40,}$/.test(pasted)) return pasted;
		let url: URL;
		try {
			url = new URL(pasted);
		} catch {
			// the paste is not repeated: it may hold a token
			throw bad();
		}
		const answer = new URLSearchParams(url.hash.slice(1));
		if (url.searchParams.get("error") || answer.get("error"))
			throw signIn("the sign-in was canceled or refused");
		const token = answer.get("access_token");
		if (
			url.protocol !== "https:" ||
			!(
				url.hostname === "facebook.com" ||
				url.hostname.endsWith(".facebook.com")
			) ||
			url.pathname !== new URL(LOGIN_REDIRECT).pathname ||
			!token
		)
			throw bad();
		if (answer.get("state") !== state)
			throw signIn(
				"this address is not from the sign-in that is waiting; connect again",
			);
		return token;
	}

	/** The Instagram accounts reachable from the pasted sign-in address (or a user token made for this app). */
	async accountsFromLogin(
		pasted: string,
		state: string,
	): Promise<InstagramAccount[]> {
		const own = this.#own();
		const token = this.#tokenFrom(pasted.trim(), state);
		const debug = await this.#graph(
			this.#url("debug_token", {
				input_token: token,
				access_token: `${own.appId}|${own.appSecret}`,
			}),
			{},
			"login_failed",
			"Instagram sign-in",
		);
		const data = debug.data as
			| {
					is_valid?: unknown;
					app_id?: unknown;
					type?: unknown;
					scopes?: unknown;
			  }
			| undefined;
		if (data?.is_valid !== true)
			throw signIn("the token expired or was revoked; sign in again");
		if (data.app_id !== own.appId)
			throw signIn("the token is not from this app");
		if (data.type !== undefined && data.type !== "USER")
			throw signIn(
				"paste the sign-in address or a user token, not a Page token",
			);
		const scopes = listOf(data.scopes);
		const missing = PERMISSIONS.filter((p) => !scopes.includes(p));
		if (missing.length) throw lacksPermissions(missing);
		const long = await this.#graph(
			this.#url("oauth/access_token", {
				grant_type: "fb_exchange_token",
				client_id: own.appId,
				client_secret: own.appSecret,
				fb_exchange_token: token,
			}),
			{},
			"login_failed",
			"Instagram sign-in",
		);
		if (typeof long.access_token !== "string")
			throw signIn("no long-lived token came back", "bad_answer");
		return this.#accounts(long.access_token);
	}

	/**
	 * The built-in app's sign-in: the relay traded the code at its callback for a long-lived user token it checked (this
	 * app, valid, a user token) and said which permissions are missing; `answer` is that, opened by this sign-in's key
	 * (`AuthRelay.openTokens`). The Pages are read here.
	 */
	async accountsFromRelay(
		answer: Record<string, unknown>,
	): Promise<InstagramAccount[]> {
		if (!this.relay)
			throw new PublishError(
				"bad_params",
				"your own Instagram app signs in with a pasted address",
			);
		if (typeof answer.access_token !== "string")
			throw signIn("no token came back");
		const missing = listOf(answer.missing).filter((x) => typeof x === "string");
		if (missing.length) throw lacksPermissions(missing);
		return this.#accounts(answer.access_token);
	}

	/** The Pages a long-lived user token manages, with their linked Instagram accounts and Page tokens. */
	async #accounts(userToken: string): Promise<InstagramAccount[]> {
		const pages = await this.#get(
			userToken,
			"me/accounts",
			{
				fields: "id,name,access_token,instagram_business_account{id,username}",
				limit: "100",
			},
			"login_failed",
			"Instagram sign-in",
		);
		const out: InstagramAccount[] = [];
		for (const page of listOf(pages.data)) {
			const ig = page?.instagram_business_account;
			if (
				typeof page?.id === "string" &&
				typeof page.access_token === "string" &&
				typeof ig?.id === "string" &&
				DIGITS.test(ig.id)
			)
				out.push({
					igUserId: ig.id,
					username: String(ig.username ?? ""),
					pageId: page.id,
					pageName: String(page.name ?? ""),
					pageToken: page.access_token,
					userToken,
				});
		}
		return out;
	}

	/** The account the Page token publishes for, still answering as the connected one. */
	async identity(
		pageToken: string,
		igUserId: string,
	): Promise<{ username: string; biography: string }> {
		const v = await this.#get(
			pageToken,
			igUserId,
			{ fields: "id,username,biography" },
			"identity_mismatch",
			"Instagram account lookup",
		);
		if (v.id !== igUserId)
			throw new PublishError(
				"identity_mismatch",
				"Instagram account lookup: the token answers for another account",
			);
		return {
			username: String(v.username ?? ""),
			biography: String(v.biography ?? ""),
		};
	}

	/**
	 * Business Discovery (glossary 팔로우 계정): the recent media of another Instagram professional account, read with the
	 * connection's Page token for the connected account `igUserId` (`GET /{ig-user-id}?fields=business_discovery.username(...)`,
	 * https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/business_discovery).
	 * One call. The answer is returned as the service gave it; reading it into candidates is `packages/core/discovery/
	 * instagram-follow.ts`. The Graph code of a refusal becomes a code of ours (never the service's words): `scope_missing`
	 * (the connection lacks `instagram_manage_insights`, which Business Discovery needs), `rate_limited`,
	 * `not_professional` (no such account, or not a business or creator account; Graph code 110, from reports of the
	 * answer, not verified against the live service), `refused` (any other code, with its number), `network`.
	 */
	async businessDiscovery(
		account: Account,
		username: string,
		options: { limit?: number; signal?: AbortSignal } = {},
	): Promise<Record<string, unknown>> {
		const doing = "Instagram business discovery";
		if (!INSTAGRAM_USERNAME.test(username))
			throw new PublishError(
				"bad_params",
				`${doing}: the account name is not a valid Instagram username`,
			);
		const limit = Math.min(Math.max(Math.trunc(options.limit ?? 25), 1), 50);
		const fields = `business_discovery.username(${username}){username,name,media_count,media.limit(${limit}){id,permalink,media_type,media_product_type,caption,timestamp,like_count,comments_count,view_count}}`;
		try {
			return await this.#graph(
				this.#url(account.igUserId, { fields }),
				{
					headers: bearer(account.pageToken),
					signal: AbortSignal.any([
						options.signal ?? new AbortController().signal,
						AbortSignal.timeout(30_000),
					]),
				},
				"refused",
				doing,
			);
		} catch (error) {
			const e = this.#readFailure(
				error,
				doing,
				"the instagram_manage_insights permission; add it to the sign-in configuration and connect Instagram again",
			);
			if (graphOf(error)?.code === 110 && e.code === "refused")
				throw new PublishError(
					"not_professional",
					`${doing}: no such account, or it is not a business or creator account`,
					false,
					{ ...e.failure, why: "refused", retry: "after_fix" },
				);
			throw e;
		}
	}

	/**
	 * The insights of a published reel (Media Insights; saves where Instagram gives them). The metrics are asked in groups,
	 * so a refusal of one (a metric a post does not have, a permission the sign-in lacks) takes only its group; the
	 * answer says which numbers are missing and why.
	 *
	 * `stopOnRefusal` (the channel analysis sync, #1674; `publish.metrics` leaves it off and keeps asking every group): a
	 * refusal that every other request would get too (no permission, too many calls) ends the asking. The groups not asked
	 * are named in `gaps` with that refusal's own reason and `stopped` tells the caller to ask no more media, because
	 * Graph counts the requests a refusal costs.
	 *
	 * `extended` (#1770, the sync only): also the groups of `INSTAGRAM_EXTRA_GROUPS` for the kind of post (`REELS`, or `FEED`
	 * for a photo, a video that is not a reel and a carousel). They are the metrics the documentation calls "in
	 * development" and a few more, each group its own request so none can take another's numbers, and not part of the
	 * two groups above (the views and reach, the watch time), so a refusal of one never touches those. Their failures are
	 * not `gaps` of the numbers: `failed` names the groups that answered with an ordinary refusal and `answered` those that
	 * gave numbers, and the caller decides when a group is over (`skip`). A refusal for a missing permission of an extended
	 * group is that group's failure only: the views and reach of the same post were asked before it, so a permission the
	 * account lacks would have ended the run there (`stopped` is never set by an extended group's permission refusal).
	 *
	 * `permissionEndsPost` (a post nobody asked about yet, filled a few at a time): a permission refusal of a core group
	 * ends the asking of THIS post and never the run's (Instagram refuses the insights of a post made before the account was
	 * a business account with the same code, and that one old post must not stop every sync). Too many calls still end the run.
	 */
	async insights(
		account: { pageToken: string },
		mediaId: string,
		options: {
			stopOnRefusal?: boolean;
			extended?: boolean;
			kind?: "REELS" | "FEED";
			skip?: ReadonlySet<string>;
			permissionEndsPost?: boolean;
		} = {},
	): Promise<{
		values: Partial<Record<MetricName, number>>;
		gaps: { metric: string; reason: GapReason }[];
		/** Only with `stopOnRefusal`: Graph refused for the whole account; the caller asks no more media. */
		stopped?: InsightsStop;
		/** Extended groups: the ones that gave a number and the ones that were refused for a reason of their own. */
		answered?: string[];
		failed?: string[];
		/** Whether Instagram answered at least one request for this post (an answer without numbers counts: it is an answer). */
		answeredAny: boolean;
		/**
		 * Whether Instagram refused a request for this post with a Graph code of its own about the post (a missing permission,
		 * an unsupported metric), not a service failure (code 1 or 2), too many calls or no answer at all.
		 */
		refused: boolean;
	}> {
		const kind = options.kind ?? "REELS";
		const groups: InsightGroup[] = [
			...CORE_INSIGHT_GROUPS.filter((g) => kind === "REELS" || !g.reelsOnly),
			...(options.extended ? INSTAGRAM_EXTRA_GROUPS[kind] : []),
		].filter((g) => !options.skip?.has(g.id));
		const values: Partial<Record<MetricName, number>> = {};
		const gaps: { metric: string; reason: GapReason }[] = [];
		const answered: string[] = [];
		const failed: string[] = [];
		let stopped: InsightsStop | undefined;
		// a permission refusal that ends this post's asking only (`permissionEndsPost`)
		let postStopped: InsightsStop | undefined;
		let answeredAny = false;
		let refused = false;
		for (const group of groups) {
			const mine = (m: string) => INSIGHT_METRICS[m];
			const over = stopped ?? postStopped;
			if (over) {
				if (!group.extra)
					for (const m of group.metrics)
						gaps.push({ metric: mine(m)?.name as string, reason: over });
				continue;
			}
			try {
				const answer = await this.#get(
					account.pageToken,
					`${mediaId}/insights`,
					{ metric: group.metrics.join(",") },
					"insights",
					"Instagram insights",
				);
				answeredAny = true;
				let got = false;
				for (const item of listOf(answer.data)) {
					const metric = mine(String(item?.name));
					const v = Number(
						item?.values?.[0]?.value ?? item?.total_value?.value,
					);
					if (metric && Number.isFinite(v)) {
						values[metric.name] = v / (metric.per ?? 1);
						got = true;
					}
				}
				if (group.extra) {
					if (got) answered.push(group.id);
					continue;
				}
				for (const m of group.metrics) {
					const name = mine(m)?.name;
					if (name && values[name] === undefined)
						gaps.push({ metric: name, reason: "not_available" });
				}
			} catch (error) {
				if ((error as PublishError).code === "token_rejected") throw error;
				const graph = graphOf(error);
				const code = graph?.code;
				const refusal: InsightsStop | undefined = isPermissionCode(code)
					? "scope_missing"
					: code !== undefined && BUSINESS_DISCOVERY_RATE.has(code)
						? "rate_limited"
						: undefined;
				if (
					code !== undefined &&
					!GRAPH_TRANSIENT.has(code) &&
					!BUSINESS_DISCOVERY_RATE.has(code)
				)
					refused = true;
				if (options.stopOnRefusal && refusal === "rate_limited")
					stopped = refusal;
				else if (options.stopOnRefusal && refusal === "scope_missing") {
					// an extended group's permission refusal is its own failure; a core group's ends the post's asking
					// (`permissionEndsPost`) or the run's
					if (group.extra) {
						failed.push(group.id);
						continue;
					}
					if (options.permissionEndsPost) postStopped = refusal;
					else stopped = refusal;
				}
				if (group.extra) {
					// too many calls is the run's, not this group's
					if (!refusal) failed.push(group.id);
					continue;
				}
				for (const m of group.metrics)
					gaps.push({
						metric: mine(m)?.name as string,
						reason: refusal ?? gapOf(graph),
					});
			}
		}
		return {
			values,
			gaps,
			...(stopped ? { stopped } : {}),
			...(options.extended ? { answered, failed } : {}),
			answeredAny,
			refused,
		};
	}

	/**
	 * One account insight (`GET /{ig-user-id}/insights`, `metric_type=total_value`): the total and the rows of one
	 * breakdown, or nothing when Instagram has none (an account under 100 followers, data not ready: an empty set is no
	 * number, never a zero). A refusal is one of our codes: `scope_missing`, `rate_limited`, `refused`, `network`.
	 */
	async accountInsight(
		account: Account,
		query: {
			metric: string;
			period: "day" | "lifetime";
			breakdown?: string;
			timeframe?: string;
			since?: number;
			until?: number;
		},
	): Promise<{
		total?: number;
		/** The names of the cells of each row's `key` (`dimension_keys`: `follow_type`, or `timeframe` and `country`). */
		keys: string[];
		rows: { key: string[]; value: number }[];
	}> {
		const { metric, period, breakdown, timeframe, since, until } = query;
		const doing = "Instagram account insights";
		const answer = await this.#get(
			account.pageToken,
			`${account.igUserId}/insights`,
			{
				metric,
				period,
				metric_type: "total_value",
				...truthy({
					breakdown,
					timeframe,
					since: since && String(since),
					until: until && String(until),
				}),
			},
			"refused",
			doing,
		).catch((error) => {
			throw this.#readFailure(error, doing);
		});
		const isWord = (k: unknown) => wordOf(k, INSIGHT_WORD) !== undefined;
		const value = listOf(answer.data)[0]?.total_value;
		const first = value?.breakdowns?.[0];
		return {
			...defined({ total: numberOf(value?.value) }),
			keys: listOf(first?.dimension_keys).filter(isWord),
			rows: listOf(first?.results).flatMap((r) => {
				const key = listOf(r?.dimension_values);
				const value = numberOf(r?.value);
				return key.length > 0 && key.every(isWord) && value !== undefined
					? [{ key, value }]
					: [];
			}),
		};
	}

	/**
	 * A failed read as one of our codes, never the service's words: token, permission (`lacks` says which and what to do), too
	 * many calls, other. Without a Graph code silence is `network`, and an answer is what its HTTP status says.
	 */
	#readFailure(
		e: unknown,
		doing: string,
		lacks = "a permission this needs (instagram_basic, instagram_manage_insights); connect Instagram again",
	): PublishError {
		if (!(e instanceof PublishError) || e.code === "token_rejected")
			return e as PublishError;
		const failed = (code: string, why: string) =>
			new PublishError(code, `${doing}: ${why}`, false, e.failure);
		const { code: g, status } = graphOf(e) ?? {};
		if (status === undefined)
			return failed(
				"network",
				`the service did not answer (${e.failure?.service?.network ?? "unknown"}); check the connection and try again`,
			);
		if (g === undefined)
			return failed(
				status === 429
					? "rate_limited"
					: status >= 500
						? "service_error"
						: "bad_answer",
				`the service answered without an error number (HTTP ${status}); try later`,
			);
		if (isPermissionCode(g))
			return failed("scope_missing", `this connection lacks ${lacks}`);
		if (BUSINESS_DISCOVERY_RATE.has(g))
			return failed("rate_limited", "Instagram asked to slow down; try later");
		return failed("refused", `Instagram refused the request (Graph code ${g})`);
	}

	/**
	 * Why a request with the fields added in #1766 may be sent once more without them, or undefined when it may not: Graph
	 * code 100 (an invalid parameter, which is what an unknown field is) or a permission refusal (code 10 or 200-299: the
	 * added fields may need a permission the list alone does not). A rate limit, a transient failure (code 1 or 2), a rejected
	 * token and silence are never sent again, and are not labelled as the fields.
	 */
	#resendReason(error: unknown): FieldsResent | undefined {
		if (!(error instanceof PublishError) || error.code === "token_rejected")
			return undefined;
		const g = graphOf(error)?.code;
		if (g === 100) return FIELDS_REJECTED;
		return isPermissionCode(g) ? "scope_missing" : undefined;
	}

	/**
	 * A read of `path` with the fields added in #1766. A new optional field must never make a read that used to work fail: a
	 * refusal the added fields may cause (`#resendReason`) is asked once more with `fields` alone, and only if that fails too
	 * is the failure reported, as what it is.
	 */
	async #withAdded(
		token: string,
		path: string,
		fields: string,
		added: string,
		params: Record<string, string>,
		doing: string,
	): Promise<{ answer: Answer; fieldsResent?: FieldsResent }> {
		const ask = (names: string) =>
			this.#get(token, path, { fields: names, ...params }, "refused", doing);
		let fieldsResent: FieldsResent | undefined;
		try {
			return { answer: await ask(`${fields},${added}`) };
		} catch (error) {
			fieldsResent = this.#resendReason(error);
			if (!fieldsResent) throw this.#readFailure(error, doing);
		}
		try {
			return { answer: await ask(fields), fieldsResent };
		} catch (error) {
			throw this.#readFailure(error, doing);
		}
	}

	/**
	 * The newest posts of the connected account with their counts (#1674): ONE request, `GET /{ig-user-id}/media` with
	 * `limit` (50 at most; no more pages, so a sync's call count stays fixed), see `#withAdded`.
	 * `complete`: the list had no next page. Stories are not in this list.
	 */
	async mediaList(
		account: Account,
		limit = 50,
	): Promise<{
		items: InstagramMedia[];
		complete: boolean;
		/** The request with the added fields was sent again without them, and why (#1766). */
		fieldsResent?: FieldsResent;
	}> {
		const { answer, ...resent } = await this.#withAdded(
			account.pageToken,
			`${account.igUserId}/media`,
			MEDIA_FIELDS,
			MEDIA_EXTRA_FIELDS,
			{ limit: String(Math.min(Math.max(Math.trunc(limit), 1), 50)) },
			"Instagram media list",
		);
		const flag = (v: unknown) => (typeof v === "boolean" ? v : undefined);
		const items: InstagramMedia[] = [];
		for (const raw of listOf(answer.data)) {
			const m = raw as Answer;
			if (typeof m.id !== "string" || !DIGITS.test(m.id)) continue;
			const time = Date.parse(String(m.timestamp ?? ""));
			if (!Number.isFinite(time)) continue;
			const mediaType = String(m.media_type ?? "");
			items.push({
				id: m.id,
				caption: textOf(m.caption),
				productType: String(m.media_product_type ?? ""),
				mediaType,
				...this.#link(m.permalink),
				...defined({ thumbnailUrl: httpsOf(m.thumbnail_url) }),
				timestamp: new Date(time).toISOString(),
				...defined({
					likes: countOf(m.like_count),
					comments: countOf(m.comments_count),
					shortcode: wordOf(m.shortcode, /^[A-Za-z0-9_-]{1,64}$/),
					isSharedToFeed: flag(m.is_shared_to_feed),
					// a video's `media_url` is the file; the picture's address is kept only for what is not a video
					mediaUrl: mediaType === "VIDEO" ? undefined : httpsOf(m.media_url),
					mediaAudioType: wordOf(m.media_audio_type, /^[A-Za-z_]{1,40}$/),
					isAiGenerated: flag(m.is_ai_generated),
				}),
			});
		}
		const next = (answer.paging as { next?: unknown } | undefined)?.next;
		return { items, complete: textOf(next) === "", ...resent };
	}

	/**
	 * The account's own counts (`GET /{ig-user-id}?fields=followers_count,follows_count,media_count`, one request): the
	 * follower count and, since #1766, the accounts it follows and its post count (see `#withAdded`). A count Graph does not
	 * give is absent.
	 */
	async accountStats(account: Account): Promise<InstagramAccountStats> {
		const { answer: v, ...resent } = await this.#withAdded(
			account.pageToken,
			account.igUserId,
			"followers_count",
			"follows_count,media_count",
			{},
			"Instagram follower count",
		);
		return {
			...resent,
			...defined({
				followers: totalOf(v.followers_count),
				following: totalOf(v.follows_count),
				mediaCount: totalOf(v.media_count),
			}),
		};
	}

	/** Explicit requests from the local publishing tools. Never replay a mutation after a lost answer. */
	#operation(
		token: string,
		permission: string,
		doing: string,
		signal?: AbortSignal,
	): InstagramRequest {
		return async (path, params, method = "GET") => {
			signal?.throwIfAborted();
			try {
				return await this.#graph(
					this.#url(path, method === "GET" ? params : {}),
					{
						method,
						redirect: "error",
						...(signal
							? {
									signal: AbortSignal.any([
										signal,
										AbortSignal.timeout(30_000),
									]),
								}
							: {}),
						headers: bearer(token),
						...(method === "POST" ? { body: new URLSearchParams(params) } : {}),
					},
					"refused",
					doing,
				);
			} catch (error) {
				if (!(error instanceof PublishError) || error.code !== "refused")
					throw error;
				const graph = graphOf(error);
				const failure = error.failure;
				const facts = failure?.service;
				const refused = (code: string, message: string, more = {}) =>
					new PublishError(code, message, false, { ...failure, ...more });
				if (isRestricted(graph))
					throw refused(
						"account_restricted",
						"Instagram restricted this account. Check it in the Instagram app.",
					);
				if (isPermissionCode(graph?.code))
					throw refused(
						"scope_missing",
						`${doing} needs ${permission}. Reconnect Instagram with this permission.`,
					);
				if (
					graph?.status === 429 ||
					BUSINESS_DISCOVERY_RATE.has(graph?.code ?? 0)
				)
					throw refused(
						"rate_limited",
						`${doing} was rate limited by Instagram (${factsText(facts)})`,
						{ why: "refused", retry: "later" },
					);
				if (
					!graph ||
					graph.status === 408 ||
					(graph.status ?? 0) >= 500 ||
					graph.unreadable ||
					GRAPH_TRANSIENT.has(graph.code ?? 0)
				) {
					if (method !== "GET") throw uncertainInstagramComment(error);
					throw graph
						? refused(
								"service_error",
								`${doing}: Instagram failed to answer the request (${factsText(facts)}); try later`,
							)
						: refused(
								"network",
								`${doing}: the service did not answer (${facts?.network ?? "unknown"}); check the connection and try again`,
							);
				}
				throw error;
			}
		};
	}

	/** One explicit hashtag. Meta owns the account-wide rolling quota, including
	 * queries made on other devices. Reusing an ID still counts as a query on that edge. */
	async hashtagMedia(
		account: { igUserId: string; userToken: string },
		query: string,
		signal: AbortSignal,
	) {
		const tag = instagramHashtag(query);
		const { igUserId: user_id, userToken } = account;
		if (!DIGITS.test(user_id) || !userToken)
			throw new PublishError(
				"needs_reconnect",
				"Instagram hashtag search requires a Facebook User access token",
			);
		const get = this.#operation(
			userToken,
			"Instagram Public Content Access and instagram_basic",
			"Instagram hashtag search",
			signal,
		);
		const recent = await get(`${user_id}/recently_searched_hashtags`, {
			fields: "id,name",
			limit: String(INSTAGRAM_HASHTAG_QUOTA),
		});
		const invalid = () =>
			new PublishError(
				"bad_answer",
				"Instagram did not return a valid hashtag result",
			);
		if (
			!Array.isArray(recent.data) ||
			recent.data.some(
				(row) => typeof row?.id !== "string" || !DIGITS.test(row.id),
			)
		)
			throw invalid();
		const used = new Set(recent.data.map((row) => row.id)).size;
		let id = recent.data.find(
			(row) =>
				typeof row.name === "string" &&
				row.name.normalize("NFC").toLowerCase() === tag,
		)?.id;
		if (!id) {
			if (used >= INSTAGRAM_HASHTAG_QUOTA)
				throw new PublishError(
					"quota_exceeded",
					"Instagram hashtag quota reached",
				);
			if (
				recent.paging &&
				typeof recent.paging === "object" &&
				"next" in recent.paging
			)
				throw invalid();
			const lookup = await get("ig_hashtag_search", { user_id, q: tag });
			if (Array.isArray(lookup.data) && !lookup.data.length)
				return { candidates: [], used, edge: null };
			id = Array.isArray(lookup.data) ? lookup.data[0]?.id : lookup.id;
			if (typeof id !== "string" || !DIGITS.test(id)) throw invalid();
		}
		const read = async (edge: InstagramHashtagEdge) => {
			const page = await get(`${id}/${edge}`, {
				user_id,
				fields:
					"id,media_type,permalink,caption,timestamp,like_count,comments_count",
				limit: "50",
			});
			if (!Array.isArray(page.data)) throw invalid();
			const rows = page.data.slice(0, 50);
			const safe = rows.filter(
				(row) =>
					["IMAGE", "CAROUSEL_ALBUM", "VIDEO"].includes(row?.media_type) &&
					(row.media_type !== "VIDEO" ||
						(typeof row.permalink === "string" &&
							URL.canParse(row.permalink))) &&
					![row.permalink, row.caption].some(
						(v) => typeof v === "string" && v.includes(userToken),
					),
			);
			const candidates = instagramHashtagCandidates(
				safe,
				new Date(this.#now()).toISOString(),
				edge,
			);
			// A bad row cannot justify another request or discard a usable result on this page.
			if (!candidates.length && safe.length !== rows.length) throw invalid();
			return { candidates, used, edge };
		};
		// Only an answered page without an eligible reel permits a second call.
		// Period and result limits apply later, in the provider.
		const top = await read("top_media");
		return top.candidates.length ? top : read("recent_media");
	}

	async searchAudio(
		account: { igUserId: string; userToken?: string },
		params: InstagramAudioQuery,
	) {
		const query = parseInstagramAudioQuery(params);
		if (!DIGITS.test(account.igUserId))
			throw new PublishError(
				"bad_params",
				"Instagram audio needs a connected account",
			);
		if (!account.userToken)
			throw new PublishError(
				"needs_reconnect",
				"Reconnect Instagram to search audio using a Facebook User access token.",
			);
		const get = this.#operation(
			account.userToken,
			"instagram_basic and instagram_content_publish",
			"Instagram audio search",
		);
		const result = await get("ig_audio", {
			user_id: account.igUserId,
			...query,
		});
		return instagramAudioResults(
			result.audio,
			query.audio_type,
			account.userToken,
		);
	}

	#commentRequest(account: Account): InstagramRequest {
		return this.#operation(
			account.pageToken,
			INSTAGRAM_COMMENTS_PERMISSION,
			"Instagram comments",
		);
	}

	async listComments(account: Account, mediaId: string) {
		const get = this.#commentRequest(account);
		await verifyInstagramMediaOwner(get, account.igUserId, mediaId);
		return this.#comments.list(account, mediaId);
	}

	async manageComment(account: Account, params: InstagramCommentAction) {
		return manageInstagramComment(
			this.#commentRequest(account),
			account.igUserId,
			parseInstagramCommentAction(params),
		);
	}

	/** The container call both paths start with. A container is not a post: whatever went wrong, nothing was published. */
	async #container(
		account: Account,
		caption: string,
		source: Record<string, string>,
		options: UploadOptions,
	): Promise<string> {
		const fields = instagramReelFields(
			options.instagram && parseInstagramOptions(options.instagram),
		);
		let container: Answer;
		try {
			container = await this.#graph(
				`${this.ep.api}/${account.igUserId}/media`,
				{
					method: "POST",
					headers: bearer(account.pageToken),
					body: new URLSearchParams({
						media_type: "REELS",
						...source,
						...fields,
						caption,
						...(options.isAiGenerated ? { is_ai_generated: "true" } : {}),
					}),
				},
				"upload_not_started",
				"Instagram upload",
			);
		} catch (error) {
			if (!(error instanceof PublishError) || error.code === "token_rejected")
				throw error;
			const graph = graphOf(error);
			const facts = error.failure?.service;
			const failure = { ...error.failure, published: "no" as const };
			if (isRestricted(graph))
				throw new PublishError(
					"account_restricted",
					`Instagram upload: the Instagram account is restricted by Meta (code 25, subcode 2207050${facts?.traceId ? `, trace ${facts.traceId}` : ""}); sign in to the Instagram app and complete any required action; nothing was sent`,
					false,
					failure,
				);
			// our own words of what happened: silence, an answer without a number, or a refusal with its numbers
			throw new PublishError(
				"upload_not_started",
				graph && facts?.code !== undefined
					? `Instagram upload: the service refused to start (${explained(facts)}); nothing was sent`
					: `${error.message}; nothing was sent`,
				false,
				failure,
			);
		}
		const id = container.id;
		if (typeof id !== "string" || !DIGITS.test(id))
			throw new PublishError(
				"upload_not_started",
				"Instagram upload: the answer named no container; nothing was sent",
				false,
				{ why: "unreadable", published: "no", retry: "later" },
			);
		return id;
	}

	/**
	 * Reel upload sent to Instagram directly (`upload_type=resumable`): container, file, processing, one publish. Never
	 * repeats a publish that may have gone through. Instagram refuses reels over about 50 s on this path
	 * (INSTAGRAM_DIRECT_MAX_SECONDS, which review.ts checks, #1591); `uploadFromUrl` has no such limit.
	 */
	async upload(
		account: Account,
		caption: string,
		data: Payload,
		onProgress: (bytes: number) => void,
		options: UploadOptions = {},
		beforeTransfer?: () => void,
	): Promise<PublishedReel> {
		if (data.size > REEL_MAX_BYTES)
			throw new PublishError(
				"upload_not_started",
				"Instagram upload: the file is over 300 MB; nothing was sent",
			);
		const started = this.#now();
		const id = await atStep("start", () =>
			this.#container(account, caption, { upload_type: "resumable" }, options),
		);
		await atStep("transfer", () =>
			this.#send(id, account.pageToken, data, beforeTransfer),
		);
		onProgress(data.size);
		await atStep("processing", () => this.#processed(id, account.pageToken));
		return atStep("publish", () =>
			this.#publish(id, account, caption, started),
		);
	}

	/**
	 * Reel upload by address (`video_url`, #1591): Instagram's servers fetch the video from `videoUrl`, which must already
	 * be publicly readable (the caller shares the Drive file first). Measured 2026-11-20 on a real account: reels of 80 s
	 * and 117 MB finish this way where the direct upload refuses them. `beforePublish` runs once, right before the one
	 * publish call: from there on the reel may exist.
	 */
	async uploadFromUrl(
		account: Account,
		caption: string,
		videoUrl: string,
		beforePublish: () => void,
		options: UploadOptions = {},
		beforeTransfer?: () => void,
	): Promise<PublishedReel> {
		const started = this.#now();
		beforeTransfer?.();
		const id = await atStep("start", () =>
			this.#container(account, caption, { video_url: videoUrl }, options),
		);
		await atStep("processing", () => this.#processed(id, account.pageToken));
		beforePublish();
		return atStep("publish", () =>
			this.#publish(id, account, caption, started),
		);
	}

	async #send(
		id: string,
		pageToken: string,
		data: Payload,
		beforeTransfer?: () => void,
	): Promise<void> {
		const bytes = new Uint8Array(await data.read(0, data.size));
		beforeTransfer?.();
		const address = `${this.ep.upload}/${id}`;
		const init: RequestInit = {
			method: "POST",
			headers: {
				Authorization: `OAuth ${pageToken}`,
				offset: "0",
				file_size: String(data.size),
				"Content-Type": "application/octet-stream",
			},
			body: bytes,
		};
		// the container is not published yet: whatever goes wrong here, there is no post
		const response = await answered(
			() => this.#fetch(address, init),
			(error) => {
				const e = unanswered(
					"network",
					"Instagram upload",
					"Instagram",
					error,
					"; nothing was published, check the connection and try again",
				);
				e.failure = { ...e.failure, published: "no" };
				return e;
			},
		);
		const { body, unreadable } = await readAnswer(response);
		if (body.success !== true) {
			// rupload's refusal names a type (`ProcessingFailedError`); only a bare identifier without the token is shown
			const kind = rejectionWords(
				(body.debug_info as { type?: unknown } | undefined)?.type,
				"kind",
				[pageToken],
			);
			const service = serviceFacts(
				"Instagram",
				response,
				{ reason: kind },
				sentValues(address, init),
			);
			throw new PublishError(
				"upload_failed",
				`Instagram upload: the service did not take the file (HTTP ${response.status})${kind ? ` (${kind})` : ""}${unreadable ? ", and its answer could not be read" : ""}; nothing was published (check MP4, H.264, AAC, 23-60 fps; direct upload refuses reels over about ${INSTAGRAM_DIRECT_MAX_SECONDS} s, connect Google Drive to send longer ones, #1591)`,
				false,
				{
					why:
						response.status >= 500
							? "service_failed"
							: unreadable
								? "unreadable"
								: "refused",
					retry: response.status >= 500 ? "later" : "after_fix",
					published: "no",
					service,
				},
			);
		}
	}

	/** What the container says about itself. */
	#status(token: string, id: string, fields: string): Promise<Answer> {
		return this.#get(token, id, { fields }, "status", "Instagram status");
	}

	async #processed(id: string, pageToken: string): Promise<void> {
		// nothing is published before media_publish is called, so every failure here says so
		let lastError: PublishError | undefined;
		let lastState: string | undefined;
		for (let n = 0; ; n++) {
			if (n >= this.#poll.attempts) {
				const facts = lastError?.failure?.service;
				throw new PublishError(
					"upload_failed",
					`Instagram upload: could not confirm video processing (${
						lastError
							? `the last status check failed: ${factsText(facts) || lastError.code}`
							: `the last status was ${lastState ?? "not given"}`
					}); nothing was published${lastError?.failure?.why === "no_answer" ? "; check the connection and try again" : "; try again later"}`,
					false,
					{
						why: lastError?.failure?.why ?? "unconfirmed",
						retry: "later",
						published: "no",
						...(facts ? { service: facts } : {}),
						...(lastState ? { check: { state: lastState } } : {}),
					},
				);
			}
			await this.#wait(this.#poll.interval);
			let status: Answer;
			try {
				status = await this.#status(pageToken, id, "status_code,status");
			} catch (error) {
				if (!(error instanceof PublishError)) throw error;
				if (error.code === "token_rejected") {
					error.failure = { ...error.failure, published: "no" };
					throw error;
				}
				lastError = error;
				continue;
			}
			lastError = undefined;
			lastState = stateWord(status.status_code);
			if (status.status_code === "FINISHED") return;
			if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
				// the container's own words (`Error: ...`) say why; shown only as a short plain sentence without a token
				const why = rejectionWords(status.status, "text", [pageToken]);
				// Meta writes its subcode into that sentence; the number is kept and explained when its page has it
				const subcode = Number(/\b(22\d{5})\b/.exec(why ?? "")?.[1]);
				const facts: ServiceFacts = {
					name: "Instagram",
					...(Number.isFinite(subcode) ? { subcode } : {}),
				};
				const meaning = metaMeaning(facts);
				throw new PublishError(
					"upload_failed",
					`Instagram upload: Instagram could not process the video${why ? ` (${why})` : ""}${meaning ? `: ${meaning.text}` : ""}; nothing was published`,
					false,
					{
						why: meaning || !facts.subcode ? "refused" : "unmapped",
						retry: meaning?.retry ?? "cause_unknown",
						published: "no",
						service: facts,
						check: { state: status.status_code },
					},
				);
			}
		}
	}

	/**
	 * The one publish call. What its failure proves decides whether the render may be sent again (#2223):
	 *   - a refusal of `REFUSED` published nothing, and "not ready" (`NOT_READY`) is asked again;
	 *   - any other failure asks the container. `PUBLISHED` is a success whose answer was lost. Anything else is
	 *     unknown: the reel may exist, the claim stays, and it is never sent again by itself. A refusal Meta gave a number for
	 *     (HTTP 4xx, not one of its own failures) with the container before publishing is said to be likely unpublished, not
	 *     more: whether that may free the claim is for a person to decide (#2232).
	 */
	async #publish(
		id: string,
		account: Account,
		caption: string,
		started: number,
	): Promise<PublishedReel> {
		for (let attempt = 0; ; attempt++) {
			let failure: PublishError | undefined;
			try {
				const published = await this.#graph(
					`${this.ep.api}/${account.igUserId}/media_publish`,
					{
						method: "POST",
						headers: bearer(account.pageToken),
						body: new URLSearchParams({ creation_id: id }),
					},
					"upload_uncertain",
					"Instagram publish",
				);
				const mediaId = published.id;
				if (typeof mediaId === "string" && DIGITS.test(mediaId))
					return this.#finished(mediaId, account.pageToken, published);
			} catch (error) {
				if (!(error instanceof PublishError)) throw error;
				failure = error;
			}
			const g = graphOf(failure);
			const facts = failure?.failure?.service;
			const meaning = metaMeaning(facts);
			// each "not ready" answer published nothing
			if (g?.subcode === NOT_READY) {
				if (attempt < 3) {
					await this.#wait(this.#notReady);
					continue;
				}
				throw new PublishError(
					"upload_failed",
					`Instagram publish: Instagram was not ready after ${attempt + 1} tries (${metaNumbers(facts ?? {})}); nothing was published, review again later`,
					false,
					{
						...failure?.failure,
						why: "refused",
						retry: "later",
						published: "no",
					},
				);
			}
			const refused = [g?.subcode, g?.code].some(
				(n) => n !== undefined && REFUSED.has(n),
			);
			if (refused) {
				throw new PublishError(
					g?.subcode === 2207050 ? "account_restricted" : "upload_failed",
					`Instagram publish: Instagram refused (${metaNumbers(facts ?? {})}${meaning ? `: ${meaning.text}` : ""}); nothing was published`,
					false,
					{ ...failure?.failure, published: "no" },
				);
			}
			// any other failure may have published: the container says
			const look = await this.#containerState(id, account.pageToken);
			if (look.state === "PUBLISHED")
				return this.#find(account, caption, started);
			throw this.#unclearPublish(failure, meaning, look);
		}
	}

	/** The error of a publish whose container is not `PUBLISHED`: what answered, what the container says, what that suggests. */
	#unclearPublish(
		failure: PublishError | undefined,
		meaning: MetaMeaning | undefined,
		look: FailureCheck,
	): PublishError {
		const g = graphOf(failure);
		const facts = failure?.failure?.service;
		const status = g?.status ?? 0;
		const explicit =
			g?.code !== undefined &&
			status >= 400 &&
			status < 500 &&
			status !== 408 &&
			!meaning?.serverSide &&
			!GRAPH_TRANSIENT.has(g.code) &&
			g.code > 0 &&
			facts?.transient !== true;
		const likelyNot =
			explicit && look.state !== undefined && NOT_PUBLISHED.has(look.state);
		const cause = !failure
			? "Instagram answered without naming the reel"
			: facts?.network
				? `no answer came (${facts.network})`
				: g?.code === undefined
					? `Instagram answered without an error number (HTTP ${status})`
					: meaning
						? `Instagram refused (${metaNumbers(facts ?? {})}: ${meaning.text})`
						: `Instagram refused with a number Fishcut has no documented meaning for (${metaNumbers(facts ?? {})})`;
		const seen = look.state
			? `the upload container says ${look.state}`
			: `the upload container's state could not be read (${factsText(look.service) || "no details"})`;
		return new PublishError(
			"upload_uncertain",
			`Instagram publish: ${cause}; ${seen}. ${
				likelyNot
					? "That state comes before publishing: probably nothing was published, but do not send it again before you checked Instagram"
					: "The reel may exist: check the account before sending it again"
			}`,
			true,
			{
				...failure?.failure,
				why: failure?.failure?.why ?? "unreadable",
				published: "unknown",
				check: likelyNot ? { ...look, likelyNotPublished: true } : look,
			},
		);
	}

	/**
	 * What the container says about itself, asked `CONTAINER_LOOKS` times until it is `PUBLISHED`. A state that differs
	 * between the looks is the last one. A look that failed is its own answer (the facts of that failure), never "not published".
	 */
	async #containerState(id: string, pageToken: string): Promise<FailureCheck> {
		let look: FailureCheck = {};
		for (let n = 0; n < CONTAINER_LOOKS; n++) {
			if (n > 0) await this.#wait(this.#poll.interval);
			try {
				const s = await this.#status(pageToken, id, "status_code");
				const state = stateWord(s.status_code);
				look = state ? { state } : { service: { name: "Instagram" } };
				if (state === "PUBLISHED") return look;
			} catch (error) {
				look = {
					service:
						error instanceof PublishError && error.failure?.service
							? error.failure.service
							: { name: "Instagram", network: networkWord(error) },
				};
			}
		}
		return look;
	}

	/** A reel that was published: its link, and what Meta says did not come with it. */
	async #finished(
		mediaId: string,
		pageToken: string,
		answer: Answer,
	): Promise<PublishedReel> {
		const missing = [
			answer.config_issue,
			answer.caption_add_on_attachment_status,
		].flatMap((v) =>
			typeof v === "string" && Object.hasOwn(PARTIAL, v)
				? [{ word: v, text: PARTIAL[v] as string }]
				: [],
		);
		const link = await this.#permalink(mediaId, pageToken);
		if (!missing.length) return { mediaId, ...link };
		return {
			mediaId,
			...link,
			warning: stored(
				new PublishError(
					"published_in_part",
					`Instagram publish: the reel is published, but ${missing.map((m) => `${m.text} (${m.word})`).join(" and ")}; fix it in the Instagram app, do not send it again`,
					false,
					{
						why: "refused",
						service: { name: "Instagram", reason: missing[0]?.word as string },
					},
				),
				"publish",
			),
		};
	}

	/** The reel of a publish whose answer was lost, by its caption and time. Not finding it does not change that it is published. */
	async #find(
		account: Account,
		caption: string,
		started: number,
	): Promise<PublishedReel> {
		const lost = (why: string, failure: PublishError["failure"] = {}) => ({
			warning: stored(
				new PublishError(
					"link_unknown",
					`Instagram publish: the reel is published, but ${why}; find it in the Instagram app, do not send it again`,
					false,
					{ why: "unconfirmed", ...failure },
				),
				"confirm",
			),
		});
		let recent: Answer;
		try {
			recent = await this.#get(
				account.pageToken,
				`${account.igUserId}/media`,
				{ fields: "id,caption,permalink,timestamp", limit: "5" },
				"status",
				"Instagram lookup",
			);
		} catch (error) {
			if (!(error instanceof PublishError)) throw error;
			return lost(
				`its link could not be read (${factsText(error.failure?.service) || error.code})`,
				error.failure,
			);
		}
		for (const m of listOf(recent.data))
			if (
				typeof m?.id === "string" &&
				DIGITS.test(m.id) &&
				String(m.caption ?? "").trim() === caption.trim() &&
				Date.parse(String(m.timestamp)) >= started - 60_000
			)
				return { mediaId: m.id, ...this.#link(m.permalink) };
		return lost("it is not among the account's newest posts yet");
	}

	async #permalink(mediaId: string, pageToken: string): Promise<PublishedReel> {
		try {
			const media = await this.#get(
				pageToken,
				mediaId,
				{ fields: "permalink" },
				"status",
				"Instagram lookup",
			);
			return this.#link(media.permalink);
		} catch (error) {
			if (!(error instanceof PublishError)) throw error;
			return {
				warning: stored(
					new PublishError(
						"link_unknown",
						`Instagram publish: the reel is published, but its link could not be read (${factsText(error.failure?.service) || error.code}); do not send it again`,
						false,
						error.failure,
					),
					"confirm",
				),
			};
		}
	}

	#link(value: unknown): { permalink?: string } {
		const permalink = String(value ?? "");
		return /^https:\/\/www\.instagram\.com\//.test(permalink) ||
			(this.ep.fake && /^http:\/\/127\.0\.0\.1/.test(permalink))
			? { permalink }
			: {};
	}
}
