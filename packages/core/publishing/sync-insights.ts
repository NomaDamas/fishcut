// The reads of a channel analysis sync that go beyond the lists and the latest numbers (#1770): YouTube Analytics
// reports (daily numbers, traffic sources, countries, ages, subscribers or not, the retention curve's other columns)
// and, for Instagram, the post groups and the account numbers. Each report or group is one row of a table below (what
// it asks, how often) and goes through one `attempt`, so a service that refuses one of them (a combination it does not
// allow, a metric a post does not have) costs that report and nothing else: no existing request carries a new metric.
// What a report brings is returned as `InsightWrite`s (insights.ts) and per-video numbers; nothing here touches a file.

import { defined, truthy } from "../kernel/index.ts";
import {
	OBSERVE_OLD_EVERY_MS,
	RETENTION_RECENT_MS,
	type SyncError,
} from "./analysis.ts";
import { numberOf, syncError, wordOf } from "./http.ts";
import type { InsightBlock, InsightWrite } from "./insights.ts";
import {
	ACCOUNT_ROWS_KEEP,
	blockReadAt,
	type ChannelInsights,
	INSIGHT_BLOCKS,
	INSIGHT_WORD,
	isoDay,
} from "./insights.ts";
import type { Instagram } from "./instagram.ts";
import {
	INSTAGRAM_ACCOUNT_GROUPS,
	INSTAGRAM_EXTRA_GROUPS,
	insightGroupScope,
} from "./instagram-groups.ts";
import { type MetricName, PublishError } from "./types.ts";
import {
	type ReportRefusal,
	UnsupportedAnalyticsQuery,
	type YouTube,
} from "./youtube.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** A block (or a video's tables) that is read about once a week: a little under 7 days, so a sync that ran minutes early still counts. */
const WEEK_AGAIN_MS = 7 * DAY - 15 * 60 * 1000;

// ---- one attempt, one error

/**
 * What a sync run knows about the reports and groups it asks. `attempt` runs one request: a service's refusal is recorded
 * once under the report's scope (never once per video) and ends that report for the rest of the run; a refusal every
 * report would get too (no permission, the API off, too many calls) ends them all.
 */
export class Run {
	stopAll = false;
	readonly #stopped = new Set<string>();
	readonly #seen = new Set<string>();
	constructor(readonly errors: SyncError[]) {}

	stopped(scope: string): boolean {
		return this.stopAll || this.#stopped.has(scope);
	}

