// What a sync reads beyond the channel analysis (#1771): YouTube's thumbnail impressions and click-through rate (`reach`),
// YouTube revenue (`revenue`, only when the person opted in at connect time) and Instagram comment text (`comments`).
// `readExtras` is called by `Publisher.syncChannel` after the ordinary read; none of the three can break it:
//   - each part fails on its own, and a failure is an entry in the sync's `errors` named by the part (`reach`, `revenue`,
//     `comments`) with a code, never an exception;
//   - a part runs about once a day (`EXTRA_EVERY_MS`), so the other syncs report the outcome the detail file kept
//     (`partErrors`) and the channel's `errors`, which every sync replaces, do not lose it;
//   - nothing is written here: the result is a pure change of the channel's detail file, applied by the caller in one step.

import { truthy } from "../kernel/index.ts";
import {
	INSTAGRAM_SYNC_COMMENTS_MAX,
	SYNC_TRANSIENT,
	type SyncError,
} from "./analysis.ts";
import {
	type ChannelDetail,
	type DayKey,
	DETAIL_PARTS,
	type DetailPart,
	emptyDetail,
	type MediaComments,
	type PartRun,
	partErrors,
	QUIET_OUTCOMES,
	type ReachDay,
} from "./channel-detail.ts";
import { syncError } from "./http.ts";
import type { InstagramComments } from "./instagram-comments.ts";
import type { ChannelRead } from "./sync.ts";
import { YOUTUBE_ANALYTICS_SCOPE, YOUTUBE_MONETARY_SCOPE } from "./youtube.ts";
import {
	REACH_REPORTS_MAX,
	type ReachJob,
	type ReachReport,
	type YouTubeExtra,
} from "./youtube-extra.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** A part is read about once a day: a little under 24 h, so a sync that ran a few minutes early still counts as a day on. */
export const EXTRA_EVERY_MS = 20 * HOUR;
/** A channel that is not in the YouTube Partner Program is asked again after a week (it may join). */
export const NOT_MONETIZED_RECHECK_MS = 7 * DAY;
/** The revenue report starts at the oldest listed video, or this long before now when no video says when it was made. */
const REVENUE_DEFAULT_LOOKBACK_MS = 365 * DAY;
/** Revenue readings kept side by side (one a day, and the 30-day rule cuts them sooner). */
export const REVENUE_SNAPSHOTS_MAX = 60;

export interface ExtraClients {
	readonly youtube: YouTubeExtra;
	readonly comments: InstagramComments;
}
/** What the extra reads need of the connection: YouTube's granted scopes (the refresh answer's) and Instagram's token. */
export type ExtraAccess =
	| {
			kind: "youtube";
			accessToken: string;
			/**
			 * The scopes the refresh answer reported. Absent when it did not say: that is not a refusal, so the reach read asks
			 * the service anyway, and the revenue read (opt-in) stays silent because nothing says the person chose it.
			 */
			scopes?: readonly string[];
	  }
	| { kind: "instagram"; account: { igUserId: string; pageToken: string } }
	| { kind: "tiktok" };

export interface ExtraRead {
	/** What this sync could not read of the extra parts; each `scope` is the part's name. */
	readonly errors: SyncError[];
	/** What to do to the channel's detail file; absent when nothing changed. */
	readonly change?: (current: ChannelDetail | undefined) => ChannelDetail;
}

/** How a part ended: our code, and the service's numbers when this sync asked it (the stored run keeps the code only). */
type Outcome = Pick<SyncError, "reason" | "service">;

/** Whether a part asks the service now (see the module comment): never run, a day old, a reconnect since, or a failure that may have passed. */
export function extraDue(
	run: PartRun | undefined,
	options: {
		now: number;
		connectedAt?: string;
		/** A person pressed the sync, and this part is worth asking again for it. */
		manual?: boolean;
		everyMs?: number;
	},
): boolean {
	if (!run) return true;
	if (options.connectedAt && options.connectedAt > run.attemptedAt) return true;
	if (options.manual) return true;
	if (SYNC_TRANSIENT.has(run.outcome)) return true;
	return (
		options.now - Date.parse(run.attemptedAt) >=
		(options.everyMs ?? EXTRA_EVERY_MS)
	);
}

