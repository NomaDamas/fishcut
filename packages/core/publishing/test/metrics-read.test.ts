import { describe, expect, test } from "bun:test";
import type { ChannelAnalysisState } from "../analysis.ts";
import type { ChannelInsights } from "../insights.ts";
import {
	buildChannelInsightsRead,
	buildPublishingMetricsRead,
	CHANNEL_INSIGHTS_SCHEMA,
	channelMetricsRead,
	channelMetricVideos,
	type MetricsVideoRead,
	withNewestCurves,
} from "../metrics-read.ts";
import type { Channel, MetricSnapshot, PublishRecord } from "../types.ts";

const channel = (
	id: string,
	platform: Channel["platform"] = "youtube",
	connected = true,
): Channel & { connected: boolean } => ({
	id,
	platform,
	name: id,
	createdAt: "2026-01-01T00:00:00.000Z",
	connected,
});
const record = (
	id: string,
	channelId: string,
	status: PublishRecord["status"] = "complete",
): PublishRecord => ({
	id,
	project: "/p",
	channelId,
	platform: "youtube",
	filename: "x.mp4",
	sha256: id,
	bytes: 1,
	title: id,
	privacy: "public",
	postId: `post-${id}`,
	status,
	approval: "a",
	createdAt: "2026-01-02T00:00:00.000Z",
});
const snap = (
	recordId: string,
	fetchedAt: string,
	values: MetricSnapshot["values"],
	gaps: MetricSnapshot["gaps"] = [],
): MetricSnapshot => ({
	recordId,
	platform: "youtube",
	fetchedAt,
	values,
	gaps,
});

