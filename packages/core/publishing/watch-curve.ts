// The 시청 유지율 곡선 as numbers (#2865): which curve a video has, the percent left at a second, 평소 at that second and the
// places where more left than usual. The stored points say how far into the video they are (`elapsed`); a curve can have
// fewer than a hundred of them, gaps between them, or stop before the end, so none is read by its place in the list.
// Pure: no clock, no file, no network. The web imports it, so it has no `node:` import.

import type { ChannelMetricVideo } from "./metrics-read.ts";
import { median, USUAL_MIN_VIDEOS } from "./usual.ts";

/** A curve is drawn for a post with at least this many views: below it a few people move the line far. */
export const CURVE_MIN_VIEWS = 100;
/** The longest Short, in seconds: a longer video is not a Short and is watched another way. */
export const CURVE_MAX_SECONDS = 180;
/** A curve tells 끝까지 남음 when its last point is at least this far into the video, the last hundredth YouTube reports. */
export const CURVE_END_ELAPSED = 0.99;
/** The second the 「시청 유지」 view reads 「10초에 남음」 at: past the hook, and before most Shorts end. */
export const EARLY_LEFT_SECOND = 10;
/** The seconds a loss is measured over: one is mostly noise at a few hundred views, and more hides which moment it was. */
export const DROP_SECONDS = 2;
/** A place has to lose this many points to be told: every second of a video loses some. */
export const DROP_MIN_LOST = 4;
/** And this many more than expected there, so that what every video loses is not told of one. */
export const DROP_MIN_EXCESS = 3;
/** The most places told of one video: a longer list stops pointing at anything. */
export const DROPS_MAX = 3;
/** Two told places start at least this far apart, so that one fall is not told twice. */
export const DROPS_APART_SECONDS = 2;
/** A length this much short of a whole second still has the window that ends there. */
const LENGTH_SLACK_SECONDS = 0.01;
/** Rounding of a sum of fractions, not a difference between two values. */
const EPSILON = 1e-6;

export type CurvePoint = {
	/** The second of the video. */
	second: number;
	/** Percent left: 100 is everyone. Replays count, so it can be above 100. */
	left: number;
};

export type WatchCurve = {
	/** The post it is of (its `id`). */
	postId: string;
	/** The channel of that post: where a channel is chosen, 평소 is made of this channel's videos. */
	channelId: string;
	/** When it was read from the service. */
	readAt: string;
	/** The video's length. */
	seconds: number;
	/** In the video's order, at least one. */
	points: readonly CurvePoint[];
	/** Every post of the video, on a curve of a pool (`curvePool`), so that no video is set beside itself. */
	videoPostIds?: readonly string[];
};

/** Why a video has no curve. */
export type NoCurveReason =
	| "no_youtube_post"
	| "too_few_views"
	| "too_long"
	| "not_read";

export type VideoCurve = WatchCurve | { none: NoCurveReason };

/** Two seconds of a video where more left than expected. */
export type WatchDrop = {
	from: number;
	/** Two seconds later, or the video's end. */
	to: number;
	/** Points that left between them. */
	lost: number;
	/** Points expected to leave there. */
	usual: number;
};

type StoredCurve = ChannelMetricVideo["retention"][number];

/** The newest of the stored curves (oldest first) that has points: the report of a video too new to have one is empty. */
export function newestCurve<T extends { points: readonly unknown[] }>(
	curves: readonly T[],
): T | undefined {
	return curves.findLast((curve) => curve.points.length > 0);
}

/** The post's stored curve with the video's length, or why it cannot be drawn. */
function drawableOf(
	post: ChannelMetricVideo,
): { stored: StoredCurve; seconds: number } | NoCurveReason {
	const given = post.durationSeconds;
	const seconds =
		typeof given === "number" && Number.isFinite(given) && given > 0
			? given
			: undefined;
	if (seconds !== undefined && seconds > CURVE_MAX_SECONDS) return "too_long";
	const { views } = post.latestValues;
	if (views !== undefined && views < CURVE_MIN_VIEWS) return "too_few_views";
	const stored = newestCurve(post.retention);
	return seconds === undefined || views === undefined || !stored
		? "not_read"
		: { stored, seconds };
}

/**
 * The post whose curve stands for the video these posts are: its most viewed YouTube post that can be drawn. With none,
 * why the most viewed YouTube post cannot.
 */
