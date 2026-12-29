import type { ServiceFacts } from "./failure.ts";
import {
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
} from "./instagram-groups.ts";
import {
	type MetricSnapshot,
	type Platform,
	PRIVACY,
	type Privacy,
} from "./types.ts";

/** How often the daemon syncs a channel (#1674): every 6 hours while it runs, for every service (Instagram too, `docs/decisions.md` 2026-11-25). */
export const CHANNEL_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** The same interval in hours, for the words that tell it (the screen, the CLI help). */
export const CHANNEL_SYNC_INTERVAL_HOURS =
	CHANNEL_SYNC_INTERVAL_MS / (60 * 60 * 1000);
/** How soon a failed automatic sync is tried again: only for a failure that may pass by itself (`SYNC_TRANSIENT`). */
export const CHANNEL_SYNC_RETRY_MS = 60 * 60 * 1000;
/**
 * An older video gets one observation about every day, however often the daemon syncs (the file does not grow with the
 * video count times four a day). A little under 24 h so a sync that ran a few minutes early still counts as a day on. A
 * sync a person starts always observes. The same cadence reads a daily table again (the tables of #1770).
 */
export const OBSERVE_OLD_EVERY_MS = 20 * 60 * 60 * 1000;
/** A curve (and a video's daily and traffic tables) still moves while its video is young: under 28 days old it is read again on each cadence, an older one after 7 days. */
export const RETENTION_RECENT_MS = 28 * 24 * 60 * 60 * 1000;
/** Instagram insights cost requests per reel (one per metric group, `Instagram.insights`): only the newest reels of the last 30 days, at most this many a sync. */
export const INSTAGRAM_SYNC_INSIGHTS_MAX = 10;
/** Posts that never had insights, which one sync asks besides the newest reels (the older ones are filled a few at a time). */
export const INSTAGRAM_BACKFILL_MEDIA_PER_SYNC = 5;
/**
 * The requests the media list and the follower count are sent once more, without the fields added in #1766, when Graph
 * refuses those fields (the two requests, each at most once; a permission, a rate limit or a token refusal is never sent again).
 */
export const INSTAGRAM_SYNC_FALLBACK_REQUESTS = 2;
/** Instagram comment text (#1771) costs requests too: at most this many in a sync, one per post with comments (the newest ones), and it is read about once a day. */
export const INSTAGRAM_SYNC_COMMENTS_MAX = 10;
/**
 * The most requests one Instagram sync sends, counted from the parts: the media list (1), the follower count (1), the
 * insights of the newest reels (`INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL` each, at most `INSTAGRAM_SYNC_INSIGHTS_MAX` reels),
 * the posts that never had insights (`INSTAGRAM_BACKFILL_MEDIA_PER_SYNC` at most), the account insights
 * (`INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS`), the fallback resends (`INSTAGRAM_SYNC_FALLBACK_REQUESTS`) and the comments of the
 * newest posts (`INSTAGRAM_SYNC_COMMENTS_MAX`, #1771). The screen and the CLI say this number.
 */
export const INSTAGRAM_SYNC_REQUESTS_MAX =
	2 +
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL * INSTAGRAM_SYNC_INSIGHTS_MAX +
	// a post older than the newest reels may be a reel (the dearer of the two kinds): the worst case
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL * INSTAGRAM_BACKFILL_MEDIA_PER_SYNC +
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS +
	INSTAGRAM_SYNC_FALLBACK_REQUESTS +
	INSTAGRAM_SYNC_COMMENTS_MAX;
/** The failures a sync tries again within the hour: the service or the network, not something a person must fix. */
export const SYNC_TRANSIENT: ReadonlySet<string> = new Set([
	"network",
	"rate_limited",
	"service_error",
	"busy",
	"bad_answer",
	"vault_unavailable",
	"keychain_unavailable",
]);

/**
 * Reasons of an `errors` line that only say what is not read yet and what to do about it, not that a read failed: the sync
 * is still `synced` with them (not `partial`) and the screen counts no warning for them. `needs_reconnect`: the connection
 * was made before a permission existed and reads that part again once it is connected again (YouTube reach, #1771).
 */
export const SYNC_NOTES: ReadonlySet<string> = new Set(["needs_reconnect"]);
/** Whether an `errors` line is a failure of a read (every line but a note, `SYNC_NOTES`). */
export const isSyncWarning = (e: Pick<SyncError, "reason">): boolean =>
	!SYNC_NOTES.has(e.reason);