describe("publishing metrics read model", () => {
	// 5fa81da1a, ca2db0a7e: a listed post, however often either source saw it,
	// represents one video and one set of measurements per instant.
	for (const count of [1, 2, 5]) {
		test(`reconciles generated overlapping observations for ${count} posts`, () => {
			const posts = Array.from({ length: count }, (_, i) =>
				record(`p${i}`, "c"),
			);
			const local: Record<string, MetricSnapshot[]> = {};
			const videos: MetricsVideoRead[] = [];
			for (const [index, post] of posts.entries()) {
				const id = `post-${post.id}`;
				const time = new Date(Date.UTC(2026, 0, index + 1)).toISOString();
				const observed = [];
				const localRows = [];
				for (let sample = 0; sample <= index; sample++) {
					const instant = new Date(
						Date.parse(time) + sample * 60_000,
					).toISOString();
					// Offsets and UTC denote the very same instant; only the spelling differs.
					const offset = instant.replace("Z", "+00:00");
					observed.unshift(
						snap("listed", instant, { likes: sample, views: 10 }),
					);
					observed.unshift(snap("listed", offset, { comments: index }));
					localRows.push(snap(post.id, instant, { views: sample + index }));
				}
				local[post.id] = localRows;
				videos.push({
					id: `youtube:${id}`,
					videoId: id,
					platform: "youtube",
					channelId: "c",
					title: id,
					publishedAt: time,
					seenAt: time,
					visibility: "public",
					retention: [],
					observations: observed,
				});
			}
			const [account] = buildPublishingMetricsRead(
				[channel("c")],
				posts,
				local,
			).channels;
			if (!account) throw new Error("missing channel");
			for (const listing of [videos, [...videos].reverse()]) {
				const reconciled = channelMetricVideos(account, {
					channelId: "c",
					stats: [],
					errors: [],
					videos: listing,
				});
				expect(reconciled.map((v) => v.id).sort()).toEqual(
					videos.map((v) => v.id).sort(),
				);
				for (const [index, post] of posts.entries()) {
					const video = reconciled.find((v) => v.videoId === post.postId);
					const expected = local[post.id]?.map((row, sample) => ({
						time: Date.parse(row.fetchedAt),
						values: { likes: sample, comments: index, views: sample + index },
					}));
					expect(
						video?.observations.map((row) => ({
							time: Date.parse(row.fetchedAt),
							values: row.values,
						})),
					).toEqual(expected);
					expect(video?.latestValues).toEqual(expected?.at(-1)?.values);
				}
			}
		});
	}

	// 8101e055d: growing a channel with any mix of ineligible records cannot change
	// the audience totals of its completed public posts. Retention percentages never add.
	test("public audience totals across generated channel compositions", () => {
		for (let mask = 0; mask < 32; mask++) {
			const rows: PublishRecord[] = [];
			const observations: Record<string, MetricSnapshot[]> = {};
			let posted = 0;
			let views = 0;
			for (let index = 0; index < 5; index++) {
				const id = `p${index}`;
				const included = (mask & (1 << index)) !== 0;
				const row = record(id, "c");
				const excluded = [
					{ ...row, privacy: "private" as const },
					{ ...row, privacy: "unlisted" as const },
					{ ...row, postId: undefined },
					{ ...row, status: "failed" as const },
				];
				rows.push(included ? row : (excluded[index % excluded.length] ?? row));
				observations[id] = [
					snap(id, "2026-01-03T00:00:00.000Z", {
						views: index,
						retentionPercent: 90,
					}),
				];
				if (included) {
					posted++;
					views += index;
				}
			}
			const summary = buildPublishingMetricsRead(
				[channel("c")],
				rows,
				observations,
			).channels[0]?.summary;
			expect(summary?.postedVideos, `mask ${mask}`).toBe(posted);
			expect(summary?.views).toBe(posted ? views : undefined);
			expect(summary).not.toHaveProperty("retentionPercent");
		}
	});
	test("reconciles listed and published posts by id, visibility and observation time", () => {
		const t1 = "2026-01-03T00:00:00.000Z",
			t2 = "2026-01-04T00:00:00.000Z";
		const analysis: ChannelAnalysisState = {
			version: 1,
			unmapped: [],
			channels: [
				{
					channelId: "c",
					stats: [],
					errors: [],
					videos: [
						{
							id: "youtube:post-dupe",
							platform: "youtube",
							videoId: "post-dupe",
							channelId: "c",
							title: "Listed title",
							publishedAt: t1,
							seenAt: t2,
							privacyStatus: "private",
							retention: [],
							observations: [
								snap("listed", t1, { views: 5, comments: 0 }),
								snap("listed", t2, { views: 900 }),
							],
						},
					],
				},
			],
		};
		const model = buildPublishingMetricsRead(
			[channel("c")],
			[
				record("dupe", "c"),
				record("local", "c"),
				{ ...record("draft", "c"), postId: undefined },
			],
			{ dupe: [snap("dupe", t1, { views: 7, likes: 3 })] },
			analysis,
		);
		const [account] = model.channels;
		if (!account) throw new Error("missing channel");
		const [merged, local] = channelMetricVideos(
			account,
			model.channel_analysis?.channels[0],
		);
		expect(merged).toMatchObject({
			title: "Listed title",
			publishedAt: t1,
			visibility: "private",
			latestValues: { views: 900, likes: 3 },
		});
		expect(merged?.observations.map((row) => row.values)).toEqual([
			{ views: 7, comments: 0, likes: 3 },
			{ views: 900 },
		]);
		expect(local).toMatchObject({
			videoId: "post-local",
			visibility: "public",
			latestValues: {},
			observations: [],
		});
		expect(
			channelMetricVideos(account, model.channel_analysis?.channels[0]),
		).toHaveLength(2);
		expect(
			channelMetricVideos(
				{ ...account, withheld: true },
				model.channel_analysis?.channels[0],
			),
		).toEqual([]);
	});
	test("an analysis-only post with repeated fetch times counts one observation and keeps complementary values", () => {
		const [account] = buildPublishingMetricsRead(
			[channel("c")],
			[],
			{},
		).channels;
		if (!account) throw new Error("missing channel");
		const time = "2026-11-24T00:00:00.000Z";
		const [post] = channelMetricVideos(account, {
			channelId: "c",
			stats: [],
			errors: [],
			videos: [
				{
					id: "youtube:post",
					platform: "youtube",
					videoId: "post",
					channelId: "c",
					title: "Listed only",
					publishedAt: time,
					seenAt: time,
					visibility: "public",
					retention: [],
					observations: [
						snap("listed", time, { views: 12, likes: 0 }),
						snap("listed", time, { views: 15, comments: 2 }),
					],
				},
			],
		});
		expect(post?.observations).toHaveLength(1);
		expect(post?.latestValues).toEqual({ views: 15, likes: 0, comments: 2 });
	});
	test("a number the newest observation lacks is the one read before it (a sync reads views of a few reels only, #2197)", () => {
		const [account] = buildPublishingMetricsRead(
			[channel("c")],
			[],
			{},
		).channels;
		if (!account) throw new Error("missing channel");
		const [post] = channelMetricVideos(account, {
			channelId: "c",
			stats: [],
			errors: [],
			videos: [
				{
					id: "instagram:reel",
					platform: "instagram",
					videoId: "reel",
					channelId: "c",
					title: "Reel",
					publishedAt: "2026-11-20T00:00:00.000Z",
					seenAt: "2026-11-20T00:00:00.000Z",
					visibility: "public",
					retention: [],
					observations: [
						snap("listed", "2026-11-21T00:00:00.000Z", {
							views: 900,
							likes: 3,
						}),
						snap("listed", "2026-11-25T00:00:00.000Z", { likes: 7 }),
					],
				},
			],
		});
		expect(post?.observations).toHaveLength(2);
		expect(post?.latestValues).toEqual({ views: 900, likes: 7 });
	});
	test("empty channels and channels without observations are explicit", () => {
		const empty = buildPublishingMetricsRead([], [], {});
		expect(empty.channels).toEqual([]);
		expect(empty.records).toEqual([]);
		const model = buildPublishingMetricsRead([channel("c")], [], {});
		expect(model.channels[0]?.summary).toEqual({
			postedVideos: 0,
			notPublic: 0,
			observedAt: null,
		});
		expect(model.channel_analysis).toBeNull();
		expect(model.channels[0]?.observedAt).toBeNull();
	});
	test("deduplicates observations, preserves partial gaps and retention curve", () => {
		const r = record("r", "c");
		const model = buildPublishingMetricsRead([channel("c")], [r], {
			r: [
				snap(
					"r",
					"2026-01-03T00:00:00.000Z",
					{ views: 3, retentionPercent: 10 },
					[{ metric: "likes", reason: "scope_missing" }],
				),
				snap(
					"r",
					"2026-01-03T00:00:00.000Z",
					{ views: 3, retentionPercent: 10 },
					[{ metric: "likes", reason: "scope_missing" }],
				),
				snap("r", "2026-01-04T00:00:00.000Z", { views: 5 }),
			],
		});
		const row = model.records[0];
		expect(row).toBeDefined();
		if (!row) return;
		expect(row.observations).toHaveLength(2);
		expect(row.retention.points).toEqual([
			{ observedAt: "2026-01-03T00:00:00.000Z", value: 10 },
		]);
		expect(row.latest?.values.views).toBe(5);
		expect(model.channels[0]?.summary.views).toBe(5);
		expect(model.channels[0]?.errors).toEqual([]);
	});
	test("multiple platforms stay on their channels and no zeros are invented", () => {
		const c1 = channel("yt", "youtube");
		const c2 = channel("ig", "instagram");
		const r = { ...record("r", "ig"), platform: "instagram" as const };
		const model = buildPublishingMetricsRead([c1, c2], [r], {
			r: [
				snap("r", "2026-01-03T00:00:00.000Z", {}, [
					{ metric: "all", reason: "not_available" },
				]),
			],
		});
		expect(model.channels.map((c) => c.platform)).toEqual([
			"youtube",
			"instagram",
		]);
		expect(model.channels[1]?.summary.likes).toBeUndefined();
		expect(model.channels[1]?.errors).toEqual([
			{ metric: "all", reason: "not_available" },
		]);
	});
	test("channel summaries only add count metrics and omit removed-channel records", () => {
		const model = buildPublishingMetricsRead(
			[channel("c")],
			[record("kept", "c"), record("removed", "gone")],
			{
				kept: [
					snap("kept", "2026-01-03T00:00:00.000Z", {
						views: 10,
						likes: 2,
						avgWatchSeconds: 4,
						retentionPercent: 80,
					}),
				],
				removed: [snap("removed", "2026-01-03T00:00:00.000Z", { views: 99 })],
			},
		);
		expect(model.records.map((row) => row.recordId)).toEqual(["kept"]);
		expect(model.channels[0]?.summary).toMatchObject({
			views: 10,
			likes: 2,
		});
		// ratios do not add up across videos (60% + 50% is not 110%)
		expect(Object.keys(model.channels[0]?.summary ?? {})).not.toContain(
			"avgWatchSeconds",
		);
		expect(Object.keys(model.channels[0]?.summary ?? {})).not.toContain(
			"retentionPercent",
		);
	});
	test("totals count public posts only; private posts and drafts without a post id are left out (#901)", () => {
		const draft: PublishRecord = {
			...record("draft", "c"),
			postId: undefined,
		};
		const model = buildPublishingMetricsRead(
			[channel("c")],
			[
				record("pub", "c"),
				{ ...record("priv", "c"), privacy: "private" },
				{ ...record("unl", "c"), privacy: "unlisted" },
				draft,
				record("failed", "c", "failed"),
			],
			{
				pub: [snap("pub", "2026-01-03T00:00:00.000Z", { views: 60 })],
				priv: [snap("priv", "2026-01-03T00:00:00.000Z", { views: 50 })],
				unl: [snap("unl", "2026-01-03T00:00:00.000Z", { views: 40 })],
				draft: [snap("draft", "2026-01-03T00:00:00.000Z", { views: 30 })],
			},
		);
		expect(model.channels[0]?.summary).toEqual({
			views: 60,
			postedVideos: 1,
			notPublic: 3,
			observedAt: "2026-01-03T00:00:00.000Z",
		});
		// every record stays listed with its title and privacy
		expect(model.records.map((r) => [r.recordId, r.privacy])).toEqual([
			["draft", "public"],
			["failed", "public"],
			["priv", "private"],
			["pub", "public"],
			["unl", "unlisted"],
		]);
		expect(model.records.find((r) => r.recordId === "pub")?.title).toBe("pub");
	});
	test("one observation per fetch time, the later write wins", () => {
		const model = buildPublishingMetricsRead(
			[channel("c")],
			[record("r", "c")],
			{
				r: [
					snap("r", "2026-01-04T00:00:00.000Z", { views: 9 }),
					snap("r", "2026-01-03T00:00:00.000Z", { views: 1 }),
					snap("r", "2026-01-03T00:00:00.000Z", { views: 2 }),
				],
			},
		);
		expect(
			model.records[0]?.observations.map((o) => [o.fetchedAt, o.values.views]),
		).toEqual([
			["2026-01-03T00:00:00.000Z", 2],
			["2026-01-04T00:00:00.000Z", 9],
		]);
	});
	test("a YouTube channel without its token shows no numbers; other services and removed channels follow the policy (#336)", () => {
		const analysis: ChannelAnalysisState = {
			version: 1,
			importedAt: "2026-01-05T00:00:00.000Z",
			channels: ["yt-off", "ig-off", "gone", "yt-on"].map((id) => ({
				channelId: id,
				videos: [],
				stats: [{ fetchedAt: "2026-01-04T00:00:00.000Z", followers: 3 }],
				errors: [],
			})),
			unmapped: [],
		};
		const model = buildPublishingMetricsRead(
			[
				{
					...channel("yt-off", "youtube", false),
					account: { id: "UC-off", title: "Off account" },
				},
				channel("ig-off", "instagram", false),
				channel("yt-on", "youtube", true),
			],
			[
				record("a", "yt-off"),
				{ ...record("b", "ig-off"), platform: "instagram" },
				record("c", "gone"),
				record("d", "yt-on"),
			],
			{ a: [snap("a", "2026-01-03T00:00:00.000Z", { views: 7 })] },
			analysis,
		);
		expect(model.channels.map((c) => [c.id, c.withheld])).toEqual([
			["yt-off", true],
			["ig-off", false],
			["yt-on", false],
		]);
		expect(model.channels[0]?.records).toEqual([]);
		// no service data of a withheld channel: the service's name stands for it, no account
		expect(model.channels[0]?.name).toBe("YouTube");
		expect(model.channels[0]?.account).toBeUndefined();
		expect(model.channels[1]?.name).toBe("ig-off");
		expect(model.channels[0]?.summary.views).toBeUndefined();
		expect(model.records.map((r) => r.recordId)).toEqual(["b", "d"]);
		expect(model.channel_analysis?.channels.map((c) => c.channelId)).toEqual([
			"ig-off",
			"yt-on",
		]);
		expect(
			channelMetricsRead(model, "yt-on")?.records.map((r) => r.recordId),
		).toEqual(["d"]);
		expect(
			channelMetricsRead(model, "yt-on")?.channel_analysis?.channels.map(
				(c) => c.channelId,
			),
		).toEqual(["yt-on"]);
		expect(channelMetricsRead(model, "gone")).toBeUndefined();
	});
	test("the channel's newest counts and the kept video fields reach the read model; a withheld channel shows none (#1766)", () => {
		const analysis: ChannelAnalysisState = {
			version: 1,
			channels: [
				{
					channelId: "tt",
					videos: [
						{
							id: "tiktok:1",
							platform: "tiktok",
							videoId: "1",
							channelId: "tt",
							title: "t",
							publishedAt: "2026-01-01T00:00:00.000Z",
							seenAt: "2026-01-02T00:00:00.000Z",
							height: 1920,
							width: 1080,
							isAigc: false,
							embedLink: "https://www.tiktok.com/embed/v2/1",
							observations: [],
							retention: [],
						},
					],
					stats: [
						{ fetchedAt: "2026-01-02T00:00:00.000Z", followers: 10 },
						{
							fetchedAt: "2026-01-03T00:00:00.000Z",
							followers: 12,
							following: 3,
							totalLikes: 400,
							videoCount: 5,
						},
					],
					errors: [],
				},
				{
					channelId: "yt-off",
					videos: [],
					stats: [
						{
							fetchedAt: "2026-01-03T00:00:00.000Z",
							followers: 9,
							totalViews: 99,
							videoCount: 2,
						},
					],
					errors: [],
				},
				{ channelId: "ig", videos: [], stats: [], errors: [] },
			],
			unmapped: [],
		};
		const model = buildPublishingMetricsRead(
			[
				channel("tt", "tiktok"),
				channel("yt-off", "youtube", false),
				channel("ig", "instagram"),
			],
			[],
			{},
			analysis,
		);
		expect(model.channels.find((c) => c.id === "tt")?.counts).toEqual({
			fetchedAt: "2026-01-03T00:00:00.000Z",
			followers: 12,
			following: 3,
			totalLikes: 400,
			videoCount: 5,
		});
		// no reading yet: no key; a withheld YouTube channel: none of its numbers
		expect(model.channels.find((c) => c.id === "ig")).not.toHaveProperty(
			"counts",
		);
		expect(model.channels.find((c) => c.id === "yt-off")).not.toHaveProperty(
			"counts",
		);
		expect(
			model.channel_analysis?.channels.find((c) => c.channelId === "tt")
				?.videos[0],
		).toMatchObject({
			height: 1920,
			width: 1080,
			isAigc: false,
			embedLink: "https://www.tiktok.com/embed/v2/1",
			visibility: "public",
		});
	});
	test("the numbers and row keys a sync adds reach the read model; the tables stay out of it (#1770)", () => {
		const analysis: ChannelAnalysisState = {
			version: 1,
			channels: [
				{
					channelId: "yt",
					videos: [
						{
							id: "youtube:v1",
							platform: "youtube",
							videoId: "v1",
							channelId: "yt",
							title: "t",
							publishedAt: "2026-01-01T00:00:00.000Z",
							seenAt: "2026-01-02T00:00:00.000Z",
							creatorContentType: "SHORTS",
							observations: [
								{
									recordId: "youtube:v1",
									platform: "youtube",
									fetchedAt: "2026-01-02T00:00:00.000Z",
									values: {
										views: 10,
										engagedViews: 7,
										subscribersGained: 2,
										subscribersLost: 1,
										watchMinutes: 33,
									},
									gaps: [],
								},
							],
							retention: [],
						},
					],
					stats: [],
					errors: [{ scope: "channel_traffic", reason: "bad_request" }],
				},
				{
					channelId: "ig",
					videos: [
						{
							id: "instagram:m1",
							platform: "instagram",
							videoId: "m1",
							channelId: "ig",
							title: "r",
							publishedAt: "2026-01-01T00:00:00.000Z",
							seenAt: "2026-01-02T00:00:00.000Z",
							insightsAttemptedAt: "2026-01-02T00:00:00.000Z",
							observations: [
								{
									recordId: "instagram:m1",
									platform: "instagram",
									fetchedAt: "2026-01-02T00:00:00.000Z",
									values: {
										reach: 5,
										watchTotalSeconds: 120,
										skipRate: 25,
										totalInteractions: 9,
										reposts: 1,
									},
									gaps: [],
								},
							],
							retention: [],
						},
					],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		};
		const model = buildPublishingMetricsRead(
			[channel("yt"), channel("ig", "instagram")],
			[],
			{},
			analysis,
		);
		const yt = model.channel_analysis?.channels.find(
			(c) => c.channelId === "yt",
		);
		expect(yt?.videos[0]).toMatchObject({ creatorContentType: "SHORTS" });
		expect(yt?.videos[0]?.observations[0]?.values).toMatchObject({
			engagedViews: 7,
			subscribersGained: 2,
			subscribersLost: 1,
			watchMinutes: 33,
		});
		expect(yt?.errors).toEqual([
			{ scope: "channel_traffic", reason: "bad_request" },
		]);
		const ig = model.channel_analysis?.channels.find(
			(c) => c.channelId === "ig",
		);
		expect(ig?.videos[0]).toMatchObject({
			insightsAttemptedAt: "2026-01-02T00:00:00.000Z",
		});
		expect(ig?.videos[0]?.observations[0]?.values).toMatchObject({
			watchTotalSeconds: 120,
			skipRate: 25,
			totalInteractions: 9,
			reposts: 1,
		});
		// the read model has no tables: those are read from a channel's own file
		expect(JSON.stringify(model)).not.toContain("columns");
	});
	test("a channel's tables: its own file is read as it is, a YouTube channel without its token shows none (#1770)", () => {
		const file: ChannelInsights = {
			version: 1,
			channelId: "yt",
			platform: "youtube",
			channel: {
				traffic: {
					readAt: "2026-01-03T00:00:00.000Z",
					columns: ["insightTrafficSourceType", "views"],
					rows: [["SHORTS", 4]],
				},
			},
			videos: {
				v1: {
					daily: {
						readAt: "2026-01-04T00:00:00.000Z",
						columns: ["day", "views"],
						rows: [["2026-01-03", 1]],
					},
				},
			},
		};
		const shown = buildChannelInsightsRead(channel("yt"), file);
		expect(shown).toMatchObject({
			schema: CHANNEL_INSIGHTS_SCHEMA,
			channel: { id: "yt", connected: true, withheld: false },
			summary: {
				readAt: "2026-01-04T00:00:00.000Z",
				channel: { traffic: 1 },
				videos: 1,
				videoBlocks: 1,
			},
			insights: file,
		});
		// no file yet: nothing to show, and no error
		expect(buildChannelInsightsRead(channel("yt"), undefined)).toMatchObject({
			summary: null,
			insights: null,
		});
		const off = buildChannelInsightsRead(channel("yt", "youtube", false), file);
		expect(off.channel).toMatchObject({ withheld: true, name: "YouTube" });
		expect(off.insights).toBeNull();
		expect(off.summary).toBeNull();
		// another service is not withheld by a lost token: its numbers were not read under YouTube's 30-day rule
		const ig = buildChannelInsightsRead(channel("ig", "instagram", false), {
			...file,
			channelId: "ig",
			platform: "instagram",
		});
		expect(ig.channel.withheld).toBe(false);
		expect(ig.insights).not.toBeNull();
	});
	test("imported videos carry who can see them (#901)", () => {
		const video = (
			id: string,
			platform: Channel["platform"],
			privacyStatus?: string,
		) => ({
			id,
			platform,
			videoId: id,
			channelId: "c",
			title: id,
			publishedAt: "2026-01-01T00:00:00.000Z",
			seenAt: "2026-01-01T00:00:00.000Z",
			...(privacyStatus ? { privacyStatus } : {}),
			observations: [],
			retention: [],
		});
		const model = buildPublishingMetricsRead(
			[channel("c")],
			[],
			{},
			{
				version: 1,
				importedAt: "2026-01-05T00:00:00.000Z",
				channels: [
					{
						channelId: "c",
						videos: [
							video("pub", "youtube", "public"),
							video("priv", "youtube", "private"),
							video("old", "youtube"),
							video("odd", "youtube", "scheduled"),
							video("ig", "instagram"),
						],
						stats: [],
						errors: [],
					},
				],
				unmapped: [],
			},
		);
		expect(
			model.channel_analysis?.channels[0]?.videos.map((v) => [
				v.id,
				v.visibility,
			]),
		).toEqual([
			["pub", "public"],
			["priv", "private"],
			["old", "unknown"],
			["odd", "unknown"],
			["ig", "public"],
		]);
	});
});

describe("a record's project in the read model", () => {
	const named = (folder: string) => ({ key: `key of ${folder.length}` });

	test("the caller names it; no name without a folder or a caller", () => {
		const records = [record("a", "c"), { ...record("b", "c"), project: "" }];
		const model = buildPublishingMetricsRead(
			[channel("c")],
			records,
			{},
			null,
			named,
		);
		expect(model.records.map((r) => r.project)).toEqual([
			{ key: "key of 2" },
			undefined,
		]);
		const unnamed = buildPublishingMetricsRead([channel("c")], records, {});
		expect(unnamed.records.map((r) => r.project)).toEqual([
			undefined,
			undefined,
		]);
		expect(JSON.stringify([model, unnamed])).not.toContain('"/p"');
	});

	test("a post keeps the project of the record that has one", () => {
		// the same post recorded twice; the later record (a restored one) has no folder
		const model = buildPublishingMetricsRead(
			[channel("c")],
			[
				record("a", "c"),
				{
					...record("b", "c"),
					postId: "post-a",
					project: "",
					createdAt: "2026-01-03T00:00:00.000Z",
				},
			],
			{},
			null,
			named,
		);
		const [account] = model.channels;
		if (!account) throw new Error("no channel");
		const posts = channelMetricVideos(account);
		expect(posts.map((post) => post.project)).toEqual([{ key: "key of 2" }]);
	});
});

describe("the answer with the newest curves only (#2865)", () => {
	const curve = (day: number, points: number) => ({
		fetchedAt: `2026-12-${day}T00:00:00.000Z`,
		points: Array.from({ length: points }, (_, i) => ({
			elapsed: (i + 1) / points,
			ratio: 0.5,
		})),
	});
	const video = (id: string, retention: ReturnType<typeof curve>[]) => ({
		id: `youtube:${id}`,
		platform: "youtube" as const,
		videoId: id,
		channelId: "yt",
		title: id,
		publishedAt: "2026-12-01T00:00:00.000Z",
		seenAt: "2026-12-20T00:00:00.000Z",
		observations: [],
		retention,
	});
	const model = buildPublishingMetricsRead(
		[channel("yt", "youtube")],
		[],
		{},
		{
			version: 1,
			channels: [
				{
					channelId: "yt",
					videos: [
						video("read", [curve(10, 2), curve(12, 3), curve(20, 0)]),
						video("empty", [curve(20, 0)]),
						video("none", []),
					],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		},
	);
	const curves = (answer: ReturnType<typeof withNewestCurves>) =>
		answer.channel_analysis?.channels[0]?.videos.map((v) =>
			v.retention.map((c) => [c.fetchedAt.slice(8, 10), c.points.length]),
		);

	test("keeps each video's newest curve that has points, and nothing else changes", () => {
		const newest = withNewestCurves(model);
		expect(curves(newest)).toEqual([[["12", 3]], [], []]);
		const without = (answer: typeof model) => ({
			...answer,
			channel_analysis: answer.channel_analysis && {
				...answer.channel_analysis,
				channels: answer.channel_analysis.channels.map((c) => ({
					...c,
					videos: c.videos.map(({ retention: _, ...v }) => v),
				})),
			},
		});
		expect(without(newest)).toEqual(without(model));
	});
	test("the answer it is made of keeps them all", () => {
		withNewestCurves(model);
		expect(curves(model)?.[0]).toHaveLength(3);
	});
	test("an answer without an analysis is itself", () => {
		const bare = buildPublishingMetricsRead([], [], {});
		expect(withNewestCurves(bare)).toBe(bare);
	});
});
