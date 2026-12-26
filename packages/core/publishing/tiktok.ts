// TikTok (Login Kit for Desktop + Content Posting API): sign-in back to a one-time server on 127.0.0.1 (PKCE challenge as
// hex SHA-256, TikTok's own rule), a refresh token that TikTok replaces on every refresh (the caller saves the new one
// at once), and a file sent to the account's inbox (video.upload) or posted to the profile (Direct Post, video.publish).
// Request shape from https://developers.tiktok.com/doc/content-posting-api-get-started (2026-11); the tests run against a
// fake server; a real post waits for the person's request.
import { createHash } from "node:crypto";
import { defined } from "../kernel/index.ts";
import { FIELDS_REJECTED } from "./analysis.ts";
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
	type ServiceFacts,
} from "./failure.ts";
import {
	answered,
	countOf,
	httpsOf,
	listOf,
	networkWord,
	numberOf,
	readAnswer,
	refusal,
	serviceFacts,
	sleep,
	statusError,
	textOf,
	unanswered,
	withQuery,
	wordOf,
} from "./http.ts";
import oauth from "./oauth.json" with { type: "json" };
import { type AuthRelay, relayErrorCode, SIGN_IN_REFUSALS } from "./relay.ts";
import { tikTokFacts, tikTokMeaning } from "./tiktok-errors.ts";
import {
	type DirectPostSettings,
	parseTikTokCreatorInfo,
	type TikTokCreatorInfo,
	type TikTokPostOptions,
	tikTokProblems,
} from "./tiktok-post.ts";
import { type Payload, PublishError, type RelayDevice } from "./types.ts";
import type { ClientOptions } from "./youtube.ts";

export * from "./tiktok-post.ts";

// video.list reads the counts of the account's own videos (metrics) and user.info.stats the follower count (#1750); a person may leave
// either unticked and the upload still works (only video.upload is required, see `#tokens`)
export const TIKTOK_SCOPES: readonly string[] = oauth.tiktokScopes;

/** The scope that lets `user/info` answer the bio, the verified mark and the profile link (#1871). It is in `oauth.json`; a connection made before then, or one that left it unticked, lacks it. */
export const TIKTOK_PROFILE_SCOPE = "user.info.profile";
/** Why a TikTok channel has no 채널 설명 when the connection lacks the scope (#1548, #1871): connecting again with it granted fixes that. */
export const TIKTOK_PROFILE_UNAVAILABLE =
	"TikTok gives the bio (bio_description), the verified mark and the profile link only with the user.info.profile scope; this connection was made without it, connect the channel again and grant it";
/** Why the fields are missing when the scope is granted but TikTok still refused the request that names them (#1871). */
export const TIKTOK_PROFILE_REFUSED =
	"TikTok refused the request for the bio (bio_description), the verified mark and the profile link; connect the channel again with user.info.profile granted, or try again later";
export const TIKTOK_DIRECT_SCOPES: readonly string[] = [
	...TIKTOK_SCOPES,
	...oauth.tiktokDirectPostScopes,
];
/** The most videos one sync lists (#1674): five pages of 20. */
export const TIKTOK_SYNC_MAX_VIDEOS = 100;
const LIST_PAGE = 20;
const LIST_FIELDS =
	"id,create_time,title,video_description,share_url,cover_image_url,duration,view_count,like_count,comment_count,share_count";
/**
 * Fields the video object documents that a sync keeps since #1766 (https://developers.tiktok.com/doc/tiktok-api-v2-video-object).
 * They ride on the list request that already goes out; if TikTok refuses the request for naming them, `videoList` asks
 * again without them, so they can never take the video list (and with it the sync) away.
 */
const LIST_EXTRA_FIELDS = "height,width,is_aigc,embed_link";
/** `user/info` fields of the scope `user.info.profile` (#1871): shown in the channel settings, nothing else uses them. */
const USER_PROFILE_FIELDS =
	"open_id,bio_description,is_verified,profile_deep_link,profile_web_link";
/** `user/info` fields of the same scope as the follower count (`user.info.stats`); the same fallback holds. */
const USER_STATS_FIELDS =
	"follower_count,following_count,likes_count,video_count";
/** The scope that lets `user/info` answer a follower count. It is in `oauth.json` since #1750 (a test holds that); a connection made before then, or one that left it unticked, lacks it. */
export const TIKTOK_STATS_SCOPE = "user.info.stats";
/**
 * TikTok's refusal of a request that names a field it does not know (#1766): `bad_request` with the service's own code
 * `invalid_params`. Any other `bad_request` (a malformed cursor, a refusal of the account) is not that.
 */
const isInvalidParams = (error: unknown): boolean =>
	error instanceof PublishError &&
	error.code === "bad_request" &&
	(error as { tiktokCode?: string }).tiktokCode === "invalid_params";
