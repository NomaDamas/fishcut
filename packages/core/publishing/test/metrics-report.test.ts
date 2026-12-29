// The numbers of the 지표 page (metrics-report.ts), with a fixed `now` and invented channels and titles.
import { describe, expect, test } from "bun:test";
import type { ChannelStat } from "../analysis.ts";
import {
	buildPublishingMetricsRead,
	type ChannelMetricVideo,
	type MetricName,
	type PublishingMetricsRead,
} from "../metrics-read.ts";
import {
	followerGrowth,
	inPeriod,
	isCounted,
	median,
	metricsReport,
	postingCadence,
	type ReportVideo,
	watchTop,
} from "../metrics-report.ts";
import type { Channel, Privacy, PublishRecord } from "../types.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

describe("the basics", () => {
	test("the median is the one in the middle or the mean of the two there", () => {
		expect(median([])).toBeUndefined();
		expect(median([5])).toBe(5);
		expect(median([9, 1, 5])).toBe(5);
		expect(median([4, 1, 100, 2])).toBe(3);
	});
	test("public and unknown videos count, unlisted and private ones do not", () => {
		const counted = (visibility: ChannelMetricVideo["visibility"]) =>
			isCounted({ visibility });
		expect(counted("public")).toBe(true);
		expect(counted("unknown")).toBe(true);
		expect(counted("unlisted")).toBe(false);
		expect(counted("private")).toBe(false);
	});
	test("the period starts at its cutoff, and a cutoff of 0 has no start", () => {
		const cutoff = NOW - 7 * DAY;
		expect(inPeriod({ publishedAt: ago(7) }, cutoff)).toBe(true);
		expect(
			inPeriod({ publishedAt: new Date(cutoff - 1).toISOString() }, cutoff),
		).toBe(false);
		expect(inPeriod({ publishedAt: "2001-01-01T00:00:00Z" }, 0)).toBe(true);
	});
});

// ---- the report

type ChannelId = "ig" | "yt" | "tt";
const PLATFORM = { ig: "instagram", yt: "youtube", tt: "tiktok" } as const;
type Post = {
	on: ChannelId;
	title: string;
	/** Days since it went up. */
	age: number;
	values?: Partial<Record<MetricName, number>>;
	/** Readings of several days, oldest first, in place of `values`. */
	readings?: readonly (readonly [
		daysAgo: number,
		values: Partial<Record<MetricName, number>>,
	])[];
	project?: string;
	privacy?: Privacy;
	/** The stored curve of the video, through these [second, percent left] corners, and its length. */
	curve?: { seconds: number; corners: readonly (readonly [number, number])[] };
};

/** A metrics answer made of publish records; a post's id is `p<its place in the list>`. */
function answer(
	posts: readonly Post[],
	stats: Partial<Record<ChannelId, ChannelStat[]>> = {},
	connected: Partial<Record<ChannelId, boolean>> = {},
): PublishingMetricsRead {
	const channels = (["ig", "yt", "tt"] as const).map(
		(id): Channel & { connected: boolean } => ({
			id,
			platform: PLATFORM[id],
			name: id,
			createdAt: ago(400),
			connected: connected[id] ?? true,
		}),
	);
	const records = posts.map(
		(post, i): PublishRecord => ({
			id: `p${i}`,
			project: post.project ?? "",
			channelId: post.on,
			platform: PLATFORM[post.on],
			filename: "x.mp4",
			sha256: `p${i}`,
			bytes: 1,
			title: post.title,
			privacy: post.privacy ?? "public",
			postId: `p${i}`,
			status: "complete",
			approval: "a",
			createdAt: ago(post.age),
		}),
	);
	const snapshots = Object.fromEntries(
		posts.map((post, i) => [
			`p${i}`,
			(post.readings ?? (post.values ? [[0, post.values] as const] : [])).map(
				([daysAgo, values]) => ({
					recordId: `p${i}`,
					platform: PLATFORM[post.on],
					fetchedAt: ago(daysAgo),
					values,
					gaps: [],
				}),
			),
		]),
	);
	return buildPublishingMetricsRead(
		channels,
		records,
		snapshots,
		{
			version: 1,
			channels: (["ig", "yt", "tt"] as const).map((channelId) => ({
				channelId,
				videos: posts.flatMap((post, i) =>
					post.on === channelId && post.curve ? [curved(post, i)] : [],
				),
				stats: stats[channelId] ?? [],
				errors: [],
			})),
			unmapped: [],
		},
		(folder) => ({ key: folder }),
	);
}

/** The channel analysis row of a post that has a curve. */
function curved(post: Post, i: number) {
	const { seconds, corners } = post.curve ?? { seconds: 0, corners: [] };
	return {
		id: `${PLATFORM[post.on]}:p${i}`,
		platform: PLATFORM[post.on],
		videoId: `p${i}`,
		channelId: post.on,
		title: post.title,
		publishedAt: ago(post.age),
		seenAt: ago(0),
		durationSeconds: seconds,
		observations: [],
		retention: [
			{
				fetchedAt: ago(0),
				points: corners.map(([second, left]) => ({
					elapsed: second / seconds,
					ratio: left / 100,
				})),
			},
		],
	};
}

/** The post ids of each video, as `p0+p2`. */
const grouped = (videos: readonly ReportVideo[]) =>
	videos.map((video) =>
		video.posts
			.map((post) => post.videoId)
			.sort()
			.join("+"),
	);
