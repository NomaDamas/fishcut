// `publish report` (#2685): what it says about one metrics answer is what `metricsReport`, the 지표 screen's own reckoning,
// says about it. Invented channels and numbers only (apps/web/test/metrics-fixture.ts).
import { describe, expect, test } from "bun:test";
import { buildPublishingMetricsRead } from "@fishcut/core/publishing";
import type { PublishingMetricsRead } from "@fishcut/core/publishing/metrics-read";
import {
	metricsReport,
	type ReportVideo,
} from "@fishcut/core/publishing/metrics-report";
import { publishReportAnswer } from "../../server/src/pi-publish-report.ts";
import { metricsFixture } from "../../web/test/metrics-fixture.ts";
import { CliFailure } from "../src/client.ts";
import {
	publishReport,
	publishReportText,
	REPORT_LIMIT,
	type ReportAnswer,
	type ReportValues,
	reportQuestion,
	type VideoAnswer,
} from "../src/publish-report.ts";

const NOW = Date.parse("2026-06-15T12:00:00Z");
const answer = metricsFixture(NOW);

const ask = (values: ReportValues, of: PublishingMetricsRead = answer) =>
	publishReport(of, reportQuestion(values), NOW);
const list = (values: ReportValues, of?: PublishingMetricsRead) =>
	ask({ limit: "9999", ...values }, of) as ReportAnswer;
const one = (values: ReportValues, of?: PublishingMetricsRead) =>
	ask(values, of) as VideoAnswer;
/** What the JSON holds: a field that is absent here is absent for every reader. */
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const round = (n: number) => Math.round(n * 100) / 100;
const refusal = (run: () => unknown) => {
	try {
		run();
	} catch (error) {
		if (error instanceof CliFailure) return error.error;
		throw error;
	}
	throw new Error("expected a refusal");
};

describe("the screen's reckoning", () => {
	for (const [values, query] of [
		[{}, {}],
		[{ days: "7" }, { days: 7 }],
		[
			{ days: "28", channel: "ig-a" },
			{ days: 28, channelId: "ig-a" },
		],
		[
			{ days: "90", channel: "Harbor Shorts" },
			{ days: 90, channelId: "tt-a" },
		],
	] as const)
		test(`is told unchanged for ${JSON.stringify(values)}`, () => {
			const report = metricsReport(answer, { now: NOW, ...query });
			const got = list(values);

			expect(got.videos.total).toBe(report.videos.length);
			const rows = new Map(got.videos.list.map((row) => [row.id, row]));
			for (const video of report.videos) {
				const row = rows.get(video.key);
				if (!row) throw new Error(`no row for ${video.key}`);
				expect(row.title).toBe(video.title);
				expect(row.tone).toBe(video.tone);
				expect(row.multiple).toBe(
					video.multiple === undefined ? undefined : round(video.multiple),
				);
				expect(row.bad?.length).toBe(video.weak.length);
				expect(row.numbers.views).toBe(video.values.views?.value);
				expect(row.posts.map((p) => p.id)).toEqual(
					video.posts.map((p) => `${p.platform}:${p.videoId}`),
				);
			}
			expect(got.tones).toEqual({
				low: report.tones.low.videos,
				middle: report.tones.middle.videos,
				high: report.tones.high.videos,
			});
			expect(got.usual.views?.median).toBe(report.usual.views?.median);
			expect(got.usual.views?.videos).toBe(report.usual.views?.videos);
			expect(got.summary.videos).toBe(report.top.videos);
			expect(got.summary.posts).toBe(report.top.posts);
			expect(got.summary.views).toBe(report.top.views.value);
			expect(got.summary.views_in_the_period_before).toBe(
				report.top.before?.value,
			);
			expect(got.summary.followers?.gain).toBe(report.top.followers.gain);
			expect(got.summary.followers?.current).toBe(report.top.followers.current);
		});

	test("lists the newest first, and by a number largest first with the absent ones last", () => {
		const newest = list({}).videos.list.map((v) => Date.parse(v.published_at));
		expect(newest).toEqual([...newest].sort((a, b) => b - a));
		const views = list({ sort: "views" }).videos.list.map(
			(v) => v.numbers.views,
		);
		const read = views.filter((v): v is number => v !== undefined);
		expect(read).toEqual([...read].sort((a, b) => b - a));
		expect(views.slice(read.length)).toEqual(
			Array(views.length - read.length).fill(undefined),
		);
		expect(views.at(-1)).toBeUndefined();
	});

	test("keeps one tone's videos and counts every tone still", () => {
		const low = list({ tone: "low" });
		expect(low.videos.list.map((v) => v.tone)).toEqual(
			Array(low.videos.total).fill("low"),
		);
		expect(low.videos.total).toBe(low.tones.low);
		expect(low.tones).toEqual(list({}).tones);
		expect(low.not_counted.total).toBe(0);
	});

	test("says how many of how many it lists", () => {
		const got = ask({}) as ReportAnswer;
		const total = metricsReport(answer, { now: NOW }).videos.length;
		expect(got.videos.total).toBe(total);
		expect(got.videos.shown).toBe(REPORT_LIMIT);
		expect(got.videos.list).toHaveLength(REPORT_LIMIT);
		expect(publishReportText(got)).toContain(
			`showing ${REPORT_LIMIT} of ${total} videos (--limit N for more)`,
		);
		expect((ask({ limit: "3" }) as ReportAnswer).videos.shown).toBe(3);
	});
});

