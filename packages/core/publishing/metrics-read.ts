// The read model of the 지표 page (GET /api/publishing/metrics): channels, their publish records with every observation
// (glossary 관측) and the channel analysis, shaped once here so the daemon and the screen share one type. It reads the
// saved state only and never calls a service.
//
// What it leaves out (#336, YouTube API policy): a removed (disconnected) channel's records and analysis, and every number
// of a YouTube channel whose token is gone. The stored files are not deleted here (#1233).
// What a total counts (#901): public posts only (a TikTok draft without a post id is not out), and only count metrics:
// a ratio (average watch, retention) does not add up across videos, so it stays on its own video.

import { truthy } from "../kernel/index.ts";
import {
	type ChannelAnalysis,
	type ChannelAnalysisState,
	type ChannelStat,
	latestChannelStat,
	type Visibility,
	videoVisibility,
} from "./analysis.ts";
import {
	type ChannelInsights,
	type InsightsSummary,
	summarizeInsights,
} from "./insights.ts";
import {
	type Channel,
	type GapReason,
	type MetricName,
	type MetricSnapshot,
	PLATFORM_LABEL,
	type Platform,
	type Privacy,
	type PublishRecord,
} from "./types.ts";
import { shownVideoGroups, type VideoGroups } from "./video-groups.ts";
import { newestCurve } from "./watch-curve.ts";

export type {
	ChannelStat,
	ChannelSyncAnswer,
	ChannelSyncMeta,
	ChannelSyncResult,
	ChannelSyncState,
	ChannelSyncStatus,
	SyncError,
} from "./analysis.ts";
// The sync state and answers the screen shows beside the metrics (#1674), re-exported so the web imports one pure module.
export {
	CHANNEL_SYNC_INTERVAL_HOURS,
	FIELDS_REJECTED,
	INSTAGRAM_BACKFILL_MEDIA_PER_SYNC,
	INSTAGRAM_SYNC_COMMENTS_MAX,
	INSTAGRAM_SYNC_FALLBACK_REQUESTS,
	INSTAGRAM_SYNC_INSIGHTS_MAX,
	INSTAGRAM_SYNC_REQUESTS_MAX,
	isSyncWarning,
	latestFollowers,
	SCOPE_FOLLOWERS_FIELDS,
	SCOPE_VIDEOS_FIELDS,
} from "./analysis.ts";
export {
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
} from "./instagram-groups.ts";
export type { GapReason, MetricName, Privacy, Visibility };
/** The services' names as people write them (the screen shows these, never the lowercase id). */
export { PLATFORM_LABEL };

export const PUBLISHING_METRICS_SCHEMA =
	"fishcut-publishing-metrics/1" as const;
/**
 * The Fishcut project a publish record came from. The record keeps the folder's absolute path, which the answer never
 * holds: `key` is the same for records of one project and means nothing else, `id` is there while the daemon has that
 * project open. `missing`: its folder holds no Fishcut document now; only an answer to this computer says it (#2793).
 */
export type MetricsProject = { key: string; id?: string; missing?: true };
export type MetricGap = MetricSnapshot["gaps"][number];
export type MetricsObservation = Pick<
	MetricSnapshot,
	"fetchedAt" | "values" | "gaps"
