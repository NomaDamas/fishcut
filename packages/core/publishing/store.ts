// The publishing state in the data folder (`<data dir>/publishing/`), no secret in it:
//   state.json          channels, saved words (게시 글), the channel chosen per project, and which project is a 새 판 of
//                       which (#2673). One writer: the daemon.
//   records/<id>.json   one file per publish (게시 기록), written by the worker that sends the file, so no writer
//                       overwrites another's. `workspace adopt` rewrites the folder a record names (#2703), and only
//                       while no worker is sending that project.
//   claims/<key>        exists while a file's publish to a channel is claimed (O_EXCL), so the same render is not sent
//                       twice to one channel; a publish that sent nothing removes its claim, one that may have sent
//                       something keeps it.
//   schedules/<id>.json one file per 게시 예약 (schedule.ts); the daemon is the only writer.
//   locks/<channel>     held while a token is in use (a refresh may replace a stored token).
//   preserved/<key>.json  what a disconnected channel had, kept under its account for the preserve limit (preserve.ts, #1769).
//   apps.json           the apps' ids (apps.ts).
//   channel-analysis.json  the lists and numbers of the channel analysis (analysis.ts).
//   channel-insights/<channel>.json  the series and breakdowns one channel's sync reads (insights.ts, #1770): large, and
//                       never read by the sync status the screen polls. The reads that need a permission beyond the
//                       lists (YouTube reach and revenue, Instagram comment text, #1771) are blocks of the same file
//                       (channel-detail.ts), seen through `channelDetail` and `updateChannelDetail`.
// The token vault is the keychain (vault.ts).
import { createHash } from "node:crypto";
import {
	chmodSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { join } from "node:path";
import type {
	ChannelAnalysis,
	ChannelAnalysisState,
	ChannelSyncAnalysisState,
} from "./analysis.ts";
import { latestChannelStat } from "./analysis.ts";
import {
	type ChannelDetail,
	cutComments,
	detailOf,
	withDetail,
} from "./channel-detail.ts";
import { isMissing, networkWord } from "./http.ts";
import {
	type ChannelInsights,
	expireInsights,
	isChannelInsights,
	mergeInsightFiles,
	preservable,
} from "./insights.ts";
import {
	type AttachedSummary,
	DAY_MS,
	PRESERVE_DAYS,
	type PreservedChannel,
	type PreservedRecord,
	type PreserveResult,
	preservedFileService,
	preservedUntil,
	preserveExpired,
	YOUTUBE_READ_DAYS,
} from "./preserve.ts";
import {
	CLAIM_HASH,
	emptyCounts,
	type MergeCounts,
	mergeAnalysisRow,
	mergeByTime,
	RECORD_ID,
	type Saved,
	type SavedRecord,
} from "./restore.ts";
import {
	type Channel,
	type DriveState,
	isPlatform,
	type MetricSnapshot,
	type PinnedTemplate,
	type Platform,
	type PublishCopy,
	PublishError,
	type PublishRecord,
} from "./types.ts";
import {
	NO_VIDEO_GROUPS,
	type VideoGroups,
	validVideoGroups,
} from "./video-groups.ts";

export interface PublishingState {
	readonly version: 1;
	readonly channels: readonly Channel[];
	readonly copies: Readonly<Record<string, PublishCopy>>;
	/** Every saved change of a project's words, oldest first: one entry per edit the person made (restoring is an edit too). */
	readonly copyHistory: Readonly<Record<string, readonly CopyEntry[]>>;
	/** 올릴 채널 (glossary, #2290) by project folder: a channel's id, or "" for a video said to go to none. */
	readonly selections: Readonly<Record<string, string>>;
	/** The channel picked last for a video in each language (`scriptLanguageOf`, #2944). Absent: none was. */
	readonly lastChannelByLanguage?: Readonly<Record<string, string>>;
	/** The one picked last for a video whose language nothing says; before #2944, for any video. Absent: none was. */
	readonly lastChannel?: string;
	/** The Google Drive connection's account (#1591); the token is in the vault. Absent when Drive is not connected. */
	readonly drive?: DriveState;
	/** The saved pinned comment templates (glossary 고정 댓글 템플릿, #1867), in the order they were first saved. Absent: none. */
	readonly pinnedTemplates?: readonly PinnedTemplate[];
	/**
	 * 새 판 folder to the folder of the first video of its line (#2673): their posts are posts of one video. Absent: none.
	 * The folders are the ones publish records name, so a line holds after a folder is gone or its title changed.
	 */
	readonly editions?: Readonly<Record<string, string>>;
	/** Posts a person put together or took apart for the 지표 page (#2686), by post id. Absent: nothing was. */
	readonly videoGroups?: VideoGroups;
}
const EMPTY: PublishingState = {
	version: 1,
	channels: [],
	copies: {},
	copyHistory: {},
	selections: {},
};
/** The saved pinned comment templates (#1867) are a list of a name and an object of texts; absent is fine (an older file). */
function validPinnedTemplates(value: unknown): boolean {
	if (value === undefined) return true;
	return (
		Array.isArray(value) &&
		value.every(
			(t) =>
				typeof t?.name === "string" &&
				typeof t.variants === "object" &&
				t.variants !== null &&
				!Array.isArray(t.variants),
		)
	);
}
export const COPY_HISTORY_MAX = 200;

/** 올릴 채널 of one video (`PublishingStore.videoChannel`). */
export interface VideoChannel {
	/** A channel was picked for this video, or it was said to go to none. */
	readonly picked: boolean;
	readonly channel?: Channel;
}
/** YouTube API policy III.E.4.c (#1233): stored YouTube API data is refreshed or deleted within 30 days. */
export const YOUTUBE_DATA_MAX_AGE_MS = YOUTUBE_READ_DAYS * DAY_MS;

/** One step of the saved words' history. */
export interface CopyEntry {
	readonly at: string;
	readonly copy: PublishCopy;
	/** What the step was: an edit of one field, or a restore of an older step. */
	readonly label: string;
}

/**
 * A publishing file exists but cannot be read safely. Missing files remain an empty store. `cause` is the error, of which
 * only the kind is said (`EACCES`, `SyntaxError`; its text holds a path or a piece of the file), or left out when the file
 * was read and is not the shape Fishcut writes. An error that already says what is wrong comes back as it is.
 */
export function publishingStorageError(cause?: unknown): PublishError {
	if (cause instanceof PublishError) return cause;
	return new PublishError(
		"storage_unavailable",
		`publishing data could not be read safely (${cause === undefined ? "a file is damaged" : networkWord(cause)}); check the Fishcut data folder and restore the file before trying again`,
		false,
		{ step: "storage", why: "local" },
	);
}

/**
 * A JSON file of the store, checked by `valid`. A file that is not there gives `absent`; one that cannot be read, or that
 * `valid` refuses, is `storage_unavailable`.
 */
function readStored<T>(
	path: string,
	absent: T,
	valid: (value: T) => boolean,
): T {
	try {
		const value = JSON.parse(readFileSync(path, "utf8")) as T;
		if (!valid(value)) throw publishingStorageError();
		return value;
	} catch (error) {
		if (isMissing(error)) return absent;
		throw publishingStorageError(error);
	}
}

/** Makes a file that says this process holds it (a claim, a lock). False when the file is there already (`wx`). */
function takeFile(path: string): boolean {
	try {
		const fd = openSync(path, "wx", 0o600);
		writeSync(fd, String(process.pid));
		closeSync(fd);
		return true;
	} catch (error) {
		if ((error as { code?: unknown } | null)?.code === "EEXIST") return false;
		throw publishingStorageError(error);
	}
}

/** The names in a folder that is swept now and then. None while it is not there or cannot be listed: the next sweep looks again. */
function sweepable(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		// see above
		return [];
	}
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		// no such process is the answer "no"
		return false;
	}
}