const only = <T>(list: readonly T[]): T => {
	const [first] = list;
	if (first === undefined || list.length !== 1)
		throw new Error(`expected one, got ${list.length}`);
	return first;
};
const videoOf = (videos: readonly ReportVideo[], postId: string) => {
	const found = videos.find((v) => v.posts.some((p) => p.videoId === postId));
	if (!found) throw new Error(`no video holds ${postId}`);
	return found;
};
const all = { now: NOW };
const last = (days: number) => ({ now: NOW, days });
/** `views` videos of their own, 30 days apart from today's, for a usual value. */
const past = (on: ChannelId, views: readonly number[], name = "old"): Post[] =>
	views.map((v, i) => ({
		on,
		title: `${name} ${i}`,
		age: 100 + i,
		values: { views: v },
	}));

describe("one video out of several posts", () => {
	test("the same title is one video whatever its hashtags, case, spaces and marks", () => {
		const { videos } = metricsReport(
			answer([
				{ on: "ig", title: "종이배 접기! #shorts #craft", age: 3 },
				{ on: "yt", title: "종이배접기", age: 2 },
				{ on: "tt", title: "Paper Boat", age: 2 },
				{ on: "yt", title: "paper  boat 🚣 #diy", age: 1 },
			]),
			all,
		);
		expect(grouped(videos)).toEqual(["p0+p1", "p2+p3"]);
	});
	test("Korean titles that differ stay apart, whatever digits and Latin letters they share", () => {
		const { videos } = metricsReport(
			answer([
				{ on: "ig", title: "고양이 1편", age: 3 },
				{ on: "yt", title: "강아지 1편", age: 2 },
			]),
			all,
		);
		expect(grouped(videos)).toEqual(["p0", "p1"]);
	});
	test("a title of hashtags, emoji or nothing joins no posts", () => {
		const { videos } = metricsReport(
			answer([
				{ on: "ig", title: "#shorts", age: 6 },
				{ on: "yt", title: "#shorts", age: 5 },
				{ on: "ig", title: "❤️🔥", age: 4 },
				{ on: "yt", title: "❤️🔥", age: 3 },
				{ on: "ig", title: "", age: 2 },
				{ on: "yt", title: "", age: 1 },
			]),
			all,
		);
		expect(videos).toHaveLength(6);
	});
	const bridge: Post[] = [
		{ on: "ig", title: "first cut", age: 20, project: "one" },
		{ on: "yt", title: "second cut", age: 10, project: "one" },
		{ on: "tt", title: "Second Cut!", age: 2 },
	];
	test("a project and a title chain into one video", () => {
		expect(grouped(metricsReport(answer(bridge), all).videos)).toEqual([
			"p0+p1+p2",
		]);
	});
	test("only the chosen channels and period are grouped, so a link outside them joins nothing", () => {
		const unlinked: Post[] = [
			{ on: "ig", title: "first cut", age: 2, project: "one" },
			{ on: "yt", title: "second cut", age: 40, project: "one" },
			{ on: "ig", title: "second cut", age: 3 },
		];
		expect(grouped(metricsReport(answer(unlinked), all).videos)).toEqual([
			"p0+p1+p2",
		]);
		expect(grouped(metricsReport(answer(unlinked), last(28)).videos)).toEqual([
			"p2",
			"p0",
		]);
		expect(
			grouped(
				metricsReport(answer(unlinked), { now: NOW, channelId: "ig" }).videos,
			),
		).toEqual(["p2", "p0"]);
	});
	test("a video partly on the chosen channel has that channel's numbers only", () => {
		const posts: Post[] = [
			{ on: "ig", title: "both", age: 3, values: { views: 10, likes: 1 } },
			{ on: "yt", title: "both", age: 2, values: { views: 90, likes: 5 } },
		];
		const video = only(
			metricsReport(answer(posts), { now: NOW, channelId: "ig" }).videos,
		);
		expect(video.values.views).toEqual({ value: 10, posts: 1 });
		expect(video.values.likes).toEqual({ value: 1, posts: 1 });
	});
	test("its title and trail are the most viewed post's, its date the first post's, oldest video first", () => {
		const { videos } = metricsReport(
			answer([
				{ on: "ig", title: "later one", age: 1 },
				{ on: "ig", title: "Small title", age: 9, values: { views: 5 } },
				{ on: "yt", title: "small title", age: 8, values: { views: 50 } },
			]),
			all,
		);
		expect(videos.map((v) => v.title)).toEqual(["small title", "later one"]);
		const video = videoOf(videos, "p1");
		expect(video.publishedAt).toBe(ago(9));
		expect(video.key).toBe("instagram:p1");
		expect(video.trail).toEqual([{ at: ago(0), views: 50 }]);
		expect(video.posts.map((p) => p.videoId)).toEqual(["p1", "p2"]);
	});
	test("it has the project of its most viewed post that has one", () => {
		const video = only(
			metricsReport(
				answer([
					{ on: "ig", title: "t", age: 3, project: "a", values: { views: 1 } },
					{ on: "yt", title: "t", age: 2, project: "b", values: { views: 9 } },
					{ on: "tt", title: "t", age: 1, values: { views: 99 } },
				]),
				all,
			).videos,
		);
		expect(video.project).toEqual({ key: "b" });
	});
});

