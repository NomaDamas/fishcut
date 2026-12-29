// Merging one channel's saved data into a channel (glossary 복구, 보존; #1769). Pure: no file access. Two callers use it:
//   - a connection takes back what a disconnect preserved (`PublishingStore.attachPreserved`), and
//   - `publish restore` merges a 지표 사본, the daemon's `GET /api/publishing/metrics` answer saved to a file
//     (`readMetricsCopy`, then `PublishingStore.restoreChannelData`).
//
// Merge, never overwrite: what the channel already has stays; an older value never replaces a newer one (the row with the
// later `seenAt` wins a key); a time that is already there (`fetchedAt`) is not added twice; a record that exists is
// skipped whole. Rows match by `platform` + `videoId`, the key the sync (`mergeChannelRead`) uses.

import { truthy } from "../kernel/index.ts";
import type { ChannelAnalysis } from "./analysis.ts";
import { readFailure } from "./failure.ts";
import {
	type MetricsRecordRead,
	PUBLISHING_METRICS_SCHEMA,
} from "./metrics-read.ts";
import {
	isPlatform,
	type MetricSnapshot,
	type Platform,
	PRIVACY,
	PublishError,
	type PublishRecord,
	type RecordStatus,
} from "./types.ts";

type Row = ChannelAnalysis["videos"][number];

/** A record id becomes a file name (`records/<id>.json`, `metrics/<id>.json`): only plain characters pass. */
export const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
/** A claim's name after the channel id is a render's hash: a file name too. */
export const CLAIM_HASH = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/;

/** A saved record with its metrics, ready to be written for a channel. */
export interface SavedRecord {
	readonly record: PublishRecord;
	readonly snapshots: readonly MetricSnapshot[];
}

/** What a merge takes: the channel's analysis row (or none) and its records. */
export interface Saved {
	readonly analysis: ChannelAnalysis | null;
	readonly records: readonly SavedRecord[];
}

/** How many of each a merge added or left. */
export interface MergeCounts {
	videosMatched: number;
	videosAdded: number;
	videosOtherPlatform: number;
	observationsAdded: number;
	retentionAdded: number;
	followersAdded: number;
	recordsRestored: number;
	recordsSkipped: number;
	recordsOtherPlatform: number;
	recordObservationsAdded: number;
}

export const emptyCounts = (): MergeCounts => ({
	videosMatched: 0,
	videosAdded: 0,
	videosOtherPlatform: 0,
	observationsAdded: 0,
	retentionAdded: 0,
	followersAdded: 0,
	recordsRestored: 0,
	recordsSkipped: 0,
	recordsOtherPlatform: 0,
	recordObservationsAdded: 0,
});

const timeOf = (v: { fetchedAt: string }): number => Date.parse(v.fetchedAt);

/**
 * `into` plus every item of `from` whose `fetchedAt` is not in `into` already (the first one of a time wins, so a stored
 * value is never replaced), oldest first. With nothing to add, `into` comes back untouched and in its order.
 */
export function mergeByTime<T extends { fetchedAt: string }>(
	into: readonly T[],
	from: readonly T[],
): { merged: T[]; added: number } {
	const seen = new Set(into.map((v) => v.fetchedAt));
	const extra: T[] = [];
	for (const v of from) {
		if (seen.has(v.fetchedAt)) continue;
		seen.add(v.fetchedAt);
		extra.push(v);
	}
	if (extra.length === 0) return { merged: [...into], added: 0 };
	const merged = [...into, ...extra].sort(
		(a, b) => timeOf(a) - timeOf(b) || a.fetchedAt.localeCompare(b.fetchedAt),
	);
	return { merged, added: extra.length };
}

/**
 * Merges a saved analysis row into a channel's row (or into none). Videos match by `platform` + `videoId`; a matched row
 * keeps every key either side has, and where both have one the row seen later wins it (a tie goes to `into`). `missing` is
 * the newer row's own: the sync clears it when a list names the video again, so an older `missing` must not come back.
 * `visibility` is derived by the read model and is not stored. The row's `sync` and `errors` describe the last read of the
 * channel and stay the channel's own: a row made here starts with no sync and no errors. A video of another platform is left
 * out, and every video and the row say `to.channelId`.
 */
