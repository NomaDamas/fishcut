// TikTok API for Business, Discovery. Only explicit searches ask for trending hashtags and their video links.
// This provider has no refresh or sync. The advertiser grant is separate from Login Kit and Accounts API.

import { FAKE_ONLY_ENV } from "../providers/api.ts";
import {
	createKeyReader,
	type KeyReader,
	keySource,
} from "../providers/keys.ts";
import {
	type DiscoveryCandidate,
	type DiscoveryProvider,
	DiscoveryProviderError,
	type DiscoveryRequest,
	importedCandidate,
	TIKTOK_TRENDS_DEFAULT_COUNTRY,
	TIKTOK_TRENDS_PROVIDER,
} from "./index.ts";
import { obj, readBody } from "./wire.ts";

export const TIKTOK_DISCOVERY_KEY = "TIKTOK_DISCOVERY_API_KEY";
const API = "https://business-api.tiktok.com/open_api/v1.3/discovery/";
const MAX_BYTES = 4 * 1024 * 1024;
const access =
	"TikTok Discovery 권한을 받은 광고주 액세스 토큰과 해당 광고주 ID가 필요합니다.";
const limitations =
	"인기 해시태그에 포함된 영상 링크입니다. 영상별 지표와 게시일은 제공되지 않습니다.";
const invalid = () =>
	new DiscoveryProviderError(
		"bad_response",
		"TikTok 인기 영상 응답을 확인할 수 없습니다.",
	);
const idOf = (value: unknown) =>
	typeof value === "string" && /^[1-9]\d{0,19}$/.test(value)
		? value
		: undefined;

/** Limit the decompressed body too. Never surface raw response text or the request URL. */
async function listOf(res: Response) {
	if (res.status === 429)
		throw new DiscoveryProviderError(
			"rate_limited",
			"TikTok 인기 영상 검색 한도에 도달했습니다.",
			Date.now() + 60_000,
		);
	if (res.status === 401 || res.status === 403)
		throw new DiscoveryProviderError("key_rejected", access);
	if (!res.ok || res.redirected || !res.body) throw invalid();
	const response = obj(
		JSON.parse(await readBody(res.body, MAX_BYTES, invalid)),
	);
	if (typeof response.code !== "number") throw invalid();
	if (response.code !== 0)
		throw new DiscoveryProviderError(
			"bad_response",
			`TikTok이 요청을 거절했습니다. ${access}`,
		);
	const rows = obj(response.data).list;
	if (!Array.isArray(rows)) throw invalid();
	return rows.map(obj);
}

