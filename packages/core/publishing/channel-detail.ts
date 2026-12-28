// What a sync reads that needs a permission beyond the lists (#1771), and how it sits in the channel's insights file
// (`<publishing dir>/channel-insights/<channel id>.json`, insights.ts #1770; glossary 채널 상세). There is one file per channel
// and one store for it (`PublishingStore.channelInsights`, `updateChannelInsights`); this module only says which blocks of
// it are these parts' and turns them into the working shape the sync code (sync-extra.ts) reads and changes:
//
//   reach     YouTube thumbnail impressions and click-through rate, per video per day (Reporting API)
//   revenue   YouTube estimated revenue per video, one reading per day it was read (Analytics API, opt-in permission)
//   comments  Instagram comment text of the newest posts (other people's words)
//
// Blocks (`InsightBlock`: `readAt`, `columns`, `rows`; every one counts its age from `readAt`):
//   channel `reach_<day>`        one report day (PST), columns `video_id, impressions, ctr`; a newer report of the same day replaces it
//   channel `reach_job`          the Reporting job and how far its reports were read (`job_id, job_created_at, reports_after`)
//   channel `revenue_<day>`      one reading, the day it was read; `since` and `until` are the dates it covers; `video_id` and the metrics
//   channel `run_<part>`         when the part last asked the service and what came of it (`outcome`)
//   video   `comments`           one post's comments as of one read: `id, text, timestamp, like_count, hidden`
// One block per day, not one table for all days, so that every row is as old as its block says and the 30-day rule of
// YouTube data (`expireYouTubeInsights`, which cuts blocks by `readAt`) needs nothing of its own. Instagram comment text is
// cut by `cutComments` at 30 days too (store.ts `expireInstagramComments`: the Instagram file has no other expiry).
//
// A part also keeps its last run (`runs`): when it last asked the service and what came of it. A sync runs a part about
// once a day, so the other syncs read the outcome from here and report it again; that is what keeps a part's error in the
// channel's `errors` (which every sync replaces) and its due time out of the daemon's memory.

import { defined, truthy } from "../kernel/index.ts";
import {
	type ChannelInsights,
	emptyInsights,
	type InsightBlock,
	isInsightBlock,
	keptBlocks,
	unlessEmpty,
} from "./insights.ts";
import type { Platform } from "./types.ts";

export const DETAIL_PARTS = ["reach", "revenue", "comments"] as const;
export type DetailPart = (typeof DETAIL_PARTS)[number];

/** `YYYY-MM-DD`. */
export type DayKey = string;

/** When a part last asked the service, and what came of it. */
export interface PartRun {
	readonly attemptedAt: string;
	/**
	 * `ok`; `pending` (asked, the service has nothing to read yet: a quiet state, never an error); or the code of what
	 * stopped it (`scope_missing`, `api_disabled`, `not_monetized`, `rate_limited`, ...).
	 */
	readonly outcome: string;
}

/** The outcomes that are not errors. */
export const QUIET_OUTCOMES: ReadonlySet<string> = new Set(["ok", "pending"]);

const REACH_NUMBERS = ["impressions", "ctr"] as const;
export interface ReachNumbers {
	/** Times the video's thumbnail was shown (`video_thumbnail_impressions`). */
	impressions?: number;
	/** The service's click-through rate for those impressions (`video_thumbnail_impressions_ctr`), kept as the service gave it. */
	ctr?: number;
}
/** One day's report: when it was read and its numbers per video. A newer report of the same day replaces it whole. */
export interface ReachDay {
	fetchedAt: string;
	videos: Record<string, ReachNumbers>;
}
export interface ReachDetail {
	/** The Reporting job made for this channel (one per channel and report type). */
	jobId?: string;
	jobCreatedAt?: string;
	/** The `createTime` of the newest report read in full; the next listing asks only for reports made after it (Google's advice). */
	reportsAfter?: string;
	days: Record<DayKey, ReachDay>;
}