export function mergeAnalysisRow(
	into: ChannelAnalysis | undefined,
	from: ChannelAnalysis,
	to: { channelId: string; platform: Platform },
): { row: ChannelAnalysis; counts: MergeCounts } {
	const counts = emptyCounts();
	const videos: Row[] = [...(into?.videos ?? [])];
	const index = new Map(
		videos.map((v, i) => [`${v.platform}:${v.videoId}`, i]),
	);
	for (const saved of from.videos) {
		if (saved.platform !== to.platform) {
			counts.videosOtherPlatform++;
			continue;
		}
		const { visibility: _derived, ...plain } = saved as Row & {
			visibility?: unknown;
		};
		const key = `${plain.platform}:${plain.videoId}`;
		const at = index.get(key) ?? videos.length;
		const current = videos[at];
		const observations = mergeByTime(
			current?.observations ?? [],
			plain.observations,
		);
		const retention = mergeByTime(current?.retention ?? [], plain.retention);
		counts.observationsAdded += observations.added;
		counts.retentionAdded += retention.added;
		const own = {
			channelId: to.channelId,
			observations: observations.merged,
			retention: retention.merged,
		};
		if (!current) {
			counts.videosAdded++;
			index.set(key, at);
			videos.push({ ...plain, ...own });
			continue;
		}
		counts.videosMatched++;
		const [newer, older] =
			Date.parse(plain.seenAt) > Date.parse(current.seenAt)
				? [plain, current]
				: [current, plain];
		const { missing: _stale, ...olderKeys } = older as Row & {
			missing?: unknown;
		};
		videos[at] = { ...olderKeys, ...newer, ...own } as Row;
	}
	const stats = mergeByTime(into?.stats ?? [], from.stats);
	counts.followersAdded = stats.added;
	// a post with a row is marked by the row, so one that either side brings a row for leaves the list
	const rowed = new Set(
		videos.flatMap((v) => (v.platform === to.platform ? [v.videoId] : [])),
	);
	const missingPosts = [
		...new Set([...(into?.missingPosts ?? []), ...(from.missingPosts ?? [])]),
	].filter((id) => !rowed.has(id));
	const { missingPosts: _before, ...kept } = into ?? {
		channelId: to.channelId,
		errors: [],
	};
	const row: ChannelAnalysis = {
		...kept,
		videos,
		stats: stats.merged,
		...(missingPosts.length ? { missingPosts } : {}),
	};
	return { row, counts };
}

// ---- the 지표 사본

const RECORD_STATUS: readonly RecordStatus[] = [
	"uploading",
	"complete",
	"failed",
	"uncertain",
];

const ISO_EXAMPLE = "2026-11-24T11:14:03.367Z";

const bad = (reason: string): PublishError =>
	new PublishError("bad_copy", `metrics copy: ${reason}`);

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
/**
 * A time as the daemon writes it: `Date#toISOString()` (`2026-11-24T11:14:03.367Z`). Only that form passes: the merge compares
 * times as text (the 30-day cut, `mergeByTime`'s duplicate check), and `...:03Z`, a `+09:00` offset or a bare date would
 * compare as another time than the instant they name.
 */
const isTime = (v: unknown): v is string => {
	if (typeof v !== "string") return false;
	const at = Date.parse(v);
	return Number.isFinite(at) && new Date(at).toISOString() === v;
};
/** An address a person may be sent to: the services' own are https. */
const isWebAddress = (v: unknown): boolean =>
	typeof v === "string" && v.startsWith("https://");

/** A row's own time, which must be there. */
function needTime(
	row: Record<string, unknown>,
	key: string,
	where: string,
): void {
	if (!isTime(row[key]))
		throw bad(`${where} has no ISO ${key} (like ${ISO_EXAMPLE})`);
}

function checkTimed(
	list: unknown,
	where: string,
	extra: (item: Record<string, unknown>) => string | undefined,
): void {
	if (!Array.isArray(list)) throw bad(`${where} is not a list`);
	list.forEach((item, i) => {
		const row = isObject(item) ? item : {};
		needTime(row, "fetchedAt", `${where}[${i}]`);
		const problem = extra(row);
		if (problem) throw bad(`${where}[${i}] ${problem}`);
	});
}

