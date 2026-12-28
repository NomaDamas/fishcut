// Followed accounts (glossary 팔로우 계정, #1650): YouTube, Instagram and TikTok accounts whose new videos arrive as
// reference candidates. The list lives in the reference discovery store (`reference-discovery.json`, key `accounts`);
// this class owns the list, the reads and the daemon's timer, and hands the candidates it reads to the discovery service
// through `FollowHost` (same merge, same dedupe by platform + id, same save and attach).
//
// What reads what (`docs/decisions.md` 2026-11-24):
// - YouTube: the channel's public Atom feed. The daemon reads each account on registration, when a person refreshes it
//   and every `FOLLOW_INTERVAL_MS` while it runs (a failed read is tried again after `FOLLOW_RETRY_MS`; the last attempt
//   is stored, so a restart does not read everything at once).
// - Instagram: Graph API Business Discovery with the person's own Instagram connection, one call per account, only when a
//   person refreshes that account (screen or CLI). The timer never touches Instagram, and neither does registration.
// - TikTok: not read at all. There is no official way to read another account; a person adds its videos with
//   `discover import` and marks the account checked.
import type {
	DiscoveryCandidate,
	DiscoveryPlatform,
} from "@fishcut/core/discovery";
import {
	accountKey,
	FOLLOW_INTERVAL_MS,
	FOLLOW_MAX_ACCOUNTS,
	FOLLOW_RETRY_MS,
	FOLLOW_SEEN_LIMIT,
	FollowError,
	type FollowedAccount,
	type FollowedAccountView,
	type FollowRead,
	type FollowTarget,
	HANDLE_NEEDS_KEY,
	INSTAGRAM_FOLLOW_PROVIDER,
	parseFollowTarget,
	profileUrl,
	YOUTUBE_FEED_PROVIDER,
} from "@fishcut/core/discovery/follow";
import { parseBusinessDiscovery } from "@fishcut/core/discovery/instagram-follow";
import type { ParsedFeed } from "@fishcut/core/discovery/youtube-feed";
import { truthy } from "@fishcut/core/kernel";
import { PublishError } from "@fishcut/core/publishing";
import { apiError, badParams, notFound, safeDiagnostic } from "./errors.ts";

export interface FollowReaders {
	youtube: {
		read(
			channelId: string,
			account: string,
			signal: AbortSignal,
		): Promise<ParsedFeed>;
	};
	/** The channel id of a YouTube @handle, or null when none; absent when no key is set up (then a handle is refused). */
	youtubeHandle?: (
		handle: string,
		signal: AbortSignal,
	) => Promise<string | null>;
	/** Instagram Business Discovery through the connection; absent or `connected() === false`: Instagram is not readable. */
	instagram?: {
		connected(): boolean;
		read(username: string, signal: AbortSignal): Promise<unknown>;
	};
}

/** The discovery service's side: the candidate store and its merge, which the reads feed. */
export interface FollowHost {
	merge(fresh: DiscoveryCandidate, provider: string): DiscoveryCandidate;
	candidate(id: string): DiscoveryCandidate | undefined;
	candidatesOf(account: string): DiscoveryCandidate[];
	/** Removes an unsaved candidate; a saved one only loses its account tag. */
	release(account: string): void;
	/** Clears the API data of one provider's candidates (Meta data when the connection ends). */
	dropData(provider: string, reason: string): number;
	persist(): void;
	/** Prunes and clears what aged out, as every read of the discovery store does. */
	tidy(): void;
}

/** What the service is given to build its followed accounts (tests give fakes; the daemon gives Instagram). */
export interface FollowSetup {
	readonly readers?: Partial<FollowReaders>;
	readonly options?: FollowOptions;
}

export interface FollowOptions {
	readonly now?: () => number;
	/** How often the daemon looks for accounts that are due (default 30 minutes). */
	readonly tickMs?: number;
	/** Wait before the first look after the daemon starts (default 60 s). */
	readonly startDelayMs?: number;
	/** Wait between two accounts in one look, so reads do not arrive in a burst (default 1 s). */
	readonly gapMs?: number;
	/** False: no timer at all (tests that read by hand). */
	readonly auto?: boolean;
}

