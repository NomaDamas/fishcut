/** Project-independent reference candidates. Observations are separate from editable interpretation. */
export type DiscoveryPlatform = "youtube" | "instagram" | "tiktok";
/** How long ago a searched post may have been published; a quarter is 90 days. */
export type DiscoveryPeriod = "all" | "week" | "month" | "quarter" | "year";
/** Unlike Business Discovery, this is a search for a single hashtag on an explicit request only. */
export const INSTAGRAM_HASHTAG_PROVIDER = "instagram-hashtag";
export const INSTAGRAM_HASHTAG_RECENT_SOURCE = `${INSTAGRAM_HASHTAG_PROVIDER}:recent_media`;
export const INSTAGRAM_HASHTAG_QUOTA = 30;
export const INSTAGRAM_HASHTAG_WINDOW_DAYS = 7;
export const TIKTOK_TRENDS_PROVIDER = "tiktok-trends";
export const TIKTOK_TRENDS_DEFAULT_COUNTRY = "US";
export interface DiscoveryCandidate {
	id: string;
	platform: DiscoveryPlatform;
	source_id: string;
	url: string;
	title: string;
	creator: string | null;
	/** The creator's own page, when the API gave the channel's id (YouTube); 팔로우 takes it (follow.ts `candidateAccount`). */
	channel_url?: string | null;
	duration_s: number | null;
	published_at: string | null;
	thumbnail_url: string | null;
	/**
	 * A picture file the daemon holds for this candidate (glossary 후보 썸네일): the image a person or agent gave
	 * `discover import` (Instagram and TikTok links, whose own picture servers are outside the app's image policy). The
	 * name of a file in `<data>/discovery-thumbnails/`, chosen by the daemon from the picture's bytes
	 * (`DISCOVERY_THUMBNAIL_FILE`); the API never shows it, the candidate's `preview` does. It lives and goes with the
	 * candidate. Not API data, so the 30-day rule does not touch it.
	 */
	thumbnail_file?: string;
	metrics: {
		views: number | null;
		likes: number | null;
		comments: number | null;
		outlier: number | null;
		outlier_definition: string | null;
		baseline?: {
			sample_size: number;
			median_views: number;
			observed_at: string;
		};
		observed_at: string | null;
	};
	evidence: {
		source: string;
		observed_at: string;
		short_form: "confirmed" | "unknown";
		limitations: string[];
	};
	/**
	 * An observation from a source other than the API that filled `metrics` (an agent's import, a person's research),
	 * kept apart so screens never mix it with API numbers (YouTube Developer Policies III.C.5, III.E.4.h). Present only
	 * when the candidate also holds API metrics.
	 */
	external?: DiscoveryObservation;
	/**
	 * Fields that hold data from a terms-bound API (YouTube API Services: stored API data must be refreshed or deleted
	 * within 30 days) and when it was read. Absent for links and observations that came from elsewhere.
	 */
	api_data?: {
		provider: string;
		fetched_at: string;
		fields: DiscoveryApiField[];
	};
	/**
	 * The followed account (`FollowedAccount.id`, follow.ts) whose read supplied this candidate. Such candidates leave the
	 * temporary pool's 7-day/200 limit (a per-account limit applies) and go away with the account unless saved.
	 */
	account?: string;
	interpretation: string;
	user_notes: string;
	saved: boolean;
	/**
	 * When the candidate last went from not saved to saved (담은 때 of the 레퍼런스 보관함, #2827). Absent on one that is
	 * not saved and on one saved before this was written down.
	 */
	saved_at?: string;
	/**
	 * Script style ids the person attached to this saved candidate (glossary 스타일 붙임). Starting a project with one of
	 * them puts the candidate's downloaded reference into the new project (스타일 레퍼런스 넣기). Kept only in this
	 * machine's discovery store; a saved candidate only.
	 */
	styles?: string[];
	/** Where this candidate's video was downloaded as a reference asset (glossary 받은 자리), newest last. */
	downloads?: DiscoveryDownload[];
	created_at: string;
	updated_at: string;
}
/** A reference asset that holds this candidate's downloaded video: its project folder and asset id. */
export interface DiscoveryDownload {
	/** Absolute project folder the reference was downloaded into. */
	project_dir: string;
	asset_id: string;
	linked_at: string;
}
/** At most this many downloads are remembered per candidate; the newest stay. */
export const DISCOVERY_MAX_DOWNLOADS = 10;
/**
 * What a candidate card shows when `thumbnail_url` is empty (glossary 후보 썸네일), worked out on every read and never
 * stored. `image`: the picture the daemon holds for the candidate. `video`: the first frame of the downloaded reference
 * (받은 자리), drawn by the browser from the project's own media. `url` is on the page's own origin.
 */