/** What the last syncs of one channel did (glossary 동기화). `syncedAt` is the last time the video list was read in full. */
export type ChannelSyncMeta = {
	/** The last time a sync of this channel ran, whether it worked or not. */
	attemptedAt: string;
	/** The last time the channel's video list was read. Absent when no sync has read it yet. */
	syncedAt?: string;
	/** Videos the last list read named, and how many of them were new rows. */
	listed?: number;
	added?: number;
};
/** One thing a sync could not read: `scope` names the part (`videos`, `followers`, `analytics`, `retention`, `insights`, `reach`, `revenue`, `comments`, `sync`, or a request resent without the added fields: `videos_fields`, `followers_fields`), `reason` is a code, and `service` the numbers of the answer behind it (#2223; absent in lines written before, and when no answer is behind it). */
export type SyncError = {
	scope: string;
	reason: string;
	service?: ServiceFacts;
};
/**
 * A request that was sent again without the fields added in #1766 (TikTok `video/list` and `user/info`, Instagram's media
 * list and account request): the sync read the part, but not the added fields. The scope names the request (the video list,
 * the follower count request); the reason says why it was sent again: `FIELDS_REJECTED` (the service refused the request
 * for a field it does not know: Graph code 100, TikTok `invalid_params`) or, for Instagram only, `scope_missing` (Graph
 * refused the permission with the added fields and the request without them was allowed). Any other refusal is not sent
 * again and is reported as what it is.
 */
export const SCOPE_VIDEOS_FIELDS = "videos_fields";
export const SCOPE_FOLLOWERS_FIELDS = "followers_fields";
export const FIELDS_REJECTED = "fields_rejected";
/** The reason a request was sent again without the added fields (the `reason` of its `errors` line). */
export type FieldsResent = typeof FIELDS_REJECTED | "scope_missing";

/** One channel's sync state as the screen and the CLI show it: only what is stored (no service, no token read); `counts` follow the #336 policy. */
export interface ChannelSyncStatus {
	readonly channelId: string;
	readonly platform: Platform;
	readonly name: string;
	readonly attemptedAt: string | null;
	readonly syncedAt: string | null;
	readonly listed: number | null;
	readonly added: number | null;
	readonly errors: readonly SyncError[];
	/** The channel's own numbers of its newest reading (followers and what came with it); null when none was read. */
	readonly counts: ChannelStat | null;
	/** When the daemon next syncs it by itself; null while the daemon's timer is off. */
	readonly nextAutoAt: string | null;
}

/** What one sync of one channel did (glossary 동기화, #1674). Nothing here is a token or a service's words. */
export interface ChannelSyncResult {
	readonly channelId: string;
	readonly platform: Platform;
	readonly name: string;
	/**
	 * `synced`: the video list was read and nothing was refused. `partial`: it was read and a part (followers, analytics,
	 * retention curves, insights) was not. `failed`: nothing was read; the stored data is untouched. `skipped`: nothing was
	 * asked (another job was using the channel's connection, or the channel was disconnected meanwhile).
	 */
	readonly status: "synced" | "partial" | "failed" | "skipped";
	readonly attemptedAt: string;
	/** Videos the list named, rows that are new, and observations added. */
	readonly listed: number;
	readonly added: number;
	readonly observed: number;
	/** What this sync could not read; the stored list is replaced by it. */
	readonly errors: readonly SyncError[];
	/** Why a `failed` or `skipped` sync did not read. */
	readonly error?: { readonly code: string; readonly message: string };
}

/** GET /api/publishing/sync: every channel's sync state (stored files only). */
export interface ChannelSyncState {
	readonly channels: readonly ChannelSyncStatus[];
	/** Channel ids that are syncing now. */
	readonly running: readonly string[];
	/** Channels still waiting in a manual sync-all. Older daemons omit this field. */
	readonly queued?: readonly string[];
	/** The daemon's timer runs. */
	readonly timer: boolean;
	readonly interval_ms: number;
	readonly retry_ms: number;
}

/** POST /api/publishing/sync: what the press did, one result per channel it read. */
export interface ChannelSyncAnswer {
	readonly ok: true;
	readonly results: readonly ChannelSyncResult[];
}

export type ChannelAnalysisVideo = {
	id: string;
	platform: Platform;
	videoId: string;
	channelId: string;
	title: string;
	publishedAt: string;
	seenAt: string;
	url?: string;
	thumbnailUrl?: string;
	contentType?: string;
	/** YouTube only: who can see the video, as the channel listing read it (#901). */
	privacyStatus?: unknown;
	/**
	 * What the video says about itself: a YouTube video's description, a TikTok or Instagram post's caption. At most
	 * `CAPTION_MAX_CHARS` characters.
	 */
	caption?: string;
	/**
	 * What a sync keeps of a service's answer that it used to drop (#1766). Every key is optional (an old file has none, and
	 * a service that does not say leaves it out). The service names are in the comments.
	 *
	 * YouTube (`videos.list` snippet): `tags`, `categoryId`, `defaultLanguage`, `defaultAudioLanguage`. They are the
	 * service's data, so the 30-day rule covers them with the row (`PublishingStore.expireYouTubeData`).
	 */
	tags?: readonly string[];
	categoryId?: string;
	defaultLanguage?: string;
	defaultAudioLanguage?: string;
	/** TikTok (`video/list`): `height`, `width`, `is_aigc`, `embed_link`. */
	height?: number;
	width?: number;
	isAigc?: boolean;
	embedLink?: string;
	/** Instagram (media list): `shortcode`, `is_shared_to_feed`, `media_url` (not for a video), `media_audio_type`, `is_ai_generated`. */
	shortcode?: string;
	isSharedToFeed?: boolean;
	mediaUrl?: string;
	mediaAudioType?: string;
	isAiGenerated?: boolean;
	/**
	 * #1770. YouTube (Analytics `creatorContentType`): `SHORTS`, `VIDEO_ON_DEMAND`, `LIVE_STREAM` or `STORY` as YouTube
	 * says it; it is the service's data, so the 30-day rule covers it with the row.
	 */
	creatorContentType?: string;
	/**
	 * Instagram: when a sync last asked this post for its insights (`media/insights`), whether Instagram answered or not.
	 * A post without it has never been asked, so the one-time fill of older posts picks it; an answer that was empty or
	 * refused still sets it, so the same post is not asked again on every sync.
	 */
	insightsAttemptedAt?: string;
	/**
	 * The post is gone from the channel: a list that reaches back past it did not name it (#2792, sync.ts `listReach`).
	 * It stays until a list names the post again. It marks the post and changes no number.
	 */
	missing?: true;
	[key: string]: unknown;
};