function checkObservation(item: Record<string, unknown>): string | undefined {
	if (!isObject(item.values)) return "has no values";
	if (!Array.isArray(item.gaps)) return "has no gaps";
	return undefined;
}

function checkVideo(video: unknown, i: number): void {
	const where = `channel_analysis video ${i}`;
	if (!isObject(video)) throw bad(`${where} is not an object`);
	if (!isPlatform(video.platform)) throw bad(`${where} has no platform`);
	if (typeof video.videoId !== "string" || video.videoId === "")
		throw bad(`${where} has no videoId`);
	if (typeof video.id !== "string" || video.id === "")
		throw bad(`${where} has no id`);
	if (typeof video.title !== "string") throw bad(`${where} has no title`);
	needTime(video, "publishedAt", where);
	needTime(video, "seenAt", where);
	for (const key of ["url", "thumbnailUrl"])
		if (video[key] !== undefined && !isWebAddress(video[key]))
			throw bad(`${where} ${key} is not an https address`);
	checkTimed(video.observations, `${where} observations`, checkObservation);
	checkTimed(video.retention, `${where} retention`, (r) =>
		Array.isArray(r.points) ? undefined : "has no points",
	);
}

function checkRecord(r: unknown, i: number): MetricsRecordRead {
	const where = `record ${i}`;
	if (!isObject(r)) throw bad(`${where} is not an object`);
	if (typeof r.recordId !== "string" || !RECORD_ID.test(r.recordId))
		throw bad(`${where} has no usable recordId`);
	if (!isPlatform(r.platform)) throw bad(`${where} has no platform`);
	if (typeof r.title !== "string") throw bad(`${where} has no title`);
	if (!(PRIVACY as readonly unknown[]).includes(r.privacy))
		throw bad(`${where} has no privacy`);
	if (!(RECORD_STATUS as readonly unknown[]).includes(r.status))
		throw bad(`${where} has no status`);
	needTime(r, "publishedAt", where);
	for (const key of ["postId", "url"])
		if (r[key] !== undefined && typeof r[key] !== "string")
			throw bad(`${where} ${key} is not text`);
	if (r.url !== undefined && !isWebAddress(r.url))
		throw bad(`${where} url is not an https address`);
	if (
		r.error !== undefined &&
		(!isObject(r.error) ||
			typeof r.error.code !== "string" ||
			typeof r.error.message !== "string")
	)
		throw bad(`${where} error is not a code and a message`);
	// absent in a copy saved before the answer named projects
	if (
		r.project !== undefined &&
		(!isObject(r.project) ||
			typeof r.project.key !== "string" ||
			(r.project.id !== undefined && typeof r.project.id !== "string"))
	)
		throw bad(`${where} project is not a key`);
	checkTimed(r.observations, `${where} observations`, checkObservation);
	return r as unknown as MetricsRecordRead;
}

/** What one channel's rows of a 지표 사본 say, checked. */
export interface MetricsCopyPart {
	/** The platform and account the copy says the source channel is on; null where the copy does not say. */
	readonly platform: Platform | null;
	readonly accountId: string | null;
	readonly analysis: ChannelAnalysis | null;
	readonly records: readonly MetricsRecordRead[];
}

/**
 * Reads the rows of ONE channel (`from`) out of a 지표 사본: the text of `GET /api/publishing/metrics`. Every row of that
 * channel is checked before anything is used (a copy comes from outside: a bad row refuses the whole copy), rows of other
 * channels are not looked at. Throws `bad_copy`.
 */