/** The metrics of the revenue report, as the Analytics API names them. */
export const REVENUE_METRICS = [
	"estimatedRevenue",
	"estimatedAdRevenue",
	"estimatedRedPartnerRevenue",
	"grossRevenue",
	"cpm",
	"playbackBasedCpm",
	"adImpressions",
	"monetizedPlaybacks",
] as const;
export type RevenueMetric = (typeof REVENUE_METRICS)[number];
/**
 * One reading of the revenue report: each video's numbers from `startDate` to `endDate`. YouTube restates revenue after the
 * month ends, so readings are kept side by side and never overwritten (one a day: a second reading of a day replaces it).
 */
export interface RevenueSnapshot {
	fetchedAt: string;
	startDate: DayKey;
	endDate: DayKey;
	/** The Analytics API's default currency. */
	currency: "USD";
	videos: Record<string, Partial<Record<RevenueMetric, number>>>;
}
export interface RevenueDetail {
	snapshots: RevenueSnapshot[];
}

/**
 * One comment under a post, as Instagram gave it. The author's name is not kept: comment authors are third parties, and
 * the text, when it was written, its likes and whether it is hidden are what a reader of the channel needs.
 */
export interface DetailComment {
	id: string;
	text: string;
	timestamp: string;
	likeCount: number;
	hidden: boolean;
}
/** A post's comments as of one read: a later read replaces the list, so a comment deleted on Instagram is gone here too. */
export interface MediaComments {
	fetchedAt: string;
	comments: DetailComment[];
}

/** The working shape of these parts: what the sync code reads out of the insights file and writes back (`detailOf`, `withDetail`). */
export interface ChannelDetail {
	version: 1;
	channelId: string;
	runs: Partial<Record<DetailPart, PartRun>>;
	reach?: ReachDetail;
	revenue?: RevenueDetail;
	/** By Instagram media id. */
	comments?: Record<string, MediaComments>;
}

export const emptyDetail = (channelId: string): ChannelDetail => ({
	version: 1,
	channelId,
	runs: {},
});

/**
 * The parts whose last run stopped on something a person may fix or wait for, as the `errors` entries a sync reports (each
 * `scope` is the part's name). `pending` and `ok` are not errors.
 */
export function partErrors(
	detail: ChannelDetail | undefined,
): { scope: DetailPart; reason: string }[] {
	return DETAIL_PARTS.flatMap((scope) => {
		const outcome = detail?.runs[scope]?.outcome;
		return outcome && !QUIET_OUTCOMES.has(outcome)
			? [{ scope, reason: outcome }]
			: [];
	});
}

// ---- the blocks

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const REACH_DAY = /^reach_(\d{4}-\d{2}-\d{2})$/;
const REVENUE_DAY = /^revenue_(\d{4}-\d{2}-\d{2})$/;
const RUN = /^run_(reach|revenue|comments)$/;
export const REACH_JOB_BLOCK = "reach_job";
/** The video block that holds a post's comments. */
export const COMMENTS_BLOCK = "comments";

const reachBlock = (day: DayKey) => `reach_${day}`;
const revenueBlock = (day: DayKey) => `revenue_${day}`;
const runBlock = (part: DetailPart) => `run_${part}`;
/** The channel blocks of these parts: the others (#1770's tables) are never touched here. */
export const isDetailChannelBlock = (name: string) =>
	name === REACH_JOB_BLOCK ||
	REACH_DAY.test(name) ||
	REVENUE_DAY.test(name) ||
	RUN.test(name);

/**
 * A block of these parts as this module writes it, checked down to every row: a readable time, columns that are words, rows
 * that are lists of words and numbers. A block of any other shape is never read as one of the parts (and a comments block of
 * any other shape is cut at once), so one that is damaged cannot make a read throw or stay in the file for ever.
 */
const isBlock = (v: unknown): v is InsightBlock =>
	isInsightBlock(v) &&
	Number.isFinite(Date.parse(v.readAt)) &&
	v.rows.every((r) =>
		r.every(
			(c) =>
				typeof c === "string" || (typeof c === "number" && Number.isFinite(c)),
		),
	);

const column = (b: InsightBlock, name: string): number =>
	b.columns.indexOf(name);
const num = (cell: string | number | undefined): number | undefined =>
	typeof cell === "number" && Number.isFinite(cell) ? cell : undefined;
