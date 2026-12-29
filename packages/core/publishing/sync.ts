// Channel analysis sync (glossary 동기화, #1674): reads a connected channel's video list, each video's numbers, the follower
// count and (YouTube) the retention curves again through the service's official API, and merges what it read into the
// channel analysis (`channel-analysis.json`, analysis.ts). Two halves:
//   - the readers (`readYouTube`, `readTikTok`, `readInstagram`) call a service client with a token the caller holds and return
//     one `ChannelRead`; none of them touches the store or the vault;
//   - the merge (`mergeChannelRead`, `failChannelRead`) is pure: the stored row and a read in, the new row out.
// `Publisher.syncChannel` joins them: token under the channel lock, reads without it, merge and write in one step.
//
// Merge, never overwrite: a stored row (imported from v1 or made by an earlier sync) keeps every key it has, its
// observations and retention curves stay, and a new observation is appended. A video the list reaches back past and no
// longer names is marked `missing` and stays (`listReach`, #2792). A failed read changes only `errors` and
// `sync.attemptedAt`.

import { defined, truthy } from "../kernel/index.ts";
import {
	CAPTION_MAX_CHARS,
	CHANNEL_SYNC_INTERVAL_MS,
	CHANNEL_SYNC_RETRY_MS,
	type ChannelAnalysis,
	type ChannelAnalysisState,
	type ChannelAnalysisVideo,
	type ChannelStat,
	type ChannelSyncAnalysisState,
	type ChannelSyncMeta,
	type ChannelSyncStatus,
	type FieldsResent,
	INSTAGRAM_BACKFILL_MEDIA_PER_SYNC,
	INSTAGRAM_SYNC_INSIGHTS_MAX,
	latestChannelStat,
	OBSERVE_OLD_EVERY_MS,
	RETENTION_RECENT_MS,
	SCOPE_FOLLOWERS_FIELDS,
	SCOPE_VIDEOS_FIELDS,
	SYNC_TRANSIENT,
	type SyncError,
} from "./analysis.ts";
import type { ServiceFacts } from "./failure.ts";
import { syncError } from "./http.ts";
import type { ChannelInsights, InsightWrite } from "./insights.ts";
import type { InsightsStop, Instagram, InstagramMedia } from "./instagram.ts";
import {
	groupScope,
	publicVideosDue,
	Run,
	readInstagramAccountBlocks,
	readRetentionDetail,
	readVideoTotals,
	readYouTubeChannelBlocks,
	readYouTubeVideoBlocks,
	videosDueForInsights,
} from "./sync-insights.ts";
import { TIKTOK_STATS_SCOPE, type TikTok } from "./tiktok.ts";
import {
	readTikTokBusiness,
	type TikTokBusinessOptions,
} from "./tiktok-business.ts";
import {
	type Channel,
	type GapReason,
	type MetricName,
	type MetricSnapshot,
	type Platform,
	PublishError,
} from "./types.ts";
import type { YouTube, YouTubeVideo } from "./youtube.ts";

const DAY = 24 * 60 * 60 * 1000;
/** A video this young is observed on every sync: its numbers move fast. */
export const OBSERVE_EVERY_SYNC_UNTIL_MS = 7 * DAY;
/** The retention curves one YouTube sync reads at most (two Analytics requests each since #1770, no Data API quota). */
export const YOUTUBE_RETENTION_PER_SYNC = 20;
const RETENTION_SETTLED_AGAIN_MS = 7 * DAY;
const INSTAGRAM_INSIGHTS_WINDOW_MS = 30 * DAY;
/** Posts one Instagram sync lists: one request, no more pages. */
export const INSTAGRAM_SYNC_MAX_MEDIA = 50;

/** One video a read named, with what the read could say about it. */
export interface SyncedVideo {
	readonly videoId: string;
	readonly title: string;
	/** When the service says it was published; absent when it did not (the merge keeps the stored time, no guess is made). */
	readonly publishedAt?: string;
	readonly caption?: string;
	readonly url?: string;
	readonly thumbnailUrl?: string;
	readonly durationSeconds?: number;
	readonly contentType?: string;
	/** YouTube only. */
	readonly privacyStatus?: "private" | "unlisted" | "public";
	/** YouTube only: `videos.list` answered for it, so it exists now (the row's `verifiedAt` and `seenAt` move). */
	readonly verified?: boolean;
	/**
	 * What a service's answer said that a sync used to drop (#1766), kept as the row's own optional keys (`analysis.ts`
	 * `ChannelAnalysisVideo`): YouTube `tags`, `categoryId`, `defaultLanguage`, `defaultAudioLanguage`; TikTok `height`,
	 * `width`, `isAigc`, `embedLink`; Instagram `shortcode`, `isSharedToFeed`, `mediaUrl`, `mediaAudioType`, `isAiGenerated`.
	 */
	readonly listed?: ListedFields;
	/** The numbers this read got for the video, and the ones the service did not give. */
	readonly observation?: {
		readonly values: Partial<Record<MetricName, number>>;
		readonly gaps: MetricSnapshot["gaps"];
	};
	/** Instagram: this sync asked the post's insights and Instagram answered or refused them with a code about the post (a network or service failure does not count), so the one-time fill does not pick it again (#1770). */
	readonly insightsAttemptedAt?: string;
	/** Instagram: the observation is added whatever the cadence (a post whose insights the one-time fill read). */
	readonly forceObserve?: boolean;
	/** A retention curve this read took (YouTube): no points means the report was empty. */
	readonly retention?: {
		readonly points: readonly { elapsed: number; ratio: number }[];
	};
}

