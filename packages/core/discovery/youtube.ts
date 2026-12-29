// YouTube Data API v3 search with the person's own API key (YOUTUBE_DATA_API_KEY, 2026-11-15 user decision "공식 API,
// 사용자 키"). One search = search.list (one daily search) + one batched videos.list (1 unit) for statistics and
// duration. The key goes only into the request's `key` parameter; no message, error or result carries it or the
// request address. Quota refusals become a DiscoveryProviderError with `retry_at` so the daemon stops every search
// with this provider until then. yt-dlp is not used here: it only downloads one link the person chose (#904).

import { withCause } from "../protocol/failure.ts";
import { apiBaseEnv, FAKE_ONLY_ENV, isLocalAddress } from "../providers/api.ts";
import {
	createKeyReader,
	type KeyReader,
	keySource,
	scrubSecrets,
} from "../providers/keys.ts";
import { cleanText } from "../providers/reference/download.ts";
import { profileUrl, YOUTUBE_CHANNEL_ID, YOUTUBE_HANDLE } from "./follow.ts";
import {
	candidateMetrics,
	type DiscoveryCandidate,
	type DiscoveryProvider,
	DiscoveryProviderError,
	type DiscoveryRequest,
	importedCandidate,
	sanitizeDiscoveryThumbnail,
} from "./index.ts";
import { iso, type Json, obj, readBody } from "./wire.ts";

export const YOUTUBE_DATA_KEY = "YOUTUBE_DATA_API_KEY";
export const YOUTUBE_DATA_PROVIDER = "youtube-data-api";
const DEFAULT_BASE = "https://www.googleapis.com/youtube/v3";
const RESPONSE_LIMIT = 2 * 1024 * 1024;
const CALL_MS = 12_000;
/** Shortest gap between two searches (search.list has a dedicated daily budget). */
export const YOUTUBE_SEARCH_INTERVAL_MS = 5_000;
/** Wait after a rate refusal that names no Retry-After. */
const RATE_COOLDOWN_MS = 60_000;

/** Next midnight in Pacific Time, when the YouTube Data API daily quota resets. */
/** Wall clock in Pacific Time at `t`, and its offset from UTC in ms. */
function pacific(t: number) {
	// "sv-SE" prints the wall clock as "2026-11-15 04:00:00"
	const wall = new Date(t).toLocaleString("sv-SE", {
		timeZone: "America/Los_Angeles",
		hourCycle: "h23",
	});
	const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(wall);
	if (!m) throw new Error("Unexpected Pacific Time clock");
	const [y = 0, mo = 1, d = 1, h = 0, mi = 0, sec = 0] = m.slice(1).map(Number);
	return {
		y,
		mo,
		d,
		offset: Date.UTC(y, mo - 1, d, h, mi, sec) - Math.floor(t / 1000) * 1000,
	};
}
/** Next midnight in Pacific Time, when the YouTube Data API daily quota resets (the offset of that midnight, so a DST change in between is right). */
export function nextPacificMidnight(now: number): number {
	const today = pacific(now);
	const midnight = Date.UTC(today.y, today.mo - 1, today.d + 1);
	const guess = midnight - today.offset;
	return midnight - pacific(guess).offset;
}

/** ISO 8601 duration (PT1M5S) to seconds; null when it is not one. */
export function isoDurationSeconds(value: unknown): number | null {
	if (typeof value !== "string" || value === "P" || value.endsWith("T"))
		return null;
	const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
	if (!m) return null;
	const [d = 0, h = 0, min = 0, s = 0] = m.slice(1).map((v) => Number(v ?? 0));
	return d * 86400 + h * 3600 + min * 60 + s;
}

/** Statistics come as decimal strings; a hidden count is absent (unknown, not zero). */
const count = (v: unknown): number | null => {
	const n = typeof v === "string" && /^\d{1,20}$/.test(v) ? Number(v) : v;
	return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
};
const text = (v: unknown, max = 1000) => cleanText(v, max) ?? null;
const VIDEO_ID = /^[\w-]{11}$/;