export function writeAtomic(path: string, text: string): void {
	const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
	writeFileSync(tmp, text, { mode: 0o600 });
	chmodSync(tmp, 0o600);
	renameSync(tmp, path);
}
const writeJson = (path: string, value: unknown, indent = 2) =>
	writeAtomic(path, `${JSON.stringify(value, null, indent)}\n`);

/** The oldest time YouTube data may have been read at (`YOUTUBE_DATA_MAX_AGE_MS`). */
const youTubeCutoff = (now: number) =>
	new Date(now - YOUTUBE_DATA_MAX_AGE_MS).toISOString();

/** The readings made at `cutoff` or later; the same list comes back when none is older. */
function recent<T extends { fetchedAt: string }>(
	list: readonly T[],
	cutoff: string,
): readonly T[] {
	const kept = list.filter((o) => o.fetchedAt >= cutoff);
	return kept.length === list.length ? list : kept;
}

/** A channel with these settings, or without any. */
function withDefaults(channel: Channel, next: Channel["defaults"]): Channel {
	const { defaults: _old, ...rest } = channel;
	return next ? { ...rest, defaults: next } : rest;
}

/**
 * The 30-day cut of one analysis row (III.E.4.c): YouTube videos not listed for 30 days, and YouTube observations, retention
 * curves and follower lines read longer ago. The same row comes back when nothing is older. The one rule both the stored
 * analysis (`expireYouTubeData`) and a preserved copy (`expirePreserved`) go through.
 */
function cutYouTubeRow(c: ChannelAnalysis, cutoff: string): ChannelAnalysis {
	const videos = c.videos
		.filter((v) => v.platform !== "youtube" || v.seenAt >= cutoff)
		.map((v) => {
			if (v.platform !== "youtube") return v;
			const observations = recent(v.observations, cutoff);
			const retention = recent(v.retention, cutoff);
			return observations === v.observations && retention === v.retention
				? v
				: { ...v, observations, retention };
		});
	const stats = recent(c.stats, cutoff);
	const same =
		videos.length === c.videos.length &&
		videos.every((v, i) => v === c.videos[i]) &&
		stats === c.stats;
	return same ? c : { ...c, videos, stats };
}

/** The preserved-data file as read back: a file that does not have this shape is damaged, never guessed at. */
function isPreservedChannel(v: unknown): v is PreservedChannel {
	if (typeof v !== "object" || v === null) return false;
	const c = v as Record<string, unknown>;
	const analysis = c.analysis as Record<string, unknown> | null | undefined;
	return (
		c.version === 1 &&
		isPlatform(c.platform) &&
		typeof c.accountId === "string" &&
		c.accountId !== "" &&
		typeof c.channelId === "string" &&
		typeof c.preservedAt === "string" &&
		Array.isArray(c.records) &&
		c.records.every((r) => {
			const rec = (r as { record?: Record<string, unknown> } | null)?.record;
			return (
				typeof rec?.id === "string" &&
				RECORD_ID.test(rec.id) &&
				isPlatform(rec.platform) &&
				Array.isArray((r as { snapshots?: unknown }).snapshots)
			);
		}) &&
		(analysis === null ||
			(typeof analysis === "object" &&
				Array.isArray(analysis.videos) &&
				Array.isArray(analysis.stats))) &&
		Array.isArray(c.claims) &&
		c.claims.every((h) => typeof h === "string" && CLAIM_HASH.test(h)) &&
		// absent in a file an older version wrote
		(c.insights === undefined ||
			c.insights === null ||
			isChannelInsights(c.insights))
	);
}

/** What a preserved file holds, counted for the answer. */
function summarize(
	records: readonly PreservedRecord[],
	analysis: ChannelAnalysis | null,
): AttachedSummary {
	return {
		records: records.length,
		videos: analysis?.videos.length ?? 0,
		observations:
			analysis?.videos.reduce((n, v) => n + v.observations.length, 0) ?? 0,
	};
}

/**
 * Two preserved files of one account (a reconnect that did not attach, then a disconnect again) as one. The result carries
 * the LATER disconnect's time (`...later`): the data just kept must get its whole limit, not what is left of the first
 * file's. The caller does not merge a file that is already past its limit (`preserveChannelData` replaces it).
 */
function mergePreserved(
	earlier: PreservedChannel,
	later: PreservedChannel,
): PreservedChannel {
	const to = { channelId: later.channelId, platform: later.platform };
	const byId = new Map<string, PreservedRecord>(
		earlier.records.map((r) => [
			r.record.id,
			{ ...r, record: { ...r.record, channelId: later.channelId } },
		]),
	);
	for (const r of later.records) {
		const had = byId.get(r.record.id);
		byId.set(
			r.record.id,
			had
				? {
						record: r.record,
						snapshots: mergeByTime(had.snapshots, r.snapshots).merged,
					}
				: r,
		);
	}
	const base = earlier.analysis
		? mergeAnalysisRow(undefined, earlier.analysis, to).row
		: undefined;
	const analysis = later.analysis
		? mergeAnalysisRow(base, later.analysis, to).row
		: (base ?? null);
	const [had, added] = later.insights
		? [earlier.insights, later.insights]
		: [undefined, earlier.insights];
	const insights = added
		? mergeInsightFiles(
				had ?? undefined,
				added,
				later.channelId,
				later.platform,
			)
		: null;
	return {
		...later,
		records: [...byId.values()],
		analysis,
		claims: [...new Set([...earlier.claims, ...later.claims])],
		insights,
	};
}

/** The 30-day cut (`cutYouTubeRow`, `expireInsights`) over a preserved YouTube file: its records' metrics, its analysis row and its insights tables. */
function cutPreserved(
	kept: PreservedChannel,
	cutoff: string,
): PreservedChannel {
	const records = kept.records.map((r) => {
		const snapshots = recent(r.snapshots, cutoff);
		return snapshots === r.snapshots ? r : { ...r, snapshots };
	});
	const analysis = kept.analysis ? cutYouTubeRow(kept.analysis, cutoff) : null;
	// the insights tables read more than 30 days ago go too (`expireInsights`, the cut the live file has)
	const insights = kept.insights
		? (expireInsights(kept.insights, cutoff) ?? null)
		: null;
	const same =
		records.every((r, i) => r === kept.records[i]) &&
		analysis === kept.analysis &&
		insights === (kept.insights ?? null);
	return same ? kept : { ...kept, records, analysis, insights };
}

export interface StoredRecord extends PublishRecord {
	/** The worker that is sending; a record `uploading` whose worker is gone reads as `uncertain`. */
	readonly pid?: number;
}

export class PublishingStore {
	constructor(readonly dir: string) {}