/** The order of an account's candidates: newest published first (unknown dates by when they were found). */
export const newestFirst = (
	a: DiscoveryCandidate,
	b: DiscoveryCandidate,
): number =>
	(b.published_at ?? b.updated_at).localeCompare(
		a.published_at ?? a.updated_at,
	);

const CANCELED = new FollowError("canceled", "읽기가 취소되었습니다");
const INSTAGRAM_REVOKED =
	"Instagram 연결이 끊겨 비즈니스 디스커버리로 받은 데이터를 지웠습니다. 다시 연결한 뒤 새로 고침하면 읽습니다.";

/** A reading failure as the API says it: a stable code, a status and words that are safe to show. */
export function followApiError(error: unknown) {
	const e = toFollowError(error);
	const map: Record<
		FollowError["code"],
		{ status: number; retryable?: boolean }
	> = {
		bad_target: { status: 400 },
		platform_required: { status: 400 },
		needs_channel_id: { status: 400 },
		not_found: { status: 404 },
		not_professional: { status: 422 },
		not_connected: { status: 409 },
		token_rejected: { status: 409 },
		scope_missing: { status: 409 },
		rate_limited: { status: 429, retryable: true },
		unreachable: { status: 502, retryable: true },
		bad_response: { status: 502 },
		refused: { status: 502 },
		canceled: { status: 409 },
		unsupported: { status: 400 },
	};
	const m = map[e.code];
	return apiError(
		m.status,
		`discovery_account_${e.code}`,
		e.message,
		truthy({
			retryable: m.retryable,
			next: ["not_connected", "token_rejected", "scope_missing"].includes(
				e.code,
			) && ["publish", "connect", "instagram"],
		}),
	);
}

/** A publishing failure (Instagram) or a discovery failure as one FollowError; anything else is `unreachable` without its words. */
function toFollowError(error: unknown): FollowError {
	if (error instanceof FollowError) return error;
	if (error instanceof PublishError) {
		const code = (
			{
				not_connected: "not_connected",
				token_rejected: "token_rejected",
				scope_missing: "scope_missing",
				rate_limited: "rate_limited",
				not_professional: "not_professional",
				network: "unreachable",
				bad_params: "bad_target",
				refused: "refused",
			} as const
		)[error.code as string];
		return new FollowError(code ?? "refused", error.message);
	}
	const name = (error as { code?: unknown })?.code;
	// DiscoveryProviderError of the Data API (a handle lookup): its words name no key or address
	if (
		error instanceof Error &&
		typeof name === "string" &&
		["quota_exceeded", "rate_limited", "key_missing", "key_rejected"].includes(
			name,
		)
	)
		return new FollowError(
			name === "key_missing" || name === "key_rejected"
				? "refused"
				: "rate_limited",
			error.message,
		);
	return new FollowError("unreachable", "계정을 읽지 못했습니다");
}

export class FollowedAccounts {
	readonly #accounts = new Map<string, FollowedAccount>();
	readonly #reading = new Map<string, AbortController>();
	readonly #now: () => number;
	readonly #gap: number;
	#timer: ReturnType<typeof setInterval> | undefined;
	#first: ReturnType<typeof setTimeout> | undefined;
	#ticking = false;
	#stopped = false;