export function tiktokTrendRequest(request: DiscoveryRequest) {
	const tag = request.query
		.trim()
		.normalize("NFC")
		.replace(/^#/, "")
		.toLowerCase();
	if (
		request.platform !== "tiktok" ||
		!tag ||
		tag.length > 200 ||
		(tag !== "*" && !/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*$/u.test(tag))
	)
		throw new DiscoveryProviderError(
			"bad_response",
			"TikTok 해시태그 한 개 또는 인기 태그를 둘러볼 *를 입력하세요.",
		);
	const country = (
		request.country_code ?? TIKTOK_TRENDS_DEFAULT_COUNTRY
	).toUpperCase();
	if (!/^[A-Z]{2}$/.test(country))
		throw new DiscoveryProviderError(
			"bad_response",
			"두 글자 국가 코드를 입력하세요.",
		);
	if (request.period !== "week" && request.period !== "month")
		throw new DiscoveryProviderError(
			"bad_response",
			"TikTok 인기 기간은 최근 7일 또는 30일 중에 선택하세요.",
		);
	return {
		tag,
		country,
		dateRange: request.period === "week" ? "7DAY" : "30DAY",
	};
}

/** Only the discovery provider receives this access, and only for an explicit search. */
export interface TikTokDiscoveryGrant {
	present(): boolean;
	read(): { advertiserId: string; accessToken: string } | undefined;
}

interface TrendsOptions {
	readonly grant?: TikTokDiscoveryGrant;
	readonly env?: NodeJS.ProcessEnv;
	readonly keys?: KeyReader;
	readonly keyPresent?: () => boolean;
	readonly fetch?: (url: URL, init: RequestInit) => Promise<Response>;
}

export class TikTokTrendsProvider implements DiscoveryProvider {
	readonly id = TIKTOK_TRENDS_PROVIDER;
	readonly name = "TikTok 인기 영상";
	readonly platforms = ["tiktok"] as const;
	readonly minIntervalMs = 5000;
	readonly limitation =
		`${access} 설정에서 TikTok Business 탐색을 연결하고 광고주를 선택하세요. 수동 키로 연결할 때는 데몬에 FISHCUT_TIKTOK_ADVERTISER_ID를 설정하세요. ${limitations}`;
	readonly #grant?: TikTokDiscoveryGrant;
	readonly #env: NodeJS.ProcessEnv;
	readonly #keys: KeyReader;
	readonly #present: () => boolean;
	readonly #fetch: NonNullable<TrendsOptions["fetch"]>;
	#running = false;
	constructor(options: TrendsOptions = {}) {
		this.#grant = options.grant;
		this.#env = options.env ?? process.env;
		this.#keys = options.keys ?? createKeyReader(this.#env);
		this.#present =
			options.keyPresent ??
			(() => keySource(TIKTOK_DISCOVERY_KEY, this.#env) !== null);
		this.#fetch = options.fetch ?? fetch;
	}
	get keyName() {
		if (this.#grant?.present()) return undefined;
		return idOf(this.#env.FISHCUT_TIKTOK_ADVERTISER_ID)
			? TIKTOK_DISCOVERY_KEY
			: undefined;
	}
	available() {
		return (
			this.#grant?.present() ||
			(!!idOf(this.#env.FISHCUT_TIKTOK_ADVERTISER_ID) && this.#present())
		);
	}

	async search(request: DiscoveryRequest, signal: AbortSignal) {
		const { country, dateRange, tag } = tiktokTrendRequest(request);
		if (this.#env[FAKE_ONLY_ENV] === "1")
			throw new DiscoveryProviderError(
				"unreachable",
				`${FAKE_ONLY_ENV}=1 refuses a remote service`,
			);
		if (this.#running)
			throw new DiscoveryProviderError(
				"rate_limited",
				"진행 중인 TikTok 검색이 끝나면 다시 검색하세요.",
			);
		signal.throwIfAborted();
		this.#running = true;
		try {
			const grant = this.#grant?.read();
			const advertiser = idOf(
				grant ? grant.advertiserId : this.#env.FISHCUT_TIKTOK_ADVERTISER_ID,
			);
			if (!advertiser)
				throw new DiscoveryProviderError("key_missing", this.limitation);
			const token = grant
				? grant.accessToken
				: this.#keys(TIKTOK_DISCOVERY_KEY);
			if (!token) throw new DiscoveryProviderError("key_missing", access);
			const get = async (
				path: "trending_list" | "video_list",
				ids?: string[],
			) => {
				signal.throwIfAborted();
				const url = new URL(`${path}/`, API);
				url.search = new URLSearchParams({
					advertiser_id: advertiser,
					discovery_type: "HASHTAG",
					country_code: country,
					date_range: dateRange,
					...(ids ? { hashtag_ids: JSON.stringify(ids) } : {}),
				}).toString();
				const res = await this.#fetch(url, {
					method: "GET",
					redirect: "error",
					credentials: "omit",
					headers: { "Access-Token": token, accept: "application/json" },
					signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
				});
				const rows = await listOf(res);
				signal.throwIfAborted();
				return rows;
			};
			const ids = new Set<string>();
			for (const row of (await get("trending_list")).slice(0, 200)) {
				const id = idOf(row.hashtag_id);
				if (
					!id ||
					typeof row.hashtag_name !== "string" ||
					!Array.isArray(row.top_country_list) ||
					!row.top_country_list.includes(country)
				)
					continue;
				if (
					tag !== "*" &&
					row.hashtag_name.normalize("NFC").replace(/^#/, "").toLowerCase() !==
						tag
				)
					continue;
				ids.add(id);
				if (tag !== "*" || ids.size === 10) break;
			}
			if (!ids.size)
				return {
					candidates: [],
					warnings: [
						`${country} 인기 해시태그 중 이 국가에 표시할 수 있는 일치 항목이 없습니다.`,
					],
				};
			const groups = new Map<string, unknown[]>();
			for (const group of (await get("video_list", [...ids])).slice(0, 10)) {
				const id = idOf(group.hashtag_id);
				if (id && ids.has(id) && Array.isArray(group.top_video_list))
					groups.set(id, group.top_video_list.slice(0, 20));
			}
			// Interleave tags when browsing, and keep only canonical public links with the matching video id.
			const candidates = new Map<string, DiscoveryCandidate>();
			const now = new Date().toISOString();
			for (let i = 0; i < 20; i++)
				for (const id of ids) {
					const row = obj(groups.get(id)?.[i]);
					const videoId = idOf(row.video_id);
					if (!videoId || typeof row.share_url !== "string") continue;
					let c: DiscoveryCandidate;
					try {
						c = importedCandidate(row.share_url, now);
					} catch {
						continue;
					}
					if (
						c.platform !== "tiktok" ||
						c.source_id !== videoId ||
						c.url.includes(token) ||
						c.url.includes(advertiser)
					)
						continue;
					c.evidence = {
						...c.evidence,
						source: this.id,
						limitations: [limitations],
					};
					candidates.set(c.id, c);
				}
			const warnings = [
				`${country} 최근 ${dateRange === "7DAY" ? 7 : 30}일 인기 기준. ${limitations}`,
			];
			if (!candidates.size)
				warnings.push("표시할 수 있는 공개 영상 링크가 없습니다.");
			return {
				candidates: [...candidates.values()].slice(
					0,
					Math.min(20, request.limit),
				),
				warnings,
			};
		} catch (error) {
			if (signal.aborted) throw signal.reason;
			if (error instanceof DiscoveryProviderError) throw error;
			throw new DiscoveryProviderError(
				"unreachable",
				"TikTok 인기 영상을 읽지 못했습니다.",
			);
		} finally {
			this.#running = false;
		}
	}
}