>;
export type RetentionPoint = { observedAt: string; value: number };
/** The metrics that add up across videos. */
export const COUNT_METRICS = [
	"views",
	"likes",
	"comments",
	"shares",
	"saves",
	"reach",
] as const satisfies readonly MetricName[];
export type CountMetric = (typeof COUNT_METRICS)[number];
export type MetricsSummary = Partial<Record<CountMetric, number>> & {
	/** Finished public posts with a post id: the ones the totals add. */
	postedVideos: number;
	/** Finished posts left out of the totals (private, unlisted, or a draft without a post id). */
	notPublic: number;
	observedAt: string | null;
};
export type MetricsRecordRead = {
	recordId: string;
	channelId: string;
	platform: Platform;
	title: string;
	privacy: Privacy;
	postId?: string;
	url?: string;
	/** Absent for a record without a project (a restored one). */
	project?: MetricsProject;
	status: PublishRecord["status"];
	error?: PublishRecord["error"];
	publishedAt: string;
	latest: MetricsObservation | null;
	/** Oldest first, one per fetch time. */
	observations: readonly MetricsObservation[];
	retention: {
		points: readonly RetentionPoint[];
		gaps: readonly MetricGap[];
	};
};
export type ChannelMetricsRead = {
	id: string;
	platform: Platform;
	name: string;
	account?: Channel["account"];
	connected: boolean;
	/** True when the policy keeps this channel's numbers back (a YouTube channel without its token); its `name` is then
	 * the service's name and `account` is left out. */
	withheld: boolean;
	createdAt: string;
	connectedAt?: string;
	summary: MetricsSummary;
	/**
	 * The channel's own numbers from its newest sync (#1766): followers and what the same request gave (accounts it
	 * follows, total likes, video count, total views). Absent when no sync read them or the channel's numbers are withheld.
	 */
	counts?: ChannelStat;
	observedAt: string | null;
	errors: readonly MetricGap[];
	records: readonly MetricsRecordRead[];
};
export type MetricsVideoRead = ChannelAnalysis["videos"][number] & {
	visibility: Visibility;
	/**
	 * What the screen draws to tell one video from another (#2197): the same-origin address of the picture the daemon
	 * keeps, or YouTube's own picture address. Absent when there is none. The service's `thumbnailUrl` is never drawn: it
	 * is signed, expires and is outside the page's image policy.
	 */
	picture?: string;
};
export type ChannelAnalysisRead = Omit<ChannelAnalysis, "videos"> & {
	videos: readonly MetricsVideoRead[];
};
export type PublishingMetricsRead = {
	schema: typeof PUBLISHING_METRICS_SCHEMA;
	channels: readonly ChannelMetricsRead[];
	records: readonly MetricsRecordRead[];
	/** The channel analysis of the channels shown here; null when nothing was imported or synced. */
	channel_analysis: {
		/** When the v1 analysis was imported; absent when the file came from syncs alone (#1674). */
		importedAt?: string;
		channels: readonly ChannelAnalysisRead[];
		unmapped: ChannelAnalysisState["unmapped"];
	} | null;
	/** Posts a person put together or took apart (#2686), of the posts above; absent when nothing was. */
	video_groups?: VideoGroups;
};

/** `model` with the hand-made links among its own posts. */
function withVideoGroups(
	model: PublishingMetricsRead,
	groups: VideoGroups | undefined,
): PublishingMetricsRead {
	const { video_groups: _all, ...rest } = model;
	if (!groups) return rest;
	const shown = new Set([
		...model.records.map((r) => `${r.platform}:${r.postId}`),
		...(model.channel_analysis?.channels ?? []).flatMap((c) =>
			c.videos.map((video) => video.id),
		),
	]);
	const own = shownVideoGroups(groups, shown);
	return own ? { ...rest, video_groups: own } : rest;
}

const COUNTED = new Set<string>(COUNT_METRICS);

/** Whether the policy lets this channel's numbers out (#336): YouTube data stays only while the channel is connected. */
export const metricsShown = (channel: {
	platform: Platform;
	connected: boolean;
}): boolean => channel.platform !== "youtube" || channel.connected;

/** A finished post others can see: what the totals add (#901). */
const counted = (record: MetricsRecordRead): boolean =>
	record.status === "complete" &&
	record.privacy === "public" &&
	record.postId !== undefined;

function observationsOf(
	snapshots: readonly MetricSnapshot[],
): MetricsObservation[] {
	// one observation per fetch time; a later write of the same time wins
	const byTime = new Map<string, MetricsObservation>();
	for (const snapshot of snapshots)
		byTime.set(snapshot.fetchedAt, {
			fetchedAt: snapshot.fetchedAt,
			values: snapshot.values,
			gaps: snapshot.gaps,
		});
	return [...byTime.values()].sort((a, b) =>
		a.fetchedAt.localeCompare(b.fetchedAt),
	);
}

