// The 시청 유지율 곡선 in `publish report` (#2865), on invented videos whose curves can be read by hand.
import { expect, test } from "bun:test";
import {
	buildPublishingMetricsRead,
	type Channel,
	withNewestCurves,
} from "@fishcut/core/publishing";
import type { PublishingMetricsRead } from "@fishcut/core/publishing/metrics-read";
import type { DaemonClient } from "../src/client.ts";
import { runPublish } from "../src/publish.ts";
import {
	publishReport,
	publishReportText,
	type ReportAnswer,
	reportQuestion,
	type VideoAnswer,
	type WatchCurveAnswer,
} from "../src/publish-report.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-06-15T12:00:00Z");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

type Corners = readonly (readonly [second: number, left: number])[];
type Given = {
	id: string;
	channel: "yt" | "yt2" | "ig";
	/** Days since it went up. */
	age: number;
	seconds?: number;
	title?: string;
	visibility?: "private" | "unlisted";
	values?: Record<string, number>;
	/** Stored curves, oldest first; one with no corners is an empty report. */
	curves?: readonly Corners[];
};
const PLATFORM = {
	yt: "youtube",
	yt2: "youtube",
	ig: "instagram",
} as const;

/** A metrics answer as the daemon builds it from a channel analysis with these videos. */
function answerOf(videos: readonly Given[]): PublishingMetricsRead {
	const channels = (["yt", "yt2", "ig"] as const).map(
		(id): Channel & { connected: boolean } => ({
			id,
			platform: PLATFORM[id],
			name: id,
			createdAt: ago(400),
			connected: true,
		}),
	);
	return buildPublishingMetricsRead(
		channels,
		[],
		{},
		{
			version: 1,
			channels: channels.map((c) => ({
				channelId: c.id,
				stats: [],
				errors: [],
				videos: videos
					.filter((v) => v.channel === c.id)
					.map((v) => ({
						id: `${c.platform}:${v.id}`,
						platform: c.platform,
						videoId: v.id,
						channelId: c.id,
						title: v.title ?? v.id,
						publishedAt: ago(v.age),
						seenAt: ago(0),
						durationSeconds: v.seconds ?? 30,
						...(v.visibility ? { privacyStatus: v.visibility } : {}),
						observations: [
							{
								recordId: v.id,
								platform: c.platform,
								fetchedAt: ago(0),
								values: v.values ?? { views: 1000 },
								gaps: [],
							},
						],
						retention: (v.curves ?? []).map((corners, i) => ({
							fetchedAt: ago(10 - i),
							points: corners.map(([second, left]) => ({
								elapsed: second / (v.seconds ?? 30),
								ratio: left / 100,
							})),
						})),
					})),
			})),
			unmapped: [],
		},
	);
}

/** From 100 percent to `end` in a straight line. */
const straight = (end: number, seconds = 30): Corners => [
	[0, 100],
	[seconds, end],
];

test("the command asks for the newest curves only", async () => {
	const asked: string[] = [];
	const client = {
		requestOk: async (_method: string, path: string) => {
			asked.push(path);
			return answerOf([]);
		},
	} as unknown as DaemonClient;
	await runPublish(["report"], { report: {}, notice: () => {} }, client);
	expect(asked).toEqual(["/api/publishing/metrics?curves=newest"]);
});

// an older daemon sends every stored curve whatever it is asked
test("an answer with every curve gives the report the trimmed one does", () => {
	const full = answerOf([
		{
			id: "a",
			channel: "yt",
			age: 3,
			curves: [straight(80), straight(40), []],
		},
	]);
	const report = (answer: PublishingMetricsRead) =>
		publishReport(answer, reportQuestion({}), NOW);
	expect(report(full)).toEqual(report(withNewestCurves(full)));
	expect(report(full)).toMatchObject({
		videos: { list: [{ numbers: { left_at_end_percent: 40 } }] },
	});
});

const one = (
	videos: readonly Given[],
	values: Parameters<typeof reportQuestion>[0],
) =>
	publishReport(answerOf(videos), reportQuestion(values), NOW) as VideoAnswer;