describe("the numbers of one video", () => {
	const values = (posts: readonly Post[]) =>
		only(
			metricsReport(answer(posts.map((p) => ({ ...p, title: "same" }))), all)
				.videos,
		).values;
	const post = (on: ChannelId, v?: Post["values"]): Post => ({
		on,
		title: "",
		age: 3,
		...(v ? { values: v } : {}),
	});

	test("counts add up and say how many posts gave them; a number nobody gave is absent", () => {
		const sum = values([
			post("ig", { views: 10, likes: 2, saves: 0 }),
			post("yt", { views: 30 }),
			post("tt"),
		]);
		expect(sum.views).toEqual({ value: 40, posts: 2 });
		expect(sum.likes).toEqual({ value: 2, posts: 1 });
		expect(sum.saves).toEqual({ value: 0, posts: 1 });
		expect(sum.shares).toBeUndefined();
		expect(sum.shareRate).toBeUndefined();
	});
	test("watch time is in seconds, whether a service gave seconds or minutes", () => {
		expect(
			values([
				post("ig", { watchTotalSeconds: 30 }),
				post("yt", { watchMinutes: 2 }),
			]).watchTotalSeconds,
		).toEqual({ value: 150, posts: 2 });
	});
	test("a ratio weighs each post by its views", () => {
		expect(
			values([
				post("ig", { views: 100, avgWatchSeconds: 10 }),
				post("tt", { views: 300, avgWatchSeconds: 2 }),
			]).avgWatchSeconds,
		).toEqual({ value: 4, posts: 2 });
	});
	test("a post with 0 views enters no skip, retention, completion or average watch", () => {
		const combined = values([
			post("ig", { views: 0, skipRate: 0, avgWatchSeconds: 0 }),
			post("ig", { views: 100, skipRate: 40, avgWatchSeconds: 6 }),
			post("yt", { views: 0, retentionPercent: 0, completionPercent: 0 }),
		]);
		expect(combined.skipRate).toEqual({ value: 40, posts: 1 });
		expect(combined.avgWatchSeconds).toEqual({ value: 6, posts: 1 });
		expect(combined.retentionPercent).toBeUndefined();
		expect(combined.completionPercent).toBeUndefined();
	});
	test("a ratio of one post stands without its views; among several, one without views has no weight", () => {
		expect(values([post("ig", { skipRate: 40 })]).skipRate).toEqual({
			value: 40,
			posts: 1,
		});
		expect(
			values([
				post("ig", { skipRate: 40 }),
				post("ig", { views: 10, skipRate: 20 }),
			]).skipRate,
		).toEqual({ value: 20, posts: 1 });
		expect(
			values([post("ig", { skipRate: 40 }), post("ig", { skipRate: 20 })])
				.skipRate,
		).toBeUndefined();
	});
	test("the share rate is all shares over all reach (Instagram) or views (the others)", () => {
		const combined = values([
			post("ig", { views: 5000, reach: 100, shares: 3 }),
			post("yt", { views: 300, shares: 1 }),
			// no reach to divide by: not in the rate, its shares still add up
			post("ig", { views: 900, shares: 7 }),
		]);
		expect(combined.shareRate).toEqual({ value: 0.01, posts: 2 });
		expect(combined.shares).toEqual({ value: 11, posts: 3 });
	});
});

describe("초반 넘김 and 끝까지 남음", () => {
	const only1 = (posts: readonly Post[]) =>
		only(
			metricsReport(answer(posts.map((p) => ({ ...p, title: "same" }))), all)
				.videos,
		).values;
	const yt = (values: Post["values"]): Post => ({
		on: "yt",
		title: "",
		age: 3,
		values,
	});

	test("초반 넘김 is what one report's views lost, not the public count", () => {
		const values = only1([
			yt({ views: 500, reportedViews: 200, engagedViews: 150 }),
		]);
		expect(values.earlySkipPercent).toEqual({ value: 25, posts: 1 });
		expect(values).not.toHaveProperty("reportedViews");
	});
	// a reading is one report: the views of one and the engaged views of a later one make a ratio of neither
	test("both numbers are of one reading, the newest that has the two", () => {
		const read = (readings: Post["readings"]) =>
			only1([{ ...yt(undefined), readings }]).earlySkipPercent;
		expect(
			read([
				[3, { reportedViews: 1000, engagedViews: 700 }],
				[1, { engagedViews: 990 }],
			])?.value,
		).toBeCloseTo(30);
		expect(
			read([
				[3, { reportedViews: 1000, engagedViews: 700 }],
				[1, { reportedViews: 2000, engagedViews: 1000 }],
			])?.value,
		).toBeCloseTo(50);
		expect(
			read([
				[3, { reportedViews: 1000 }],
				[1, { engagedViews: 700 }],
			]),
		).toBeUndefined();
	});
	test("several posts add up before they are divided", () => {
		expect(
			only1([
				yt({ reportedViews: 200, engagedViews: 150 }),
				yt({ reportedViews: 100, engagedViews: 40 }),
			]).earlySkipPercent,
		).toEqual({ value: 100 * (1 - 190 / 300), posts: 2 });
	});
	test("a post counts with both numbers, some views and no more engaged than viewed", () => {
		for (const values of [
			{ views: 500, engagedViews: 150 },
			{ views: 500, reportedViews: 200 },
			{ reportedViews: 0, engagedViews: 0 },
			{ reportedViews: 100, engagedViews: 101 },
		])
			expect(only1([yt(values)]).earlySkipPercent).toBeUndefined();
		expect(
			only1([
				yt({ reportedViews: 100, engagedViews: 100 }),
				yt({ views: 900, engagedViews: 9 }),
			]).earlySkipPercent,
		).toEqual({ value: 0, posts: 1 });
	});
	const ending = (end: number, seconds = 20): Post["curve"] => ({
		seconds,
		corners: [
			[0, 100],
			[seconds, end],
		],
	});
	test("끝까지 남음 is the end of the video's curve", () => {
		const read = (curve: Post["curve"], views = 1000) =>
			only1([{ ...yt({ views }), curve }]).leftAtEndPercent;
		expect(read(ending(40))).toEqual({ value: 40, posts: 1 });
		expect(
			read({
				seconds: 20,
				corners: [
					[0, 100],
					[18, 40],
				],
			}),
		).toBeUndefined();
		expect(read(ending(40), 99)).toBeUndefined();
	});
	test("both are bad in the worse quarter: much skipped, few left at the end", () => {
		const posts: Post[] = [90, 80, 70, 60, 20].map((engaged, i) => ({
			on: "yt",
			title: `video ${i}`,
			age: 3,
			values: { views: 1000, reportedViews: 100, engagedViews: engaged },
			curve: ending([50, 40, 30, 20, 5][i] ?? 0),
		}));
		const { videos, usual } = metricsReport(answer(posts), all);
		expect(usual.earlySkipPercent).toEqual({
			median: expect.closeTo(30),
			badQuarter: expect.closeTo(40),
			videos: 5,
		});
		expect(usual.leftAtEndPercent).toEqual({
			median: 30,
			badQuarter: 20,
			videos: 5,
		});
		const weak = (title: string) =>
			videos.find((video) => video.title === title)?.weak;
		expect(weak("video 4")).toEqual(["earlySkipPercent", "leftAtEndPercent"]);
		expect(weak("video 3")).toEqual(["earlySkipPercent", "leftAtEndPercent"]);
		expect(weak("video 0")).toEqual([]);
	});
});