	constructor(
		readonly host: FollowHost,
		readonly readers: FollowReaders,
		rows: readonly FollowedAccount[],
		options: FollowOptions = {},
	) {
		this.#now = options.now ?? Date.now;
		this.#gap = options.gapMs ?? 1000;
		for (const row of rows) this.#accounts.set(row.id, row);
		if (options.auto !== false) {
			this.#first = setTimeout(
				() => void this.refreshDue(),
				options.startDelayMs ?? 60_000,
			);
			this.#first.unref?.();
			this.#timer = setInterval(
				() => void this.refreshDue(),
				options.tickMs ?? 30 * 60_000,
			);
			this.#timer.unref?.();
		}
	}

	#stamp(): string {
		return new Date(this.#now()).toISOString();
	}

	/** Reads in flight (a restart would cut them short). */
	get active(): number {
		return this.#reading.size;
	}
	has(id: string): boolean {
		return this.#accounts.has(id);
	}
	rows(): FollowedAccount[] {
		return [...this.#accounts.values()];
	}

	/**
	 * Is an Instagram channel connected? Undefined when this daemon has no Instagram reader at all, or when the look
	 * itself failed (a locked keychain, an unreadable publishing file): unknown is never "disconnected", so nothing is
	 * cleared and the read that follows says what went wrong. The look is a keychain read per channel, so a polling
	 * screen reuses it for a few seconds; a refresh looks fresh.
	 */
	instagramConnected(fresh = false): boolean | undefined {
		const ig = this.readers.instagram;
		if (!ig) return undefined;
		const now = Date.now();
		if (!fresh && this.#igLook && now - this.#igLook.at < 5000)
			return this.#igLook.value;
		let value: boolean | undefined;
		try {
			value = ig.connected();
		} catch {
			value = undefined;
		}
		this.#igLook = { at: now, value };
		return value;
	}
	#igLook: { at: number; value: boolean | undefined } | undefined;
	#instagramReady(): boolean {
		return this.instagramConnected() === true;
	}
	#view(a: FollowedAccount): FollowedAccountView {
		const { seen: _seen, ...rest } = a;
		const mode =
			a.platform === "youtube"
				? "feed"
				: a.platform === "instagram"
					? "business_discovery"
					: "manual";
		return {
			...rest,
			mode,
			ready: a.platform === "instagram" ? this.#instagramReady() : true,
			candidates: this.host.candidatesOf(a.id).length,
			next_auto_at:
				a.platform === "youtube" && this.#timer !== undefined
					? new Date(this.#dueAt(a)).toISOString()
					: null,
		};
	}
	#dueAt(a: FollowedAccount): number {
		const last = a.attempted_at ? Date.parse(a.attempted_at) : 0;
		return last + (a.error ? FOLLOW_RETRY_MS : FOLLOW_INTERVAL_MS);
	}

	list(): FollowedAccountView[] {
		this.host.tidy();
		return this.rows()
			.sort((a, b) => b.created_at.localeCompare(a.created_at))
			.map((a) => this.#view(a));
	}
	#get(id: string): FollowedAccount {
		const a = this.#accounts.get(id);
		if (!a) throw notFound("Followed account not found");
		return a;
	}
	view(id: string): FollowedAccountView {
		this.host.tidy();
		return this.#view(this.#get(id));
	}
	/** The candidates held for an account, newest published first (unknown dates last). */
	candidates(id: string): DiscoveryCandidate[] {
		this.#get(id);
		this.host.tidy();
		return this.host.candidatesOf(id).sort(newestFirst);
	}

	#full() {
		return apiError(
			409,
			"discovery_full",
			`At most ${FOLLOW_MAX_ACCOUNTS} followed accounts are supported`,
		);
	}

	/** Reads a YouTube @handle's channel id; refused when the person has no Data API key set up. */
	async #channelOfHandle(handle: string, signal: AbortSignal): Promise<string> {
		if (!this.readers.youtubeHandle)
			throw new FollowError("needs_channel_id", HANDLE_NEEDS_KEY);
		const id = await this.readers.youtubeHandle(handle, signal);
		if (!id)
			throw new FollowError(
				"not_found",
				"이 @핸들의 YouTube 채널을 찾을 수 없습니다",
			);
		return id;
	}

	/**
	 * Registers an account. YouTube is read once first (a wrong channel is refused instead of registered, and the first
	 * 15 videos arrive at once); Instagram and TikTok are registered without any call. Registering a followed account
	 * again changes nothing and says so.
	 */
	async follow(body: Record<string, unknown>): Promise<{
		account: FollowedAccountView;
		added: number;
		existing: boolean;
		warnings: string[];
	}> {
		const platform = body.platform;
		if (
			platform !== undefined &&
			platform !== "youtube" &&
			platform !== "instagram" &&
			platform !== "tiktok"
		)
			throw badParams("platform must be youtube, instagram or tiktok");
		const controller = new AbortController();
		let target: FollowTarget;
		let accountId: string;
		let url: string;
		try {
			target = parseFollowTarget(
				body.url ?? body.account,
				platform as DiscoveryPlatform | undefined,
			);
			if (target.handle !== undefined) {
				accountId = await this.#channelOfHandle(
					target.handle,
					controller.signal,
				);
				url = profileUrl("youtube", accountId);
			} else {
				accountId = target.account_id;
				url = target.profile_url;
			}
		} catch (error) {
			throw followApiError(error);
		}
		const id = accountKey(target.platform, accountId);
		const existing = this.#accounts.get(id);
		if (existing)
			return {
				account: this.#view(existing),
				added: 0,
				existing: true,
				warnings: [],
			};
		if (this.#accounts.size >= FOLLOW_MAX_ACCOUNTS) throw this.#full();
		if (this.#reading.has(id))
			throw apiError(409, "discovery_busy", "This account is being registered");
		const account: FollowedAccount = {
			id,
			platform: target.platform,
			account_id: accountId,
			name: null,
			profile_url: url,
			created_at: this.#stamp(),
			checked_at: null,
			attempted_at: null,
			added: 0,
			error: null,
			seen: [],
		};
		let warnings: string[] = [];
		if (account.platform === "youtube") {
			this.#reading.set(id, controller);
			let read: FollowRead;
			try {
				read = await this.readers.youtube.read(
					accountId,
					id,
					controller.signal,
				);
			} catch (error) {
				throw followApiError(controller.signal.aborted ? CANCELED : error);
			} finally {
				this.#reading.delete(id);
			}
			// the read took a while: another registration may have filled the last place meanwhile
			if (this.#accounts.size >= FOLLOW_MAX_ACCOUNTS) throw this.#full();
			this.#accounts.set(id, account);
			warnings = this.#take(account, read, YOUTUBE_FEED_PROVIDER);
			account.checked_at = account.attempted_at = this.#stamp();
		} else this.#accounts.set(id, account);
		this.host.persist();
		return {
			account: this.#view(account),
			added: account.added,
			existing: false,
			warnings,
		};
	}

	/**
	 * Puts a read's candidates into the store; counts the ones not announced before. A candidate the read makes carries
	 * the account tag (the parsers set it); one that was already in the store (a search result, an import with notes)
	 * keeps what it was and stays out of the account's own list, so unfollowing never takes it away.
	 */
	#take(
		account: FollowedAccount,
		read: FollowRead,
		provider: string,
	): string[] {
		const seen = new Set(account.seen);
		let added = 0;
		for (const fresh of read.candidates) {
			if (!seen.has(fresh.id)) {
				added++;
				seen.add(fresh.id);
				account.seen.push(fresh.id);
			}
			this.host.merge(fresh, provider);
		}
		account.seen = account.seen.slice(-FOLLOW_SEEN_LIMIT);
		account.added = added;
		if (read.name) account.name = read.name;
		account.error = null;
		return read.warnings;
	}

	/**
	 * Reads one account now (a person pressed refresh, or the daemon's timer for a YouTube account). A failure is
	 * stored on the account and thrown. TikTok is not read: the refresh marks it checked by hand.
	 */
	async refresh(id: string): Promise<{
		account: FollowedAccountView;
		added: number;
		warnings: string[];
	}> {
		const account = this.#get(id);
		if (this.#reading.has(id))
			throw apiError(
				409,
				"discovery_busy",
				"This account is already being read",
			);
		if (account.platform === "tiktok") {
			account.checked_at = account.attempted_at = this.#stamp();
			account.added = 0;
			account.error = null;
			this.host.persist();
			return { account: this.#view(account), added: 0, warnings: [] };
		}
		if (
			account.platform === "instagram" &&
			(!this.readers.instagram || this.instagramConnected(true) === false)
		)
			throw followApiError(
				new FollowError(
					"not_connected",
					"Instagram이 연결되어 있지 않습니다. 먼저 Instagram을 연결해 주세요(`publish connect instagram`)",
				),
			);
		const controller = new AbortController();
		this.#reading.set(id, controller);
		const before = this.#stamp();
		try {
			let read: FollowRead;
			let provider: string;
			if (account.platform === "youtube") {
				read = await this.readers.youtube.read(
					account.account_id,
					id,
					controller.signal,
				);
				provider = YOUTUBE_FEED_PROVIDER;
			} else {
				const raw = await (
					this.readers.instagram as NonNullable<FollowReaders["instagram"]>
				).read(account.account_id, controller.signal);
				read = parseBusinessDiscovery(raw, id, this.#stamp());
				provider = INSTAGRAM_FOLLOW_PROVIDER;
			}
			const warnings = this.#take(account, read, provider);
			account.checked_at = account.attempted_at = this.#stamp();
			return { account: this.#view(account), added: account.added, warnings };
		} catch (error) {
			if (controller.signal.aborted) throw followApiError(CANCELED);
			const e = toFollowError(error);
			account.attempted_at = before;
			account.error = { code: e.code, message: e.message, at: before };
			// the person took the app's access away: what Meta gave through it goes too (Platform Terms 3.d)
			if (account.platform === "instagram" && e.code === "token_rejected")
				this.host.dropData(INSTAGRAM_FOLLOW_PROVIDER, INSTAGRAM_REVOKED);
			throw followApiError(e);
		} finally {
			this.#reading.delete(id);
			try {
				this.host.persist();
			} catch (error) {
				// the next write saves it
				console.error(
					"the followed accounts could not be saved",
					safeDiagnostic(error),
				);
			}
		}
	}

	/**
	 * Reads every YouTube account now, one after the other, and says how each went (a person asked: `discover refresh`).
	 * Instagram is never read here (one call per account, only when that account is refreshed), and TikTok is not read.
	 */
	async refreshFeeds(): Promise<
		{
			id: string;
			ok: boolean;
			added: number;
			error?: { code: string; message: string };
		}[]
	> {
		const out = [];
		for (const account of this.rows()) {
			if (account.platform !== "youtube") continue;
			try {
				const r = await this.refresh(account.id);
				out.push({ id: account.id, ok: true, added: r.added });
			} catch (error) {
				const body = (error as { body?: { code?: string; message?: string } })
					.body;
				out.push({
					id: account.id,
					ok: false,
					added: 0,
					error: {
						code: body?.code ?? "discovery_account_unreachable",
						message: body?.message ?? "계정을 읽지 못했습니다",
					},
				});
			}
		}
		return out;
	}

	/** Reads every YouTube account that is due. Instagram and TikTok are never read here. */
	async refreshDue(): Promise<void> {
		if (this.#ticking || this.#stopped) return;
		this.#ticking = true;
		try {
			for (const account of this.rows()) {
				if (this.#stopped) return;
				if (
					account.platform !== "youtube" ||
					this.#reading.has(account.id) ||
					this.#now() < this.#dueAt(account)
				)
					continue;
				await this.refresh(account.id).catch(() => {});
				if (this.#gap > 0) await Bun.sleep(this.#gap);
			}
		} finally {
			this.#ticking = false;
		}
	}

	/** Stops following. The account's unsaved candidates go; saved ones stay without the account tag. */
	unfollow(id: string): FollowedAccountView {
		const account = this.#get(id);
		this.#reading.get(id)?.abort();
		this.#reading.delete(id);
		this.#accounts.delete(id);
		this.host.release(id);
		this.host.persist();
		return this.#view(account);
	}

	stop(): void {
		this.#stopped = true;
		clearInterval(this.#timer);
		clearTimeout(this.#first);
		for (const c of this.#reading.values()) c.abort();
	}
}