/** The row keys a read can add beyond title, time, address and numbers (#1766). Each is absent when the service did not say. */
export type ListedFields = Partial<
	Pick<
		ChannelAnalysisVideo,
		| "tags"
		| "categoryId"
		| "defaultLanguage"
		| "defaultAudioLanguage"
		| "creatorContentType"
		| "height"
		| "width"
		| "isAigc"
		| "embedLink"
		| "shortcode"
		| "isSharedToFeed"
		| "mediaUrl"
		| "mediaAudioType"
		| "isAiGenerated"
	>
>;
/**
 * The keys a YouTube `videos.list` answer sets (with `caption`, the description): a video it answers is rewritten from it.
 * Not `creatorContentType`: that one comes from the Analytics totals report, which may not cover a video this sync (it
 * failed, or the video is not in it), and then the stored value stays.
 */
const YOUTUBE_LISTED_KEYS = [
	"tags",
	"categoryId",
	"defaultLanguage",
	"defaultAudioLanguage",
] as const;

/** What one read of a channel found. */
export interface ChannelRead {
	readonly videos: readonly SyncedVideo[];
	/** Every id the list named, including ones with no row to write (`videos.list` did not answer for them). */
	readonly listedIds: readonly string[];
	/** The video list was read. False when the service refused the list itself (a missing scope). */
	readonly videosRead: boolean;
	/** A stored video published after this and not named is gone from the channel (ms, `listReach`). */
	readonly reach: number;
	readonly followers?: number;
	/** The channel's other counts the request that gave the followers also gave (#1766). */
	readonly counts?: Omit<ChannelStat, "fetchedAt" | "followers">;
	/** The series and breakdowns this read got (#1770); each is written to the channel's insights file. */
	readonly insights?: readonly InsightWrite[];
	/** What this read could not get; it replaces the stored list. */
	readonly errors: readonly SyncError[];
}

// ---- readers

/** The posts at each end of a list cut short that say how far it reaches (`listReach`). */
const REACH_END_POSTS = 5;

/**
 * Whether a list that has no next page is the whole channel: it holds at least as many posts as the service counts there.
 * A service can answer with a list that is empty or stops short, and one taken for whole would mark every live post
 * outside it. Where the service gave no count, a list that holds anything is taken for whole.
 */
export const listIsWhole = (
	noNextPage: boolean,
	listed: number,
	counted: number | undefined,
): boolean => noNextPage && listed >= (counted ?? 1);

/**
 * How far back a read's list reaches (ms): a post published after this that the list does not name is not on the channel.
 * `times` are the listed posts' publication times in the service's own order, newest first. A whole list
 * (`listIsWhole`) reaches everything. One cut short reaches back to the newest of its last `REACH_END_POSTS` posts, not to
 * its last one: a list may hold a post above the place its time gives it (a pinned one, a trial reel shared later), and
 * one of those at the end would stretch the reach over live posts. It reaches nothing when a time is missing or the list
 * runs oldest first.
 */
export function listReach(
	times: readonly (string | undefined)[],
	whole: boolean,
): number {
	if (whole) return Number.NEGATIVE_INFINITY;
	const at = times.map((time) => Date.parse(time ?? ""));
	if (at.length === 0 || at.some(Number.isNaN)) return Number.POSITIVE_INFINITY;
	const front = Math.max(...at.slice(0, REACH_END_POSTS));
	const end = Math.max(...at.slice(-REACH_END_POSTS));
	// oldest first: what is cut off is the newest, so no time says what should have been there
	return front < end ? Number.POSITIVE_INFINITY : end;
}

/** A read whose list was answered. What the service did not say is left out. */
const answeredRead = ({
	insights,
	followers,
	counts,
	...read
}: Pick<ChannelRead, "videos" | "reach" | "errors"> & {
	listedIds?: readonly string[];
	insights?: readonly InsightWrite[] | undefined;
	followers?: number | undefined;
	counts?: ChannelRead["counts"] | undefined;
}): ChannelRead => ({
	listedIds: read.videos.map((v) => v.videoId),
	...read,
	videosRead: true,
	...(insights?.length ? { insights } : {}),
	...defined({ followers }),
	...(counts && Object.keys(counts).length ? { counts } : {}),
});