describe("the numbers of the 「시청 유지」 view", () => {
	type Numbers = readonly [
		views: number,
		skipped: number,
		at10: number,
		end: number,
		kept: number,
		watched: number,
	];
	const video = (title: string, age: number, numbers: Numbers): Post => {
		const [views, skipped, at10, end, kept, watched] = numbers;
		return {
			on: "yt",
			title,
			age,
			values: {
				views,
				reportedViews: 100,
				engagedViews: 100 - skipped,
				retentionPercent: kept,
				avgWatchSeconds: watched,
			},
			curve: {
				seconds: 30,
				corners: [
					[0, 100],
					[10, at10],
					[30, end],
				],
			},
		};
	};
	const posts: Post[] = [
		...[60, 70, 80, 90].map((at10, i) =>
			video(`old ${i}`, 100 + i, [100 * (i + 1), 10, at10, 30, 10, 5]),
		),
		video("a", 3, [1000, 20, 50, 20, 40, 10]),
		video("b", 2, [2000, 40, 70, 40, 60, 20]),
		video("today", 0.5, [9000, 90, 5, 1, 99, 99]),
	];

	test("the period's day-old videos, each beside 평소 of every date", () => {
		const report = metricsReport(answer(posts), {
			...last(7),
			channelId: "yt",
		});
		const top = watchTop(report, NOW);
		const rounded = Object.fromEntries(
			Object.entries(top).map(([name, its]) => [
				name,
				[its.value, its.videos, its.usual].map((n) =>
					n === undefined ? n : Math.round(n * 10) / 10,
				),
			]),
		);
		expect(rounded).toEqual({
			medianViews: [1500, 2, 350],
			earlySkipPercent: [30, 2, 10],
			leftAt10: [60, 2, 70],
			leftAtEndPercent: [30, 2, 30],
			retentionPercent: [50, 2, 10],
			avgWatchSeconds: [15, 2, 5],
		});
	});
	// the graph and the table of every channel hold the videos on YouTube alone, and so do the numbers over them
	test("of every channel are of the videos on YouTube only, the value and 평소 alike", () => {
		const elsewhere: Post[] = [3, 4, 100, 101, 102].map((age, i) => ({
			on: i % 2 ? "tt" : "ig",
			title: `reel ${i}`,
			age,
			values: { views: 90000, avgWatchSeconds: 60 },
		}));
		const read = answer([...posts, ...elsewhere]);
		const top = (channelId?: string) =>
			watchTop(
				metricsReport(read, {
					...last(7),
					...(channelId ? { channelId } : {}),
				}),
				NOW,
			);
		expect(top().medianViews).toEqual({ value: 1500, videos: 2, usual: 350 });
		expect(top()).toEqual(top("yt"));
	});
	test("without curves there is nothing at 10 seconds", () => {
		const report = metricsReport(
			answer([{ on: "ig", title: "a", age: 3, values: { views: 500 } }]),
			all,
		);
		expect(watchTop(report, NOW).leftAt10).toEqual({
			value: undefined,
			videos: 0,
			usual: undefined,
		});
	});
});

