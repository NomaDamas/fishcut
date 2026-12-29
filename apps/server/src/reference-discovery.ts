import {
	existsSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
	clearApiData,
	DISCOVERY_API_DATA_DAYS,
	DISCOVERY_DETAIL_FIELDS,
	DISCOVERY_IMPORT_PROVIDER,
	DISCOVERY_MAX_DOWNLOADS,
	DISCOVERY_THUMBNAIL_FILE,
	DISCOVERY_UNSAVED_DAYS,
	type DiscoveryCandidate,
	type DiscoveryDownload,
	type DiscoveryObservation,
	type DiscoveryPeriod,
	type DiscoveryPlatform,
	type DiscoveryProvider,
	DiscoveryProviderError,
	DiscoveryRegistry,
	type DiscoverySearch,
	type DiscoveryThumbnailExtension,
	discoveryIdOfUrl,
	INSTAGRAM_HASHTAG_PROVIDER,
	importedCandidate,
	normalizeDiscoveryUrl,
	observedBy,
	TIKTOK_TRENDS_PROVIDER,
} from "@fishcut/core/discovery";
import {
	readBrowseWords,
	withoutWord,
	withWord,
} from "@fishcut/core/discovery/browse";
import {
	FOLLOW_KEEP_PER_ACCOUNT,
	FollowError,
	type FollowedAccount,
	HANDLE_NEEDS_KEY,
	INSTAGRAM_FOLLOW_PROVIDER,
	readAccount,
} from "@fishcut/core/discovery/follow";
import {
	InstagramHashtagProvider,
	type InstagramHashtagReader,
} from "@fishcut/core/discovery/instagram-hashtag";
import { isThumbnailPlatform } from "@fishcut/core/discovery/thumbnail-fetch";
import {
	addTikTokMetadata,
	readTikTokOEmbed,
	type TikTokMetadata,
} from "@fishcut/core/discovery/tiktok-oembed";
import {
	type TikTokDiscoveryGrant,
	TikTokTrendsProvider,
	tiktokTrendRequest,
} from "@fishcut/core/discovery/tiktok-trends";
import {
	YOUTUBE_DATA_PROVIDER,
	YoutubeDataApiProvider,
} from "@fishcut/core/discovery/youtube";
import { YoutubeChannelFeed } from "@fishcut/core/discovery/youtube-feed";
import { referenceAssets, type VideoDocument } from "@fishcut/core/document";
import { truthy } from "@fishcut/core/kernel";
import { withCause } from "@fishcut/core/protocol/failure";
import { keyLook } from "@fishcut/core/providers";
import { STYLES } from "@fishcut/core/templates";
import {
	DiscoveryThumbnails,
	type PreparedThumbnail,
} from "./discovery-thumbnails.ts";
import { apiError, badParams, notFound, safeDiagnostic } from "./errors.ts";
import {
	FollowedAccounts,
	type FollowReaders,
	type FollowSetup,
	newestFirst,
} from "./followed-accounts.ts";
import { ReferenceDatasets } from "./reference-datasets.ts";
import { atomicWriteFile } from "./storage.ts";
import {
	requestCards,
	ThumbnailFetcher,
	type ThumbnailFetchOptions,
	type ThumbnailItem,
	type ThumbnailStatus,
} from "./thumbnail-fetcher.ts";

const MAX_TEMP = 200;
const MAX_SAVED = 1000;
const MAX_SEARCHES = 50;
const DAY_MS = 86400000;
const TTL_MS = DISCOVERY_UNSAVED_DAYS * DAY_MS;
/** Stored API data is deleted after this age (YouTube Developer Policies III.E.4: refresh or delete within 30 days). */
const API_DATA_MS = DISCOVERY_API_DATA_DAYS * DAY_MS;
/** Saved candidates with API data older than this are read again when the saved list is viewed. */
const API_REFRESH_MS = 20 * DAY_MS;
/** A failed refresh is not tried again sooner than this. */
const REFRESH_RETRY_MS = 60 * 60 * 1000;
/** How often a running daemon sweeps API data past its age even when nobody opens discovery. */
const SWEEP_MS = 6 * 60 * 60 * 1000;
const API_DATA_DELETED =
	"30일이 지나 YouTube API 데이터를 지웠습니다. 다시 검색하면 새로 읽습니다.";
/** The words for API data cleared at 30 days: the Data API's own (a search reads it again), or the provider's name. */
const apiDataDeleted = (provider: string) =>
	provider === YOUTUBE_DATA_PROVIDER
		? API_DATA_DELETED
		: provider === INSTAGRAM_HASHTAG_PROVIDER
			? "30일이 지나 Instagram 해시태그 데이터를 지웠습니다. 다시 검색하면 새로 읽습니다."
			: provider === INSTAGRAM_FOLLOW_PROVIDER
				? "30일이 지나 Instagram API 데이터를 지웠습니다. 계정을 새로 고침하면 다시 읽습니다."
				: `30일이 지나 ${provider} 데이터를 지웠습니다.`;
const API_DATA_GONE =
	"YouTube API가 이 영상을 더 돌려주지 않아(삭제, 비공개, 볼 수 없음) 링크와 API 데이터를 지웠습니다.";
const VIDEO_GONE = "삭제되었거나 볼 수 없는 영상";
/** How long a provider state read (the keychain lookup) is reused by the polling screen. */
const STATE_CACHE_MS = 5000;
const isInstagramData = (c: DiscoveryCandidate) =>
	c.api_data?.provider === INSTAGRAM_FOLLOW_PROVIDER ||
	c.api_data?.provider === INSTAGRAM_HASHTAG_PROVIDER;
const aged = (c: DiscoveryCandidate, now: number) =>
	!!c.api_data && now - Date.parse(c.api_data.fetched_at) >= API_DATA_MS;
const DISCONNECTED =
	"Instagram 연결이 없어 Instagram API 데이터를 지웠습니다. 다시 연결한 뒤 새로 고침하거나 검색하세요.";
/**
 * What is past its limit at `now`: temporary candidates beyond their number or age, an account's beyond its newest, and
 * searches beyond theirs. `searches` are in the order they were stored.
 */