	/** Makes the store's folder, and the folder `name` in it, for this user only; the path of the latter. */
	#folder(name = ""): string {
		mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		chmodSync(this.dir, 0o700);
		const dir = join(this.dir, name);
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		return dir;
	}

	state(): PublishingState {
		const stored = readStored<PublishingState>(
			join(this.dir, "state.json"),
			EMPTY,
			(s) =>
				s?.version === 1 &&
				Array.isArray(s.channels) &&
				[s.copies, s.copyHistory, s.selections].every(
					(v) => v && typeof v === "object",
				) &&
				validPinnedTemplates(s.pinnedTemplates) &&
				[s.editions, s.lastChannelByLanguage].every(
					(v) => v === undefined || typeof v === "object",
				) &&
				validVideoGroups(s.videoGroups),
		);
		return { ...EMPTY, ...stored };
	}

	update(change: (state: PublishingState) => PublishingState): PublishingState {
		const file = join(this.#folder(), "state.json");
		const next = change(this.state());
		writeJson(file, next);
		return next;
	}

	/** Changes one channel in one `update`. Returns the saved channel, or undefined without one. */
	#changeChannel(
		id: string,
		change: (channel: Channel) => Channel,
	): Channel | undefined {
		return this.update((s) => ({
			...s,
			channels: s.channels.map((c) => (c.id === id ? change(c) : c)),
		})).channels.find((c) => c.id === id);
	}

	channel(id: string): Channel | undefined {
		return this.state().channels.find((c) => c.id === id);
	}

	/** A channel by id or by name (unique among the channels of a platform). */
	findChannel(ref: string): Channel | undefined {
		const all = this.state().channels;
		return all.find((c) => c.id === ref) ?? all.find((c) => c.name === ref);
	}

	saveChannel(channel: Channel): void {
		this.update((s) => ({
			...s,
			channels: s.channels.some((c) => c.id === channel.id)
				? s.channels.map((c) => (c.id === channel.id ? channel : c))
				: [...s.channels, channel],
		}));
	}

	/** Keeps (or, with undefined, forgets) the Drive connection's account; the daemon is the one writer. */
	saveDrive(drive: DriveState | undefined): void {
		this.update((s) => {
			const { drive: _old, ...rest } = s;
			return drive ? { ...rest, drive } : rest;
		});
	}

	// ---- pinned comment templates (#1867)

	pinnedTemplates(): readonly PinnedTemplate[] {
		return this.state().pinnedTemplates ?? [];
	}

	/** Saves a pinned comment template. A new name is added at the end, a saved name is replaced where it is. */
	savePinnedTemplate(saved: PinnedTemplate): { created: boolean } {
		const created = !this.pinnedTemplates().some((t) => t.name === saved.name);
		this.update((s) => {
			const all = s.pinnedTemplates ?? [];
			return {
				...s,
				pinnedTemplates: created
					? [...all, saved]
					: all.map((t) => (t.name === saved.name ? saved : t)),
			};
		});
		return { created };
	}

	/**
	 * Removes a template and, in the same write, every channel's own text for it (a text kept for a name that no longer
	 * exists would come back to life under a new template of the same name). The answer counts the channels it cleaned and
	 * the projects whose saved words still name it: their review reports the missing pinned comment template.
	 */
	removePinnedTemplate(name: string): {
		removed: boolean;
		channels: number;
		copies: number;
	} {
		const state = this.state();
		if (!(state.pinnedTemplates ?? []).some((t) => t.name === name))
			return { removed: false, channels: 0, copies: 0 };
		let channels = 0;
		this.update((s) => ({
			...s,
			pinnedTemplates: (s.pinnedTemplates ?? []).filter((t) => t.name !== name),
			channels: s.channels.map((c) => {
				const own = c.defaults?.pinnedOverrides;
				if (!own || !Object.hasOwn(own, name)) return c;
				channels += 1;
				const { [name]: _gone, ...rest } = own;
				const { pinnedOverrides: _old, ...defaults } = c.defaults ?? {};
				const next =
					Object.keys(rest).length > 0
						? { ...defaults, pinnedOverrides: rest }
						: defaults;
				return withDefaults(c, Object.keys(next).length > 0 ? next : undefined);
			}),
		}));
		const copies = Object.values(state.copies).filter(
			(c) => c.pinnedTemplate === name,
		).length;
		return { removed: true, channels, copies };
	}

	/**
	 * Changes one channel's `defaults` from the fresh state (a read and a write in one `update`), so a setting made while a
	 * connection saves the channel is not lost. `change` gets the stored settings and returns the new ones (`undefined`
	 * removes `defaults`); it may throw and then nothing is written. Returns the saved channel, or undefined without one.
	 */
	updateChannelDefaults(
		id: string,
		change: (current: Channel["defaults"]) => Channel["defaults"],
	): Channel | undefined {
		return this.#changeChannel(id, (c) => withDefaults(c, change(c.defaults)));
	}

	/** Keeps the time of one channel's exposure check (glossary 노출 점검). Returns the saved channel, or undefined without one. */
	saveExposureCheck(id: string, at: string): Channel | undefined {
		return this.#changeChannel(id, (c) => ({ ...c, exposureCheckedAt: at }));
	}

	removeChannel(id: string): void {
		const others = (table: Readonly<Record<string, string>>) =>
			Object.fromEntries(Object.entries(table).filter(([, c]) => c !== id));
		this.update(({ lastChannel, lastChannelByLanguage, ...s }) => ({
			...s,
			...(lastChannel !== undefined && lastChannel !== id
				? { lastChannel }
				: {}),
			...(lastChannelByLanguage
				? { lastChannelByLanguage: others(lastChannelByLanguage) }
				: {}),
			channels: s.channels.filter((c) => c.id !== id),
			selections: others(s.selections),
		}));
	}

	/** The channel the video of the project folder `project` goes to. One that is gone counts as not picked. */
	videoChannel(project: string): VideoChannel {
		const { channels, selections } = this.state();
		const id = selections[project];
		if (id === "") return { picked: true };
		const channel = channels.find((c) => c.id === id);
		return channel ? { picked: true, channel } : { picked: false };
	}

	/**
	 * The channel a screen shows first for a video in `language` (undefined: nothing says it) that none is picked for: the
	 * one picked last for a video in the same language, never one picked for another (#2944), else the only one there is.
	 * Only a person who sees it makes it the video's channel, so it is asked apart from `videoChannel`.
	 */
	suggestedChannel(language: string | undefined): Channel | undefined {
		const { channels, lastChannel, lastChannelByLanguage } = this.state();
		const last =
			language === undefined ? lastChannel : lastChannelByLanguage?.[language];
		return (
			channels.find((c) => c.id === last) ??
			(channels.length === 1 ? channels[0] : undefined)
		);
	}

	/**
	 * Keeps the channel named for a video, by its id, or with undefined that the video goes to none. A channel is also what
	 * `suggestedChannel` answers from now on for videos in this one's `language`.
	 */
	pickVideoChannel(
		project: string,
		id: string | undefined,
		language: string | undefined,
	): void {
		this.update((s) => {
			const picked = {
				...s,
				selections: { ...s.selections, [project]: id ?? "" },
			};
			if (id === undefined) return picked;
			if (language === undefined) return { ...picked, lastChannel: id };
			return {
				...picked,
				lastChannelByLanguage: { ...s.lastChannelByLanguage, [language]: id },
			};
		});
	}

	// ---- deleting what a channel's data policy no longer lets us keep (#1233)

	/**
	 * Deletes everything stored for one channel: its records, their metrics, its claims, its lines in the channel
	 * analysis and its insights file (#1770; one the disk will not give stays and is named `insights`). A disconnect does not call this first any more:
	 * `preserveChannelData` writes the same data to the account's preserved file and then calls it (#1769, replacing #1233's delete on the spot), so nothing but the preserved file holds
	 * it. It still runs on its own for a channel that has no account to bind the data to, and for a service whose preserve
	 * limit is 0. The claims go with the rest: they are put back under the new channel id when the account is connected again.
	 * A file that cannot be read is left alone and named in the answer (`record:<file>`, `analysis`); it never stops the delete.
	 */
	removeChannelData(channelId: string): string[] {
		// each file on its own: a damaged record or analysis file is left where it is and named in the answer, so it cannot stop
		// a disconnect that has already deleted the token (`records()` stops at the first damaged file)
		const { records, unreadable } = this.#readRecordsLenient();
		const skipped = [...unreadable];
		for (const r of records)
			if (r.channelId === channelId) this.#removeRecord(r.id);
		for (const hash of this.#claimsOf(channelId)) this.release(channelId, hash);
		try {
			const analysis = this.channelAnalysis();
			if (analysis?.channels.some((c) => c.channelId === channelId))
				this.saveChannelAnalysis({
					...analysis,
					channels: analysis.channels.filter((c) => c.channelId !== channelId),
				});
		} catch {
			// named in the answer: the removal goes on with the other files
			skipped.push("analysis");
		}
		// the channel's insights file (#1770) goes with the rest: it was kept in the preserved file by `preserveChannelData`
		// (which runs first), or there is nothing to keep, or it is missing or damaged (derived data, the next sync reads
		// again). A file the disk will not give (not damage: nothing is known about its bytes) is left where it is and named,
		// as the analysis is (a YouTube file of a channel that is gone is taken by `expireYouTubeInsights` when it can be read again)
		if (this.#readInsights(channelId).state === "unreadable")
			skipped.push("insights");
		else this.removeChannelInsights(channelId);
		return skipped;
	}

	/** Every record file read on its own: a file that cannot be read is named (`record:<file>`) and left out. */
	#readRecordsLenient(): { records: StoredRecord[]; unreadable: string[] } {
		const dir = this.#recordsDir();
		const records: StoredRecord[] = [];
		const unreadable: string[] = [];
		let names: string[];
		try {
			names = readdirSync(dir).filter((n) => n.endsWith(".json"));
		} catch (error) {
			if (isMissing(error)) return { records, unreadable };
			throw publishingStorageError(error);
		}
		for (const name of names) {
			try {
				const r = JSON.parse(
					readFileSync(join(dir, name), "utf8"),
				) as StoredRecord;
				if (typeof r?.id !== "string" || typeof r.channelId !== "string")
					throw new Error("not a record");
				records.push(r);
			} catch {
				// named in the answer: one damaged record does not hold the others back
				unreadable.push(`record:${name}`);
			}
		}
		return { records, unreadable };
	}

	// ---- preserving what a disconnect would delete (#1769)

	#preservedDir(): string {
		return join(this.dir, "preserved");
	}

	/** One account's file. The id is hashed: a TikTok open_id can start with "-", and no id is a safe file name as it is. */
	#preservedFile(platform: Platform, accountId: string): string {
		const hash = createHash("sha256").update(accountId).digest("hex");
		return join(this.#preservedDir(), `${platform}-${hash.slice(0, 24)}.json`);
	}

	/** The preserved file, undefined when there is none; a file that is not the shape it writes is `storage_unavailable`. */
	#readPreserved(file: string): PreservedChannel | undefined {
		return readStored<PreservedChannel | undefined>(
			file,
			undefined,
			isPreservedChannel,
		);
	}

	/**
	 * What a disconnect does with a channel's stored data (#1769, replacing the delete of #1233): writes its records, their
	 * metrics, its channel analysis row and its claims to ONE file under the account (service + account id), then deletes
	 * them from where every reader looks (`removeChannelData`). Nothing is deleted before the file is written, so a failure
	 * to write loses nothing and the disconnect can be run again. A channel with no account id has nothing to bind the data
	 * to: it is deleted as before, and so is a record whose id is not a plain file name.
	 *
	 * Preserving never stops the disconnect for a part that cannot be read (the token is already gone, so a disconnect that
	 * threw could never finish): a damaged metrics file is left out of the kept record and renamed `<file>.damaged` (no
	 * reader looks at that name, and the bytes stay), a damaged record file or analysis file is left where it is, and each is
	 * named in `skipped` (`metrics:<record id>`, `record:<file>`, `analysis`). An earlier file of the same account that is
	 * damaged or past its limit is replaced, not merged. Only a failure to WRITE the file throws.
	 */
	preserveChannelData(channel: Channel, now = Date.now()): PreserveResult {
		const accountId = channel.account?.id;
		if (!accountId || PRESERVE_DAYS[channel.platform] <= 0)
			return { skipped: this.removeChannelData(channel.id) };
		const skipped = new Set<string>();
		const readable = <T>(part: string, read: () => T): T | undefined => {
			try {
				return read();
			} catch {
				// named in the answer: a disconnect never waits for a damaged file
				skipped.add(part);
				return undefined;
			}
		};
		const remove = () => {
			for (const name of this.removeChannelData(channel.id)) skipped.add(name);
			return [...skipped];
		};
		const claims =
			readable("claims", () =>
				this.#claimsOf(channel.id).filter((hash) => CLAIM_HASH.test(hash)),
			) ?? [];
		const read = this.#readRecordsLenient();
		for (const name of read.unreadable) skipped.add(name);
		const damagedMetrics: string[] = [];
		const records: PreservedRecord[] = read.records
			.filter((r) => r.channelId === channel.id && RECORD_ID.test(r.id))
			.map(({ pid: _worker, ...record }) => {
				const snapshots = readable(`metrics:${record.id}`, () =>
					this.snapshots(record.id),
				);
				// the damaged file itself is kept
				if (!snapshots) damagedMetrics.push(this.#metricsFile(record.id));
				return {
					// nobody is left to finish a send that was going: it is kept as `uncertain`
					record:
						record.status === "uploading"
							? { ...record, status: "uncertain" }
							: record,
					snapshots: snapshots ?? [],
				};
			});
		const analysis =
			readable("analysis", () => this.#analysisOf(channel.id)) ?? null;
		// the channel's insights file (#1770), without what is other people's words (`NEVER_PRESERVED_BLOCKS`); a file that
		// cannot be read is named and left out, as the analysis is. Taken out of its place by `removeChannelData` below.
		const insights =
			readable("insights", () =>
				preservable(this.channelInsights(channel.id)),
			) ?? null;
		if (
			records.length === 0 &&
			analysis === null &&
			claims.length === 0 &&
			insights === null
		)
			return { skipped: remove() };
		let kept: PreservedChannel = {
			version: 1,
			platform: channel.platform,
			accountId,
			channelId: channel.id,
			preservedAt: new Date(now).toISOString(),
			records,
			analysis,
			claims,
			insights,
		};
		const file = this.#preservedFile(channel.platform, accountId);
		// a damaged one is replaced by the data just kept, and the answer names what was lost with it
		const earlier = readable("preserved", () => this.#readPreserved(file));
		// a file past its limit is not merged into: its old time would delete the data just kept (`writeAtomic` replaces it)
		if (earlier && !preserveExpired(earlier.platform, earlier.preservedAt, now))
			kept = mergePreserved(earlier, kept);
		this.#folder("preserved");
		writeJson(file, kept);
		for (const damaged of damagedMetrics)
			try {
				renameSync(damaged, `${damaged}.damaged`);
			} catch {
				// it is deleted with the record by `removeChannelData` below
			}
		return {
			preserved: {
				until: preservedUntil(kept.platform, kept.preservedAt),
				...summarize(kept.records, kept.analysis),
			},
			skipped: remove(),
		};
	}

	/**
	 * A channel was just saved: takes back what was preserved under its account (the same service and account id, never
	 * another), merging into the channel with its new id, and deletes the preserved file last, so a crash in between leaves
	 * the file and the next call finishes the same merge without adding anything twice. Preserved data past its limit is not
	 * taken (it is deleted here); a YouTube file is cut by the 30-day read rule first. Undefined when there was nothing.
	 */
	attachPreserved(
		channel: Channel,
		now = Date.now(),
	): AttachedSummary | undefined {
		const accountId = channel.account?.id;
		if (!accountId) return undefined;
		const file = this.#preservedFile(channel.platform, accountId);
		const kept = this.#readPreserved(file);
		if (!kept) return undefined;
		if (kept.platform !== channel.platform || kept.accountId !== accountId)
			return undefined;
		if (preserveExpired(kept.platform, kept.preservedAt, now)) {
			rmSync(file, { force: true });
			return undefined;
		}
		const usable =
			kept.platform === "youtube"
				? cutPreserved(kept, youTubeCutoff(now))
				: kept;
		const counts = this.restoreChannelData(channel, usable);
		if (usable.insights) {
			const saved = usable.insights;
			// derived data: a file of this channel's that is damaged is replaced, it must not hold the rest back
			try {
				this.channelInsights(channel.id);
			} catch {
				// see above: whatever is wrong with it, the kept copy takes its place
				this.removeChannelInsights(channel.id);
			}
			// the kept file carries the channel id it had; it comes back under the new one
			this.updateChannelInsights(channel.id, (current) =>
				mergeInsightFiles(current, saved, channel.id, channel.platform),
			);
		}
		for (const hash of usable.claims) this.claim(channel.id, hash);
		rmSync(file, { force: true });
		return {
			records: counts.recordsRestored,
			videos: counts.videosMatched + counts.videosAdded,
			observations: counts.observationsAdded,
		};
	}

	/**
	 * Deletes preserved files past their limit and cuts the YouTube ones by the 30-day read rule (the daemon runs it with
	 * `expireYouTubeData`, at start and before the state is read, so it never throws: a file that vanished meanwhile or
	 * cannot be changed is looked at again the next time). A file that cannot be read has no date inside: its own age decides,
	 * with the limit of the service its name starts with (an unknown name: the longest limit).
	 */
	expirePreserved(now = Date.now()): void {
		const dir = this.#preservedDir();
		const cutoff = youTubeCutoff(now);
		const longest = Math.max(...Object.values(PRESERVE_DAYS));
		for (const name of sweepable(dir)) {
			if (!name.endsWith(".json") && !name.endsWith(".tmp")) continue;
			const file = join(dir, name);
			try {
				let kept: PreservedChannel | undefined;
				try {
					if (!name.endsWith(".json")) throw new Error("a leftover write");
					kept = this.#readPreserved(file);
				} catch {
					// a file nobody can read goes by its age, so it does not stay past the limit of its service
					const service = preservedFileService(name);
					const days = service ? PRESERVE_DAYS[service] : longest;
					if (now - statSync(file).mtimeMs >= days * DAY_MS)
						rmSync(file, { force: true });
					continue;
				}
				if (!kept) continue;
				if (preserveExpired(kept.platform, kept.preservedAt, now)) {
					rmSync(file, { force: true });
					continue;
				}
				if (kept.platform !== "youtube") continue;
				const cut = cutPreserved(kept, cutoff);
				if (cut !== kept) writeJson(file, cut);
			} catch {
				// see above: looked at again at the next call
			}
		}
	}

	/**
	 * Merges saved records and a saved analysis row into a channel (glossary 복구): the one merge a reconnect (`attachPreserved`)
	 * and `publish restore` share. A record that exists (its id, or its post or publish id on the same service) and a record of
	 * another service are skipped; a new record's metrics are written before the record, so a repeat after a crash still finds
	 * the record missing and finishes. A stored record with the same id whose channel is no longer in the state is adopted, not
	 * skipped: an upload that finished after the disconnect wrote it back under the removed channel id (a worker has no lock
	 * with the daemon), where no reader sees it, and what that upload wrote is newer than the saved copy, so it stays and only
	 * its channel id (and the saved metrics it lacks) change. The analysis row is merged in one step with no wait
	 * (`updateChannelAnalysis`). With `dryRun` nothing is written and the same counts come back.
	 */
	restoreChannelData(
		channel: Channel,
		saved: Saved,
		options: { dryRun?: boolean } = {},
	): MergeCounts {
		const dryRun = options.dryRun === true;
		if (!dryRun && !this.channel(channel.id))
			throw new PublishError("no_channel", `no channel "${channel.id}"`);
		const counts = emptyCounts();
		const live = new Set(this.state().channels.map((c) => c.id));
		const known = this.records();
		const kept = known.filter((r) => live.has(r.channelId));
		const orphans = new Map(
			known.filter((r) => !live.has(r.channelId)).map((r) => [r.id, r]),
		);
		const ids = new Set(kept.map((r) => r.id));
		const marks = (r: PublishRecord): string[] => [
			...(r.postId ? [`${r.platform}:post:${r.postId}`] : []),
			...(r.publishId ? [`${r.platform}:publish:${r.publishId}`] : []),
		];
		const posted = new Set(kept.flatMap(marks));
		const fresh: SavedRecord[] = [];
		const adopted: { id: string; snapshots: MetricSnapshot[] }[] = [];
		for (const item of saved.records) {
			const r = item.record;
			if (r.platform !== channel.platform) {
				counts.recordsOtherPlatform++;
				continue;
			}
			const snapshots = mergeByTime([], item.snapshots).merged;
			const orphan = orphans.get(r.id);
			if (orphan && orphan.platform === channel.platform) {
				orphans.delete(r.id);
				ids.add(r.id);
				for (const m of marks(orphan)) posted.add(m);
				counts.recordsRestored++;
				counts.recordObservationsAdded += mergeByTime(
					this.snapshots(r.id),
					snapshots,
				).added;
				adopted.push({ id: r.id, snapshots });
				continue;
			}
			if (ids.has(r.id) || marks(r).some((m) => posted.has(m))) {
				counts.recordsSkipped++;
				continue;
			}
			ids.add(r.id);
			for (const m of marks(r)) posted.add(m);
			counts.recordsRestored++;
			counts.recordObservationsAdded += snapshots.length;
			fresh.push({ record: { ...r, channelId: channel.id }, snapshots });
		}
		if (!dryRun) {
			for (const { record, snapshots } of fresh) {
				this.#writeSnapshots(record.id, snapshots);
				this.saveRecord(record);
			}
			for (const { id, snapshots } of adopted) {
				this.#writeSnapshots(id, snapshots);
				const stored = this.#storedRecord(id);
				if (stored) this.saveRecord({ ...stored, channelId: channel.id });
			}
		}
		const analysis = saved.analysis;
		if (analysis) {
			const to = { channelId: channel.id, platform: channel.platform };
			let merged = emptyCounts();
			if (dryRun) {
				const current = this.#analysisOf(channel.id);
				merged = mergeAnalysisRow(current, analysis, to).counts;
			} else {
				this.updateChannelAnalysis(channel.id, (current) => {
					const m = mergeAnalysisRow(current, analysis, to);
					merged = m.counts;
					return m.row;
				});
			}
			// the row's merge counts no records, and the records above counted nothing of the row
			for (const key of Object.keys(counts) as (keyof MergeCounts)[])
				counts[key] += merged[key];
		}
		return counts;
	}

	/** One record file as written, worker pid included (`records()` strips it and reads a dead worker's send as uncertain). */
	#storedRecord(id: string): StoredRecord | undefined {
		try {
			return JSON.parse(
				readFileSync(this.#recordFile(id), "utf8"),
			) as StoredRecord;
		} catch {
			// missing or damaged: the restore writes the record again
			return undefined;
		}
	}

	/** Adds a restored record's metrics to its file by time (an existing one of the same time stays), keeping the newest 200 like `saveSnapshot`. */
	#writeSnapshots(
		recordId: string,
		snapshots: readonly MetricSnapshot[],
	): void {
		if (snapshots.length === 0) return;
		const { merged } = mergeByTime(this.snapshots(recordId), snapshots);
		this.#keepSnapshots(recordId, merged);
	}

	/**
	 * The 30-day rule (III.E.4.c): YouTube metrics and imported YouTube channel analysis older than 30 days are deleted (no
	 * collector re-fetches the imported analysis, and a fetched metric is a new snapshot). Data of a YouTube channel that is
	 * no longer in the state (disconnected before #1233 deleted it on the spot) goes too. Other platforms are untouched.
	 */
	expireYouTubeData(now = Date.now()): void {
		// the insights files are looked at AFTER the cut of the records and the analysis, and even when that cut stops on an
		// error: a file of insights that is bad can neither stop the cut nor make the read that called this fail
		try {
			this.#expireYouTubeRecords(now);
		} finally {
			this.expireYouTubeInsights(now);
			// the comment text of Instagram files (#1771) has the same 30 days; no other cut reaches an Instagram file
			this.expireInstagramComments(now);
		}
	}

	#expireYouTubeRecords(now: number): void {
		const cutoff = youTubeCutoff(now);
		const stored = this.state().channels;
		const known = new Set(stored.map((c) => c.id));
		const youtube = new Set(
			stored.filter((c) => c.platform === "youtube").map((c) => c.id),
		);
		for (const r of this.records()) {
			if (r.platform !== "youtube") continue;
			if (!known.has(r.channelId)) {
				this.#removeRecord(r.id);
				continue;
			}
			if (this.snapshots(r.id).every((s) => s.fetchedAt >= cutoff)) continue;
			// the metrics writer (another process) has no lock with us: read again right before the write and drop only
			// what is older than the cutoff from that fresh read, so a snapshot written meanwhile is kept
			const kept = this.snapshots(r.id).filter((s) => s.fetchedAt >= cutoff);
			if (kept.length === 0) rmSync(this.#metricsFile(r.id), { force: true });
			else writeJson(this.#metricsFile(r.id), kept);
		}
		const analysis = this.channelAnalysis();
		if (!analysis) return;
		let changed = false;
		const channels = analysis.channels.flatMap((c) => {
			const isYouTube =
				youtube.has(c.channelId) ||
				c.videos.some((v) => v.platform === "youtube");
			// a channel the state no longer has is invisible to the read model (metrics-read.ts) and has no platform left to
			// say its lines are not YouTube data: it goes
			if (!isYouTube && known.has(c.channelId)) return [c];
			if (!known.has(c.channelId)) {
				changed = true;
				return [];
			}
			const cut = cutYouTubeRow(c, cutoff);
			if (cut === c) return [c];
			changed = true;
			return [cut];
		});
		if (changed) this.saveChannelAnalysis({ ...analysis, channels });
	}

	// ---- saved words and their history

	/**
	 * Saves a project's words as ONE history step. A save that changes nothing makes no step. `label` says what the person
	 * did ("제목", "이전 글로 되돌리기"); the newest `COPY_HISTORY_MAX` steps are kept.
	 */
	saveCopy(
		project: string,
		copy: PublishCopy,
		label: string,
		at = new Date().toISOString(),
	): { changed: boolean } {
		const current = this.state().copies[project];
		if (current && JSON.stringify(current) === JSON.stringify(copy))
			return { changed: false };
		this.update((s) => ({
			...s,
			copies: { ...s.copies, [project]: copy },
			copyHistory: {
				...s.copyHistory,
				[project]: [
					...(s.copyHistory[project] ?? []),
					{ at, copy, label },
				].slice(-COPY_HISTORY_MAX),
			},
		}));
		return { changed: true };
	}

	copyHistory(project: string): readonly CopyEntry[] {
		return this.state().copyHistory[project] ?? [];
	}

	/**
	 * Writes down the new folder `edition` as a 새 판 of `source` (#2673), in one write with what comes over to it: the
	 * saved words and the chosen channel, not the history of the words. What an earlier project at the same path left in
	 * these three goes. `root` is the first folder of the line.
	 */
	recordEdition(source: string, edition: string): { root: string } {
		let root = source;
		this.update((s) => {
			root = s.editions?.[source] ?? source;
			const without = <T>(table: Readonly<Record<string, T>>) => {
				const { [edition]: _old, ...rest } = table;
				return rest;
			};
			const withSources = <T>(table: Readonly<Record<string, T>>) => {
				const value = table[source];
				return value === undefined
					? without(table)
					: { ...without(table), [edition]: value };
			};
			return {
				...s,
				copies: withSources(s.copies),
				copyHistory: without(s.copyHistory),
				selections: withSources(s.selections),
				editions: { ...s.editions, [edition]: root },
			};
		});
		return { root };
	}

	/**
	 * The project folders named by the records kept for disconnected channels (#2770): they come back with the channel.
	 * A damaged file names none; `expirePreserved` deletes it by its age.
	 */
	preservedProjects(
		which: (record: PublishRecord) => boolean = () => true,
	): string[] {
		const dir = this.#preservedDir();
		return sweepable(dir)
			.filter((name) => name.endsWith(".json"))
			.flatMap((name) => {
				try {
					const kept = this.#readPreserved(join(dir, name));
					return (
						kept?.records.flatMap((r) =>
							which(r.record) ? [r.record.project] : [],
						) ?? []
					);
				} catch {
					return [];
				}
			});
	}

	/**
	 * Whether a publish of the project folder `project` ended (#2778), a channel's records that a disconnect kept too.
	 * Data a disconnect or its time limit deleted is not seen. Throws when a file cannot be read, so that a caller never
	 * takes "not read" for "not published".
	 */
	publishedFrom(project: string): boolean {
		const ended = (r: PublishRecord) =>
			r.project === project && r.status === "complete";
		if (this.records().some(ended)) return true;
		const dir = this.#preservedDir();
		if (!existsSync(dir)) return false;
		return readdirSync(dir)
			.filter((name) => name.endsWith(".json"))
			.some((name) =>
				this.#readPreserved(join(dir, name))?.records.some((r) =>
					ended(r.record),
				),
			);
	}

	/**
	 * `workspace adopt` moved the project folder `from` to `to` (#2703): the publish records that name it, the kept ones of
	 * a disconnected channel too, name the new one. One file at a time: a run that stopped leaves the rest naming `from`,
	 * and the next run takes those.
	 */
	moveRecordProject(from: string, to: string): void {
		for (const record of this.#readRecordsLenient().records)
			if (record.project === from) this.saveRecord({ ...record, project: to });
		const dir = this.#preservedDir();
		for (const name of sweepable(dir)) {
			if (!name.endsWith(".json")) continue;
			const file = join(dir, name);
			let kept: PreservedChannel | undefined;
			try {
				kept = this.#readPreserved(file);
			} catch {
				// a damaged one gives nothing back; `expirePreserved` deletes it by its age
				continue;
			}
			if (!kept?.records.some((r) => r.record.project === from)) continue;
			writeJson(file, {
				...kept,
				records: kept.records.map((r) =>
					r.record.project === from
						? { ...r, record: { ...r.record, project: to } }
						: r,
				),
			});
		}
	}

	// ---- metrics

	/** Changes what a person put together or took apart (#2686); a cell with nothing in it is left out of the file. */
	changeVideoGroups(change: (groups: VideoGroups) => VideoGroups): VideoGroups {
		let groups = NO_VIDEO_GROUPS;
		this.update((s) => {
			const { videoGroups, ...rest } = s;
			groups = change(videoGroups ?? NO_VIDEO_GROUPS);
			return groups.joined.length || groups.apart.length
				? { ...rest, videoGroups: groups }
				: rest;
		});
		return groups;
	}

	#metricsFile(recordId: string): string {
		return join(this.dir, "metrics", `${recordId}.json`);
	}

	/** Appends one snapshot (one writer per record: the worker that fetched it). */
	saveSnapshot(snapshot: MetricSnapshot): void {
		const { recordId } = snapshot;
		this.#keepSnapshots(recordId, [...this.snapshots(recordId), snapshot]);
	}

	#keepSnapshots(recordId: string, all: readonly MetricSnapshot[]): void {
		this.#folder("metrics");
		writeJson(this.#metricsFile(recordId), all.slice(-200));
	}

	snapshots(recordId: string): MetricSnapshot[] {
		return readStored<MetricSnapshot[]>(
			this.#metricsFile(recordId),
			[],
			Array.isArray,
		);
	}

	/** Every record's snapshots, by record id. */
	allSnapshots(): Record<string, MetricSnapshot[]> {
		const dir = join(this.dir, "metrics");
		if (!existsSync(dir)) return {};
		return Object.fromEntries(
			readdirSync(dir)
				.filter((n) => n.endsWith(".json"))
				.map((n) => [n.slice(0, -5), this.snapshots(n.slice(0, -5))]),
		);
	}

	// ---- channel analysis read model
	channelAnalysis(): ChannelAnalysisState | null {
		return readStored<ChannelAnalysisState | null>(
			join(this.dir, "channel-analysis.json"),
			null,
			(value) => value?.version === 1 && Array.isArray(value.channels),
		);
	}

	/** Small sync status read model. Returns null when the sidecar is absent, stale, or damaged. */
	channelSyncAnalysis(): ChannelSyncAnalysisState | null {
		const analysisFile = join(this.dir, "channel-analysis.json");
		const sidecarFile = join(this.dir, "channel-sync-status.json");
		try {
			if (
				!existsSync(sidecarFile) ||
				!existsSync(analysisFile) ||
				statSync(sidecarFile).mtimeMs < statSync(analysisFile).mtimeMs
			)
				return null;
		} catch {
			return null;
		}
		try {
			return readStored<ChannelSyncAnalysisState | null>(
				sidecarFile,
				null,
				(value) =>
					value?.version === 1 &&
					Array.isArray(value.channels) &&
					value.channels.every(
						(channel) =>
							typeof channel?.channelId === "string" &&
							Array.isArray(channel.stats) &&
							Array.isArray(channel.errors),
					),
			);
		} catch {
			// The sidecar is an acceleration cache. A damaged cache must not hide the canonical analysis.
			return null;
		}
	}

	/** Reads the sidecar, creating it once from an older canonical analysis when needed. */
	ensureChannelSyncAnalysis(): ChannelSyncAnalysisState | null {
		const cached = this.channelSyncAnalysis();
		if (cached) return cached;
		const analysis = this.channelAnalysis();
		if (!analysis) return null;
		const snapshot = this.#channelSyncAnalysisValue(analysis);
		try {
			this.#writeChannelSyncAnalysis(snapshot);
		} catch {
			// Keep the status endpoint available when the optional cache cannot be written.
		}
		return snapshot;
	}

	#analysisOf(channelId: string): ChannelAnalysis | undefined {
		return this.channelAnalysis()?.channels.find(
			(c) => c.channelId === channelId,
		);
	}

	/**
	 * Changes one channel's row of the channel analysis in one step with no wait in it (#1674): the file is read, the row
	 * changed and the file written back with nothing in between, so a disconnect or the 30-day rule that ran during a long
	 * read is never undone by what the read brings back. False, and nothing written, when the channel is no longer in the
	 * state. A file that does not exist yet starts empty (a sync can make the analysis without a v1 import).
	 */
	updateChannelAnalysis(
		channelId: string,
		change: (current: ChannelAnalysis | undefined) => ChannelAnalysis,
	): boolean {
		if (!this.channel(channelId)) return false;
		const state: ChannelAnalysisState = this.channelAnalysis() ?? {
			version: 1,
			channels: [],
			unmapped: [],
		};
		const current = state.channels.find((c) => c.channelId === channelId);
		const next = change(current);
		this.saveChannelAnalysis({
			...state,
			channels: current
				? state.channels.map((c) => (c === current ? next : c))
				: [...state.channels, next],
		});
		return true;
	}

	saveChannelAnalysis(value: ChannelAnalysisState): void {
		writeJson(join(this.#folder(), "channel-analysis.json"), value);
		try {
			this.#writeChannelSyncAnalysis(this.#channelSyncAnalysisValue(value));
		} catch {
			// The sidecar is an acceleration cache. The canonical analysis remains saved and status can derive it on demand.
		}
	}

	#channelSyncAnalysisValue(
		value: ChannelAnalysisState,
	): ChannelSyncAnalysisState {
		return {
			version: 1,
			channels: value.channels.map(({ channelId, sync, errors, stats }) => {
				const latest = latestChannelStat(stats);
				return {
					channelId,
					sync,
					errors,
					stats: latest ? [latest] : [],
				};
			}),
		};
	}

	#writeChannelSyncAnalysis(value: ChannelSyncAnalysisState): void {
		writeJson(join(this.#folder(), "channel-sync-status.json"), value);
	}

	// ---- channel insights (#1770): the series and breakdowns of one channel, one file each

	#insightsDir(): string {
		return join(this.dir, "channel-insights");
	}

	#insightsFile(channelId: string): string | undefined {
		// a channel id is made of these; anything else never names a file here
		return /^[A-Za-z0-9_-]{1,100}$/.test(channelId)
			? join(this.#insightsDir(), `${channelId}.json`)
			: undefined;
	}

	/**
	 * One channel's insights file as it is on disk: `missing`, `damaged` (the bytes were read and are not a file of this
	 * channel in the shape this code writes, every table of it included), or `unreadable` (the disk refused, nothing is
	 * known about the bytes).
	 */
	#readInsights(
		channelId: string,
	):
		| { state: "ok"; file: ChannelInsights }
		| { state: "missing" | "damaged" | "unreadable" } {
		const path = this.#insightsFile(channelId);
		if (!path) return { state: "missing" };
		let text: string;
		try {
			text = readFileSync(path, "utf8");
		} catch (error) {
			return { state: isMissing(error) ? "missing" : "unreadable" };
		}
		try {
			const value: unknown = JSON.parse(text);
			return isChannelInsights(value, channelId)
				? { state: "ok", file: value }
				: { state: "damaged" };
		} catch {
			// the caller gets the state, and says it as `storage_unavailable` where a person asked
			return { state: "damaged" };
		}
	}

	/** One channel's insights file; undefined when none was written yet. A file that cannot be read safely throws `storage_unavailable`. */
	channelInsights(channelId: string): ChannelInsights | undefined {
		const read = this.#readInsights(channelId);
		if (read.state === "ok") return read.file;
		if (read.state === "missing") return undefined;
		throw publishingStorageError();
	}

	/**
	 * Changes one channel's insights file in one step with no wait in it (the same rule as `updateChannelAnalysis`). False,
	 * and nothing written, when the channel is no longer in the state. The file is written compact: its tables are rows of
	 * numbers.
	 */
	updateChannelInsights(
		channelId: string,
		change: (current: ChannelInsights | undefined) => ChannelInsights,
	): boolean {
		const channel = this.channel(channelId);
		const file = this.#insightsFile(channelId);
		if (!channel || !file) return false;
		const next = change(this.channelInsights(channelId));
		this.#folder("channel-insights");
		writeJson(file, next, 0);
		return true;
	}

	removeChannelInsights(channelId: string): void {
		const file = this.#insightsFile(channelId);
		if (file) rmSync(file, { force: true });
	}

	/**
	 * The parts of #1771 (reach, revenue, comment text) in the channel's insights file, as the sync code works with them
	 * (channel-detail.ts); undefined when the channel has no insights file. A file that cannot be read is `storage_unavailable`.
	 */
	channelDetail(channelId: string): ChannelDetail | undefined {
		return detailOf(this.channelInsights(channelId), channelId);
	}

	/**
	 * Changes those parts in one step with no wait in it (`updateChannelInsights`): every other block of the file stays as
	 * it was, and nothing is written when the channel is no longer in the state.
	 */
	updateChannelDetail(
		channelId: string,
		change: (current: ChannelDetail | undefined) => ChannelDetail,
	): boolean {
		const channel = this.channel(channelId);
		if (!channel) return false;
		return this.updateChannelInsights(channelId, (current) =>
			withDetail(
				current,
				channelId,
				channel.platform,
				change(detailOf(current, channelId)),
			),
		);
	}

	/**
	 * The 30-day rule for the comment text of Instagram channels (#1771): a post's comments read more than 30 days ago go,
	 * and so does a file with nothing left (`cutComments`; a comments block that is not the shape this build writes goes as
	 * well). The other blocks of an Instagram file (account numbers) are not touched, and the files of other services are not
	 * this cut's (`expireYouTubeInsights` takes the YouTube ones). It never throws: each file is read and changed in its own
	 * try, and a file that cannot be read (damaged files are deleted by `expireYouTubeInsights`, which runs first) or written
	 * is looked at again the next time.
	 */
	expireInstagramComments(now = Date.now()): void {
		const dir = this.#insightsDir();
		const cutoff = youTubeCutoff(now);
		for (const name of sweepable(dir)) {
			try {
				if (!name.endsWith(".json")) continue;
				const channelId = name.slice(0, -5);
				const read = this.#readInsights(channelId);
				if (read.state !== "ok" || read.file.platform !== "instagram") continue;
				const kept = cutComments(read.file, cutoff);
				if (!kept) this.removeChannelInsights(channelId);
				else if (kept !== read.file) writeJson(join(dir, name), kept, 0);
			} catch {
				// looked at again at the next call
			}
		}
	}

	/**
	 * What this store does to the files of `channel-insights/` (it never throws: a file that vanished meanwhile or cannot be
	 * changed is looked at again the next time, and one file never stops the others):
	 *   - a file whose bytes are not an insights file of the channel its name says is DELETED, whatever its platform (it is
	 *     derived data, the next sync reads the tables again; keeping it, or renaming it, would keep bytes that could be
	 *     YouTube data outside the 30-day rule). A disk error is not damage: that file is left for the next look;
	 *   - the 30-day rule for the files of YouTube channels (III.E.4.c): a block read more than 30 days ago goes, and so does
	 *     a file with nothing left; the file of a YouTube channel no longer in the state goes too;
	 *   - a leftover of an interrupted write (`.tmp`) older than a minute goes: it holds the same bytes as a file.
	 * Files of other platforms are otherwise not touched here (Instagram comment text has its own cut).
	 */
	expireYouTubeInsights(now = Date.now()): void {
		const dir = this.#insightsDir();
		// a state that cannot be read says nothing about who is connected: no file is taken for an orphan then
		let known: Set<string> | undefined;
		try {
			known = new Set(this.state().channels.map((c) => c.id));
		} catch {
			// see above
			known = undefined;
		}
		const cutoff = youTubeCutoff(now);
		for (const name of sweepable(dir)) {
			try {
				const path = join(dir, name);
				if (name.endsWith(".tmp")) {
					if (now - statSync(path).mtimeMs >= 60_000)
						rmSync(path, { force: true });
					continue;
				}
				if (!name.endsWith(".json")) continue;
				const channelId = name.slice(0, -5);
				const read = this.#readInsights(channelId);
				if (read.state === "damaged") {
					this.removeChannelInsights(channelId);
					continue;
				}
				if (read.state !== "ok" || read.file.platform !== "youtube") continue;
				if (known && !known.has(channelId)) {
					this.removeChannelInsights(channelId);
					continue;
				}
				const kept = expireInsights(read.file, cutoff);
				if (!kept) this.removeChannelInsights(channelId);
				else if (kept !== read.file) writeJson(path, kept, 0);
			} catch {
				// see above
			}
		}
	}

	// ---- records

	#recordsDir(): string {
		return join(this.dir, "records");
	}

	#recordFile(id: string): string {
		return join(this.#recordsDir(), `${id}.json`);
	}

	/** Deletes a record and its metrics. */
	#removeRecord(id: string): void {
		rmSync(this.#metricsFile(id), { force: true });
		rmSync(this.#recordFile(id), { force: true });
	}

	#claimsDir(): string {
		return join(this.dir, "claims");
	}

	/** The hashes claimed for a channel. */
	#claimsOf(channelId: string): string[] {
		const prefix = `${channelId}-`;
		return existsSync(this.#claimsDir())
			? readdirSync(this.#claimsDir())
					.filter((n) => n.startsWith(prefix))
					.map((n) => n.slice(prefix.length))
			: [];
	}

	/** Claims a file for a channel. False when it is already claimed (a record exists that sent or may have sent it). */
	claim(channelId: string, sha256: string): boolean {
		return takeFile(join(this.#folder("claims"), `${channelId}-${sha256}`));
	}

	release(channelId: string, sha256: string): void {
		rmSync(join(this.#claimsDir(), `${channelId}-${sha256}`), { force: true });
	}

	saveRecord(record: StoredRecord): void {
		writeJson(join(this.#folder("records"), `${record.id}.json`), record);
	}

	records(): PublishRecord[] {
		const dir = this.#recordsDir();
		if (!existsSync(dir)) return [];
		const out: PublishRecord[] = [];
		for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
			try {
				const r = JSON.parse(
					readFileSync(join(dir, name), "utf8"),
				) as StoredRecord;
				const { pid, ...rest } = r;
				out.push(
					r.status === "uploading" && pid !== undefined && !alive(pid)
						? { ...rest, status: "uncertain" }
						: rest,
				);
			} catch (error) {
				throw publishingStorageError(error);
			}
		}
		return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	}

	// ---- one token user at a time per channel

	/** Runs `task` holding the channel's lock; a lock whose holder is gone is taken over. */
	async withLock<T>(
		channelId: string,
		task: () => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> {
		const file = join(this.#folder("locks"), channelId);
		for (let attempt = 0; ; attempt++) {
			signal?.throwIfAborted();
			if (takeFile(file)) break;
			let holder: number;
			try {
				holder = Number(readFileSync(file, "utf8"));
			} catch (error) {
				if (isMissing(error)) continue;
				throw publishingStorageError(error);
			}
			if (!Number.isInteger(holder) || holder < 1)
				throw publishingStorageError();
			if (!alive(holder)) {
				rmSync(file, { force: true });
				continue;
			}
			if (attempt >= 50)
				throw new PublishError(
					"busy",
					"another job is using this channel's connection; try again in a moment",
				);
			await new Promise((r) => setTimeout(r, 100));
		}
		try {
			return await task();
		} finally {
			rmSync(file, { force: true });
		}
	}
}