type Step = (d: ChannelDetail) => ChannelDetail;
/** What asking for one part gave: how it ended and what it changes. */
type PartRead = Outcome & { steps: Step[] };

const withRun =
	(part: DetailPart, run: PartRun): Step =>
	(d) => ({ ...d, runs: { ...d.runs, [part]: run } });

const without =
	(part: DetailPart): Step =>
	(d) => {
		const { [part]: _gone, ...runs } = d.runs;
		return { ...d, runs };
	};

const iso = (ms: number) => new Date(ms).toISOString();

export async function readExtras(input: {
	access: ExtraAccess;
	clients: ExtraClients;
	channelId: string;
	connectedAt?: string;
	/** The ordinary read this sync just made: the posts it listed and what it already refused. */
	read: Pick<ChannelRead, "videos" | "errors">;
	prev: ChannelDetail | undefined;
	now: number;
	manual: boolean;
}): Promise<ExtraRead> {
	const { access, prev, now } = input;
	const at = iso(now);
	const steps: Step[] = [];
	/** The outcome each part ends this sync with: what it just did, or what the file kept. */
	const outcome = new Map<DetailPart, Outcome>();
	for (const e of partErrors(prev)) outcome.set(e.scope, e);
	const settle = (
		part: DetailPart,
		{ reason, service }: Outcome,
		ran = true,
	) => {
		outcome.set(part, { reason, ...truthy({ service }) });
		if (ran || prev?.runs[part]?.outcome !== reason)
			steps.push(withRun(part, { attemptedAt: at, outcome: reason }));
	};
	/** Asks the service for one part; a failure is that part's own. */
	const ask = async (part: DetailPart, read: () => Promise<PartRead>) => {
		try {
			const r = await read();
			steps.push(...r.steps);
			settle(part, r);
		} catch (error) {
			settle(part, syncError(part, error));
		}
	};
	const due = (
		part: DetailPart,
		options: { manual?: boolean; everyMs?: number } = {},
	) =>
		extraDue(prev?.runs[part], {
			now,
			...truthy({ connectedAt: input.connectedAt }),
			...options,
		});
	const forget = (part: DetailPart) => {
		outcome.delete(part);
		if (prev?.runs[part]) steps.push(without(part));
	};

	if (access.kind === "youtube") {
		const has = (scope: string) => access.scopes?.includes(scope) === true;

		// ---- reach: a connection made before the permission existed has to be connected again. That is a note, not a
		// failure (`needs_reconnect`, `SYNC_NOTES`): the sync stays `synced` and the line tells the person what to do.
		// (a refresh answer that does not list the scopes says nothing about them: reach then asks the service, which refuses
		// a connection without the permission with `scope_missing`)
		if (
			access.scopes &&
			!has(YOUTUBE_ANALYTICS_SCOPE) &&
			!has(YOUTUBE_MONETARY_SCOPE)
		)
			settle("reach", { reason: "needs_reconnect" }, false);
		else if (prev?.runs.reach?.outcome === "needs_reconnect" || due("reach"))
			await ask("reach", () =>
				readReach({
					yt: input.clients.youtube,
					accessToken: access.accessToken,
					prev: prev?.reach,
					now,
				}),
			);

		// ---- revenue: silent unless the person chose the permission when connecting
		if (!has(YOUTUBE_MONETARY_SCOPE)) forget("revenue");
		else if (
			due("revenue", {
				everyMs:
					prev?.runs.revenue?.outcome === "not_monetized"
						? NOT_MONETIZED_RECHECK_MS
						: EXTRA_EVERY_MS,
			})
		)
			await ask("revenue", async () => {
				// the report starts at the oldest listed video, so each row covers the video's whole life
				const listed = input.read.videos
					.map((v) => Date.parse(v.publishedAt ?? ""))
					.filter(Number.isFinite);
				const from = listed.length
					? Math.min(...listed)
					: now - REVENUE_DEFAULT_LOOKBACK_MS;
				const r = await input.clients.youtube.revenue(
					access.accessToken,
					new Date(Math.min(from, now)),
					new Date(now),
				);
				if (typeof r === "string") return { steps: [], reason: r };
				const step: Step = (d) => ({
					...d,
					revenue: {
						snapshots: [
							...(d.revenue?.snapshots ?? []),
							{
								fetchedAt: at,
								startDate: r.startDate,
								endDate: r.endDate,
								currency: "USD" as const,
								videos: r.videos,
							},
						].slice(-REVENUE_SNAPSHOTS_MAX),
					},
				});
				return { steps: [step], reason: "ok" };
			});
	}

	if (access.kind === "instagram") {
		// A sync that already met "too many calls", or a connection that lacks the insights permission, asks nothing more of
		// Instagram: both permissions come from one login configuration, so a connection without the one is almost surely
		// without the other (the person sees the first reason and connects again), and a limit holds for every request.
		const limited = input.read.errors.some((e) =>
			["rate_limited", "scope_missing", "token_rejected"].includes(e.reason),
		);
		if (!limited && due("comments", { manual: input.manual }))
			await ask("comments", () =>
				readComments({
					ig: input.clients.comments,
					pageToken: access.account.pageToken,
					videos: input.read.videos,
					now,
				}),
			);
	}

	const errors: SyncError[] = DETAIL_PARTS.flatMap((scope) => {
		const end = outcome.get(scope);
		return end && !QUIET_OUTCOMES.has(end.reason) ? [{ ...end, scope }] : [];
	});
	if (!steps.length) return { errors };
	return {
		errors,
		change: (current) =>
			steps.reduce<ChannelDetail>(
				(d, step) => step(d),
				current ?? emptyDetail(input.channelId),
			),
	};
}