/** The row keys a video's own answer gave; nothing when it gave none. */
const listedOf = (listed: ListedFields) =>
	Object.keys(listed).length ? { listed } : {};

/** The title of a post that has none: the first line of its words. */
const headline = (words: string) => words.split("\n")[0]?.slice(0, 200) ?? "";

/** The `errors` line of a request the service answered only without the fields added in #1766. */
const resent = (scope: string, answer: { fieldsResent?: FieldsResent }) =>
	answer.fieldsResent ? [{ scope, reason: answer.fieldsResent }] : [];

/**
 * The follower count and what its request also gave. A refusal (`error`) goes to `errors` and costs only these numbers,
 * except a refused token, which ends the sync.
 */
async function readFollowers<
	T extends { followers?: number; fieldsResent?: FieldsResent },
>(
	errors: SyncError[],
	ask: () => Promise<T>,
	countsOf: (stats: T) => NonNullable<ChannelRead["counts"]>,
) {
	try {
		const stats = await ask();
		errors.push(...resent(SCOPE_FOLLOWERS_FIELDS, stats));
		if (stats.followers === undefined)
			errors.push({ scope: "followers", reason: "not_available" });
		return { followers: stats.followers, counts: countsOf(stats) };
	} catch (error) {
		if (error instanceof PublishError && error.code === "token_rejected")
			throw error;
		errors.push(syncError("followers", error));
		return { error };
	}
}

/**
 * YouTube: `channels.list` (subscribers, the uploads playlist), `playlistItems` (up to 500 uploads, 50 a request),
 * `videos.list` (50 ids a request), one Analytics report for every video's average watch, then the due retention
 * curves (at most `YOUTUBE_RETENTION_PER_SYNC`). A failure of the first three throws (nothing was read); the report and
 * the curves are partial: their failure goes to `errors` and the rest stands.
 */
export async function readYouTube(input: {
	yt: YouTube;
	accessToken: string;
	/** The channel id the connection was made for: a token that answers for another one is refused. */
	accountId: string;
	prev?: ChannelAnalysis;
	/** The channel's insights file as it is stored: tells which blocks are due (#1770). */
	prevInsights?: ChannelInsights;
	now: number;
	/** A person started the sync: the blocks are read whatever their cadence. */
	manual?: boolean;
	/** False when the insights file cannot be read: the reports that only fill it are not asked (they would repeat every sync). */
	tables?: boolean;
	retentionLimit?: number;
}): Promise<ChannelRead> {
	const { yt, accessToken, now } = input;
	const uploads = await yt.uploads(accessToken);
	if (uploads.channelId !== input.accountId)
		throw new PublishError(
			"identity_mismatch",
			"the token answers for another YouTube channel; connect again",
		);
	const details = await yt.videoDetails(accessToken, uploads.ids);
	const errors: SyncError[] = [];
	const since = new Date(
		Math.min(
			now,
			...[...details.values()].flatMap((d) =>
				d.publishedAt ? [Date.parse(d.publishedAt)] : [],
			),
		),
	);
	let report: Awaited<ReturnType<YouTube["topVideos"]>> | undefined = {
		rows: new Map(),
		full: false,
	};
	if (details.size)
		try {
			report = await yt.topVideos(accessToken, since);
		} catch (error) {
			report = undefined;
			errors.push(syncError("analytics", error));
		}
	const refused = typeof report === "string" ? report : undefined;
	if (refused) errors.push({ scope: "analytics", reason: refused });
	const rows = typeof report === "object" ? report.rows : undefined;
	// the reports of #1770 run only where the first report was answered: a refusal of the first would be every one's
	const run = new Run(errors);
	if (!rows || details.size === 0) run.stopAll = true;
	const totals = await readVideoTotals(run, yt, accessToken, since);

	const videos: SyncedVideo[] = [];
	for (const id of uploads.ids) {
		const d: YouTubeVideo | undefined = details.get(id);
		if (!d) continue;
		const row = rows?.get(id);
		const total = totals?.get(id);
		const missing: GapReason | undefined =
			refused ?? (rows && !row ? "not_available" : undefined);
		videos.push({
			videoId: id,
			title: d.title,
			...truthy({ publishedAt: d.publishedAt, thumbnailUrl: d.thumbnailUrl }),
			...defined({ durationSeconds: d.durationSeconds }),
			...truthy({ privacyStatus: d.privacyStatus, caption: d.description }),
			...listedOf(
				truthy({
					creatorContentType: total?.creatorContentType,
					tags: d.tags,
					categoryId: d.categoryId,
					defaultLanguage: d.defaultLanguage,
					defaultAudioLanguage: d.defaultAudioLanguage,
				}),
			),
			url: `https://www.youtube.com/watch?v=${id}`,
			verified: true,
			observation: {
				values: {
					...d.values,
					...defined({
						avgWatchSeconds: row?.avgWatchSeconds,
						retentionPercent: row?.retentionPercent,
					}),
					...total?.values,
				},
				gaps: missing
					? (["avgWatchSeconds", "retentionPercent"] as const).map(
							(metric) => ({ metric, reason: missing }),
						)
					: [],
			},
		});
	}

	// the series and breakdowns of #1770, each report its own attempt (sync-insights.ts)
	const { tables = true, manual = false, prevInsights: prev } = input;
	const asking = { run, yt, accessToken, now };
	const writes: InsightWrite[] = [];
	if (tables) {
		writes.push(
			...(await readYouTubeChannelBlocks({
				...asking,
				manual,
				prev,
				oldest: since,
			})),
		);
		for (const video of videosDueForInsights(videos, prev, now, manual))
			writes.push(...(await readYouTubeVideoBlocks({ ...asking, video })));
	}

	// the due curves; an account whose report was refused, or that failed, is not asked again this run
	const curves = new Map<string, NonNullable<SyncedVideo["retention"]>>();
	if (rows) {
		const latest = new Map(
			(input.prev?.videos ?? []).map((v) => [
				v.videoId,
				v.retention.at(-1)?.fetchedAt,
			]),
		);
		for (const v of retentionToRead(
			videos,
			latest,
			now,
			input.retentionLimit ?? YOUTUBE_RETENTION_PER_SYNC,
		)) {
			const published = new Date(v.publishedAt as string);
			try {
				const curve = await yt.retentionCurve(
					accessToken,
					v.videoId,
					published,
				);
				if (typeof curve === "string") {
					errors.push({ scope: "retention", reason: curve });
					break;
				}
				curves.set(v.videoId, curve);
			} catch (error) {
				errors.push(syncError("retention", error));
				break;
			}
			const detail = tables
				? await readRetentionDetail({
						...asking,
						videoId: v.videoId,
						since: published,
					})
				: undefined;
			if (detail) writes.push(detail);
		}
	}
	return answeredRead({
		videos: videos.map((v) => ({
			...v,
			...defined({ retention: curves.get(v.videoId) }),
		})),
		listedIds: uploads.ids,
		// only a whole list judges: a place in the uploads is the upload's and `publishedAt` is when the video went public,
		// so an old private upload made public yesterday can stand past the cut with a new time
		reach: listIsWhole(uploads.complete, uploads.ids.length, uploads.videoCount)
			? Number.NEGATIVE_INFINITY
			: Number.POSITIVE_INFINITY,
		insights: writes,
		followers: uploads.subscribers,
		counts: defined({
			totalViews: uploads.totalViews,
			videoCount: uploads.videoCount,
		}),
		errors,
	});
}

