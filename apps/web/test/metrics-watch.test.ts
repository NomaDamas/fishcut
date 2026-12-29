// 시청 유지 (#2865) without a browser: where its lines, words and tip stand, which line a pointer takes, what it says and
// which videos it is about. The curves are drawn through corners, so the values are known by hand. What a window does with
// them is metrics-watch.e2e.test.ts; the numbers themselves are packages/core/publishing/test/watch-curve.test.ts.
import { describe, expect, test } from "bun:test";
import {
	type MetricsReport,
	metricsReport,
	type ReportVideo,
	type WatchTop,
} from "@fishcut/core/publishing/metrics-report";
import {
	leftAt,
	type NoCurveReason,
	type WatchCurve,
	watchCurveOf,
} from "@fishcut/core/publishing/watch-curve";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	captionAt,
	captionsBetween,
	captionsOf,
	openWords,
	projectSecond,
} from "../src/pages/metrics/lib/captions.ts";
import {
	cardWatch,
	noLineReason,
	usualWatch,
	watchView,
} from "../src/pages/metrics/lib/curves.ts";
import {
	cardNumbers,
	metricsReports,
	pickedIn,
	shownRows,
} from "../src/pages/metrics/lib/picked.ts";
import {
	cellText,
	columnValue,
	passes,
	type TableRow,
	WATCH_COLUMNS,
} from "../src/pages/metrics/lib/table.ts";
import { watchFacts } from "../src/pages/metrics/lib/top.ts";
import {
	cardTop,
	curveEnd,
	drawnPoints,
	endWords,
	firstSecond,
	fromTop,
	keptUnder,
	leftOn,
	linePath,
	nearestLine,
	type Plot,
	partOf,
	secondLabels,
	secondsAcross,
	secondUnder,
	tipPlace,
} from "../src/pages/metrics/lib/watch.ts";
import {
	curveWords,
	dropWords,
	leftWords,
	lineLabel,
	noCurveWords,
	noLineWords,
	secondWord,
	watchNote,
} from "../src/pages/metrics/lib/watch-words.ts";
import { WatchCurve as CardCurve } from "../src/pages/metrics/ui/WatchCurve.tsx";
import { type Corners, metricsFixture, withCurves } from "./metrics-fixture.ts";

const curve = (seconds: number, corners: Corners): WatchCurve => ({
	postId: "youtube:made-up",
	channelId: "yt-a",
	readAt: "2026-12-20T00:00:00.000Z",
	seconds,
	points: corners.map(([second, left]) => ({ second, left })),
});
/** 100% at once, half at 10 seconds, a fifth at the end. */
const STEADY = curve(20, [
	[0.2, 100],
	[10, 50],
	[20, 20],
]);

/** Two falls that no other made-up video has at the same second. */
const STEPS: Corners = [
	[0, 110],
	[3, 90],
	[6, 88],
	[8, 68],
	[18, 60],
	[20, 30],
];

describe("where the lines stand", () => {
	test("the seconds across are the longest video rounded up to ten, at least twenty", () => {
		expect(secondsAcross([])).toBe(20);
		expect(secondsAcross([curve(12, []), curve(31, [])])).toBe(40);
		expect(secondsAcross([curve(30, [])])).toBe(30);
	});
	test("a label stands every ten seconds, fewer where they would run into each other", () => {
		expect(secondLabels(40, 600)).toEqual([0, 10, 20, 30, 40]);
		expect(secondLabels(180, 318)).toEqual([
			0, 20, 40, 60, 80, 100, 120, 140, 160, 180,
		]);
		expect(secondLabels(180, 200)).toEqual([0, 30, 60, 90, 120, 150, 180]);
	});
	test("a percent past the top edge is on it", () => {
		expect([0, 75, 150, 210].map((left) => fromTop(left))).toEqual([
			1, 0.5, 0, 0,
		]);
	});
	test("a line is drawn from the first instant, before its first point, in a box of a thousand", () => {
		expect(linePath(drawnPoints(STEADY), 20)).toBe(
			"M0.0 333.3L10.0 333.3L500.0 666.7L1000.0 866.7",
		);
	});
	test("a curve that reaches the end has a value there, one that stops before it has none after", () => {
		const nearly = curve(20, [
			[0.2, 100],
			[19.8, 30],
		]);
		expect(curveEnd(nearly)).toBe(20);
		expect(leftOn(nearly, 20)).toBe(30);
		const short = curve(20, [
			[0.2, 100],
			[14, 40],
		]);
		expect(curveEnd(short)).toBe(14);
		expect(leftOn(short, 14.5)).toBeUndefined();
	});
});