function expired(
	all: Iterable<DiscoveryCandidate>,
	searches: readonly DiscoverySearch[],
	followed: (account: string) => boolean,
	now: number,
): { candidates: Set<string>; searches: Set<string> } {
	const gone = {
		candidates: new Set<string>(),
		searches: new Set<string>(),
	};
	const cutoff = now - TTL_MS;
	// a followed account's candidates have their own limit (the newest few per account), so a feed read does not
	// push search results out of the temporary pool
	const byAccount = new Map<string, DiscoveryCandidate[]>();
	const loose: DiscoveryCandidate[] = [];
	for (const c of all) {
		if (c.saved) continue;
		if (!c.account || !followed(c.account)) {
			loose.push(c);
			continue;
		}
		let rows = byAccount.get(c.account);
		if (!rows) {
			rows = [];
			byAccount.set(c.account, rows);
		}
		rows.push(c);
	}
	for (const rows of byAccount.values())
		for (const c of rows.sort(newestFirst).slice(FOLLOW_KEEP_PER_ACCOUNT))
			gone.candidates.add(c.id);
	loose.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
	for (const [i, c] of loose.entries())
		if (i >= MAX_TEMP || Date.parse(c.updated_at) < cutoff)
			gone.candidates.add(c.id);
	for (const [i, s] of [...searches].reverse().entries())
		if (
			s.status !== "running" &&
			(i >= MAX_SEARCHES || Date.parse(s.created_at) < cutoff)
		)
			gone.searches.add(s.id);
	return gone;
}
const waitText = (ms: number) => {
	const minutes = Math.ceil(ms / 60000);
	return ms < 60000
		? `${Math.ceil(ms / 1000)}초`
		: minutes < 120
			? `${minutes}분`
			: `${Math.ceil(minutes / 60)}시간`;
};
const given = (v: unknown) => v !== undefined && v !== null;
function text(value: unknown, label: string, max: number): string {
	if (typeof value !== "string" || value.length > max)
		throw badParams(`${label} must be text of at most ${max} characters`);
	return value;
}
function nonnegative(v: unknown, name: string): number {
	if (typeof v !== "number" || !Number.isFinite(v) || v < 0)
		throw badParams(`${name} must be a finite nonnegative number`);
	return v;
}
function timestamp(v: unknown, name: string): string {
	if (typeof v !== "string" || v.length > 50 || !Number.isFinite(Date.parse(v)))
		throw badParams(`${name} must be an ISO timestamp`);
	return new Date(v).toISOString();
}
function record(v: unknown, name: string): Record<string, unknown> {
	if (!v || typeof v !== "object" || Array.isArray(v))
		throw badParams(`${name} must be an object`);
	return v as Record<string, unknown>;
}
export function loadDiscoveryRegistry(
	hashtags?: InstagramHashtagReader,
	grant?: TikTokDiscoveryGrant,
): DiscoveryRegistry {
	const registry = new DiscoveryRegistry().register(
		new YoutubeDataApiProvider(),
	);
	if (hashtags) registry.register(new InstagramHashtagProvider(hashtags));
	registry.register(new TikTokTrendsProvider({ grant }));
	for (const path of (process.env.FISHCUT_DISCOVERY_MODULES ?? "")
		.split(":")
		.filter(Boolean)) {
		if (!isAbsolute(path))
			throw new Error(
				"FISHCUT_DISCOVERY_MODULES requires absolute module paths",
			);
		const mod = require(path) as {
			registerDiscovery?: (registry: DiscoveryRegistry) => void;
		};
		if (typeof mod.registerDiscovery !== "function")
			throw new Error(`${path} must export registerDiscovery`);
		mod.registerDiscovery(registry);
	}
	return registry;
}
function loadStore(raw: string): {
	candidates: DiscoveryCandidate[];
	searches: DiscoverySearch[];
	cooldowns: { [provider: string]: number };
	accounts: FollowedAccount[];
	words: string[];
} {
	const disk = JSON.parse(raw) as Record<string, unknown>;
	if (
		!disk ||
		typeof disk !== "object" ||
		disk.version !== 1 ||
		!Array.isArray(disk.candidates) ||
		!Array.isArray(disk.searches)
	)
		throw new Error("Unsupported reference discovery store");
	const shaped = (v: unknown, keys: string[]) =>
		!!v &&
		typeof v === "object" &&
		keys.every((k) => typeof (v as Record<string, unknown>)[k] === "string");
	if (
		!disk.candidates.every(
			(c) =>
				shaped(c, ["id", "url", "updated_at"]) &&
				shaped((c as DiscoveryCandidate).evidence, ["source", "observed_at"]) &&
				!!(c as DiscoveryCandidate).metrics &&
				Array.isArray((c as DiscoveryCandidate).evidence.limitations),
		) ||
		!disk.searches.every(
			(s) =>
				shaped(s, ["id", "status", "created_at"]) &&
				Array.isArray((s as DiscoverySearch).candidate_ids),
		)
	)
		throw new Error("Malformed reference discovery record");
	for (const c of disk.candidates as DiscoveryCandidate[]) cleanLinks(c);
	const cooldowns: { [provider: string]: number } = {};
	const saved = disk.cooldowns;
	if (saved && typeof saved === "object" && !Array.isArray(saved))
		for (const [id, at] of Object.entries(saved))
			if (typeof at === "string" && Number.isFinite(Date.parse(at)))
				cooldowns[id] = Date.parse(at);
	// followed accounts (#1650) are an optional key read leniently: a row that does not read is dropped, and the file keeps
	// its version, so an older daemon still opens it (it ignores the key)
	const accounts = (Array.isArray(disk.accounts) ? disk.accounts : []).flatMap(
		(row) => readAccount(row) ?? [],
	);
	return {
		candidates: disk.candidates as DiscoveryCandidate[],
		searches: disk.searches as DiscoverySearch[],
		cooldowns,
		accounts,
		// 적어 둔 말 (#2837) are read the same way: an optional key, the version kept, a word that does not read dropped
		words: readBrowseWords(disk.words),
	};
}
/**
 * `styles` and `downloads` are written by this service only, but the file is the person's to edit: keep what has the
 * shape and drop the rest, so a bad entry never reaches the fill.
 */
