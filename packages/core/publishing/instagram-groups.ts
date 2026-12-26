// The groups of Instagram insights a sync asks (#1770), as data, and every count that is made from them. One place: the
// requests one reel, one post and the account cost are NOT written as numbers anywhere (`analysis.ts`, the screen, the CLI
// help and the tests read these), so adding or removing a group moves every number and every sentence that tells it.
// Pure (no Node, no file): the screen imports it through `analysis.ts`.
import { INSIGHT_BLOCKS } from "./insights.ts";

/** A request of a post's insights: the metrics asked together. `extra`: a group added in #1770, whose failure is never a gap of the numbers. */
export interface InsightGroup {
	readonly id: string;
	readonly metrics: readonly string[];
	readonly extra?: true;
	/** Only a reel has these (`ig_reels_avg_watch_time`). */
	readonly reelsOnly?: true;
}

/** What `publish metrics` asks, and the first requests of a sync: the views and reach, and a reel's watch time. Unchanged. */
export const CORE_INSIGHT_GROUPS: readonly InsightGroup[] = [
	{
		id: "views",
		metrics: ["views", "reach", "likes", "comments", "shares", "saved"],
	},
	{ id: "watch", metrics: ["ig_reels_avg_watch_time"], reelsOnly: true },
];

/**
 * The groups a sync adds (#1770), by the kind of post. Each is its own request. The documentation marks
 * `ig_reels_video_view_total_time`, `reels_skip_rate` and `total_interactions` as in development, so none of them rides
 * with the views and reach or with another of its kind; `reposts` goes with `total_interactions` (both are the interaction
 * counts of the same posts). `follows` and `profile_visits` are listed for feed posts (and stories), not for reels.
 */
export const INSTAGRAM_EXTRA_GROUPS: Readonly<
	Record<"REELS" | "FEED", readonly InsightGroup[]>
> = {
	REELS: [
		{
			id: "total_time",
			metrics: ["ig_reels_video_view_total_time"],
			extra: true,
		},
		{ id: "skip_rate", metrics: ["reels_skip_rate"], extra: true },
		{
			id: "interactions",
			metrics: ["total_interactions", "reposts"],
			extra: true,
		},
	],
	FEED: [
		{
			id: "interactions",
			metrics: ["total_interactions", "reposts"],
			extra: true,
		},
		{ id: "follows", metrics: ["follows", "profile_visits"], extra: true },
	],
};

/** The scope of `errors` for a post's insight group (the screen has a word for each). */
export const insightGroupScope = (groupId: string): string =>
	`insights_${groupId}`;

/** One account insight: one request, one table (`id`), one scope of `errors` of its own. */
export interface AccountGroup {
	readonly scope: string;
	readonly id: string;
	readonly metric: string;
	readonly breakdown?: string;
	/** `window`: the numbers of the whole days since the last reading, appended; `lifetime`: the audience of now, replaced weekly. */
	readonly kind: "window" | "lifetime";
}

/** The breakdowns of the follower demographics: each is its own request, table and scope, so one that fails never blocks another. */
const DEMOGRAPHIC_BREAKDOWNS = ["age", "city", "country", "gender"] as const;

/** The account insights, one request each (the table is the whole list: nothing rides with another). */
export const INSTAGRAM_ACCOUNT_GROUPS: readonly AccountGroup[] = [
	{
		scope: "account_reach",
		id: INSIGHT_BLOCKS.reachByFollowType,
		metric: "reach",
		breakdown: "follow_type",
		kind: "window",
	},
	{
		scope: "account_follows",
		id: INSIGHT_BLOCKS.followsAndUnfollows,
		metric: "follows_and_unfollows",
		breakdown: "follow_type",
		kind: "window",
	},
	{
		scope: "account_profile_taps",
		id: INSIGHT_BLOCKS.profileLinksTaps,
		metric: "profile_links_taps",
		breakdown: "contact_button_type",
		kind: "window",
	},
	{
		scope: "account_engaged",
		id: INSIGHT_BLOCKS.accountsEngaged,
		metric: "accounts_engaged",
		kind: "window",
	},
	...DEMOGRAPHIC_BREAKDOWNS.map(
		(breakdown): AccountGroup => ({
			scope: `account_demographics_${breakdown}`,
			id: `${INSIGHT_BLOCKS.followerDemographics}_${breakdown}`,
			metric: "follower_demographics",
			breakdown,
			kind: "lifetime",
		}),
	),
];

/**
 * The insights requests one reel costs in a sync: the views and reach, the watch time, and the groups of #1770. The test of the
 * Instagram sync holds this equal to what `Instagram.insights` sends.
 */
export const INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL =
	CORE_INSIGHT_GROUPS.length + INSTAGRAM_EXTRA_GROUPS.REELS.length;
/** The same for a post that is not a reel (a photo, a carousel, a video in the feed): views and reach, interactions, follows. */
export const INSTAGRAM_INSIGHTS_REQUESTS_PER_POST =
	CORE_INSIGHT_GROUPS.filter((g) => !g.reelsOnly).length +
	INSTAGRAM_EXTRA_GROUPS.FEED.length;
/** The account insights one sync asks at most: every group once (a sync that finds none due asks none). */
export const INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS =
	INSTAGRAM_ACCOUNT_GROUPS.length;
