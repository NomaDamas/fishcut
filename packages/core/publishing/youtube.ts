// YouTube (Data API v3): sign-in with a Google Desktop OAuth client (authorization code + PKCE, back to a one-time server
// on 127.0.0.1), a refresh token that stays in the vault, and the resumable upload. Request shape from
// https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol (2026-11); the tests run against a fake
// server (test/fake-platform-server.ts); a real upload waits for the person's request.

import { defined, type Json, truthy } from "../kernel/index.ts";
import { CAPTION_MAX_CHARS } from "./analysis.ts";
import {
	type Endpoints,
	endpoints,
	type Fetcher,
	guardedFetch,
} from "./endpoints.ts";
import {
	factsText,
	type PublishFailure,
	type ServiceFacts,
} from "./failure.ts";
import { googleFacts, googleMeaning, refusalReasons } from "./google-errors.ts";
import { type GoogleApp, GoogleOAuth } from "./google-oauth.ts";
import {
	answered,
	httpsOf,
	listOf,
	networkWord,
	numberOf,
	readAnswer,
	readJson,
	refusal,
	serviceFacts,
	statusError,
	textOf,
	totalOf,
	unanswered,
	withQuery,
	wordOf,
} from "./http.ts";
import { type Payload, PublishError } from "./types.ts";
import {
	YOUTUBE_MANAGE_SCOPE,
	YOUTUBE_UPLOAD_SCOPE,
	type YouTubeAction,
} from "./youtube-action.ts";
import { manageVideo, unknownWrite } from "./youtube-manage.ts";

export {
	parseYouTubeAction,
	YOUTUBE_MANAGE_SCOPE,
	type YouTubeAction,
} from "./youtube-action.ts";

/**
 * What every YouTube sign-in asks. `yt-analytics.readonly` (#1771) lets the sync read the Reporting API (thumbnail
 * impressions and click-through rate). The Google Cloud console shows it as NOT sensitive (checked when it was added to the
 * consent screen, 2026-11-25), so asking it of everyone does not change the built-in client's verification. A connection
 * made before this scope was asked lacks it and is told to connect again (`needs_reconnect`, quietly: the sync is not
 * `partial` for it).
 */
export const YOUTUBE_ANALYTICS_SCOPE =
	"https://www.googleapis.com/auth/yt-analytics.readonly";
export const YOUTUBE_SCOPES = `${YOUTUBE_UPLOAD_SCOPE} https://www.googleapis.com/auth/youtube.readonly ${YOUTUBE_ANALYTICS_SCOPE}`;
/**
 * Revenue (#1771): asked only when the person chooses it at connect time (`authorizeUrl` with `revenue`), never by
 * default. The Google Cloud console shows it as sensitive and this app's client is not verified for it, so the consent
 * screen shows Google's unverified-app warning for those who choose it.
 */
export const YOUTUBE_MONETARY_SCOPE =
	"https://www.googleapis.com/auth/yt-analytics-monetary.readonly";
const CHUNK = 8 * 1024 * 1024;
const PRIVACY = ["private", "unlisted", "public"] as const;
const VIDEO_ID = /^[A-Za-z0-9_-]{5,64}$/;
/** The most uploads one sync lists (#1674): the same 500 the v1 channel listing took, about one quota unit per 50. */
export const YOUTUBE_SYNC_MAX_VIDEOS = 500;
/** Rows one Analytics "top videos" report returns at most; videos past them get no average numbers that run. */
export const YOUTUBE_REPORT_ROWS = 200;

export type YouTubeApp = GoogleApp;
export interface YouTubeMetadata {
	readonly title: string;
	readonly description: string;
	readonly tags: readonly string[];
	readonly categoryId: string;
	readonly privacyStatus: (typeof PRIVACY)[number];
	readonly madeForKids: boolean;
	readonly containsSyntheticMedia: boolean;
	readonly publishAt?: string;
}

