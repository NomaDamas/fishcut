// The columns of the 지표 table (#2657): their order and words, which of them the videos on screen have, what a cell says
// and how a press on a head sorts. Pure; the drawing is `ui/VideoTable.tsx`, and a phone's lines use the same orders.

import type { MetricName } from "@fishcut/core/publishing/metrics-read";
import {
	type JudgedMetric,
	postReading,
	type ReportVideo,
	type UnjudgedVideo,
	type VideoMetric,
} from "@fishcut/core/publishing/metrics-report";
import { dayKey } from "./days.ts";
import {
	count,
	dateLabel,
	duration,
	NONE,
	percent,
	seconds,
	shareOf,
	times,
	UNREAD,
} from "./numbers.ts";
import { type Tone, videoName } from "./words.ts";

export type ColumnId =
	| "title"
	| "date"
	| "views"
	| "multiple"
	| "trail"
	| "curve"
	| Exclude<VideoMetric, "views">;

export type Column = {
	id: ColumnId;
	label: string;
	hint: string;
	/** A thin line before it: another kind of number starts. */
	group?: boolean;
};

export const COLUMNS: readonly Column[] = [
	{ id: "date", label: "게시일", hint: "처음 올린 날" },
	{ id: "views", label: "조회", hint: "올린 곳마다의 조회를 더한 값" },
	{ id: "multiple", label: "평소 대비", hint: "조회를 평소 조회로 나눈 값" },
	{ id: "trail", label: "추이", hint: "조회가 쌓인 모양" },
	{
		id: "skipRate",
		label: "3초 건너뜀",
		hint: "처음 3초 안에 넘긴 비율. 낮을수록 좋습니다",
		group: true,
	},
	{
		id: "earlySkipPercent",
		label: "초반 넘김",
		hint: "처음 몇 초 안에 넘긴 비율. 낮을수록 좋습니다",
	},
	{
		id: "retentionPercent",
		label: "시청 유지율",
		hint: "영상 길이 가운데 평균으로 본 비율",
	},
	{
		id: "leftAtEndPercent",
		label: "끝까지",
		hint: "마지막까지 남은 비율",
	},
	{ id: "completionPercent", label: "완주율", hint: "끝까지 본 비율" },
	{
		id: "avgWatchSeconds",
		label: "평균 시청",
		hint: "한 번 볼 때 평균으로 본 시간",
	},
	{
		id: "watchTotalSeconds",
		label: "시청 시간",
		hint: "본 시간을 모두 더한 값",
	},
	{
		id: "shareRate",
		label: "공유 비율",
		hint: "공유를 도달(Instagram)이나 조회로 나눈 값",
		group: true,
	},
	{ id: "shares", label: "공유", hint: "" },
	{ id: "likes", label: "좋아요", hint: "" },
	{ id: "comments", label: "댓글", hint: "" },
	{ id: "saves", label: "저장", hint: "" },
	{ id: "reposts", label: "리포스트", hint: "" },
	{
		id: "totalInteractions",
		label: "반응 합계",
		hint: "좋아요, 댓글, 공유, 저장, 리포스트를 서비스가 더한 값",
	},
	{ id: "reach", label: "도달", hint: "한 번이라도 본 계정 수", group: true },
	{ id: "engagedViews", label: "참여 조회수", hint: "넘기지 않고 본 조회" },
	{
		id: "follows",
		label: "늘어난 팔로워",
		hint: "이 게시물에서 팔로우한 수",
		group: true,
	},
	{
		id: "subscribersGained",
		label: "늘어난 구독자",
		hint: "이 영상에서 구독한 수",
	},
	{
		id: "subscribersLost",
		label: "줄어든 구독자",
		hint: "이 영상에서 구독을 끊은 수",
	},
	{
		id: "profileVisits",
		label: "프로필 방문",
		hint: "이 게시물에서 프로필로 간 수",
	},
];
/** The columns of the 시청 유지 shape (#2865), in its order: the watch numbers beside each video's small curve. */
export const WATCH_COLUMNS: readonly Column[] = (
	[
		"date",
		"views",
		"multiple",
		"curve",
		"earlySkipPercent",
		"retentionPercent",
		"leftAtEndPercent",
		"avgWatchSeconds",
	] as const
).flatMap((id) =>
	id === "curve"
		? {
				id,
				label: "시청 유지",
				hint: "초마다 남은 비율. 회색 선이 평소입니다",
			}
		: (COLUMNS.find((column) => column.id === id) ?? []),
);
/** These stand whether or not a video on screen has them. */
const ALWAYS: ReadonlySet<ColumnId> = new Set(["date", "views", "multiple"]);

/** A row: a counted video with its judgement, or a post that is listed and not counted. */
export type TableRow = {
	key: string;
	video: UnjudgedVideo;
	judged?: ReportVideo;
};
export const tableRows = (
	videos: readonly ReportVideo[],
	uncounted: readonly UnjudgedVideo[],
): TableRow[] => [
	...videos.map((video) => ({ key: video.key, video, judged: video })),
	...uncounted.map((video) => ({ key: video.key, video })),
];