describe("the line a pointer takes", () => {
	const plot: Plot = { width: 400, height: 300, across: 20 };
	const high = curve(20, [
		[0, 120],
		[20, 120],
	]);
	const lines = [
		["steady", STEADY],
		["high", high],
	] as const;

	test("the second under it is on the half second and inside the plot", () => {
		expect(
			[0, 104, 116, 395, 500, -3].map((x) => secondUnder(x, plot)),
		).toEqual([0, 5, 6, 20, 20, 0]);
	});
	test("is the nearest up or down at that second, within sixteen px", () => {
		// at 10 seconds the steady line is at 50% = 200px down, the high one at 60px
		expect(nearestLine(lines, { x: 200, y: 214 }, plot)).toEqual({
			key: "steady",
			second: 10,
			left: 50,
		});
		expect(nearestLine(lines, { x: 200, y: 48 }, plot)?.key).toBe("high");
		expect(nearestLine(lines, { x: 200, y: 217 }, plot)).toBeUndefined();
	});
	test("of two within reach is the nearer one, and a line that has ended is not there", () => {
		const near = curve(12, [
			[0, 55],
			[12, 55],
		]);
		const both = [...lines, ["near", near] as const];
		expect(nearestLine(both, { x: 200, y: 193 }, plot)?.key).toBe("near");
		expect(nearestLine(both, { x: 200, y: 197 }, plot)?.key).toBe("steady");
		expect(
			nearestLine([["near", near]], { x: 300, y: 190 }, plot),
		).toBeUndefined();
	});
});

describe("the words and the tip stay in the plot", () => {
	const plot: Plot = { width: 400, height: 300, across: 20 };
	const WORD = { height: 18, usual: 34, picked: 60 };

	test("평소 and 고른 영상 never lie on each other or leave the plot", () => {
		for (const second of [0, 4, 18, 20])
			for (const usual of [0, 3, 55, 149, 180])
				for (const own of [0, 3, 50, 55, 60, 149, 200]) {
					const words = endWords(
						{
							usual: { second: 19, left: usual },
							picked: { second, left: own },
						},
						plot,
					);
					if (!words.usual || !words.picked)
						throw new Error("a word is missing");
					for (const [box, width] of [
						[words.usual, WORD.usual],
						[words.picked, WORD.picked],
					] as const) {
						expect(box.left).toBeGreaterThanOrEqual(0);
						expect(box.left + width).toBeLessThanOrEqual(plot.width);
						expect(box.top).toBeGreaterThanOrEqual(0);
						expect(box.top + WORD.height).toBeLessThanOrEqual(plot.height);
					}
					const beside =
						words.picked.left >= words.usual.left + WORD.usual ||
						words.usual.left >= words.picked.left + WORD.picked;
					expect(
						beside ||
							Math.abs(words.usual.top - words.picked.top) >= WORD.height,
					).toBe(true);
				}
	});
	test("the tip stands beside the pointer and the dot, over or under them where no side has room", () => {
		for (const width of [250, 318, 400, 1000])
			for (let x = 0; x <= width; x += 10)
				for (const y of [0, 60, 150, 240, 300]) {
					const dot = { x: Math.min(width, x + 6), y: Math.max(0, y - 12) };
					const place = tipPlace([dot, { x, y }], { ...plot, width });
					expect(place.left).toBeGreaterThanOrEqual(0);
					expect(place.left + place.width).toBeLessThanOrEqual(width);
					const top = place.top ?? 300 - (place.bottom ?? 0) - 130;
					for (const spot of [dot, { x, y }]) {
						const across =
							spot.x > place.left && spot.x < place.left + place.width;
						expect(across && spot.y > top && spot.y < top + 130).toBe(false);
					}
				}
	});
});

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const answer = withCurves(metricsFixture(NOW));
const youtube = metricsReport(answer, { now: NOW, channelId: "yt-a" });
const instagram = metricsReport(answer, { now: NOW, channelId: "ig-a" });
const every = metricsReport(answer, { now: NOW });

