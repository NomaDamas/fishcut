// What a channel analysis sync reads beyond the lists and the latest numbers (#1770): the series and the breakdowns the
// services give (YouTube daily numbers, traffic sources, countries, ages; Instagram account numbers by follower type,
// follower demographics). They live in one file per channel (`channel-insights/<channelId>.json`), not in
// `channel-analysis.json`: the status the screen polls every two seconds reads that file, and these tables are large.
// Nothing here calls a service or touches a file: `PublishingStore` reads and writes, `sync-insights.ts` fetches.

import { truthy } from "../kernel/index.ts";
import type { Platform } from "./types.ts";

export const CHANNEL_INSIGHTS_VERSION = 1 as const;

/**
 * A word a table keeps in a dimension cell (a country, a traffic source, a follower type, a column name): the one pattern
 * every reader of a service's answer (`Instagram.accountInsight`, `sync-insights.ts`) cuts words by, so a cell with an odd
 * character never reaches the file.
 */
export const INSIGHT_WORD = /^[A-Za-z0-9_ .:+-]{1,64}$/;

/**
 * One table a service gave: `columns` name the cells of each row (the dimensions first, then the numbers; the same shape
 * as an Analytics answer), `rows` are the lines. `readAt` is when the service was asked, which is what the 30-day rule
 * of YouTube data counts from. `since` and `until` say the dates a window block covers (ISO days or times).
 */
export interface InsightBlock {
	readonly readAt: string;
	readonly since?: string;
	readonly until?: string;
	readonly columns: readonly string[];
	readonly rows: readonly (readonly (string | number)[])[];
}

/** The file of one channel. `channel` holds blocks of the channel as a whole, `videos` the blocks of one video or post. */
export interface ChannelInsights {
	readonly version: typeof CHANNEL_INSIGHTS_VERSION;
	readonly channelId: string;
	readonly platform: Platform;
	readonly channel: Readonly<Record<string, InsightBlock>>;
	readonly videos: Readonly<
		Record<string, Readonly<Record<string, InsightBlock>>>
	>;
}

/**
 * A block a sync read and wants stored. `replace`: the block is the service's answer of now (YouTube series and
 * breakdowns). `append`: the rows are added to the stored ones, each row of one reading beginning with its window, and
 * only the newest `keep` rows stay (Instagram account numbers, which Instagram keeps for 90 days only).
 */
export interface InsightWrite {
	/** The post or video, or absent for the channel as a whole. */
	readonly videoId?: string;
	readonly id: string;
	readonly mode: "replace" | "append";
	readonly keep?: number;
	readonly block: InsightBlock;
}

/** The names of the blocks (the keys of `ChannelInsights.channel` and of each entry of `videos`). */
export const INSIGHT_BLOCKS = {
	// YouTube, a video: daily numbers, traffic sources, the retention curve's other columns, subscribers and not
	daily: "daily",
	traffic: "traffic",
	retentionDetail: "retention_detail",
	subscribed: "subscribed",
	// YouTube, the channel
	channelTraffic: "traffic",
	countries: "countries",
	demographics: "demographics",
	channelSubscribed: "subscribed",
	videosSubscribed: "videos_subscribed",
	// Instagram, the account
	reachByFollowType: "reach_follow_type",
	followsAndUnfollows: "follows_and_unfollows",
	profileLinksTaps: "profile_links_taps",
	accountsEngaged: "accounts_engaged",
	followerDemographics: "follower_demographics",
} as const;

/** Instagram keeps the account numbers for 90 days only: a block of readings keeps the rows of about as many days. */
export const ACCOUNT_ROWS_KEEP = 300;

/**
 * The blocks whose rows are added to, not replaced (the `append` writes of `sync-insights.ts`): the file merge of a restored
 * channel adds up their rows instead of choosing one reading.
 */
export const APPENDED_BLOCKS: ReadonlySet<string> = new Set([
	INSIGHT_BLOCKS.reachByFollowType,
	INSIGHT_BLOCKS.followsAndUnfollows,
	INSIGHT_BLOCKS.profileLinksTaps,
	INSIGHT_BLOCKS.accountsEngaged,
]);

/**
 * Blocks that are other people's words (Instagram comment text, #1771): never kept when a disconnect preserves the rest of
 * a channel's file, so they are gone at the disconnect (the person did not ask for the text to outlive the connection).
 */
export const NEVER_PRESERVED_BLOCKS: readonly string[] = ["comments"];

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** One table as written: a read time, column names and rows of cells. `since` and `until` are optional words. */
export function isInsightBlock(v: unknown): v is InsightBlock {
	if (!isRecord(v)) return false;
	return (
		typeof v.readAt === "string" &&
		(v.since === undefined || typeof v.since === "string") &&
		(v.until === undefined || typeof v.until === "string") &&
		Array.isArray(v.columns) &&
		v.columns.every((c) => typeof c === "string") &&
		Array.isArray(v.rows) &&
		v.rows.every((row) => Array.isArray(row))
	);
}

const isBlockMap = (v: unknown): v is Record<string, InsightBlock> =>
	isRecord(v) && Object.values(v).every(isInsightBlock);

