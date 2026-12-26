// Whether a channel's token is in the keychain, remembered, so a read that runs every 2 seconds never asks the keychain.
//
// The keychain check runs the `security` program. Reading it on the sync status poll would spawn one program per YouTube
// channel with numbers every 2 seconds, the pattern #1650 banned on read paths. So the poll reads only `peek`, which
// answers from memory: a channel the cache does not know (never asked, or forgotten) is `undefined`, and the caller counts
// that as not connected until the answer arrives. The answer is asked for off the poll's call stack, once at a time per
// channel, through the vault's async check, so the daemon is never blocked.
//
// Lifetime: a value older than `CONNECTED_TTL_MS` is still returned by `peek` while a new one is asked for (no flicker every
// few minutes), a not-connected value (including a keychain that could not be read) is asked for again after the shorter
// `CONNECTED_RETRY_MS` (an unlocked keychain shows its numbers soon). Connect sets the value, disconnect and a token the
// service refuses forget it. A fill that started before a forget or a set does not write its older answer.

export const CONNECTED_TTL_MS = 5 * 60_000;
export const CONNECTED_RETRY_MS = 30_000;

export class ConnectionCache {
	readonly #entries = new Map<string, { connected: boolean; at: number }>();
	/** Counts every set or forget of a channel, so a fill can tell that its answer is older than a later change. */
	readonly #epoch = new Map<string, number>();
	readonly #filling = new Map<string, Promise<void>>();

	constructor(
		/** The keychain check (async); a failure it throws counts as not connected. */
		private readonly ask: (channelId: string) => Promise<boolean>,
		private readonly now: () => number = Date.now,
	) {}

	/**
	 * The remembered answer, never a keychain call. `undefined` when none is known; then, and when the answer has
	 * expired, a fill starts off this call stack.
	 */
	peek(channelId: string): boolean | undefined {
		const entry = this.#entries.get(channelId);
		const life = entry?.connected ? CONNECTED_TTL_MS : CONNECTED_RETRY_MS;
		if (!entry || this.now() - entry.at >= life) this.#fill(channelId);
		return entry?.connected;
	}

	/** A connection was just made (or the list read the keychain anyway): the value is known. */
	set(channelId: string, connected: boolean): void {
		this.#bump(channelId);
		this.#entries.set(channelId, { connected, at: this.now() });
	}

	/** The connection changed or a service refused its token: nothing is known until the next fill. */
	forget(channelId: string): void {
		this.#bump(channelId);
		this.#entries.delete(channelId);
	}

	/**
	 * The answer for a read that is asked for once, not polled (a route a person calls): the remembered one, or, when none is
	 * known, the one the keychain gives (asked once through the vault's async check; the caller waits, the daemon does not).
	 */
	async ensure(channelId: string): Promise<boolean> {
		const known = this.peek(channelId);
		if (known !== undefined) return known;
		await this.#filling.get(channelId);
		return this.#entries.get(channelId)?.connected ?? false;
	}

	/** Resolves when the fills that are running end (tests). */
	async settled(): Promise<void> {
		while (this.#filling.size) await Promise.all([...this.#filling.values()]);
	}

	#bump(channelId: string): void {
		this.#epoch.set(channelId, (this.#epoch.get(channelId) ?? 0) + 1);
	}

	#fill(channelId: string): void {
		if (this.#filling.has(channelId)) return;
		const epoch = this.#epoch.get(channelId) ?? 0;
		const run = (async () => {
			// one tick later, so the check never runs inside the call that found the answer missing
			await Promise.resolve();
			let connected = false;
			try {
				connected = await this.ask(channelId);
			} catch {
				// a locked keychain shows as "not connected" here; the call that needs the token says the real cause
				connected = false;
			}
			if ((this.#epoch.get(channelId) ?? 0) === epoch)
				this.#entries.set(channelId, { connected, at: this.now() });
		})().finally(() => this.#filling.delete(channelId));
		this.#filling.set(channelId, run);
	}
}