/** A refusal with the facts of the answer behind it; `more` is what the code alone does not say (failure.ts). */
const refusedWith = (
	code: string,
	message: string,
	service: ServiceFacts,
	more: PublishError["failure"] = {},
) => new PublishError(code, message, false, { ...more, service });
/** An upload TikTok gave no usable address for. */
const noAddress = (why: string) =>
	new PublishError(
		"upload_not_started",
		`TikTok upload: ${why}; nothing was sent`,
		false,
		{ step: "start", why: "unreadable", retry: "cause_unknown" },
	);
/** The profile link is shown as an address the person can open: only `https:` is kept (TikTok's deep link is a custom scheme and is not stored). */
const isHttpsUrl = (value: string): boolean => {
	try {
		return new URL(value).protocol === "https:";
	} catch {
		// not an address is the answer "no"
		return false;
	}
};
/** The facts of an answer of the auth relay; a word only when it refused. */
const relayFacts = (status: number, reason: string | undefined) =>
	serviceFacts(
		"Fishcut auth relay",
		{ status, headers: new Headers() },
		{ reason },
	);
const ONE_CHUNK_MAX = 64_000_000;
const CHUNK = 10_000_000;
const STATUS_PATH = "/post/publish/status/fetch/";

/** The status response uses list<int64> for publicaly_available_post_id. Keep integer digits as sent. */
async function statusAnswer(
	response: Response,
): Promise<{ body: Record<string, unknown>; unreadable: boolean }> {
	try {
		const data = JSON.parse(
			await response.text(),
			(_key, value: unknown, context?: { source?: string }) =>
				typeof value === "number"
					? (context?.source ??
						(Number.isSafeInteger(value) ? String(value) : undefined))
					: value,
		);
		return data && typeof data === "object"
			? { body: data, unreadable: false }
			: { body: {}, unreadable: true };
	} catch {
		// not JSON, or the body broke off: the caller says so next to the HTTP status
		return { body: {}, unreadable: true };
	}
}

/** Your own app (key and secret here), or the built-in one whose secret only the Fishcut auth relay holds (relay.ts). */
export type TikTokApp =
	| { readonly clientKey: string; readonly clientSecret: string }
	| { readonly relay: AuthRelay };
export interface TikTokTokens {
	readonly accessToken: string;
	/** Your own app: TikTok's refresh token. Through the auth relay: the relay's sealed one (the app never sees the raw token). */
	readonly refreshToken: string;
	readonly openId: string;
	readonly scopes: readonly string[];
	readonly refreshExpiresAt?: string;
}
/** One video as the Display API lists the account's own videos (#1674). */
export interface TikTokVideo {
	readonly id: string;
	readonly title: string;
	/** `video_description`: what the person wrote under the video; empty when the service gave none. */
	readonly description: string;
	/** When the video was created; absent when the service did not say (no guess is made). */
	readonly createdAt?: string;
	readonly shareUrl?: string;
	readonly coverUrl?: string;
	readonly durationSeconds?: number;
	/** Pixels, as the video object says (#1766). */
	readonly height?: number;
	readonly width?: number;
	/** Whether the person marked the video as made with AI (`is_aigc`). */
	readonly isAigc?: boolean;
	/** The address TikTok gives for embedding the video (`embed_link`). */
	readonly embedLink?: string;
	readonly values: {
		views?: number;
		likes?: number;
		comments?: number;
		shares?: number;
	};
}
/** What `user/info` says about the account's own numbers (scope `user.info.stats`); a count the service left out is absent. */
export interface TikTokAccountStats {
	/** TikTok refused the request with the added fields, so it was asked again for the follower count alone (#1766). */
	readonly fieldsResent?: typeof FIELDS_REJECTED;
	readonly followers?: number;
	readonly following?: number;
	readonly totalLikes?: number;
	readonly videoCount?: number;
}
/** What `user/info` says about the account itself (scope `user.info.profile`, #1871); a field the service left out is absent. */
export interface TikTokAccountProfile {
	/** `bio_description`, as TikTok gave it (not trimmed); empty when the person wrote none. */
	readonly bio: string;
	readonly verified?: boolean;
	/** `profile_web_link`: the address of the profile page on tiktok.com, only an `https:` address. */
	readonly link?: string;
	/** TikTok refused the request that names the profile fields (or its scope), so no field came back. */
	readonly refused?: true;
}
/** A TikTok connection as the token calls need it: its open_id and, through the auth relay, its device key. */
export interface TikTokConnection {
	readonly openId: string;
	readonly relay?: RelayDevice;
}
export interface TikTokOptions extends ClientOptions {
	/** Get Post Status takes 30 requests a minute: a look every 5 seconds for up to 10 minutes. */
	readonly poll?: { interval: number; attempts: number };
	readonly wait?: (ms: number) => Promise<void>;
}