function curvePostOf(
	posts: readonly ChannelMetricVideo[],
):
	| { post: ChannelMetricVideo; stored: StoredCurve; seconds: number }
	| { none: NoCurveReason } {
	const youtube = posts
		.filter((post) => post.platform === "youtube")
		.sort(
			(a, b) => (b.latestValues.views ?? -1) - (a.latestValues.views ?? -1),
		);
	let none: NoCurveReason | undefined;
	for (const post of youtube) {
		const read = drawableOf(post);
		if (typeof read === "string") {
			none ??= read;
			continue;
		}
		return { post, ...read };
	}
	return { none: none ?? "no_youtube_post" };
}

/** The curve of the video these posts are, or why it has none. */
export function watchCurveOf(posts: readonly ChannelMetricVideo[]): VideoCurve {
	const found = curvePostOf(posts);
	if ("none" in found) return found;
	const { post, stored, seconds } = found;
	return {
		postId: post.id,
		channelId: post.channelId,
		readAt: stored.fetchedAt,
		seconds,
		points: [...stored.points]
			.sort((a, b) => a.elapsed - b.elapsed)
			.map((p) => ({ second: p.elapsed * seconds, left: p.ratio * 100 })),
	};
}

/**
 * The curve of a video of which a list shows some posts (the chosen channel's, the period's): one of those, so that the
 * video's line in a graph and its card are of one post. `all`, every post of the video, is asked only where none of the
 * shown ones is on YouTube; a shown YouTube post that cannot be drawn says why, and no other stands in for it.
 */
export function curveOfVideo(
	shown: readonly ChannelMetricVideo[],
	all: readonly ChannelMetricVideo[],
): VideoCurve {
	const curve = watchCurveOf(shown);
	return "none" in curve && curve.none === "no_youtube_post"
		? watchCurveOf(all)
		: curve;
}

/**
 * Whether a video has a place in 「시청 유지」, its six numbers, graph and table alike: only YouTube says what was left at
 * each second.
 */
export const inWatchView = (video: {
	posts: readonly Pick<ChannelMetricVideo, "platform">[];
}) => video.posts.some((post) => post.platform === "youtube");

const reachesEnd = (elapsed: number) => elapsed >= CURVE_END_ELAPSED - EPSILON;

/**
 * 끝까지 남음 of the video these posts are, from the last point of its curve alone: the report asks it of every video of
 * every channel on each read, where the whole curve would be built for one number.
 */
export function leftAtEndOf(
	posts: readonly ChannelMetricVideo[],
): number | undefined {
	const found = curvePostOf(posts);
	if ("none" in found) return undefined;
	const last = found.stored.points.reduce((a, b) =>
		b.elapsed > a.elapsed ? b : a,
	);
	return reachesEnd(last.elapsed) ? last.ratio * 100 : undefined;
}

/** The curves of the videos 평소 is made of (`MetricsReport.usualVideos`): one a video, of those that have one. */
export function curvePool(
	videos: readonly { posts: readonly ChannelMetricVideo[] }[],
): WatchCurve[] {
	return videos.flatMap((video) => {
		const curve = watchCurveOf(video.posts);
		return "none" in curve
			? []
			: [{ ...curve, videoPostIds: video.posts.map((post) => post.id) }];
	});
}

/** The pool's curves of other videos than `curve`'s: what is expected of a place is what other videos lose there. */
export const otherVideos = (curve: WatchCurve, pool: readonly WatchCurve[]) =>
	pool.filter(
		(other) =>
			other.postId !== curve.postId &&
			!other.videoPostIds?.includes(curve.postId),
	);

/** Percent left at a second: on the line between the points around it, the first before them; none past the last. */
export function leftAt(curve: WatchCurve, second: number): number | undefined {
	const at = curve.points.findIndex((p) => p.second >= second - EPSILON);
	const next = curve.points[at];
	if (!next) return undefined;
	const before = curve.points[at - 1];
	if (!before) return next.left;
	const along = (second - before.second) / (next.second - before.second);
	return before.left + (next.left - before.left) * along;
}

/** 끝까지 남음: the last value of a curve that reaches the end. */
export function leftAtEnd(curve: WatchCurve): number | undefined {
	const last = curve.points.at(-1);
	return last && reachesEnd(last.second / curve.seconds)
		? last.left
		: undefined;
}

const usualOf = (values: readonly number[]) =>
	values.length >= USUAL_MIN_VIDEOS ? median(values) : undefined;

