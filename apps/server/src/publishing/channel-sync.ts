// Channel analysis sync in the daemon (glossary 동기화, #1674). The core (`Publisher.syncChannel`, packages/core/publishing/
// sync.ts) reads one channel and merges it into the channel analysis; this class decides WHEN and keeps the rules around it:
//
//   GET  /api/publishing/sync                  every channel's sync state from the stored files (no service and no keychain call: whether a YouTube channel with numbers is still connected comes from a cache)
//   GET  /api/publishing/sync/insights/<channel>  one channel's tables (#1770): its own file, read on request only
//   POST /api/publishing/sync  {channel?}      sync one channel (a person asked) or, without a channel, every channel
//
// What it promises (`docs/decisions.md` 2026-11-24 and 2026-11-25):
//   - The timer syncs every connected channel (YouTube, TikTok and Instagram: reading one's own account through the official
//     API is not automation, #1750), when the last attempt is 6 hours old (1 hour after a failure that may pass), one channel
//     after the other. The last attempt is stored in the analysis, so a restart does not sync everything at once. Instagram
//     asks at most `INSTAGRAM_SYNC_REQUESTS_MAX` requests a sync and stops at a refusal (sync.ts `readInstagram`).
//   - A reading of the due channels looks at stored files only; the keychain is touched inside a sync, never to decide what
//     is due, and never by the status read (`Publisher.connectedNow` answers from memory).
//   - One sync per channel at a time: a request for a channel that is syncing joins the running one, except a person's press
//     that finds the timer's sync running: it runs after it, because a press observes every video and the timer does not.

import type { Json } from "@fishcut/core/kernel";
import {
	buildChannelInsightsRead,
	CHANNEL_SYNC_INTERVAL_MS,
	CHANNEL_SYNC_RETRY_MS,
	type ChannelSyncAnswer,
	type ChannelSyncResult,
	type ChannelSyncState,
	channelSyncStatuses,
	metricsShown,
	networkWord,
	PublishError,
	type Publisher,
	syncDueAt,
} from "@fishcut/core/publishing";
import { apiError, badParams, safeDiagnostic } from "../errors.ts";

export interface ChannelSyncOptions {
	readonly now?: () => number;
	/** How often the daemon looks for channels that are due (default 30 minutes). */
	readonly tickMs?: number;
	/** Wait before the first look after the daemon starts (default 60 s). */
	readonly startDelayMs?: number;
	/** Wait between two channels in one look, so the reads do not arrive in a burst (default 1 s). */
	readonly gapMs?: number;
	/** False: no timer at all (tests that sync by hand; `FISHCUT_CHANNEL_SYNC=off` for a whole daemon). */
	readonly auto?: boolean;
	/** Called after a sync ended, read or not (the pictures of the posts it listed, post-pictures.ts). */
	readonly onSynced?: (channelId: string) => void;
}

export class ChannelSync {
	/** The newest sync of each channel that has not ended: its promise, and whether a person asked for it. */
	readonly #running = new Map<
		string,
		{ run: Promise<ChannelSyncResult>; manual: boolean }
	>();
	readonly #manualQueues = new Set<Set<string>>();
	readonly #now: () => number;
	readonly #gap: number;
	readonly #onSynced: ((channelId: string) => void) | undefined;
	#timer: ReturnType<typeof setInterval> | undefined;
	#first: ReturnType<typeof setTimeout> | undefined;
	#ticking = false;
	#stopped = false;