const curveOf = (
	videos: readonly Given[],
	values: Parameters<typeof reportQuestion>[0],
) => one(videos, values).video.watch_curve;
type Told = Extract<WatchCurveAnswer, { post_id: string }>;
const told = (curve: WatchCurveAnswer) => curve as Told;

/** Four videos that lose two points a second, and one that falls 20 points between 12 and 14 seconds. */
const FALLING: Corners = [
	[0, 100],
	[12, 76],
	[14, 56],
	[30, 40],
];
const pooled = (age = 3): Given[] =>
	["a", "b", "c", "d"].map((id) => ({
		id,
		channel: "yt",
		age,
		curves: [straight(40)],
	}));
const picked: Given = { id: "p", channel: "yt", age: 3, curves: [FALLING] };

test("--video tells the percent left at its seconds beside 평소, and where more left", () => {
	const curve = told(curveOf([...pooled(), picked], { video: "youtube:p" }));
	expect(curve).toEqual({
		post_id: "youtube:p",
		channel: "yt",
		read_at: ago(10),
		length_seconds: 30,
		left_percent: (
			[
				[0, 100, 100],
				[1, 98, 98],
				[2, 96, 96],
				[3, 94, 94],
				[5, 90, 90],
				[10, 80, 80],
				[15, 55, 70],
				[20, 50, 60],
				[25, 45, 50],
				[30, 40, 40],
			] as const
		).map(([at_seconds, left, usual]) => ({ at_seconds, left, usual })),
		usual_videos: 5,
		biggest_drops: [
			{ from_seconds: 12, to_seconds: 14, lost: 20, usual_lost: 4 },
		],
	});
});

test("--video in words says the same", () => {
	const text = publishReportText(
		one([...pooled(), picked], { video: "youtube:p" }),
	);
	expect(text).toContain(
		"watch curve of youtube:p on yt, 30s, read 2026-06-05, usual from 5 videos of all channels:",
	);
	expect(text).toContain("  percent left (usual): 0s 100 (100), 1s 98 (98),");
	expect(text).toContain("15s 55 (70)");
	expect(text).toContain("  more left than usual: 12 to 14s lost 20 (usual 4)");
});

test("a curve is told as far as it goes, with no second twice", () => {
	const video = (corners: Corners) =>
		told(
			curveOf([{ id: "a", channel: "yt", age: 3, curves: [corners] }], {
				video: "youtube:a",
			}),
		);
	expect(
		video([
			[0, 100],
			[20, 60],
		]).left_percent.map((p) => [p.at_seconds, p.left]),
	).toEqual([
		[0, 100],
		[1, 98],
		[2, 96],
		[3, 94],
		[5, 90],
		[10, 80],
		[15, 70],
		[20, 60],
	]);
	// 25 of 44 seconds is a share that comes back a hair over 25
	const ending = told(
		curveOf(
			[
				{
					id: "a",
					channel: "yt",
					age: 3,
					seconds: 44,
					curves: [
						[
							[0, 100],
							[25, 60],
						],
					],
				},
			],
			{ video: "youtube:a" },
		),
	);
	expect(ending.left_percent.map((p) => p.at_seconds)).toEqual([
		0, 1, 2, 3, 5, 10, 15, 20, 25,
	]);
	// the last hundredth YouTube reports is the curve's own second, not the video's length
	expect(
		video([
			[0, 100],
			[29.7, 50],
		]).left_percent.at(-1),
	).toEqual({ at_seconds: 29.7, left: 50 });
});

test("with fewer than four curves there is no 평소 and nothing is judged", () => {
	const videos = [...pooled().slice(0, 2), picked];
	const curve = told(curveOf(videos, { video: "youtube:p" }));
	expect(curve.usual_videos).toBe(3);
	expect(curve.left_percent.filter((p) => "usual" in p)).toEqual([]);
	expect("biggest_drops" in curve).toBe(false);
	expect(publishReportText(one(videos, { video: "youtube:p" }))).toContain(
		"  where more left than usual is not told: 4 other videos with a curve are needed",
	);
});

// 평소 holds the video itself; a place is judged against what other videos lose there
test("with four curves, one of them the video's own, 평소 is told and nothing is judged", () => {
	const curve = told(curveOf(pooled(), { video: "youtube:a" }));
	expect(curve.left_percent[0]).toMatchObject({ usual: 100 });
	expect("biggest_drops" in curve).toBe(false);
});

