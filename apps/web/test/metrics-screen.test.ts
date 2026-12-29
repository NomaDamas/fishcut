// What the 지표 screen works out itself to draw a report: how numbers are written, the scale of the 영상별 graph, the days
// of the 날짜별 graph and the calendar, and the table's columns and order. Pure; days are built from the device's own
// clock, so the results are the same in every time zone. The screen in a real window is metrics.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import {
	buildPublishingMetricsRead,
	type ChannelMetricVideo,
} from "@fishcut/core/publishing/metrics-read";
import type {
	MetricsTop,
	ReportVideo,
} from "@fishcut/core/publishing/metrics-report";
import {
	addDays,
	dayKey,
	dayMarks,
	daysFrom,
	postDays,
	weeksOf,
} from "../src/pages/metrics/lib/days.ts";
import {
	barBox,
	graphScale,
	gridLines,
	labelledDays,
	linePoints,
	topPlaces,
	videoPlaces,
} from "../src/pages/metrics/lib/graph.ts";
import {
	duration,
	shareOf,
	shortCount,
	signed,
	times,
} from "../src/pages/metrics/lib/numbers.ts";
import { openingRange } from "../src/pages/metrics/lib/range.ts";
import { removedWords } from "../src/pages/metrics/lib/removed.ts";
import {
	cellNote,
	cellText,
	cellWeak,
	columnServices,
	nextSort,
	shownColumns,
	sortRows,
	type TableRow,
	tableRows,
} from "../src/pages/metrics/lib/table.ts";
import { partial, topFacts } from "../src/pages/metrics/lib/top.ts";
import {
	dayLabel,
	tileLabel,
	videoLabel,
} from "../src/pages/metrics/lib/words.ts";
import { dayClockText } from "../src/shared/lib/time.ts";

/** A post on a day of December 2026 at this device's noon (or another hour). */
const post = (
	day: number,
	views: number | undefined,
	platform: "youtube" | "instagram" | "tiktok" = "youtube",
	hour = 12,
) =>
	({
		platform,
		publishedAt: new Date(2026, 11, day, hour).toISOString(),
		latestValues: views === undefined ? {} : { views },
	}) as unknown as ChannelMetricVideo;

const video = (key: string, over: Partial<ReportVideo> = {}): ReportVideo => ({
	key,
	title: key,
	trail: [],
	publishedAt: new Date(2026, 11, 10, 12).toISOString(),
	posts: [post(10, 100)],
	values: { views: { value: 100, posts: 1 } },
	multiple: 1,
	tone: "middle",
	weak: [],
	...over,
});

describe("numbers as they are written", () => {
	test("평소 대비 keeps the digits that tell small ones apart", () => {
		expect([0, 0.004, 0.05, 0.54, 2.44, 26.4, 1234].map(times)).toEqual([
			"0배",
			"0.004배",
			"0.05배",
			"0.5배",
			"2.4배",
			"26배",
			"1,234배",
		]);
	});
	test("short counts, times watched, shares and changes", () => {
		expect([433, 35_000, 1_040_000].map(shortCount)).toEqual([
			"433",
			"3.5만",
			"104만",
		]);
		expect([120, 7200, 1_000_000].map(duration)).toEqual([
			"2분",
			"2.0시간",
			"278시간",
		]);
		expect([0, 0.0123].map(shareOf)).toEqual(["0%", "1.23%"]);
		expect([signed(12), signed(-3), signed(0.25, 1)]).toEqual([
			"+12",
			"-3",
			"+0.3",
		]);
	});
});