describe("평소 and the judgement", () => {
	test("평소 is the median of the chosen channels' videos over all time, grouped, with the bad quarter", () => {
		const posts: Post[] = [
			...past("ig", [10, 20, 30, 40]),
			// one video of two posts: 50, not 25 and 25
			{ on: "ig", title: "twice", age: 90, values: { views: 25 } },
			{ on: "yt", title: "twice", age: 90, values: { views: 25 } },
		];
		const whole = metricsReport(answer(posts), last(7));
		expect(whole.videos).toEqual([]);
		expect(whole.usual.views).toEqual({
			median: 30,
			badQuarter: 20,
			videos: 5,
		});
		const instagram = metricsReport(answer(posts), {
			...last(7),
			channelId: "ig",
		});
		expect(instagram.usual.views).toEqual({
			median: 25,
			badQuarter: 20,
			videos: 5,
		});
		const youtube = metricsReport(answer(posts), {
			...last(7),
			channelId: "yt",
		});
		expect(youtube.usual.views).toBeUndefined();
	});
	test("it says which videos 평소 is made of: every date, a day old, counted", () => {
		const { usualVideos } = metricsReport(
			answer([
				{ on: "ig", title: "long ago", age: 100 },
				{ on: "ig", title: "yesterday", age: 1 },
				{ on: "ig", title: "today", age: 0.5 },
				{ on: "ig", title: "mine", age: 3, privacy: "private" },
				{ on: "yt", title: "another channel", age: 3 },
			]),
			{ ...last(7), channelId: "ig" },
		);
		expect(usualVideos.map((video) => video.title)).toEqual([
			"long ago",
			"yesterday",
		]);
	});
	test("a quarter falls between two videos by linear interpolation", () => {
		const { usual } = metricsReport(answer(past("ig", [10, 20, 30, 40])), all);
		expect(usual.views).toEqual({ median: 25, badQuarter: 17.5, videos: 4 });
	});
	test("low is half of 평소 or less, high twice or more, a real 0 is 0배 and low", () => {
		const fresh = (title: string, views?: number): Post => ({
			on: "ig",
			title,
			age: 3,
			...(views === undefined ? {} : { values: { views } }),
		});
		const { videos, tones } = metricsReport(
			answer([
				...past("ig", [100, 100, 100, 100, 100, 100, 100, 100, 100]),
				fresh("half", 50),
				fresh("more", 51),
				fresh("less", 199),
				fresh("twice", 200),
				fresh("none", 0),
				fresh("unread"),
			]),
			last(7),
		);
		const judged = Object.fromEntries(
			videos.map((v) => [v.title, [v.multiple, v.tone]]),
		);
		expect(judged).toEqual({
			half: [0.5, "low"],
			more: [0.51, "middle"],
			less: [1.99, "middle"],
			twice: [2, "high"],
			none: [0, "low"],
			unread: [undefined, "unread"],
		});
		expect(videos.find((v) => v.title === "none")?.weak).toEqual(["views"]);
		expect(videos.find((v) => v.title === "twice")?.weak).toEqual([]);
		expect(tones).toEqual({
			low: { videos: 2, share: 0.4 },
			middle: { videos: 2, share: 0.4 },
			high: { videos: 1, share: 0.2 },
		});
	});
	test("without four videos, or with a 평소 of 0, a read video is not judged", () => {
		for (const views of [
			[10, 20, 30],
			[0, 0, 0, 0],
		]) {
			const { videos, tones } = metricsReport(answer(past("ig", views)), all);
			expect(videos.map((v) => v.tone)).toEqual(views.map(() => "no-usual"));
			expect(videos.map((v) => v.multiple)).toEqual(views.map(() => undefined));
			expect(tones.low).toEqual({ videos: 0, share: undefined });
		}
	});
	test("under 24 hours a video is not judged and is out of 평소 and the median, and in the total and the count", () => {
		const posts: Post[] = [
			...past("ig", [10, 10, 10, 10]),
			{ on: "ig", title: "today", age: 0.5, values: { views: 1000 } },
			{ on: "ig", title: "a day", age: 1, values: { views: 30 } },
		];
		const report = metricsReport(answer(posts), last(7));
		expect(report.videos.map((v) => [v.title, v.tone, v.multiple])).toEqual([
			["a day", "high", 3],
			["today", "new", 100],
		]);
		expect(report.usual.views?.videos).toBe(5);
		expect(report.usual.views?.median).toBe(10);
		expect(report.top.medianViews).toEqual({
			value: 30,
			videos: 1,
			usual: 10,
		});
		expect(report.top.views).toEqual({ value: 1030, posts: 2, of: 2 });
		expect(report.top.videos).toBe(2);
	});
	test("a video under 24 hours old keeps its multiple and has no bad number, its views read or not", () => {
		const posts: Post[] = [
			...[10, 20, 30, 40].map((skipRate, i) => ({
				on: "ig" as const,
				title: `old ${i}`,
				age: 60 + i,
				values: { views: 100, skipRate },
			})),
			{
				on: "ig",
				title: "today",
				age: 0.5,
				values: { views: 10, skipRate: 90 },
			},
			// views not read: under a day old or not, it is unread
			{ on: "ig", title: "blank", age: 0.5, values: { skipRate: 90 } },
			// a day old, with no views read: its skip is judged all the same
			{ on: "ig", title: "old blank", age: 3, values: { skipRate: 90 } },
		];
		const { videos } = metricsReport(answer(posts), last(7));
		expect(videos.map((v) => [v.title, v.tone, v.multiple, v.weak])).toEqual([
			["old blank", "unread", undefined, ["skipRate"]],
			["today", "new", 0.1, []],
			["blank", "unread", undefined, []],
		]);
	});
	test("the first post of the chosen range says how old a video is, and all its views add up", () => {
		const posts: Post[] = [
			{ on: "ig", title: "again", age: 3, values: { views: 1 } },
			{ on: "yt", title: "again", age: 0.2, values: { views: 2 } },
		];
		const whole = only(metricsReport(answer(posts), all).videos);
		expect([whole.tone, whole.values.views?.value]).toEqual(["no-usual", 3]);
		const youtube = only(
			metricsReport(answer(posts), { now: NOW, channelId: "yt" }).videos,
		);
		expect(youtube.tone).toBe("new");
	});
	test("a number is bad in the bad quarter of 평소 and worse than it", () => {
		const rates = (
			title: string,
			age: number,
			skipRate: number,
			retentionPercent: number,
		): Post => ({
			on: "ig",
			title,
			age,
			values: { views: 100, skipRate, retentionPercent },
		});
		const posts = [
			rates("a", 50, 10, 90),
			rates("b", 51, 20, 80),
			rates("c", 52, 30, 70),
			rates("d", 53, 40, 60),
			rates("e", 54, 50, 50),
		];
		const { videos, usual } = metricsReport(answer(posts), all);
		expect(usual.skipRate).toEqual({ median: 30, badQuarter: 40, videos: 5 });
		expect(usual.retentionPercent).toEqual({
			median: 70,
			badQuarter: 60,
			videos: 5,
		});
		expect(Object.fromEntries(videos.map((v) => [v.title, v.weak]))).toEqual({
			a: [],
			b: [],
			c: [],
			d: ["skipRate", "retentionPercent"],
			e: ["skipRate", "retentionPercent"],
		});
		// every video the same: in the quarter, not worse than 평소
		const flat = metricsReport(
			answer(["a", "b", "c", "d"].map((t, i) => rates(t, 50 + i, 30, 70))),
			all,
		);
		expect(flat.videos.flatMap((v) => v.weak)).toEqual([]);
	});
	test("average watch has a 평소 to compare and is never bad; completion has neither", () => {
		const posts = [60, 50, 40, 30, 1].map(
			(seconds, i): Post => ({
				on: "tt",
				title: `clip ${i}`,
				age: 50 + i,
				values: {
					views: 100,
					avgWatchSeconds: seconds,
					completionPercent: seconds,
				},
			}),
		);
		const { videos, usual } = metricsReport(answer(posts), all);
		expect(usual.avgWatchSeconds).toEqual({ median: 40, videos: 5 });
		expect(Object.keys(usual).sort()).toEqual(["avgWatchSeconds", "views"]);
		expect(videos.flatMap((v) => v.weak)).toEqual([]);
	});
	test("private and unlisted posts are in no video and no number, and are listed apart", () => {
		const report = metricsReport(
			answer([
				{ on: "yt", title: "seen", age: 3, values: { views: 5 } },
				{
					on: "yt",
					title: "seen",
					age: 3,
					privacy: "private",
					values: { views: 100 },
				},
				{ on: "yt", title: "old", age: 40, privacy: "unlisted" },
			]),
			last(28),
		);
		expect(grouped(report.videos)).toEqual(["p0"]);
		expect(grouped(report.uncounted as readonly ReportVideo[])).toEqual(["p1"]);
		expect(only(report.uncounted).values.views).toEqual({
			value: 100,
			posts: 1,
		});
		expect(report.top.views).toEqual({ value: 5, posts: 1, of: 1 });
		expect(report.top.unknown).toBe(0);
	});
	test("a post whose visibility was not recorded counts, and the top row says how many there are", () => {
		const data = answer([
			{ on: "yt", title: "a", age: 3 },
			{ on: "yt", title: "b", age: 2 },
		]);
		const [record] = data.channels.find((c) => c.id === "yt")?.records ?? [];
		if (!record) throw new Error("no record");
		Object.assign(record, { privacy: undefined });
		const report = metricsReport(data, all);
		expect(report.top.unknown).toBe(1);
		expect(report.top.videos).toBe(2);
	});
});