const word = (cell: string | number | undefined): string =>
	typeof cell === "string" ? cell : cell === undefined ? "" : String(cell);

type Numbers<T extends string> = Partial<Record<T, number>>;

/** A table of one `video_id` a row and the numbers `names` that it has; undefined when it has no `video_id`. */
function numbersByVideo<T extends string>(
	b: InsightBlock,
	names: readonly T[],
): Record<string, Numbers<T>> | undefined {
	const at = column(b, "video_id");
	if (at < 0) return undefined;
	const videos: Record<string, Numbers<T>> = {};
	for (const row of b.rows) {
		const id = word(row[at]);
		if (id)
			videos[id] = defined(
				Object.fromEntries(names.map((n) => [n, num(row[column(b, n)])])),
			) as Numbers<T>;
	}
	return videos;
}

/** The table `numbersByVideo` reads. A number that some video lacks is not kept: a table has no holes. */
function videoTable<T extends string>(
	readAt: string,
	names: readonly T[],
	videos: Record<string, Numbers<T>>,
	window: { since: string; until: string },
): InsightBlock {
	const rows = Object.entries(videos);
	const keep = names.filter((n) => rows.every(([, v]) => v[n] !== undefined));
	return {
		readAt,
		...window,
		columns: ["video_id", ...keep],
		rows: rows.map(([id, v]) => [id, ...keep.map((n) => v[n] as number)]),
	};
}

/**
 * The parts' state read out of a channel's insights file (undefined when there is no file). A block that does not have the
 * shape this module writes is skipped, never guessed at.
 */
export function detailOf(
	file: ChannelInsights | undefined,
	channelId: string,
): ChannelDetail | undefined {
	if (!file) return undefined;
	const detail: ChannelDetail = emptyDetail(channelId);
	const days: Record<DayKey, ReachDay> = {};
	const snapshots: RevenueSnapshot[] = [];
	let reach: Omit<ReachDetail, "days"> | undefined;
	for (const [name, b] of Object.entries(file.channel)) {
		if (!isBlock(b)) continue;
		const run = RUN.exec(name);
		if (run?.[1]) {
			detail.runs[run[1] as DetailPart] = {
				attemptedAt: b.readAt,
				outcome: word(b.rows[0]?.[0]),
			};
			continue;
		}
		if (name === REACH_JOB_BLOCK) {
			const [jobId, jobCreatedAt, reportsAfter] = (b.rows[0] ?? []).map(word);
			reach = truthy({ jobId, jobCreatedAt, reportsAfter });
			continue;
		}
		const reachDay = REACH_DAY.exec(name);
		if (reachDay?.[1]) {
			const videos = numbersByVideo(b, REACH_NUMBERS);
			if (videos) days[reachDay[1]] = { fetchedAt: b.readAt, videos };
			continue;
		}
		if (REVENUE_DAY.test(name)) {
			const videos = numbersByVideo(b, REVENUE_METRICS);
			if (!videos || !b.since || !b.until) continue;
			snapshots.push({
				fetchedAt: b.readAt,
				startDate: b.since,
				endDate: b.until,
				currency: "USD",
				videos,
			});
		}
	}
	if (reach || Object.keys(days).length) detail.reach = { ...reach, days };
	if (snapshots.length)
		detail.revenue = {
			snapshots: snapshots.sort((a, b) =>
				a.fetchedAt.localeCompare(b.fetchedAt),
			),
		};
	const comments: Record<string, MediaComments> = {};
	for (const [mediaId, blocks] of Object.entries(file.videos)) {
		const b = blocks[COMMENTS_BLOCK];
		if (!isBlock(b)) continue;
		const id = column(b, "id");
		const body = column(b, "text");
		const at = column(b, "timestamp");
		const likes = column(b, "like_count");
		const hidden = column(b, "hidden");
		if (id < 0 || body < 0 || at < 0) continue;
		comments[mediaId] = {
			fetchedAt: b.readAt,
			comments: b.rows.map((row) => ({
				id: word(row[id]),
				text: word(row[body]),
				timestamp: word(row[at]),
				likeCount: num(row[likes]) ?? 0,
				hidden: num(row[hidden]) === 1,
			})),
		};
	}
	if (Object.keys(comments).length) detail.comments = comments;
	return detail;
}