/** The longest caption (a YouTube description, a TikTok or Instagram caption) a sync keeps: the file does not grow with long texts. */
export const CAPTION_MAX_CHARS = 5000;

/**
 * One reading of the channel's own numbers (one line of `stats`). Every number is left out when the service did not say:
 * a YouTube channel that hides its subscribers still gives its total views and video count (#1766), so a line may have no
 * `followers`; read it with `latestFollowers`.
 */
export type ChannelStat = {
	fetchedAt: string;
	followers?: number;
	/** Accounts it follows (TikTok `following_count`, Instagram `follows_count`). */
	following?: number;
	/** The likes of all its videos together (TikTok `likes_count`). */
	totalLikes?: number;
	/** Videos or posts the service counts for the account (TikTok `video_count`, YouTube `videoCount`, Instagram `media_count`). */
	videoCount?: number;
	/** The views of the whole channel (YouTube `viewCount`). */
	totalViews?: number;
};

/** The follower count of the newest line of `stats` that has one; undefined when no reading gave it. */
export function latestFollowers(
	stats: readonly ChannelStat[],
): number | undefined {
	return latestChannelStat(stats.filter((s) => s.followers !== undefined))
		?.followers;
}

/** The newest of a channel's `stats`; null when none was read. */
export function latestChannelStat(
	stats: readonly ChannelStat[],
): ChannelStat | null {
	let latest: ChannelStat | null = null;
	for (const s of stats)
		if (latest === null || s.fetchedAt >= latest.fetchedAt) latest = s;
	return latest;
}
export type ChannelAnalysis = {
	channelId: string;
	/** Absent for a channel no sync has run for (a channel that was only imported). */
	sync?: ChannelSyncMeta;
	videos: readonly (ChannelAnalysisVideo & {
		observations: readonly MetricSnapshot[];
		retention: readonly {
			fetchedAt: string;
			points: readonly { elapsed: number; ratio: number }[];
		}[];
	})[];
	/**
	 * Post ids that only a publish record has, with no row in `videos` to carry `missing`, judged gone the same way
	 * (#2792). Kept until a list names one.
	 */
	missingPosts?: readonly string[];
	stats: readonly ChannelStat[];
	/**
	 * What the last sync (or the import) could not read: `scope` names the part (`videos`, `followers`, `analytics`,
	 * `retention`, `insights`, `sync` for the whole channel; `videos_fields` and `followers_fields` for a request that was
	 * sent again without the fields added in #1766) and `reason` is a code (`scope_missing`, `token_rejected`,
	 * `rate_limited`, `fields_rejected`, ...). A sync replaces the list with what it found this time.
	 */
	errors: readonly SyncError[];
};
export type ChannelAnalysisState = {
	version: 1;
	/** When the v1 channel analysis was imported (#1216). Absent when the file was made by a sync alone. */
	importedAt?: string;
	channels: readonly ChannelAnalysis[];
	unmapped: readonly { sourceChannelId: string; reason: string }[];
};

/** Small read model for the screen's two-second sync poll. It excludes video observations and retention curves. */
export type ChannelSyncAnalysis = Pick<
	ChannelAnalysis,
	"channelId" | "sync" | "errors"
> & { stats: readonly ChannelStat[] };
export type ChannelSyncAnalysisState = {
	version: 1;
	channels: readonly ChannelSyncAnalysis[];
};

/** Who can see a listed video. `unknown` is a YouTube row whose listing omitted its status. */
export type Visibility = Privacy | "unknown";

/**
 * The visibility rule (#901): a YouTube row says its own `privacyStatus`; Instagram and TikTok listings only hold posts that
 * are out, so their rows are public. Totals and baselines count public rows and `unknown` rows (counted until a new
 * listing reads them, with their number shown; no new listing is available yet), never private or unlisted ones.
 */
export function videoVisibility(
	video: Pick<ChannelAnalysisVideo, "platform" | "privacyStatus">,
): Visibility {
	if (video.platform !== "youtube") return "public";
	const status = video.privacyStatus;
	return (PRIVACY as readonly unknown[]).includes(status)
		? (status as Privacy)
		: "unknown";
}
