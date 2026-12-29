// The numbers of the 지표 page (glossary 영상, 게시물, 평소, 주당 게시, 팔로워 순증), for every caller that tells them: the
// screen, the CLI and the chat. `metricsReport` takes the metrics answer and one question (channel, period) and gives
// everything at once, so no caller re-derives a rule. Pure: no clock, no file, no network, the caller says `now`. The web
// imports it, so it has no `node:` import.

import type { ChannelStat } from "./analysis.ts";
import {
	type ChannelMetricsRead,
	type ChannelMetricVideo,
	channelMetricVideos,
	type MetricsProject,
	type PublishingMetricsRead,
} from "./metrics-read.ts";
import { DAY_MS } from "./preserve.ts";
import type { MetricName } from "./types.ts";
import { median, quantile, USUAL_MIN_VIDEOS } from "./usual.ts";
import type { VideoGroups } from "./video-groups.ts";
import {
	curvePool,
	EARLY_LEFT_SECOND,
	inWatchView,
	leftAt,
	leftAtEndOf,
	usualLeftAt,
} from "./watch-curve.ts";

export { median, USUAL_MIN_VIDEOS };

/** 평소 대비 높음 starts at this many times the median (glossary 평소). */
export const HIGH_VIEWS_MULTIPLE = 2;
/** 낮음 is this many times 평소 or less. */
export const LOW_VIEWS_MULTIPLE = 0.5;
/** The decimals a 평소 대비 under 10 is told with: one, and more for a small one, so it does not read as 0. */
export const multipleDigits = (multiple: number): 1 | 2 | 3 =>
	multiple >= 0.095 ? 1 : multiple >= 0.0095 ? 2 : 3;
/** A video younger than this is not judged low or high, and is out of 평소 and the medians. */
export const JUDGE_AFTER_MS = DAY_MS;
/** A period shorter than this is a week: one video posted today is one a week, not an unbounded number. */
const MIN_SPAN_DAYS = 7;

/** #901: public videos count, and so do rows whose visibility was not recorded (their number is shown). */
export const isCounted = (video: Pick<ChannelMetricVideo, "visibility">) =>
	video.visibility === "public" || video.visibility === "unknown";

/** Whether a video was published in the period; a `cutoff` of 0 is every date. */
export const inPeriod = (
	video: Pick<ChannelMetricVideo, "publishedAt">,
	cutoff: number,
) => cutoff === 0 || Date.parse(video.publishedAt) >= cutoff;

export type MetricsPeriod = {
	/** The start of the period in ms; 0 is no limit (전체). */
	cutoff: number;
	now: number;
};

export type Cadence = {
	/** Counted videos in the period over its weeks; undefined when the channels have no counted video at all. */
	perWeek: number | undefined;
	/** Whole days since the newest counted video of the chosen channels, in the period or not. */
	lastDaysAgo: number | undefined;
};

/** 주당 게시 and 마지막 게시: `all` is every counted video of the chosen channels, `ranged` the ones of the period. */
export function postingCadence(
	all: readonly Pick<ChannelMetricVideo, "publishedAt">[],
	ranged: readonly Pick<ChannelMetricVideo, "publishedAt">[],
	{ cutoff, now }: MetricsPeriod,
): Cadence {
	const published = (videos: typeof all) =>
		videos.map((v) => Date.parse(v.publishedAt)).filter(Number.isFinite);
	const newest = Math.max(...published(all));
	const oldest = Math.min(...published(ranged));
	const span =
		cutoff !== 0
			? (now - cutoff) / DAY_MS
			: Number.isFinite(oldest)
				? Math.max(MIN_SPAN_DAYS, (now - oldest) / DAY_MS)
				: Number.NaN;
	return {
		perWeek:
			all.length === 0 || !Number.isFinite(span)
				? undefined
				: ranged.length / (span / 7),
		lastDaysAgo: Number.isFinite(newest)
			? Math.max(0, Math.floor((now - newest) / DAY_MS))
			: undefined,
	};
}