/**
 * The videos whose curve is due, in the order a sync reads them: never read first (newest published first), then the
 * oldest look first. Only videos anyone can watch have a curve worth keeping.
 */
export function retentionToRead(
	videos: readonly SyncedVideo[],
	latestFetchedAt: ReadonlyMap<string, string | undefined>,
	now: number,
	limit: number,
): SyncedVideo[] {
	return publicVideosDue(videos, {
		now,
		limit,
		lastRead: (v) => latestFetchedAt.get(v.videoId),
		due: (age, sinceRead) =>
			sinceRead === undefined ||
			// a sync a few minutes before the six hours are up still counts
			sinceRead >=
				(age < RETENTION_RECENT_MS
					? CHANNEL_SYNC_INTERVAL_MS
					: RETENTION_SETTLED_AGAIN_MS) -
					15 * 60 * 1000,
	});
}

/**
 * TikTok: the account's own videos with their counts (`video/list`, up to 100, 20 a request) and the follower count
 * (`user/info`, one request, only when the connection was granted `user.info.stats`: the sign-in asks for it since
 * #1750, a connection made before that has to be connected again). `scopes` are the ones the token refresh just reported.
 */
export async function readTikTok(input: {
	tt: TikTok;
	accessToken: string;
	scopes: readonly string[];
	business?: TikTokBusinessOptions;
	now?: number;
	tables?: boolean;
}): Promise<ChannelRead> {
	const errors: SyncError[] = [];
	let list: Awaited<ReturnType<TikTok["videoList"]>>;
	try {
		list = await input.tt.videoList(input.accessToken);
	} catch (error) {
		// no list permission: nothing is read, not even the follower count, and the caller records the refusal
		if (error instanceof PublishError && error.code === "scope_missing")
			return {
				videos: [],
				listedIds: [],
				videosRead: false,
				reach: Number.POSITIVE_INFINITY,
				errors: [syncError("videos", error)],
			};
		throw error;
	}
	// TikTok refused the fields added in #1766 and the list was read without them: the sync says so
	errors.push(...resent(SCOPE_VIDEOS_FIELDS, list));
	let account: Pick<ChannelRead, "followers" | "counts"> = {};
	if (!input.scopes.includes(TIKTOK_STATS_SCOPE))
		errors.push({ scope: "followers", reason: "scope_missing" });
	else
		account = await readFollowers(
			errors,
			() => input.tt.accountStats(input.accessToken),
			(stats) =>
				defined({
					following: stats.following,
					totalLikes: stats.totalLikes,
					videoCount: stats.videoCount,
				}),
		);
	const business = await readTikTokBusiness(
		input.business,
		list.videos.map((video) => video.id),
		input.now ?? Date.now(),
		input.tables !== false,
	);
	if (business?.failure)
		errors.push({
			scope: "tiktok_business",
			reason: business.failure,
			...truthy({ service: business.service }),
		});
	const videos = list.videos.map((v): SyncedVideo => {
		const extra = business?.rows.get(v.id);
		// the description is what the person wrote; a video without a title shows its first line, and one without a
		// description keeps the title as its caption
		const words = (v.description.trim() ? v.description : v.title).trim();
		return {
			videoId: v.id,
			title: headline((v.title.trim() ? v.title : v.description).trim()),
			...truthy({
				caption: words.slice(0, CAPTION_MAX_CHARS),
				publishedAt: v.createdAt,
				url: v.shareUrl,
				thumbnailUrl: v.coverUrl,
			}),
			...defined({ durationSeconds: v.durationSeconds }),
			contentType: "video",
			...listedOf({
				...defined({ height: v.height, width: v.width, isAigc: v.isAigc }),
				...truthy({ embedLink: v.embedLink }),
			}),
			observation: {
				values: { ...v.values, ...extra?.values },
				gaps: extra?.gaps ?? [],
			},
		};
	});
	return answeredRead({
		videos,
		insights: business?.insights,
		reach: listReach(
			list.videos.map((v) => v.createdAt),
			listIsWhole(
				list.complete,
				list.videos.length,
				account.counts?.videoCount,
			),
		),
		...account,
		errors,
	});
}