function cleanLinks(c: DiscoveryCandidate): void {
	const raw = c as unknown as Record<string, unknown>;
	const styles = Array.isArray(raw.styles)
		? raw.styles.filter((v): v is string => typeof v === "string")
		: [];
	const downloads = Array.isArray(raw.downloads)
		? raw.downloads.filter(
				(v): v is DiscoveryDownload =>
					!!v &&
					typeof v === "object" &&
					["project_dir", "asset_id", "linked_at"].every(
						(k) => typeof (v as Record<string, unknown>)[k] === "string",
					),
			)
		: [];
	if (styles.length > 0) c.styles = [...new Set(styles)];
	else delete c.styles;
	if (downloads.length > 0) c.downloads = downloads;
	else delete c.downloads;
	if (!c.saved || !Number.isFinite(Date.parse(String(raw.saved_at))))
		delete c.saved_at;
	// a picture file name the daemon would never have written is not one (it would be a path into the data folder)
	if (
		typeof raw.thumbnail_file !== "string" ||
		!DISCOVERY_THUMBNAIL_FILE.test(raw.thumbnail_file)
	)
		delete c.thumbnail_file;
}
/** What `linkProject` did with the reference assets of one project. */
export interface LinkReport {
	linked: { candidate_id: string; asset_id: string }[];
	skipped: { asset_id: string; reason: string }[];
}
/** The providers listing: whether the screen can search now and why not. */
export interface DiscoveryProviderState {
	id: string;
	name: string;
	platforms: readonly DiscoveryPlatform[];
	available: boolean;
	/** ready: can search. key_missing: the key `key_name` is not saved. cooldown: quota or rate refusal until `retry_at`. */
	state: "ready" | "key_missing" | "unavailable" | "cooldown";
	key_name: string | null;
	retry_at: string | null;
	limitation: string;
}
export class ReferenceDiscoveryService {
	readonly #file: string;
	readonly #candidates = new Map<string, DiscoveryCandidate>();
	readonly #searches = new Map<string, DiscoverySearch>();
	/** 적어 둔 말 (#2837), in the order they were added. */
	#words: string[] = [];
	readonly #controllers = new Map<string, AbortController>();
	/** Daemon-wide: provider id -> epoch ms before which no search with it starts (quota or rate refusal). */
	readonly #cooldowns = new Map<string, number>();
	/** Provider id -> epoch ms of the last search start (minimum interval). */
	readonly #lastStart = new Map<string, number>();
	readonly #available = new Map<string, { at: number; value: boolean }>();
	#refresh: AbortController | undefined;
	#refreshTried = 0;
	readonly #sweep: ReturnType<typeof setInterval>;
	/** The followed accounts (glossary 팔로우 계정, #1650). */
	readonly follow: FollowedAccounts;
	/** The pictures given to imported candidates (glossary 후보 썸네일). */
	readonly thumbnails: DiscoveryThumbnails;
	/** The one queue of card pictures for TikTok and Instagram (glossary 후보 썸네일, #2229), shared with the datasets. */
	readonly fetcher: ThumbnailFetcher;
	/** The installed reference datasets (glossary 레퍼런스 데이터셋, #2215): a store of their own, not candidates. */
	readonly datasets: ReferenceDatasets;
	/** Set when the store file could not be read at start; the file was moved aside and discovery started empty. */
	readonly storeError: {
		message: string;
		moved_to: string;
		at: string;
	} | null = null;
	constructor(
		dataDir: string,
		readonly registry = loadDiscoveryRegistry(),
		setup: FollowSetup = {},
		readonly readTikTok = readTikTokOEmbed,
		thumbnailFetch: ThumbnailFetchOptions = {},
	) {
		this.#file = join(dataDir, "reference-discovery.json");
		this.thumbnails = new DiscoveryThumbnails(dataDir);
		this.fetcher = new ThumbnailFetcher(thumbnailFetch);
		this.datasets = new ReferenceDatasets(dataDir, { fetcher: this.fetcher });
		let accounts: FollowedAccount[] = [];
		if (existsSync(this.#file)) {
			let store: ReturnType<typeof loadStore> | undefined;
			try {
				store = loadStore(readFileSync(this.#file, "utf8"));
			} catch (error) {
				// keep the bytes for the person and start empty instead of failing the whole daemon
				const at = new Date().toISOString();
				const moved = `${this.#file}.corrupt-${at.replace(/[:.]/g, "-")}`;
				renameSync(this.#file, moved);
				this.storeError = {
					message: error instanceof Error ? error.message : String(error),
					moved_to: moved,
					at,
				};
			}
			if (store) {
				for (const c of store.candidates) this.#candidates.set(c.id, c);
				for (const s of store.searches) {
					if (s.status === "running") {
						s.status = "failed";
						s.error = "Daemon stopped before search completed";
						s.completed_at = new Date().toISOString();
					}
					this.#searches.set(s.id, s);
				}
				for (const [id, at] of Object.entries(store.cooldowns))
					if (at > Date.now()) this.#cooldowns.set(id, at);
				accounts = store.accounts;
				this.#words = store.words;
			}
		}
		const readers: FollowReaders = {
			youtube: setup.readers?.youtube ?? new YoutubeChannelFeed(),
			youtubeHandle:
				setup.readers && "youtubeHandle" in setup.readers
					? setup.readers.youtubeHandle
					: (handle, signal) => this.#handleOwner(handle, signal),
			...truthy({ instagram: setup.readers?.instagram }),
		};
		this.follow = new FollowedAccounts(
			{
				merge: (fresh, provider) => this.#merge(fresh, provider),
				candidate: (id) => this.#candidates.get(id),
				candidatesOf: (account) =>
					[...this.#candidates.values()].filter((c) => c.account === account),
				release: (account) => this.#release(account),
				dropData: (provider, reason) => this.#dropData(provider, reason),
				persist: () => this.#persist(),
				tidy: () => this.#tidy(),
			},
			readers,
			accounts,
			setup.options,
		);
		if (existsSync(this.#file) && !this.storeError) this.#persist();
		// a store moved aside (or never there) names no picture: whatever the last run left is not wanted
		else this.#sweepThumbnails();
		this.#dropOldCorrupt();
		this.#sweep = setInterval(() => {
			this.#tidy();
			this.#dropOldCorrupt();
		}, SWEEP_MS);
		this.#sweep.unref?.();
	}
	get active(): number {
		return this.#controllers.size;
	}
	/** Everything a restart would cut short: searches and followed-account reads. */
	get busy(): number {
		return this.#controllers.size + this.follow.active + this.fetcher.busy;
	}
	/**
	 * The Data API provider's handle lookup. Without a saved key it says so; while the provider refuses calls (a quota
	 * or rate limit with a retry time, the same wait the searches keep) it says that instead and makes no call.
	 */
	async #handleOwner(
		handle: string,
		signal: AbortSignal,
	): Promise<string | null> {
		const p = this.registry.get(YOUTUBE_DATA_PROVIDER);
		if (
			!p ||
			!("channelIdForHandle" in p) ||
			typeof p.channelIdForHandle !== "function" ||
			!keyLook(() => this.#isAvailable(p)).present
		)
			throw new FollowError("needs_channel_id", HANDLE_NEEDS_KEY);
		const until = this.#coolingUntil(p.id);
		if (until)
			throw new FollowError(
				"rate_limited",
				`${p.name}가 잠시 요청을 받지 않습니다. ${waitText(until - Date.now())} 뒤에 다시 하거나 채널 링크(youtube.com/channel/UC...)를 붙여 넣어 주세요`,
			);
		try {
			return await (p as YoutubeDataApiProvider).channelIdForHandle(
				handle,
				signal,
			);
		} catch (error) {
			this.#coolDown(p.id, error);
			throw error;
		}
	}
	/** When a provider that refused takes searches again (epoch ms), or undefined when it takes them now. */
	#coolingUntil(provider: string): number | undefined {
		const until = this.#cooldowns.get(provider) ?? 0;
		return until > Date.now() ? until : undefined;
	}
	#isAvailable(p: DiscoveryProvider): boolean {
		const now = Date.now();
		const cached = this.#available.get(p.id);
		if (cached && now - cached.at < STATE_CACHE_MS) return cached.value;
		const value = p.available();
		this.#available.set(p.id, { at: now, value });
		return value;
	}
	#state(
		p: DiscoveryProvider,
		available = this.#isAvailable(p),
	): DiscoveryProviderState {
		const until = this.#coolingUntil(p.id);
		return {
			id: p.id,
			name: p.name,
			platforms: p.platforms,
			available: available && !until,
			state: !available
				? p.keyName
					? "key_missing"
					: "unavailable"
				: until
					? "cooldown"
					: "ready",
			key_name: p.keyName ?? null,
			retry_at: until ? new Date(until).toISOString() : null,
			limitation: p.limitation,
		};
	}
	providers(): DiscoveryProviderState[] {
		return this.registry
			.list()
			.map((p) => this.#state(p, keyLook(() => this.#isAvailable(p)).present));
	}
	searches(): DiscoverySearch[] {
		this.#tidy();
		return [...this.#searches.values()].reverse();
	}
	search(id: string): DiscoverySearch {
		this.#tidy();
		const s = this.#searches.get(id);
		if (!s) throw notFound("Search not found or expired");
		return s;
	}
	candidate(id: string): DiscoveryCandidate {
		this.#tidy();
		const c = this.#candidates.get(id);
		if (!c) throw notFound("Candidate not found or expired");
		return c;
	}
	/** Does the daemon hold a picture file for this candidate (glossary 후보 썸네일)? */
	hasThumbnail(c: DiscoveryCandidate): boolean {
		return !!c.thumbnail_file && !!this.thumbnails.fileOf(c.thumbnail_file);
	}
	/** The address on this daemon that a candidate's picture file is read at, or undefined when it holds none. */
	thumbnailUrl(c: DiscoveryCandidate): string | undefined {
		return this.hasThumbnail(c)
			? `/api/discover/candidates/${encodeURIComponent(c.id)}/thumbnail?f=${c.thumbnail_file}`
			: undefined;
	}
	/** The picture file of a candidate (glossary 후보 썸네일): its name and path, or undefined when it has none or the file is gone. */
	thumbnailOf(id: string): { name: string; path: string } | undefined {
		const name = this.candidate(id).thumbnail_file;
		const path = name ? this.thumbnails.fileOf(name) : undefined;
		return name && path ? { name, path } : undefined;
	}
	/** What the screens and the CLI are told about the picture queue as a whole (#2229). */
	thumbnailStatus(): ThumbnailStatus {
		return this.fetcher.status();
	}
	/**
	 * Asks for the pictures of candidate cards that have none (glossary 후보 썸네일, #2229): the TikTok and Instagram ones
	 * only, each by the link the daemon already holds (the request carries ids, never an address). One whose picture is here
	 * is told where to read it: a page on the remote address learns it only so, because the lists do not say it there
	 * (`candidateViews`). A candidate that has no link, or is not on those platforms is skipped; one that failed lately or
	 * whose platform is paused is told why. With `wait` the answer comes when each asked card is done (or after `WAIT_MS`),
	 * else at once.
	 */
	async requestThumbnails(
		ids: readonly string[],
		wait: boolean,
	): Promise<{ items: ThumbnailItem[]; thumbnails: ThumbnailStatus }> {
		const items = await requestCards(
			ids,
			wait,
			(id) => {
				const c = this.#candidates.get(id);
				if (!c) return { state: "not_found" };
				const { platform } = c;
				if (!isThumbnailPlatform(platform))
					return { state: "skipped", reason: "platform" };
				const picture = this.thumbnailUrl(c);
				if (picture) return { state: "stored", picture };
				if (c.thumbnail_url) return { state: "stored" };
				let link: string;
				try {
					link = normalizeDiscoveryUrl(c.url).url;
				} catch {
					return { state: "skipped", reason: "no_link" };
				}
				return this.fetcher.request({
					key: `candidate:${id}`,
					platform,
					link,
					store: (bytes, kind) => this.#storeFetched(id, bytes, kind),
				});
			},
			(item) => {
				const c = this.#candidates.get(item.id);
				const picture = c && this.thumbnailUrl(c);
				if (picture) item.picture = picture;
			},
		);
		return { items, thumbnails: this.fetcher.status() };
	}
	/** Keeps a fetched picture for a candidate, unless it has one by now (a picture given or fetched earlier is never replaced). */
	#storeFetched(
		id: string,
		bytes: Uint8Array,
		kind: DiscoveryThumbnailExtension,
	): boolean {
		const c = this.#candidates.get(id);
		if (!c || c.thumbnail_url || this.hasThumbnail(c)) return false;
		const picture = this.thumbnails.prepared(bytes, kind);
		// the file and the name that keeps it are one turn: nothing can sweep the file in between
		this.thumbnails.write(picture);
		c.thumbnail_file = picture.name;
		this.#persist();
		return true;
	}
	results(id?: string): DiscoveryCandidate[] {
		this.#tidy();
		return id
			? this.search(id).candidate_ids.flatMap((key) => {
					const c = this.#candidates.get(key);
					return c ? [c] : [];
				})
			: [...this.#candidates.values()]
					.filter((c) => !c.saved && !c.account)
					.reverse();
	}
	/**
	 * The saved candidates. Looking also reads API data that is about to age out again (`#refreshStale`, an outbound call
	 * with the saved key); a read-only viewer on the remote address asks with `refresh: false` and starts no call.
	 */
	saved(refresh = true): DiscoveryCandidate[] {
		this.#tidy();
		if (refresh) this.#refreshStale();
		return [...this.#candidates.values()].filter((c) => c.saved).reverse();
	}
	start(body: Record<string, unknown>): DiscoverySearch {
		record(body, "search");
		const query = text(body.query, "query", 200).trim();
		if (!query) throw badParams("query is required");
		const platform = body.platform ?? "youtube";
		let period = body.period ?? "all";
		const limit = body.limit ?? 10;
		if (
			!["youtube", "instagram", "tiktok"].includes(String(platform)) ||
			!["all", "week", "month", "quarter", "year"].includes(String(period)) ||
			typeof limit !== "number" ||
			!Number.isInteger(limit) ||
			limit < 1 ||
			limit > 20
		)
			throw badParams("Invalid platform, period, or limit (1..20)");
		const p =
			body.provider === undefined
				? this.registry
						.list()
						.find((p) => p.platforms.includes(platform as DiscoveryPlatform))
				: this.registry.get(String(body.provider));
		if (!p?.platforms.includes(platform as DiscoveryPlatform))
			throw apiError(
				400,
				"discovery_unsupported",
				"Native search is unavailable for this platform; import a public video URL instead",
			);
		let country: string | undefined;
		if (p.id === TIKTOK_TRENDS_PROVIDER) {
			if (body.period === undefined) period = "week";
			const country_code =
				body.country_code === undefined
					? undefined
					: text(body.country_code, "country_code", 2);
			try {
				country = tiktokTrendRequest({
					platform: "tiktok",
					period: period as DiscoveryPeriod,
					query,
					limit,
					country_code,
				}).country;
			} catch (error) {
				throw badParams(
					error instanceof DiscoveryProviderError
						? error.message
						: "Invalid TikTok trends query",
				);
			}
		} else if (body.country_code !== undefined)
			throw badParams("country_code is for TikTok trends");
		const state = this.#state(p);
		if (state.state === "key_missing")
			throw apiError(
				503,
				"discovery_key_missing",
				`${p.name} needs ${p.keyName}; add it in 설정 > API 키 (or import a public video URL)`,
				{
					next: ["keys", "set", String(p.keyName)],
					details: { key_name: p.keyName ?? null },
				},
			);
		if (state.state === "unavailable")
			throw apiError(
				503,
				"discovery_unavailable",
				p.id === TIKTOK_TRENDS_PROVIDER
					? p.limitation
					: p.id === INSTAGRAM_HASHTAG_PROVIDER
						? "설정에서 Instagram 채널을 해시태그 검색 옵션으로 연결하세요. " +
							p.limitation
						: `${p.name} is not available; import a public video URL instead`,
			);
		const now = Date.now();
		const until = this.#coolingUntil(p.id);
		if (until)
			throw apiError(
				429,
				"discovery_quota",
				`${p.name} refused searches for now; try again in ${waitText(until - now)}`,
				{
					retryable: true,
					details: {
						retry_at: new Date(until).toISOString(),
						retry_after_s: Math.ceil((until - now) / 1000),
					},
				},
			);
		const gap = now - (this.#lastStart.get(p.id) ?? 0);
		if (p.minIntervalMs && gap < p.minIntervalMs)
			throw apiError(
				429,
				"discovery_rate_limited",
				`Wait ${waitText(p.minIntervalMs - gap)} before the next ${p.name} search`,
				{
					retryable: true,
					details: {
						retry_after_s: Math.ceil((p.minIntervalMs - gap) / 1000),
					},
				},
			);
		if (this.active >= 2)
			throw apiError(
				409,
				"discovery_busy",
				"Two searches are already running; cancel one first",
			);
		const s: DiscoverySearch = {
			id: crypto.randomUUID(),
			query,
			platform: platform as DiscoveryPlatform,
			period: period as DiscoveryPeriod,
			...truthy({ country_code: country }),
			provider: p.id,
			status: "running",
			candidate_ids: [],
			error: null,
			created_at: new Date().toISOString(),
			completed_at: null,
		};
		const controller = new AbortController();
		this.#controllers.set(s.id, controller);
		this.#searches.set(s.id, s);
		try {
			this.#persist();
		} catch (e) {
			this.#controllers.delete(s.id);
			this.#searches.delete(s.id);
			throw e;
		}
		this.#lastStart.set(p.id, now);
		void p
			.search(
				{
					query,
					platform: s.platform,
					period: s.period,
					limit,
					...truthy({ country_code: country }),
				},
				controller.signal,
			)
			.then((result) => {
				const rows = Array.isArray(result) ? result : result.candidates;
				if (!Array.isArray(result)) s.warnings = result.warnings;
				if (controller.signal.aborted) return;
				for (const row of rows.slice(0, limit)) {
					const c = this.#merge(row, p.id);
					if (!s.candidate_ids.includes(c.id)) s.candidate_ids.push(c.id);
				}
				s.status = "completed";
			})
			.catch((error) => {
				if (!controller.signal.aborted) {
					s.status = "failed";
					if (
						p.id === INSTAGRAM_HASHTAG_PROVIDER &&
						error instanceof DiscoveryProviderError &&
						error.code === "token_rejected"
					)
						this.#dropData(
							p.id,
							"Instagram 사용자 토큰이 거절되어 해시태그로 받은 데이터를 지웠습니다.",
						);
					s.error =
						error instanceof Error
							? error.message.slice(0, 2000)
							: "Search failed";
					this.#coolDown(p.id, error);
				}
			})
			.finally(() => {
				this.#controllers.delete(s.id);
				s.completed_at ??= new Date().toISOString();
				try {
					this.#persist();
				} catch (error) {
					s.status = "failed";
					s.error = withCause("Unable to save discovery results", error);
				}
			});
		return s;
	}
	cancel(id: string): DiscoverySearch {
		const s = this.search(id);
		const controller = this.#controllers.get(id);
		if (controller) {
			s.status = "canceled";
			s.completed_at = new Date().toISOString();
			controller.abort();
			this.#persist();
		}
		return s;
	}
	stop(): void {
		clearInterval(this.#sweep);
		this.follow.stop();
		this.fetcher.stop();
		this.datasets.stop();
		this.#refresh?.abort();
		for (const id of this.#controllers.keys()) this.cancel(id);
	}
	/** A refusal that names a retry time stops every search with that provider until then (daemon-wide). */
	#coolDown(provider: string, error: unknown) {
		if (
			error instanceof DiscoveryProviderError &&
			error.retry_at !== undefined &&
			error.retry_at > Date.now()
		)
			this.#cooldowns.set(
				provider,
				Math.max(error.retry_at, this.#cooldowns.get(provider) ?? 0),
			);
	}
	importMany(input: unknown): DiscoveryCandidate[] {
		if (!Array.isArray(input) || input.length < 1 || input.length > 100)
			throw badParams("candidates must contain 1..100 records");
		const before = structuredClone([...this.#candidates.entries()]);
		try {
			const pictures: PreparedThumbnail[] = [];
			const rows = input.map((item) => {
				if (!item || typeof item !== "object" || Array.isArray(item))
					throw badParams("Each candidate must be an object");
				return this.#import(item as Record<string, unknown>, pictures);
			});
			// every record is valid and every picture was read: only now does anything reach the disk
			this.#keepImported(rows, pictures);
			return rows;
		} catch (error) {
			this.#candidates.clear();
			for (const [id, candidate] of before) this.#candidates.set(id, candidate);
			throw error;
		}
	}
	/** Only a single explicit import may trigger a public metadata lookup. Await it before touching shared state. */
	async importOne(body: Record<string, unknown>): Promise<DiscoveryCandidate> {
		const { tiktok_oembed: enabled, ...input } = body;
		if (enabled === undefined || enabled === false) return this.import(input);
		if (enabled !== true || !discoveryIdOfUrl(input.url)?.startsWith("tiktok:"))
			throw badParams(
				"tiktok_oembed must be true for a single TikTok video URL",
			);
		let metadata: TikTokMetadata;
		try {
			metadata = await this.readTikTok(input.url);
		} catch (error) {
			if (error instanceof DiscoveryProviderError)
				throw apiError(
					error.code === "rate_limited" ? 429 : 502,
					error.code,
					error.message,
				);
			throw apiError(502, "unreachable", "TikTok metadata could not be read");
		}
		return this.import(input, metadata);
	}
	import(
		body: Record<string, unknown>,
		metadata?: TikTokMetadata,
	): DiscoveryCandidate {
		const pictures: PreparedThumbnail[] = [];
		const c = this.#import(body, pictures, metadata);
		this.#keepImported([c], pictures);
		return c;
	}
	#keepImported(
		rows: DiscoveryCandidate[],
		pictures: readonly PreparedThumbnail[],
	): void {
		for (const picture of pictures) this.thumbnails.write(picture);
		this.#importSearch(rows);
		this.#persist();
	}
	/**
	 * Checks one candidate record and puts it in the store's memory (nothing is written). A picture it names is read and
	 * checked and goes to `pictures`; the caller writes the pictures and the store once every record is in.
	 */
	#import(
		body: Record<string, unknown>,
		pictures: PreparedThumbnail[],
		metadata?: TikTokMetadata,
	): DiscoveryCandidate {
		record(body, "candidate");
		if (body.tiktok_oembed !== undefined)
			throw badParams("tiktok_oembed is available only for a single URL");
		let fresh: DiscoveryCandidate;
		try {
			fresh = importedCandidate(body.url);
		} catch (error) {
			throw badParams(String(error));
		}
		// a picture file (glossary 후보 썸네일): read and checked here, kept by the caller once the whole call is valid
		let picture: PreparedThumbnail | undefined;
		if (given(body.thumbnail)) {
			if (fresh.platform === "youtube")
				throw badParams(
					"thumbnail is for Instagram and TikTok links: a YouTube candidate shows the picture the YouTube link names, and the daemon keeps no YouTube picture",
				);
			picture = this.thumbnails.read(text(body.thumbnail, "thumbnail", 2000));
		}
		if (body.title !== undefined) fresh.title = text(body.title, "title", 1000);
		if (given(body.creator)) fresh.creator = text(body.creator, "creator", 300);
		if (given(body.duration_s))
			fresh.duration_s = nonnegative(body.duration_s, "duration_s");
		if (given(body.published_at))
			fresh.published_at = timestamp(body.published_at, "published_at");
		if (body.metrics !== undefined) {
			const m = record(body.metrics, "metrics");
			const observed = given(m.observed_at)
				? timestamp(m.observed_at, "metrics.observed_at")
				: null;
			for (const key of ["views", "likes", "comments", "outlier"] as const) {
				if (given(m[key])) {
					fresh.metrics[key] = nonnegative(m[key], key);
					if (!observed)
						throw badParams("Observed metrics require metrics.observed_at");
				}
			}
			fresh.metrics.observed_at = observed;
			if (fresh.metrics.outlier !== null) {
				fresh.metrics.outlier_definition = text(
					m.outlier_definition,
					"outlier_definition",
					1000,
				);
				if (!fresh.metrics.outlier_definition.trim())
					throw badParams("Outlier definition is required");
				const baseline = record(m.baseline, "metrics.baseline");
				const n = nonnegative(baseline.sample_size, "sample_size");
				const median = nonnegative(baseline.median_views, "median_views");
				if (!Number.isInteger(n) || n < 1 || median <= 0)
					throw badParams(
						"Outlier baseline requires positive sample size and median",
					);
				if (
					fresh.metrics.views === null ||
					Math.abs(fresh.metrics.outlier - fresh.metrics.views / median) >
						Math.max(0.01, fresh.metrics.outlier * 0.01)
				)
					throw badParams(
						"Outlier must equal views / baseline.median_views (1% rounding tolerance)",
					);
				fresh.metrics.baseline = {
					sample_size: n,
					median_views: median,
					observed_at: timestamp(baseline.observed_at, "baseline.observed_at"),
				};
			}
			if (
				Object.values(fresh.metrics).some((v) => typeof v === "number") &&
				body.evidence === undefined
			)
				throw badParams("Observed metrics require evidence");
		}
		if (body.evidence !== undefined) {
			const e = record(body.evidence, "evidence");
			fresh.evidence = {
				source: text(e.source, "evidence.source", 500),
				observed_at: timestamp(e.observed_at, "evidence.observed_at"),
				short_form: fresh.evidence.short_form,
				limitations: [
					"Externally supplied observation; Fishcut has not independently verified metrics.",
				],
			};
			if (!fresh.evidence.source.trim())
				throw badParams("Evidence source is required");
			if (e.limitations !== undefined) {
				if (!Array.isArray(e.limitations) || e.limitations.length > 20)
					throw badParams("limitations must contain at most 20 strings");
				fresh.evidence.limitations.push(
					...e.limitations.map((v) => text(v, "limitation", 1000)),
				);
			}
		}
		const existing = this.#candidates.get(fresh.id);
		const c = existing ? structuredClone(existing) : fresh;
		// API values stay where they are; what this import says about an API-filled field goes to the one external
		// observation (the newest import replaces it), shown with its label and never in place of API values
		const api = new Set(c.api_data?.fields ?? []);
		const outside = (): NonNullable<DiscoveryCandidate["external"]> => {
			c.external ??= { metrics: fresh.metrics, evidence: fresh.evidence };
			return c.external;
		};
		if (api.has("metrics")) {
			if (body.metrics !== undefined) outside().metrics = fresh.metrics;
			if (body.evidence !== undefined) outside().evidence = fresh.evidence;
		} else {
			if (body.metrics !== undefined) c.metrics = fresh.metrics;
			if (body.evidence !== undefined) c.evidence = fresh.evidence;
		}
		for (const f of [
			"title",
			"creator",
			"duration_s",
			"published_at",
		] as const) {
			if (body[f] === undefined) continue;
			if (api.has(f)) {
				const ext = outside();
				ext.details = { ...ext.details, [f]: fresh[f] };
			} else Object.assign(c, { [f]: fresh[f] });
		}
		this.#edit(c, body);
		if (metadata) addTikTokMetadata(c, metadata);
		if (picture) {
			c.thumbnail_file = picture.name;
			pictures.push(picture);
		}
		this.#candidates.set(c.id, c);
		return c;
	}
	save(id: string, body: Record<string, unknown>): DiscoveryCandidate {
		record(body, "save");
		const c = this.candidate(id);
		if (!c.saved && this.saved().length >= MAX_SAVED)
			throw apiError(
				409,
				"discovery_full",
				`At most ${MAX_SAVED} saved candidates are supported`,
			);
		this.#edit(c, body);
		if (!c.saved) c.saved_at = c.updated_at;
		c.saved = true;
		this.#persist();
		return c;
	}
	unsave(id: string, body: Record<string, unknown> = {}): DiscoveryCandidate {
		record(body, "unsave");
		const c = this.candidate(id);
		this.#edit(c, body);
		c.saved = false;
		delete c.saved_at;
		// a 스타일 붙임 belongs to a saved candidate: it is released with the save (glossary 스타일 붙임)
		delete c.styles;
		this.#persist();
		return c;
	}
	/** 스타일 붙임: attach a script style to a saved candidate (idempotent). */
	tag(id: string, body: Record<string, unknown>): DiscoveryCandidate {
		record(body, "tag");
		const style = this.#styleParam(body);
		const c = this.candidate(id);
		if (!c.saved)
			throw apiError(
				409,
				"not_saved",
				`candidate ${c.id} is not saved; save it first (discover save) so a style can be attached`,
				{ next: ["discover", "save", c.id] },
			);
		return this.#setStyles(c, [...new Set([...(c.styles ?? []), style])]);
	}
	/** Release a 스타일 붙임 (idempotent: a style that is not attached is not an error). */
	untag(id: string, body: Record<string, unknown>): DiscoveryCandidate {
		record(body, "untag");
		const c = this.candidate(id);
		const supplied = text(body.style, "style", 100);
		// An installed style may have disappeared since the candidate was tagged.
		const style = c.styles?.includes(supplied)
			? supplied
			: this.#styleParam(body);
		return this.#setStyles(
			c,
			(c.styles ?? []).filter((s) => s !== style),
		);
	}
	#setStyles(c: DiscoveryCandidate, styles: string[]): DiscoveryCandidate {
		if (styles.length > 0) c.styles = styles;
		else delete c.styles;
		c.updated_at = new Date().toISOString();
		this.#persist();
		return c;
	}
	#styleParam(body: Record<string, unknown>): string {
		const style = text(body.style, "style", 100);
		if (!STYLES.some((s) => s.id === style))
			throw apiError(
				400,
				"unknown_style",
				`script style "${style}" does not exist (known: ${STYLES.map((s) => s.id).join(", ")})`,
				{ next: ["templates", "list"] },
			);
		return style;
	}
	/**
	 * Remember that `candidateId`'s video is the reference asset `assetId` of the project at `projectDir` (받은 자리).
	 * A candidate this store does not hold is not an error: nothing is recorded and false comes back.
	 */
	linkDownload(
		candidateId: string,
		download: { project_dir: string; asset_id: string },
	): boolean {
		const c = this.#candidates.get(candidateId);
		if (!c) return false;
		this.#addDownload(c, download);
		this.#persist();
		return true;
	}
	#addDownload(
		c: DiscoveryCandidate,
		download: { project_dir: string; asset_id: string },
	): void {
		const rest = (c.downloads ?? []).filter(
			(d) =>
				d.project_dir !== download.project_dir ||
				d.asset_id !== download.asset_id,
		);
		c.downloads = [
			...rest,
			{ ...download, linked_at: new Date().toISOString() },
		].slice(-DISCOVERY_MAX_DOWNLOADS);
	}
	/**
	 * Link the reference assets of one project whose `source_url` is a stored candidate's video (the same platform and
	 * video id): the way to record 받은 자리 for references downloaded before they were recorded. Reads the document
	 * it is given and changes nothing else.
	 */
	linkProject(projectDir: string, doc: VideoDocument): LinkReport {
		const report: LinkReport = { linked: [], skipped: [] };
		for (const asset of referenceAssets(doc)) {
			const url = asset.props.source_url;
			if (typeof url !== "string") {
				report.skipped.push({ asset_id: asset.id, reason: "no_source_url" });
				continue;
			}
			const id = discoveryIdOfUrl(url);
			if (!id) {
				report.skipped.push({ asset_id: asset.id, reason: "not_a_video_link" });
				continue;
			}
			const c = this.#candidates.get(id);
			if (!c) {
				report.skipped.push({ asset_id: asset.id, reason: "no_candidate" });
				continue;
			}
			this.#addDownload(c, { project_dir: projectDir, asset_id: asset.id });
			report.linked.push({ candidate_id: id, asset_id: asset.id });
		}
		if (report.linked.length > 0) this.#persist();
		return report;
	}
	/**
	 * The saved candidates a script style is attached to, in the order they were stored. Reads only what is stored: it
	 * never asks a provider (the saved list refreshes API data over the network; creating a project must not).
	 */
	styleCandidates(style: string): DiscoveryCandidate[] {
		this.#tidy();
		return [...this.#candidates.values()].filter(
			(c) => c.saved && c.styles?.includes(style),
		);
	}
	#importSearch(rows: DiscoveryCandidate[]) {
		const now = new Date().toISOString();
		const first = rows[0];
		if (!first) return;
		const s: DiscoverySearch = {
			id: crypto.randomUUID(),
			query: "외부 후보 가져오기",
			platform: first.platform,
			period: "all",
			provider: DISCOVERY_IMPORT_PROVIDER,
			status: "completed",
			candidate_ids: [...new Set(rows.map((c) => c.id))],
			error: null,
			created_at: now,
			completed_at: now,
		};
		this.#searches.set(s.id, s);
	}
	#edit(c: DiscoveryCandidate, body: Record<string, unknown>) {
		const words = (key: "user_notes" | "interpretation") =>
			body[key] === undefined ? c[key] : text(body[key], key, 10000);
		Object.assign(c, {
			user_notes: words("user_notes"),
			interpretation: words("interpretation"),
			updated_at: new Date().toISOString(),
		});
	}
	/**
	 * A native search or refresh found a candidate again. The provider's newer observation and fields are the
	 * candidate's; an observation and descriptive fields another source supplied (an agent import, a person's research)
	 * move to `external` and are never overwritten or mixed with API values (YouTube Developer Policies III.C.5).
	 * Notes, interpretation and the saved state always stay.
	 */
	#merge(fresh: DiscoveryCandidate, provider: string): DiscoveryCandidate {
		const old = this.#candidates.get(fresh.id);
		// The trend list only proves a link. Never replace a separately observed video or its provenance.
		if (old && provider === TIKTOK_TRENDS_PROVIDER) return old;
		if (!old) {
			this.#candidates.set(fresh.id, fresh);
			return fresh;
		}
		// Two Meta sources can find the same reel. Keep the richer account observation.
		// Never move expiring platform data into a permanent external observation.
		if (
			provider === INSTAGRAM_HASHTAG_PROVIDER &&
			old.api_data?.provider === INSTAGRAM_FOLLOW_PROVIDER
		)
			return old;
		const fromHashtag =
			provider === INSTAGRAM_FOLLOW_PROVIDER &&
			old.api_data?.provider === INSTAGRAM_HASHTAG_PROVIDER;
		const merged: DiscoveryCandidate = {
			...fresh,
			user_notes: old.user_notes,
			interpretation: old.interpretation,
			saved: old.saved,
			created_at: old.created_at,
		};
		// the tag says how a candidate came to be (a followed account's read made it): whoever finds it again never
		// adds one (a search or an import that met a followed account's video) nor takes it away
		if (!old.account) delete merged.account;
		// the picture of an imported candidate is not the provider's to take away
		const { account, external, styles, downloads, thumbnail_file, saved_at } =
			old;
		Object.assign(
			merged,
			truthy({
				account,
				external,
				styles,
				downloads,
				thumbnail_file,
				saved_at,
			}),
		);
		// an observation with nothing in it: a link that was only imported, or API data that aged out (its cleared
		// marker) - the newest observation of any source replaces it
		const bareLink =
			(old.evidence.source === DISCOVERY_IMPORT_PROVIDER ||
				old.evidence.source.endsWith(":cleared")) &&
			old.metrics.observed_at === null &&
			old.metrics.outlier === null;
		if (!fromHashtag && !observedBy(old.evidence.source, provider)) {
			// fields the other source supplied (not ones this provider filled earlier)
			const owned = new Set(
				old.api_data?.provider === provider ? old.api_data.fields : [],
			);
			const details: NonNullable<DiscoveryObservation["details"]> = {};
			for (const f of DISCOVERY_DETAIL_FIELDS) {
				const supplied =
					f === "title" ? old.title !== old.url : old[f] !== null;
				if (supplied && !owned.has(f)) Object.assign(details, { [f]: old[f] });
			}
			const hasDetails = Object.keys(details).length > 0;
			if (fresh.api_data) {
				// the search result shows the API values; the other source's observation and fields stay apart
				if (!bareLink || hasDetails)
					merged.external = {
						metrics: old.metrics,
						evidence: old.evidence,
						...(hasDetails ? { details } : {}),
					};
			} else {
				// neither is API data: the other source's observation and fields simply stay
				if (!bareLink) {
					merged.metrics = old.metrics;
					merged.evidence = old.evidence;
				}
				Object.assign(merged, details);
				// the old fields may be API data (a feed read meets a candidate the Data API filled): the marker that
				// starts their 30-day clock stays with them, or they would never be cleared
				if (old.api_data) merged.api_data = old.api_data;
			}
		}
		this.#candidates.set(merged.id, merged);
		return merged;
	}
	/**
	 * A saved video the API no longer returns (deleted, private or unavailable): its API data and its link go, the
	 * person's notes and interpretation stay under a new id (decided 2026-11-15).
	 */
	#forget(c: DiscoveryCandidate) {
		clearApiData(c, API_DATA_GONE);
		this.#candidates.delete(c.id);
		for (const s of this.#searches.values())
			s.candidate_ids = s.candidate_ids.filter((id) => id !== c.id);
		const gone = `removed-${crypto.randomUUID()}`;
		c.id = `${c.platform}:${gone}`;
		c.source_id = gone;
		c.url = "";
		c.title = VIDEO_GONE;
		c.thumbnail_url = null;
		delete c.thumbnail_file;
		c.updated_at = new Date().toISOString();
		this.#candidates.set(c.id, c);
	}
	/** Reads saved candidates' API data again before it ages out (on view; one batch at a time, failures wait). */
	#refreshStale() {
		const now = Date.now();
		if (this.#refresh || now - this.#refreshTried < REFRESH_RETRY_MS) return;
		const due = new Map<DiscoveryProvider, DiscoveryCandidate[]>();
		for (const c of this.#candidates.values()) {
			if (!c.saved || !c.api_data) continue;
			if (now - Date.parse(c.api_data.fetched_at) < API_REFRESH_MS) continue;
			const p = this.registry.get(c.api_data.provider);
			if (!p?.refresh || this.#state(p).state !== "ready") continue;
			due.set(p, [...(due.get(p) ?? []), c]);
		}
		const [first] = due;
		if (!first) return;
		const [p, rows] = first;
		const refresh = p.refresh;
		if (!refresh) return;
		this.#refreshTried = now;
		const controller = new AbortController();
		this.#refresh = controller;
		void refresh
			.call(
				p,
				rows.map((c) => c.source_id),
				controller.signal,
			)
			.then((found) => {
				if (controller.signal.aborted) return;
				for (const c of rows) {
					const fresh = found.find((f) => f.id === c.id);
					const current = this.#candidates.get(c.id);
					if (!current) continue;
					if (fresh) this.#merge(fresh, p.id);
					else if (current.api_data?.provider === p.id) this.#forget(current);
				}
			})
			.catch((error) => this.#coolDown(p.id, error))
			.finally(() => {
				this.#refresh = undefined;
				try {
					this.#persist();
				} catch (error) {
					// the next write saves it
					console.error(
						"the discovery store could not be saved",
						safeDiagnostic(error),
					);
				}
			});
	}
	/**
	 * A store moved aside as corrupt may hold YouTube API data that cannot be told apart, so the copy is kept for
	 * manual recovery only as long as API data may be stored (30 days from the move, the time in its name), then deleted.
	 */
	#dropOldCorrupt() {
		const dir = dirname(this.#file);
		const prefix = `${basename(this.#file)}.corrupt-`;
		let names: string[];
		try {
			names = readdirSync(dir).filter((n) => n.startsWith(prefix));
		} catch {
			return;
		}
		for (const name of names) {
			const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(
				name.slice(prefix.length),
			);
			const at = m
				? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`)
				: NaN;
			if (Number.isFinite(at) && Date.now() - at >= API_DATA_MS)
				rmSync(join(dir, name), { force: true });
		}
	}
	/**
	 * An account is no longer followed: the candidates its reads made go, unless a person kept them (saved, or wrote
	 * notes); those only lose the tag. Candidates that were already there before the account was followed never had it.
	 */
	#release(account: string) {
		for (const c of [...this.#candidates.values()]) {
			if (c.account !== account) continue;
			if (c.saved || c.user_notes || c.interpretation) delete c.account;
			else this.#candidates.delete(c.id);
		}
	}
	/** Clears the API data of every candidate one provider filled (the link, notes and saved state stay). */
	#dropData(provider: string, reason: string): number {
		let n = 0;
		for (const c of this.#candidates.values())
			if (
				c.api_data?.provider === provider ||
				(provider === INSTAGRAM_FOLLOW_PROVIDER &&
					c.api_data?.provider === INSTAGRAM_HASHTAG_PROVIDER)
			) {
				clearApiData(c, reason);
				n++;
			}
		return n;
	}
	/**
	 * Business Discovery data is Meta Platform Data (Platform Terms 3.d: delete it when the service that obtained it ends):
	 * once no Instagram channel is connected, what it filled is cleared. Checked on every read (the keychain look is
	 * cached for a few seconds in the followed accounts).
	 */
	#sweepDisconnected(): boolean {
		// nothing from Meta is held (most people never follow an Instagram account): no look at the keychain at all
		if (!this.#instagramGone()) return false;
		return this.#dropData(INSTAGRAM_FOLLOW_PROVIDER, DISCONNECTED) > 0;
	}
	/** Data from Instagram is held and no Instagram channel is connected any more. */
	#instagramGone(): boolean {
		return (
			[...this.#candidates.values()].some(isInstagramData) &&
			this.follow.instagramConnected() === false
		);
	}
	/** Prune on read; API data that aged out is cleared and written at once, not left on disk until the next save. */
	#tidy() {
		const cleared = this.#sweepDisconnected();
		if (this.#prune() || cleared) this.#persist();
	}
	/**
	 * Returns true when API data was cleared or a candidate or search expired (the caller writes the file, and with it the
	 * picture files of the candidates that went are deleted).
	 */
	#prune(): boolean {
		const now = Date.now();
		let cleared = false;
		for (const c of this.#candidates.values())
			if (c.api_data && aged(c, now)) {
				clearApiData(c, apiDataDeleted(c.api_data.provider));
				cleared = true;
			}
		for (const [id, at] of this.#cooldowns)
			if (at <= now) this.#cooldowns.delete(id);
		const gone = expired(
			this.#candidates.values(),
			[...this.#searches.values()],
			(account) => this.follow.has(account),
			now,
		);
		for (const id of gone.candidates) this.#candidates.delete(id);
		for (const id of gone.searches) this.#searches.delete(id);
		return cleared || gone.candidates.size > 0 || gone.searches.size > 0;
	}
	/**
	 * The candidates and searches as `#tidy` would leave them, for a read that must change nothing (둘러보기, #2837):
	 * nothing is written or dropped and no provider is asked. API data due to be deleted is cleared on copies.
	 */
	snapshot(): {
		candidates: DiscoveryCandidate[];
		searches: DiscoverySearch[];
	} {
		const now = Date.now();
		const disconnected = this.#instagramGone();
		const candidates = [...this.#candidates.values()].map((c) => {
			const reason =
				disconnected && isInstagramData(c)
					? DISCONNECTED
					: c.api_data && aged(c, now)
						? apiDataDeleted(c.api_data.provider)
						: undefined;
			if (reason === undefined) return c;
			const copy = structuredClone(c);
			clearApiData(copy, reason);
			return copy;
		});
		const searches = [...this.#searches.values()];
		const gone = expired(
			candidates,
			searches,
			(account) => this.follow.has(account),
			now,
		);
		return {
			candidates: candidates.filter((c) => !gone.candidates.has(c.id)),
			searches: searches.filter((s) => !gone.searches.has(s.id)),
		};
	}
	/** 적어 둔 말 (#2837). */
	words(): string[] {
		return [...this.#words];
	}
	addWord(text: unknown): string[] {
		return this.#keepWords(withWord(this.#words, text));
	}
	removeWord(text: string): string[] {
		return this.#keepWords(withoutWord(this.#words, text));
	}
	#keepWords(words: string[]): string[] {
		if (words.length !== this.#words.length) {
			this.#words = words;
			this.#persist();
		}
		return this.words();
	}
	/** Deletes the picture files no candidate names (glossary 후보 썸네일: a picture lives and goes with its candidate). */
	#sweepThumbnails() {
		this.thumbnails.sweep(
			new Set(
				[...this.#candidates.values()].flatMap((c) =>
					c.thumbnail_file ? [c.thumbnail_file] : [],
				),
			),
		);
	}
	#persist() {
		this.#prune();
		this.#writeStore();
		this.#sweepThumbnails();
	}
	#writeStore() {
		atomicWriteFile(
			this.#file,
			JSON.stringify({
				version: 1,
				candidates: [...this.#candidates.values()],
				searches: [...this.#searches.values()],
				cooldowns: Object.fromEntries(
					[...this.#cooldowns].map(([id, at]) => [
						id,
						new Date(at).toISOString(),
					]),
				),
				accounts: this.follow.rows(),
				...(this.#words.length > 0 ? { words: this.#words } : {}),
			}),
			0o600,
		);
	}
}