export interface YoutubeDataOptions {
	readonly keys?: KeyReader;
	/** Is the key saved? Names only; the default asks the keychain/environment without reading the value. */
	readonly keyPresent?: () => boolean;
	readonly fetch?: typeof fetch;
	readonly env?: NodeJS.ProcessEnv;
	readonly baseUrl?: string;
	readonly now?: () => number;
}

export class YoutubeDataApiProvider implements DiscoveryProvider {
	readonly id = YOUTUBE_DATA_PROVIDER;
	readonly name = "YouTube Data API";
	readonly platforms = ["youtube"] as const;
	readonly keyName = YOUTUBE_DATA_KEY;
	readonly minIntervalMs = YOUTUBE_SEARCH_INTERVAL_MS;
	readonly limitation =
		"YouTube Data API 검색 결과(4분 미만 영상). API는 Shorts 여부를 알려주지 않습니다. 지표는 확인 시각의 값이고 숨긴 값은 확인 안 됨입니다. 아웃라이어 배수는 계산하지 않습니다.";
	readonly #env: NodeJS.ProcessEnv;
	readonly #keys: KeyReader;
	readonly #present: () => boolean;
	readonly #fetch: typeof fetch;
	readonly #base: string | undefined;
	readonly #now: () => number;
	constructor(options: YoutubeDataOptions = {}) {
		this.#env = options.env ?? process.env;
		const keys = options.keys ?? createKeyReader(this.#env);
		this.#keys = keys;
		this.#present =
			options.keyPresent ??
			(options.keys
				? () => keys(YOUTUBE_DATA_KEY) !== undefined
				: () => keySource(YOUTUBE_DATA_KEY, this.#env) !== null);
		this.#fetch = options.fetch ?? fetch;
		this.#base = options.baseUrl;
		this.#now = options.now ?? Date.now;
	}
	get baseUrl(): string {
		return (
			this.#base ??
			this.#env[apiBaseEnv(this.id)] ??
			DEFAULT_BASE
		).replace(/\/+$/, "");
	}
	available(): boolean {
		return this.#present();
	}

	/** One GET; the key is a query parameter. Errors say what happened, never the address or the server's text. */
	async #get(
		path: string,
		params: Record<string, string>,
		signal: AbortSignal,
	): Promise<Json> {
		const key = this.#keys(YOUTUBE_DATA_KEY);
		if (!key)
			throw new DiscoveryProviderError(
				"key_missing",
				`${YOUTUBE_DATA_KEY} is not set; add it in 설정 > API 키`,
			);
		const url = new URL(`${this.baseUrl}/${path}`);
		if (this.#env[FAKE_ONLY_ENV] === "1" && !isLocalAddress(url.href))
			throw new DiscoveryProviderError(
				"unreachable",
				`${FAKE_ONLY_ENV}=1 refuses a remote service`,
			);
		for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
		url.searchParams.set("key", key);
		let res: Response;
		try {
			res = await this.#fetch(url, {
				method: "GET",
				// a redirect would carry the key to another address
				redirect: "error",
				headers: { accept: "application/json" },
				signal: AbortSignal.any([signal, AbortSignal.timeout(CALL_MS)]),
			});
		} catch (error) {
			if (signal.aborted) throw new Error("Search canceled");
			throw new DiscoveryProviderError(
				"unreachable",
				(error as Error).name === "TimeoutError"
					? "YouTube Data API did not answer in time"
					: withCause("Could not reach the YouTube Data API", error),
			);
		}
		const raw = await this.#read(res, signal);
		let body: Json;
		try {
			body = obj(JSON.parse(scrubSecrets(raw, [key])));
		} catch {
			if (res.ok)
				throw new DiscoveryProviderError(
					"bad_response",
					"YouTube Data API answered with something that is not JSON",
				);
			body = {};
		}
		if (res.ok) return body;
		throw this.#refusal(res, body);
	}
	async #read(res: Response, signal: AbortSignal): Promise<string> {
		if (!res.body) return "";
		try {
			return await readBody(
				res.body,
				RESPONSE_LIMIT,
				() =>
					new DiscoveryProviderError(
						"bad_response",
						"YouTube Data API response is too large",
					),
			);
		} catch (error) {
			if (error instanceof DiscoveryProviderError) throw error;
			if (signal.aborted) throw new Error("Search canceled");
			throw new DiscoveryProviderError(
				"unreachable",
				"Could not read the YouTube Data API response",
			);
		}
	}
	#refusal(res: Response, body: Json): DiscoveryProviderError {
		const list = obj(body.error).errors;
		const reasons = (Array.isArray(list) ? list : []).map((e) =>
			String(obj(e).reason ?? "").slice(0, 60),
		);
		const now = this.#now();
		if (
			reasons.some((r) => r === "quotaExceeded" || r === "dailyLimitExceeded")
		)
			return new DiscoveryProviderError(
				"quota_exceeded",
				"YouTube Data API daily quota is used up; it resets at midnight Pacific Time",
				nextPacificMidnight(now),
			);
		if (
			res.status === 429 ||
			reasons.some(
				(r) => r === "rateLimitExceeded" || r === "userRateLimitExceeded",
			)
		) {
			const after = Number(res.headers.get("retry-after"));
			return new DiscoveryProviderError(
				"rate_limited",
				"YouTube Data API asked to slow down",
				now +
					(Number.isFinite(after) && after > 0
						? Math.min(after, 3600) * 1000
						: RATE_COOLDOWN_MS),
			);
		}
		if ([400, 401, 403].includes(res.status))
			return new DiscoveryProviderError(
				"key_rejected",
				reasons.includes("accessNotConfigured")
					? "YouTube Data API v3 is not enabled in this key's Google Cloud project"
					: `YouTube Data API refused the request (HTTP ${res.status}${reasons[0] ? `, ${reasons[0]}` : ""}); check ${YOUTUBE_DATA_KEY}`,
			);
		return new DiscoveryProviderError(
			"unreachable",
			`YouTube Data API answered HTTP ${res.status}`,
		);
	}

	/** videos.list for up to 50 ids per call (1 unit each). Ids the API does not return are left out. */
	async #videos(
		ids: readonly string[],
		signal: AbortSignal,
		observed: string,
	): Promise<Map<string, DiscoveryCandidate>> {
		const out = new Map<string, DiscoveryCandidate>();
		for (let i = 0; i < ids.length; i += 50) {
			const batch = ids.slice(i, i + 50);
			const body = await this.#get(
				"videos",
				{
					part: "snippet,statistics,contentDetails",
					id: batch.join(","),
				},
				signal,
			);
			for (const item of Array.isArray(body.items) ? body.items : []) {
				const c = this.#candidate(obj(item), observed);
				if (c && batch.includes(c.source_id)) out.set(c.source_id, c);
			}
		}
		return out;
	}
	#candidate(
		item: Json,
		observed: string,
		fallbackId?: string,
	): DiscoveryCandidate | null {
		const id = typeof item.id === "string" ? item.id : fallbackId;
		if (!id || !VIDEO_ID.test(id)) return null;
		const snippet = obj(item.snippet);
		const stats = obj(item.statistics);
		const thumbs = obj(snippet.thumbnails);
		const c = importedCandidate(
			`https://www.youtube.com/watch?v=${id}`,
			observed,
		);
		c.title = text(snippet.title) ?? c.url;
		c.creator = text(snippet.channelTitle, 300);
		const channel = text(snippet.channelId);
		if (channel && YOUTUBE_CHANNEL_ID.test(channel))
			c.channel_url = profileUrl("youtube", channel);
		c.published_at = iso(snippet.publishedAt);
		c.duration_s = isoDurationSeconds(obj(item.contentDetails).duration);
		c.thumbnail_url =
			["high", "medium", "default"]
				.map((size) => sanitizeDiscoveryThumbnail(obj(thumbs[size]).url))
				.find((u) => u !== null) ?? null;
		c.metrics = candidateMetrics({
			views: count(stats.viewCount),
			likes: count(stats.likeCount),
			comments: count(stats.commentCount),
			observed_at: Object.keys(stats).length ? observed : null,
		});
		c.evidence = {
			source: `${this.id}:videos.list`,
			observed_at: observed,
			short_form: "unknown",
			limitations: [this.limitation],
		};
		c.api_data = {
			provider: this.id,
			fetched_at: observed,
			fields: [
				"title",
				"creator",
				"channel_url",
				"duration_s",
				"published_at",
				"thumbnail_url",
				"metrics",
			],
		};
		return c;
	}

	async search(
		req: DiscoveryRequest,
		signal: AbortSignal,
	): Promise<
		| DiscoveryCandidate[]
		| { candidates: DiscoveryCandidate[]; warnings: string[] }
	> {
		if (req.platform !== "youtube")
			throw new Error("This provider supports YouTube only");
		const query = req.query.trim();
		if (
			!query ||
			query.length > 500 ||
			!Number.isInteger(req.limit) ||
			req.limit < 1 ||
			req.limit > 20
		)
			throw new Error(
				"Search needs a query up to 500 characters and limit 1–20",
			);
		const days = { all: 0, week: 7, month: 30, quarter: 90, year: 365 }[
			req.period
		];
		if (days === undefined) throw new Error("Unknown search period");
		const started = this.#now();
		const observed = new Date(started).toISOString();
		const params: Record<string, string> = {
			part: "snippet",
			type: "video",
			videoDuration: "short",
			maxResults: String(req.limit),
			q: query,
		};
		if (days)
			params.publishedAfter = new Date(
				started - days * 86_400_000,
			).toISOString();
		const found = await this.#get("search", params, signal);
		const hits: { id: string; snippet: unknown }[] = [];
		for (const raw of Array.isArray(found.items) ? found.items : []) {
			const item = obj(raw);
			const id = obj(item.id).videoId;
			if (
				typeof id === "string" &&
				VIDEO_ID.test(id) &&
				!hits.some((h) => h.id === id)
			)
				hits.push({ id, snippet: item.snippet });
		}
		const rows = hits.slice(0, req.limit);
		if (!rows.length) return [];
		try {
			const details = await this.#videos(
				rows.map((h) => h.id),
				signal,
				observed,
			);
			return rows.flatMap((h) => details.get(h.id) ?? []);
		} catch (error) {
			if (signal.aborted) throw error;
			// search.list already spent one search: keep its snippets and say the statistics are missing
			const reason = `조회수와 길이를 읽지 못했습니다: ${text(error instanceof Error ? error.message : String(error), 300)}`;
			const out = rows.flatMap((h) => {
				const c = this.#candidate({ snippet: h.snippet }, observed, h.id);
				if (!c) return [];
				c.evidence.source = `${this.id}:search.list`;
				c.evidence.limitations.push(reason);
				return [c];
			});
			return { candidates: out, warnings: [reason] };
		}
	}

	/**
	 * The channel id behind a YouTube `@handle` (`channels.list` with `forHandle`, 1 unit), or null when no channel has
	 * it. Following an account uses it, because the channel feed is addressed by channel id and a handle link names none;
	 * it needs the person's key like any call of this provider.
	 */
	async channelIdForHandle(
		handle: string,
		signal: AbortSignal,
	): Promise<string | null> {
		if (!YOUTUBE_HANDLE.test(handle)) return null;
		const body = await this.#get(
			"channels",
			{ part: "id", forHandle: `@${handle}` },
			signal,
		);
		const id = obj((Array.isArray(body.items) ? body.items : [])[0]).id;
		return typeof id === "string" && YOUTUBE_CHANNEL_ID.test(id) ? id : null;
	}

	async refresh(
		sourceIds: readonly string[],
		signal: AbortSignal,
	): Promise<DiscoveryCandidate[]> {
		const ids = [...new Set(sourceIds)].filter((id) => VIDEO_ID.test(id));
		if (!ids.length) return [];
		const observed = new Date(this.#now()).toISOString();
		return [...(await this.#videos(ids, signal, observed)).values()];
	}
}