/**
 * The insights file with these parts' blocks replaced by what `detail` says (every block of the parts that `detail` no
 * longer has goes); every other block of the file stays as it was. `file` is the stored file or undefined.
 */
export function withDetail(
	file: ChannelInsights | undefined,
	channelId: string,
	platform: Platform,
	detail: ChannelDetail,
): ChannelInsights {
	const base = file ?? emptyInsights(channelId, platform);
	const channel: Record<string, InsightBlock> = {};
	for (const [name, b] of Object.entries(base.channel))
		if (!isDetailChannelBlock(name)) channel[name] = b;
	const videos: Record<string, Record<string, InsightBlock>> = {};
	for (const [id, blocks] of Object.entries(base.videos)) {
		const { [COMMENTS_BLOCK]: _comments, ...rest } = blocks;
		if (Object.keys(rest).length) videos[id] = { ...rest };
	}

	for (const part of DETAIL_PARTS) {
		const run = detail.runs[part];
		if (run)
			channel[runBlock(part)] = {
				readAt: run.attemptedAt,
				columns: ["outcome"],
				rows: [[run.outcome]],
			};
	}

	const reach = detail.reach;
	if (reach) {
		// when this computer last asked (never a time the service stated: its clock is not ours)
		const readAts = [
			detail.runs.reach?.attemptedAt,
			...Object.values(reach.days).map((d) => d.fetchedAt),
		].filter((x): x is string => typeof x === "string");
		channel[REACH_JOB_BLOCK] = {
			readAt: readAts.sort().at(-1) ?? new Date(0).toISOString(),
			columns: ["job_id", "job_created_at", "reports_after"],
			rows: [
				[reach.jobId ?? "", reach.jobCreatedAt ?? "", reach.reportsAfter ?? ""],
			],
		};
		for (const [day, d] of Object.entries(reach.days))
			if (DAY_KEY.test(day))
				channel[reachBlock(day)] = videoTable(
					d.fetchedAt,
					REACH_NUMBERS,
					d.videos,
					{ since: day, until: day },
				);
	}

	for (const s of detail.revenue?.snapshots ?? []) {
		const day = s.fetchedAt.slice(0, 10);
		if (DAY_KEY.test(day))
			channel[revenueBlock(day)] = videoTable(
				s.fetchedAt,
				REVENUE_METRICS,
				s.videos,
				{ since: s.startDate, until: s.endDate },
			);
	}

	for (const [mediaId, m] of Object.entries(detail.comments ?? {})) {
		videos[mediaId] = {
			...videos[mediaId],
			[COMMENTS_BLOCK]: {
				readAt: m.fetchedAt,
				columns: ["id", "text", "timestamp", "like_count", "hidden"],
				rows: m.comments.map((c) => [
					c.id,
					c.text,
					c.timestamp,
					c.likeCount,
					c.hidden ? 1 : 0,
				]),
			},
		};
	}
	return { ...base, channelId, platform, channel, videos };
}

/**
 * The 30-day cut of the comment text in a file whose own expiry does not reach it (an Instagram file; a YouTube file is cut
 * by `expireInsights`): a post's `comments` block read before `cutoff` (an ISO time) goes, then a post with no block, and
 * the file when nothing is left (`undefined`). The same object comes back when nothing is older, so a caller writes nothing.
 */
export function cutComments(
	file: ChannelInsights,
	cutoff: string,
): ChannelInsights | undefined {
	const { videos, gone } = keptBlocks(
		file,
		(name, b, ofVideo) =>
			!ofVideo ||
			name !== COMMENTS_BLOCK ||
			// a comments block that is not the shape this module writes is cut as if it were old: nothing reads it, and the text in it must not outlive the rule
			(isBlock(b) && b.readAt >= cutoff),
	);
	if (!gone) return file;
	// a post that lost its comments and has nothing else goes; every other post stays as it was
	return unlessEmpty({
		...file,
		videos: Object.fromEntries(
			videos
				.filter((v) => !v.lost || Object.keys(v.kept).length)
				.map((v) => [v.id, v.kept]),
		),
	});
}