// ---- reach

async function readReach(input: {
	yt: YouTubeExtra;
	accessToken: string;
	prev: ChannelDetail["reach"];
	now: number;
}): Promise<PartRead> {
	const { yt, accessToken, now, prev } = input;
	/** The stored job. It is only an id: when it was made is in `prev`. */
	const stored: ReachJob | undefined = prev?.jobId
		? { id: prev.jobId }
		: undefined;
	let made = stored
		? { job: stored, created: false }
		: await yt.reachJob(accessToken);
	if (typeof made === "string") return { steps: [], reason: made };
	/** How far the stored job's reports were read; dropped with the job when the job turns out to be gone. */
	let after = prev?.reportsAfter;
	let reports = await yt.reachReports(
		accessToken,
		made.job.id,
		truthy({ createdAfter: after }),
	);
	// A stored job can be gone (deleted, or made by another account of this connection): the service then answers 404, or a
	// refusal like a missing permission. Neither is believed for a stored id: the job is looked up and, if need be, made
	// again, from the start (its reports are new reports); a permission that really is missing is refused there too.
	if (stored && (reports === "job_gone" || reports === "scope_missing")) {
		after = undefined;
		made = await yt.reachJob(accessToken);
		if (typeof made === "string") return { steps: [], reason: made };
		reports = await yt.reachReports(accessToken, made.job.id);
	}
	if (reports === "job_gone") return { steps: [], reason: "service_error" };
	if (typeof reports === "string") return { steps: [], reason: reports };
	const { job, created } = made;
	const jobCreatedAt =
		job.createTime ??
		(created
			? iso(now)
			: job.id === prev?.jobId
				? prev?.jobCreatedAt
				: undefined);

	// Oldest made first. A failure, or the cap, stops the run and keeps the days already read; the next run asks for the
	// reports made after the newest one read in full, and a report that shares the stopped one's `createTime` is not
	// counted as read (a listing "after" a time would skip it).
	const days: Record<DayKey, ReachDay> = {};
	const done: ReachReport[] = [];
	let reason = "ok";
	let stoppedAt: ReachReport | undefined;
	for (const report of reports) {
		if (done.length >= REACH_REPORTS_MAX) {
			stoppedAt = report;
			break;
		}
		try {
			const parsed = await yt.downloadReach(accessToken, report);
			// a day YouTube had no data for is a report with a header row only: the day still counts as read
			const own = report.startTime.slice(0, 10);
			if (!parsed.has(own)) parsed.set(own, {});
			for (const [day, videos] of parsed)
				days[day] = { fetchedAt: iso(now), videos };
			done.push(report);
		} catch (error) {
			({ reason } = syncError("reach", error));
			stoppedAt = report;
			break;
		}
	}
	const before = stoppedAt?.createTime;
	const reportsAfter = done.reduce<string | undefined>((newest, r) => {
		if (!r.createTime || (before !== undefined && r.createTime >= before))
			return newest;
		return newest === undefined || r.createTime > newest
			? r.createTime
			: newest;
	}, after);
	// a job with nothing to read yet is not an error: YouTube makes its first reports about two days after the job
	if (
		reason === "ok" &&
		!reports.length &&
		!Object.keys(prev?.days ?? {}).length
	)
		reason = "pending";
	// the job's own fields are written whole (a job that replaced a gone one leaves nothing of the old one behind); the days
	// already read stay, they are data
	const step: Step = (d) => ({
		...d,
		reach: {
			jobId: job.id,
			...truthy({ jobCreatedAt, reportsAfter }),
			days: { ...d.reach?.days, ...days },
		},
	});
	return { steps: [step], reason };
}