test("a video with a 평소 and no place over it says none", () => {
	const videos: Given[] = [
		...pooled(),
		{ id: "e", channel: "yt", age: 3, curves: [straight(40)] },
	];
	const curve = told(curveOf(videos, { video: "youtube:a" }));
	expect(curve.biggest_drops).toEqual([]);
	expect(publishReportText(one(videos, { video: "youtube:a" }))).toContain(
		"  no place where more left than usual",
	);
});

test("what could not be compared is told, so that no drop is not read as none", () => {
	const short: Given[] = ["a", "b", "c", "d"].map((id) => ({
		id,
		channel: "yt",
		age: 3,
		seconds: 12,
		curves: [straight(76, 12)],
	}));
	const long = (corners: Corners): Given => ({
		id: "p",
		channel: "yt",
		age: 3,
		curves: [corners],
	});
	const still = [...short, long(straight(40))];
	const curve = told(curveOf(still, { video: "youtube:p" }));
	expect([curve.biggest_drops, curve.usual_reaches_seconds]).toEqual([[], 12]);
	expect(publishReportText(one(still, { video: "youtube:p" }))).toContain(
		"  no place where more left than usual up to 12s",
	);
	const falling = [
		...short,
		long([
			[0, 100],
			[4, 92],
			[6, 72],
			[30, 40],
		]),
	];
	expect(publishReportText(one(falling, { video: "youtube:p" }))).toContain(
		"4 to 6s lost 20 (usual 4) (the same seconds are compared up to 12s)",
	);
});

// as the screen's card: a private or unlisted video is compared with nothing
test("a video that is in no number has its curve alone", () => {
	for (const visibility of ["private", "unlisted"] as const) {
		const videos = [...pooled(), { ...picked, visibility }];
		const curve = told(curveOf(videos, { video: "youtube:p" }));
		expect(curve.left_percent.map((p) => p.left)).toContain(55);
		expect(curve.left_percent.filter((p) => "usual" in p)).toEqual([]);
		expect(Object.keys(curve).sort()).toEqual([
			"channel",
			"left_percent",
			"length_seconds",
			"post_id",
			"read_at",
		]);
		const text = publishReportText(one(videos, { video: "youtube:p" }));
		expect(text).toContain(
			"watch curve of youtube:p on yt, 30s, read 2026-06-05 (a private or unlisted video is compared with nothing):",
		);
		expect(text).toContain("  percent left: 0s 100, 1s ");
		expect(text).not.toContain("more left than usual");
	}
});

test("평소 is of every date, whatever period the report is of", () => {
	const videos = [...pooled(30), picked];
	const week = told(curveOf(videos, { video: "youtube:p", days: "7" }));
	expect(week.usual_videos).toBe(5);
	expect(week).toEqual(told(curveOf(videos, { video: "youtube:p" })));
});

test("a video with no curve says why", () => {
	const cases = [
		[
			{ id: "a", channel: "ig", age: 3, curves: [straight(40)] },
			"instagram:a",
			"no_youtube_post",
			"no YouTube post of this video (the curve is YouTube's)",
		],
		[
			{
				id: "a",
				channel: "yt",
				age: 3,
				values: { views: 99 },
				curves: [straight(40)],
			},
			"youtube:a",
			"too_few_views",
			"under 100 views",
		],
		[
			{
				id: "a",
				channel: "yt",
				age: 3,
				seconds: 181,
				curves: [straight(40, 181)],
			},
			"youtube:a",
			"too_long",
			"longer than 180 seconds",
		],
		[
			{ id: "a", channel: "yt", age: 3, curves: [[]] },
			"youtube:a",
			"not_read",
			"not read from YouTube yet",
		],
	] as const;
	for (const [video, id, reason, words] of cases) {
		expect(curveOf([video], { video: id })).toEqual({ none: reason });
		expect(publishReportText(one([video], { video: id }))).toContain(
			`no watch curve: ${words}`,
		);
	}
});

// one title is one video over channels
const CLIP = "same clip";
const reels: Given = {
	id: "r",
	channel: "ig",
	age: 3,
	title: CLIP,
};
const shorts: Given = {
	id: "p",
	channel: "yt",
	age: 30,
	title: CLIP,
	curves: [FALLING],
};

