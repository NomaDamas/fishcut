// The words of the small numbers at the top of 지표: each with its value, the line under it and what hovering says. Pure.

import type {
	MetricsTop,
	PostTotal,
	TopMedian,
	WatchTop,
} from "@fishcut/core/publishing/metrics-report";
import {
	count,
	dateLabel,
	followerWord,
	percent,
	seconds,
	shareOf,
	signed,
	UNREAD,
	wholePercent,
} from "./numbers.ts";

type Platform = "youtube" | "instagram" | "tiktok";

export type Fact = {
	id: string;
	label: string;
	value: string;
	note: string;
	hint: string;
};

export const partial = ({ posts, of }: PostTotal) =>
	posts < of
		? `게시물 ${count(of)}개 가운데 조회를 읽은 ${count(posts)}개를 더한 값`
		: undefined;

const some = ({ videos }: TopMedian, of: number) =>
	videos < of
		? ` 영상 ${count(of)}편 가운데 ${count(videos)}편의 값입니다.`
		: "";

const middleFact = (
	id: string,
	label: string,
	median: TopMedian,
	write: (value: number) => string,
	of: number,
	hint: string,
	better = "",
): Fact => ({
	id,
	label,
	value: median.value === undefined ? UNREAD : write(median.value),
	note: [
		median.usual === undefined ? "평소 없음" : `평소 ${write(median.usual)}`,
		better,
	]
		.filter(Boolean)
		.join(", "),
	hint: `${hint}${some(median, of)}`,
});

function followerFact(top: MetricsTop, platform: Platform | undefined): Fact {
	const { gain, channels, of, perVideo, since, current } = top.followers;
	const rest =
		gain === undefined
			? ["읽음이 둘 이상 있어야 셉니다"]
			: [
					perVideo === undefined ? "" : `영상 1편당 ${signed(perVideo, 1)}`,
					since
						? `${since.partly ? "일부는 " : ""}${[
								...new Set([dateLabel(since.first), dateLabel(since.last)]),
							].join("~")}부터`
						: "",
					channels < of ? `채널 ${of}개 중 ${channels}개 기준` : "",
				];
	// a chosen channel says first how many it has now
	const notes = [
		current === undefined ? "" : `지금 ${count(current)}명`,
		...rest,
	];
	return {
		id: "follower-gain",
		label: `${platform ? followerWord(platform) : "팔로워"} 순증`,
		value: gain === undefined ? UNREAD : signed(gain),
		note: notes.filter(Boolean).join(", "),
		hint: "채널마다 기간이 시작할 때의 읽음(없으면 기간 안의 첫 읽음)과 가장 새 읽음의 차를 더한 값입니다.",
	};
}

const MEDIAN_VIEWS =
	"영상의 조회수를 줄 세웠을 때 가운데 값입니다. 올린 지 24시간이 안 된 영상은 뺍니다.";
const RETENTION = "영상 길이 가운데 평균으로 본 비율의 중간값입니다.";
/** Over all time the median of the period is 평소 itself. */
const ITSELF = "이 값이 평소입니다";
const BETTER_LOW = "낮을수록 좋음";

/** The six numbers of the 시청 유지 shape (#2865), in their order; `videos` is how many of the period's it is about. */
export function watchFacts(
	top: WatchTop,
	days: number | undefined,
	videos: number,
): Fact[] {
	const fact = (
		id: string,
		label: string,
		median: TopMedian,
		write: (value: number) => string,
		hint: string,
		better = "",
	): Fact => {
		const made = middleFact(id, label, median, write, videos, hint, better);
		return days === undefined && median.usual !== undefined
			? { ...made, note: [ITSELF, better].filter(Boolean).join(", ") }
			: made;
	};
	return [
		fact("median-views", "조회 중간값", top.medianViews, count, MEDIAN_VIEWS),
		fact(
			"early-skip",
			"초반 넘김",
			top.earlySkipPercent,
			percent,
			"처음 몇 초 안에 넘긴 비율의 중간값입니다.",
			BETTER_LOW,
		),
		fact(
			"left-at-10",
			"10초에 남음",
			top.leftAt10,
			wholePercent,
			"10초에 아직 보고 있는 비율의 중간값입니다.",
		),
		fact(
			"left-at-end",
			"끝까지 남음",
			top.leftAtEndPercent,
			wholePercent,
			"마지막까지 남은 비율의 중간값입니다.",
		),
		fact("retention", "시청 유지율", top.retentionPercent, percent, RETENTION),
		fact(
			"avg-watch",
			"평균 시청",
			top.avgWatchSeconds,
			seconds,
			"한 번 볼 때 평균으로 본 시간의 중간값입니다.",
		),
	];
}

/** The small numbers beside the views, in their order. */
export function topFacts(
	top: MetricsTop,
	days: number | undefined,
	platform: Platform | undefined,
): Fact[] {
	const { medianViews, cadence, skipRate, retentionPercent, shareRate } = top;
	const whole = (value: number) => count(value);
	const views = middleFact(
		"median-views",
		"조회 중간값",
		medianViews,
		whole,
		top.videos,
		MEDIAN_VIEWS,
	);
	if (days === undefined && medianViews.usual !== undefined)
		views.note = ITSELF;
	const list: Fact[] = [
		views,
		{
			id: "posts-per-week",
			label: "주당 게시",
			value:
				cadence.perWeek === undefined
					? UNREAD
					: `${cadence.perWeek.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}편`,
			note:
				cadence.lastDaysAgo === undefined
					? "게시 없음"
					: cadence.lastDaysAgo === 0
						? "마지막 게시 오늘"
						: `마지막 게시 ${count(cadence.lastDaysAgo)}일 전`,
			hint: "고른 기간의 영상 수를 기간의 주 수로 나눈 값입니다. 마지막 게시는 기간과 상관없이 가장 새 영상입니다.",
		},
		followerFact(top, platform),
	];
	if (skipRate)
		list.push(
			middleFact(
				"retention",
				"처음 3초 건너뜀",
				skipRate,
				percent,
				top.videos,
				"처음 3초 안에 넘긴 비율의 중간값입니다.",
				BETTER_LOW,
			),
		);
	if (retentionPercent)
		list.push(
			middleFact(
				"retention",
				"시청 유지율",
				retentionPercent,
				percent,
				top.videos,
				RETENTION,
			),
		);
	if (shareRate)
		list.push(
			middleFact(
				"share-rate",
				"공유 비율",
				shareRate,
				shareOf,
				top.videos,
				platform === "instagram"
					? "공유 수를 도달로 나눈 값의 중간값입니다."
					: "공유 수를 조회수로 나눈 값의 중간값입니다.",
			),
		);
	return list;
}