describe("the top row", () => {
	test("the views of the period and of the period before it", () => {
		const posts: Post[] = [
			{ on: "ig", title: "a", age: 1, values: { views: 10 } },
			{ on: "ig", title: "b", age: 2 },
			{ on: "ig", title: "c", age: 8, values: { views: 7 } },
			{ on: "ig", title: "d", age: 30, values: { views: 1 } },
		];
		const week = metricsReport(answer(posts), last(7)).top;
		expect(week.views).toEqual({ value: 10, posts: 1, of: 2 });
		expect(week.before).toEqual({ value: 7, posts: 1, of: 1 });
		const whole = metricsReport(answer(posts), all).top;
		expect(whole.views).toEqual({ value: 18, posts: 3, of: 4 });
		expect(whole.before).toBeUndefined();
	});
	test("no post is 0 views, posts whose views could not be read are unknown", () => {
		const posts: Post[] = [{ on: "ig", title: "a", age: 2 }];
		const top = metricsReport(answer(posts), last(7)).top;
		expect(top.views).toEqual({ value: undefined, posts: 0, of: 1 });
		expect(top.before).toEqual({ value: 0, posts: 0, of: 0 });
		expect(top.medianViews).toEqual({
			value: undefined,
			videos: 0,
			usual: undefined,
		});
	});
	test("where no post was ever read, the views are unknown, not 0", () => {
		const unknown = { value: undefined, posts: 0, of: 0 };
		const top = metricsReport(answer([]), last(7)).top;
		expect(top.views).toEqual(unknown);
		expect(top.before).toEqual(unknown);
	});
	test("주당 게시 counts videos, not posts, and 마지막 게시 looks past the period", () => {
		const posts: Post[] = [
			{ on: "ig", title: "a", age: 10 },
			{ on: "yt", title: "a", age: 10 },
			{ on: "ig", title: "b", age: 17 },
		];
		const top = metricsReport(answer(posts), last(28)).top;
		expect([top.videos, top.posts]).toEqual([2, 3]);
		expect(top.cadence).toEqual({ perWeek: 0.5, lastDaysAgo: 10 });
		expect(metricsReport(answer(posts), last(7)).top.cadence).toEqual({
			perWeek: 0,
			lastDaysAgo: 10,
		});
	});
	test("마지막 게시 is the newest of the chosen channels", () => {
		const posts: Post[] = [
			{ on: "yt", title: "a", age: 9 },
			{ on: "tt", title: "b", age: 3 },
			{ on: "tt", title: "c", age: 30 },
		];
		const lastPost = (query: Parameters<typeof metricsReport>[1]) =>
			metricsReport(answer(posts), query).top.cadence.lastDaysAgo;
		expect(lastPost(last(7))).toBe(3);
		expect(lastPost({ ...last(7), channelId: "yt" })).toBe(9);
	});
	test("팔로워 순증 adds the chosen channels, and a video on two of them counts once", () => {
		const reading = (daysAgo: number, followers: number) => ({
			fetchedAt: ago(daysAgo),
			followers,
		});
		const data = answer(
			[
				{ on: "ig", title: "a", age: 2 },
				{ on: "yt", title: "a", age: 2 },
			],
			{
				ig: [reading(10, 100), reading(0, 104)],
				yt: [reading(10, 50), reading(0, 52)],
			},
		);
		expect(metricsReport(data, last(7)).top.followers).toMatchObject({
			gain: 6,
			channels: 2,
			of: 3,
			perVideo: 6,
		});
		expect(
			metricsReport(data, { ...last(7), channelId: "yt" }).top.followers,
		).toMatchObject({ gain: 2, channels: 1, of: 1, perVideo: 2 });
	});
	test("one chosen channel says how many follow it at its newest reading; several channels, none and a hidden one do not (#336)", () => {
		const reading = (daysAgo: number, followers?: number) => ({
			fetchedAt: ago(daysAgo),
			...(followers === undefined ? {} : { followers }),
		});
		const posts: Post[] = [{ on: "ig", title: "a", age: 2 }];
		const stats = {
			// the newest reading gave no count: the newest one that did is the number
			ig: [reading(10, 100), reading(1, 104), reading(0)],
			yt: [reading(1, 18)],
		};
		const data = answer(posts, stats);
		const followers = (channelId?: ChannelId, from = data) =>
			metricsReport(from, { ...last(7), channelId }).top.followers;
		expect(followers("ig")).toMatchObject({ gain: 4, current: 104 });
		expect(followers("yt")).toMatchObject({ gain: undefined, current: 18 });
		expect(followers("tt")).not.toHaveProperty("current");
		expect(followers()).not.toHaveProperty("current");
		const hidden = answer(posts, stats, { yt: false });
		expect(followers("yt", hidden)).not.toHaveProperty("current");
	});
	const quality: Post[] = [
		...[10, 20, 30, 40].map((n, i) => ({
			on: "ig" as const,
			title: `old ig ${i}`,
			age: 60 + i,
			values: { views: 100, skipRate: n, reach: 100, shares: n / 10 },
		})),
		{
			on: "ig",
			title: "new ig",
			age: 2,
			values: { views: 100, skipRate: 70, reach: 100, shares: 6 },
		},
		{ on: "yt", title: "yt", age: 2, values: { retentionPercent: 55 } },
		{ on: "tt", title: "tt", age: 2, values: { completionPercent: 55 } },
	];
	test("one channel: its skip (Instagram) or retention (YouTube) and its share rate, each beside 평소", () => {
		const one = (channelId: ChannelId) =>
			metricsReport(answer(quality), { ...last(7), channelId }).top;
		expect(one("ig").skipRate).toEqual({ value: 70, videos: 1, usual: 30 });
		expect(one("ig").shareRate).toEqual({
			value: 0.06,
			videos: 1,
			usual: 0.03,
		});
		expect(one("ig").retentionPercent).toBeUndefined();
		expect(one("yt").retentionPercent).toEqual({
			value: 55,
			videos: 1,
			usual: undefined,
		});
		expect(one("yt").skipRate).toBeUndefined();
		expect(one("tt").skipRate).toBeUndefined();
		expect(one("tt").retentionPercent).toBeUndefined();
		expect(one("tt").shareRate).toEqual({
			value: undefined,
			videos: 0,
			usual: undefined,
		});
	});
	test("several channels show none of the three", () => {
		const top = metricsReport(answer(quality), last(7)).top;
		expect([top.skipRate, top.retentionPercent, top.shareRate]).toEqual([
			undefined,
			undefined,
			undefined,
		]);
	});
	test("over all time the number is the 평소 itself", () => {
		const { top } = metricsReport(answer(quality), {
			now: NOW,
			channelId: "ig",
		});
		expect(top.medianViews.value).toBe(top.medianViews.usual);
		expect(top.skipRate?.value).toBe(top.skipRate?.usual);
		expect(top.shareRate?.value).toBe(top.shareRate?.usual);
	});
});