const instagramContentType = (
	m: Pick<InstagramMedia, "productType" | "mediaType">,
) =>
	m.productType === "REELS"
		? "reel"
		: m.productType === "FEED"
			? m.mediaType === "CAROUSEL_ALBUM"
				? "carousel"
				: "feed"
			: "unknown";

/**
 * Instagram, a fixed number of requests (#1674, #1770): the media list (1, the newest 50 with likes and comments), the
 * follower count (1), the insights of the newest reels of the last 30 days (`INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL` each, at
 * most `INSTAGRAM_SYNC_INSIGHTS_MAX`), the insights of posts that never had them (photos, carousels, older reels:
 * `INSTAGRAM_BACKFILL_MEDIA_PER_SYNC` at most, each marked with `insightsAttemptedAt` so it is asked once), the account
 * insights that are due, and, only when Graph refuses the fields added in #1766, the list and the follower count once
 * more each without them. The comment text of #1771 is a separate read in sync-extra.ts (`INSTAGRAM_SYNC_COMMENTS_MAX`
 * more); this read and that one together are at most `INSTAGRAM_SYNC_REQUESTS_MAX` requests. A refusal that every later request
 * would get too (no permission, too many calls), from the follower count or from an insights request, ends the insights
 * for this sync; those posts keep the likes and comments the list gave. The daemon's timer runs this too (#1750), so a
 * reel the merge would not observe in this sync (older than a week and observed within the last 20 hours,
 * `shouldObserve`) is not asked for its insights: that is what the bound counts in the worst case, and a timer sync that
 * finds nothing due costs the media list and the follower count.
 *
 * A group of the added insights that Instagram refuses for a reason of its own is over after it failed on two posts
 * without ever answering (one `errors` entry, not one per post): the next sync tries it again.
 */