/** Whether the tone buttons and the chosen day leave a video on screen. */
export const passes = (
	{ video, judged }: Pick<TableRow, "video" | "judged">,
	tone: Tone | undefined,
	day: string | undefined,
): boolean =>
	(tone === undefined || judged?.tone === tone) &&
	(day === undefined ||
		video.posts.some((post) => dayKey(post.publishedAt) === day));

/** The columns that are no number of the video. */
type Drawn = "title" | "date" | "multiple" | "trail" | "curve";
const DRAWN: ReadonlySet<ColumnId> = new Set<Drawn>([
	"title",
	"date",
	"multiple",
	"trail",
	"curve",
]);
const isDrawn = (id: ColumnId): id is Drawn => DRAWN.has(id);

/** The number of one post behind a column: what says which services give it. */
const readingOf = (id: Exclude<ColumnId, Drawn>): MetricName =>
	id === "shareRate"
		? "shares"
		: id === "earlySkipPercent"
			? "reportedViews"
			: id === "leftAtEndPercent"
				? "retentionPercent"
				: id;

export type Platform = UnjudgedVideo["posts"][number]["platform"];
/** The services that gave a column's number to one of the rows. */
export function columnServices(
	id: ColumnId,
	rows: readonly TableRow[],
): Platform[] {
	if (isDrawn(id)) return [];
	const metric = readingOf(id);
	return [
		...new Set(
			rows.flatMap((row) =>
				row.video.posts.flatMap((post) =>
					postReading(post, metric) === undefined ? [] : [post.platform],
				),
			),
		),
	];
}

/** The number a column sorts and writes; a title is text, a row without the value has none. */
export function columnValue(
	id: ColumnId,
	{ video, judged }: TableRow,
): number | string | undefined {
	// what the row calls it: a video with no title stands by its post's id
	if (id === "title") return videoName(video);
	if (id === "date") return Date.parse(video.publishedAt);
	if (id === "multiple") return judged?.multiple;
	if (id === "trail")
		return video.trail.length > 1 ? video.trail.length : undefined;
	// a curve is seen and not sorted by
	if (id === "curve") return undefined;
	return video.values[id]?.value;
}

export const shownColumns = (rows: readonly TableRow[]): Column[] =>
	COLUMNS.filter(
		({ id }) =>
			ALWAYS.has(id) || rows.some((row) => columnValue(id, row) !== undefined),
	);

const PERCENTS: ReadonlySet<ColumnId> = new Set([
	"skipRate",
	"earlySkipPercent",
	"retentionPercent",
	"leftAtEndPercent",
	"completionPercent",
]);

/** What a cell says. */
export function cellText(
	id: Exclude<ColumnId, "trail" | "curve">,
	row: TableRow,
): string {
	const value = columnValue(id, row);
	if (typeof value === "string") return value;
	if (value === undefined) return id === "views" ? UNREAD : NONE;
	if (id === "date") return dateLabel(value);
	if (id === "multiple") return times(value);
	if (PERCENTS.has(id)) return percent(value);
	if (id === "shareRate") return shareOf(value);
	if (id === "avgWatchSeconds") return seconds(value);
	if (id === "watchTotalSeconds") return duration(value);
	return count(value);
}

/** These are sums over a video's posts; another number of several posts is one value weighed out of them. */
const ADDED: ReadonlySet<ColumnId> = new Set([
	"views",
	"likes",
	"comments",
	"shares",
	"saves",
	"reposts",
	"totalInteractions",
	"reach",
	"engagedViews",
	"follows",
	"subscribersGained",
	"subscribersLost",
	"profileVisits",
	"watchTotalSeconds",
]);

/** What a cell says when only some of the video's posts are in it. */
export function cellNote(id: ColumnId, { video }: TableRow): string {
	if (isDrawn(id)) return "";
	const given = video.values[id]?.posts;
	if (given === undefined || given >= video.posts.length) return "";
	return `게시물 ${video.posts.length}개 가운데 이 숫자를 주는 ${given}개${ADDED.has(id) ? "를 더한" : "의"} 값`;
}

/** Whether a cell is coloured: its number is bad (the views' colour stands on 평소 대비). */
export function cellWeak(id: ColumnId, { judged }: TableRow): boolean {
	if (id === "views") return false;
	const metric = id === "multiple" ? "views" : id;
	return !!judged?.weak.includes(metric as JudgedMetric);
}

export type Sort = { column: ColumnId; ascending: boolean };
export const FIRST_SORT: Sort = { column: "date", ascending: false };
/** A press on a head: numbers and dates from the largest, names from ㄱ; the next press reverses. */
export const nextSort = (sort: Sort, column: ColumnId): Sort => ({
	column,
	ascending: sort.column === column ? !sort.ascending : column === "title",
});

/** A row without the value is last either way. */
export function sortRows(
	rows: readonly TableRow[],
	{ column, ascending }: Sort,
): TableRow[] {
	return [...rows].sort((left, right) => {
		const a = columnValue(column, left);
		const b = columnValue(column, right);
		if (a === undefined || b === undefined)
			return Number(a === undefined) - Number(b === undefined);
		const order =
			typeof a === "string" || typeof b === "string"
				? String(a).localeCompare(String(b), "ko-KR")
				: a - b;
		return ascending ? order : -order;
	});
}