export class TikTok {
	readonly #app: TikTokApp;
	readonly #fetch: Fetcher;
	readonly ep: Endpoints;
	readonly #now: () => number;
	readonly #poll: { interval: number; attempts: number };
	readonly #wait: (ms: number) => Promise<void>;
	constructor(app: TikTokApp, options: TikTokOptions = {}) {
		const env = options.env ?? process.env;
		this.#app = app;
		this.#fetch = guardedFetch(options.fetch, env);
		this.ep = endpoints("tiktok", env);
		this.#now = options.now ?? Date.now;
		this.#poll = options.poll ?? { interval: 5_000, attempts: 120 };
		this.#wait = options.wait ?? sleep;
	}

	/** PKCE pair for one sign-in: TikTok takes the challenge as hex SHA-256, not base64url. */
	static pkce(
		random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(48)),
	) {
		const verifier = Buffer.from(random()).toString("base64url");
		return {
			verifier,
			challenge: createHash("sha256").update(verifier).digest("hex"),
		};
	}

	/** The relay of the built-in app client, or undefined for your own app. */
	get relay(): AuthRelay | undefined {
		return "relay" in this.#app ? this.#app.relay : undefined;
	}

	#own(): { clientKey: string; clientSecret: string } {
		if ("relay" in this.#app)
			throw new PublishError(
				"bad_params",
				"the built-in TikTok app signs in through the auth relay",
			);
		return this.#app;
	}

	/**
	 * The consent address. Both apps are TikTok desktop apps: TikTok sends the browser to this daemon's one-time server and
	 * checks this sign-in's PKCE verifier at the token call. The built-in app's address comes from the relay (it knows the
	 * client key).
	 */
	authorizeUrl(options: {
		redirectUri: string;
		state: string;
		challenge: string;
		directPost?: boolean;
	}): string {
		if (this.relay)
			return this.relay.authorizeUrl("tiktok", {
				loopback: options.redirectUri,
				state: options.state,
				challenge: options.challenge,
				...(options.directPost ? { directPost: true } : {}),
			});
		const scopes = options.directPost ? TIKTOK_DIRECT_SCOPES : TIKTOK_SCOPES;
		return withQuery(this.ep.authorize, {
			client_key: this.#own().clientKey,
			scope: scopes.join(","),
			redirect_uri: options.redirectUri,
			state: options.state,
			response_type: "code",
			code_challenge: options.challenge,
			code_challenge_method: "S256",
		}).toString();
	}

	#send(url: string, init: RequestInit, doing: string): Promise<Response> {
		return answered(
			() => this.#fetch(url, init),
			(error) => unanswered("network", doing, "TikTok", error),
		);
	}

	/** A form request of your own app: TikTok's token and revoke endpoints ask for its key and secret. */
	#form(params: Record<string, string>) {
		const own = this.#own();
		return {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				client_key: own.clientKey,
				client_secret: own.clientSecret,
				...params,
			}),
		};
	}

	/** The token endpoint's answer: TikTok's own (your app), or the relay's (built-in app; it holds the secret). */
	async #answer(
		params: Record<string, string>,
		doing: string,
	): Promise<{
		ok: boolean;
		status: number;
		v: Record<string, unknown>;
		facts: ServiceFacts;
	}> {
		const relay = this.relay;
		if (relay) {
			const r =
				params.grant_type === "authorization_code"
					? await relay.post("tiktok", "token", {
							code: params.code as string,
							code_verifier: params.code_verifier as string,
							port: params.port as string,
							device_key_hash: params.device_key_hash as string,
						})
					: await relay.post("tiktok", "refresh", {
							sealed_refresh_token: params.refresh_token as string,
							open_id: params.open_id as string,
							device_key: params.device_key as string,
						});
			const word = r.ok ? undefined : relayErrorCode(r.body);
			const facts = relayFacts(r.status, word);
			if (word && SIGN_IN_REFUSALS.has(word))
				throw refusedWith(
					"login_failed",
					`${doing}: the auth relay refused this sign-in (${factsText(facts)}); connect again`,
					facts,
					{ why: "refused", retry: "after_fix" },
				);
			if (word === "bad_binding")
				throw refusedWith(
					"token_rejected",
					`${doing}: the auth relay does not know this connection on this device (${factsText(facts)}); connect the channel again`,
					facts,
				);
			// the relay hands the refresh token out only sealed; it is this connection's refresh token from here on
			return {
				ok: r.ok,
				status: r.status,
				v: { ...r.body, refresh_token: r.body.sealed_refresh_token },
				facts,
			};
		}
		const init = this.#form(params);
		const response = await this.#send(this.ep.token, init, doing);
		const { body: v } = await readAnswer(response);
		return {
			ok: response.ok,
			status: response.status,
			v,
			facts: tikTokFacts(response, v, this.ep.token, init),
		};
	}

	async #tokens(
		params: Record<string, string>,
		doing: string,
	): Promise<TikTokTokens> {
		const { ok, status, v, facts } = await this.#answer(params, doing);
		const ended =
			v.error === "invalid_grant" || relayErrorCode(v) === "token_rejected";
		if (!ok && (ended || status === 400))
			throw refusedWith(
				"token_rejected",
				`${doing}: ${ended ? "the connection ended (revoked or expired; " : "the service refused the request for a token ("}${factsText(facts)}); connect the channel again`,
				facts,
				{ why: ended ? "refused" : "unmapped", retry: "after_fix" },
			);
		// TikTok's token endpoint can also refuse with HTTP 200 and an `error` word
		if (!ok || (typeof v.error === "string" && !v.access_token))
			throw ok
				? refusal("bad_answer", doing, facts, tikTokMeaning(facts.reason))
				: statusError(status, doing, facts);
		if (
			typeof v.access_token !== "string" ||
			typeof v.refresh_token !== "string" ||
			typeof v.open_id !== "string"
		)
			throw refusedWith(
				"bad_answer",
				`${doing}: the answer had no token (HTTP ${status})`,
				facts,
			);
		const scopes = String(v.scope ?? "")
			.split(",")
			.map((scope) => scope.trim())
			.filter(Boolean);
		// A refresh rotates the token even when permissions have changed. The caller must be able to save it and
		// use the remaining grants (e.g. video.list). Check each posting operation with the refreshed scopes.
		if (
			params.grant_type === "authorization_code" &&
			!scopes.includes("video.upload")
		)
			throw new PublishError(
				"scope_missing",
				`${doing}: video.upload was not granted; connect again and leave it ticked`,
			);
		const seconds = Number(v.refresh_expires_in);
		return {
			accessToken: v.access_token,
			refreshToken: v.refresh_token,
			openId: v.open_id,
			scopes,
			...(Number.isFinite(seconds) && seconds > 0
				? {
						refreshExpiresAt: new Date(
							this.#now() + seconds * 1000,
						).toISOString(),
					}
				: {}),
		};
	}

	exchangeCode(options: {
		code: string;
		verifier: string;
		redirectUri: string;
	}) {
		return this.#tokens(
			{
				code: options.code,
				grant_type: "authorization_code",
				redirect_uri: options.redirectUri,
				code_verifier: options.verifier,
			},
			"TikTok sign-in",
		);
	}

	/**
	 * The built-in app's sign-in: the relay adds the client secret, TikTok checks this sign-in's verifier, and the refresh
	 * token comes back sealed to the connection's open_id and this new random device key (only its hash is sent).
	 */
	exchangeRelayCode(options: {
		code: string;
		verifier: string;
		redirectUri: string;
		deviceKey: string;
	}) {
		return this.#tokens(
			{
				code: options.code,
				grant_type: "authorization_code",
				code_verifier: options.verifier,
				port: new URL(options.redirectUri).port,
				device_key_hash: createHash("sha256")
					.update(options.deviceKey)
					.digest("base64url"),
			},
			"TikTok sign-in",
		);
	}

	/** The relay's fields that open a sealed refresh token; your own app needs none. */
	#device(connection?: TikTokConnection): Record<string, string> {
		if (!this.relay) return {};
		if (!connection?.relay)
			throw new PublishError(
				"token_rejected",
				"this TikTok connection has no device key for the auth relay; connect the channel again",
			);
		return {
			open_id: connection.openId,
			device_key: connection.relay.deviceKey,
		};
	}

	/** TikTok may answer a new refresh token: the caller saves what comes back before it does anything else. */
	async refresh(refreshToken: string, connection?: TikTokConnection) {
		return this.#tokens(
			{
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				...this.#device(connection),
			},
			"TikTok token refresh",
		);
	}

	/**
	 * Ends the connection on TikTok's side. Your own app: a refresh, then the revoke of that access token. The built-in
	 * app: the relay opens the sealed refresh token and does both, so the relay never revokes a token it was only named.
	 * A failure throws with its cause: the caller says it and still deletes the token here.
	 */
	async disconnect(
		refreshToken: string,
		connection: TikTokConnection,
	): Promise<true> {
		const doing = "TikTok revocation";
		const relay = this.relay;
		if (relay) {
			const r = await relay.post("tiktok", "revoke", {
				sealed_refresh_token: refreshToken,
				...this.#device(connection),
			});
			if (r.ok && r.body.revoked === true) return true;
			const facts = relayFacts(r.status, relayErrorCode(r.body));
			throw refusal("refused", doing, facts, undefined);
		}
		const { accessToken } = await this.refresh(refreshToken);
		const init = {
			...this.#form({ token: accessToken }),
			redirect: "error" as const,
		};
		const r = await this.#send(this.ep.revoke, init, doing);
		if (r.ok) return true;
		const facts = tikTokFacts(
			r,
			(await readAnswer(r)).body,
			this.ep.revoke,
			init,
		);
		throw refusal("refused", doing, facts, tikTokMeaning(facts.reason));
	}

	/** The data of an API answer; its error code says what went wrong (and no text of the service leaves). */
	async #api(
		path: string,
		accessToken: string,
		body: unknown,
		doing: string,
	): Promise<Record<string, unknown>> {
		const url = `${this.ep.api}${path}`;
		const init = {
			method: body === undefined ? "GET" : "POST",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"Content-Type": "application/json; charset=UTF-8",
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		};
		const response = await this.#send(url, init, doing);
		const { body: json, unreadable } =
			path === STATUS_PATH
				? await statusAnswer(response)
				: await readAnswer(response);
		const code = (json.error as { code?: unknown } | undefined)?.code;
		if (code !== "ok" || !json.data || typeof json.data !== "object") {
			const service = tikTokFacts(response, json, url, init);
			const numbers = factsText(service);
			// a missing scope answers 401 too: the code tells the two apart, so it comes first
			if (code === "scope_not_authorized")
				throw refusedWith(
					"scope_missing",
					`${doing}: the connection lacks a scope this needs (${numbers}); connect the channel again with it granted`,
					service,
				);
			if (response.status === 401 || code === "access_token_invalid")
				throw refusedWith(
					"token_rejected",
					`${doing}: the service refused the connection (${numbers}); connect the channel again`,
					service,
				);
			if (response.status === 429 || code === "rate_limit_exceeded")
				throw refusedWith(
					"rate_limited",
					`${doing}: the service asked to wait (${numbers}); try later`,
					service,
				);
			if (response.status >= 500)
				throw refusedWith(
					"service_error",
					`${doing}: the service failed (${numbers})`,
					service,
				);
			const word = typeof code === "string" ? code : undefined;
			// the service's own code stays on the error (a fixed word such as `invalid_params`) so a caller can tell a request
			// that named a field TikTok does not know from any other refusal
			throw Object.assign(
				unreadable || !word || word === "ok"
					? refusedWith(
							"bad_request",
							`${doing}: the service's answer could not be read (${numbers})`,
							service,
							{ why: "unreadable", retry: "cause_unknown" },
						)
					: refusal("bad_request", doing, service, tikTokMeaning(word)),
				{ tiktokCode: word },
			);
		}
		return json.data as Record<string, unknown>;
	}

	/** What `user/info` says about these fields. */
	async #user(
		accessToken: string,
		fields: string,
		doing: string,
	): Promise<Record<string, unknown>> {
		const path = `/user/info/?fields=${fields}`;
		const data = await this.#api(path, accessToken, undefined, doing);
		return (data.user ?? {}) as Record<string, unknown>;
	}

	/** The username identifies the same account across TikTok apps. Display names need not be unique. */
	async bindingUsername(accessToken: string, openId: string): Promise<string> {
		const user = await this.#user(
			accessToken,
			"open_id,username",
			"TikTok account verification",
		);
		if (
			user.open_id !== openId ||
			typeof user.username !== "string" ||
			!user.username
		)
			throw new PublishError(
				"identity_mismatch",
				"TikTok could not confirm the selected channel's username.",
			);
		return user.username;
	}

	async identity(
		accessToken: string,
	): Promise<{ openId: string; title: string }> {
		const user = await this.#user(
			accessToken,
			"open_id,display_name",
			"TikTok account lookup",
		);
		if (typeof user.open_id !== "string")
			throw new PublishError(
				"bad_answer",
				"TikTok account lookup: no account came back",
			);
		return {
			openId: user.open_id,
			title: String(user.display_name || "TikTok"),
		};
	}

	async creatorInfo(accessToken: string): Promise<TikTokCreatorInfo> {
		return parseTikTokCreatorInfo(
			await this.#api(
				"/post/publish/creator_info/query/",
				accessToken,
				{},
				"TikTok creator info",
			),
		);
	}

	/** The export page needs the current choices before the person can pick a privacy level. */
	async directPostCreator(
		fresh: Pick<TikTokTokens, "accessToken" | "scopes">,
	): Promise<TikTokCreatorInfo> {
		const missing = oauth.tiktokDirectPostScopes.find(
			(scope) => !fresh.scopes.includes(scope),
		);
		if (missing)
			throw new PublishError(
				"scope_missing",
				`TikTok Direct Post needs ${missing}. Reconnect the channel with Direct Post enabled and grant that permission.`,
			);
		return this.creatorInfo(fresh.accessToken);
	}

	/** Check grants before querying the account. Never cache creator settings across reviews or a scheduled send. */
	async preflight(
		fresh: Pick<TikTokTokens, "accessToken" | "scopes">,
		options: TikTokPostOptions,
		durationSeconds?: number,
	): Promise<TikTokCreatorInfo | undefined> {
		if (options.mode === "inbox") {
			if (!fresh.scopes.includes("video.upload"))
				throw new PublishError(
					"scope_missing",
					"TikTok inbox needs video.upload. Reconnect the channel with this permission granted.",
				);
			return;
		}
		const creator = await this.directPostCreator(fresh);
		const problems = tikTokProblems(options, durationSeconds, creator);
		if (problems.length)
			throw new PublishError("bad_params", problems.join("; "));
		return creator;
	}

	/**
	 * The counts of the account's own videos by id (Display API video.query, scope video.list). `scope_missing` when the
	 * token lacks the scope (a person may leave it unticked); a video TikTok no longer lists is `gone`.
	 */
	async videoStats(
		accessToken: string,
		videoId: string,
	): Promise<
		| { views?: number; likes?: number; comments?: number; shares?: number }
		| "scope_missing"
		| "gone"
	> {
		let data: Record<string, unknown>;
		try {
			data = await this.#api(
				"/video/query/?fields=id,view_count,like_count,comment_count,share_count",
				accessToken,
				{ filters: { video_ids: [videoId] } },
				"TikTok video stats",
			);
		} catch (error) {
			if (
				error instanceof PublishError &&
				(error.code === "token_rejected" ||
					error.code === "scope_missing" ||
					/scope/.test(error.failure?.service?.reason ?? ""))
			)
				return "scope_missing";
			throw error;
		}
		const v = listOf(data.videos).find((x) => x?.id === videoId);
		if (!v) return "gone";
		return defined({
			views: numberOf(v.view_count),
			likes: numberOf(v.like_count),
			comments: numberOf(v.comment_count),
			shares: numberOf(v.share_count),
		});
	}

	/**
	 * The account's own videos, newest first, with their counts (Display API `video/list`, scope `video.list`; the counts
	 * come with the list, so no `video/query` is needed). Pages of 20 up to `limit`; `complete` says the list reached its
	 * end. A connection without the scope throws `scope_missing`.
	 */
	async videoList(
		accessToken: string,
		limit = TIKTOK_SYNC_MAX_VIDEOS,
	): Promise<{
		videos: TikTokVideo[];
		complete: boolean;
		/** TikTok refused the request with the added fields (#1766), so the list was asked again without them. */
		fieldsResent?: typeof FIELDS_REJECTED;
	}> {
		const videos: TikTokVideo[] = [];
		const asked = new Set<number>();
		let cursor: number | undefined;
		let fields = `${LIST_FIELDS},${LIST_EXTRA_FIELDS}`;
		const listed = (complete: boolean) => ({
			videos,
			complete,
			...(fields === LIST_FIELDS
				? { fieldsResent: FIELDS_REJECTED as typeof FIELDS_REJECTED }
				: {}),
		});
		const positive = (v: unknown) => countOf(v) || undefined;
		while (videos.length < limit) {
			const ask = () =>
				this.#api(
					`/video/list/?fields=${fields}`,
					accessToken,
					{ max_count: LIST_PAGE, ...(cursor === undefined ? {} : { cursor }) },
					"TikTok video list",
				);
			let data: Record<string, unknown>;
			try {
				data = await ask();
			} catch (error) {
				// only TikTok's `invalid_params` (a field it does not know) is sent again without the fields added since #1766;
				// any other refusal stays what it is, on any page. A failure of a later page does not change the fields of the
				// list unless it is that one
				if (!isInvalidParams(error) || fields === LIST_FIELDS) throw error;
				fields = LIST_FIELDS;
				data = await ask();
			}
			const before = videos.length;
			for (const item of listOf(data.videos)) {
				const v = item as Record<string, unknown>;
				const id =
					typeof v.id === "string" || typeof v.id === "number"
						? String(v.id)
						: "";
				if (!id || videos.some((x) => x.id === id)) continue;
				if (videos.length >= limit) break;
				const created = positive(v.create_time);
				videos.push({
					id,
					title: textOf(v.title),
					description: textOf(v.video_description),
					...defined({
						createdAt: created
							? new Date(created * 1000).toISOString()
							: undefined,
						shareUrl: httpsOf(v.share_url),
						coverUrl: httpsOf(v.cover_image_url),
						durationSeconds: countOf(v.duration),
						height: positive(v.height),
						width: positive(v.width),
						isAigc: typeof v.is_aigc === "boolean" ? v.is_aigc : undefined,
						embedLink: httpsOf(v.embed_link),
					}),
					values: defined({
						views: countOf(v.view_count),
						likes: countOf(v.like_count),
						comments: countOf(v.comment_count),
						shares: countOf(v.share_count),
					}),
				});
			}
			const next = Number(data.cursor);
			if (data.has_more !== true) return listed(true);
			// a cursor already asked for, or a page that added nothing, would ask forever
			if (!Number.isFinite(next) || videos.length === before || asked.has(next))
				return listed(false);
			asked.add(next);
			cursor = next;
		}
		return listed(false);
	}

	/**
	 * What the account says about itself (`user/info`, scope `user.info.profile`, #1871): the bio, the verified mark and
	 * the profile link, to be shown in the channel settings and nowhere else. Only for a connection whose granted `scopes`
	 * include the scope: without it TikTok refuses the whole call, so nothing is asked (the caller says why). If TikTok
	 * refuses the request all the same (`invalid_params`, or `scope_not_authorized`), the answer is `{refused: true}`:
	 * the fields can never take the connection or a profile refresh away. Any other failure (a rejected token, a limit) throws.
	 */
	async accountProfile(
		accessToken: string,
		scopes: readonly string[],
	): Promise<TikTokAccountProfile | "scope_missing"> {
		if (!scopes.includes(TIKTOK_PROFILE_SCOPE)) return "scope_missing";
		let user: Record<string, unknown>;
		try {
			user = await this.#user(
				accessToken,
				USER_PROFILE_FIELDS,
				"TikTok profile",
			);
		} catch (error) {
			if (
				isInvalidParams(error) ||
				(error instanceof PublishError && error.code === "scope_missing")
			)
				return { bio: "", refused: true };
			throw error;
		}
		const link = textOf(user.profile_web_link);
		return {
			bio: textOf(user.bio_description),
			...(typeof user.is_verified === "boolean"
				? { verified: user.is_verified }
				: {}),
			...(isHttpsUrl(link) ? { link } : {}),
		};
	}

	/**
	 * The account's own numbers (`user/info`, scope `user.info.stats`, ONE request): the follower count and, since #1766,
	 * the accounts it follows, the likes of all its videos and its video count, which the same scope allows. `scope_missing`
	 * when the connection lacks the scope. If TikTok refuses the request for naming the added fields, it is asked again
	 * for the follower count alone, so they can never take it away.
	 */
	async accountStats(accessToken: string): Promise<TikTokAccountStats> {
		const ask = (fields: string) =>
			this.#user(accessToken, fields, "TikTok follower count");
		let user: Record<string, unknown>;
		let fieldsResent: typeof FIELDS_REJECTED | undefined;
		try {
			user = await ask(USER_STATS_FIELDS);
		} catch (error) {
			if (!isInvalidParams(error)) throw error;
			fieldsResent = FIELDS_REJECTED;
			user = await ask("follower_count");
		}
		return defined({
			fieldsResent,
			followers: countOf(user.follower_count),
			following: countOf(user.following_count),
			totalLikes: countOf(user.likes_count),
			videoCount: countOf(user.video_count),
		});
	}

	/** Sends the file to the account's inbox as a draft. */
	inbox(
		accessToken: string,
		data: Payload,
		onProgress: (bytes: number) => void,
		beforeTransfer?: () => void,
	) {
		return this.#transfer(
			{
				path: "/post/publish/inbox/video/init/",
				extra: {},
				done: ["SEND_TO_USER_INBOX", "PUBLISH_COMPLETE"],
			},
			accessToken,
			data,
			onProgress,
			beforeTransfer,
		);
	}

	/** Posts the file to the profile with the settings the person reviewed. */
	directPost(
		accessToken: string,
		post: { title: string; settings: DirectPostSettings },
		data: Payload,
		onProgress: (bytes: number) => void,
		beforeTransfer?: () => void,
	) {
		const s = post.settings;
		return this.#transfer(
			{
				path: "/post/publish/video/init/",
				extra: {
					post_info: {
						title: post.title,
						privacy_level: s.privacyLevel,
						disable_comment: !s.allowComment,
						disable_duet: !s.allowDuet,
						disable_stitch: !s.allowStitch,
						brand_content_toggle: s.brandContentToggle === true,
						brand_organic_toggle: s.brandOrganicToggle === true,
						...(s.videoCoverTimestampMs !== undefined
							? { video_cover_timestamp_ms: s.videoCoverTimestampMs }
							: {}),
						...(s.isAiGenerated ? { is_aigc: true } : {}),
					},
				},
				done: ["PUBLISH_COMPLETE"],
			},
			accessToken,
			data,
			onProgress,
			beforeTransfer,
		);
	}

	async #transfer(
		kind: { path: string; extra: Record<string, unknown>; done: string[] },
		accessToken: string,
		data: Payload,
		onProgress: (bytes: number) => void,
		beforeTransfer?: () => void,
	): Promise<{ publishId: string; postId?: string }> {
		const size = data.size;
		const chunk = size <= ONE_CHUNK_MAX ? size : CHUNK;
		const count = Math.floor(size / chunk);
		let init: Record<string, unknown>;
		try {
			init = await atStep("start", () =>
				this.#api(
					kind.path,
					accessToken,
					{
						...kind.extra,
						source_info: {
							source: "FILE_UPLOAD",
							video_size: size,
							chunk_size: chunk,
							total_chunk_count: count,
						},
					},
					"TikTok upload",
				),
			);
		} catch (error) {
			if (error instanceof PublishError && error.code === "bad_request")
				throw new PublishError(
					"upload_not_started",
					`${error.message}; nothing was sent`,
					false,
					error.failure,
				);
			throw error;
		}
		const { publish_id: publishId, upload_url: uploadUrl } = init;
		if (typeof publishId !== "string" || typeof uploadUrl !== "string")
			throw noAddress("no upload address came back");
		let target: URL;
		try {
			target = new URL(uploadUrl);
		} catch {
			// the address itself is not shown: it carries the upload's token
			throw noAddress("bad upload address");
		}
		if (
			(target.protocol !== "https:" && !this.ep.fake) ||
			!this.ep.uploadHost(target.host)
		)
			throw noAddress("the upload address was not the service's");
		/** What the last chunk was answered, kept for the case that the status never says how it ended. */
		let sent: ServiceFacts | undefined;
		for (let i = 0; i < count; i++) {
			const last = i === count - 1;
			const start = i * chunk;
			const end = last ? size : start + chunk;
			let response: Response | null = null;
			let lastUploadError: PublishError | undefined;
			// Once the final PUT starts, TikTok may already have the complete video. Resolve an ambiguous
			// acknowledgement through the publish id. Never replay the last chunk.
			for (let attempt = 0; attempt < (last ? 1 : 3); attempt++) {
				const body = new Uint8Array(await data.read(start, end - start));
				beforeTransfer?.();
				try {
					response = await this.#fetch(uploadUrl, {
						method: "PUT",
						redirect: "error",
						headers: {
							"Content-Type": "video/mp4",
							"Content-Range": `bytes ${start}-${end - 1}/${size}`,
						},
						body,
					});
				} catch (error) {
					if (error instanceof PublishError) lastUploadError = error;
					sent = { name: "TikTok", network: networkWord(error) };
					response = null;
				}
				if (response) sent = serviceFacts("TikTok", response);
				// TikTok asks for the same chunk again after a server error
				if (response && response.status < 500) break;
			}
			if (last && response?.status !== 201) break;
			if (!response || response.status !== (last ? 201 : 206))
				throw new PublishError(
					"upload_failed",
					`TikTok upload: the service did not take part ${i + 1} of ${count} of the file (${sent?.network ? `no answer: ${sent.network}` : factsText(sent)}); nothing was posted${lastUploadError?.code === "rate_limited" ? "; try again later" : ""}`,
					false,
					{
						step: "transfer",
						why: !response
							? "no_answer"
							: response.status >= 500
								? "service_failed"
								: "unmapped",
						published: "no",
						retry:
							!response || response.status >= 500 ? "later" : "cause_unknown",
						...(sent ? { service: sent } : {}),
					},
				);
			onProgress(end);
		}
		/** What the status calls said last: the state, or why the last look failed. */
		let check: FailureCheck | undefined;
		let checkError: PublishError | undefined;
		for (let n = 0; n < this.#poll.attempts; n++) {
			let status: Record<string, unknown>;
			try {
				await this.#wait(this.#poll.interval);
				status = await this.#api(
					STATUS_PATH,
					accessToken,
					{ publish_id: publishId },
					"TikTok status",
				);
			} catch (error) {
				checkError =
					error instanceof PublishError
						? error
						: unanswered("network", "TikTok status", "TikTok", error);
				check = checkError.failure?.service
					? { service: checkError.failure.service }
					: undefined;
				if (
					error instanceof PublishError &&
					[
						"token_rejected",
						"scope_missing",
						"rate_limited",
						"canceled",
					].includes(error.code)
				)
					break;
				continue;
			}
			checkError = undefined;
			const state = wordOf(status.status, /^[A-Z_]{1,40}$/);
			check = state ? { state } : undefined;
			if (kind.done.includes(String(status.status))) {
				const first = listOf(status.publicaly_available_post_id)[0];
				const postId = wordOf(first, /^[1-9]\d{0,18}$/);
				return postId && BigInt(postId) <= 9_223_372_036_854_775_807n
					? { publishId, postId }
					: { publishId };
			}
			if (status.status === "FAILED") {
				const reason = serviceFacts(
					"TikTok",
					undefined,
					{ reason: status.fail_reason },
					[accessToken, publishId],
				);
				const meaning = tikTokMeaning(reason.reason);
				throw new PublishError(
					"upload_failed",
					`TikTok upload: TikTok could not process the video${
						meaning
							? `: ${meaning.text} (${reason.reason})`
							: reason.reason
								? ` and gave a reason that has no documented meaning in Fishcut (${reason.reason})`
								: " and gave no reason"
					}; nothing was posted`,
					false,
					{
						step: "processing",
						why: meaning ? "refused" : "unmapped",
						published: "no",
						retry: meaning?.retry ?? "cause_unknown",
						service: reason,
						check: { state: "FAILED" },
					},
				);
			}
		}
		throw new PublishError(
			"upload_uncertain",
			`TikTok upload: could not confirm the final status (${
				checkError
					? `the last status check failed: ${checkError.message}`
					: check?.state
						? `the last status was ${check.state}`
						: "the status answers named no state"
			}). Check TikTok before taking any further action. Do not resend.`,
			true,
			{
				step: "confirm",
				why: "unconfirmed",
				published: "unknown",
				...(sent && sent.httpStatus !== 201 ? { service: sent } : {}),
				...(check ? { check } : {}),
			},
		);
	}
}
