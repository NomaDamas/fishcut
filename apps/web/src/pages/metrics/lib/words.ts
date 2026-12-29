// What a video is called and how it is told in one line, for the graph, the calendar and a phone's row.

import type {
	MetricsReport,
	ReportVideo,
	UnjudgedVideo,
	VideoTone,
} from "@fishcut/core/publishing/metrics-report";
import { dayClockText } from "@/shared/lib";
import { type Day, dayDate, dayKey } from "./days.ts";
import { count, dateLabel, times, UNREAD } from "./numbers.ts";

/** The three tones a video is judged as, and the buttons filter by. */
export type Tone = keyof MetricsReport["tones"];
export const TONE_WORD: Record<Tone, string> = {
	low: "낮음",
	middle: "평소 수준",
	high: "높음",
};

/** The tone as a button and its chip say it; `ofViews` where the graph is of another number (시청 유지). */
export const toneName = (tone: Tone, ofViews: boolean): string =>
	`${ofViews ? "조회 " : ""}${TONE_WORD[tone]}`;

/** A video's tone in words; nothing for one whose views or 평소 are unknown. */
export const toneWords = (tone: VideoTone): string | undefined => {
	if (tone === "new") return "올린 지 24시간이 안 됨";
	return tone === "unread" || tone === "no-usual" ? undefined : TONE_WORD[tone];
};

export const videoName = (video: UnjudgedVideo): string =>
	video.title || (video.posts[0]?.videoId ?? video.key);

export const viewWords = (views: number | undefined): string =>
	`조회 ${views === undefined ? UNREAD : count(views)}`;

const label = (video: ReportVideo, when: readonly string[]): string =>
	[
		videoName(video),
		...when,
		video.multiple === undefined
			? undefined
			: `평소의 ${times(video.multiple)}`,
		toneWords(video.tone),
	]
		.filter(Boolean)
		.join(", ");

export const videoLabel = (video: ReportVideo): string =>
	label(video, [
		dateLabel(video.publishedAt),
		viewWords(video.values.views?.value),
	]);

/**
 * A video's picture in the calendar's day `key`, where its posts have `views`. A video posted over several days says that
 * day, that day's views and its own, so the picture and the day's number do not read as one.
 */
export const tileLabel = (
	video: ReportVideo,
	key: string,
	views: number | undefined,
): string =>
	video.posts.every((post) => dayKey(post.publishedAt) === key)
		? videoLabel(video)
		: label(video, [
				dateLabel(dayDate(key).getTime()),
				`이날 ${viewWords(views)}`,
				`전체 ${viewWords(video.values.views?.value)}`,
			]);

/** Whether the period starts inside the day `key`, so that day holds only a part of its videos. */
export const startsOn = (key: string, since: number | undefined): boolean =>
	since !== undefined && dayKey(since) === key;

/** A day of the 날짜별 graph or the calendar. The day the period starts in says from when it counts. */
export const dayLabel = (
	key: string,
	day: Day | undefined,
	since?: number,
): string => {
	const date =
		since !== undefined && startsOn(key, since)
			? `${dayClockText(new Date(since).toISOString())}부터`
			: dateLabel(dayDate(key).getTime());
	if (!day) return `${date} 올린 영상 없음`;
	const views = day.views === undefined ? UNREAD : count(day.views);
	return `${date} 영상 ${count(day.videos.length)}편, 조회 ${views}`;
};