export type FollowerGrowth = {
	/** The sum of the channels that have two readings to compare; undefined when none has. */
	gain: number | undefined;
	/** How many chosen channels the sum covers, of how many. */
	channels: number;
	of: number;
	/** The gain over the counted videos of the channels it covers. */
	perVideo: number | undefined;
	/**
	 * When the readings that start after the period's start begin (ms): the earliest and the latest such start. `partly`:
	 * only some of the channels the sum covers start that late, the others have a reading from before the period.
	 */
	since: { first: number; last: number; partly: boolean } | null;
	/**
	 * The followers at the newest reading, with one channel chosen only: the same person can follow two channels, so a
	 * sum over channels would mean nothing. Absent without a reading.
	 */
	current?: number;
};

/** A channel's readings that gave a follower count, oldest first. */
function followerReadings(stats: readonly ChannelStat[]) {
	return stats
		.flatMap((s) => {
			const at = Date.parse(s.fetchedAt);
			return typeof s.followers === "number" && Number.isFinite(at)
				? [{ at, followers: s.followers }]
				: [];
		})
		.sort((a, b) => a.at - b.at);
}

/** One channel's followers over the period: its newest reading minus the one the period starts from. */
function channelGrowth(
	stats: readonly ChannelStat[],
	cutoff: number,
): { gain: number; start: number } | undefined {
	const readings = followerReadings(stats);
	const last = readings.at(-1);
	if (!last) return undefined;
	// the newest reading at or before the start, else the oldest one after it
	const start =
		readings.filter((r) => r.at <= cutoff).at(-1) ??
		readings.find((r) => r.at > cutoff);
	// one reading says no growth, it does not say zero
	if (!start || start.at === last.at) return undefined;
	return { gain: last.followers - start.followers, start: start.at };
}

/**
 * 팔로워 순증 of the chosen channels. `videos` of a channel are the period's counted videos on it; one that is on two
 * channels (the same value in both lists) counts once for `perVideo`.
 */
export function followerGrowth(
	channels: readonly {
		stats: readonly ChannelStat[];
		videos: readonly unknown[];
	}[],
	cutoff: number,
): FollowerGrowth {
	const growths = channels.flatMap((channel) => {
		const growth = channelGrowth(channel.stats, cutoff);
		return growth ? [{ ...growth, videos: channel.videos }] : [];
	});
	const gain = growths.length
		? growths.reduce((sum, g) => sum + g.gain, 0)
		: undefined;
	const grownVideos = new Set(growths.flatMap((g) => g.videos)).size;
	const starts = growths.map((g) => g.start).filter((at) => at > cutoff);
	return {
		gain,
		channels: growths.length,
		of: channels.length,
		perVideo:
			gain === undefined || grownVideos === 0 ? undefined : gain / grownVideos,
		since: starts.length
			? {
					first: Math.min(...starts),
					last: Math.max(...starts),
					partly: starts.length < growths.length,
				}
			: null,
	};
}

// ---- one video out of the posts of it

/** A number of a video. Watch time is `watchTotalSeconds` whichever unit the service gave. */
export type VideoMetric =
	| Exclude<MetricName, "watchMinutes" | "reportedViews">
	| "shareRate"
	/** 초반 넘김, percent: the views of one Analytics report that did not stay past the first seconds. */
	| "earlySkipPercent"
	/** 끝까지 남음, percent: the end of the video's curve (watch-curve.ts). */
	| "leftAtEndPercent";
/** A video's number with how many of its posts gave it (went into it). */
export type VideoValue = { value: number; posts: number };
/**
 * The only numbers that can be bad. Average watch is not one: seconds follow the video's length, so a short video watched
 * to its end would come out bad.
 */
const JUDGED = [
	"views",
	"skipRate",
	"retentionPercent",
	"shareRate",
	"earlySkipPercent",
	"leftAtEndPercent",
] as const;
export type JudgedMetric = (typeof JUDGED)[number];
/** Of the judged numbers, the ones where less is better. */
const LOWER_IS_BETTER: ReadonlySet<JudgedMetric> = new Set([
	"skipRate",
	"earlySkipPercent",
]);

/** How the posts of one video make one number: a count adds up, a ratio (percent or average) weighs posts by views. */
const COMBINE = {
	views: "sum",
	likes: "sum",
	comments: "sum",
	shares: "sum",
	saves: "sum",
	reach: "sum",
	avgWatchSeconds: "ratio",
	retentionPercent: "ratio",
	completionPercent: "ratio",
	engagedViews: "sum",
	watchMinutes: "sum",
	subscribersGained: "sum",
	subscribersLost: "sum",
	totalInteractions: "sum",
	reposts: "sum",
	watchTotalSeconds: "sum",
	skipRate: "ratio",
	follows: "sum",
	profileVisits: "sum",
	reportedViews: "sum",
} as const satisfies Record<MetricName, "sum" | "ratio">;