export interface DiscoveryPreview {
	kind: "image" | "video";
	url: string;
}
/** A candidate as the API answers: the stored record without the picture file name, with its `preview` when it has one. */
export type DiscoveryCandidateView = Omit<
	DiscoveryCandidate,
	"thumbnail_file"
> & {
	preview?: DiscoveryPreview;
};
/** The `provider` of the search record a link import leaves (one record per import call). */
export const DISCOVERY_IMPORT_PROVIDER = "external-import";
/** One observation: the numbers and where/when they were seen. */
export interface DiscoveryObservation {
	metrics: DiscoveryCandidate["metrics"];
	evidence: DiscoveryCandidate["evidence"];
	/** Descriptive fields that source gave (a title, a channel), shown only with its label, never in place of API values. */
	details?: Partial<
		Pick<
			DiscoveryCandidate,
			"title" | "creator" | "duration_s" | "published_at" | "thumbnail_url"
		>
	>;
}
/** Detail fields of a candidate that an external observation may also hold. */
export const DISCOVERY_DETAIL_FIELDS = [
	"title",
	"creator",
	"duration_s",
	"published_at",
	"thumbnail_url",
] as const;
/** Does this evidence come from that provider (a search, a refresh, or its cleared marker)? */
export function observedBy(source: string, provider: string): boolean {
	return source === provider || source.startsWith(`${provider}:`);
}
/** Candidate fields an API provider may fill; the 30-day cleanup clears exactly these. */
export const DISCOVERY_API_FIELDS = [
	"title",
	"creator",
	"channel_url",
	"duration_s",
	"published_at",
	"thumbnail_url",
	"metrics",
] as const;
export type DiscoveryApiField = (typeof DISCOVERY_API_FIELDS)[number];
/** Days a stored API observation may live before it is refreshed or deleted (YouTube Developer Policies III.E.4). */
export const DISCOVERY_API_DATA_DAYS = 30;
/** Days a search and a candidate nobody saved are kept. An account the person follows keeps its latest ones instead. */
export const DISCOVERY_UNSAVED_DAYS = 7;
/** A candidate's metrics: the given values, every other number null. */
export function candidateMetrics(
	given: Partial<DiscoveryCandidate["metrics"]> = {},
): DiscoveryCandidate["metrics"] {
	return {
		views: null,
		likes: null,
		comments: null,
		outlier: null,
		outlier_definition: null,
		observed_at: null,
		...given,
	};
}
/** Clears the API-sourced fields of a candidate in place (the link, notes and saved state stay). */
export function clearApiData(c: DiscoveryCandidate, reason: string): void {
	const fields = c.api_data?.fields ?? [];
	for (const field of fields) {
		if (field === "title") c.title = c.url;
		else if (field === "metrics") c.metrics = candidateMetrics();
		else c[field] = null;
	}
	if (fields.includes("metrics") && c.api_data)
		c.evidence = {
			source: `${c.api_data.provider}:cleared`,
			observed_at: c.evidence.observed_at,
			short_form: c.evidence.short_form,
			limitations: [reason],
		};
	// with no API data left, the external observation is the candidate's only one: it moves back into the main fields
	// (one observation, the newest import replaces it; a later search moves it aside again)
	const external = c.external;
	if (external && fields.includes("metrics")) {
		c.metrics = external.metrics;
		c.evidence = {
			...external.evidence,
			limitations: [...external.evidence.limitations, reason],
		};
	}
	if (external) {
		const d = external.details ?? {};
		for (const f of DISCOVERY_DETAIL_FIELDS)
			if (d[f] !== undefined && fields.includes(f))
				Object.assign(c, { [f]: d[f] });
		delete c.external;
	}
	delete c.api_data;
}
/**
 * A provider refusal the daemon acts on. `retry_at` (epoch ms) starts a daemon-wide cooldown for that provider: the
 * daemon refuses new searches with this provider until then.
 */