describe("which videos the shape is about", () => {
	test("모든 채널 leaves out what never went to YouTube, and keeps the tone each video has in the report", () => {
		const view = watchView(every);
		if (!view) throw new Error("no line");
		const onYoutube = every.videos.filter((v) =>
			v.posts.some((p) => p.platform === "youtube"),
		);
		expect(view.videos).toEqual(onYoutube);
		expect(view.videos.length).toBeLessThan(every.videos.length);
		expect(view.tones.low.videos).toBe(
			onYoutube.filter((v) => v.tone === "low").length,
		);
		expect(view.tones.low.videos).toBeLessThan(every.tones.low.videos);
	});
	test("a video without the views for a curve is listed and has no line; a private one has its curve and no line", () => {
		const view = watchView(youtube);
		if (!view) throw new Error("no line");
		const few = youtube.videos.filter((v) => {
			const views = v.posts[0]?.latestValues.views;
			return views === undefined || views < 100;
		});
		expect(few.length).toBeGreaterThan(0);
		for (const video of few) {
			expect(view.videos).toContain(video);
			expect(view.drawn).not.toContain(video);
		}
		const shown = withCurves(metricsFixture(NOW));
		for (const channel of shown.channel_analysis?.channels ?? [])
			for (const video of channel.videos)
				if (video.title === "비공개 시험본")
					Object.assign(video, {
						observations: video.observations.map((o) => ({
							...o,
							values: { views: 400 },
						})),
						retention: [
							{ fetchedAt: video.seenAt, points: [{ elapsed: 1, ratio: 0.4 }] },
						],
					});
		const report = metricsReport(shown, { now: NOW, channelId: "yt-a" });
		const hidden = report.uncounted.find((v) => v.title === "비공개 시험본");
		const its = watchView(report);
		expect(its?.curves.has(hidden?.key ?? "")).toBe(true);
		expect(its?.drawn.some((v) => v.key === hidden?.key)).toBe(false);
	});
	test("a channel whose service gives no curve has nothing to draw", () => {
		expect(watchView(instagram)).toBeUndefined();
	});
	test("each is made once a report, and 평소 names the channels it is made of", () => {
		expect(watchView(youtube)).toBe(watchView(youtube) as never);
		expect(usualWatch(youtube)).toBe(usualWatch(youtube));
		expect([...usualWatch(every).channels]).toEqual(["yt-a"]);
		expect(usualWatch(youtube).line[0]?.second).toBe(0);
	});
});

const video = (over: Partial<ReportVideo> = {}): ReportVideo =>
	({
		key: "k",
		title: "종이배 접는 법",
		publishedAt: new Date(2026, 11, 10, 12).toISOString(),
		posts: [
			{
				platform: "youtube",
				publishedAt: new Date(2026, 11, 10, 12).toISOString(),
				latestValues: {},
			},
		],
		trail: [],
		values: { views: { value: 1240, posts: 1 } },
		multiple: 0.4,
		tone: "low",
		weak: [],
		...over,
	}) as unknown as ReportVideo;