/**
 * `new`: under 24 hours old. `unread`: no post's views could be read. `no-usual`: views were read, but there is no 평소
 * to hold them against (fewer than four videos, or a 평소 of 0).
 */
export type VideoTone =
	| "low"
	| "middle"
	| "high"
	| "new"
	| "unread"
	| "no-usual";

export type ReportVideo = {
	/** The id of its first post in the question's channels and period. */
	key: string;
	/** Of its most viewed post, as `picture` and `trail` are (the first post of a tie). */
	title: string;
	/** The most viewed post's picture, else the next one's; absent when no post has one. */
	picture?: string;
	/** 추이: the views of the most viewed post as they were read, oldest first. */
	trail: readonly { at: string; views: number }[];
	/** When its first post went up. */
	publishedAt: string;
	/** Of its most viewed post that has one. */
	project?: MetricsProject;
	/** 게시물, the first published first. */
	posts: readonly ChannelMetricVideo[];
	/** A number no post gave is absent, never 0. */
	values: Partial<Record<VideoMetric, VideoValue>>;
	/** Its views over 평소; absent when either is unknown. A video under 24 hours old has it too. */
	multiple: number | undefined;
	tone: VideoTone;
	/**
	 * The numbers to colour: `views` when the tone is low, another in the bad quarter of 평소 and worse than it. None for a
	 * video under 24 hours old, whose numbers are still moving.
	 */
	weak: readonly JudgedMetric[];
};

const sum = (values: readonly number[]) =>
	values.reduce((total, value) => total + value, 0);

/** The newest reading of one number of a post; `watchTotalSeconds` in seconds whichever unit the service gave. */
export function postReading(
	post: ChannelMetricVideo,
	metric: MetricName,
): number | undefined {
	const value = post.latestValues[metric];
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (metric !== "watchTotalSeconds") return undefined;
	const minutes = postReading(post, "watchMinutes");
	return minutes === undefined ? undefined : minutes * 60;
}

function added(
	posts: readonly ChannelMetricVideo[],
	metric: MetricName,
): VideoValue | undefined {
	const given = posts.flatMap((post) => postReading(post, metric) ?? []);
	return given.length ? { value: sum(given), posts: given.length } : undefined;
}

/**
 * A post with 0 views has nobody who watched or skipped, so it is in no ratio. One post's ratio is the video's own; several
 * are weighed by their views, and one whose views could not be read has no weight.
 */
function weighed(
	posts: readonly ChannelMetricVideo[],
	metric: MetricName,
): VideoValue | undefined {
	const given = posts.flatMap((post) => {
		const value = postReading(post, metric);
		const views = postReading(post, "views");
		return value === undefined || views === 0 ? [] : [{ value, views }];
	});
	const [first] = given;
	if (given.length === 1 && first) return { value: first.value, posts: 1 };
	const known = given.flatMap(({ value, views }) =>
		views === undefined ? [] : [{ value, views }],
	);
	const views = sum(known.map((post) => post.views));
	return views > 0
		? {
				value: sum(known.map((post) => post.value * post.views)) / views,
				posts: known.length,
			}
		: undefined;
}

/** All shares over all of what they are divided by: Instagram's reach (what Instagram ranks by), the others' views. */
function shareRate(
	posts: readonly ChannelMetricVideo[],
): VideoValue | undefined {
	const given = posts.flatMap((post) => {
		const shares = postReading(post, "shares");
		const of = postReading(
			post,
			post.platform === "instagram" ? "reach" : "views",
		);
		return shares === undefined || of === undefined || of <= 0
			? []
			: [{ shares, of }];
	});
	return given.length
		? {
				value:
					sum(given.map((post) => post.shares)) /
					sum(given.map((post) => post.of)),
				posts: given.length,
			}
		: undefined;
}