	constructor(
		readonly publisher: Publisher,
		options: ChannelSyncOptions = {},
	) {
		this.#now = options.now ?? Date.now;
		this.#gap = options.gapMs ?? 1000;
		this.#onSynced = options.onSynced;
		if (options.auto !== false) {
			this.#first = setTimeout(
				() => void this.syncDue(),
				options.startDelayMs ?? 60_000,
			);
			this.#first.unref?.();
			this.#timer = setInterval(
				() => void this.syncDue(),
				options.tickMs ?? 30 * 60_000,
			);
			this.#timer.unref?.();
		}
	}

	/** Syncs in flight (a restart would cut them short). */
	get active(): number {
		return this.#running.size;
	}

	/**
	 * The state of every channel's sync from the stored files: no service call and no keychain call. YouTube data goes out
	 * only while the channel is connected (#336, `metricsShown`, as the metrics read does), and this read runs every 2
	 * seconds, so it asks the publisher's connection cache (`Publisher.connectedNow`), which answers from memory. A channel
	 * the cache does not know yet counts as not connected: its numbers are withheld until the cache has been filled off
	 * this call (a few milliseconds later), and so are the numbers of a keychain that cannot be read.
	 */
	status(): ChannelSyncState {
		const timer = this.#timer !== undefined;
		return {
			channels: channelSyncStatuses(
				this.publisher.store.state().channels,
				this.publisher.store.ensureChannelSyncAnalysis(),
				this.#now(),
				timer,
				(channel) =>
					metricsShown({
						platform: channel.platform,
						connected:
							channel.platform !== "youtube" ||
							this.publisher.connectedNow(channel.id) === true,
					}),
			),
			running: [...this.#running.keys()],
			queued: [
				...new Set([...this.#manualQueues].flatMap((q) => [...q])),
			].filter((id) => !this.#running.has(id)),
			timer,
			interval_ms: CHANNEL_SYNC_INTERVAL_MS,
			retry_ms: CHANNEL_SYNC_RETRY_MS,
		};
	}

	/**
	 * Syncs one channel (by id or name). A request for a channel that is syncing joins the running sync, with one exception:
	 * a person's press (`manual`: every video gets an observation) that finds the timer's sync running (it skips an old
	 * video that was observed lately) runs after it, so the press never gets less than it asked for. A press that finds a
	 * press running, or the timer that finds anything running, joins.
	 */
	sync(ref: string, manual: boolean): Promise<ChannelSyncResult> {
		const channel = this.publisher.store.findChannel(ref);
		if (!channel)
			// the same error and code a disconnect gives for an unknown channel
			return this.publisher.syncChannel(ref, { manual });
		const running = this.#running.get(channel.id);
		if (running && (running.manual || !manual)) return running.run;
		const start = () => this.publisher.syncChannel(channel.id, { manual });
		const run: Promise<ChannelSyncResult> = (
			running ? running.run.then(start, start) : start()
		).finally(() => {
			// a sync that was chained behind this one is the entry now
			if (this.#running.get(channel.id)?.run === run)
				this.#running.delete(channel.id);
			if (!this.#stopped) this.#onSynced?.(channel.id);
		});
		this.#running.set(channel.id, { run, manual });
		return run;
	}

	/** Every channel, one after the other (a person pressed the button without naming a channel). */
	async syncAll(): Promise<Omit<ChannelSyncAnswer, "ok">> {
		const channels = this.publisher.store.state().channels;
		const results: ChannelSyncResult[] = [];
		const queue = new Set(channels.map((channel) => channel.id));
		this.#manualQueues.add(queue);
		try {
			for (const channel of channels) {
				queue.delete(channel.id);
				try {
					results.push(await this.sync(channel.id, true));
				} catch (error) {
					// disconnected since the list was read: nothing to sync, and the other channels still are
					if (!(error instanceof PublishError && error.code === "no_channel"))
						throw error;
				}
			}
		} finally {
			this.#manualQueues.delete(queue);
		}
		return { results };
	}

	/** Syncs the channels that are due: the ones whose last attempt is old enough. */
	async syncDue(): Promise<void> {
		if (this.#ticking || this.#stopped) return;
		this.#ticking = true;
		try {
			const channels = this.publisher.store.state().channels;
			const analysis = this.publisher.store.channelAnalysis();
			const rows = new Map(
				(analysis?.channels ?? []).map((c) => [c.channelId, c]),
			);
			for (const channel of channels) {
				if (this.#stopped) return;
				const row = rows.get(channel.id);
				if (
					this.#running.has(channel.id) ||
					this.#now() < syncDueAt(row?.sync, row?.errors ?? [])
				)
					continue;
				// a failed read is stored in the channel's `errors` and comes back as a result: only an error outside of it lands here
				await this.sync(channel.id, false).catch((error) =>
					console.error("channel sync failed", {
						channel: channel.id,
						error: networkWord(error),
					}),
				);
				if (this.#gap > 0) await Bun.sleep(this.#gap);
			}
		} catch (error) {
			// a look at the stored files that fails (an unreadable file) waits for the next tick
			console.error("channel sync look failed", {
				error: safeDiagnostic(error),
			});
		} finally {
			this.#ticking = false;
		}
	}

	stop(): void {
		this.#stopped = true;
		clearInterval(this.#timer);
		clearTimeout(this.#first);
	}
}

/** The sync routes; undefined when the path is not one of them. */
export async function channelSyncRoute(
	method: string,
	parts: readonly string[],
	body: () => Promise<{ readonly [key: string]: Json }>,
	sync: ChannelSync,
): Promise<Json | undefined> {
	// the tables of one channel (#1770): a read of its own file, never part of the state the screen polls
	if (
		method === "GET" &&
		parts[0] === "api" &&
		parts[1] === "publishing" &&
		parts[2] === "sync" &&
		parts[3] === "insights" &&
		parts.length === 5
	) {
		let ref: string;
		try {
			ref = decodeURIComponent(parts[4] ?? "");
		} catch {
			// the one cause is a broken percent escape
			throw badParams("the channel in the path is not valid text");
		}
		// the channel from the stored state and one asynchronous check for it (not `channels()`: that asks the keychain, one
		// program at a time, for every channel)
		const channel = sync.publisher.store.findChannel(ref);
		if (!channel) throw apiError(404, "no_channel", `no channel "${ref}"`);
		const connected = await sync.publisher.connected(channel.id);
		// the 30-day rule is applied before YouTube data is read, as for the metrics read
		sync.publisher.expireStoredData();
		return buildChannelInsightsRead(
			{ ...channel, connected },
			sync.publisher.store.channelInsights(channel.id),
		) as unknown as Json;
	}
	if (
		parts[0] !== "api" ||
		parts[1] !== "publishing" ||
		parts[2] !== "sync" ||
		parts.length !== 3
	)
		return undefined;
	if (method === "GET") return sync.status() as unknown as Json;
	if (method !== "POST") return undefined;
	const ref = (await body()).channel;
	if (ref !== undefined && typeof ref !== "string")
		throw badParams(
			"channel must be a channel id or name (`publish channels`)",
		);
	if (ref)
		return {
			ok: true,
			results: [await sync.sync(ref, true)],
		} as unknown as Json;
	return { ok: true, ...(await sync.syncAll()) } as unknown as Json;
}