describe("what is not there", () => {
	test("a withheld channel gives its name and nothing else", () => {
		const all = list({});
		expect(all.hidden_channels).toEqual([
			{ id: "yt-old", name: "YouTube", platform: "youtube", note: "지표 숨김" },
		]);
		const chosen = ask({ channel: "yt-old" });
		expect(json(chosen)).toEqual({
			ok: true,
			channel: { id: "yt-old", name: "YouTube", platform: "youtube" },
			hidden_channels: all.hidden_channels,
		});
		expect(publishReportText(chosen)).toBe("YouTube (youtube)  지표 숨김");
		// a channel that is read says nothing about the withheld one
		expect(list({ channel: "ig-a" }).hidden_channels).toEqual([]);
	});

	test("private and unlisted posts are listed apart and are in no number", () => {
		const got = list({});
		expect(got.not_counted.list.map((v) => v.visibility).sort()).toEqual([
			"private",
			"unlisted",
		]);
		const apart = new Set(got.not_counted.list.map((v) => v.id));
		expect(got.videos.list.filter((v) => apart.has(v.id))).toEqual([]);
		for (const row of got.not_counted.list) {
			expect(row.tone).toBeUndefined();
			expect(row.multiple).toBeUndefined();
		}
	});

	test("a number that was not read is absent, never 0", () => {
		const got = list({});
		const unread = got.videos.list.find((v) => v.tone === "unread");
		if (!unread) throw new Error("the fixture has an unread video");
		expect(json(unread).numbers).toEqual({});
		expect(json(unread).multiple).toBeUndefined();
		expect(publishReportText(got)).toContain("views ?");
		const detail = one({ video: unread.id });
		expect(json(detail).video.posts[0].numbers).toEqual({});
	});

	test("a channel with no video has no sum", () => {
		const [first] = answer.channels;
		if (!first) throw new Error("no channel");
		const got = list(
			{ channel: "tt-empty" },
			{
				...answer,
				channels: [
					...answer.channels,
					{
						...first,
						id: "tt-empty",
						platform: "tiktok",
						name: "Empty Harbor",
					},
				],
			},
		);
		expect(got.videos).toEqual({ total: 0, shown: 0, list: [] });
		expect(json(got.summary)).toEqual({ videos: 0, posts: 0 });
		expect(got.usual).toEqual({});
		expect(publishReportText(got)).toContain("0 videos");
	});

	test("an unknown channel and a name two channels share are refused", () => {
		expect(refusal(() => ask({ channel: "nobody" })).code).toBe("bad_params");
		const [first] = answer.channels;
		if (!first) throw new Error("no channel");
		const twice = {
			...answer,
			channels: [...answer.channels, { ...first, id: "tt-twin" }],
		};
		const got = refusal(() => ask({ channel: first.name }, twice));
		expect(got.message).toContain("ig-a (instagram), tt-twin");
		expect(refusal(() => ask({ channel: "Old Harbor" })).code).toBe(
			"bad_params",
		);
	});
});