/**
 * 초반 넘김, from the posts whose report gave both numbers, all their views over all their views. Both are of one reading,
 * the newest that has the two: numbers of two days are of two reports. No public count stands in for the report's: it is
 * days ahead, and a young video would look left by everyone it has not counted yet.
 */
function earlySkip(
	posts: readonly ChannelMetricVideo[],
): VideoValue | undefined {
	const given = posts.flatMap((post) => {
		const read = post.observations.findLast(
			(o) =>
				Number.isFinite(o.values.reportedViews) &&
				Number.isFinite(o.values.engagedViews),
		);
		const views = read?.values.reportedViews;
		const engaged = read?.values.engagedViews;
		return views === undefined ||
			engaged === undefined ||
			views <= 0 ||
			engaged > views
			? []
			: [{ views, engaged }];
	});
	if (!given.length) return undefined;
	const views = sum(given.map((post) => post.views));
	const engaged = sum(given.map((post) => post.engaged));
	return { value: 100 * (1 - engaged / views), posts: given.length };
}

function valuesOf(posts: readonly ChannelMetricVideo[]): ReportVideo["values"] {
	const values: ReportVideo["values"] = {};
	for (const metric of Object.keys(COMBINE) as MetricName[]) {
		if (metric === "watchMinutes" || metric === "reportedViews") continue;
		const value =
			COMBINE[metric] === "sum" ? added(posts, metric) : weighed(posts, metric);
		if (value) values[metric] = value;
	}
	const rate = shareRate(posts);
	if (rate) values.shareRate = rate;
	const skipped = earlySkip(posts);
	if (skipped) values.earlySkipPercent = skipped;
	const end = leftAtEndOf(posts);
	if (end !== undefined) values.leftAtEndPercent = { value: end, posts: 1 };
	return values;
}

/**
 * A title as two posts of one video share it: without hashtags, only its letters and numbers, lower case. Empty when
 * nothing is left (hashtags or emoji only), and an empty one joins no posts.
 */