/**
 * Whether a value is a channel's insights file in the shape this code writes, every table of it included: a `null` where
 * a table or a video should be, or a table without rows, makes the whole file damaged (never guessed at), so nothing that
 * walks the file has to check again. A file of another channel is not one either when `channelId` is given.
 */
export function isChannelInsights(
	v: unknown,
	channelId?: string,
): v is ChannelInsights {
	if (!isRecord(v)) return false;
	return (
		v.version === CHANNEL_INSIGHTS_VERSION &&
		typeof v.channelId === "string" &&
		(channelId === undefined || v.channelId === channelId) &&
		typeof v.platform === "string" &&
		isBlockMap(v.channel) &&
		isRecord(v.videos) &&
		Object.values(v.videos).every(isBlockMap)
	);
}

export const emptyInsights = (
	channelId: string,
	platform: Platform,
): ChannelInsights => ({
	version: CHANNEL_INSIGHTS_VERSION,
	channelId,
	platform,
	channel: {},
	videos: {},
});

const sameColumns = (a: InsightBlock, b: InsightBlock) =>
	a.columns.join("\u0000") === b.columns.join("\u0000");
const newestRows = (rows: InsightBlock["rows"], keep = rows.length) =>
	rows.slice(Math.max(0, rows.length - keep));

/** The newest rows of an appended block: the stored rows, then the new ones, cut to the last `keep`. */
function appended(
	old: InsightBlock | undefined,
	write: InsightWrite,
): InsightBlock {
	const { readAt, since, until, columns, rows } = write.block;
	const all =
		old && sameColumns(old, write.block) ? [...old.rows, ...rows] : rows;
	return {
		readAt,
		...truthy({ since, until }),
		columns,
		rows: newestRows(all, write.keep),
	};
}

/**
 * The file after a sync wrote its blocks. A block the sync did not write (its report failed, or was not due) stays as
 * it was. A write with no rows still replaces the old block of its name (the service now says there is nothing), but an
 * appended write with no rows keeps the stored rows and their window and only records that the service was asked.
 */
export function mergeInsights(
	prev: ChannelInsights | undefined,
	channelId: string,
	platform: Platform,
	writes: readonly InsightWrite[],
): ChannelInsights {
	const base = prev ?? emptyInsights(channelId, platform);
	const channel: Record<string, InsightBlock> = { ...base.channel };
	const videos: Record<string, Record<string, InsightBlock>> = {};
	for (const [id, blocks] of Object.entries(base.videos))
		videos[id] = { ...blocks };
	for (const w of writes) {
		let target: Record<string, InsightBlock> = channel;
		if (w.videoId) {
			target = videos[w.videoId] ?? {};
			videos[w.videoId] = target;
		}
		const old = target[w.id];
		if (w.mode === "append" && w.block.rows.length === 0) {
			// nothing came back: the stored rows and their window stay, only the read time moves, so the block is not asked
			// again on every sync (a first empty answer stores a table with no rows and no window: the next read starts as the
			// first one did)
			target[w.id] = old
				? { ...old, readAt: w.block.readAt }
				: { readAt: w.block.readAt, columns: w.block.columns, rows: [] };
			continue;
		}
		target[w.id] = w.mode === "append" ? appended(old, w) : w.block;
	}
	return { ...base, channelId, platform, channel, videos };
}

const entriesOf = (v: unknown) => (isRecord(v) ? Object.entries(v) : []);

/**
 * The blocks of a file that `keep` allows, the channel's and each video's (a video may be left with none), and whether any
 * went. What is not a table, or not a set of them (a file edited by hand), is nothing to keep.
 */
export function keptBlocks(
	file: ChannelInsights,
	keep: (name: string, block: unknown, ofVideo: boolean) => boolean,
) {
	let gone = false;
	const cut = (blocks: unknown, ofVideo: boolean) => {
		const all = entriesOf(blocks);
		const kept = all.filter(([name, b]) => keep(name, b, ofVideo));
		const lost = kept.length < all.length;
		if (lost) gone = true;
		return {
			kept: Object.fromEntries(kept) as Record<string, InsightBlock>,
			lost,
		};
	};
	const channel = cut(file.channel, false).kept;
	const videos = entriesOf(file.videos).map(([id, blocks]) => ({
		id,
		...cut(blocks, true),
	}));
	return { channel, videos, gone };
}

/** The videos that still have a block, as a file's `videos`. */
const withBlocks = (videos: ReturnType<typeof keptBlocks>["videos"]) =>
	Object.fromEntries(
		videos.filter((v) => Object.keys(v.kept).length).map((v) => [v.id, v.kept]),
	);

export const unlessEmpty = (
	file: ChannelInsights,
): ChannelInsights | undefined =>
	entriesOf(file.channel).length || entriesOf(file.videos).length
		? file
		: undefined;

/**
 * The 30-day rule for the YouTube file (YouTube API policy III.E.4.c): a block read before `cutoff` (an ISO time) goes,
 * then a video with no block, and the file when nothing is left (`undefined`). The age is the time the service was asked,
 * not the dates the rows describe: a block the cadence reads again within 30 days is never in danger.
 */