describe("channels that give nothing", () => {
	test("a YouTube channel without its token and an unknown channel add no video", () => {
		const posts: Post[] = [{ on: "yt", title: "a", age: 2 }];
		const withheld = answer(posts, {}, { yt: false });
		expect(metricsReport(withheld, all).videos).toEqual([]);
		expect(metricsReport(withheld, all).top.followers.of).toBe(2);
		expect(
			metricsReport(answer(posts), { now: NOW, channelId: "nope" }).videos,
		).toEqual([]);
	});
});

const day = (daysAgo: number) => ({ publishedAt: ago(daysAgo) });
const period = (days: number) => ({ cutoff: NOW - days * DAY, now: NOW });

describe("주당 게시", () => {
	test("is the videos over the weeks of the period", () => {
		const videos = [day(1), day(8), day(15), day(22)];
		expect(postingCadence(videos, videos, period(28))).toEqual({
			perWeek: 1,
			lastDaysAgo: 1,
		});
	});
	test("over all time it is the span from the oldest video to now, and never under a week", () => {
		const videos = [day(1), day(7), day(14)];
		const whole = { cutoff: 0, now: NOW };
		expect(postingCadence(videos, videos, whole).perWeek).toBe(1.5);
		expect(postingCadence([day(0)], [day(0)], whole)).toEqual({
			perWeek: 1,
			lastDaysAgo: 0,
		});
	});
	test("an empty period of a channel that posted before is 0, and no video at all is unknown", () => {
		expect(postingCadence([day(40)], [], period(7))).toEqual({
			perWeek: 0,
			lastDaysAgo: 40,
		});
		expect(postingCadence([], [], period(28))).toEqual({
			perWeek: undefined,
			lastDaysAgo: undefined,
		});
	});
});