describe("what it says", () => {
	test("a second, and what was left at it beside 평소 where there is one", () => {
		expect([7, 7.5, 0].map(secondWord)).toEqual(["7초", "7.5초", "0초"]);
		expect(leftWords(25, 117.4, 58.6)).toBe("25초에 117% 남음, 평소 59%");
		expect(leftWords(48.5, 12, undefined)).toBe("48.5초에 12% 남음");
	});
	test("a curve and a line in words", () => {
		expect(curveWords(STEADY)).toBe("처음에 100%, 10초에 50%, 끝에 20% 남음");
		const stops = curve(20, [
			[0, 90],
			[8, 60],
		]);
		expect(curveWords(stops)).toBe("처음에 90% 남음");
		expect(lineLabel(video(), STEADY)).toBe(
			"종이배 접는 법, 12. 10., 조회 1,240, 10초에 50%, 끝에 20% 남음, 조회 낮음",
		);
		expect(lineLabel(video({ tone: "new" }), stops)).toBe(
			"종이배 접는 법, 12. 10., 조회 1,240, 올린 지 24시간이 안 됨",
		);
	});
	test("under the graph: whose 평소 the line is, and which videos have none", () => {
		const note = {
			theme: "dark",
			channel: "Harbor Clips",
			channels: 1,
			usual: 24,
			without: 0,
			others: false,
		} as const;
		expect(watchNote(note)).toBe(
			"흰 선이 Harbor Clips 영상 24편의 평소입니다. 처음이 100%를 넘는 것은 다시 본 것까지 세기 때문입니다.",
		);
		expect(
			watchNote({
				...note,
				channel: undefined,
				channels: 2,
				without: 3,
				others: true,
			}),
		).toBe(
			"흰 선이 YouTube 채널 2개의 영상 24편의 평소입니다. 처음이 100%를 넘는 것은 다시 본 것까지 세기 때문입니다. 조회가 100회가 안 되는 영상처럼 선이 없는 3편은 표에만 있습니다. Instagram과 TikTok은 초마다 남은 비율을 주지 않습니다.",
		);
		expect(watchNote({ ...note, usual: undefined })).toStartWith(
			"올린 지 하루가 지난 영상이 4편 이상 쌓이면 평소와 견줍니다.",
		);
		// the line is in the text's ink, which is dark on a light window
		expect(watchNote({ ...note, theme: "light" })).toStartWith("검은 선이 ");
	});
	test("in the graph's place: what the service gives instead", () => {
		const row = (latestValues: object): TableRow => ({
			key: "t",
			video: video({
				posts: [{ platform: "tiktok", latestValues } as never],
			}),
		});
		const words = (
			platforms: ("youtube" | "instagram" | "tiktok")[],
			rows: TableRow[] = [],
		) =>
			noLineWords({
				platforms: new Set(platforms),
				rows,
				reason: "no_youtube_post",
				everything: true,
			}).head;
		expect(words(["instagram"])).toBe(
			"Instagram은 몇 초에 나갔는지를 주지 않습니다",
		);
		expect(words(["tiktok"], [row({ views: 10 })])).toBe(
			"TikTok은 시청 숫자를 주지 않습니다",
		);
		// average watch time comes with the Business connection: the channel has it, so it is not told to get it
		expect(words(["tiktok"], [row({ avgWatchSeconds: 4 })])).toBe(
			"TikTok의 초마다 남은 비율은 아직 읽지 않습니다",
		);
		expect(words(["instagram", "tiktok"])).toBe(
			"Instagram과 TikTok은 초마다 남은 비율을 주지 않습니다",
		);
	});
});