describe("days", () => {
	test("a day is the device's own, to the last hour", () => {
		expect(dayKey(new Date(2026, 11, 9, 0, 1))).toBe("2026-12-09");
		expect(dayKey(new Date(2026, 11, 9, 23, 59))).toBe("2026-12-09");
		expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
		expect(daysFrom("2026-11-29", "2026-12-02")).toEqual([
			"2026-11-29",
			"2026-11-30",
			"2026-12-01",
			"2026-12-02",
		]);
	});
	test("each day holds the views of the posts that went up on it", () => {
		const two = video("two", {
			tone: "high",
			posts: [post(9, 30), post(10, 50), post(10, 5, "instagram")],
		});
		const other = video("other", { tone: "new", posts: [post(10, 200)] });
		const unread = video("unread", {
			tone: "unread",
			posts: [post(11, undefined)],
		});
		const days = postDays([two, other, unread]);
		expect(days.get("2026-12-09")?.views).toBe(30);
		const tenth = days.get("2026-12-10");
		expect(tenth?.views).toBe(255);
		expect(tenth?.videos.map((v) => [v.video.key, v.views])).toEqual([
			["other", 200],
			["two", 55],
		]);
		expect(tenth?.byTone).toEqual({
			new: 200,
			high: 55,
			middle: 0,
			none: 0,
			low: 0,
		});
		expect(days.get("2026-12-11")?.views).toBeUndefined();
		expect(days.get("2026-12-11")?.videos).toHaveLength(1);
	});
	test("the calendar is whole weeks from Sunday", () => {
		const weeks = weeksOf("2026-12-09", "2026-12-23");
		expect(weeks.map((week) => week[0])).toEqual([
			"2026-12-06",
			"2026-12-13",
			"2026-12-20",
		]);
		expect(weeks.every((week) => week.length === 7)).toBe(true);
	});
	test("a short span dates and numbers every bar", () => {
		const marks = dayMarks(
			daysFrom("2026-12-16", "2026-12-23").map((key, i) => ({
				key,
				views: i === 2 ? undefined : i,
			})),
		);
		expect(marks.every((mark) => mark.date)).toBe(true);
		expect(marks.map((mark) => mark.value)).toEqual([
			"top",
			"top",
			undefined,
			"top",
			"top",
			"top",
			"top",
			"top",
		]);
	});
	test("a long span dates Mondays and numbers its five largest days", () => {
		const month = daysFrom("2026-11-25", "2026-12-23").map((key, i) => ({
			key,
			views: i + 1,
		}));
		const marks = dayMarks(month);
		expect(month.filter((_, i) => marks[i]?.date).map((d) => d.key)).toEqual([
			"2026-11-30",
			"2026-12-07",
			"2026-12-14",
			"2026-12-21",
		]);
		expect(marks.slice(-6).map((mark) => mark.value)).toEqual([
			undefined,
			"also",
			"also",
			"top",
			"top",
			"top",
		]);
		const long = daysFrom("2026-09-25", "2026-12-23").map((key) => ({
			key,
			views: undefined,
		}));
		const dated = dayMarks(long).flatMap((mark, i) =>
			mark.date ? [long[i]?.key ?? ""] : [],
		);
		expect(dated.length).toBeGreaterThan(4);
		for (const [i, key] of dated.entries())
			if (i) expect(key).toBe(addDays(dated[i - 1] ?? "", 14));
	});
});

describe("the 영상별 graph", () => {
	test("a few places give a lower 평소 line and fewer lines across", () => {
		expect(graphScale(27)).toEqual({
			few: true,
			zero: 138,
			step: 34,
			below: 50,
		});
		expect(graphScale(27.7).few).toBe(false);
		expect(gridLines(graphScale(10)).map((line) => line.label)).toEqual([
			"1,000배",
			"100배",
			"10배",
			"평소",
			"10분의 1",
		]);
		expect(gridLines(graphScale(40))).toHaveLength(6);
		const [base] = gridLines(graphScale(10)).filter((line) => line.base);
		expect(base?.y).toBe(138);
	});
	test("a bar goes a step for each tenfold, up from 평소 or down", () => {
		const scale = graphScale(10);
		expect(barBox(100, scale)).toEqual({ top: 70, height: 68, under: false });
		expect(barBox(1, scale)).toEqual({ top: 136, height: 2, under: false });
		expect(barBox(1_000_000, scale).height).toBeCloseTo(3.2 * 34);
		const half = barBox(0.5, scale);
		expect(half.under).toBe(true);
		expect(half.top).toBe(138);
		expect(half.height).toBeCloseTo(Math.log10(2) * 34);
		expect(barBox(0, scale)).toEqual({ top: 138, height: 50, under: true });
	});
	test("days are kept apart, and only labels with room are written", () => {
		const places = videoPlaces(["a", "a", "b"]);
		expect(places.places).toBeCloseTo(3.7);
		expect(places.left[2]).toBeCloseTo(2.7);
		expect(places.days.map((day) => day.day)).toEqual(["a", "b"]);
		expect(places.days[0]?.mid).toBe(1);
		const many = videoPlaces([...Array(60).fill("a"), "b"]);
		expect(many.places).toBeCloseTo(62.4);
		const days = videoPlaces(
			Array.from({ length: 100 }, (_, i) => `d${String(i).padStart(2, "0")}`),
		);
		const labelled = labelledDays(days.days, days.places);
		expect(labelled.size).toBeLessThan(20);
		// The first day always has its label; the next one would run into it.
		expect(labelled.has("d00")).toBe(true);
		expect(labelled.has("d01")).toBe(false);
		// a narrow graph keeps them further apart: no two labels closer than the asked share of the width
		const mids = days.days
			.filter((day) => labelledDays(days.days, days.places, 0.14).has(day.day))
			.map((day) => day.mid / days.places);
		expect(mids.length).toBeGreaterThan(3);
		for (const [i, mid] of mids.entries())
			if (i) expect(mid - (mids[i - 1] ?? 0)).toBeGreaterThan(0.14);
		expect(videoPlaces([]).places).toBe(1);
	});
	test("pictures stand over the best five at 10배 that are apart", () => {
		const bars = [50, 40, 30, 20, 12, 11, 9].map((multiple, i) => ({
			multiple,
			mid: i * 10,
		}));
		expect(topPlaces(bars, 100)).toEqual([0, 1, 2, 3, 4]);
		const close = [
			{ multiple: 50, mid: 0 },
			{ multiple: 40, mid: 1 },
			{ multiple: 30, mid: 60 },
			{ multiple: undefined, mid: 90 },
		];
		expect(topPlaces(close, 100)).toEqual([0, 2]);
	});
	test("a line of readings fills its box", () => {
		expect(linePoints([0, 10], 100, 20)).toBe("0.0,18.0 100.0,2.0");
		expect(linePoints([5], 100, 20)).toBe("50.0,18.0");
	});
});