describe("팔로워 순증", () => {
	const reading = (daysAgo: number, followers?: number): ChannelStat => ({
		fetchedAt: ago(daysAgo),
		...(followers === undefined ? {} : { followers }),
	});
	const channel = (stats: ChannelStat[], videos: string[] = ["a"]) => ({
		stats,
		videos,
	});
	const week = NOW - 7 * DAY;
	test("starts from the newest reading at or before the period start", () => {
		const growth = followerGrowth(
			[
				channel([
					reading(30, 100),
					reading(9, 400),
					reading(7, 500),
					reading(3, 520),
					reading(0.1, 560),
				]),
			],
			week,
		);
		expect(growth).toEqual({
			gain: 60,
			channels: 1,
			of: 1,
			perVideo: 60,
			since: null,
		});
	});
	test("without a reading before the start, begins at the first one after it and says when", () => {
		const growth = followerGrowth(
			[channel([reading(5, 40), reading(1, 49)], ["a", "b"])],
			NOW - 28 * DAY,
		);
		expect([growth.gain, growth.perVideo]).toEqual([9, 4.5]);
		expect(growth.since).toEqual({
			first: NOW - 5 * DAY,
			last: NOW - 5 * DAY,
			partly: false,
		});
	});
	test("the start dates of channels that began reading late are both said, and only some of them", () => {
		const growth = followerGrowth(
			[
				channel([reading(40, 10), reading(1, 20)]),
				channel([reading(25, 5), reading(1, 9)]),
				channel([reading(5, 5), reading(1, 9)]),
			],
			NOW - 28 * DAY,
		);
		expect(growth.since).toEqual({
			first: NOW - 25 * DAY,
			last: NOW - 5 * DAY,
			partly: true,
		});
	});
	test("over all time it starts from the first reading ever, and it can be negative", () => {
		expect(
			followerGrowth(
				[channel([reading(1, 90), reading(50, 100), reading(0.5, 130)])],
				0,
			).gain,
		).toBe(30);
		expect(
			followerGrowth([channel([reading(10, 100), reading(0.5, 88)])], week)
				.gain,
		).toBe(-12);
	});
	test("one reading, or a newest reading from before the period, is unknown, not 0", () => {
		for (const stats of [
			[reading(1, 100)],
			[reading(40, 100), reading(20, 120)],
			[reading(1), reading(2)],
			[],
		])
			expect(followerGrowth([channel(stats)], week).gain).toBeUndefined();
	});
	test("a channel without readings is left out of the sum and of the videos it is shared over", () => {
		const growth = followerGrowth(
			[
				channel([reading(10, 100), reading(2), reading(0.5, 130)], ["a", "b"]),
				channel([], ["c"]),
				channel([reading(20, 5), reading(1, 15)], ["d"]),
			],
			week,
		);
		expect(growth).toMatchObject({
			gain: 40,
			channels: 2,
			of: 3,
			perVideo: 40 / 3,
		});
	});
});

// #2792: a post gone from its channel is marked and stays in every number
describe("the mark of a post gone from its channel", () => {
	const plain = answer(
		[
			{ on: "ig", title: "first", age: 9, values: { views: 100, likes: 4 } },
			{ on: "yt", title: "first", age: 9, values: { views: 30, likes: 1 } },
			{ on: "ig", title: "never listed", age: 8 },
			{ on: "ig", title: "second", age: 6, values: { views: 500, shares: 3 } },
			{ on: "ig", title: "third", age: 4, values: { views: 80, reach: 60 } },
			{ on: "ig", title: "fourth", age: 3, values: { views: 90 } },
		],
		{ ig: [{ fetchedAt: ago(1), followers: 10 }] },
	);
	const listed = (postId: string, title: string, missing?: true) => ({
		id: `instagram:${postId}`,
		platform: "instagram" as const,
		videoId: postId,
		channelId: "ig",
		title,
		publishedAt: ago(9),
		seenAt: ago(5),
		visibility: "public" as const,
		observations: [],
		retention: [],
		...(missing ? { missing } : {}),
	});
	/** `plain` with a row for each of two posts and the list of posts that have none. */
	const withRows = (
		missing: true | undefined,
		missingPosts: string[],
	): PublishingMetricsRead => ({
		...plain,
		channel_analysis: {
			unmapped: [],
			channels: (plain.channel_analysis?.channels ?? []).map((c) =>
				c.channelId === "ig"
					? {
							...c,
							videos: [listed("p0", "first", missing), listed("p3", "second")],
							...(missingPosts.length ? { missingPosts } : {}),
						}
					: c,
			),
		},
	});
	const unmarked = (value: unknown): unknown =>
		Array.isArray(value)
			? value.map(unmarked)
			: value && typeof value === "object"
				? Object.fromEntries(
						Object.entries(value).flatMap(([key, inner]) =>
							key === "removed" || key === "missing"
								? []
								: [[key, unmarked(inner)]],
						),
					)
				: value;

	for (const days of [undefined, 7])
		test(`changes no number, order or judgement (period ${days ?? "all"})`, () => {
			const options = { now: NOW, ...(days ? { days } : {}) };
			const before = metricsReport(withRows(undefined, []), options);
			const after = metricsReport(withRows(true, ["p2"]), options);
			expect(unmarked(after)).toEqual(unmarked(before));
		});

	test("stands on a row marked missing and on a listed id without a row, and on no other post", () => {
		const report = metricsReport(withRows(true, ["p2"]), { now: NOW });
		const posts = report.videos.flatMap((v) => v.posts);
		expect(
			posts
				.filter((p) => p.removed)
				.map((p) => p.videoId)
				.sort(),
		).toEqual(["p0", "p2"]);
		// one video of two posts, one of them gone
		expect(videoOf(report.videos, "p1").posts.map((p) => p.removed)).toEqual([
			true,
			undefined,
		]);
		const unmarkedReport = metricsReport(withRows(undefined, []), { now: NOW });
		expect(
			unmarkedReport.videos.flatMap((v) => v.posts).some((p) => p.removed),
		).toBe(false);
	});
});