export async function readInstagram(input: {
	ig: Instagram;
	account: { igUserId: string; pageToken: string };
	now: number;
	/** The channel's stored row: tells which reels this sync would observe. */
	prev?: ChannelAnalysis;
	/** A person started the sync, so every reel is observed (`shouldObserve`). */
	manual: boolean;
	insightsMax?: number;
	/** How many posts that never had insights this sync asks (`INSTAGRAM_BACKFILL_MEDIA_PER_SYNC`). */
	backfillMax?: number;
	/** The channel's insights file as it is stored: tells which account insights are due (#1770). */
	prevInsights?: ChannelInsights;
	/** False when the insights file cannot be read: the account insights that only fill it are not asked. */
	tables?: boolean;
}): Promise<ChannelRead> {
	const { ig, account, now } = input;
	const list = await ig.mediaList(account, INSTAGRAM_SYNC_MAX_MEDIA);
	const errors: SyncError[] = [];
	// the list was read without the fields added in #1766 (Graph refused them, or the permission they may need): the sync says so
	errors.push(...resent(SCOPE_VIDEOS_FIELDS, list));
	// a refusal every later request would get too (no permission, too many calls) ends the insights for this sync
	let stopped: InsightsStop | undefined;
	const { error, ...numbers } = await readFollowers(
		errors,
		() => ig.accountStats(account),
		(stats) =>
			defined({ following: stats.following, videoCount: stats.mediaCount }),
	);
	if (
		error instanceof PublishError &&
		(error.code === "rate_limited" || error.code === "scope_missing")
	) {
		stopped = error.code;
		errors.push(syncError("insights", error));
	}
	const run = new Run(errors);
	if (stopped) run.stopAll = true;
	const newest = [...list.items].sort((a, b) =>
		b.timestamp.localeCompare(a.timestamp),
	);
	const lastObservation = new Map(
		(input.prev?.videos ?? []).map((v) => [v.videoId, v.observations.at(-1)]),
	);
	const wanted = new Set(
		newest
			.filter(
				(m) =>
					m.productType === "REELS" &&
					now - Date.parse(m.timestamp) <= INSTAGRAM_INSIGHTS_WINDOW_MS,
			)
			.slice(0, input.insightsMax ?? INSTAGRAM_SYNC_INSIGHTS_MAX)
			// a reel the merge will not observe in this sync gets no request for numbers that would be thrown away
			.filter((m) =>
				shouldObserve(
					lastObservation.get(m.id),
					m.timestamp,
					now,
					input.manual,
				),
			)
			.map((m) => m.id),
	);
	// posts nobody asked the insights of yet, newest first: a reel older than 30 days or past the newest ten, a photo, a
	// carousel (the list holds the album, not its children, which have no insights)
	const asked = new Set(
		(input.prev?.videos ?? []).flatMap((v) =>
			v.insightsAttemptedAt ? [v.videoId] : [],
		),
	);
	const backfill = new Set(
		newest
			.filter(
				(m) =>
					!wanted.has(m.id) &&
					!asked.has(m.id) &&
					(m.productType === "REELS" || m.productType === "FEED"),
			)
			.slice(0, input.backfillMax ?? INSTAGRAM_BACKFILL_MEDIA_PER_SYNC)
			.map((m) => m.id),
	);
	// the groups of the added insights: how often each failed, and whether it ever answered, in this run
	const groupFailed = new Map<string, number>();
	const groupAnswered = new Set<string>();
	const skip = new Set<string>();
	const videos: SyncedVideo[] = [];
	for (const m of newest) {
		const values: Partial<Record<MetricName, number>> = defined({
			likes: m.likes,
			comments: m.comments,
		});
		const gaps: MetricSnapshot["gaps"][number][] = [];
		let attempted = false;
		if ((wanted.has(m.id) || backfill.has(m.id)) && !stopped) {
			const r = await ig.insights(account, m.id, {
				stopOnRefusal: true,
				extended: true,
				kind: m.productType === "REELS" ? "REELS" : "FEED",
				skip,
				// a post nobody asked about yet that Instagram refuses for a permission (an old post made before the account was
				// a business account) must not stop the reads of every other post
				...(backfill.has(m.id) ? { permissionEndsPost: true } : {}),
			});
			Object.assign(values, r.values);
			for (const g of r.gaps)
				gaps.push({ metric: g.metric as MetricName, reason: g.reason });
			for (const id of r.answered ?? []) groupAnswered.add(id);
			for (const id of r.failed ?? []) {
				const n = (groupFailed.get(id) ?? 0) + 1;
				groupFailed.set(id, n);
				if (n >= 2 && !groupAnswered.has(id)) skip.add(id);
			}
			if (r.stopped) {
				stopped = r.stopped;
				run.stopAll = true;
				errors.push({ scope: "insights", reason: r.stopped });
			}
			// marked as asked only when Instagram answered something or refused this post with a code of its own: a
			// network failure or a service error says nothing about the post, and the next sync asks again
			else attempted = r.answeredAny || r.refused;
		}
		const caption = m.caption.trim();
		videos.push({
			videoId: m.id,
			title: headline(caption),
			...truthy({ caption: caption.slice(0, CAPTION_MAX_CHARS) }),
			...listedOf({
				...truthy({ shortcode: m.shortcode }),
				...defined({ isSharedToFeed: m.isSharedToFeed }),
				...truthy({ mediaUrl: m.mediaUrl, mediaAudioType: m.mediaAudioType }),
				...defined({ isAiGenerated: m.isAiGenerated }),
			}),
			publishedAt: m.timestamp,
			...truthy({ url: m.permalink, thumbnailUrl: m.thumbnailUrl }),
			contentType: instagramContentType(m),
			...truthy({
				insightsAttemptedAt: attempted && new Date(now).toISOString(),
				forceObserve: attempted && backfill.has(m.id),
			}),
			observation: { values, gaps },
		});
	}
	// a group that failed and never answered in this run is one entry, however many posts it was asked for
	for (const [id] of groupFailed)
		if (!groupAnswered.has(id))
			run.note({ scope: groupScope(id), reason: "not_available" });
	const writes =
		run.stopAll || input.tables === false
			? []
			: await readInstagramAccountBlocks({
					run,
					ig,
					account,
					now,
					prev: input.prevInsights,
				});
	return answeredRead({
		videos,
		// the service's order: `videos` is sorted here and would always look newest first
		reach: listReach(
			list.items.map((m) => m.timestamp),
			listIsWhole(list.complete, list.items.length, numbers.counts?.videoCount),
		),
		insights: writes,
		...numbers,
		errors,
	});
}