describe("one video", () => {
	const report = metricsReport(answer, { now: NOW });
	const shared = report.videos.find((v) => v.posts.length === 3) as ReportVideo;

	test("is every post of the video that holds the named post", () => {
		const post = shared.posts[1];
		if (!post) throw new Error("no second post");
		const got = one({ video: `${post.platform}:${post.videoId}` });
		expect(got.video.id).toBe(shared.key);
		expect(got.video.posts.map((p) => p.url)).toEqual(
			shared.posts.map((p) => p.url),
		);
		expect(got.video.posts.map((p) => p.observations.length)).toEqual(
			shared.posts.map((p) => p.observations.length),
		);
		expect(got.video.posts[1]?.numbers.views).toBe(post.latestValues.views);
		expect(got.video.numbers.views).toBe(shared.values.views?.value);
		expect(got.usual.views?.median).toBe(report.usual.views?.median);
		expect(publishReportText(got)).toContain(post.url ?? "");
	});

	test("is found by the post's address, however the address is written", () => {
		const of = (platform: string) => {
			const post = shared.posts.find((p) => p.platform === platform);
			if (!post) throw new Error(`no ${platform} post`);
			return post.id;
		};
		const addresses: Record<string, string> = {
			[of("youtube")]: "https://www.youtube.com/shorts/AAAAAAAAAAA",
			[of("instagram")]: "https://www.instagram.com/reel/BBBBBBBBBBB/",
		};
		const changed = json(answer) as PublishingMetricsRead;
		for (const channel of changed.channel_analysis?.channels ?? [])
			for (const video of channel.videos) {
				const url = addresses[video.id];
				if (url) Object.assign(video, { url });
			}
		for (const address of [
			"https://youtu.be/AAAAAAAAAAA",
			"https://www.youtube.com/watch?v=AAAAAAAAAAA",
			"https://instagram.com/reel/BBBBBBBBBBB/?utm_source=share",
		])
			expect(one({ video: address }, changed).video.id).toBe(shared.key);
		// an address no platform rule reads compares as written, without `www.` and the closing slash
		const tiktok = shared.posts.find((p) => p.platform === "tiktok");
		expect(
			one({ video: `https://www.example.com/v/${tiktok?.videoId}/` }).video.id,
		).toBe(shared.key);
	});

	test("a private post is shown with its visibility and no judgement", () => {
		const hidden = report.uncounted[0];
		if (!hidden) throw new Error("no uncounted post");
		const got = one({ video: hidden.key });
		expect(got.video.visibility).toBeDefined();
		expect(got.video.tone).toBeUndefined();
		expect(got.video.bad).toBeUndefined();
	});

	test("an unknown post, or one outside the chosen period, is refused", () => {
		expect(refusal(() => ask({ video: "youtube:no-such" })).code).toBe(
			"video_not_found",
		);
		const oldest = report.videos[0];
		if (!oldest) throw new Error("no video");
		expect(refusal(() => ask({ video: oldest.key, days: "7" })).code).toBe(
			"video_not_found",
		);
	});
});