describe("the table", () => {
	const low = video("low", {
		multiple: 0.2,
		tone: "low",
		weak: ["views", "skipRate"],
		posts: [post(10, 20), post(10, 20, "instagram")],
		values: {
			views: { value: 40, posts: 2 },
			skipRate: { value: 61.25, posts: 1 },
			likes: { value: 3, posts: 1 },
		},
	});
	const high = video("high", { multiple: 4, tone: "high" });
	const unread = video("unread", {
		multiple: undefined,
		tone: "unread",
		values: {},
		posts: [post(10, undefined)],
	});
	const hidden = video("hidden", { values: { views: { value: 9, posts: 1 } } });
	const rows = tableRows([low, high, unread], [hidden]);
	const row = (key: string) => rows.find((r) => r.key === key) as TableRow;

	test("a column stands when a video has its number; date, views and 평소 대비 always", () => {
		expect(shownColumns(rows).map((column) => column.id)).toEqual([
			"date",
			"views",
			"multiple",
			"skipRate",
			"likes",
		]);
		expect(shownColumns([]).map((column) => column.id)).toEqual([
			"date",
			"views",
			"multiple",
		]);
		expect(columnServices("views", rows)).toEqual(["youtube", "instagram"]);
		expect(columnServices("date", rows)).toEqual([]);
	});
	test("a number that is not there is 미확인 as views and a dash elsewhere, never 0", () => {
		expect(cellText("views", row("unread"))).toBe("미확인");
		expect(cellText("multiple", row("unread"))).toBe("–");
		expect(cellText("likes", row("high"))).toBe("–");
		expect(cellText("multiple", row("low"))).toBe("0.2배");
		expect(cellText("skipRate", row("low"))).toBe("61.3%");
	});
	test("a post that is listed and not counted has no multiple and no colour", () => {
		expect(cellText("multiple", row("hidden"))).toBe("–");
		expect(cellText("views", row("hidden"))).toBe("9");
		expect(cellWeak("multiple", row("hidden"))).toBe(false);
	});
	test("weak views colour 평소 대비, and a sum of some posts says so", () => {
		expect(cellWeak("multiple", row("low"))).toBe(true);
		expect(cellWeak("views", row("low"))).toBe(false);
		expect(cellWeak("skipRate", row("low"))).toBe(true);
		expect(cellNote("likes", row("low"))).toBe(
			"게시물 2개 가운데 이 숫자를 주는 1개를 더한 값",
		);
		expect(cellNote("skipRate", row("low"))).toBe(
			"게시물 2개 가운데 이 숫자를 주는 1개의 값",
		);
		expect(cellNote("views", row("low"))).toBe("");
	});
	test("a video with no title sorts by the name on its row, its post's id", () => {
		const rows = tableRows(
			[
				video("가", {
					title: "",
					posts: [{ ...post(10, 100), videoId: "zz-1" }],
				}),
				video("나"),
			],
			[],
		);
		expect(
			sortRows(rows, { column: "title", ascending: true }).map((r) => r.key),
		).toEqual(["나", "가"]);
	});

	test("a press sorts from the largest, names from ㄱ, and the next press reverses", () => {
		const first = { column: "date", ascending: false } as const;
		const byViews = nextSort(first, "views");
		expect(byViews).toEqual({ column: "views", ascending: false });
		expect(nextSort(byViews, "views").ascending).toBe(true);
		expect(nextSort(first, "title").ascending).toBe(true);
	});
	test("rows without the number stay last in both directions", () => {
		const keys = (ascending: boolean) =>
			sortRows(rows, { column: "multiple", ascending }).map((r) => r.key);
		expect(keys(false)).toEqual(["high", "low", "unread", "hidden"]);
		expect(keys(true)).toEqual(["low", "high", "unread", "hidden"]);
	});
});