/** 평소 at a second: the median over the pool's curves that reach it, while at least four do. */
export function usualLeftAt(
	pool: readonly WatchCurve[],
	second: number,
): number | undefined {
	return usualOf(pool.flatMap((curve) => leftAt(curve, second) ?? []));
}

/** The 평소 line from second 0, one point every `every` seconds for as long as enough curves reach. */
export function usualLine(
	pool: readonly WatchCurve[],
	every = 0.5,
): CurvePoint[] {
	const line: CurvePoint[] = [];
	for (let i = 0; i * every <= CURVE_MAX_SECONDS; i++) {
		const second = i * every;
		const left = usualLeftAt(pool, second);
		// a curve that reaches a second reaches all before it, so no later second has more
		if (left === undefined) break;
		line.push({ second, left });
	}
	return line;
}

function lostBetween(
	curve: WatchCurve,
	from: number,
	to: number,
): number | undefined {
	const before = leftAt(curve, from);
	const after = leftAt(curve, to);
	return before === undefined || after === undefined
		? undefined
		: before - after;
}

/** What the pool's videos usually lose in their own last two seconds, at whatever second those are. */
function usualEndingLoss(pool: readonly WatchCurve[]): number | undefined {
	return usualOf(
		pool.flatMap((curve) => {
			const end = leftAtEnd(curve);
			const before = leftAt(curve, Math.max(0, curve.seconds - DROP_SECONDS));
			return end === undefined || before === undefined ? [] : [before - end];
		}),
	);
}

/**
 * The two-second windows of a video with what it lost in each and what is expected there, where anything is. Expected is
 * what the other videos of the pool lose over the same seconds; where the window ends in the video's last second it is at
 * least what they lose as their own videos end, because people leave at an end wherever it is.
 */
function comparedWindows(curve: WatchCurve, pool: readonly WatchCurve[]) {
	const others = otherVideos(curve, pool);
	const ending = usualEndingLoss(others);
	const windows: {
		from: number;
		to: number;
		lost: number;
		usual: number | undefined;
	}[] = [];
	for (
		let from = 0;
		from + DROP_SECONDS <= curve.seconds + LENGTH_SLACK_SECONDS;
		from++
	) {
		const to = Math.min(from + DROP_SECONDS, curve.seconds);
		const lost = lostBetween(curve, from, to);
		if (lost === undefined) continue;
		const same = usualOf(
			others.flatMap(
				(other) => lostBetween(other, from, from + DROP_SECONDS) ?? [],
			),
		);
		const usual = [same, to >= curve.seconds - 1 ? ending : undefined]
			.filter((value) => value !== undefined)
			.reduce<number | undefined>(
				(most, value) => Math.max(most ?? value, value),
				undefined,
			);
		windows.push({ from, to, lost, usual });
	}
	return windows;
}

/**
 * The places of a video where more left in two seconds than expected (`comparedWindows`), the largest excess first to be
 * kept and told in the video's order. A place with nothing expected is not judged.
 */
export function biggestDrops(
	curve: WatchCurve,
	pool: readonly WatchCurve[],
): WatchDrop[] {
	const places = comparedWindows(curve, pool).flatMap(
		({ from, to, lost, usual }): WatchDrop[] =>
			usual !== undefined &&
			lost >= DROP_MIN_LOST - EPSILON &&
			lost - usual >= DROP_MIN_EXCESS - EPSILON
				? [{ from, to, lost, usual }]
				: [],
	);
	const excess = (d: WatchDrop) => Math.round((d.lost - d.usual) / EPSILON);
	const told: WatchDrop[] = [];
	for (const place of places.sort(
		(a, b) => excess(b) - excess(a) || a.from - b.from,
	)) {
		if (told.length === DROPS_MAX) break;
		if (told.every((t) => Math.abs(t.from - place.from) >= DROPS_APART_SECONDS))
			told.push(place);
	}
	return told.sort((a, b) => a.from - b.from);
}

/**
 * How far `biggestDrops` could compare a video, where that is short of its end: the second up to which something was
 * expected at every place, for want of four other videos that reach further. Undefined where every place was compared, so
 * that no place told there means none.
 */
export function usualReachesSecond(
	curve: WatchCurve,
	pool: readonly WatchCurve[],
): number | undefined {
	const windows = comparedWindows(curve, pool);
	const first = windows.findIndex((window) => window.usual === undefined);
	return first < 0 ? undefined : (windows[first - 1]?.to ?? 0);
}