function recordRead(
	record: PublishRecord,
	snapshots: readonly MetricSnapshot[],
	nameProject: NameProject | undefined,
): MetricsRecordRead {
	const observations = observationsOf(snapshots);
	return {
		recordId: record.id,
		channelId: record.channelId,
		platform: record.platform,
		title: record.title,
		privacy: record.privacy,
		...truthy({ postId: record.postId, url: record.url }),
		...truthy({ project: record.project && nameProject?.(record.project) }),
		status: record.status,
		...truthy({ error: record.error }),
		publishedAt: record.createdAt,
		latest: observations.at(-1) ?? null,
		observations,
		retention: {
			points: observations.flatMap((o) =>
				o.values.retentionPercent === undefined
					? []
					: [{ observedAt: o.fetchedAt, value: o.values.retentionPercent }],
			),
			gaps: observations.flatMap((o) =>
				o.gaps.filter(
					(g) => g.metric === "retentionPercent" || g.metric === "all",
				),
			),
		},
	};
}

export function summarizePublishedRecords(
	records: readonly MetricsRecordRead[],
): MetricsSummary {
	const totals: Partial<Record<CountMetric, number>> = {};
	let observedAt: string | null = null;
	let posted = 0;
	for (const record of records) {
		if (!counted(record)) continue;
		posted++;
		const latest = record.latest;
		if (!latest) continue;
		for (const [metric, value] of Object.entries(latest.values))
			if (typeof value === "number" && COUNTED.has(metric)) {
				const key = metric as CountMetric;
				totals[key] = (totals[key] ?? 0) + value;
			}
		if (observedAt === null || latest.fetchedAt > observedAt)
			observedAt = latest.fetchedAt;
	}
	const finished = records.filter((r) => r.status === "complete").length;
	return {
		...totals,
		postedVideos: posted,
		notPublic: finished - posted,
		observedAt,
	};
}

/** One gap of each metric and reason. */
const distinctGaps = (gaps: readonly MetricGap[]): MetricGap[] => [
	...new Map(gaps.map((g) => [`${g.metric}:${g.reason}`, g])).values(),
];

export const publishedRecordGaps = (
	records: readonly MetricsRecordRead[],
): MetricGap[] =>
	distinctGaps(records.filter(counted).flatMap((r) => r.latest?.gaps ?? []));

export type ChannelMetricVideo = MetricsVideoRead & {
	/**
	 * The newest reading of each number. A sync does not read every number of every video each time (an Instagram sync
	 * asks for the views of a few reels only), so a number the newest observation lacks is the one read before it.
	 */
	latestValues: MetricSnapshot["values"];
	/** Of the publish records of this post; absent when Fishcut did not publish it from a project. */
	project?: MetricsProject;
	/**
	 * The post is gone from its channel's list, as a sync judged it (sync.ts, #2792). It stays in every number and only
	 * carries this mark.
	 */
	removed?: true;
};

/** How a record's project folder is named in the answer; the daemon knows the folders, this module never shows one. */
export type NameProject = (folder: string) => MetricsProject;

/** The newest reading of each number over `rows` (oldest first). */
const newestValues = (
	rows: readonly Pick<MetricSnapshot, "values">[],
): MetricSnapshot["values"] =>
	Object.assign({}, ...rows.map((row) => row.values));

/** One sample per instant, retaining metrics supplied independently at that instant. A later input wins ties. */
function mergeVideoObservations(
	rows: readonly MetricSnapshot[],
): MetricSnapshot[] {
	const byTime = new Map<number, MetricSnapshot>();
	for (const row of rows) {
		const time = Date.parse(row.fetchedAt);
		const previous = byTime.get(time);
		if (!previous) {
			byTime.set(time, row);
			continue;
		}
		const values = { ...previous.values, ...row.values };
		const gaps = [...previous.gaps, ...row.gaps].filter((gap) =>
			gap.metric === "all"
				? !Object.keys(values).length
				: values[gap.metric] === undefined,
		);
		byTime.set(time, {
			...row,
			values,
			gaps: distinctGaps(gaps),
		});
	}
	return [...byTime.entries()].sort(([a], [b]) => a - b).map(([, row]) => row);
}