export class DiscoveryProviderError extends Error {
	constructor(
		readonly code:
			| "quota_exceeded"
			| "rate_limited"
			| "key_missing"
			| "key_rejected"
			| "token_rejected"
			| "unreachable"
			| "bad_response",
		message: string,
		readonly retry_at?: number,
	) {
		super(message);
	}
}
export interface DiscoverySearch {
	/** TikTok trends use a country and the period they were popular. */
	country_code?: string;
	id: string;
	query: string;
	platform: DiscoveryPlatform;
	period: DiscoveryPeriod;
	provider: string;
	status: "running" | "completed" | "failed" | "canceled";
	candidate_ids: string[];
	error: string | null;
	warnings?: string[];
	created_at: string;
	completed_at: string | null;
}
export interface DiscoveryRequest {
	country_code?: string;
	query: string;
	platform: DiscoveryPlatform;
	period: DiscoveryPeriod;
	limit: number;
}
export interface DiscoveryProvider {
	readonly id: string;
	readonly name: string;
	readonly platforms: readonly DiscoveryPlatform[];
	/** False when the provider cannot search now (for a key provider: the key is not saved). */
	available(): boolean;
	/** The API key this provider needs (a name in providers/api-keys.json); the screen links to that key's setting. */
	readonly keyName?: string;
	/** Shortest gap between two searches with this provider, daemon-wide (quota protection). */
	readonly minIntervalMs?: number;
	readonly limitation: string;
	search(
		request: DiscoveryRequest,
		signal: AbortSignal,
	): Promise<
		| DiscoveryCandidate[]
		| { candidates: DiscoveryCandidate[]; warnings: string[] }
	>;
	/**
	 * Reads the current data of stored candidates again (by `source_id`). Returns the candidates it still finds; an
	 * id it does not return is gone (deleted or private) and its API data is cleared.
	 */
	refresh?(
		sourceIds: readonly string[],
		signal: AbortSignal,
	): Promise<DiscoveryCandidate[]>;
}
export class DiscoveryRegistry {
	readonly #providers = new Map<string, DiscoveryProvider>();
	register(provider: DiscoveryProvider): this {
		if (this.#providers.has(provider.id))
			throw new Error(`Duplicate discovery provider: ${provider.id}`);
		this.#providers.set(provider.id, provider);
		return this;
	}
	get(id: string): DiscoveryProvider | undefined {
		return this.#providers.get(id);
	}
	list(): DiscoveryProvider[] {
		return [...this.#providers.values()];
	}
}
const MAX_VIDEO_URL_LENGTH = 2000;

function canonicalVideoUrl(url: string): string {
	if (url.length > MAX_VIDEO_URL_LENGTH)
		throw new Error("The canonical video URL is too long");
	return url;
}

/** The hosts whose video pages `normalizeDiscoveryUrl` reads. */
const PLATFORM_HOSTS: ReadonlyMap<string, DiscoveryPlatform> = new Map([
	["youtube.com", "youtube"],
	["www.youtube.com", "youtube"],
	["m.youtube.com", "youtube"],
	["youtu.be", "youtube"],
	["www.youtu.be", "youtube"],
	["instagram.com", "instagram"],
	["www.instagram.com", "instagram"],
	["tiktok.com", "tiktok"],
	["www.tiktok.com", "tiktok"],
	["m.tiktok.com", "tiktok"],
]);

/** The platform whose pages live on this host, or undefined for a host discovery does not know. */
export function discoveryPlatformOfHost(
	hostname: string,
): DiscoveryPlatform | undefined {
	return PLATFORM_HOSTS.get(hostname.toLowerCase());
}

/**
 * A platform's short share link (`vm.tiktok.com`, `tiktok.com/t/`, `instagram.com/share/`): its path stands for one
 * share, not for a video, and can tell who shared it. `normalizeDiscoveryUrl` refuses these; code that keeps a link
 * discovery does not read asks this too, and keeps none of it. Never throws.
 */
export function isShareLink(input: unknown): boolean {
	if (typeof input !== "string") return false;
	try {
		const u = new URL(input);
		const h = u.hostname.toLowerCase();
		return (
			h === "vm.tiktok.com" ||
			h === "vt.tiktok.com" ||
			(/(^|\.)tiktok\.com$/.test(h) && u.pathname.startsWith("/t/")) ||
			(/(^|\.)instagram\.com$/.test(h) && /^\/(share|s)\//.test(u.pathname))
		);
	} catch {
		return false;
	}
}

/**
 * The post an Instagram path names, or undefined: `/p/`, `/reel/`, `/reels/` and `/tv/` share one code, with or without
 * the account before it. It only tells which post an address means; `normalizeDiscoveryUrl` says what can be a candidate.
 */
export function instagramPostOfPath(
	path: string,
): { code: string; reel: boolean } | undefined {
	const match = /^(?:\/[\w.]+)?\/(p|reel|reels|tv)\/([\w-]+)\/*$/.exec(path);
	const [, kind, code] = match ?? [];
	return code ? { code, reel: kind === "reel" || kind === "reels" } : undefined;
}

/** Allowlisted public video-page identities only; never follows redirects or accepts credentials. */
export function normalizeDiscoveryUrl(input: unknown): {
	platform: DiscoveryPlatform;
	source_id: string;
	url: string;
	short_form: "confirmed" | "unknown";
} {
	if (
		typeof input !== "string" ||
		input.length > MAX_VIDEO_URL_LENGTH ||
		/\s/.test(input)
	)
		throw new Error("A public video URL is required");
	let u: URL;
	try {
		u = new URL(input);
	} catch {
		throw new Error("Invalid video URL");
	}
	if (
		!["https:", "http:"].includes(u.protocol) ||
		u.username ||
		u.password ||
		u.port
	)
		throw new Error(
			"Only public http(s) video URLs without credentials or ports are supported",
		);
	const h = u.hostname.toLowerCase();
	const platform = discoveryPlatformOfHost(h);
	if (platform === "youtube") {
		const short = /^\/shorts\/([\w-]{11})\/?$/.exec(u.pathname);
		const id =
			short?.[1] ??
			(h.endsWith("youtu.be")
				? /^\/([\w-]{11})\/?$/.exec(u.pathname)?.[1]
				: u.pathname === "/watch"
					? u.searchParams.get("v")
					: null);
		if (id && /^[\w-]{11}$/.test(id))
			return {
				platform: "youtube",
				source_id: id,
				url: `https://www.youtube.com/${short ? "shorts/" : "watch?v="}${id}`,
				short_form: short ? "confirmed" : "unknown",
			};
	}
	if (platform === "instagram" && !isShareLink(input)) {
		// a reel only, with or without its account before it: `/p/` and `/tv/` may be a photo
		const post = instagramPostOfPath(u.pathname);
		if (post?.reel)
			return {
				platform: "instagram",
				source_id: post.code,
				url: canonicalVideoUrl(`https://www.instagram.com/reel/${post.code}/`),
				short_form: "confirmed",
			};
	}
	if (platform === "tiktok") {
		const m = /^\/@([\w.-]+)\/video\/(\d+)\/?$/.exec(u.pathname);
		if (m?.[2])
			return {
				platform: "tiktok",
				source_id: m[2],
				url: canonicalVideoUrl(`https://www.tiktok.com/@${m[1]}/video/${m[2]}`),
				short_form: "confirmed",
			};
	}
	throw new Error(
		"Use a YouTube video/Shorts, Instagram reel, or TikTok video URL; shortened redirect links are unsupported",
	);
}
/** The candidate id (`<platform>:<source id>`) of a public video URL, or undefined when it is not one. Never throws. */
export function discoveryIdOfUrl(input: unknown): string | undefined {
	try {
		const n = normalizeDiscoveryUrl(input);
		return `${n.platform}:${n.source_id}`;
	} catch {
		return undefined;
	}
}
export function importedCandidate(
	url: unknown,
	now = new Date().toISOString(),
): DiscoveryCandidate {
	const n = normalizeDiscoveryUrl(url);
	return {
		...n,
		id: `${n.platform}:${n.source_id}`,
		title: n.url,
		creator: null,
		duration_s: null,
		published_at: null,
		thumbnail_url: null,
		metrics: candidateMetrics(),
		evidence: {
			source: DISCOVERY_IMPORT_PROVIDER,
			observed_at: now,
			short_form: n.short_form,
			limitations: [
				"URL supplied externally; existence and metrics have not been verified.",
			],
		},
		interpretation: "",
		user_notes: "",
		saved: false,
		created_at: now,
		updated_at: now,
	};
}

/** Exact image origins shared by metadata sanitization and the app CSP. */
export const DISCOVERY_THUMBNAIL_ORIGINS = ["https://i.ytimg.com"] as const;
export function sanitizeDiscoveryThumbnail(value: unknown): string | null {
	if (typeof value !== "string" || value.length > 2000) return null;
	try {
		const url = new URL(value);
		if (
			url.username ||
			url.password ||
			url.port ||
			!DISCOVERY_THUMBNAIL_ORIGINS.some((origin) => url.origin === origin)
		)
			return null;
		return url.href;
	} catch {
		return null;
	}
}

/** The picture types a candidate's own picture may be, by the file extension the daemon stores them with. */
export const DISCOVERY_THUMBNAIL_TYPES = {
	png: "image/png",
	jpg: "image/jpeg",
	webp: "image/webp",
} as const;
export type DiscoveryThumbnailExtension =
	keyof typeof DISCOVERY_THUMBNAIL_TYPES;
/** The largest picture file a candidate keeps. */
export const DISCOVERY_THUMBNAIL_MAX_BYTES = 5 * 1024 * 1024;
/** A stored picture file name: 32 hex characters of the bytes' SHA-256 and the extension. Nothing else is a name. */
export const DISCOVERY_THUMBNAIL_FILE = /^[0-9a-f]{32}\.(?:png|jpg|webp)$/;
/** What the bytes are, by their first bytes (never by a file name): PNG, JPEG or WebP, otherwise null. */
export function sniffDiscoveryThumbnail(
	bytes: Uint8Array,
): DiscoveryThumbnailExtension | null {
	const at = (offset: number, text: string) =>
		[...text].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
	if (
		bytes.length >= 8 &&
		[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
			(b, i) => bytes[i] === b,
		)
	)
		return "png";
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
	if (bytes.length >= 12 && at(0, "RIFF") && at(8, "WEBP")) return "webp";
	return null;
}