// ---- comments

async function readComments(input: {
	ig: InstagramComments;
	pageToken: string;
	videos: ChannelRead["videos"];
	now: number;
}): Promise<PartRead> {
	const posts = input.videos
		.filter((v) => (v.observation?.values.comments ?? 0) > 0)
		.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""))
		.slice(0, INSTAGRAM_SYNC_COMMENTS_MAX);
	const read: Record<string, MediaComments> = {};
	const fetchedAt = iso(input.now);
	let end: Outcome = { reason: "ok" };
	for (const post of posts) {
		// the budget counts requests, so a post asked twice (Graph did not know a field) leaves one fewer for the next
		if (input.ig.requests >= INSTAGRAM_SYNC_COMMENTS_MAX) break;
		try {
			read[post.videoId] = {
				fetchedAt,
				comments: await input.ig.list(
					{ pageToken: input.pageToken },
					post.videoId,
					{ budget: INSTAGRAM_SYNC_COMMENTS_MAX },
				),
			};
		} catch (error) {
			const failed = syncError("comments", error);
			// a refusal that every other post would get too ends the asking; one post's own refusal does not
			if (failed.reason !== "refused") {
				end = failed;
				break;
			}
			if (end.reason === "ok") end = failed;
		}
	}
	// What Instagram lists now decides what stays: a post it no longer lists is dropped, and a listed post that now has no
	// comments gets an empty list in place of the one stored (a comment deleted on Instagram is gone here too). A post that
	// has comments and was not read this time (past the cap, or the asking stopped) keeps its stored list for the next read.
	const counts = new Map(
		input.videos.map((v) => [v.videoId, v.observation?.values.comments]),
	);
	const step: Step = (d) => {
		const comments: Record<string, MediaComments> = {};
		for (const [id, m] of Object.entries(d.comments ?? {}))
			if (counts.has(id))
				comments[id] = counts.get(id) === 0 ? { fetchedAt, comments: [] } : m;
		return { ...d, comments: { ...comments, ...read } };
	};
	return { steps: [step], ...end };
}