export function readMetricsCopy(text: string, from: string): MetricsCopyPart {
	let copy: unknown;
	try {
		copy = JSON.parse(text);
	} catch {
		// the parser's words quote the file, which holds the channel's own numbers
		throw bad("not JSON");
	}
	if (!isObject(copy) || copy.schema !== PUBLISHING_METRICS_SCHEMA)
		throw bad(
			`not a copy of the daemon's metrics answer (schema ${PUBLISHING_METRICS_SCHEMA} expected)`,
		);
	if (!Array.isArray(copy.records)) throw bad("records is not a list");
	const records = copy.records
		.map((r, i) => ({ r, i }))
		.filter(({ r }) => isObject(r) && r.channelId === from)
		.map(({ r, i }) => checkRecord(r, i));
	let analysis: ChannelAnalysis | null = null;
	const section = copy.channel_analysis;
	if (section !== null && section !== undefined) {
		if (!isObject(section) || !Array.isArray(section.channels))
			throw bad("channel_analysis is not an analysis");
		const row = section.channels.find(
			(c) => isObject(c) && c.channelId === from,
		);
		if (row !== undefined) {
			const r = row as Record<string, unknown>;
			if (!Array.isArray(r.videos)) throw bad("the analysis row has no videos");
			for (const [i, v] of r.videos.entries()) checkVideo(v, i);
			checkTimed(r.stats ?? [], "channel_analysis stats", (s) =>
				typeof s.followers === "number" ? undefined : "has no followers",
			);
			const gone = r.missingPosts ?? [];
			if (
				!Array.isArray(gone) ||
				!gone.every((id) => typeof id === "string" && id !== "")
			)
				throw bad("the analysis row's missingPosts is not a list of post ids");
			analysis = {
				channelId: from,
				...(gone.length ? { missingPosts: gone as string[] } : {}),
				videos: r.videos as ChannelAnalysis["videos"],
				stats: (r.stats ?? []) as ChannelAnalysis["stats"],
				errors: [],
			};
		}
	}
	if (records.length === 0 && analysis === null)
		throw bad(`it has no rows of channel ${from}`);
	const listed = Array.isArray(copy.channels)
		? copy.channels.find((c) => isObject(c) && c.id === from)
		: undefined;
	const account =
		isObject(listed) && isObject(listed.account) ? listed.account.id : null;
	return {
		platform:
			isObject(listed) && isPlatform(listed.platform) ? listed.platform : null,
		accountId: typeof account === "string" && account !== "" ? account : null,
		analysis,
		records,
	};
}

/**
 * The records of a copy as records the store keeps. The answer holds what the screen shows, so the file name, the hash, the
 * byte count, the project folder (its key names no folder) and the approval of a publish are not in it: they are left empty.
 * An empty hash claims nothing, so a restored record does not stop a second send of the same render (the claim is not
 * restored).
 */
export function savedFromCopy(part: MetricsCopyPart, channelId: string): Saved {
	return {
		analysis: part.analysis,
		records: part.records.map((r) => ({
			record: {
				id: r.recordId,
				project: "",
				channelId,
				platform: r.platform,
				filename: "",
				sha256: "",
				bytes: 0,
				title: r.title,
				privacy: r.privacy,
				// a copy cannot say whether a send that was still going finished: it is `uncertain`, never sent again
				status: r.status === "uploading" ? "uncertain" : r.status,
				...truthy({ postId: r.postId, url: r.url }),
				// the copy comes from outside: the failure is read word by word, and left out when it is not one
				...(r.error
					? {
							error: {
								code: r.error.code,
								message: r.error.message,
								...truthy({ failure: readFailure(r.error.failure) }),
							},
						}
					: {}),
				approval: "",
				createdAt: r.publishedAt,
			},
			snapshots: r.observations.map((o) => ({
				recordId: r.recordId,
				platform: r.platform,
				fetchedAt: o.fetchedAt,
				values: o.values,
				gaps: o.gaps,
			})),
		})),
	};
}

/** What `publish restore` answers (`POST /api/publishing/channels/<channel>/restore`). */
export interface RestoreReport {
	readonly dry_run: boolean;
	/** The channel id the copy's rows came from, and the channel they went into. */
	readonly from: string;
	readonly channel: string;
	readonly platform: Platform;
	/** The accounts of the two channels; null where unknown. They must be equal unless the person allowed otherwise. */
	readonly source_account: string | null;
	readonly target_account: string | null;
	readonly videos: { matched: number; added: number; other_platform: number };
	/** Observations, retention curves and follower lines added to the analysis row. */
	readonly observations_added: number;
	readonly retention_added: number;
	readonly followers_added: number;
	readonly records: {
		restored: number;
		skipped: number;
		other_platform: number;
	};
	/** Observations added to the restored records. */
	readonly record_observations_added: number;
}