const titleKey = (title: string): string =>
	title
		.normalize("NFKC")
		.replace(/#[\p{L}\p{M}\p{N}_]+/gu, " ")
		.toLowerCase()
		.match(/[\p{L}\p{N}]\p{M}*/gu)
		?.join("") ?? "";

/**
 * Posts of one project or of one title, chained: A and B of one project and B and C of one title are one video. A
 * person's links (#2686) are one more chain: posts of one hand-made group are one video, and a post taken apart has no
 * project and no title chain. Only the posts given are chained, so a link through a post outside them joins nothing;
 * a hand-made group holds without its other posts, as a project does.
 */
function grouped(
	posts: readonly ChannelMetricVideo[],
	groups: VideoGroups | undefined,
): ChannelMetricVideo[][] {
	const parents = posts.map((_, i) => i);
	const root = (i: number): number => {
		const parent = parents[i] ?? i;
		if (parent === i) return i;
		const top = root(parent);
		parents[i] = top;
		return top;
	};
	const apart = new Set(groups?.apart);
	const byHand = new Map(
		groups?.joined.flatMap((ids, n) => ids.map((id) => [id, n] as const)),
	);
	const linked = new Map<string, number>();
	posts.forEach((post, i) => {
		const automatic = !apart.has(post.id);
		const title = automatic ? titleKey(post.title) : "";
		const hand = byHand.get(post.id);
		for (const link of [
			automatic && post.project && `project:${post.project.key}`,
			title && `title:${title}`,
			hand !== undefined && `hand:${hand}`,
		]) {
			if (!link) continue;
			const other = linked.get(link);
			if (other === undefined) linked.set(link, i);
			else parents[root(i)] = root(other);
		}
	});
	const videos = new Map<number, ChannelMetricVideo[]>();
	posts.forEach((post, i) => {
		const video = videos.get(root(i));
		if (video) video.push(post);
		else videos.set(root(i), [post]);
	});
	return [...videos.values()];
}

/** A video without the judgement. */
export type UnjudgedVideo = Omit<ReportVideo, "multiple" | "tone" | "weak">;

/** `posts` are the first published first. */
function videosOf(
	posts: readonly ChannelMetricVideo[],
	groups: VideoGroups | undefined,
): UnjudgedVideo[] {
	return grouped(posts, groups).flatMap((group) => {
		const viewed = [...group].sort(
			(a, b) =>
				(postReading(b, "views") ?? -1) - (postReading(a, "views") ?? -1),
		);
		const [first] = group;
		const [best] = viewed;
		if (!first || !best) return [];
		const picture = viewed.find((post) => post.picture)?.picture;
		const project = viewed.find((post) => post.project)?.project;
		return {
			key: first.id,
			title: best.title,
			...(picture === undefined ? {} : { picture }),
			trail: best.observations.flatMap((o) =>
				o.values.views === undefined
					? []
					: [{ at: o.fetchedAt, views: o.values.views }],
			),
			publishedAt: first.publishedAt,
			...(project ? { project } : {}),
			posts: group,
			values: valuesOf(group),
		};
	});
}

// ---- 평소 and the judgement

/** 평소 of one number: the median over `videos` videos. */
export type Usual = { median: number; videos: number };
/** 평소 of a number that can be bad, with where its worse quarter starts. */
export type JudgedUsual = Usual & { badQuarter: number };
export type UsualValues = Partial<Record<JudgedMetric, JudgedUsual>> & {
	/** To compare with only; it is never bad. */
	avgWatchSeconds?: Usual;
};

const settled = (video: Pick<ReportVideo, "publishedAt">, now: number) =>
	now - Date.parse(video.publishedAt) >= JUDGE_AFTER_MS;

const given = (videos: readonly UnjudgedVideo[], metric: VideoMetric) =>
	videos.flatMap((video) => video.values[metric]?.value ?? []);

/** 평소 of one number; undefined with fewer than `USUAL_MIN_VIDEOS` videos that have it. */
function usualOfMetric(
	videos: readonly UnjudgedVideo[],
	metric: VideoMetric,
): Usual | undefined {
	const values = given(videos, metric);
	const middle = median(values);
	return values.length >= USUAL_MIN_VIDEOS && middle !== undefined
		? { median: middle, videos: values.length }
		: undefined;
}

function usualOf(videos: readonly UnjudgedVideo[]): UsualValues {
	const usual: UsualValues = {};
	for (const metric of JUDGED) {
		const its = usualOfMetric(videos, metric);
		const bad = quantile(
			given(videos, metric),
			LOWER_IS_BETTER.has(metric) ? 0.75 : 0.25,
		);
		if (its && bad !== undefined) usual[metric] = { ...its, badQuarter: bad };
	}
	const watch = usualOfMetric(videos, "avgWatchSeconds");
	if (watch) usual.avgWatchSeconds = watch;
	return usual;
}

function judged(
	video: UnjudgedVideo,
	usual: UsualValues,
	now: number,
): ReportVideo {
	const views = video.values.views?.value;
	const usualViews = usual.views?.median;
	const multiple =
		views === undefined || !usualViews ? undefined : views / usualViews;
	const tone: VideoTone =
		views === undefined
			? "unread"
			: !settled(video, now)
				? "new"
				: multiple === undefined
					? "no-usual"
					: multiple <= LOW_VIEWS_MULTIPLE
						? "low"
						: multiple >= HIGH_VIEWS_MULTIPLE
							? "high"
							: "middle";
	const weak = JUDGED.filter((metric) => {
		if (!settled(video, now)) return false;
		if (metric === "views") return tone === "low";
		const value = video.values[metric]?.value;
		const its = usual[metric];
		if (value === undefined || !its) return false;
		return LOWER_IS_BETTER.has(metric)
			? value >= its.badQuarter && value > its.median
			: value <= its.badQuarter && value < its.median;
	});
	return { ...video, multiple, tone, weak };
}

// ---- the report

/** The periods the numbers are looked at with, in days; without one it is 전체. */
export const PERIOD_DAYS = [7, 28, 90] as const;

export type MetricsQuery = {
	now: number;
	/** The period: the videos published in the last `days` days. Absent is 전체. */
	days?: number;
	/** One channel; absent is every channel. */
	channelId?: string;
};

/**
 * A sum of one number over posts: `posts` of the `of` posts gave it. Absent when there are posts and none gave it, and
 * when the chosen channels never had a counted post.
 */
export type PostTotal = {
	value: number | undefined;
	posts: number;
	of: number;
};
/** A median over the period's videos that are a day old, beside 평소. */
export type TopMedian = {
	value: number | undefined;
	videos: number;
	usual: number | undefined;
};

export type MetricsTop = {
	/** Videos and posts of the period that the numbers count. */
	videos: number;
	posts: number;
	/** How many of those posts have a visibility that was not recorded: counted, and said so (#901). */
	unknown: number;
	/** The views of the period's posts, and of the period of the same length before it (absent for 전체). */
	views: PostTotal;
	before?: PostTotal;
	medianViews: TopMedian;
	/** 주당 게시 (videos) and days since the newest post, in the period or not. */
	cadence: Cadence;
	followers: FollowerGrowth;
	/** One channel only: Instagram. */
	skipRate?: TopMedian;
	/** One channel only: YouTube. */
	retentionPercent?: TopMedian;
	/** One channel only. */
	shareRate?: TopMedian;
};

/** The videos of one tone and their share of the judged ones (low, middle and high). */
export type ToneCount = { videos: number; share: number | undefined };

export type MetricsReport = {
	/** 영상 of the period, the first published first. */
	videos: readonly ReportVideo[];
	/**
	 * Posts of the period that are in no video and no number: private and unlisted ones (#901), each on its own, to be
	 * listed with their visibility and never judged.
	 */
	uncounted: readonly UnjudgedVideo[];
	/** 평소 of the chosen channels over all time, whatever the period. */
	usual: UsualValues;
	/** The videos 평소 is made of: the counted ones of the chosen channels over all time that are a day old. */
	usualVideos: readonly UnjudgedVideo[];
	tones: Record<"low" | "middle" | "high", ToneCount>;
	top: MetricsTop;
};

function viewTotal(posts: readonly ChannelMetricVideo[]): PostTotal {
	const total = added(posts, "views");
	return {
		value: total?.value ?? (posts.length ? undefined : 0),
		posts: total?.posts ?? 0,
		of: posts.length,
	};
}

function topMedian(
	videos: readonly ReportVideo[],
	usual: UsualValues,
	metric: keyof UsualValues,
): TopMedian {
	const values = given(videos, metric);
	return {
		value: median(values),
		videos: values.length,
		usual: usual[metric]?.median,
	};
}

/** The posts of the chosen channels (absent is every channel), the first published first. */
export function answerPosts(
	answer: PublishingMetricsRead,
	channelId?: string,
): ChannelMetricVideo[] {
	const analysis = (channel: ChannelMetricsRead) =>
		answer.channel_analysis?.channels.find((c) => c.channelId === channel.id);
	return answer.channels
		.filter(
			(channel) =>
				// a withheld channel has no numbers to add (#336)
				!channel.withheld &&
				(channelId === undefined || channel.id === channelId),
		)
		.flatMap((channel) => channelMetricVideos(channel, analysis(channel)))
		.sort(
			(a, b) =>
				Date.parse(a.publishedAt) - Date.parse(b.publishedAt) ||
				a.id.localeCompare(b.id),
		);
}

/**
 * The posts that are one video with the post `id` over all channels and all time, itself among them. A post that is not
 * counted (private, unlisted) is in no video; an id that is not in the answer has none.
 */
export function videoOfPost(
	answer: PublishingMetricsRead,
	id: string,
): ChannelMetricVideo[] {
	const every = answerPosts(answer);
	const post = every.find((p) => p.id === id);
	if (!post) return [];
	if (!isCounted(post)) return [post];
	return (
		grouped(every.filter(isCounted), answer.video_groups).find((video) =>
			video.some((p) => p.id === id),
		) ?? [post]
	);
}

/** Everything the 지표 numbers say about one channel or all of them over one period. */
export function metricsReport(
	answer: PublishingMetricsRead,
	{ now, days, channelId }: MetricsQuery,
): MetricsReport {
	const cutoff = days === undefined ? 0 : now - days * DAY_MS;
	const chosen = answer.channels.filter(
		(channel) =>
			!channel.withheld &&
			(channelId === undefined || channel.id === channelId),
	);
	const analysis = (channel: ChannelMetricsRead) =>
		answer.channel_analysis?.channels.find((c) => c.channelId === channel.id);
	const every = answerPosts(answer, channelId);
	const counted = every.filter(isCounted);
	const ranged = counted.filter((post) => inPeriod(post, cutoff));

	const groups = answer.video_groups;
	const usualVideos = videosOf(counted, groups).filter((video) =>
		settled(video, now),
	);
	const usual = usualOf(usualVideos);
	const videos = videosOf(ranged, groups).map((video) =>
		judged(video, usual, now),
	);

	const toneCount = (tone: VideoTone) =>
		videos.filter((video) => video.tone === tone).length;
	const counts = {
		low: toneCount("low"),
		middle: toneCount("middle"),
		high: toneCount("high"),
	};
	const judgedVideos = counts.low + counts.middle + counts.high;
	const share = (count: number): ToneCount => ({
		videos: count,
		share: judgedVideos ? count / judgedVideos : undefined,
	});

	const old = videos.filter((video) => settled(video, now));
	const only = channelId === undefined ? undefined : chosen[0];
	const current =
		only && followerReadings(analysis(only)?.stats ?? []).at(-1)?.followers;
	// where no post was ever read, a period's sum is unknown rather than 0
	const views = (posts: readonly ChannelMetricVideo[]): PostTotal =>
		counted.length ? viewTotal(posts) : { value: undefined, posts: 0, of: 0 };
	const top: MetricsTop = {
		videos: videos.length,
		posts: ranged.length,
		unknown: ranged.filter((post) => post.visibility === "unknown").length,
		views: views(ranged),
		...(days === undefined
			? {}
			: {
					before: views(
						counted.filter(
							(post) =>
								!inPeriod(post, cutoff) &&
								inPeriod(post, cutoff - days * DAY_MS),
						),
					),
				}),
		medianViews: topMedian(old, usual, "views"),
		cadence: postingCadence(counted, videos, { cutoff, now }),
		followers: {
			...followerGrowth(
				chosen.map((channel) => ({
					stats: analysis(channel)?.stats ?? [],
					videos: videos.flatMap((video) =>
						video.posts.some((post) => post.channelId === channel.id)
							? [video.key]
							: [],
					),
				})),
				cutoff,
			),
			...(current === undefined ? {} : { current }),
		},
		...(only?.platform === "instagram"
			? { skipRate: topMedian(old, usual, "skipRate") }
			: {}),
		...(only?.platform === "youtube"
			? { retentionPercent: topMedian(old, usual, "retentionPercent") }
			: {}),
		...(only ? { shareRate: topMedian(old, usual, "shareRate") } : {}),
	};

	return {
		videos,
		uncounted: every
			.filter((post) => !isCounted(post) && inPeriod(post, cutoff))
			.flatMap((post) => videosOf([post], undefined)),
		usual,
		usualVideos,
		tones: {
			low: share(counts.low),
			middle: share(counts.middle),
			high: share(counts.high),
		},
		top,
	};
}

/**
 * The six numbers above the 「시청 유지」 view: a median of the period's videos that are a day old, beside 평소, both of the
 * videos the view holds (`inWatchView`).
 */
export type WatchTop = Record<
	| "medianViews"
	| "earlySkipPercent"
	| "leftAt10"
	| "leftAtEndPercent"
	| "retentionPercent"
	| "avgWatchSeconds",
	TopMedian
>;

/**
 * The 「시청 유지」 numbers of one report. It builds the curves of every video it covers, so it is asked for the channel on
 * screen only and is no part of `metricsReport`. `now` is the one the report was asked with.
 */
export function watchTop(report: MetricsReport, now: number): WatchTop {
	const old = report.videos.filter(
		(video) => inWatchView(video) && settled(video, now),
	);
	const usualVideos = report.usualVideos.filter(inWatchView);
	const usual = usualOf(usualVideos);
	const of = (metric: keyof UsualValues) => topMedian(old, usual, metric);
	const early = curvePool(old).flatMap(
		(curve) => leftAt(curve, EARLY_LEFT_SECOND) ?? [],
	);
	return {
		medianViews: of("views"),
		earlySkipPercent: of("earlySkipPercent"),
		leftAt10: {
			value: median(early),
			videos: early.length,
			usual: usualLeftAt(curvePool(usualVideos), EARLY_LEFT_SECOND),
		},
		leftAtEndPercent: of("leftAtEndPercent"),
		retentionPercent: of("retentionPercent"),
		avgWatchSeconds: of("avgWatchSeconds"),
	};
}