/** One video as `videos.list` shows it to its owner (#1674). A field the service left out is absent. */
export interface YouTubeVideo {
	readonly id: string;
	readonly title: string;
	readonly publishedAt?: string;
	readonly thumbnailUrl?: string;
	readonly durationSeconds?: number;
	readonly privacyStatus?: (typeof PRIVACY)[number];
	/**
	 * What the same `videos.list` answer says in its `snippet` (#1766; no request changed, the part was already asked for):
	 * the description, the tags, the category id and the two languages. Each is absent when the answer left it out.
	 */
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly categoryId?: string;
	readonly defaultLanguage?: string;
	readonly defaultAudioLanguage?: string;
	readonly values: { views?: number; likes?: number; comments?: number };
}
/** What one listing of the channel's uploads read. `complete`: the listing reached the end of the uploads. */
export interface YouTubeUploads {
	readonly ids: readonly string[];
	readonly complete: boolean;
	/** The channel the token answers for. */
	readonly channelId: string;
	/** Absent when the channel hides its subscriber count. */
	readonly subscribers?: number;
	/** The channel's `statistics.viewCount` and `statistics.videoCount` from the same `channels.list` answer (#1766). */
	readonly totalViews?: number;
	readonly videoCount?: number;
}
export type ReportRefusal = "scope_missing" | "api_disabled";
/** Google uses a legacy reason or a google.rpc.ErrorInfo reason when an API is off. */
export function apiDisabled(body: Record<string, unknown>): boolean {
	if (
		refusalReasons(body).some(
			(reason) =>
				reason === "accessNotConfigured" || reason === "SERVICE_DISABLED",
		)
	)
		return true;
	const message = (body.error as { message?: unknown } | undefined)?.message;
	return (
		typeof message === "string" &&
		/\bAPI\b.{0,120}(?:has not been used|is disabled|has been disabled)/i.test(
			message,
		)
	);
}

/** The refusals that say "wait", not "you may not": a 403 with one of these reasons is a limit, which passes. */
const RATE_REASONS: ReadonlySet<string> = new Set([
	"quotaExceeded",
	"rateLimitExceeded",
	"userRateLimitExceeded",
	"RATE_LIMIT_EXCEEDED",
	"QUOTA_EXCEEDED",
]);

/** Throws `rate_limited` when a refusal's body says the cause is a quota or a rate limit. */
export function throwIfLimited(
	body: Record<string, unknown>,
	doing: string,
	service?: ServiceFacts,
): void {
	const reason = refusalReasons(body).find((r) => RATE_REASONS.has(r));
	if (reason)
		throw new PublishError(
			"rate_limited",
			`${doing}: the service asked to wait (${googleMeaning(reason)?.text ?? reason}); try later`,
			false,
			{ service: { name: "YouTube", reason, ...service } },
		);
}

/** The query of an Analytics report of the connected channel, from one day to another. */
export const reportQuery = (since: Date, until: Date) => ({
	ids: "channel==MINE",
	startDate: since.toISOString().slice(0, 10),
	endDate: until.toISOString().slice(0, 10),
});
/** An Analytics answer's column names and rows. */
export const reportTable = (body: Record<string, unknown>) => ({
	headers: listOf(body.columnHeaders).map((h) => String(h?.name ?? "")),
	rows: listOf(body.rows).filter((r): r is unknown[] => Array.isArray(r)),
});
interface Failed {
	body: Record<string, unknown>;
	service: ServiceFacts;
	error: PublishError;
}
/** Why the connection may not read a report; throws what is no refusal of the connection. */
function reportRefusal(response: Response, failed: Failed): ReportRefusal {
	if (response.status !== 403 && response.status !== 401) throw failed.error;
	throwIfLimited(failed.body, "YouTube analytics", failed.service);
	return apiDisabled(failed.body) ? "api_disabled" : "scope_missing";
}
const watched = (seconds: unknown, percent: unknown) =>
	defined({
		avgWatchSeconds: numberOf(seconds),
		retentionPercent: numberOf(percent),
	});
/** The signed-in channel in a `channels.list` answer. */
function ownChannel(body: Record<string, unknown>) {
	const first = listOf(body.items)[0];
	if (typeof first?.id !== "string")
		throw new PublishError(
			"no_channel",
			"this Google account has no YouTube channel",
		);
	return first;
}

/** A specific Analytics 400 for an unsupported report, with no service-supplied text retained. */
export class UnsupportedAnalyticsQuery extends PublishError {}
/** The counts of a video's `statistics`. */
const countsOf = (s: Record<string, unknown> | undefined) =>
	defined({
		views: numberOf(s?.viewCount),
		likes: numberOf(s?.likeCount),
		comments: numberOf(s?.commentCount),
	});