// ---- merge

type Row = ChannelAnalysis["videos"][number];

/** Whether a sync adds an observation for a video now (see `OBSERVE_OLD_EVERY_MS`). */
export function shouldObserve(
	last: Pick<MetricSnapshot, "fetchedAt"> | undefined,
	publishedAt: string | undefined,
	now: number,
	manual: boolean,
): boolean {
	if (manual || !last) return true;
	// a video with no known time counts as an old one
	if (now - Date.parse(publishedAt ?? "") < OBSERVE_EVERY_SYNC_UNTIL_MS)
		return true;
	return now - Date.parse(last.fetchedAt) >= OBSERVE_OLD_EVERY_MS;
}

/** A post that a publish record of this computer says went out. */
export interface RecordedPost {
	readonly postId: string;
	/** The record's `publishAt`, else when the record was made. */
	readonly sentAt: string;
}

export interface MergeContext {
	readonly channelId: string;
	readonly platform: Platform;
	readonly now: number;
	/** A person started the sync: every video gets an observation. */
	readonly manual: boolean;
	/** The channel's published posts a list should name (#2792); those without a row are judged by these. */
	readonly recorded?: readonly RecordedPost[];
}

const emptyRow = (channelId: string): ChannelAnalysis => ({
	channelId,
	videos: [],
	stats: [],
	errors: [],
});

/** What a merge did, for the sync's answer. */
export interface MergeOutcome {
	readonly row: ChannelAnalysis;
	readonly added: number;
	readonly observed: number;
}

/** The stored row of a channel and one read in; the new row out. The stored row is not changed. */
export function mergeChannelRead(
	prev: ChannelAnalysis | undefined,
	read: ChannelRead,
	ctx: MergeContext,
): MergeOutcome {
	const base = prev ?? emptyRow(ctx.channelId);
	const at = new Date(ctx.now).toISOString();
	const stored = new Map<string, Row>(
		base.videos
			.filter((v) => v.platform === ctx.platform)
			.map((v) => [v.videoId, v]),
	);
	const touched = new Map<string, Row>();
	let added = 0;
	let observed = 0;
	for (const v of read.videos) {
		const old = stored.get(v.videoId);
		const { missing: _gone, ...storedKeys } = (old ?? {}) as Row;
		// a YouTube video that `videos.list` answered for is rewritten from that answer: what it no longer says (a removed
		// tag, an emptied description) goes from the row too, so no YouTube text outlives the 30-day rule by being kept
		// from an older answer. Everything else a stored row has stays.
		const kept: Record<string, unknown> = { ...storedKeys };
		if (ctx.platform === "youtube" && v.verified) {
			for (const key of YOUTUBE_LISTED_KEYS) delete kept[key];
			delete kept.caption;
		}
		if (!old) added++;
		const { observation } = v;
		const observe =
			observation !== undefined &&
			(Object.keys(observation.values).length > 0 ||
				observation.gaps.length > 0) &&
			(v.forceObserve ||
				shouldObserve(
					old?.observations.at(-1),
					v.publishedAt ?? old?.publishedAt,
					ctx.now,
					ctx.manual,
				));
		if (observe) observed++;
		const id = old?.id ?? `${ctx.platform}:${v.videoId}`;
		const row: Row = {
			...kept,
			id,
			platform: ctx.platform,
			videoId: v.videoId,
			channelId: ctx.channelId,
			title: v.title || old?.title || "",
			// the service's time, else the stored one; only a row with neither (a brand-new video whose time the service did
			// not give) takes the time of this sync, so no date is made up for an old row
			publishedAt: v.publishedAt ?? old?.publishedAt ?? at,
			seenAt: at,
			...truthy({
				url: v.url ?? old?.url,
				thumbnailUrl: v.thumbnailUrl ?? old?.thumbnailUrl,
			}),
			...defined({ caption: v.caption, durationSeconds: v.durationSeconds }),
			...v.listed,
			...truthy({
				insightsAttemptedAt: v.insightsAttemptedAt,
				contentType: v.contentType ?? old?.contentType,
				privacyStatus: v.privacyStatus,
				verifiedAt: v.verified && at,
			}),
			observations: [
				...(old?.observations ?? []),
				...(observe
					? [
							{
								recordId: id,
								platform: ctx.platform,
								fetchedAt: at,
								values: observation.values,
								gaps: observation.gaps,
							},
						]
					: []),
			],
			retention: [
				...(old?.retention ?? []),
				...(v.retention
					? [{ fetchedAt: at, points: [...v.retention.points] }]
					: []),
			],
		};
		touched.set(v.videoId, row);
	}
	const named = new Set(read.listedIds);
	const videos: Row[] = base.videos.map((v) => {
		if (v.platform !== ctx.platform) return v;
		const row = touched.get(v.videoId);
		if (row) return row;
		if (!read.videosRead) return v;
		// named without an answer of its own (a YouTube id `videos.list` skipped): the post is there
		if (named.has(v.videoId)) {
			const { missing, ...there } = v;
			return missing ? (there as Row) : v;
		}
		// inside what the list reaches and not in it: gone from the channel (the row and its numbers stay). Judged now
		// and stored, because newer posts push this one out of the list later
		return !v.missing && Date.parse(v.publishedAt) > read.reach
			? { ...v, missing: true }
			: v;
	});
	for (const [id, row] of touched) if (!stored.has(id)) videos.push(row);
	// a post that only a publish record has is kept by its id, as it has no row to mark
	const missingPosts = new Set(base.missingPosts);
	if (read.videosRead) {
		for (const post of ctx.recorded ?? []) {
			const sent = Date.parse(post.sentAt);
			// a day: a service's list can lag behind a new post
			if (sent > read.reach && ctx.now - sent >= DAY)
				missingPosts.add(post.postId);
		}
		for (const id of named) missingPosts.delete(id);
		for (const v of videos)
			if (v.platform === ctx.platform) missingPosts.delete(v.videoId);
	}
	const { missingPosts: _before, ...rest } = base;
	const sync: ChannelSyncMeta = {
		...base.sync,
		attemptedAt: at,
		...(read.videosRead
			? { syncedAt: at, listed: read.listedIds.length, added }
			: {}),
	};
	return {
		row: {
			...rest,
			videos,
			...(missingPosts.size ? { missingPosts: [...missingPosts] } : {}),
			// a line is kept when the service gave any number: a YouTube channel that hides its subscribers still gives its
			// total views and video count, so `followers` is not what decides
			stats:
				read.followers !== undefined || read.counts
					? [
							...base.stats,
							{
								fetchedAt: at,
								...defined({ followers: read.followers }),
								...read.counts,
							},
						]
					: base.stats,
			errors: [...read.errors],
			sync,
		},
		added,
		observed,
	};
}

