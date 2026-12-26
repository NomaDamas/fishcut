// A fake of the three services' APIs on 127.0.0.1, for tests (no real service, no real consent). It follows the request shapes
// the clients use (OAuth code exchange with PKCE, token refresh, resumable upload, container publish) and can be told to fail.
// Token values are FAKE canaries so a test can scan everything for them.
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

export const CANARY = {
	ytAccess: "yt-access-CANARY-1111",
	ytRefresh: "yt-refresh-CANARY-2222",
	ttAccess: "tt-access-CANARY-3333",
	ttRefresh1: "tt-refresh-CANARY-4444",
	ttRefresh2: "tt-refresh-CANARY-5555",
	igUser: "igusertokenCANARY666666666666666666666666666666",
	igLong: "ig-long-CANARY-7777",
	igPage: "ig-page-CANARY-8888",
	ytSecret: "yt-app-secret-CANARY-9999",
	ytBuiltInSecret: "yt-built-in-secret-CANARY-1212",
	relayIgSecret: "relay-meta-secret-CANARY-1313",
	relayTtSecret: "relay-tiktok-secret-CANARY-1414",
	relayStateKey: "relay-state-key-CANARY-1515-32-characters",
	igSecret: "0123456789abcdef0123456789abcdef",
	ttSecret: "tt-app-secret-CANARY-1010",
	driveAccess: "drive-access-CANARY-1616",
	driveRefresh: "drive-refresh-CANARY-1717",
};

export interface FakeModes {
	/** YouTube */
	ytRefresh?: "ok" | "invalid_grant";
	/** Channel analysis sync (#1674): the Data API reads (`channels`, `playlistItems`, `videos`). */
	ytData?: "ok" | "quota" | "server_error" | "token";
	ytStart?: "ok" | "quota";
	ytFinalChunk?: "ok" | "server_error";
	ytAnalytics?: "ok" | "scope_missing" | "api_disabled";
	/**
	 * The `scope` a YouTube refresh answer reports (#1771; default: the three the sign-in asks, with `yt-analytics.readonly`).
	 * Add `yt-analytics-monetary.readonly` to model a person who opted in to revenue. `"omit"` leaves `scope` out of the
	 * refresh answer altogether.
	 */
	ytScopes?: string;
	/** The Reporting API (#1771): `pending` has a job and no report yet; `scope_missing` and `api_disabled` refuse like a real account. */
	ytReach?:
		| "ok"
		| "pending"
		| "scope_missing"
		| "api_disabled"
		| "download_fail"
		| "evil_url"
		| "race"
		/** 403 with reason `quotaExceeded`, and `user_rate`: 403 with `userRateLimitExceeded`: a limit that passes, not a missing permission. */
		| "quota"
		| "user_rate"
		/** The report is a gzip body whose unpacked size is far past the cap. */
		| "gzip_bomb"
		/** A job id the account does not have answers 403 (not 404) to its report list. */
		| "job_forbidden";
	/** The revenue report: `forbidden` is the 403 a channel outside the Partner Program gets. */
	ytRevenue?: "ok" | "forbidden" | "api_disabled" | "bad_request" | "rate";
	/** The comments edge of Instagram (#1771). `fields` refuses the `hidden` field (Graph code 100). */
	igComments?:
		| "ok"
		| "permission"
		| "rate"
		| "fields"
		| "other"
		/** `other`: a Graph code nothing maps (1234). `service`: Graph code 2 (the service failed). `http_429` and `http_500`: no Graph code at all. */
		| "service"
		| "http_429"
		| "http_500";
	/**
	 * Reports of #1770 that fail on their own: the key is the report's `dimensions` (`day`, `insightTrafficSourceType`,
	 * `country`, `ageGroup,gender`, `subscribedStatus`, `video,creatorContentType`, `elapsedVideoTimeRatio` for the curve's
	 * other columns, `video` with a subscriber filter), the value what the service answers: HTTP 400 (the combination is not
	 * allowed) or 429. Every other report answers.
	 */
	ytReportFail?: Readonly<
		Record<
			string,
			| "bad_request"
			| "unsupported_query"
			| "quota"
			| "scope_missing"
			| "rate_limited"
		>
	>;
	/** TikTok */
	ttInit?: "ok" | "bad_request";
	/** Override individual creator settings between review and send. */
	ttCreator?: Record<string, unknown>;
	ttFinalChunk?: "server_error";
	ttStatus?: "reject" | "failed" | "numeric_id";
	ttQuery?: "ok" | "scope_missing";
	/** Channel analysis sync (#1674): `video/list` and the follower count refuse like a real account without the scope. */
	ttList?: "ok" | "scope_missing" | "rate_limited" | "server_error";
	ttStats?: "ok" | "scope_missing";
	/** The `scope` a TikTok token answer reports (default `user.info.basic,video.upload`). */
	ttScopes?: string;
	/**
	 * `user/info` with the profile fields (#1871): the fake answers them only when `ttScopes` names `user.info.profile` (else
	 * `scope_not_authorized`, as a real one does without the scope); `refuse_fields` answers `invalid_params` even then.
	 */
	ttProfile?: "ok" | "refuse_fields";
	/**
	 * Fields added to requests that already worked (#1766): `reject` makes a service refuse any request that names one of
	 * them the way a real one refuses an unknown field (TikTok `invalid_params`, Graph code 100), so a test can show the
	 * request is asked again without them. `other` refuses it for a reason that is not the fields (Graph code 2, a transient
	 * failure; TikTok `invalid_request`), and `permission` refuses it as a missing permission (Graph code 10; TikTok lets
	 * it through): neither of those is the fields, or, for a permission, only the fields' request is refused.
	 */
	extraFields?: "ok" | "reject" | "other" | "permission";
	/** TikTok list: the page after the first (a request with a cursor) is refused with this TikTok code (#1766). */
	ttListPage2?: "invalid_params" | "invalid_request";
	/** Instagram */
	igInsights?: "ok" | "no_saves" | "permission" | "rate";
	/** Channel analysis sync (#1674): the media list and the follower count. */
	igMedia?: "ok" | "permission" | "token" | "rate";
	igFollowers?: "ok" | "permission" | "rate";
	/** The insights of a listed media: a refusal that ends the asking (permission, rate), or an ordinary `ok`. */
	igMediaInsights?: "ok" | "permission" | "rate";
	/**
	 * Metrics (#1770) that Instagram refuses with Graph code 100 whenever a request names them, the way it answers a
	 * metric it does not know for a post; the other groups of the same post are answered. A metric of a group in
	 * `igMediaInsights: "ok"` mode only.
	 */
	igMetricFail?: readonly string[];
	/** Metrics (#1770) refused with Graph code 10 (a missing permission) whenever a request names them: an extended group's own permission refusal. */
	igMetricPermission?: readonly string[];
	/**
	 * The insights of one listed media (by id) refused on their own: `permission` is Graph code 10 (the answer for a post made
	 * before the account was a business account), `network` a 502 with no Graph error in it, `service_error` Graph code 2.
	 */
	igMediaRefuse?: Readonly<
		Record<string, "permission" | "network" | "service_error">
	>;
	/**
	 * The account insights (#1770): a metric that is refused with code 100 (`metric`, or `metric:breakdown` for one breakdown
	 * of it), or `permission` for every one.
	 */
	igAccountFail?: readonly string[] | "permission" | "rate";
	/** The account insights answer with no data at all (an account with nothing to report yet). */
	igAccountEmpty?: boolean;
	/** Business Discovery (#1650): the target's recent media, or the Graph refusal a real call gives. */
	igDiscovery?:
		| "ok"
		| "permission"
		| "not_professional"
		| "rate"
		| "token"
		| "other";
	/** The direct upload's answer (rupload): `processing_failed` is what a real account answers for a reel over ~50 s (#1591). */
	igRupload?: "ok" | "processing_failed" | "processing_failed_echo";
	/** A `video_url` container's end: FINISHED, or ERROR with the container's status text (`error_echo` echoes the token). */
	igContainer?: "ok" | "error" | "error_echo" | "error_url";
	/**
	 * The container call itself (`POST /{ig-user}/media`) refused, with the payload shape Meta answers: `restricted` is code
	 * 25 / subcode 2207050 (the account is restricted), `other` is a refusal with a code of its own, `restricted_echo` also
	 * echoes the token in the message and the user message (neither may reach the error).
	 */
	igContainerCreate?: "ok" | "restricted" | "restricted_echo" | "other";
	/** Google Drive */
	driveScope?: "ok" | "missing";
	driveUpload?: "ok" | "fail";
	/** `ignored`: the permission call answers 200 but the file stays private (Instagram then cannot fetch it). */
	drivePermission?: "ok" | "ignored";
	drivePageToken?: "repeated";
	/** `media_publish` answers exactly this (#2223): a status and a body, text for one that is not JSON. Nothing is published. */
	igPublishAnswer?: { status: number; body: unknown };
	/**
	 * What the container says once `media_publish` was called and published nothing: a state word, or an answer like
	 * `igPublishAnswer` (a status check that fails). Left out: `FINISHED`.
	 */
	igStateAfterPublish?: string | { status: number; body: unknown };
	igPublish?:
		| "ok"
		| "not_ready_once"
		| "fail_published"
		| "fail_unpublished"
		| "limit";
}