describe("why a YouTube channel has no line", () => {
	/** The report of videos that each have no curve for one of the reasons. */
	const without = (...reasons: ("not_read" | "too_few_views" | "too_long")[]) =>
		({
			videos: reasons.map((reason, i) => ({
				key: `${i}`,
				posts: [
					{
						id: `youtube:made-up-${i}`,
						channelId: "yt-a",
						platform: "youtube",
						durationSeconds: reason === "too_long" ? 900 : 30,
						latestValues: { views: reason === "too_few_views" ? 12 : 1740 },
						retention: [],
					},
				],
			})),
			uncounted: [],
		}) as unknown as MetricsReport;

	test("is what most of its videos say, and among as many the one that ends soonest", () => {
		expect(
			[
				without("not_read", "not_read", "too_few_views"),
				without("not_read", "too_few_views", "too_few_views"),
				without("too_long", "too_long", "not_read"),
				without("too_long", "too_few_views", "not_read"),
				without("too_long", "too_few_views"),
				without(),
			].map(noLineReason),
		).toEqual([
			"not_read",
			"too_few_views",
			"too_long",
			"not_read",
			"too_few_views",
			"no_youtube_post",
		]);
	});
	test("reads as the card of such a video does, and a period without one says so", () => {
		const words = (
			reason: NoCurveReason,
			{ everything = false, others = false } = {},
		) => {
			const { head, body } = noLineWords({
				platforms: new Set(others ? ["youtube", "instagram"] : ["youtube"]),
				rows: [],
				reason,
				everything,
			});
			return body === undefined ? [head] : [head, body];
		};
		expect(words("not_read")).toEqual([
			"곡선을 아직 읽지 않았습니다",
			"다음 동기화 때 읽습니다.",
		]);
		expect(words("too_few_views")).toEqual([
			"곡선이 아직 없습니다",
			"조회가 100회를 넘으면 그립니다.",
		]);
		expect(words("too_long")).toEqual([
			"긴 영상이라 여기서는 그리지 않았습니다",
		]);
		for (const reason of ["not_read", "too_few_views", "too_long"] as const)
			expect(noCurveWords(reason, [])).toEqual([
				words(reason).join(". ").replace(/[^.]$/, "$&."),
			]);
		expect(words("no_youtube_post")).toEqual([
			"이 기간에 YouTube에 공개로 올린 영상이 없습니다",
		]);
		expect(
			words("no_youtube_post", { everything: true, others: true }),
		).toEqual([
			"YouTube에 공개로 올린 영상이 없습니다",
			"Instagram과 TikTok은 초마다 남은 비율을 주지 않습니다.",
		]);
	});
});

describe("its table and its numbers", () => {
	const row: TableRow = {
		key: "k",
		video: video({
			values: {
				views: { value: 1240, posts: 1 },
				earlySkipPercent: { value: 31.25, posts: 1 },
				leftAtEndPercent: { value: 118, posts: 1 },
			},
		}),
		judged: video(),
	};

	test("the columns are the watch numbers beside the curve, in the design's order", () => {
		expect(WATCH_COLUMNS.map((column) => column.label)).toEqual([
			"게시일",
			"조회",
			"평소 대비",
			"시청 유지",
			"초반 넘김",
			"시청 유지율",
			"끝까지",
			"평균 시청",
		]);
		expect(cellText("earlySkipPercent", row)).toBe("31.3%");
		expect(cellText("leftAtEndPercent", row)).toBe("118.0%");
		expect(columnValue("curve", row)).toBeUndefined();
	});
	test("a tone and a day leave the videos that are both", () => {
		expect(passes(row, "low", "2026-12-10")).toBe(true);
		expect(passes(row, "high", undefined)).toBe(false);
		expect(passes(row, undefined, "2026-12-11")).toBe(false);
		expect(passes({ video: row.video }, "low", undefined)).toBe(false);
	});
	test("the six numbers say their 평소, which over all time is the number itself", () => {
		const of = (value: number, usual: number) => ({ value, videos: 5, usual });
		const top: WatchTop = {
			medianViews: of(1240, 1500),
			earlySkipPercent: of(31.25, 28),
			leftAt10: of(61.7, 66.2),
			leftAtEndPercent: of(22.2, 25),
			retentionPercent: of(70.1, 68),
			avgWatchSeconds: of(14.3, 15),
		};
		const said = (days: number | undefined) =>
			watchFacts(top, days, 5).map(({ label, value, note }) => [
				label,
				value,
				note,
			]);
		expect(said(28)).toEqual([
			["조회 중간값", "1,240", "평소 1,500"],
			["초반 넘김", "31.3%", "평소 28.0%, 낮을수록 좋음"],
			["10초에 남음", "62%", "평소 66%"],
			["끝까지 남음", "22%", "평소 25%"],
			["시청 유지율", "70.1%", "평소 68.0%"],
			["평균 시청", "14.3초", "평소 15.0초"],
		]);
		expect(said(undefined).map(([, , note]) => note)).toEqual([
			"이 값이 평소입니다",
			"이 값이 평소입니다, 낮을수록 좋음",
			...Array(4).fill("이 값이 평소입니다"),
		]);
	});
});