/** One video per platform post. The listing supplies the current visibility and publication date.
 * Reconcile the newest observations from each source per metric, just as the comparison does. */
export function channelMetricVideos(
	channel: ChannelMetricsRead,
	analysis?: ChannelAnalysisRead,
): ChannelMetricVideo[] {
	if (channel.withheld) return [];
	const posts = new Map<
		string,
		{ video?: MetricsVideoRead; records: MetricsRecordRead[] }
	>();
	for (const video of analysis?.videos ?? [])
		posts.set(`${video.platform}:${video.videoId}`, {
			video: {
				...video,
				observations: mergeVideoObservations(video.observations),
			},
			records: [],
		});
	for (const record of channel.records) {
		if (record.status !== "complete" || !record.postId) continue;
		const id = `${record.platform}:${record.postId}`;
		const post = posts.get(id) ?? { records: [] };
		post.records.push(record);
		posts.set(id, post);
	}
	const result: ChannelMetricVideo[] = [];
	for (const [id, { video, records }] of posts) {
		const record = records.at(-1);
		if (!record?.postId) {
			if (video)
				result.push({
					...video,
					latestValues: newestValues(video.observations),
				});
			continue;
		}
		const observations = mergeVideoObservations([
			...(video?.observations ?? []),
			...records.flatMap((source) =>
				source.observations.map((row) => ({
					...row,
					recordId: source.recordId,
					platform: source.platform,
				})),
			),
		]);
		result.push({
			id,
			platform: record.platform,
			videoId: record.postId,
			channelId: channel.id,
			title: record.title,
			publishedAt: record.publishedAt,
			seenAt: record.latest?.fetchedAt ?? record.publishedAt,
			...truthy({ url: record.url }),
			retention: [],
			...video,
			visibility:
				video && video.visibility !== "unknown"
					? video.visibility
					: (record.privacy ?? "unknown"),
			...truthy({
				project: records.findLast((source) => source.project)?.project,
			}),
			observations,
			latestValues: newestValues(observations),
		});
	}
	const gone = new Set(analysis?.missingPosts);
	return result.map((post) =>
		post.missing === true || gone.has(post.videoId)
			? { ...post, removed: true }
			: post,
	);
}

export function buildPublishingMetricsRead(
	channels: readonly (Channel & { connected: boolean })[],
	records: readonly PublishRecord[],
	snapshots: Readonly<Record<string, readonly MetricSnapshot[]>>,
	analysis: ChannelAnalysisState | null = null,
	nameProject?: NameProject,
	groups?: VideoGroups,
): PublishingMetricsRead {
	const shown = new Set(
		channels.filter((c) => metricsShown(c)).map((c) => c.id),
	);
	const recordRows = records
		.filter((record) => shown.has(record.channelId))
		.sort(
			(a, b) =>
				a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
		)
		.map((record) =>
			recordRead(record, snapshots[record.id] ?? [], nameProject),
		);
	const channelRows = channels.map((channel): ChannelMetricsRead => {
		const own = recordRows.filter((r) => r.channelId === channel.id);
		const summary = summarizePublishedRecords(own);
		const withheld = !shown.has(channel.id);
		const counts = withheld
			? null
			: latestChannelStat(
					analysis?.channels.find((c) => c.channelId === channel.id)?.stats ??
						[],
				);
		return {
			id: channel.id,
			platform: channel.platform,
			// a withheld channel shows no data read from the service (#336 lists channel names and ids): the
			// service's name stands for it and the account is left out
			name: withheld ? PLATFORM_LABEL[channel.platform] : channel.name,
			...truthy({ account: !withheld && channel.account }),
			connected: channel.connected,
			withheld,
			createdAt: channel.createdAt,
			...truthy({ connectedAt: channel.connectedAt }),
			summary,
			...truthy({ counts }),
			observedAt: summary.observedAt,
			errors: publishedRecordGaps(own),
			records: own,
		};
	});
	const model: PublishingMetricsRead = {
		schema: PUBLISHING_METRICS_SCHEMA,
		channels: channelRows,
		records: recordRows,
		channel_analysis: analysis
			? {
					...truthy({ importedAt: analysis.importedAt }),
					channels: analysis.channels
						.filter((c) => shown.has(c.channelId))
						.map((c) => ({
							...c,
							videos: c.videos.map((video) => ({
								...video,
								visibility: videoVisibility(video),
							})),
						})),
					unmapped: analysis.unmapped,
				}
			: null,
	};
	return withVideoGroups(model, groups);
}