/** A sync that read nothing: the row keeps its videos, numbers and followers, takes the reason, and notes the attempt. */
export function failChannelRead(
	prev: ChannelAnalysis | undefined,
	code: string,
	ctx: Pick<MergeContext, "channelId" | "now">,
	service?: ServiceFacts,
): ChannelAnalysis {
	const base = prev ?? emptyRow(ctx.channelId);
	return {
		...base,
		errors: [{ scope: "sync", reason: code, ...truthy({ service }) }],
		sync: { ...base.sync, attemptedAt: new Date(ctx.now).toISOString() },
	};
}

// ---- status

/** When an automatic sync of a channel is next due (ms): six hours after the last attempt, one hour after a failure that may pass. */
export function syncDueAt(
	sync: Pick<ChannelSyncMeta, "attemptedAt"> | undefined,
	errors: readonly SyncError[],
): number {
	if (!sync) return 0;
	const failed = errors.find((e) => e.scope === "sync");
	return (
		Date.parse(sync.attemptedAt) +
		(failed && SYNC_TRANSIENT.has(failed.reason)
			? CHANNEL_SYNC_RETRY_MS
			: CHANNEL_SYNC_INTERVAL_MS)
	);
}

/**
 * Every channel's sync state from the stored files alone (the screen polls this, so it never reads the keychain).
 * `timerOn`: the daemon's timer runs, so a channel it syncs by itself has a next time.
 */
export function channelSyncStatuses(
	channels: readonly Pick<Channel, "id" | "platform" | "name">[],
	analysis: ChannelAnalysisState | ChannelSyncAnalysisState | null,
	now: number,
	timerOn: boolean,
	/**
	 * Whether the policy (#336, `metricsShown`) lets this channel's numbers out. Asked only for a channel that has numbers,
	 * and its `counts` are null when it says no. The default shows every channel's.
	 */
	shown: (channel: Pick<Channel, "id" | "platform">) => boolean = () => true,
): ChannelSyncStatus[] {
	const rows = new Map((analysis?.channels ?? []).map((c) => [c.channelId, c]));
	return channels.map((channel) => {
		const row = rows.get(channel.id);
		const latest = latestChannelStat(row?.stats ?? []);
		return {
			channelId: channel.id,
			platform: channel.platform,
			name: channel.name,
			attemptedAt: row?.sync?.attemptedAt ?? null,
			syncedAt: row?.sync?.syncedAt ?? null,
			listed: row?.sync?.listed ?? null,
			added: row?.sync?.added ?? null,
			errors: row?.errors ?? [],
			counts: latest !== null && !shown(channel) ? null : latest,
			nextAutoAt: timerOn
				? new Date(
						Math.max(syncDueAt(row?.sync, row?.errors ?? []), now),
					).toISOString()
				: null,
		};
	});
}