describe("the picked video's curve", () => {
	const given = withCurves(metricsFixture(), {
		// one video on three services: post-001 on Instagram, post-002 on YouTube, post-003 on TikTok
		"post-002": { seconds: 20, corners: STEPS },
	});
	const old = given.channel_analysis?.channels
		.flatMap((c) => c.videos)
		.find((v) => v.videoId === "post-002");
	// its fixture views are too few for a curve
	const newest = old?.observations.at(-1);
	if (!old || !newest) throw new Error("the fixture changed");
	Object.assign(newest.values, { views: 900 });
	Object.assign(old, {
		retention: [
			{
				fetchedAt: old.seenAt,
				points: STEPS.map(([second, left]) => ({
					elapsed: Math.max(0.01, second / 20),
					ratio: left / 100,
				})),
			},
		],
	});
	const reports = metricsReports(given, undefined);
	const card = (postId: string, channelId?: string) => {
		const { rows } = shownRows(given, reports, channelId);
		const found = pickedIn(given, rows, postId);
		if (!found) throw new Error(`${postId} is not on screen`);
		return { ...found, watch: cardWatch(reports, channelId, found) };
	};

	test("is its YouTube post's, also on a channel without one, beside 평소 of that post's channel", () => {
		for (const [channelId, word, named] of [
			[undefined, "전체 평소", true],
			["yt-a", "채널 평소", false],
			["ig-a", "채널 평소", true],
		] as const) {
			const { watch } = card(
				channelId === "yt-a" ? "youtube:post-002" : "instagram:post-001",
				channelId,
			);
			if (!watch || "none" in watch) throw new Error("no curve");
			expect(watch.post.id).toBe("youtube:post-002");
			expect([watch.usualWord, watch.named]).toEqual([word, named]);
			expect(watch.usual).toBe(
				usualWatch((channelId && reports.of.get("yt-a")) || reports.every),
			);
			expect(watch.drops.map(dropWords)).toEqual([
				{ when: "6~8초", lost: "-20%p" },
				{ when: "18~20초", lost: "-30%p" },
			]);
		}
	});
	test("is the shown post's where another post of the video has more views, as the graph's line is", () => {
		const { row, posts } = card("youtube:post-002", "yt-a");
		const other = reports.every.usualVideos
			.flatMap((video) => video.posts)
			.find(
				(post) =>
					post.platform === "youtube" &&
					(post.latestValues.views ?? 0) > 900 &&
					!("none" in watchCurveOf([post])),
			);
		if (!other) throw new Error("the fixture changed");
		expect(watchCurveOf([...posts, other])).toMatchObject({ postId: other.id });
		const watch = cardWatch(reports, "yt-a", {
			row,
			posts: [...posts, other],
		});
		expect(watch).toMatchObject({ curve: { postId: "youtube:post-002" } });
	});
	test("a video that is nowhere on YouTube says why, and a private post says nothing", () => {
		expect(card("instagram:post-067", "ig-a").watch).toEqual({
			none: "no_youtube_post",
		});
		expect(card("youtube:post-069", "yt-a").watch).toBeUndefined();
	});
	test("the card has 초반 넘김 and 끝까지 남음 beside the numbers they belong to", () => {
		const { row } = card("youtube:post-002", "yt-a");
		expect(
			cardNumbers(row, (reports.of.get("yt-a") ?? reports.every).usual).map(
				(n) => n.label,
			),
		).toEqual([
			"조회",
			"초반 넘김",
			"시청 유지율",
			"끝까지 남음",
			"공유 비율",
			"평균 시청",
		]);
	});
	test("why there is none, in words for each reason", () => {
		const on = (...platforms: ("instagram" | "tiktok")[]) =>
			platforms.map(
				(platform) => ({ platform, latestValues: { views: 1 } }) as never,
			);
		expect(noCurveWords("no_youtube_post", on("instagram"))).toEqual([
			"Instagram은 몇 초에 나갔는지를 주지 않습니다.",
			"같은 영상을 YouTube에도 올리면 그쪽 곡선이 여기에 나옵니다.",
		]);
		expect(noCurveWords("no_youtube_post", on("instagram", "tiktok"))[0]).toBe(
			"Instagram과 TikTok은 몇 초에 나갔는지를 주지 않습니다.",
		);
		expect(noCurveWords("no_youtube_post", on("tiktok"))).toEqual([
			"TikTok은 시청 숫자를 주지 않습니다.",
			"TikTok Business 연결을 승인받으면 평균 시청, 완주율, 초마다 남은 비율이 들어옵니다.",
		]);
		expect(
			noCurveWords("no_youtube_post", [
				{
					platform: "tiktok",
					latestValues: { completionPercent: 20 },
				} as never,
			]),
		).toEqual(["TikTok의 초마다 남은 비율은 아직 읽지 않습니다."]);
		expect(
			(["too_few_views", "too_long", "not_read"] as const).map(
				(none) => noCurveWords(none, [])[0],
			),
		).toEqual([
			"곡선이 아직 없습니다. 조회가 100회를 넘으면 그립니다.",
			"긴 영상이라 여기서는 그리지 않았습니다.",
			"곡선을 아직 읽지 않았습니다. 다음 동기화 때 읽습니다.",
		]);
	});
	test("the first second is the pressed one, else where most over 평소 left, else past the hook, never past the end", () => {
		const drops = [
			{ from: 4, to: 6, lost: 20, usual: 15 },
			{ from: 9, to: 11, lost: 12, usual: 2 },
			{ from: 15, to: 17, lost: 9, usual: 1 },
		];
		expect(firstSecond(7.5, STEADY, drops)).toBe(7.5);
		expect(firstSecond(0, STEADY, drops)).toBe(0);
		expect(firstSecond(undefined, STEADY, drops)).toBe(9);
		expect(firstSecond(undefined, STEADY, [])).toBe(3);
		const two = curve(2, [
			[0, 100],
			[2, 90],
		]);
		expect(firstSecond(undefined, two, [])).toBe(2);
		expect(firstSecond(9, two, [])).toBe(2);
	});
	test("a place is drawn on the curve from its first second to its last, and a curve over 150% has room", () => {
		expect(partOf(STEADY, 9, 11)).toEqual([
			{ second: 9, left: expect.closeTo(55.1, 1) },
			{ second: 10, left: 50 },
			{ second: 11, left: 47 },
		]);
		expect(cardTop(STEADY)).toBe(150);
		// the card is low, so a video watched again and again does not press everything under 100% flat
		expect(
			[150, 151, 200, 320, 1240].map((left) =>
				cardTop(
					curve(10, [
						[0, left],
						[10, 40],
					]),
				),
			),
		).toEqual([150, 200, 200, 200, 200]);
	});
	test("a line over the top edge runs along it, and is where it was from the second it comes back under", () => {
		const points = curve(20, [
			[0, 1240],
			[2, 90],
			[10, 50],
			[14, 250],
			[16, 210],
			[18, 190],
		]).points;
		expect(keptUnder(points, 200)).toEqual([
			{ second: 0, left: 200 },
			{ second: expect.closeTo(1.809, 3), left: 200 },
			{ second: 2, left: 90 },
			{ second: 10, left: 50 },
			{ second: 13, left: 200 },
			{ second: 14, left: 200 },
			{ second: 16, left: 200 },
			{ second: 17, left: 200 },
			{ second: 18, left: 190 },
		]);
		expect(keptUnder(STEADY.points, 150)).toEqual([...STEADY.points]);
	});
	test("a curve that starts over 1000% keeps the 100% line in the middle of its card, and its words the true number", () => {
		const given = withCurves(metricsFixture(), {
			"post-007": {
				seconds: 20,
				corners: [
					[0, 1240],
					[2, 90],
					[12, 80],
					[14, 40],
					[20, 30],
				],
			},
		});
		const reports = metricsReports(given, undefined);
		const { rows } = shownRows(given, reports, "yt-a");
		const found = pickedIn(given, rows, "youtube:post-007");
		const watch = found && cardWatch(reports, "yt-a", found);
		if (!watch || "none" in watch) throw new Error("the fixture changed");
		const html = renderToStaticMarkup(
			createElement(CardCurve, {
				watch,
				channels: [],
				second: 0,
				onSecond: () => {},
			}),
		);
		expect(html).toContain('d="M0 500H1000"');
		expect(html).toMatch(/top:50%[^>]*>100%</);
		const drawn = [...html.matchAll(/ d="(M[^"H]+)"/g)].map(([, d]) =>
			[...(d ?? "").matchAll(/[ML]\S+ (-?[\d.]+)/g)].map(([, y]) => Number(y)),
		);
		// the fill, 평소, the curve and the places where more left
		expect(drawn).toHaveLength(4);
		for (const ys of drawn) expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
		expect(drawn.map((ys) => ys[0] === 0)).toEqual([true, false, true, true]);
		expect(html).toContain("</strong> 1125% 남음");
		expect(html).toContain('aria-valuetext="0초에 1125% 남음');
	});
});

