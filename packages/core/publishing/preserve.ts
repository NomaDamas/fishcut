// What a disconnect keeps and for how long (glossary 보존, 보존 기한; #1769). Pure: no file access and no Node import, so the
// screen words and the daemon read the same numbers (the web imports this module, as it imports metrics-read.ts).
//
// A disconnected channel's publish records, their metrics (관측), its channel analysis row and its claims are not deleted on
// the spot: they are written to one file under the account (service + account id) in `preserved/`, out of reach of every
// reader, and put back when the same account is connected again. The channel's insights file (#1770) goes with them. A
// different account never gets them. They go when the preserve limit has passed. `store.ts` does the files, `restore.ts` the merge.
import type { ChannelAnalysis } from "./analysis.ts";
import type { ChannelInsights } from "./insights.ts";
import {
	isPlatform,
	type MetricSnapshot,
	type Platform,
	type PublishRecord,
} from "./types.ts";

/** Days after which stored YouTube data that was READ that long ago is cut (policy III.E.4.c); `store.ts` and the screen's words take it from here. */
export const YOUTUBE_READ_DAYS = 30;

/** One day in milliseconds: the one place `store.ts` and this module take it from. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Days a disconnected channel's data stays preserved, per service. The table is the one place the numbers live (the CLI help
 * and the screen read it; the docs repeat the numbers and are changed with it).
 *
 * - TikTok and Instagram: 30 days, the length the repo already uses for the Meta data it keeps (`docs/decisions.md`
 *   2026-11-24). Neither service's terms name a number for "the person disconnected" (Meta: delete in a reasonable time),
 *   so this is a conservative choice and not a figure from a policy.
 * - YouTube: 7 days. YouTube API Services Developer Policies III.D.2.c.i ask for stored API data to be deleted within 7 days
 *   of a revocation, the figure `docs/decisions.md` 2026-11-16 (#1233) is built on. The 30-day read rule (III.E.4.c) still
 *   cuts what was read longer ago than that, in the preserved copy too (`PublishingStore.expirePreserved`).
 */
export const PRESERVE_DAYS: Readonly<Record<Platform, number>> = {
	youtube: 7,
	instagram: 30,
	tiktok: 30,
};

export const preserveDays = (platform: Platform): number =>
	PRESERVE_DAYS[platform];

/** The same for a service name as the daemon's JSON gives it (a plain string); undefined for a service this build does not know. */
export const preserveDaysFor = (platform: string): number | undefined =>
	isPlatform(platform) ? PRESERVE_DAYS[platform] : undefined;

/** The service a preserved file's name says (`<service>-<account hash>.json`); undefined for a name that does not start with one. */
export function preservedFileService(name: string): Platform | undefined {
	const service = name.split("-")[0] ?? "";
	return isPlatform(service) ? service : undefined;
}

/** When preserved data of a channel disconnected at `preservedAt` is deleted (ISO time). */
export function preservedUntil(
	platform: Platform,
	preservedAt: string,
): string {
	return new Date(
		Date.parse(preservedAt) + PRESERVE_DAYS[platform] * DAY_MS,
	).toISOString();
}

/** True once the limit has passed. A time that cannot be read counts as passed: the data must not stay for ever. */
export function preserveExpired(
	platform: Platform,
	preservedAt: string,
	now: number,
): boolean {
	const at = Date.parse(preservedAt);
	return !Number.isFinite(at) || now >= at + PRESERVE_DAYS[platform] * DAY_MS;
}

/** One preserved publish record with its metrics. A send that was still going is kept as `uncertain` (nobody is left to finish it). */
export interface PreservedRecord {
	readonly record: PublishRecord;
	readonly snapshots: readonly MetricSnapshot[];
}

/** The file `preserved/<service>-<account hash>.json`: everything one disconnected channel had. */
export interface PreservedChannel {
	readonly version: 1;
	readonly platform: Platform;
	/** The account on the service. The only key that decides who may take this data back. */
	readonly accountId: string;
	/** The local id the channel had: what its records and rows say until they are attached. */
	readonly channelId: string;
	/**
	 * When the channel was disconnected, and the preserve limit counts from here. A second disconnect of the same account
	 * while this file is still there merges into it and moves this time to the second one (the data just kept must not be
	 * deleted on the first disconnect's date); a file already past its limit is not merged but replaced.
	 */
	readonly preservedAt: string;
	readonly records: readonly PreservedRecord[];
	readonly analysis: ChannelAnalysis | null;
	/** The render hashes that were claimed for the channel (`claims/<channel id>-<sha256>`), so the duplicate guard comes back too. */
	readonly claims: readonly string[];
	/**
	 * The channel's insights file (`channel-insights/<id>.json`, #1770) without the blocks that are other people's words
	 * (`NEVER_PRESERVED_BLOCKS`); null when it had none. Absent in a file an older version wrote, which is read as null.
	 */
	readonly insights?: ChannelInsights | null;
}

/**
 * What `preserveChannelData` did: what it kept (undefined when nothing was) and the parts it could not read and left out
 * (`record:<file>`, `metrics:<record id>`, `analysis`, `insights`). A part that cannot be read never stops the disconnect.
 */
export interface PreserveResult {
	readonly preserved?: PreservedSummary;
	readonly skipped: readonly string[];
}

/** What a disconnect kept, as the answer says it. */
export interface PreservedSummary {
	/** When it is deleted if the account is not connected again. */
	readonly until: string;
	readonly records: number;
	readonly videos: number;
	readonly observations: number;
}

/** What a connection took back from the preserved data. */
export interface AttachedSummary {
	readonly records: number;
	readonly videos: number;
	readonly observations: number;
}