// the chat asks with the screen's channel and period (#2793)
test("a video picked on another service's channel still tells its YouTube curve", () => {
	const elsewhere: Given = {
		id: "e",
		channel: "yt2",
		age: 30,
		curves: [straight(90)],
	};
	const videos = [...pooled(30), shorts, reels, elsewhere];
	const answer = one(videos, {
		channel: "ig",
		days: "7",
		video: "instagram:r",
	});
	expect(answer.video.posts.map((p) => p.id)).toEqual(["instagram:r"]);
	const curve = told(answer.video.watch_curve);
	expect(curve.post_id).toBe("youtube:p");
	// with a chosen channel 평소 is of the channel the curve's post is on, here another one
	expect(curve.channel).toBe("yt");
	expect(curve.usual_videos).toBe(5);
	expect(curve.biggest_drops).toHaveLength(1);
	expect(publishReportText(answer)).toContain(
		"watch curve of youtube:p on yt, 30s,",
	);
	expect(publishReportText(answer)).toContain("usual from 5 videos of yt:");

	const every = told(curveOf(videos, { days: "7", video: "instagram:r" }));
	expect(every.post_id).toBe("youtube:p");
	expect(every.usual_videos).toBe(6);
});

test("the chosen channel's own YouTube post is the video's, whatever another has", () => {
	const own: Given = {
		id: "o",
		channel: "yt2",
		age: 3,
		title: CLIP,
		values: { views: 500 },
		curves: [straight(90)],
	};
	const curve = told(
		curveOf([shorts, own], { channel: "yt2", video: "youtube:o" }),
	);
	expect([curve.post_id, curve.channel]).toEqual(["youtube:o", "yt2"]);
	// every channel: the video's most viewed
	expect(told(curveOf([shorts, own], { video: "youtube:o" })).post_id).toBe(
		"youtube:p",
	);
});

test("the other posts are asked only where the chosen ones have none on YouTube", () => {
	const fresh: Given = {
		id: "q",
		channel: "yt",
		age: 2,
		title: CLIP,
		values: { views: 50 },
		curves: [straight(40)],
	};
	expect(curveOf([shorts, fresh], { days: "7", video: "youtube:q" })).toEqual({
		none: "too_few_views",
	});
});

test("초반 넘김 and 끝까지 남음 are numbers of the video, judged and sorted by", () => {
	const videos: Given[] = (
		[
			["a", 800, 70],
			["b", 750, 60],
			["c", 700, 50],
			["d", 650, 40],
			["e", 300, 10],
		] as const
	).map(([id, engagedViews, end]) => ({
		id,
		channel: "yt",
		age: 3,
		values: { views: 1000, engagedViews, reportedViews: 1000 },
		curves: [straight(end)],
	}));
	const report = (sort: string) =>
		publishReport(
			answerOf(videos),
			reportQuestion({ sort }),
			NOW,
		) as ReportAnswer;
	const bySkip = report("early_skip_percent");
	expect(bySkip.usual.early_skip_percent).toEqual({ median: 30, videos: 5 });
	expect(bySkip.usual.left_at_end_percent).toEqual({ median: 50, videos: 5 });
	expect(
		bySkip.videos.list.map((v) => [
			v.id,
			v.numbers.early_skip_percent,
			v.bad?.join(),
		]),
	).toEqual([
		["youtube:e", 70, "early_skip_percent,left_at_end_percent"],
		["youtube:d", 35, "early_skip_percent,left_at_end_percent"],
		["youtube:c", 30, ""],
		["youtube:b", 25, ""],
		["youtube:a", 20, ""],
	]);
	expect(
		report("left_at_end_percent").videos.list.map(
			(v) => v.numbers.left_at_end_percent,
		),
	).toEqual([70, 60, 50, 40, 10]);
	// they are the video's: a post's readings do not hold them, and the count they are made from is no number
	const [post] = one(videos, { video: "youtube:e" }).video.posts;
	expect(Object.keys(post?.numbers ?? {}).sort()).toEqual([
		"engaged_views",
		"views",
	]);
});