describe("the names of a day and of its pictures", () => {
	const since = new Date(2026, 11, 16, 15).getTime();

	test("the day the period starts in says from when", () => {
		expect(dayLabel("2026-12-16", undefined, since)).toBe(
			`${dayClockText(new Date(since).toISOString())}부터 올린 영상 없음`,
		);
		expect(dayLabel("2026-12-17", undefined, since)).toBe(
			"12. 17. 올린 영상 없음",
		);
		const day = postDays([video("a", { posts: [post(10, 900)] })]).get(
			"2026-12-10",
		);
		expect(dayLabel("2026-12-10", day)).toBe("12. 10. 영상 1편, 조회 900");
	});

	test("a video posted over two days says the day's views and the video's", () => {
		const both = video("Both", {
			publishedAt: new Date(2026, 11, 20, 10).toISOString(),
			posts: [post(20, 10_000), post(21, 500, "instagram")],
			values: { views: { value: 10_500, posts: 2 } },
			multiple: undefined,
			tone: "no-usual",
		});
		const days = postDays([both]);
		const held = days.get("2026-12-21")?.videos[0];
		expect(tileLabel(both, "2026-12-21", held?.views)).toBe(
			"Both, 12. 21., 이날 조회 500, 전체 조회 10,500",
		);
		const one = video("One");
		expect(tileLabel(one, "2026-12-10", 100)).toBe(videoLabel(one));
	});
});

describe("the small numbers at the top", () => {
	const top = (over: Partial<MetricsTop> = {}): MetricsTop => ({
		videos: 4,
		posts: 5,
		unknown: 0,
		views: { value: 100, posts: 5, of: 5 },
		medianViews: { value: 20, videos: 4, usual: 30 },
		cadence: { perWeek: 4, lastDaysAgo: 2 },
		followers: {
			gain: undefined,
			channels: 0,
			of: 1,
			perVideo: undefined,
			since: null,
		},
		...over,
	});
	const fact = (id: string, over: Partial<MetricsTop> = {}, days?: number) =>
		topFacts(top(over), days, undefined).find((f) => f.id === id);
	const day = (n: number) => new Date(2026, 11, n, 12).getTime();

	test("each number has its 평소 under it, and over all time the median is it", () => {
		expect(fact("median-views", {}, 7)).toMatchObject({
			value: "20",
			note: "평소 30",
		});
		expect(fact("median-views")?.note).toBe("이 값이 평소입니다");
		expect(
			fact("median-views", {
				medianViews: { value: undefined, videos: 0, usual: undefined },
			}),
		).toMatchObject({ value: "미확인", note: "평소 없음" });
	});
	test("a number of some of the posts or videos says of how many on hover", () => {
		const some = { medianViews: { value: 20, videos: 1, usual: 30 } };
		expect(fact("median-views", some)?.hint).toContain("영상 4편 가운데 1편");
		expect(fact("median-views")?.hint).not.toContain("편의 값입니다");
		expect(partial({ value: 1, posts: 1, of: 3 })).toBe(
			"게시물 3개 가운데 조회를 읽은 1개를 더한 값",
		);
		expect(partial({ value: 1, posts: 3, of: 3 })).toBeUndefined();
	});
	test("주당 게시 says when the last video went up; none at all is 미확인", () => {
		const cadence = (perWeek?: number, lastDaysAgo?: number) =>
			fact("posts-per-week", { cadence: { perWeek, lastDaysAgo } });
		expect(cadence(20.46, 0)).toMatchObject({
			value: "20.5편",
			note: "마지막 게시 오늘",
		});
		expect(cadence(0, 40)).toMatchObject({
			value: "0편",
			note: "마지막 게시 40일 전",
		});
		expect(cadence()).toMatchObject({ value: "미확인", note: "게시 없음" });
	});
	test("a follower gain says its share a video, when late readings start and how many channels are in it", () => {
		const gain = (over: Partial<MetricsTop["followers"]>) =>
			fact("follower-gain", {
				followers: {
					gain: 60,
					channels: 2,
					of: 2,
					perVideo: 4.5,
					since: null,
					...over,
				},
			});
		expect(gain({})).toMatchObject({
			label: "팔로워 순증",
			value: "+60",
			note: "영상 1편당 +4.5",
		});
		expect(
			gain({ since: { first: day(5), last: day(5), partly: false } })?.note,
		).toBe("영상 1편당 +4.5, 12. 5.부터");
		expect(
			gain({ since: { first: day(3), last: day(9), partly: true } })?.note,
		).toBe("영상 1편당 +4.5, 일부는 12. 3.~12. 9.부터");
		expect(gain({ of: 3 })?.note).toContain("채널 3개 중 2개 기준");
		expect(gain({ gain: -12, perVideo: undefined })).toMatchObject({
			value: "-12",
			note: "",
		});
		expect(gain({ gain: undefined })).toMatchObject({
			value: "미확인",
			note: "읽음이 둘 이상 있어야 셉니다",
		});
		expect(topFacts(top(), 7, "youtube")[2]?.label).toBe("구독자 순증");
		// a chosen channel says first how many it has now
		expect(gain({ current: 938, perVideo: 22 })?.note).toBe(
			"지금 938명, 영상 1편당 +22",
		);
		expect(gain({ gain: undefined, current: 18 })).toMatchObject({
			value: "미확인",
			note: "지금 18명, 읽음이 둘 이상 있어야 셉니다",
		});
		expect(gain({ gain: undefined, current: 0 })?.note).toBe(
			"지금 0명, 읽음이 둘 이상 있어야 셉니다",
		);
	});
	test("one channel adds its skip or retention and its share rate, TikTok only the share rate", () => {
		const shareRate = { value: 0.0123, videos: 4, usual: 0.01 };
		expect(topFacts(top({ shareRate }), 7, "tiktok").map((f) => f.id)).toEqual([
			"median-views",
			"posts-per-week",
			"follower-gain",
			"share-rate",
		]);
		expect(
			fact("retention", {
				skipRate: { value: 41.25, videos: 4, usual: 50 },
			}),
		).toMatchObject({
			label: "처음 3초 건너뜀",
			value: "41.3%",
			note: "평소 50.0%, 낮을수록 좋음",
		});
		expect(
			fact("retention", {
				retentionPercent: { value: 70, videos: 4, usual: 65 },
			}),
		).toMatchObject({ label: "시청 유지율", note: "평소 65.0%" });
		const instagram = topFacts(top({ shareRate }), 7, "instagram")[3];
		expect(instagram).toMatchObject({ value: "1.23%", note: "평소 1.00%" });
		expect(instagram?.hint).toContain("도달로");
		expect(topFacts(top({ shareRate }), 7, "youtube")[3]?.hint).toContain(
			"조회수로",
		);
	});
});