/** What the fake accounts hold for the channel analysis sync (#1674): tests change it between two syncs. */
export interface FakeCatalog {
	ytVideos: {
		id: string;
		title: string;
		/** Left out: the service does not say when the video was published. */
		publishedAt?: string;
		privacy: "public" | "unlisted" | "private";
		views: number;
		likes: number;
		comments: number;
		seconds: number;
		/** The report's average watch seconds and percentage; left out: the report has no row for it. */
		report?: { seconds: number; percent: number };
		/** `videos.list` snippet words the sync keeps (#1766); each is left out of the answer when not set. */
		description?: string;
		tags?: string[];
		categoryId?: string;
		defaultLanguage?: string;
		defaultAudioLanguage?: string;
	}[];
	ytSubscribers: number | "hidden";
	/** `channels.list` statistics beyond the subscribers (#1766); left out when not set. */
	ytTotals?: { views: number; videos: number };
	/** Uploads per `playlistItems` page (a real one is up to 50). */
	ytPageSize: number;
	ttVideos: {
		id: string;
		title: string;
		/** `video_description`; left out when empty. */
		description?: string;
		/** Left out: the service does not say when the video was created. */
		createdAt?: number;
		views: number;
		likes: number;
		comments: number;
		shares: number;
		/** `video/list` fields the sync asks for since #1766; each is left out of the answer when not set. */
		height?: number;
		width?: number;
		isAigc?: boolean;
		embedLink?: string;
	}[];
	ttFollowers: number;
	/** `user/info` counts beside `follower_count` (#1766); left out when not set. */
	ttUser?: { following: number; likes: number; videos: number };
	igMedia: {
		id: string;
		caption: string;
		productType: "REELS" | "FEED";
		mediaType: "VIDEO" | "IMAGE" | "CAROUSEL_ALBUM";
		timestamp: string;
		likes: number;
		comments: number;
		/** Media fields the sync asks for since #1766; each is left out of the answer when not set. */
		shortcode?: string;
		isSharedToFeed?: boolean;
		mediaUrl?: string;
		mediaAudioType?: string;
		isAiGenerated?: boolean;
	}[];
	igFollowers: number;
	/** `follows_count` and `media_count` of the account (#1766); left out when not set. */
	igUser?: { follows: number; media: number };
}

/** What the fake holds for the reads that need a new permission (#1771): tests change it between two syncs. */
export interface FakeExtra {
	/** Reporting jobs the fake knows (a test may start with one to model "the job was made before"). */
	jobs: {
		id: string;
		reportTypeId: string;
		name: string;
		createTime: string;
	}[];
	/** The reports of the job: one per day. `rows`: each video's numbers for that day. */
	reports: {
		id: string;
		day: string;
		createTime: string;
		rows: { video: string; impressions: number; ctr: number }[];
	}[];
	/** Revenue per video id (estimatedRevenue; the other metrics are derived from it). */
	revenue: Record<string, number>;
	/** Comments by Instagram media id. */
	comments: Record<
		string,
		{
			id: string;
			text: string;
			timestamp: string;
			like_count?: number;
			username?: string;
		}[]
	>;
	/** Requests seen: the Reporting paths (with the bearer as sent), the `createdAfter` of each report list, and the comments asked. */
	reportingCalls: { path: string; bearer: string }[];
	createdAfter: (string | null)[];
	/** The `includeSystemManaged` value of each jobs listing. */
	jobQueries: (string | null)[];
	commentsAsked: { media: string; fields: string }[];
	/** Hosts that were sent a token: the evil-address test reads this from the fake's own requests. */
	downloads: number;
}

export interface FakeServer {
	readonly url: string;
	readonly modes: FakeModes;
	readonly catalog: FakeCatalog;
	readonly extra: FakeExtra;
	/** Requests seen: method, path, no header or body values. */
	readonly log: string[];
	readonly state: {
		ytReceived: number;
		ttReceived: number;
		igReceived: number;
		revoked: string[];
		ttRefreshUsed: string[];
		igPublished: boolean;
		igPublishCalls: number;
		ytSessions: number;
		/** `videos.list` calls that asked for details (the sync), and the `dimensions` of each Analytics report asked. */
		ytDetailCalls: number;
		ytReports: string[];
		metricCalls: number;
		/** The client_id of every YouTube token request (which app client asked; not a secret). */
		ytTokenClients: string[];
		/** The client_secret of every TikTok code exchange and Meta code exchange (which side held the secret). */
		ttTokenSecrets: string[];
		igTokenSecrets: string[];
		/** What the fake YouTube channel and Instagram account say about themselves (#1548). */
		ytDescription: string;
		igBiography: string;
		/** The `fields` of every TikTok user/info request (a bio field would need a scope the connection lacks). */
		ttUserFields: string[];
		/** What the fake TikTok account says about itself (#1871); a key left out is not in the answer. */
		ttProfile: {
			bio?: string;
			verified?: boolean;
			webLink?: string;
			deepLink?: string;
		};
		/** Google Drive: upload sessions started, files kept (id -> what the fake knows), permission calls. */
		driveSessions: number;
		driveFiles: Map<
			string,
			{
				name: string;
				parents: string[];
				sha256: string;
				sha256Checksum?: string;
				bytes: number;
				shared: boolean;
			}
		>;
		drivePermissionCalls: number;
		driveFolderCreates: number;
		/** The `video_url` of every container made from an address, as Instagram received it. */
		igVideoUrls: string[];
		/** The form fields of every reel container request, as Instagram received them (caption, `is_ai_generated`, ...; #1695). */
		igContainers: Record<string, string>[];
		/** The path and JSON body of every TikTok `video/init` request (`post_info`: privacy, `is_aigc`, ...; #1695). */
		ttInits: { path: string; body: unknown }[];
		/** The `fields` of each Business Discovery call (#1650), with the bearer as sent. */
		igDiscovery: { fields: string; bearer: string }[];
		/** Sync reads (#1674): TikTok list pages asked (their cursors), media insights asked (by media id, one entry per request). */
		ttListCursors: (number | undefined)[];
		igInsightsAsked: string[];
		/** The `metric` parameter of every media insights request, in order (#1770). */
		igMetricsAsked: string[];
		/** `metric breakdown since until` of every account insights request, in order (#1770). */
		igAccountAsked: string[];
		/** The requests the `extraFields: "reject"` mode refused (#1766), one entry each. */
		extraFieldRefusals: string[];
	};
	stop(): void;
}