// 평소 2,400 views: six videos of the week at it, three far under it, and three posts of the week before
function smallVideos(
	before: readonly (number | undefined)[],
): PublishingMetricsRead {
	const at = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
	const video = (n: number, days: number, views: number | undefined) => {
		const id = `tiktok:v${n}`;
		return {
			id,
			platform: "tiktok" as const,
			videoId: `v${n}`,
			channelId: "tt",
			title: `sample video ${n}`,
			url: `https://example.com/v/${n}`,
			publishedAt: at(days),
			seenAt: at(0),
			privacyStatus: "public" as const,
			observations:
				views === undefined
					? []
					: [
							{
								recordId: id,
								platform: "tiktok" as const,
								fetchedAt: at(0),
								values: { views },
								gaps: [],
							},
						],
			retention: [],
		};
	};
	const week = [2400, 2400, 2400, 2400, 2400, 2400, 3, 17, 1320];
	return buildPublishingMetricsRead(
		[
			{
				id: "tt",
				platform: "tiktok",
				name: "Small Harbor",
				createdAt: at(400),
				connected: true,
			},
		],
		[],
		{},
		{
			version: 1,
			channels: [
				{
					channelId: "tt",
					videos: [
						...week.map((views, i) => video(i, 2 + i / 10, views)),
						...before.map((views, i) => video(100 + i, 9 + i, views)),
					],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		},
	);
}

describe("said as the screen says it (#2770)", () => {
	test("a sum of only some posts of the period before says how many", () => {
		const got = list({ days: "7" }, smallVideos([1000, undefined, undefined]));
		expect(json(got.summary)).toMatchObject({
			views_in_the_period_before: 1000,
			views_in_the_period_before_from_posts: 1,
			posts_in_the_period_before: 3,
		});
		expect(publishReportText(got)).toContain(
			"views in the period before 1000 (from 1 of 3 posts)",
		);

		// every post of it read: the sum stands alone, and so does none read
		for (const before of [[1000, 500], [undefined]]) {
			const whole = list({ days: "7" }, smallVideos(before));
			expect(
				json(whole.summary).views_in_the_period_before_from_posts,
			).toBeUndefined();
			expect(json(whole.summary).posts_in_the_period_before).toBeUndefined();
			expect(publishReportText(whole)).not.toContain("(from ");
		}
	});

	test("a video far under the usual is not told as 0 times", () => {
		const got = list({ days: "7" }, smallVideos([1000]));
		const multiple = (id: string) =>
			got.videos.list.find((v) => v.id.endsWith(`:${id}`))?.multiple;
		// 3, 17 and 1,320 views of 2,400
		expect([multiple("v6"), multiple("v7"), multiple("v8")]).toEqual([
			0.001, 0.007, 0.55,
		]);
		expect(publishReportText(got)).toContain("0.001x");
		expect(
			one({ video: "tiktok:v6" }, smallVideos([1000])).video.multiple,
		).toBe(0.001);
	});
});

// one video posted ten days ago, read `hours` after it went up
const POSTED = NOW - 10 * 86_400_000;
const readAt = (hours: number) =>
	new Date(POSTED + hours * 3_600_000).toISOString();
function readPost(
	readings: readonly (readonly [number, Record<string, number>])[],
): VideoAnswer {
	const id = "instagram:v1";
	return one(
		{ video: id },
		buildPublishingMetricsRead(
			[
				{
					id: "ig",
					platform: "instagram",
					name: "Small Harbor",
					createdAt: readAt(-400),
					connected: true,
				},
			],
			[],
			{},
			{
				version: 1,
				channels: [
					{
						channelId: "ig",
						videos: [
							{
								id,
								platform: "instagram",
								videoId: "v1",
								channelId: "ig",
								title: "sample video",
								url: "https://example.com/v/1",
								publishedAt: readAt(0),
								seenAt: readAt(200),
								privacyStatus: "public",
								observations: readings.map(([hours, values]) => ({
									recordId: id,
									platform: "instagram" as const,
									fetchedAt: readAt(hours),
									values,
									gaps: [],
								})),
								retention: [],
							},
						],
						stats: [],
						errors: [],
					},
				],
				unmapped: [],
			},
		),
	);
}
/** This computer's local day, as the text writes a date. */
const localDay = (iso: string) => new Date(iso).toLocaleDateString("sv-SE");

describe("when a post's views were last read", () => {
	const said = (hours: number, how: string, readings: number) =>
		`views last read ${localDay(readAt(hours))}, ${how} after publishing; ${readings} readings (--json lists them)`;

	test("a later reading without views does not move it", () => {
		const text = publishReportText(
			readPost([
				[1.5, { views: 40, likes: 1 }],
				[30, { likes: 3, comments: 2 }],
				[144, {}],
			]),
		);
		expect(text).toContain(said(1.5, "1.5 hours", 3));
		expect(text).not.toContain("3 readings, ");
		// what the later reading did give is still the post's number
		expect(text).toContain("views 40, likes 3, comments 2");
	});

	test("hours under two days, days from then on", () => {
		for (const [hours, how] of [
			[1, "1 hour"],
			[47.9, "47.9 hours"],
			[48, "2 days"],
			[115.3, "4.8 days"],
		] as const)
			expect(
				publishReportText(
					readPost([
						[hours, { views: 7 }],
						[190, { likes: 1 }],
					]),
				),
			).toContain(said(hours, how, 2));
	});

	test("is a field of the JSON too, which a chat's shortened answer keeps", () => {
		// the views were read once, and likes many times after: a chat keeps the newest readings only
		const answer = readPost([
			[1.5, { views: 40 }],
			...Array.from(
				{ length: 400 },
				(_, i) => [2 + i / 10, { likes: i }] as const,
			),
		]);
		expect(json(answer).video.posts[0].views_read_at).toBe(readAt(1.5));

		const told = publishReportAnswer(
			json(answer),
			(text) => text,
		) as unknown as {
			video: {
				posts: {
					views_read_at?: string;
					observations: { numbers: { views?: number } }[];
				}[];
			};
		};
		const [post] = told.video.posts;
		expect(post?.observations.some((o) => o.numbers.views !== undefined)).toBe(
			false,
		);
		expect(post?.views_read_at).toBe(readAt(1.5));

		expect(
			json(readPost([[30, { likes: 3 }]])).video.posts[0].views_read_at,
		).toBeUndefined();
	});

	test("says so when no reading has views", () => {
		for (const readings of [
			[],
			[[1.5, {}]],
			[[30, { likes: 3, comments: 2 }]],
		] as const) {
			const text = publishReportText(readPost(readings));
			expect(text).toContain(
				`no reading has views; ${readings.length} readings (--json lists them)`,
			);
			expect(text).not.toContain("views last read");
		}
	});

	test("a reading dated before the publish time says no time after it", () => {
		const text = publishReportText(readPost([[-2, { views: 7 }]]));
		expect(text).toContain(
			`views last read ${localDay(readAt(-2))}; 1 readings (--json lists them)`,
		);
	});
});

test("options that mean nothing are refused before anything is read", () => {
	for (const values of [
		{ days: "30" },
		{ days: "7d" },
		{ tone: "bad" },
		{ sort: "skipRate" },
		{ limit: "0" },
		{ limit: "-1" },
		{ video: "youtube:a", tone: "low" },
		{ video: "youtube:a", sort: "views" },
		{ video: "youtube:a", limit: "5" },
	])
		expect(refusal(() => reportQuestion(values)).code).toBe("usage");
});

// #2792: a post gone from its channel is named as such beside the post, and no number moves
describe("a post gone from its channel", () => {
	const video = list({}).videos.list.find((row) => row.posts.length > 1);
	if (!video) throw new Error("the fixture has no video of several posts");
	const [gone, there] = video.posts.map((post) => post.id);
	const marked = structuredClone(answer);
	for (const channel of marked.channel_analysis?.channels ?? [])
		for (const row of channel.videos)
			if (row.id === gone) Object.assign(row, { missing: true });

	test("is `removed` on that post in the list and in one video, and nothing else differs", () => {
		for (const values of [{}, { video: gone as string }]) {
			const before = json(ask(values));
			const after = JSON.stringify(ask(values, marked));
			expect(after).toContain('"removed":true');
			expect(
				JSON.parse(after, (key, value) =>
					key === "removed" ? undefined : value,
				),
			).toEqual(before);
		}
		const posts = one({ video: gone as string }, marked).video.posts;
		expect(posts.map((post) => [post.id, post.removed])).toContainEqual([
			gone,
			true,
		]);
		expect(posts.find((post) => post.id === there)?.removed).toBeUndefined();
	});

	test("says so beside the post in words", () => {
		const listed = publishReportText(ask({ limit: "9999" }, marked));
		expect(listed).toContain(`${gone} removed`);
		expect(listed).not.toContain(`${there} removed`);
		const detail = publishReportText(ask({ video: gone as string }, marked));
		const line = (id: string) =>
			detail.split("\n").find((text) => text.startsWith(`  ${id}  `));
		expect(line(gone as string)).toContain("  removed");
		expect(line(there as string)).not.toContain("removed");
		expect(publishReportText(ask({ video: gone as string }))).not.toContain(
			"removed",
		);
	});

	test("reaches a chat's answer", () => {
		const chat = publishReportAnswer(
			json(ask({ video: gone as string }, marked)),
			(text) => text,
		);
		expect(JSON.stringify(chat)).toContain('"removed":true');
	});
});