	note(line: SyncError): void {
		if (this.#seen.has(line.scope)) return;
		this.#seen.add(line.scope);
		this.errors.push(line);
	}

	/** The answer, or undefined when this report is over (it says why in `errors`, or already did). */
	async attempt<T extends object>(
		scope: string,
		ask: () => Promise<T | ReportRefusal>,
	): Promise<T | undefined> {
		if (this.stopped(scope)) return undefined;
		try {
			const answer = await ask();
			if (typeof answer === "string") {
				this.note({ scope, reason: answer });
				this.stopAll = true;
				return undefined;
			}
			return answer;
		} catch (error) {
			if (error instanceof PublishError && error.code === "token_rejected")
				throw error;
			this.note(syncError(scope, error));
			if (
				error instanceof PublishError &&
				(error.code === "rate_limited" ||
					error.code === "scope_missing" ||
					error.code === "network")
			)
				this.stopAll = true;
			else this.#stopped.add(scope);
			return undefined;
		}
	}
}

// ---- tables

type Cell = string | number;

/** A cell's number, from a number or its digits. */
const figure = (v: unknown) =>
	typeof v === "number" || typeof v === "string" ? numberOf(v) : undefined;

/**
 * An Analytics answer cut to the columns a block keeps, in that order: the first `dimensions` columns are words, the rest
 * numbers. A row with an odd word or a number that is not one is dropped; at most `max` rows stay.
 */
function tableOf(
	headers: readonly string[],
	rows: readonly unknown[][],
	columns: readonly string[],
	dimensions: number,
	max: number,
): (readonly Cell[])[] {
	const at = columns.map((c) => headers.indexOf(c));
	if (at.some((i) => i < 0)) return [];
	const out: Cell[][] = [];
	for (const row of rows) {
		if (out.length >= max) break;
		const cells: Cell[] = [];
		let ok = true;
		at.forEach((i, n) => {
			const v = row[i];
			if (n < dimensions) {
				const word = typeof v === "number" ? String(v) : v;
				if (typeof word === "string" && INSIGHT_WORD.test(word))
					cells.push(word);
				else ok = false;
			} else {
				const x = figure(v);
				if (x !== undefined) cells.push(x);
				else ok = false;
			}
		});
		if (ok) out.push(cells);
	}
	return out;
}

const block = (
	at: number,
	columns: readonly string[],
	rows: readonly (readonly Cell[])[],
	window?: { since: string; until: string },
): InsightBlock => ({
	readAt: new Date(at).toISOString(),
	...window,
	columns,
	rows,
});

// ---- YouTube

/** Videos one sync reads the daily numbers and the traffic sources of: public ones published within the window. */
export const YOUTUBE_INSIGHTS_VIDEOS_PER_SYNC = 15;
/** The days a video's daily numbers cover, and how long after its publication it is read at all. */
export const YOUTUBE_INSIGHTS_WINDOW_DAYS = 90;
/** The days the channel-wide breakdowns (traffic, countries, ages, subscribers or not) cover. */
export const YOUTUBE_CHANNEL_WINDOW_DAYS = 28;
/** Rows a channel-wide breakdown keeps (countries are the long one). */
const BREAKDOWN_ROWS = 25;
/** The numbers of one day of a video, in the order the daily block holds them. */
export const YOUTUBE_DAILY_METRICS = [
	"views",
	"engagedViews",
	"likes",
	"comments",
	"shares",
	"estimatedMinutesWatched",
	"subscribersGained",
	"subscribersLost",
] as const;
const VIEW_NUMBERS = ["views", "engagedViews", "estimatedMinutesWatched"];
const RETENTION_DETAIL = [
	"relativeRetentionPerformance",
	"startedWatching",
	"stoppedWatching",
	"totalSegmentImpressions",
] as const;

/** The scopes of `errors` the YouTube reports use; the screen has a word for each. */
export const YOUTUBE_INSIGHT_SCOPES = {
	totals: "video_totals",
	subscribed: "video_subscribed",
	channelTraffic: "channel_traffic",
	channelCountries: "channel_countries",
	channelDemographics: "channel_demographics",
	channelSubscribed: "channel_subscribed",
	daily: "video_daily",
	traffic: "video_traffic",
	retentionDetail: "retention_detail",
} as const;

/** What the "top videos" report with the added numbers says of one video. */
export interface VideoTotals {
	readonly values: Partial<Record<MetricName, number>>;
	readonly creatorContentType?: string;
}

export interface YouTubeInsightsVideo {
	readonly videoId: string;
	readonly publishedAt?: string;
	readonly privacyStatus?: string;
}

/** Who asks, with what and when. */
interface Asking {
	run: Run;
	yt: YouTube;
	accessToken: string;
	now: number;
}

/** One Analytics report and the block it fills: its columns are the dimensions, then the metrics. */
interface Report {
	scope: string;
	id: string;
	doing: string;
	dimensions: readonly string[];
	metrics: readonly string[];
	/** The parameters beyond the two above. */
	more?: Record<string, string>;
	/** The most rows the block keeps. */
	rows: number;
}

/** Asks for a report of the days since `since`. Nothing when it was refused (`Run.attempt`). */
async function readReport(
	{ run, yt, accessToken, now }: Asking,
	report: Report,
	since: number,
	videoId?: string,
): Promise<InsightWrite[]> {
	const { dimensions, metrics } = report;
	const r = await run.attempt(report.scope, () =>
		yt.analyticsReport(
			accessToken,
			new Date(since),
			{
				dimensions: dimensions.join(","),
				metrics: metrics.join(","),
				...report.more,
			},
			report.doing,
		),
	);
	if (!r) return [];
	const columns = [...dimensions, ...metrics];
	return [
		{
			...truthy({ videoId }),
			id: report.id,
			mode: "replace",
			block: block(
				now,
				columns,
				tableOf(r.headers, r.rows, columns, dimensions.length, report.rows),
				{ since: isoDay(since), until: isoDay(now) },
			),
		},
	];
}

/**
 * The per-video numbers beyond views and watch time, in one "top videos" report that carries none of the numbers the first
 * report asks for (so a refusal of it takes none of them): engaged views, shares, watch minutes, subscribers gained and
 * lost, and the video's content type (`SHORTS`, `VIDEO_ON_DEMAND`, ...) as the dimension. Its own `views` are kept as
 * `reportedViews`, beside the engaged views they are to be compared with.
 */
export async function readVideoTotals(
	run: Run,
	yt: YouTube,
	accessToken: string,
	since: Date,
): Promise<Map<string, VideoTotals> | undefined> {
	const ask = (dimensions: string) =>
		yt.analyticsReport(
			accessToken,
			since,
			{
				dimensions,
				metrics:
					"views,engagedViews,shares,estimatedMinutesWatched,subscribersGained,subscribersLost",
				sort: "-views",
				maxResults: "200",
			},
			"YouTube analytics (totals)",
		);
	const r = await run.attempt(YOUTUBE_INSIGHT_SCOPES.totals, async () => {
		try {
			return await ask("video,creatorContentType");
		} catch (error) {
			if (!(error instanceof UnsupportedAnalyticsQuery)) throw error;
			return ask("video");
		}
	});
	if (!r) return undefined;
	const col = (name: string) => r.headers.indexOf(name);
	const out = new Map<string, VideoTotals>();
	for (const row of r.rows) {
		const id = row[col("video")];
		if (typeof id !== "string" || out.has(id)) continue;
		const num = (name: string) => figure(row[col(name)]);
		out.set(id, {
			values: defined({
				reportedViews: num("views"),
				engagedViews: num("engagedViews"),
				shares: num("shares"),
				watchMinutes: num("estimatedMinutesWatched"),
				subscribersGained: num("subscribersGained"),
				subscribersLost: num("subscribersLost"),
			}),
			...defined({
				creatorContentType: wordOf(
					row[col("creatorContentType")],
					/^[A-Za-z_]{1,32}$/,
				),
			}),
		});
	}
	return out;
}

/** The channel-wide breakdowns and the videos' views by subscriber or not: daily at most, each its own report. */
export async function readYouTubeChannelBlocks(
	input: Asking & {
		manual: boolean;
		prev?: ChannelInsights | undefined;
		/** The first day of the videos listed: the "top videos" report covers each video's whole life. */
		oldest: Date;
	},
): Promise<InsightWrite[]> {
	const { run, yt, accessToken, now, manual, prev } = input;
	const writes: InsightWrite[] = [];
	const due = (id: string) => {
		const at = blockReadAt(prev, id);
		return manual || !at || now - Date.parse(at) >= OBSERVE_OLD_EVERY_MS;
	};
	const breakdowns: Omit<Report, "doing" | "rows">[] = [
		{
			scope: YOUTUBE_INSIGHT_SCOPES.channelTraffic,
			id: INSIGHT_BLOCKS.channelTraffic,
			dimensions: ["insightTrafficSourceType"],
			metrics: VIEW_NUMBERS,
			more: { sort: "-views" },
		},
		{
			scope: YOUTUBE_INSIGHT_SCOPES.channelCountries,
			id: INSIGHT_BLOCKS.countries,
			dimensions: ["country"],
			metrics: VIEW_NUMBERS,
			more: { sort: "-views", maxResults: String(BREAKDOWN_ROWS) },
		},
		{
			scope: YOUTUBE_INSIGHT_SCOPES.channelDemographics,
			id: INSIGHT_BLOCKS.demographics,
			dimensions: ["ageGroup", "gender"],
			metrics: ["viewerPercentage"],
		},
		{
			scope: YOUTUBE_INSIGHT_SCOPES.channelSubscribed,
			id: INSIGHT_BLOCKS.channelSubscribed,
			dimensions: ["subscribedStatus"],
			metrics: VIEW_NUMBERS,
		},
	];
	for (const b of breakdowns)
		if (due(b.id))
			writes.push(
				...(await readReport(
					input,
					{
						...b,
						doing: `YouTube analytics (${b.id})`,
						rows: BREAKDOWN_ROWS,
					},
					now - YOUTUBE_CHANNEL_WINDOW_DAYS * DAY,
				)),
			);
	// the views of every video by subscribers and not: two requests (a filter each), the answer in one block
	if (due(INSIGHT_BLOCKS.videosSubscribed)) {
		const rows: Cell[][] = [];
		let complete = true;
		for (const status of ["SUBSCRIBED", "UNSUBSCRIBED"]) {
			const r = await run.attempt(YOUTUBE_INSIGHT_SCOPES.subscribed, () =>
				yt.analyticsReport(
					accessToken,
					input.oldest,
					{
						dimensions: "video",
						metrics: "views,engagedViews",
						filters: `subscribedStatus==${status}`,
						sort: "-views",
						maxResults: "200",
					},
					"YouTube analytics (subscribers)",
				),
			);
			if (!r) {
				complete = false;
				break;
			}
			for (const row of tableOf(
				r.headers,
				r.rows,
				["video", "views", "engagedViews"],
				1,
				200,
			)) {
				const [id, views, engaged] = row as [string, number, number];
				rows.push([id, status, views, engaged]);
			}
		}
		if (complete)
			writes.push({
				id: INSIGHT_BLOCKS.videosSubscribed,
				mode: "replace",
				block: block(
					now,
					["video", "subscribedStatus", "views", "engagedViews"],
					rows,
					{ since: isoDay(input.oldest.getTime()), until: isoDay(now) },
				),
			});
	}
	return writes;
}

/**
 * The public videos that are due, in the order a sync reads them: never read first (newest published first), then the
 * oldest read first. `due` gets how long ago a video came out and was last read (undefined: never), in ms. At most `limit`.
 */
export function publicVideosDue<T extends YouTubeInsightsVideo>(
	videos: readonly T[],
	options: {
		now: number;
		limit: number;
		lastRead: (video: T) => string | undefined;
		due: (age: number, sinceRead: number | undefined) => boolean;
	},
): T[] {
	const { now, lastRead } = options;
	const published = (v: T) => Date.parse(v.publishedAt ?? "");
	return videos
		.filter((v) => {
			if (v.privacyStatus !== "public" || !(published(v) <= now)) return false;
			const last = lastRead(v);
			return options.due(
				now - published(v),
				last ? now - Date.parse(last) : undefined,
			);
		})
		.sort((a, b) => {
			const la = lastRead(a);
			const lb = lastRead(b);
			if (!la !== !lb) return la ? 1 : -1;
			if (!la || !lb) return published(b) - published(a);
			return Date.parse(la) - Date.parse(lb);
		})
		.slice(0, options.limit);
}

/**
 * The videos whose daily numbers and traffic sources are due (`publicVideosDue`): the ones published within
 * `YOUTUBE_INSIGHTS_WINDOW_DAYS`. A video under 28 days old is read about each day, an older one after 7 days; a sync a
 * person starts reads the newest ones whatever their cadence. At most `limit`.
 */
export function videosDueForInsights(
	videos: readonly YouTubeInsightsVideo[],
	prev: ChannelInsights | undefined,
	now: number,
	manual: boolean,
	limit = YOUTUBE_INSIGHTS_VIDEOS_PER_SYNC,
): YouTubeInsightsVideo[] {
	return publicVideosDue(videos, {
		now,
		limit,
		// a video counts as read when one of its two tables was read (the older one decides when it is due again): a report
		// that always fails for it must not keep it "never read", or the same videos would be taken by every sync and the rest
		// never reached
		lastRead: (v) => {
			const a = blockReadAt(prev, INSIGHT_BLOCKS.daily, v.videoId);
			const b = blockReadAt(prev, INSIGHT_BLOCKS.traffic, v.videoId);
			return a && b ? (a < b ? a : b) : (a ?? b);
		},
		due: (age, sinceRead) =>
			age <= YOUTUBE_INSIGHTS_WINDOW_DAYS * DAY &&
			(manual ||
				sinceRead === undefined ||
				sinceRead >=
					(age < RETENTION_RECENT_MS ? OBSERVE_OLD_EVERY_MS : WEEK_AGAIN_MS)),
	});
}

/** One video's daily numbers and its traffic sources: two reports, each its own attempt. */
export async function readYouTubeVideoBlocks(
	input: Asking & { video: YouTubeInsightsVideo },
): Promise<InsightWrite[]> {
	const { now, video } = input;
	const from = Math.max(
		Date.parse(video.publishedAt ?? ""),
		now - YOUTUBE_INSIGHTS_WINDOW_DAYS * DAY,
	);
	const filters = `video==${video.videoId}`;
	const reports: Report[] = [
		{
			scope: YOUTUBE_INSIGHT_SCOPES.daily,
			id: INSIGHT_BLOCKS.daily,
			doing: "YouTube analytics (daily)",
			dimensions: ["day"],
			metrics: YOUTUBE_DAILY_METRICS,
			more: { filters },
			rows: YOUTUBE_INSIGHTS_WINDOW_DAYS + 1,
		},
		{
			scope: YOUTUBE_INSIGHT_SCOPES.traffic,
			id: INSIGHT_BLOCKS.traffic,
			doing: "YouTube analytics (traffic)",
			dimensions: ["insightTrafficSourceType"],
			metrics: VIEW_NUMBERS,
			more: { filters, sort: "-views" },
			rows: BREAKDOWN_ROWS,
		},
	];
	const writes: InsightWrite[] = [];
	for (const report of reports)
		writes.push(...(await readReport(input, report, from, video.videoId)));
	return writes;
}

/**
 * The columns of the retention curve the first request does not carry (how a video compares with others of its length, where
 * viewers started and stopped): one more request for a video whose curve was just read.
 */
export async function readRetentionDetail(
	input: Asking & { videoId: string; since: Date },
): Promise<InsightWrite | undefined> {
	const { run, yt, accessToken, now, videoId, since } = input;
	const columns = ["elapsedVideoTimeRatio", ...RETENTION_DETAIL];
	const r = await run.attempt(YOUTUBE_INSIGHT_SCOPES.retentionDetail, () =>
		yt.analyticsReport(
			accessToken,
			since,
			{
				dimensions: "elapsedVideoTimeRatio",
				metrics: RETENTION_DETAIL.join(","),
				filters: `video==${videoId}`,
			},
			"YouTube retention (detail)",
		),
	);
	if (!r) return undefined;
	return {
		videoId,
		id: INSIGHT_BLOCKS.retentionDetail,
		mode: "replace",
		block: block(now, columns, tableOf(r.headers, r.rows, columns, 0, 101)),
	};
}

// ---- Instagram

/**
 * The scopes of `errors` the Instagram insights use, by group (`instagram-groups.ts`: the account groups and the extended
 * groups of a post); the screen has a word for each.
 */
export const INSTAGRAM_INSIGHT_SCOPES: Readonly<Record<string, string>> = {
	...Object.fromEntries(INSTAGRAM_ACCOUNT_GROUPS.map((g) => [g.id, g.scope])),
	...Object.fromEntries(
		[...INSTAGRAM_EXTRA_GROUPS.REELS, ...INSTAGRAM_EXTRA_GROUPS.FEED].map(
			(g) => [`post_${g.id}`, insightGroupScope(g.id)],
		),
	),
};

/** The scope of `errors` for a post's insight group. */
export const groupScope = insightGroupScope;

/** The first reading of an account number covers this many days back; a later one starts where the last ended (30 days at most). */
const ACCOUNT_FIRST_DAYS = 7;
const ACCOUNT_MAX_DAYS = 30;

/**
 * The account insights that are due, each a request of its own that fails alone. A group keeps its cadence for a person's
 * press too (a window about once a day, the audience about once a week): the numbers are of whole days, so asking again
 * the same hour only asks for the same days. A window covers whole closed days only (UTC): from where the last reading
 * ended, or a week back for the first, to the start of today, so the readings add up to the days without a gap or an
 * overlap. A group that answers with no rows is still recorded as read (`mergeInsights`), so it is not asked on every sync.
 */
export async function readInstagramAccountBlocks(input: {
	run: Run;
	ig: Instagram;
	account: { igUserId: string; pageToken: string };
	now: number;
	prev?: ChannelInsights | undefined;
}): Promise<InsightWrite[]> {
	const { run, ig, account, now, prev } = input;
	const writes: InsightWrite[] = [];
	const today = Math.floor(now / DAY) * DAY;
	for (const g of INSTAGRAM_ACCOUNT_GROUPS) {
		const old = prev?.channel?.[g.id];
		const age = old ? now - Date.parse(old.readAt) : Number.POSITIVE_INFINITY;
		if (age < (g.kind === "window" ? OBSERVE_OLD_EVERY_MS : WEEK_AGAIN_MS))
			continue;
		const lastUntil = old?.until ? Date.parse(old.until) : Number.NaN;
		const since = Math.max(
			today - ACCOUNT_MAX_DAYS * DAY,
			Number.isFinite(lastUntil) ? lastUntil : today - ACCOUNT_FIRST_DAYS * DAY,
		);
		// no whole day has closed since the last reading: nothing to ask yet
		if (g.kind === "window" && since >= today) continue;
		const r = await run.attempt(g.scope, () =>
			ig.accountInsight(account, {
				metric: g.metric,
				period: g.kind === "window" ? "day" : "lifetime",
				...(g.breakdown ? { breakdown: g.breakdown } : {}),
				...(g.kind === "lifetime" ? { timeframe: "this_month" } : {}),
				...(g.kind === "window"
					? {
							since: Math.floor(since / 1000),
							until: Math.floor(today / 1000),
						}
					: {}),
			}),
		);
		if (!r) continue;
		if (g.kind === "lifetime") {
			writes.push({
				id: g.id,
				mode: "replace",
				block: block(
					now,
					[...(r.keys.length ? r.keys : [g.breakdown ?? "key"]), "value"],
					r.rows.map((x) => [...x.key, x.value]),
				),
			});
			continue;
		}
		const from = new Date(since).toISOString();
		const until = new Date(today).toISOString();
		const cells: (readonly Cell[])[] = r.rows.length
			? r.rows.map((x) => [from, until, ...x.key, x.value])
			: r.total !== undefined && !g.breakdown
				? [[from, until, r.total]]
				: [];
		writes.push({
			id: g.id,
			mode: "append",
			keep: ACCOUNT_ROWS_KEEP,
			block: {
				...block(
					now,
					[
						"since",
						"until",
						...(g.breakdown ? (r.keys.length ? r.keys : [g.breakdown]) : []),
						"value",
					],
					cells,
				),
				since: from,
				until,
			},
		});
	}
	return writes;
}