export function startFakePlatforms(modes: FakeModes = {}): FakeServer {
	const log: string[] = [];
	const state = {
		ytReceived: 0,
		ttReceived: 0,
		igReceived: 0,
		igDiscovery: [] as { fields: string; bearer: string }[],
		ttListCursors: [] as (number | undefined)[],
		extraFieldRefusals: [] as string[],
		igInsightsAsked: [] as string[],
		igMetricsAsked: [] as string[],
		igAccountAsked: [] as string[],
		revoked: [] as string[],
		ttRefreshUsed: [] as string[],
		igPublished: false,
		igPublishCalls: 0,
		ytSessions: 0,
		ytDetailCalls: 0,
		ytReports: [] as string[],
		metricCalls: 0,
		ytTokenClients: [] as string[],
		ttTokenSecrets: [] as string[],
		igTokenSecrets: [] as string[],
		ytDescription: "Global channel for English-speaking developers",
		igBiography: "English reels from the fake hacker house",
		ttUserFields: [] as string[],
		ttProfile: {
			bio: "한국어 숏폼 해커하우스 TikTok",
			verified: true,
			webLink: "https://www.tiktok.com/@fakehacker",
			deepLink: "snssdk1233://user/profile/1",
		} as {
			bio?: string;
			verified?: boolean;
			webLink?: string;
			deepLink?: string;
		},
		driveSessions: 0,
		driveFiles: new Map<
			string,
			{
				name: string;
				parents: string[];
				sha256: string;
				sha256Checksum?: string;
				bytes: number;
				shared: boolean;
			}
		>(),
		drivePermissionCalls: 0,
		driveFolderCreates: 0,
		igVideoUrls: [] as string[],
		igContainers: [] as Record<string, string>[],
		ttInits: [] as { path: string; body: unknown }[],
	};
	const catalog: FakeCatalog = {
		ytVideos: [],
		ytSubscribers: 1000,
		ytPageSize: 50,
		ttVideos: [],
		ttFollowers: 250,
		igMedia: [],
		igFollowers: 321,
	};
	const extra: FakeExtra = {
		jobs: [],
		reports: [],
		revenue: {},
		comments: {},
		reportingCalls: [],
		createdAfter: [],
		jobQueries: [],
		commentsAsked: [],
		downloads: 0,
	};
	let raceListed = false;
	let driveChallenge = "";
	let driveFolder: string | undefined;
	let driveReceived = 0;
	let driveContentHash = createHash("sha256");
	let driveMeta:
		| { name: string; parents: string[]; sha256: string }
		| undefined;
	let urlContainerBad = false;
	let urlStatusCalls = 0;
	let challenge = "";
	let ttChallenge = "";
	let ttRefresh = CANARY.ttRefresh1;
	let ttStatusCalls = 0;
	let ttKind = "SEND_TO_USER_INBOX";
	let igStatusCalls = 0;
	let notReadyDone = false;
	const answerOf = (a: { status: number; body: unknown }) =>
		typeof a.body === "string"
			? new Response(a.body, { status: a.status })
			: json(a.body, a.status);
	/** What a container says after a `media_publish` that published nothing (`igStateAfterPublish`), or undefined. */
	const stateAfterPublish = (): Response | undefined => {
		const after = modes.igStateAfterPublish;
		if (after === undefined || state.igPublishCalls === 0) return undefined;
		return typeof after === "string"
			? json({ status_code: after })
			: answerOf(after);
	};
	const json = (
		body: unknown,
		status = 200,
		headers: Record<string, string> = {},
	) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "Content-Type": "application/json", ...headers },
		});
	const bearer = (req: Request) => req.headers.get("authorization") ?? "";
	/** What a request that names a field added in #1766 gets under `modes.extraFields`; undefined: it goes through. */
	const refuseExtra = (
		system: "tt" | "ig",
		entry: string,
		req: Request,
	): Response | undefined => {
		const mode = modes.extraFields;
		if (mode === undefined || mode === "ok") return undefined;
		if (system === "tt" && mode === "permission") return undefined;
		state.extraFieldRefusals.push(entry);
		if (system === "tt")
			return json(
				{
					error: {
						code: mode === "reject" ? "invalid_params" : "invalid_request",
					},
				},
				400,
			);
		const code = mode === "reject" ? 100 : mode === "permission" ? 10 : 2;
		return json(
			{
				error: {
					code,
					message:
						mode === "reject"
							? `Tried accessing nonexisting field echo ${bearer(req)}`
							: `echo ${bearer(req)}`,
				},
			},
			mode === "other" ? 500 : 400,
		);
	};
	const server: Bun.Server<undefined> = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req: Request): Promise<Response> {
			const url = new URL(req.url);
			const p = url.pathname;
			log.push(`${req.method} ${p}`);
			const origin = `http://127.0.0.1:${server.port}`;

			// ---- YouTube
			if (p === "/auth") {
				challenge = url.searchParams.get("code_challenge") ?? "";
				const to = new URL(url.searchParams.get("redirect_uri") ?? "");
				to.searchParams.set("code", "YT-CODE");
				to.searchParams.set("state", url.searchParams.get("state") ?? "");
				return new Response(null, {
					status: 302,
					headers: { Location: to.href },
				});
			}
			if (p === "/token") {
				const f = new URLSearchParams(await req.text());
				state.ytTokenClients.push(f.get("client_id") ?? "");
				if (f.get("grant_type") === "authorization_code") {
					const verifier = f.get("code_verifier") ?? "";
					if (
						f.get("code") !== "YT-CODE" ||
						createHash("sha256").update(verifier).digest("base64url") !==
							challenge
					)
						return json({ error: "invalid_grant" }, 400);
					return json({
						access_token: CANARY.ytAccess,
						refresh_token: CANARY.ytRefresh,
						expires_in: 3600,
					});
				}
				if (
					f.get("refresh_token") === CANARY.ytRefresh &&
					modes.ytRefresh !== "invalid_grant"
				)
					return json({
						access_token: CANARY.ytAccess,
						expires_in: 3600,
						// `ytScopes: "omit"`: an answer that does not list the scopes at all
						...(modes.ytScopes === "omit"
							? {}
							: {
									scope:
										modes.ytScopes ??
										"https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly",
								}),
					});
				return json(
					{ error: "invalid_grant", echo: f.get("refresh_token") },
					400,
				);
			}
			if (p === "/revoke") {
				state.revoked.push("youtube");
				return json({});
			}
			if (p === "/youtube/v3/channels") {
				if (bearer(req) !== `Bearer ${CANARY.ytAccess}`) return json({}, 401);
				if (modes.ytData === "token") return json({}, 401);
				if (modes.ytData === "quota")
					return json(
						{ error: { errors: [{ reason: "quotaExceeded" }] } },
						403,
					);
				if (modes.ytData === "server_error") return json({}, 500);
				return json({
					items: [
						{
							id: "UCfakechannel0001",
							snippet: {
								title: "Fake Channel",
								description: state.ytDescription,
							},
							contentDetails: { relatedPlaylists: { uploads: "UUfake0001" } },
							statistics: {
								...(catalog.ytSubscribers === "hidden"
									? { hiddenSubscriberCount: true }
									: { subscriberCount: String(catalog.ytSubscribers) }),
								...(catalog.ytTotals
									? {
											viewCount: String(catalog.ytTotals.views),
											videoCount: String(catalog.ytTotals.videos),
										}
									: {}),
							},
						},
					],
				});
			}
			if (p === "/youtube/v3/playlistItems") {
				if (bearer(req) !== `Bearer ${CANARY.ytAccess}`) return json({}, 401);
				if (modes.ytData === "server_error") return json({}, 500);
				const size = Math.min(
					catalog.ytPageSize,
					Number(url.searchParams.get("maxResults") ?? 50),
				);
				const from = Number(url.searchParams.get("pageToken") ?? 0);
				const items = catalog.ytVideos.slice(from, from + size);
				return json({
					items: items.map((v) => ({ contentDetails: { videoId: v.id } })),
					...(from + size < catalog.ytVideos.length
						? { nextPageToken: String(from + size) }
						: {}),
				});
			}
			if (
				p === "/youtube/v3/videos" &&
				req.method === "GET" &&
				(url.searchParams.get("part") ?? "").includes("snippet")
			) {
				if (bearer(req) !== `Bearer ${CANARY.ytAccess}`) return json({}, 401);
				state.ytDetailCalls++;
				const asked = (url.searchParams.get("id") ?? "").split(",");
				return json({
					items: catalog.ytVideos
						.filter((v) => asked.includes(v.id))
						.map((v) => ({
							id: v.id,
							snippet: {
								title: v.title,
								publishedAt: v.publishedAt,
								...(v.description !== undefined
									? { description: v.description }
									: {}),
								...(v.tags ? { tags: v.tags } : {}),
								...(v.categoryId ? { categoryId: v.categoryId } : {}),
								...(v.defaultLanguage
									? { defaultLanguage: v.defaultLanguage }
									: {}),
								...(v.defaultAudioLanguage
									? { defaultAudioLanguage: v.defaultAudioLanguage }
									: {}),
								thumbnails: {
									medium: {
										url: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`,
									},
								},
							},
							statistics: {
								viewCount: String(v.views),
								likeCount: String(v.likes),
								commentCount: String(v.comments),
							},
							contentDetails: {
								duration: `PT${Math.floor(v.seconds / 60)}M${v.seconds % 60}S`,
							},
							status: { privacyStatus: v.privacy },
						})),
				});
			}
			if (p === "/youtube/v3/videos" && req.method === "GET") {
				if (bearer(req) !== `Bearer ${CANARY.ytAccess}`) return json({}, 401);
				state.metricCalls++;
				return json({
					items: [
						{
							id: url.searchParams.get("id"),
							statistics: {
								viewCount: "1234",
								likeCount: "56",
								commentCount: "7",
							},
						},
					],
				});
			}
			if (p === "/analytics/v2/reports") {
				if (modes.ytAnalytics === "scope_missing")
					return json(
						{ error: { errors: [{ reason: "insufficientPermissions" }] } },
						403,
					);
				if (modes.ytAnalytics === "api_disabled")
					return json(
						{ error: { errors: [{ reason: "accessNotConfigured" }] } },
						403,
					);
				if (
					(url.searchParams.get("metrics") ?? "").includes("estimatedRevenue")
				) {
					// the revenue report (#1771), kept out of `ytReports`, which counts the ordinary reports
					extra.reportingCalls.push({
						path: "analytics-revenue",
						bearer: bearer(req),
					});
					if (modes.ytRevenue === "forbidden")
						return json(
							{ error: { errors: [{ reason: "forbidden" }], message: "echo" } },
							403,
						);
					if (modes.ytRevenue === "api_disabled")
						return json(
							{ error: { errors: [{ reason: "accessNotConfigured" }] } },
							403,
						);
					if (modes.ytRevenue === "bad_request") return json({}, 400);
					if (modes.ytRevenue === "rate")
						return json(
							{ error: { errors: [{ reason: "rateLimitExceeded" }] } },
							403,
						);
					const asked = (url.searchParams.get("metrics") ?? "").split(",");
					return json({
						columnHeaders: [
							{ name: "video" },
							...asked.map((name) => ({ name })),
						],
						rows: Object.entries(extra.revenue).map(([id, usd]) => [
							id,
							...asked.map((m) => (m === "estimatedRevenue" ? usd : usd / 2)),
						]),
					});
				}
				const dimensions = url.searchParams.get("dimensions") ?? "";
				const metrics = url.searchParams.get("metrics") ?? "";
				const filters = url.searchParams.get("filters") ?? "";
				// the reports of #1770 (anything that is not one of the three the sync always asked): numbers made from the
				// row and column position, so a test can tell which request a table came from
				const original =
					(dimensions === "video" &&
						metrics === "views,averageViewPercentage,averageViewDuration") ||
					(dimensions === "elapsedVideoTimeRatio" &&
						metrics === "audienceWatchRatio") ||
					dimensions === "";
				if (!original) {
					const key = filters.startsWith("subscribedStatus==")
						? `${dimensions} ${filters}`
						: dimensions;
					state.ytReports.push(
						dimensions === "elapsedVideoTimeRatio"
							? `detail ${filters}`
							: `more ${key}${filters.startsWith("video==") ? ` ${filters}` : ""}`,
					);
					const fail = modes.ytReportFail?.[dimensions];
					if (fail === "quota" || fail === "scope_missing")
						return json(
							{
								error: {
									errors: [
										{
											reason:
												fail === "quota"
													? "quotaExceeded"
													: "insufficientPermissions",
										},
									],
								},
							},
							403,
						);
					if (fail === "bad_request" || fail === "unsupported_query")
						return json(
							{
								error: {
									code: 400,
									message:
										fail === "unsupported_query"
											? "The query is not supported. Check the documentation."
											: "Invalid date range.",
								},
							},
							400,
						);
					if (fail === "rate_limited") return json({}, 429);
					const names = dimensions.split(",").filter(Boolean);
					const values: Record<string, (string | number)[]> = {
						day: ["2026-11-20", "2026-11-21", "2026-11-22"],
						insightTrafficSourceType: ["SHORTS", "YT_SEARCH"],
						country: ["US", "KR"],
						ageGroup: ["age18-24", "age25-34"],
						gender: ["female", "male"],
						subscribedStatus: ["SUBSCRIBED", "UNSUBSCRIBED"],
						creatorContentType: ["SHORTS"],
						video: catalog.ytVideos.map((v) => v.id),
						elapsedVideoTimeRatio: [0.01, 0.5, 1],
					};
					let lines: (string | number)[][] = [[]];
					for (const d of names)
						lines = lines.flatMap((l) =>
							(values[d] ?? ["x"]).map((v) => [...l, v]),
						);
					const metricNames = metrics.split(",").filter(Boolean);
					const only = filters.startsWith("subscribedStatus==")
						? filters.slice("subscribedStatus==".length)
						: undefined;
					return json({
						columnHeaders: [...names, ...metricNames].map((name) => ({ name })),
						rows: lines.map((l, i) => [
							...l,
							...metricNames.map(
								(_, j) => (only === "UNSUBSCRIBED" ? 5 : 10) * (i + 1) + j,
							),
						]),
					});
				}
				state.ytReports.push(
					dimensions === "elapsedVideoTimeRatio"
						? `${dimensions} ${url.searchParams.get("filters")}`
						: dimensions,
				);
				if (dimensions === "video")
					return json({
						columnHeaders: [
							{ name: "video" },
							{ name: "views" },
							{ name: "averageViewPercentage" },
							{ name: "averageViewDuration" },
						],
						rows: catalog.ytVideos.flatMap((v) =>
							v.report
								? [[v.id, v.views, v.report.percent, v.report.seconds]]
								: [],
						),
					});
				if (dimensions === "elapsedVideoTimeRatio")
					return json({
						columnHeaders: [
							{ name: "elapsedVideoTimeRatio" },
							{ name: "audienceWatchRatio" },
						],
						rows: [
							[0.01, 1],
							[0.5, 0.6],
							[1, 0.3],
						],
					});
				return json({
					columnHeaders: [
						{ name: "averageViewPercentage" },
						{ name: "averageViewDuration" },
					],
					rows: [[62.5, 18]],
				});
			}
			if (p.startsWith("/reporting/v1/")) {
				extra.reportingCalls.push({
					path: `${req.method} ${p}`,
					bearer: bearer(req),
				});
				if (modes.ytReach === "scope_missing")
					return json(
						{ error: { errors: [{ reason: "insufficientPermissions" }] } },
						403,
					);
				if (modes.ytReach === "api_disabled")
					return json(
						{ error: { details: [{ reason: "SERVICE_DISABLED" }] } },
						403,
					);
				if (modes.ytReach === "quota" || modes.ytReach === "user_rate")
					return json(
						{
							error: {
								errors: [
									{
										reason:
											modes.ytReach === "quota"
												? "quotaExceeded"
												: "userRateLimitExceeded",
									},
								],
							},
						},
						403,
					);
				if (bearer(req) !== `Bearer ${CANARY.ytAccess}`) return json({}, 401);
				if (p === "/reporting/v1/jobs" && req.method === "GET") {
					extra.jobQueries.push(url.searchParams.get("includeSystemManaged"));
					// `race`: the first listing does not show the job another device made a moment ago
					if (modes.ytReach === "race" && !raceListed) {
						raceListed = true;
						return json({});
					}
					return json({ jobs: extra.jobs });
				}
				if (p === "/reporting/v1/jobs" && req.method === "POST") {
					if (modes.ytReach === "race")
						return json({ error: { code: 409, message: "echo" } }, 409);
					const body = (await req.json()) as {
						reportTypeId: string;
						name: string;
					};
					const job = {
						id: `job-${extra.jobs.length + 1}`,
						reportTypeId: body.reportTypeId,
						name: body.name,
						createTime: new Date().toISOString(),
					};
					extra.jobs.push(job);
					return json(job);
				}
				const list = /^\/reporting\/v1\/jobs\/([\w.-]+)\/reports$/.exec(p);
				if (list && req.method === "GET") {
					extra.createdAfter.push(url.searchParams.get("createdAfter"));
					// a job id the account does not have (deleted, or another account's) is a 404 like the real service
					if (!extra.jobs.some((j) => j.id === list[1]))
						return modes.ytReach === "job_forbidden"
							? json(
									{
										error: { errors: [{ reason: "insufficientPermissions" }] },
									},
									403,
								)
							: json({}, 404);
					const after = url.searchParams.get("createdAfter");
					if (modes.ytReach === "pending") return json({});
					const all = extra.reports.filter(
						(r) => !after || r.createTime > after,
					);
					const size = Number(url.searchParams.get("pageSize") ?? 10);
					const from = Number(url.searchParams.get("pageToken") ?? 0);
					const page = all.slice(from, from + size);
					return json({
						reports: page.map((r) => ({
							id: r.id,
							jobId: list[1],
							startTime: `${r.day}T08:00:00Z`,
							endTime: `${r.day}T08:00:00Z`,
							createTime: r.createTime,
							downloadUrl:
								modes.ytReach === "evil_url"
									? `https://evil.example/report/${r.id}`
									: `${origin}/reporting/v1/media/${r.id}`,
						})),
						...(from + size < all.length
							? { nextPageToken: String(from + size) }
							: {}),
					});
				}
				const media = /^\/reporting\/v1\/media\/([\w.-]+)$/.exec(p);
				if (media && req.method === "GET") {
					extra.downloads++;
					if (modes.ytReach === "download_fail") return json({}, 500);
					const report = extra.reports.find((r) => r.id === media[1]);
					if (!report) return json({}, 404);
					const compact = report.day.replaceAll("-", "");
					// the real report has one row for each combination of its other dimensions: a video's day is two rows here
					// (the impressions split, the rate the same), so a reader that does not add them up reads half of them
					const lines = [
						"date,channel_id,video_id,live_or_on_demand,subscribed_status,country_code,video_thumbnail_impressions,video_thumbnail_impressions_ctr",
						...report.rows.flatMap((r) => {
							const first = Math.ceil(r.impressions / 2);
							return [
								`${compact},UCfakechannel0001,${r.video},on_demand,subscribed,US,${first},${r.ctr}`,
								`${compact},UCfakechannel0001,${r.video},on_demand,unsubscribed,KR,${r.impressions - first},${r.ctr}`,
							];
						}),
					];
					const csv = `${lines.join("\n")}\n`;
					if (modes.ytReach === "gzip_bomb")
						// 30 MiB of zeros packs into a few kilobytes
						return new Response(gzipSync(Buffer.alloc(30 * 1024 * 1024)), {
							headers: { "Content-Type": "application/gzip" },
						});
					return new Response(csv, {
						headers: { "Content-Type": "text/csv" },
					});
				}
				return json({}, 404);
			}
			if (p === "/upload/youtube/v3/videos" && req.method === "POST") {
				if (modes.ytStart === "quota")
					return json(
						{ error: { errors: [{ reason: "quotaExceeded" }] } },
						403,
					);
				state.ytSessions++;
				return new Response(null, {
					status: 200,
					headers: { Location: `${origin}/upload/session/s1` },
				});
			}
			if (p === "/upload/session/s1" && req.method === "PUT") {
				const range = req.headers.get("content-range") ?? "";
				const query = /^bytes \*\/(\d+)$/.exec(range);
				if (query)
					return new Response(null, {
						status: 308,
						headers:
							state.ytReceived > 0
								? { Range: `bytes=0-${state.ytReceived - 1}` }
								: {},
					});
				const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
				if (!m) return json({}, 400);
				const bytes = (await req.arrayBuffer()).byteLength;
				if (Number(m[1]) === state.ytReceived) state.ytReceived += bytes;
				if (state.ytReceived >= Number(m[3])) {
					if (modes.ytFinalChunk === "server_error") return json({}, 500);
					return json({ id: "vid123456789" });
				}
				return new Response(null, {
					status: 308,
					headers: { Range: `bytes=0-${state.ytReceived - 1}` },
				});
			}

			// ---- TikTok
			if (p === "/authorize/") {
				ttChallenge = url.searchParams.get("code_challenge") ?? "";
				const to = new URL(url.searchParams.get("redirect_uri") ?? "");
				to.searchParams.set("code", "TT-CODE");
				to.searchParams.set("state", url.searchParams.get("state") ?? "");
				return new Response(null, {
					status: 302,
					headers: { Location: to.href },
				});
			}
			if (p === "/v2/oauth/token/") {
				const f = new URLSearchParams(await req.text());
				if (f.get("grant_type") === "authorization_code") {
					const verifier = f.get("code_verifier") ?? "";
					state.ttTokenSecrets.push(f.get("client_secret") ?? "");
					// both apps are desktop apps: TikTok always checks the PKCE verifier (hex SHA-256 challenge)
					if (
						f.get("code") !== "TT-CODE" ||
						ttChallenge === "" ||
						createHash("sha256").update(verifier).digest("hex") !== ttChallenge
					)
						return json({ error: "invalid_grant" }, 400);
					return json({
						access_token: CANARY.ttAccess,
						refresh_token: ttRefresh,
						open_id: "tt-open-1",
						scope: modes.ttScopes ?? "user.info.basic,video.upload",
						refresh_expires_in: 86400,
					});
				}
				const used = f.get("refresh_token") ?? "";
				state.ttRefreshUsed.push(used);
				// TikTok replaces the refresh token on every refresh: the old one stops working
				if (used !== ttRefresh) return json({ error: "invalid_grant" }, 400);
				ttRefresh =
					ttRefresh === CANARY.ttRefresh1
						? CANARY.ttRefresh2
						: `${CANARY.ttRefresh2}-${state.ttRefreshUsed.length}`;
				return json({
					access_token: CANARY.ttAccess,
					refresh_token: ttRefresh,
					open_id: "tt-open-1",
					scope: modes.ttScopes ?? "user.info.basic,video.upload",
					refresh_expires_in: 86400,
				});
			}
			if (p === "/v2/oauth/revoke/") {
				state.revoked.push("tiktok");
				return json({});
			}
			if (p === "/v2/video/query/") {
				if (modes.ttQuery === "scope_missing")
					return json(
						{
							error: {
								code: "scope_not_authorized",
								message: `echo ${bearer(req)}`,
							},
						},
						401,
					);
				return json({
					data: {
						videos: [
							{
								id: "7000000000000000001",
								view_count: 4321,
								like_count: 210,
								comment_count: 12,
								share_count: 9,
							},
						],
					},
					error: { code: "ok" },
				});
			}
			if (p === "/v2/video/list/" && req.method === "POST") {
				if (modes.ttList === "scope_missing")
					return json(
						{
							error: {
								code: "scope_not_authorized",
								message: `echo ${bearer(req)}`,
							},
						},
						401,
					);
				if (modes.ttList === "rate_limited")
					return json({ error: { code: "rate_limit_exceeded" } }, 429);
				if (modes.ttList === "server_error") return json({}, 500);
				const wanted = (url.searchParams.get("fields") ?? "").split(",");
				const extra = ["height", "width", "is_aigc", "embed_link"];
				if (wanted.some((f) => extra.includes(f))) {
					const refused = refuseExtra("tt", "POST /v2/video/list/", req);
					if (refused) return refused;
				}
				const asked = (await req.json()) as {
					max_count?: number;
					cursor?: number;
				};
				state.ttListCursors.push(asked.cursor);
				// a later page asked with the added fields is refused (a request without them is not)
				if (
					asked.cursor !== undefined &&
					modes.ttListPage2 &&
					wanted.some((f) => extra.includes(f))
				)
					return json({ error: { code: modes.ttListPage2 } }, 400);
				const from = asked.cursor ?? 0;
				const size = Math.min(asked.max_count ?? 20, 20);
				const page = catalog.ttVideos.slice(from, from + size);
				const more = from + size < catalog.ttVideos.length;
				return json({
					data: {
						videos: page.map((v) => ({
							id: v.id,
							title: v.title,
							...(v.description ? { video_description: v.description } : {}),
							create_time: v.createdAt,
							share_url: `https://www.tiktok.com/@fake/video/${v.id}`,
							cover_image_url: `https://p16.tiktokcdn.com/${v.id}.jpg`,
							duration: 30,
							view_count: v.views,
							like_count: v.likes,
							comment_count: v.comments,
							share_count: v.shares,
							...(wanted.includes("height") && v.height !== undefined
								? { height: v.height }
								: {}),
							...(wanted.includes("width") && v.width !== undefined
								? { width: v.width }
								: {}),
							...(wanted.includes("is_aigc") && v.isAigc !== undefined
								? { is_aigc: v.isAigc }
								: {}),
							...(wanted.includes("embed_link") && v.embedLink
								? { embed_link: v.embedLink }
								: {}),
						})),
						cursor: from + size,
						has_more: more,
					},
					error: { code: "ok" },
				});
			}
			if (p === "/v2/user/info/") {
				state.ttUserFields.push(
					new URL(req.url).searchParams.get("fields") ?? "",
				);
				const wanted = (url.searchParams.get("fields") ?? "").split(",");
				if (wanted.includes("bio_description")) {
					if (!(modes.ttScopes ?? "").split(",").includes("user.info.profile"))
						return json({ error: { code: "scope_not_authorized" } }, 401);
					if (modes.ttProfile === "refuse_fields")
						return json({ error: { code: "invalid_params" } }, 400);
					const u = state.ttProfile;
					return json({
						data: {
							user: {
								open_id: "tt-open-1",
								...(u.bio !== undefined ? { bio_description: u.bio } : {}),
								...(u.verified !== undefined
									? { is_verified: u.verified }
									: {}),
								...(u.webLink !== undefined
									? { profile_web_link: u.webLink }
									: {}),
								...(u.deepLink !== undefined
									? { profile_deep_link: u.deepLink }
									: {}),
							},
						},
						error: { code: "ok" },
					});
				}
				if (wanted.includes("follower_count")) {
					if (modes.ttStats === "scope_missing")
						return json({ error: { code: "scope_not_authorized" } }, 401);
					const extra = ["following_count", "likes_count", "video_count"];
					if (wanted.some((f) => extra.includes(f))) {
						const refused = refuseExtra("tt", "GET /v2/user/info/", req);
						if (refused) return refused;
					}
					const u = catalog.ttUser;
					return json({
						data: {
							user: {
								follower_count: catalog.ttFollowers,
								...(u && wanted.includes("following_count")
									? { following_count: u.following }
									: {}),
								...(u && wanted.includes("likes_count")
									? { likes_count: u.likes }
									: {}),
								...(u && wanted.includes("video_count")
									? { video_count: u.videos }
									: {}),
							},
						},
						error: { code: "ok" },
					});
				}
				return json({
					data: {
						user: { open_id: "tt-open-1", display_name: "Fake TikToker" },
					},
					error: { code: "ok" },
				});
			}
			if (p === "/v2/post/publish/creator_info/query/")
				return json({
					data: {
						creator_nickname: "x",
						privacy_level_options: [
							"SELF_ONLY",
							"MUTUAL_FOLLOW_FRIENDS",
							"FOLLOWER_OF_CREATOR",
							"PUBLIC_TO_EVERYONE",
						],
						max_video_post_duration_sec: 600,
						comment_disabled: false,
						stitch_disabled: false,
						duet_disabled: false,
						...modes.ttCreator,
					},
					error: { code: "ok" },
				});
			if (
				p === "/v2/post/publish/inbox/video/init/" ||
				p === "/v2/post/publish/video/init/"
			) {
				state.ttInits.push({
					path: p,
					body: await req
						.clone()
						.json()
						.catch(() => undefined),
				});
				if (modes.ttInit === "bad_request")
					return json(
						{
							error: { code: "invalid_param", message: `echo ${bearer(req)}` },
						},
						400,
					);
				ttKind = p.includes("inbox")
					? "SEND_TO_USER_INBOX"
					: "PUBLISH_COMPLETE";
				ttStatusCalls = 0;
				return json({
					data: {
						publish_id: "ttpub1",
						upload_url: `${origin}/tt-upload/ttpub1`,
					},
					error: { code: "ok" },
				});
			}
			if (p === "/tt-upload/ttpub1" && req.method === "PUT") {
				const bytes = (await req.arrayBuffer()).byteLength;
				state.ttReceived += bytes;
				if (modes.ttFinalChunk === "server_error")
					return new Response(null, { status: 500 });
				const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
					req.headers.get("content-range") ?? "",
				);
				return new Response(null, {
					status: m && Number(m[2]) + 1 >= Number(m[3]) ? 201 : 206,
				});
			}
			if (p === "/v2/post/publish/status/fetch/") {
				ttStatusCalls++;
				if (modes.ttStatus === "reject")
					return json({ error: { code: "access_token_invalid" } }, 401);
				if (modes.ttStatus === "failed")
					return json({ error: { code: "ok" }, data: { status: "FAILED" } });
				if (modes.ttStatus === "numeric_id")
					return new Response(
						'{"error":{"code":"ok"},"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[7777777777777777777]}}',
						{ headers: { "content-type": "application/json" } },
					);
				if (ttStatusCalls < 2)
					return json({
						data: { status: "PROCESSING_UPLOAD" },
						error: { code: "ok" },
					});
				return json({
					data: {
						status: ttKind,
						publicaly_available_post_id:
							ttKind === "PUBLISH_COMPLETE" ? ["7000000000000000001"] : [],
					},
					error: { code: "ok" },
				});
			}

			// ---- Google Drive (the storage connection, #1591)
			if (p === "/drive-auth") {
				driveChallenge = url.searchParams.get("code_challenge") ?? "";
				const to = new URL(url.searchParams.get("redirect_uri") ?? "");
				to.searchParams.set("code", "DRIVE-CODE");
				to.searchParams.set("state", url.searchParams.get("state") ?? "");
				return new Response(null, {
					status: 302,
					headers: { Location: to.href },
				});
			}
			if (p === "/drive-token") {
				const f = new URLSearchParams(await req.text());
				if (f.get("grant_type") === "authorization_code") {
					const verifier = f.get("code_verifier") ?? "";
					if (
						f.get("code") !== "DRIVE-CODE" ||
						createHash("sha256").update(verifier).digest("base64url") !==
							driveChallenge
					)
						return json({ error: "invalid_grant" }, 400);
					return json({
						access_token: CANARY.driveAccess,
						refresh_token: CANARY.driveRefresh,
						expires_in: 3600,
						scope:
							modes.driveScope === "missing"
								? "openid"
								: "https://www.googleapis.com/auth/drive.file",
					});
				}
				if (f.get("refresh_token") === CANARY.driveRefresh)
					return json({ access_token: CANARY.driveAccess, expires_in: 3600 });
				return json(
					{ error: "invalid_grant", echo: f.get("refresh_token") },
					400,
				);
			}
			if (p === "/drive-revoke") {
				state.revoked.push("drive");
				return json({});
			}
			if (p === "/drive-download") {
				const file = state.driveFiles.get(url.searchParams.get("id") ?? "");
				return file?.shared
					? new Response("VIDEO", { headers: { "Content-Type": "video/mp4" } })
					: new Response("<html>sign in</html>", {
							headers: { "Content-Type": "text/html" },
						});
			}
			if (p.startsWith("/drive/v3/") || p.startsWith("/upload/drive/")) {
				if (bearer(req) !== `Bearer ${CANARY.driveAccess}`)
					return json({}, 401);
				if (p === "/drive/v3/about")
					return json({
						user: {
							emailAddress: "me@example.com",
							displayName: "Drive Person",
						},
					});
				if (p === "/drive/v3/files" && req.method === "GET") {
					const q = url.searchParams.get("q") ?? "";
					if (q.includes("application/vnd.google-apps.folder"))
						return json({ files: driveFolder ? [{ id: driveFolder }] : [] });
					const sha = /value='([0-9a-f]{64})'/.exec(q)?.[1];
					const parent = /'([A-Za-z0-9_-]+)' in parents/.exec(q)?.[1];
					const matches = [...state.driveFiles].filter(
						([, f]) => f.sha256 === sha && f.parents.includes(parent ?? ""),
					);
					const start = Number(url.searchParams.get("pageToken") ?? 0);
					const pageSize = Number(url.searchParams.get("pageSize") ?? 100);
					const next = start + pageSize;
					const fields = url.searchParams.get("fields") ?? "";
					const nextPageToken =
						modes.drivePageToken === "repeated"
							? "10"
							: next < matches.length
								? String(next)
								: undefined;
					return json({
						...(fields.includes("nextPageToken") && nextPageToken
							? { nextPageToken }
							: {}),
						files: matches.slice(start, next).map(([id, f]) => ({
							id,
							size: String(f.bytes),
							...(fields.includes("sha256Checksum") && f.sha256Checksum
								? { sha256Checksum: f.sha256Checksum }
								: {}),
						})),
					});
				}
				if (p === "/drive/v3/files" && req.method === "POST") {
					state.driveFolderCreates++;
					driveFolder = "driveFolder0001";
					return json({ id: driveFolder });
				}
				if (p === "/upload/drive/v3/files" && req.method === "POST") {
					const meta = (await req.json()) as {
						name: string;
						parents: string[];
						appProperties: { sha256: string };
					};
					state.driveSessions++;
					driveReceived = 0;
					driveContentHash = createHash("sha256");
					driveMeta = {
						name: meta.name,
						parents: meta.parents,
						sha256: meta.appProperties.sha256,
					};
					return new Response(null, {
						status: 200,
						headers: { Location: `${origin}/upload/drive/session/d1` },
					});
				}
				if (p === "/upload/drive/session/d1" && req.method === "PUT") {
					if (modes.driveUpload === "fail") return json({}, 500);
					const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
						req.headers.get("content-range") ?? "",
					);
					if (!m) return json({}, 400);
					const chunk = new Uint8Array(await req.arrayBuffer());
					driveContentHash.update(chunk);
					driveReceived += chunk.byteLength;
					if (driveReceived >= Number(m[3]) && driveMeta) {
						const id = `driveFile${String(state.driveFiles.size + 1).padStart(4, "0")}`;
						state.driveFiles.set(id, {
							...driveMeta,
							bytes: driveReceived,
							sha256Checksum: driveContentHash.digest("hex"),
							shared: false,
						});
						return json({ id });
					}
					return new Response(null, {
						status: 308,
						headers: { Range: `bytes=0-${driveReceived - 1}` },
					});
				}
				const perm = /^\/drive\/v3\/files\/([^/]+)\/permissions$/.exec(p);
				if (perm && req.method === "POST") {
					state.drivePermissionCalls++;
					const file = state.driveFiles.get(perm[1] ?? "");
					if (!file) return json({}, 404);
					const body = (await req.json()) as { role?: string; type?: string };
					if (body.role !== "reader" || body.type !== "anyone")
						return json({}, 400);
					if (modes.drivePermission !== "ignored") file.shared = true;
					return json({ id: "anyoneWithLink" });
				}
				return json({ error: "not found in the fake" }, 404);
			}

			// ---- Instagram (Graph)
			if (p === "/graph/debug_token")
				return json({
					data: {
						is_valid: true,
						app_id: url.searchParams.get("access_token")?.split("|")[0],
						type: "USER",
						user_id: "fake-meta-user",
						scopes: [
							"instagram_basic",
							"instagram_content_publish",
							"pages_read_engagement",
							"pages_show_list",
						],
					},
				});
			if (p === "/dialog/oauth") {
				// Facebook Login for Business with response_type=code (the auth relay's flow)
				const to = new URL(url.searchParams.get("redirect_uri") ?? "");
				to.searchParams.set("code", "IG-CODE");
				to.searchParams.set("state", url.searchParams.get("state") ?? "");
				return new Response(null, {
					status: 302,
					headers: { Location: to.href },
				});
			}
			if (p === "/graph/oauth/access_token") {
				if (url.searchParams.has("code")) {
					state.igTokenSecrets.push(
						url.searchParams.get("client_secret") ?? "",
					);
					if (url.searchParams.get("code") !== "IG-CODE")
						return json({ error: { code: 100 } }, 400);
					return json({ access_token: CANARY.igUser });
				}
				return json({ access_token: CANARY.igLong });
			}
			if (p === "/graph/me/accounts")
				return json({
					data: [
						{
							id: "page1",
							name: "Fake Page",
							access_token: CANARY.igPage,
							instagram_business_account: {
								id: "17841400000000001",
								username: "fakeuser",
							},
						},
					],
				});
			if (
				p === "/graph/17841400000000001" &&
				req.method === "GET" &&
				(url.searchParams.get("fields") ?? "").startsWith("business_discovery")
			) {
				const fields = url.searchParams.get("fields") ?? "";
				state.igDiscovery.push({ fields, bearer: bearer(req) });
				const refuse = (code: number, status = 400) =>
					json(
						{
							error: {
								message: `echo ${bearer(req)}`,
								type: "OAuthException",
								code,
							},
						},
						status,
					);
				if (modes.igDiscovery === "permission") return refuse(10);
				if (modes.igDiscovery === "not_professional") return refuse(110);
				if (modes.igDiscovery === "rate") return refuse(4);
				if (modes.igDiscovery === "token") return refuse(190, 401);
				if (modes.igDiscovery === "other") return refuse(1);
				const name = /username\(([^)]*)\)/.exec(fields)?.[1] ?? "";
				const stamp = new Date(Date.now() - 3_600_000).toISOString();
				return json({
					business_discovery: {
						username: name,
						name: `Name of ${name}`,
						media_count: 3,
						media: {
							data: [
								{
									id: "1790000001",
									permalink: "https://www.instagram.com/reel/FAKEreel_1/",
									media_type: "VIDEO",
									media_product_type: "REELS",
									caption: "Fake reel one\nsecond line",
									timestamp: stamp,
									like_count: 42,
									comments_count: 3,
									view_count: 1200,
								},
								{
									id: "1790000002",
									permalink: "https://www.instagram.com/p/FAKEpost_2/",
									media_type: "IMAGE",
									media_product_type: "FEED",
									timestamp: stamp,
									like_count: 5,
								},
							],
						},
						id: "17841400000000099",
					},
					id: "17841400000000001",
				});
			}
			if (
				p === "/graph/17841400000000001" &&
				req.method === "GET" &&
				(url.searchParams.get("fields") ?? "")
					.split(",")
					.includes("followers_count")
			) {
				const wanted = (url.searchParams.get("fields") ?? "").split(",");
				if (wanted.some((f) => f === "follows_count" || f === "media_count")) {
					const refused = refuseExtra("ig", "GET /graph/<ig-user>", req);
					if (refused) return refused;
				}
				if (modes.igFollowers === "permission")
					return json(
						{ error: { code: 10, message: `echo ${bearer(req)}` } },
						400,
					);
				if (modes.igFollowers === "rate")
					return json(
						{ error: { code: 4, message: `echo ${bearer(req)}` } },
						400,
					);
				return json({
					id: "17841400000000001",
					followers_count: catalog.igFollowers,
					...(catalog.igUser && wanted.includes("follows_count")
						? { follows_count: catalog.igUser.follows }
						: {}),
					...(catalog.igUser && wanted.includes("media_count")
						? { media_count: catalog.igUser.media }
						: {}),
				});
			}
			if (p === "/graph/17841400000000001" && req.method === "GET")
				return json({
					id: "17841400000000001",
					username: "fakeuser",
					biography: state.igBiography,
				});
			if (p === "/graph/17841400000000001/media" && req.method === "POST") {
				const f = new URLSearchParams(await req.text());
				if (modes.igContainerCreate === "restricted")
					return json(
						{
							error: {
								message: "The Instagram account is restricted.",
								type: "OAuthException",
								code: 25,
								error_subcode: 2207050,
								is_transient: false,
								error_user_title: "Account restricted",
								error_user_msg: "The Instagram account is restricted.",
								fbtrace_id: "AFAKETRACE",
							},
						},
						400,
					);
				if (modes.igContainerCreate === "restricted_echo")
					return json(
						{
							error: {
								message: `echo ${bearer(req)}`,
								type: "OAuthException",
								code: 25,
								error_subcode: 2207050,
								error_user_msg: `echo ${bearer(req)}`,
							},
						},
						400,
					);
				if (modes.igContainerCreate === "other")
					return json(
						{
							error: {
								message: "Unsupported request",
								type: "OAuthException",
								code: 100,
								error_subcode: 2207023,
							},
						},
						400,
					);
				state.igContainers.push(Object.fromEntries(f));
				const videoUrl = f.get("video_url");
				if (videoUrl === null) return json({ id: "900001" });
				// a container from an address: Instagram fetches it at once, so the file must already be shared
				state.igVideoUrls.push(videoUrl);
				const address = new URL(videoUrl);
				urlContainerBad = !(
					address.pathname === "/drive-download" &&
					address.searchParams.get("export") === "download" &&
					address.searchParams.get("confirm") === "t" &&
					state.driveFiles.get(address.searchParams.get("id") ?? "")?.shared
				);
				urlStatusCalls = 0;
				return json({ id: "900002" });
			}
			if (p === "/rupload/900001") {
				if (modes.igRupload === "processing_failed")
					return json(
						{
							debug_info: {
								retriable: false,
								type: "ProcessingFailedError",
								message: "Request processing failed",
							},
						},
						400,
					);
				if (modes.igRupload === "processing_failed_echo")
					return json(
						{
							debug_info: {
								retriable: false,
								type: `ProcessingFailedError${bearer(req)}`,
								message: `echo ${bearer(req)}`,
							},
						},
						400,
					);
				state.igReceived += (await req.arrayBuffer()).byteLength;
				return json({ success: true });
			}
			if (p === "/graph/900002") {
				urlStatusCalls++;
				if (state.igPublished) return json({ status_code: "PUBLISHED" });
				const after = stateAfterPublish();
				if (after) return after;
				if (urlStatusCalls < 2) return json({ status_code: "IN_PROGRESS" });
				if (urlContainerBad || modes.igContainer === "error")
					return json({
						status_code: "ERROR",
						status: "Error: Media upload has failed with error code 2207026",
					});
				if (modes.igContainer === "error_url")
					return json({
						status_code: "ERROR",
						status: "Error: see https://example.com/help/page for details",
					});
				if (modes.igContainer === "error_echo")
					return json({
						status_code: "ERROR",
						status: `Error: ${bearer(req).replace("Bearer ", "")}`,
					});
				return json({ status_code: "FINISHED", status: "Finished" });
			}
			if (p === "/graph/900001") {
				igStatusCalls++;
				if (state.igPublished) return json({ status_code: "PUBLISHED" });
				const after = stateAfterPublish();
				if (after) return after;
				return json({
					status_code: igStatusCalls < 2 ? "IN_PROGRESS" : "FINISHED",
				});
			}
			if (p === "/graph/17841400000000001/media_publish") {
				state.igPublishCalls++;
				if (modes.igPublishAnswer) return answerOf(modes.igPublishAnswer);
				const mode = modes.igPublish ?? "ok";
				if (mode === "not_ready_once" && !notReadyDone) {
					notReadyDone = true;
					return json(
						{
							error: {
								code: 9007,
								error_subcode: 2207027,
								message: `echo ${bearer(req)}`,
							},
						},
						400,
					);
				}
				if (mode === "limit")
					return json({ error: { code: 4, error_subcode: 2207042 } }, 400);
				if (mode === "fail_published") {
					state.igPublished = true;
					return json({}, 500);
				}
				if (mode === "fail_unpublished") return json({}, 500);
				state.igPublished = true;
				return json({ id: "1800001" });
			}
			if (p === "/graph/1800001/insights") {
				state.igInsightsAsked.push("1800001");
				if (modes.igInsights === "rate")
					return json(
						{ error: { code: 4, message: `echo ${bearer(req)}` } },
						400,
					);
				if (modes.igInsights === "permission")
					return json(
						{ error: { code: 10, message: `echo ${bearer(req)}` } },
						400,
					);
				const all: [string, number][] = [
					["views", 900],
					["reach", 700],
					["likes", 80],
					["comments", 5],
					["shares", 3],
					["saved", 11],
					["ig_reels_avg_watch_time", 7500],
				];
				const asked = (url.searchParams.get("metric") ?? "").split(",");
				return json({
					data: all
						.filter(
							([n]) =>
								asked.includes(n) &&
								!(modes.igInsights === "no_saves" && n === "saved"),
						)
						.map(([name, value]) => ({ name, values: [{ value }] })),
				});
			}
			const commentsOf = /^\/graph\/(\d+)\/comments$/.exec(p);
			if (commentsOf) {
				const fields = url.searchParams.get("fields") ?? "";
				extra.commentsAsked.push({ media: commentsOf[1] as string, fields });
				if (modes.igComments === "permission")
					return json(
						{ error: { code: 10, message: `echo ${bearer(req)}` } },
						400,
					);
				if (modes.igComments === "rate")
					return json(
						{ error: { code: 4, message: `echo ${bearer(req)}` } },
						400,
					);
				if (modes.igComments === "other")
					return json({ error: { code: 1234, message: "echo" } }, 400);
				if (modes.igComments === "service")
					return json({ error: { code: 2, message: "echo" } }, 500);
				if (modes.igComments === "http_429") return json({}, 429);
				if (modes.igComments === "http_500") return json({}, 500);
				if (modes.igComments === "fields" && fields.includes("hidden"))
					return json({ error: { code: 100, message: "echo" } }, 400);
				return json({ data: extra.comments[commentsOf[1] as string] ?? [] });
			}
			const mediaInsights = /^\/graph\/(\d+)\/insights$/.exec(p);
			if (
				mediaInsights &&
				catalog.igMedia.some((m) => m.id === mediaInsights[1])
			) {
				state.igInsightsAsked.push(mediaInsights[1] as string);
				const refuse = modes.igMediaRefuse?.[mediaInsights[1] as string];
				if (refuse === "permission")
					return json(
						{ error: { code: 10, message: `echo ${bearer(req)}` } },
						400,
					);
				if (refuse === "service_error")
					return json(
						{ error: { code: 2, message: `echo ${bearer(req)}` } },
						500,
					);
				if (refuse === "network")
					return new Response("bad gateway", { status: 502 });
				if (modes.igMediaInsights === "permission")
					return json(
						{ error: { code: 10, message: `echo ${bearer(req)}` } },
						400,
					);
				if (modes.igMediaInsights === "rate")
					return json(
						{ error: { code: 4, message: `echo ${bearer(req)}` } },
						400,
					);
				const all: [string, number][] = [
					["views", 900],
					["reach", 700],
					["likes", 80],
					["comments", 5],
					["shares", 3],
					["saved", 11],
					["ig_reels_avg_watch_time", 7500],
					["ig_reels_video_view_total_time", 120000],
					["reels_skip_rate", 25],
					["total_interactions", 99],
					["reposts", 2],
					["follows", 4],
					["profile_visits", 30],
				];
				const asked = (url.searchParams.get("metric") ?? "").split(",");
				state.igMetricsAsked.push(asked.join(","));
				if (asked.some((n) => modes.igMetricPermission?.includes(n)))
					return json(
						{ error: { code: 10, message: `echo ${bearer(req)}` } },
						400,
					);
				if (asked.some((n) => modes.igMetricFail?.includes(n)))
					return json(
						{
							error: {
								code: 100,
								message: `metric not supported echo ${bearer(req)}`,
							},
						},
						400,
					);
				return json({
					data: all
						.filter(([n]) => asked.includes(n))
						.map(([name, value]) => ({ name, values: [{ value }] })),
				});
			}
			const accountInsights = /^\/graph\/17841400000000001\/insights$/.exec(p);
			if (accountInsights) {
				const metric = url.searchParams.get("metric") ?? "";
				const breakdown = url.searchParams.get("breakdown") ?? "";
				state.igAccountAsked.push(
					`${metric} ${breakdown} ${url.searchParams.get("since") ?? ""} ${url.searchParams.get("until") ?? ""}`,
				);
				if (modes.igAccountEmpty) return json({ data: [] });
				if (modes.igAccountFail === "permission")
					return json(
						{ error: { code: 10, message: `echo ${bearer(req)}` } },
						400,
					);
				if (modes.igAccountFail === "rate")
					return json(
						{ error: { code: 4, message: `echo ${bearer(req)}` } },
						400,
					);
				if (
					Array.isArray(modes.igAccountFail) &&
					(modes.igAccountFail.includes(metric) ||
						modes.igAccountFail.includes(`${metric}:${breakdown}`))
				)
					return json(
						{ error: { code: 100, message: `unknown echo ${bearer(req)}` } },
						400,
					);
				const values: Record<string, string[]> = {
					follow_type: ["FOLLOWER", "NON_FOLLOWER"],
					contact_button_type: ["CALL", "EMAIL"],
					age: ["18-24", "25-34"],
					city: ["Seoul, South Korea", "Busan, South Korea"],
					country: ["KR", "US"],
					gender: ["F", "M"],
				};
				const lifetime = url.searchParams.get("period") === "lifetime";
				const rows = (values[breakdown] ?? []).map((v, i) => ({
					dimension_values: lifetime ? ["THIS_MONTH", v] : [v],
					value: 100 * (i + 1),
				}));
				return json({
					data: [
						{
							name: metric,
							period: lifetime ? "lifetime" : "day",
							total_value: {
								value: rows.reduce((n, r) => n + r.value, 0) || 42,
								...(rows.length
									? {
											breakdowns: [
												{
													dimension_keys: lifetime
														? ["timeframe", breakdown]
														: [breakdown],
													results: rows,
												},
											],
										}
									: {}),
							},
						},
					],
				});
			}
			if (p === "/graph/1800001")
				return json({ permalink: "https://www.instagram.com/reel/FAKE/" });
			if (
				p === "/graph/17841400000000001/media" &&
				req.method === "GET" &&
				(url.searchParams.get("fields") ?? "").includes("like_count")
			) {
				if (modes.igMedia === "permission")
					return json(
						{ error: { code: 10, message: `echo ${bearer(req)}` } },
						400,
					);
				if (modes.igMedia === "rate")
					return json(
						{ error: { code: 4, message: `echo ${bearer(req)}` } },
						400,
					);
				if (modes.igMedia === "token")
					return json(
						{ error: { code: 190, message: `echo ${bearer(req)}` } },
						401,
					);
				const limit = Number(url.searchParams.get("limit") ?? 25);
				const wanted = (url.searchParams.get("fields") ?? "").split(",");
				const extra = [
					"shortcode",
					"is_shared_to_feed",
					"media_url",
					"media_audio_type",
					"is_ai_generated",
				];
				if (wanted.some((f) => extra.includes(f))) {
					const refused = refuseExtra("ig", "GET /graph/<ig-user>/media", req);
					if (refused) return refused;
				}
				return json({
					data: catalog.igMedia.slice(0, limit).map((m) => ({
						id: m.id,
						caption: m.caption,
						media_type: m.mediaType,
						media_product_type: m.productType,
						permalink: `https://www.instagram.com/${m.productType === "REELS" ? "reel" : "p"}/FAKE${m.id}/`,
						timestamp: m.timestamp,
						like_count: m.likes,
						comments_count: m.comments,
						...(wanted.includes("shortcode") && m.shortcode
							? { shortcode: m.shortcode }
							: {}),
						...(wanted.includes("is_shared_to_feed") &&
						m.isSharedToFeed !== undefined
							? { is_shared_to_feed: m.isSharedToFeed }
							: {}),
						...(wanted.includes("media_url") && m.mediaUrl
							? { media_url: m.mediaUrl }
							: {}),
						...(wanted.includes("media_audio_type") && m.mediaAudioType
							? { media_audio_type: m.mediaAudioType }
							: {}),
						...(wanted.includes("is_ai_generated") &&
						m.isAiGenerated !== undefined
							? { is_ai_generated: m.isAiGenerated }
							: {}),
					})),
					...(catalog.igMedia.length > limit
						? { paging: { next: "https://graph.facebook.com/next" } }
						: {}),
				});
			}
			if (p === "/graph/17841400000000001/media" && req.method === "GET")
				return json({
					data: [
						{
							id: "1800001",
							caption: "",
							permalink: "https://www.instagram.com/reel/FAKE/",
							timestamp: new Date().toISOString(),
						},
					],
				});
			return json({ error: "not found in the fake" }, 404);
		},
	});
	return {
		url: `http://127.0.0.1:${server.port}`,
		modes,
		catalog,
		extra,
		log,
		state,
		stop: () => server.stop(true),
	};
}