describe("the period the page opens on", () => {
	test("is the shortest one with a counted video, 전체 when no shorter one has", () => {
		const now = Date.parse("2026-12-20T12:00:00.000Z");
		const posted = (daysAgo: number[], privacy: "public" | "private") => {
			const at = (days: number) =>
				new Date(now - days * 86_400_000).toISOString();
			return buildPublishingMetricsRead(
				[
					{
						id: "yt",
						platform: "youtube",
						name: "Made up",
						createdAt: at(400),
						connected: true,
					},
				],
				daysAgo.map((days, i) => ({
					id: `r${i}`,
					project: `/p/${i}`,
					channelId: "yt",
					platform: "youtube",
					filename: "a.mp4",
					sha256: `${i}`,
					bytes: 1,
					title: `Video ${i}`,
					privacy,
					postId: `post-${i}`,
					status: "complete",
					approval: "a",
					createdAt: at(days),
				})),
				{},
			);
		};
		expect(openingRange(posted([2, 40], "public"), now)).toBe(7);
		expect(openingRange(posted([8, 40], "public"), now)).toBe(28);
		expect(openingRange(posted([40], "public"), now)).toBe(90);
		expect(openingRange(posted([200], "public"), now)).toBe("all");
		// no video yet: nothing to choose by, so a later answer decides; a private post is listed and not counted
		expect(openingRange(posted([], "public"), now)).toBeUndefined();
		expect(openingRange(posted([2], "private"), now)).toBeUndefined();
	});
});

describe("posts gone from their channel (#2792)", () => {
	test("지움 is every post of the video, 지움 N개 a part of them, and nothing when none is", () => {
		const gone = { removed: true as const };
		expect(removedWords([gone])).toBe("지움");
		expect(removedWords([gone, gone])).toBe("지움");
		expect(removedWords([gone, {}, gone])).toBe("지움 2개");
		expect(removedWords([{}, {}])).toBeUndefined();
	});
});