/** `GET /api/publishing/metrics?curves=newest` answers with `withNewestCurves`. */
export const CURVES_NEWEST = "newest";

/**
 * `model` with each video's newest curve that has points and none of the older ones: most of an answer's bytes are old
 * curves, which nothing draws. The full answer is what a copy for 복구 is made of, so this is asked for, never the default.
 */
export function withNewestCurves(
	model: PublishingMetricsRead,
): PublishingMetricsRead {
	const analysis = model.channel_analysis;
	if (!analysis) return model;
	return {
		...model,
		channel_analysis: {
			...analysis,
			channels: analysis.channels.map((channel) => ({
				...channel,
				videos: channel.videos.map((video) => {
					const newest = newestCurve(video.retention);
					return { ...video, retention: newest ? [newest] : [] };
				}),
			})),
		},
	};
}

/** The same read model narrowed to one channel; undefined when the channel is not there. */
export function channelMetricsRead(
	model: PublishingMetricsRead,
	channelId: string,
): PublishingMetricsRead | undefined {
	const channel = model.channels.find((c) => c.id === channelId);
	if (!channel) return undefined;
	return withVideoGroups(
		{
			schema: model.schema,
			channels: [channel],
			records: channel.records,
			channel_analysis: model.channel_analysis
				? {
						...model.channel_analysis,
						channels: model.channel_analysis.channels.filter(
							(c) => c.channelId === channelId,
						),
					}
				: null,
		},
		model.video_groups,
	);
}

/** GET /api/publishing/sync/insights/<channel> (#1770): what one channel's file holds, read on request and never part of the lists above. */
export type ChannelInsightsRead = {
	schema: typeof CHANNEL_INSIGHTS_SCHEMA;
	channel: {
		id: string;
		platform: Platform;
		name: string;
		connected: boolean;
		withheld: boolean;
	};
	/** When it was last read and how much it holds; null when the channel has no file (no sync read these yet). */
	summary: InsightsSummary | null;
	/** The tables, or null: no file, or a YouTube channel whose token is gone (its numbers are withheld, as on the 지표 page). */
	insights: ChannelInsights | null;
};
export const CHANNEL_INSIGHTS_SCHEMA = "fishcut-channel-insights/1" as const;

export function buildChannelInsightsRead(
	channel: Pick<Channel, "id" | "platform" | "name"> & { connected: boolean },
	file: ChannelInsights | undefined,
): ChannelInsightsRead {
	// the same policy as the read model above: a YouTube channel without its token shows none of its service's data
	const withheld = !metricsShown(channel);
	const shown = withheld ? undefined : file;
	return {
		schema: CHANNEL_INSIGHTS_SCHEMA,
		channel: {
			id: channel.id,
			platform: channel.platform,
			name: withheld ? PLATFORM_LABEL[channel.platform] : channel.name,
			connected: channel.connected,
			withheld,
		},
		summary: shown ? summarizeInsights(shown) : null,
		insights: shown ?? null,
	};
}