describe("the captions beside the curve", () => {
	const line = (start_seconds: number, end_seconds: number, text: string) => ({
		start_seconds,
		end_seconds,
		text,
	});
	const LINES = [
		line(0, 2, "물부터 끓입니다"),
		line(2, 4.5, "잔을 데우고"),
		line(6, 20, "천천히 붓습니다"),
	];

	test("at a second is the one that stands then, none in a gap, and at the very end the one it ends on", () => {
		expect(
			[0, 1.5, 2, 4.5, 5.5, 6, 20].map((at) => captionAt(LINES, at, 20)),
		).toEqual([
			"물부터 끓입니다",
			"물부터 끓입니다",
			"잔을 데우고",
			undefined,
			undefined,
			"천천히 붓습니다",
			"천천히 붓습니다",
		]);
	});
	test("between two seconds are all that stand there, without one that only touches the edge", () => {
		expect(captionsBetween(LINES, 1, 3)).toBe("물부터 끓입니다 잔을 데우고");
		expect(captionsBetween(LINES, 2, 4)).toBe("잔을 데우고");
		expect(captionsBetween(LINES, 4.4, 6.1)).toBe("");
	});
	test("the editor opens at the second only while the project is as long as the video", () => {
		const answer = {
			ok: true,
			post: "youtube:made-up",
		} as const;
		const project_seconds = 19.2;
		expect(captionsOf({ ...answer, lines: LINES, project_seconds })).toEqual({
			lines: LINES,
			projectSeconds: 19.2,
		});
		expect(
			captionsOf({ ...answer, none: "no_text_segments", project_seconds }),
		).toEqual({ lines: undefined, projectSeconds: 19.2 });
		for (const none of [
			"length_differs",
			"post_length_unknown",
			"project_unreadable",
			"not_published_from_a_fishcut_project",
		] as const)
			expect(captionsOf({ ...answer, none }).projectSeconds).toBeUndefined();
		expect([openWords(7.5), openWords(0), openWords(undefined)]).toEqual([
			"편집기에서 7.5초 열기",
			"편집기에서 0초 열기",
			"편집기에서 열기",
		]);
	});
	test("a second of the video is the project's own, whose length the service rounded up", () => {
		// 19.2 seconds went up as 20: the video ends where the project does
		expect(
			[0, 10, 20].map((second) => projectSecond(second, 19.2, 20)),
		).toEqual([0, 9.6, 19.2]);
	});
});

test("the made-up curves pass through their corners", () => {
	const view = watchView(
		metricsReport(
			withCurves(metricsFixture(NOW), {
				"post-004": {
					seconds: 20,
					corners: [
						[0, 120],
						[10, 60],
						[20, 30],
					],
				},
			}),
			{ now: NOW, channelId: "yt-a" },
		),
	);
	const own = view?.drawn.find((v) => v.posts[0]?.videoId === "post-004");
	const line = own && view?.curves.get(own.key);
	expect(
		line && [2, 10, 15].map((s) => Math.round(leftAt(line, s) ?? 0)),
	).toEqual([108, 60, 45]);
});