/** `PT1H2M3S` as seconds; undefined for anything else (a live stream may have none). */
function isoSeconds(value: unknown): number | undefined {
	const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(
		typeof value === "string" ? value : "",
	);
	if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return undefined;
	return (
		Number(m[1] ?? 0) * 86400 +
		Number(m[2] ?? 0) * 3600 +
		Number(m[3] ?? 0) * 60 +
		Number(m[4] ?? 0)
	);
}

export interface ClientOptions {
	readonly fetch?: Fetcher;
	readonly env?: NodeJS.ProcessEnv;
	readonly now?: () => number;
}

export class YouTube {
	readonly #fetch: Fetcher;
	readonly ep: Endpoints;
	readonly #now: () => number;
	readonly #oauth: GoogleOAuth;
	constructor(app: YouTubeApp, options: ClientOptions = {}) {
		const env = options.env ?? process.env;
		this.#fetch = guardedFetch(options.fetch, env);
		this.ep = endpoints("youtube", env);
		this.#now = options.now ?? Date.now;
		this.#oauth = new GoogleOAuth(
			app,
			this.ep,
			this.#fetch,
			this.#now,
			"YouTube",
			YOUTUBE_SCOPES,
		);
	}

	/** PKCE pair for one sign-in. */
	static pkce = GoogleOAuth.pkce;

	authorizeUrl(options: {
		redirectUri: string;
		state: string;
		challenge: string;
		/** Also ask the revenue permission (`YOUTUBE_MONETARY_SCOPE`); a person opts in, it is never a default. */
		revenue?: boolean;
		/** Opt in separately to managing existing videos, captions and comments. */
		manage?: boolean;
	}): string {
		const { revenue, manage, ...rest } = options;
		return this.#oauth.authorizeUrl({
			...rest,
			scope: [
				YOUTUBE_SCOPES,
				revenue && YOUTUBE_MONETARY_SCOPE,
				manage && YOUTUBE_MANAGE_SCOPE,
			]
				.filter(Boolean)
				.join(" "),
		});
	}

	/** Operate on a video already owned by the connected channel. Never starts or retries a video upload. */
	manage(
		accessToken: string,
		channelId: string,
		action: YouTubeAction,
		scopes?: readonly string[],
	): Promise<Record<string, Json>> {
		return manageVideo(
			channelId,
			action,
			scopes,
			this.#now,
			async (resource, params, write) => {
				const url = write?.upload
					? new URL(resource, this.ep.upload)
					: new URL(`${this.ep.api}/${resource}`);
				url.search = new URLSearchParams(params).toString();
				const headers = new Headers({ Authorization: `Bearer ${accessToken}` });
				if (write?.contentType) headers.set("Content-Type", write.contentType);
				if (write?.etag) headers.set("If-Match", write.etag);
				const init = {
					method: write?.method ?? "GET",
					headers,
					redirect: "error" as const,
					body: write?.body,
				};
				const response = await answered(
					() => this.#fetch(url.href, init),
					(error) => {
						const silent = unanswered("network", "YouTube", "YouTube", error);
						return write ? unknownWrite(silent) : silent;
					},
				);
				const json = await readJson(response);
				if (response.ok) return json;
				const service = googleFacts("YouTube", response, json, url, init);
				const refused = (code: string, message: string, more = {}) =>
					new PublishError(code, message, false, { ...more, service });
				if (write && (response.status >= 500 || response.status === 408))
					throw unknownWrite(statusError(response.status, "YouTube", service));
				throwIfLimited(json, "YouTube", service);
				if (apiDisabled(json))
					throw refused(
						"api_disabled",
						"Enable the YouTube Data API for the connected app",
					);
				const meaning = googleMeaning(service.reason);
				if (response.status === 403) {
					if (
						refusalReasons(json).some(
							(r) =>
								r === "insufficientPermissions" ||
								r === "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
						)
					)
						throw refused(
							"scope_missing",
							"YouTube denied the requested permission. Reconnect the channel with it enabled",
						);
					throw refused(
						"refused",
						`YouTube refused this operation (${meaning ? `${meaning.text}; ` : ""}${factsText(service)}). Check the video and channel in Studio`,
						{ why: meaning ? "refused" : "unmapped" },
					);
				}
				if (response.status === 412)
					throw refused(
						"refused",
						"The video changed. Review the current video before editing it",
					);
				throw meaning && response.status === 400
					? refusal("bad_request", "YouTube", service, meaning)
					: statusError(response.status, "YouTube", service);
			},
		);
	}

	async exchangeCode(options: {
		code: string;
		verifier: string;
		redirectUri: string;
	}) {
		return this.#oauth.exchangeCode(options);
	}

	refreshAccess(refreshToken: string): Promise<{
		accessToken: string;
		expiresAt: number;
		/** The scopes the connection holds, as the refresh answer says; absent when it does not. */
		scopes?: string[];
	}> {
		return this.#oauth.refreshAccess(refreshToken);
	}

	/** Ends the authorization; a failure throws with its cause and the caller still deletes the token here. */
	revoke(token: string): Promise<true> {
		return this.#oauth.revoke(token);
	}

	/** The channel the token belongs to. */
	async identity(
		accessToken: string,
	): Promise<{ channelId: string; title: string; description: string }> {
		const { response, failed } = await this.#get(
			`${this.ep.api}/channels?part=id,snippet&mine=true`,
			accessToken,
			"YouTube channel lookup",
		);
		if (failed) throw failed.error;
		const first = ownChannel(await readJson(response));
		return {
			channelId: first.id,
			title: String(first.snippet?.title ?? ""),
			description: String(first.snippet?.description ?? ""),
		};
	}

	/** Views, likes and comments of a video (Data API videos.list, part statistics; youtube.readonly). */
	async statistics(
		accessToken: string,
		videoId: string,
	): Promise<{ views?: number; likes?: number; comments?: number } | "gone"> {
		const { response, failed } = await this.#get(
			`${this.ep.api}/videos?part=statistics&id=${encodeURIComponent(videoId)}`,
			accessToken,
			"YouTube statistics",
		);
		if (failed) throw failed.error;
		const s = listOf((await readJson(response)).items)[0]?.statistics;
		return s ? countsOf(s) : "gone";
	}

	/**
	 * How much of the video people watched (Analytics API: averageViewPercentage, averageViewDuration). The connection's
	 * youtube.readonly reads it (docs/decisions.md 2026-11-04, checked on a real connection). A refusal for missing access
	 * is `scope_missing` (connect again), and an API switched off in the app client's project is `api_disabled`.
	 */
	async retention(
		accessToken: string,
		videoId: string,
		since: Date,
		now: Date = new Date(this.#now()),
	): Promise<
		| { avgWatchSeconds?: number; retentionPercent?: number }
		| "scope_missing"
		| "api_disabled"
	> {
		const { response, failed } = await this.#get(
			withQuery(`${this.ep.analytics}/reports`, {
				...reportQuery(since, now),
				metrics: "averageViewPercentage,averageViewDuration",
				filters: `video==${videoId}`,
			}),
			accessToken,
			"YouTube analytics",
		);
		if (failed) return reportRefusal(response, failed);
		const body = await readJson(response);
		const headers =
			(body.columnHeaders as { name?: string }[] | undefined) ?? [];
		const row = (body.rows as unknown[][] | undefined)?.[0];
		if (!row) return {};
		const at = (name: string) => {
			const v = Number(row[headers.findIndex((h) => h.name === name)]);
			return Number.isFinite(v) ? v : undefined;
		};
		return defined({
			avgWatchSeconds: at("averageViewDuration"),
			retentionPercent: at("averageViewPercentage"),
		});
	}

	/**
	 * One read: the answer, and for a refusal its body, its facts and the error that says them. A request without an answer
	 * throws.
	 */
	async #get(
		url: URL | string,
		accessToken: string,
		doing: string,
	): Promise<{ response: Response; failed?: Failed }> {
		const init = { headers: { Authorization: `Bearer ${accessToken}` } };
		const response = await answered(
			() => this.#fetch(url, init),
			(error) => unanswered("network", doing, "YouTube", error),
		);
		if (response.ok) return { response };
		const body = await readJson(response);
		const service = googleFacts("YouTube", response, body, url, init);
		const error = statusError(response.status, doing, service);
		return { response, failed: { body, service, error } };
	}

	/** A Data API read: the answer's JSON, or a PublishError that holds no token and none of the service's words. */
	async #data(
		url: URL | string,
		accessToken: string,
		doing: string,
	): Promise<Record<string, unknown>> {
		const { response, failed } = await this.#get(url, accessToken, doing);
		if (!failed) return readJson(response);
		if (response.status === 403) {
			throwIfLimited(failed.body, doing, failed.service);
			const { body, service } = failed;
			const text = JSON.stringify(body);
			const numbers = factsText(service);
			if (/quota|rateLimit/i.test(text))
				throw new PublishError(
					"rate_limited",
					`${doing}: the service asked to wait (${numbers}); try later`,
					false,
					{ service },
				);
			if (/insufficientPermissions/i.test(text))
				throw new PublishError(
					"scope_missing",
					`${doing}: the connection lacks a permission this needs (${numbers}); connect the channel again`,
					false,
					{ service },
				);
		}
		throw failed.error;
	}

	/**
	 * The channel's own uploads, newest first (#1674; the same read the v1 channel listing made): the uploads playlist
	 * `channels.list` names, read 50 at a time up to `limit`, about one quota unit a page. `complete` says the listing
	 * reached the end of the uploads, so a stored video it does not show is gone and not just past the limit.
	 */
	async uploads(
		accessToken: string,
		limit = YOUTUBE_SYNC_MAX_VIDEOS,
	): Promise<YouTubeUploads> {
		const channels = withQuery(`${this.ep.api}/channels`, {
			part: "id,contentDetails,statistics",
			mine: "true",
		});
		const first = ownChannel(
			await this.#data(channels, accessToken, "YouTube channel read"),
		);
		const stats = first.statistics;
		const out = {
			channelId: first.id,
			...defined({
				subscribers:
					stats?.hiddenSubscriberCount === true
						? undefined
						: totalOf(Number(stats?.subscriberCount)),
				totalViews: totalOf(stats?.viewCount),
				videoCount: totalOf(stats?.videoCount),
			}),
		};
		const playlist = first.contentDetails?.relatedPlaylists?.uploads;
		if (typeof playlist !== "string" || !playlist)
			return { ids: [], complete: true, ...out };
		const ids: string[] = [];
		let page: string | undefined;
		do {
			const url = withQuery(`${this.ep.api}/playlistItems`, {
				part: "contentDetails",
				playlistId: playlist,
				maxResults: "50",
				...truthy({ pageToken: page }),
			});
			const value = await this.#data(url, accessToken, "YouTube uploads read");
			page = textOf(value.nextPageToken) || undefined;
			const items = listOf(value.items);
			for (const [i, item] of items.entries()) {
				const id = wordOf(item?.contentDetails?.videoId, VIDEO_ID);
				if (!id || ids.includes(id)) continue;
				ids.push(id);
				if (ids.length >= limit)
					return { ids, complete: !page && i === items.length - 1, ...out };
			}
		} while (page);
		return { ids, complete: true, ...out };
	}

	/**
	 * Each video's title, publish time, length, picture address, public counts and who can see it (`videos.list`, 50 ids a
	 * call; one quota unit whichever parts it names). A video the service does not answer is not in the map.
	 */
	async videoDetails(
		accessToken: string,
		ids: readonly string[],
	): Promise<Map<string, YouTubeVideo>> {
		const out = new Map<string, YouTubeVideo>();
		const word = (x: unknown) => wordOf(x, /^[A-Za-z0-9_-]{1,35}$/);
		for (let i = 0; i < ids.length; i += 50) {
			const url = withQuery(`${this.ep.api}/videos`, {
				part: "snippet,statistics,contentDetails,status",
				id: ids.slice(i, i + 50).join(","),
				maxResults: "50",
			});
			const body = await this.#data(url, accessToken, "YouTube video details");
			for (const item of listOf(body.items)) {
				const v = item as {
					id?: unknown;
					snippet?: {
						title?: unknown;
						publishedAt?: unknown;
						description?: unknown;
						tags?: unknown;
						categoryId?: unknown;
						defaultLanguage?: unknown;
						defaultAudioLanguage?: unknown;
						thumbnails?: Record<string, { url?: unknown } | undefined>;
					};
					statistics?: Record<string, unknown>;
					contentDetails?: { duration?: unknown };
					status?: { privacyStatus?: unknown };
				};
				if (typeof v.id !== "string" || !VIDEO_ID.test(v.id)) continue;
				const thumbs = v.snippet?.thumbnails ?? {};
				const thumb = [thumbs.medium, thumbs.high, thumbs.default]
					.map((t) => httpsOf(t?.url))
					.find(Boolean);
				const published = Date.parse(String(v.snippet?.publishedAt ?? ""));
				// a video has at most 500 characters of tags; the bounds keep a strange answer from growing the file
				const tags = listOf(v.snippet?.tags)
					.filter((t): t is string => textOf(t).trim() !== "")
					.map((t) => t.trim().slice(0, 100))
					.slice(0, 50);
				out.set(v.id, {
					id: v.id,
					title: textOf(v.snippet?.title),
					...truthy({
						description: textOf(v.snippet?.description)
							.trim()
							.slice(0, CAPTION_MAX_CHARS),
						tags: tags.length > 0 && tags,
						categoryId: word(v.snippet?.categoryId),
						defaultLanguage: word(v.snippet?.defaultLanguage),
						defaultAudioLanguage: word(v.snippet?.defaultAudioLanguage),
						publishedAt:
							Number.isFinite(published) && new Date(published).toISOString(),
						thumbnailUrl: thumb,
					}),
					...defined({
						durationSeconds: isoSeconds(v.contentDetails?.duration),
						privacyStatus: PRIVACY.find((p) => p === v.status?.privacyStatus),
					}),
					values: countsOf(v.statistics),
				});
			}
		}
		return out;
	}

	/** An Analytics report of the connected channel: its column names and rows, or why the connection cannot read it. */
	async #report(
		accessToken: string,
		since: Date,
		params: Record<string, string>,
		doing: string,
	): Promise<{ headers: string[]; rows: unknown[][] } | ReportRefusal> {
		const url = withQuery(`${this.ep.analytics}/reports`, {
			...reportQuery(since, new Date(this.#now())),
			...params,
		});
		const { response, failed } = await this.#get(url, accessToken, doing);
		if (failed) {
			const error = failed.body.error as { message?: unknown } | undefined;
			if (
				response.status === 400 &&
				typeof error?.message === "string" &&
				/^The query is not supported(?:[.!]|$)/i.test(error.message)
			)
				throw new UnsupportedAnalyticsQuery(
					"bad_request",
					`${doing}: unsupported report combination`,
					false,
					{ service: failed.service },
				);
			return reportRefusal(response, failed);
		}
		return reportTable(await readJson(response));
	}

	/**
	 * One Analytics report of the connected channel as the service answers it (#1770): the column names and the rows, or why
	 * the connection cannot read it. `sync-insights.ts` says which reports a sync asks; each one goes through here, so a
	 * report the service refuses (HTTP 400 for a combination it does not allow) throws its own `bad_request` and takes
	 * nothing else with it.
	 */
	analyticsReport(
		accessToken: string,
		since: Date,
		params: Record<string, string>,
		doing: string,
	): Promise<{ headers: string[]; rows: unknown[][] } | ReportRefusal> {
		return this.#report(accessToken, since, params, doing);
	}

	/**
	 * What viewers watched, per video, in one report (the channel report "top videos": `dimensions=video`, sorted by views,
	 * at most `YOUTUBE_REPORT_ROWS` rows; no Data API quota): the average watch seconds and the average share of the video
	 * watched. `since` is the oldest listed video's day, so each row covers the video's whole life. `full`: the report
	 * filled its rows, so a video past them may still have numbers that this run does not read.
	 */
	async topVideos(
		accessToken: string,
		since: Date,
	): Promise<
		| {
				rows: Map<
					string,
					{ avgWatchSeconds?: number; retentionPercent?: number }
				>;
				full: boolean;
		  }
		| ReportRefusal
	> {
		const r = await this.#report(
			accessToken,
			since,
			{
				dimensions: "video",
				metrics: "views,averageViewPercentage,averageViewDuration",
				sort: "-views",
				maxResults: String(YOUTUBE_REPORT_ROWS),
			},
			"YouTube analytics",
		);
		if (typeof r === "string") return r;
		const at = (name: string) => r.headers.indexOf(name);
		const video = at("video");
		const rows = new Map<
			string,
			{ avgWatchSeconds?: number; retentionPercent?: number }
		>();
		for (const row of r.rows) {
			const id = row[video];
			if (typeof id !== "string" || rows.has(id)) continue;
			rows.set(
				id,
				watched(
					row[at("averageViewDuration")],
					row[at("averageViewPercentage")],
				),
			);
		}
		return { rows, full: r.rows.length >= YOUTUBE_REPORT_ROWS };
	}

	/**
	 * One video's audience-retention curve from the day it was published: the share of viewers still watching
	 * (`audienceWatchRatio`) at each part of the video (`elapsedVideoTimeRatio`), the report YouTube Studio draws. An empty
	 * report (a video too new to have one) is no points.
	 */
	async retentionCurve(
		accessToken: string,
		videoId: string,
		since: Date,
	): Promise<{ points: { elapsed: number; ratio: number }[] } | ReportRefusal> {
		if (!VIDEO_ID.test(videoId))
			throw new PublishError("bad_params", "YouTube analytics: not a video id");
		const r = await this.#report(
			accessToken,
			since,
			{
				filters: `video==${videoId}`,
				dimensions: "elapsedVideoTimeRatio",
				metrics: "audienceWatchRatio",
			},
			"YouTube retention",
		);
		if (typeof r === "string") return r;
		const elapsed = r.headers.indexOf("elapsedVideoTimeRatio");
		const ratio = r.headers.indexOf("audienceWatchRatio");
		return {
			points: r.rows.flatMap((row) => {
				const e = Number(row[elapsed]);
				const w = Number(row[ratio]);
				return Number.isFinite(e) && Number.isFinite(w)
					? [{ elapsed: e, ratio: w }]
					: [];
			}),
		};
	}

	/**
	 * The resumable upload. Throws `upload_not_started` before anything was sent (safe to retry), `upload_failed` when the
	 * service refused the file, and `upload_uncertain` (uncertain = true) when the video may exist: it is never repeated.
	 */
	async upload(
		accessToken: string,
		meta: YouTubeMetadata,
		data: Payload,
		onProgress: (bytes: number) => void,
		beforeTransfer?: () => void,
	): Promise<{ videoId: string }> {
		const auth = { Authorization: `Bearer ${accessToken}` };
		const address = `${this.ep.upload}?uploadType=resumable&part=snippet,status`;
		const opening = {
			method: "POST",
			headers: {
				...auth,
				"Content-Type": "application/json; charset=UTF-8",
				"X-Upload-Content-Type": "video/mp4",
				"X-Upload-Content-Length": String(data.size),
			},
			body: JSON.stringify({
				snippet: {
					title: meta.title,
					description: meta.description,
					tags: meta.tags,
					categoryId: meta.categoryId,
				},
				status: {
					privacyStatus: meta.privacyStatus,
					...(meta.publishAt ? { publishAt: meta.publishAt } : {}),
					selfDeclaredMadeForKids: meta.madeForKids,
					containsSyntheticMedia: meta.containsSyntheticMedia,
				},
			}),
		};
		const started = { step: "start", published: "no" } as const;
		const nothing = "; nothing was sent";
		const notStarted = (e: PublishError) => {
			e.failure = { ...e.failure, ...started };
			return e;
		};
		const start = await answered(
			() => this.#fetch(address, opening),
			(error) =>
				notStarted(
					unanswered(
						"upload_not_started",
						"YouTube upload",
						"YouTube",
						error,
						nothing,
					),
				),
		);
		if (!start.ok) {
			const { body } = await readAnswer(start);
			const service = googleFacts("YouTube", start, body, address, opening);
			const meaning = googleMeaning(service.reason);
			const limited = refusalReasons(body).some((r) => RATE_REASONS.has(r));
			// 401 is a broken connection; so is a 403 that names no other cause. Any other refusal is about this upload, and
			// connecting again would not change it
			const connection =
				start.status === 401 || (start.status === 403 && !service.reason);
			throw notStarted(
				refusal(
					limited
						? "quota"
						: service.reason === "insufficientPermissions"
							? "scope_missing"
							: connection
								? "token_rejected"
								: "upload_not_started",
					"YouTube upload",
					service,
					meaning ??
						(connection
							? {
									text: "the service refused the connection; connect the channel again",
									retry: "after_fix",
								}
							: undefined),
					nothing,
				),
			);
		}
		const badAddress = (what: string) =>
			new PublishError(
				"upload_not_started",
				`YouTube upload: ${what}${nothing}`,
				false,
				{
					...started,
					why: "unreadable",
					retry: "cause_unknown",
					service: serviceFacts("YouTube", start),
				},
			);
		const location = start.headers.get("location");
		let session: URL;
		try {
			session = new URL(location ?? "");
		} catch {
			// the address itself is not shown: it names the upload session
			throw badAddress("no upload address came back");
		}
		if (
			(session.protocol !== "https:" && !this.ep.fake) ||
			!this.ep.uploadHost(session.host)
		)
			throw badAddress("the upload address was not the service's");

		/**
		 * The video may exist, whatever the number: a refusal of the last part does not prove that YouTube kept nothing.
		 * https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol says which statuses end a session, not
		 * that no video was made.
		 */
		const unclear = (
			what: string,
			why: PublishFailure["why"],
			service?: ServiceFacts,
		) =>
			new PublishError(
				"upload_uncertain",
				`YouTube upload: ${what}; the video may exist, check the channel`,
				true,
				{ step: "transfer", why, published: "unknown", ...truthy({ service }) },
			);
		const broke = (error: unknown) =>
			unclear(`the connection broke (${networkWord(error)})`, "no_answer", {
				name: "YouTube",
				network: networkWord(error),
			});
		let offset = 0;
		let strikes = 0;
		while (offset < data.size) {
			const end = Math.min(offset + CHUNK, data.size);
			let result: Response | undefined;
			const body = new Uint8Array(await data.read(offset, end - offset));
			beforeTransfer?.();
			try {
				result = await this.#fetch(session.href, {
					method: "PUT",
					headers: {
						...auth,
						"Content-Type": "video/mp4",
						"Content-Range": `bytes ${offset}-${end - 1}/${data.size}`,
					},
					body,
				});
			} catch (error) {
				// the chunk may or may not have arrived: ask where the service is
				if (++strikes > 2) throw broke(error);
				try {
					result = await this.#fetch(session.href, {
						method: "PUT",
						headers: { ...auth, "Content-Range": `bytes */${data.size}` },
					});
				} catch (again) {
					throw broke(again);
				}
			}
			const service = serviceFacts("YouTube", result);
			if (result.status === 308) {
				const range = /^bytes=0-(\d+)$/.exec(result.headers.get("range") ?? "");
				const next = range ? Number(range[1]) + 1 : 0;
				if (!Number.isSafeInteger(next) || next > end || next < offset)
					throw unclear(
						"the service reported an impossible position",
						"unreadable",
						service,
					);
				if (next === offset && ++strikes > 2)
					throw unclear(
						"the service stopped taking the file",
						"unconfirmed",
						service,
					);
				if (next > offset) strikes = 0;
				offset = next;
				onProgress(offset);
				continue;
			}
			const said = (await readAnswer(result)).body;
			if (result.ok) {
				const id = said.id;
				if (typeof id !== "string" || !VIDEO_ID.test(id))
					throw unclear(
						`the service did not name the video (HTTP ${result.status})`,
						"unreadable",
						service,
					);
				onProgress(data.size);
				return { videoId: id };
			}
			const facts = googleFacts("YouTube", result, said, session, {
				headers: auth,
			});
			const meaning = googleMeaning(facts.reason);
			throw unclear(
				`the service answered ${factsText(facts)} while taking the file${meaning ? ` (${meaning.text})` : ""}`,
				meaning
					? "refused"
					: result.status >= 500
						? "service_failed"
						: "unmapped",
				facts,
			);
		}
		throw unclear(
			"the file ended without the service naming a video",
			"unconfirmed",
		);
	}
}