export function expireInsights(
	file: ChannelInsights,
	cutoff: string,
): ChannelInsights | undefined {
	const { channel, videos, gone } = keptBlocks(
		file,
		// a table that is not one (a file edited by hand) is not kept: it has no read time to count 30 days from
		(_name, b) => isInsightBlock(b) && b.readAt >= cutoff,
	);
	const left = withBlocks(videos);
	// nothing expired: the same object, so the caller writes nothing
	return unlessEmpty(
		gone || Object.keys(left).length < videos.length
			? { ...file, channel, videos: left }
			: file,
	);
}

/**
 * What a disconnect may keep of a file: without the blocks in `NEVER_PRESERVED_BLOCKS`, and without a video that has no
 * block left. `undefined` when nothing is left to keep. The same object when nothing was taken out.
 */
export function preservable(
	file: ChannelInsights | undefined,
): ChannelInsights | undefined {
	if (!file) return undefined;
	const { channel, videos, gone } = keptBlocks(
		file,
		(name) => !NEVER_PRESERVED_BLOCKS.includes(name),
	);
	return unlessEmpty(
		gone ? { ...file, channel, videos: withBlocks(videos) } : file,
	);
}

/** Two readings of an appended block as one: every row once, in the order of the windows, the newest `ACCOUNT_ROWS_KEEP`. */
function unionAppended(a: InsightBlock, b: InsightBlock): InsightBlock {
	const newer = b.readAt > a.readAt ? b : a;
	if (!sameColumns(a, b)) return newer;
	const seen = new Set<string>();
	const rows = [...a.rows, ...b.rows].filter((row) => {
		const key = JSON.stringify(row);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	rows.sort((x, y) =>
		JSON.stringify(x.slice(0, 2)).localeCompare(JSON.stringify(y.slice(0, 2))),
	);
	return { ...newer, rows: newestRows(rows, ACCOUNT_ROWS_KEEP) };
}

/**
 * Two files of one account as one (a disconnect that kept a file, then another; or a kept file coming back to a channel
 * that already has one): for each table the reading with the later `readAt` wins and a tie keeps the one of `current`, so
 * what is there is never overwritten by an older reading; the rows of an appended block are added up. The result belongs
 * to the channel `channelId` of `platform` (a kept file carries the id the channel had, and a file whose `channelId` is not
 * its file name is damaged). Merging a file in twice is the same as once.
 */
export function mergeInsightFiles(
	current: ChannelInsights | undefined,
	saved: ChannelInsights,
	channelId: string,
	platform: Platform,
): ChannelInsights {
	const pick = (
		name: string,
		a: InsightBlock | undefined,
		b: InsightBlock,
	): InsightBlock => {
		if (!a) return b;
		if (APPENDED_BLOCKS.has(name)) return unionAppended(a, b);
		return b.readAt > a.readAt ? b : a;
	};
	const blocks = (
		a: Readonly<Record<string, InsightBlock>>,
		b: Readonly<Record<string, InsightBlock>>,
	): Record<string, InsightBlock> => {
		const out: Record<string, InsightBlock> = { ...a };
		for (const [name, block] of Object.entries(b))
			out[name] = pick(name, a[name], block);
		return out;
	};
	const base = current ?? emptyInsights(channelId, platform);
	const videos: Record<string, Record<string, InsightBlock>> = {};
	for (const [id, b] of Object.entries(base.videos)) videos[id] = { ...b };
	for (const [id, b] of Object.entries(saved.videos))
		videos[id] = blocks(videos[id] ?? {}, b);
	return {
		version: CHANNEL_INSIGHTS_VERSION,
		channelId,
		platform,
		channel: blocks(base.channel, saved.channel),
		videos,
	};
}

/** What the screen and the CLI say about a file without its tables: when it was last read and how much it holds. */
export interface InsightsSummary {
	readonly readAt: string;
	/** Blocks of the channel as a whole, by name, with the rows each holds. */
	readonly channel: Readonly<Record<string, number>>;
	/** Videos (or posts) with at least one block, and the blocks all of them hold. */
	readonly videos: number;
	readonly videoBlocks: number;
}

export function summarizeInsights(file: ChannelInsights): InsightsSummary {
	const videos = Object.values(file.videos);
	const videoBlocks = videos.flatMap((blocks) => Object.values(blocks));
	return {
		readAt: [...Object.values(file.channel), ...videoBlocks].reduce(
			(newest, b) => (b.readAt > newest ? b.readAt : newest),
			"",
		),
		channel: Object.fromEntries(
			Object.entries(file.channel).map(([id, b]) => [id, b.rows.length]),
		),
		videos: videos.length,
		videoBlocks: videoBlocks.length,
	};
}

/** The day (`YYYY-MM-DD`, UTC) of a time in ms. */
export const isoDay = (ms: number): string =>
	new Date(ms).toISOString().slice(0, 10);

/** The most recent `readAt` of a block, or undefined when the block was never read. */
export const blockReadAt = (
	file: ChannelInsights | undefined,
	id: string,
	videoId?: string,
): string | undefined =>
	(videoId ? file?.videos[videoId]?.[id] : file?.channel[id])?.readAt;
