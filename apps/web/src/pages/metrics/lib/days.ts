// The videos by the local day their posts went up, for the 날짜별 graph and the 캘린더. Pure; a day is the device's own
// (`YYYY-MM-DD`), so a post at 23:30 is on that day wherever the page is read.

import {
	postReading,
	type ReportVideo,
	type VideoTone,
} from "@fishcut/core/publishing/metrics-report";

export const dayKey = (at: string | number | Date): string => {
	const date = new Date(at);
	return [
		date.getFullYear(),
		String(date.getMonth() + 1).padStart(2, "0"),
		String(date.getDate()).padStart(2, "0"),
	].join("-");
};

/** Noon of a day key, so that a step of days never lands on the day before. */
export const dayDate = (key: string): Date => {
	const [year = 0, month = 1, day = 1] = key.split("-").map(Number);
	return new Date(year, month - 1, day, 12);
};
export const addDays = (key: string, by: number): string => {
	const date = dayDate(key);
	date.setDate(date.getDate() + by);
	return dayKey(date);
};

/** Every day from `first` to `last`, both in. */
export function daysFrom(first: string, last: string): string[] {
	const days: string[] = [];
	for (let day = first; day <= last; day = addDays(day, 1)) days.push(day);
	return days;
}

/** The tones a day's views are stacked in, from the top. `none` is a video there is no 평소 to judge by. */
export const DAY_TONES = ["new", "high", "middle", "none", "low"] as const;
export type DayTone = (typeof DAY_TONES)[number];
export const dayTone = (tone: VideoTone): DayTone =>
	tone === "no-usual" || tone === "unread" ? "none" : tone;

export type Day = {
	/** The videos with a post on this day, the most viewed here first, with the views of those posts. */
	videos: { video: ReportVideo; views: number | undefined }[];
	/** The views of the day's posts that were read; undefined when the day has posts and none was read. */
	views: number | undefined;
	byTone: Record<DayTone, number>;
};

/** What each day holds; a day without a post is not in the map. */
export function postDays(videos: readonly ReportVideo[]): Map<string, Day> {
	const days = new Map<string, Day>();
	for (const video of videos) {
		const own = new Map<string, number | undefined>();
		for (const post of video.posts) {
			const key = dayKey(post.publishedAt);
			const views = postReading(post, "views");
			const before = own.get(key);
			own.set(key, views === undefined ? before : (before ?? 0) + views);
		}
		for (const [key, views] of own) {
			const day = days.get(key) ?? {
				videos: [],
				views: undefined,
				byTone: { new: 0, high: 0, middle: 0, none: 0, low: 0 },
			};
			day.videos.push({ video, views });
			if (views !== undefined) {
				day.views = (day.views ?? 0) + views;
				day.byTone[dayTone(video.tone)] += views;
			}
			days.set(key, day);
		}
	}
	for (const day of days.values())
		day.videos.sort((a, b) => (b.views ?? -1) - (a.views ?? -1));
	return days;
}

/** Whole weeks, Sunday first, from the week of `first` to the week of `today`. */
export function weeksOf(first: string, today: string): string[][] {
	const start = addDays(first, -dayDate(first).getDay());
	const weeks: string[][] = [];
	for (let sunday = start; sunday <= today; sunday = addDays(sunday, 7))
		weeks.push(Array.from({ length: 7 }, (_, i) => addDays(sunday, i)));
	return weeks;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A day key's number since 1970-01-01, the same in every time zone. */
const epochDay = (key: string): number => {
	const [year = 0, month = 1, day = 1] = key.split("-").map(Number);
	return Math.round(Date.UTC(year, month - 1, day) / DAY_MS);
};

/** Up to this many days across, every bar has its date and its number. */
const SHORT_SPAN = 11;

/**
 * Which 날짜별 bars carry a date and which a number. A long span dates its Mondays (every other one past 39 days) and
 * numbers its five largest days; `also` is one that a narrow window leaves out.
 */
export function dayMarks(
	days: readonly { key: string; views: number | undefined }[],
): { date: boolean; value: "top" | "also" | undefined }[] {
	const ranked = days.flatMap((day) => day.views ?? []).sort((a, b) => b - a);
	const short = days.length <= SHORT_SPAN;
	return days.map(({ key, views }) => {
		const monday = dayDate(key).getDay() === 1;
		const date =
			short || (monday && (days.length < 40 || (epochDay(key) + 4) % 14 === 1));
		if (views === undefined || (!short && views < (ranked[4] ?? 0)))
			return { date, value: undefined };
		return { date, value: !short && views < (ranked[2] ?? 0) ? "also" : "top" };
	});
}
