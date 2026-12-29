// The video picked on 지표 (#2658) and what its card says. The pick is one of the video's posts, so a change of period or
// a read of new numbers finds the same video again, also when it was joined with another or taken apart. Every number and
// judgement is the report's; a number is written as the table writes it. Pure.
import type {
	ChannelMetricVideo,
	PublishingMetricsRead,
} from "@fishcut/core/publishing/metrics-read";
import {
	type JudgedMetric,
	metricsReport,
	postReading,
	type UsualValues,
	videoOfPost,
} from "@fishcut/core/publishing/metrics-report";
import { count, percent, seconds, shareOf } from "./numbers.ts";
import { cellNote, cellText, type TableRow, tableRows } from "./table.ts";

/** The report of every channel and of each, over one `now`, so the channel buttons and the numbers agree. */
export function metricsReports(
	answer: PublishingMetricsRead,
	days: number | undefined,
) {
	const now = Date.now();
	const report = (channelId?: string) =>
		metricsReport(answer, { now, days, channelId });
	return {
		now,
		every: report(),
		of: new Map(answer.channels.map((c) => [c.id, report(c.id)])),
	};
}
export type MetricsReports = ReturnType<typeof metricsReports>;

/** What the chosen channel shows: its report and the rows of its videos and uncounted posts. */
export function shownRows(
	answer: PublishingMetricsRead,
	reports: MetricsReports,
	channelId: string | undefined,
) {
	const selected = answer.channels.find((c) => c.id === channelId);
	const report = (selected && reports.of.get(selected.id)) || reports.every;
	return {
		selected,
		report,
		rows: tableRows(report.videos, report.uncounted),
	};
}

export type PickedVideo = {
	/** Its row in the chosen channel and period. */
	row: TableRow;
	/** All of its posts over every channel and all time, the first published first. */
	posts: readonly ChannelMetricVideo[];
};

/** The video of the post `postId` among the rows on screen; undefined when none of them is it. */
export function pickedIn(
	answer: PublishingMetricsRead,
	rows: readonly TableRow[],
	postId: string,
): PickedVideo | undefined {
	const posts = videoOfPost(answer, postId);
	const ids = new Set(posts.map((post) => post.id));
	const row = rows.find((r) => r.video.posts.some((post) => ids.has(post.id)));
	return row && { row, posts };
}

type CardNumber = JudgedMetric | "avgWatchSeconds";

const CARD_NUMBERS: readonly (readonly [
	CardNumber,
	string,
	(value: number) => string,
])[] = [
	["views", "조회", count],
	["skipRate", "처음 3초 건너뜀", percent],
	["earlySkipPercent", "초반 넘김", percent],
	["retentionPercent", "시청 유지율", percent],
	["leftAtEndPercent", "끝까지 남음", percent],
	["shareRate", "공유 비율", shareOf],
	["avgWatchSeconds", "평균 시청", seconds],
];

/** The card's lines of numbers: the ones both the video and 평소 have. */
export const cardNumbers = (row: TableRow, usual: UsualValues) =>
	CARD_NUMBERS.flatMap(([id, label, show]) => {
		const its = usual[id]?.median;
		if (row.video.values[id] === undefined || its === undefined) return [];
		return [
			{
				id,
				label,
				mine: cellText(id, row),
				note: cellNote(id, row),
				usual: show(its),
				weak: !!row.judged?.weak.includes(id as JudgedMetric),
			},
		];
	});

/**
 * The posts as the card lists them: one whose views were not read after those that have them. A channel that has the
 * video several times numbers its posts in the order they went up.
 */
export function postLines(posts: readonly ChannelMetricVideo[]) {
	const most = Math.max(
		1,
		...posts.map((post) => postReading(post, "views") ?? 0),
	);
	return posts
		.map((post) => {
			const views = postReading(post, "views");
			const own = posts.filter((other) => other.channelId === post.channelId);
			return {
				post,
				views,
				/** Of the most viewed post, for the bar. */
				part: views === undefined ? 0 : views / most,
				edition: own.length > 1 ? own.indexOf(post) + 1 : undefined,
			};
		})
		.sort(
			(a, b) => Number(a.views === undefined) - Number(b.views === undefined),
		);
}

/**
 * Which post's project the card's two buttons work on: the newest one whose folder is there. `any`: the video has a
 * project at all, without which it has no buttons.
 */
export function projectPost(posts: readonly ChannelMetricVideo[]) {
	const made = posts.filter((post) => post.project);
	const there = made.filter((post) => !post.project?.missing);
	return {
		any: made.length > 0,
		post: there.sort(
			(a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt),
		)[0],
	};
}
