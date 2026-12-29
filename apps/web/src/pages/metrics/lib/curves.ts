// Which curves the 시청 유지 shape and the picked video's card draw (#2865), each made once a report: building every curve and
// the 평소 line is the slow part, and both the shape and the card ask. Every value is watch-curve.ts's.
import type { ChannelMetricVideo } from "@fishcut/core/publishing/metrics-read";
import type {
	MetricsReport,
	ReportVideo,
} from "@fishcut/core/publishing/metrics-report";
import {
	biggestDrops,
	type CurvePoint,
	curveOfVideo,
	curvePool,
	inWatchView,
	type NoCurveReason,
	usualLine,
	type WatchCurve,
	type WatchDrop,
	watchCurveOf,
} from "@fishcut/core/publishing/watch-curve";
import { type MetricsReports, type PickedVideo, postLines } from "./picked.ts";
import { secondsAcross } from "./watch.ts";
import type { Tone } from "./words.ts";

/** `make` once for each key, for as long as something holds the key. */
function once<K extends object, V>(make: (key: K) => V): (key: K) => V {
	const made = new WeakMap<K, { value: V }>();
	return (key) => {
		const held = made.get(key) ?? { value: make(key) };
		made.set(key, held);
		return held.value;
	};
}

export type UsualWatch = {
	/** The curves 평소 is made of. */
	pool: readonly WatchCurve[];
	/** The 평소 line; empty while too few curves reach the first second. */
	line: readonly CurvePoint[];
	/** The channels those curves are of. */
	channels: ReadonlySet<string>;
};

/** 평소 of a report's channel, or of every channel, over all time. */
export const usualWatch = once((report: MetricsReport): UsualWatch => {
	const pool = curvePool(report.usualVideos);
	return {
		pool,
		line: usualLine(pool),
		channels: new Set(pool.map((curve) => curve.channelId)),
	};
});

export type WatchView = {
	/** The counted videos of the period with a post on YouTube, the first published first. */
	videos: readonly ReportVideo[];
	/** Those of them that have a line. */
	drawn: readonly ReportVideo[];
	/** The curve of each row, by its key: the private and unlisted posts' too, for the table. */
	curves: ReadonlyMap<string, WatchCurve>;
	/** How many of `videos` have each tone. */
	tones: Record<Tone, { videos: number }>;
	/** The seconds across the graph. */
	across: number;
};

/** What the shape draws of a report; undefined when no video of it has a line. */
export const watchView = once(
	(report: MetricsReport): WatchView | undefined => {
		const videos = report.videos.filter(inWatchView);
		const curves = new Map(
			[...videos, ...report.uncounted].flatMap((video) => {
				const curve = watchCurveOf(video.posts);
				return "none" in curve ? [] : [[video.key, curve] as const];
			}),
		);
		const drawn = videos.filter((video) => curves.has(video.key));
		if (!drawn.length) return undefined;
		const count = (tone: Tone) => ({
			videos: videos.filter((video) => video.tone === tone).length,
		});
		return {
			videos,
			drawn,
			curves,
			tones: {
				low: count("low"),
				middle: count("middle"),
				high: count("high"),
			},
			across: secondsAcross(drawn.flatMap((v) => curves.get(v.key) ?? [])),
		};
	},
);

/** Why videos have no curve, the reason that ends soonest first. */
const REASONS = ["not_read", "too_few_views", "too_long"] as const;

/** Why the shape draws nothing of a report without a line: what most of its videos on YouTube say, or that it has none. */
export const noLineReason = once((report: MetricsReport): NoCurveReason => {
	const said = report.videos.filter(inWatchView).map((video) => {
		const curve = watchCurveOf(video.posts);
		return "none" in curve ? curve.none : undefined;
	});
	const count = (reason: NoCurveReason) =>
		said.filter((one) => one === reason).length;
	return said.length
		? REASONS.reduce((most, reason) =>
				count(reason) > count(most) ? reason : most,
			)
		: "no_youtube_post";
});

/** The picked video's curve beside 평소, as its card draws it. */
export type CardWatch = {
	curve: WatchCurve;
	/** The post it is of: the captions and the second in the editor are this post's too. */
	post: ChannelMetricVideo;
	/** Which 판 of its channel that post is, where the channel has several. */
	edition: number | undefined;
	/** The card's head does not name that post alone, so the block says which one it is. */
	named: boolean;
	usual: UsualWatch;
	usualWord: "전체 평소" | "채널 평소";
	drops: readonly WatchDrop[];
};

/** What the card says of a video's curve; undefined for a private or unlisted post, which is compared with nothing. */
export function cardWatch(
	reports: MetricsReports,
	/** The chosen channel; undefined is every channel. */
	channelId: string | undefined,
	{ row, posts }: PickedVideo,
): CardWatch | { none: NoCurveReason } | undefined {
	if (!row.judged) return undefined;
	const curve = curveOfVideo(row.video.posts, posts);
	if ("none" in curve) return curve;
	const line = [...postLines(row.video.posts), ...postLines(posts)].find(
		({ post }) => post.id === curve.postId,
	);
	if (!line) return { none: "not_read" };
	const usual = usualWatch(
		(channelId === undefined ? undefined : reports.of.get(curve.channelId)) ??
			reports.every,
	);
	return {
		curve,
		post: line.post,
		edition: line.edition,
		named:
			row.video.posts.length > 1 || row.video.posts[0]?.id !== line.post.id,
		usual,
		usualWord: channelId === undefined ? "전체 평소" : "채널 평소",
		drops: biggestDrops(curve, usual.pool),
	};
}
