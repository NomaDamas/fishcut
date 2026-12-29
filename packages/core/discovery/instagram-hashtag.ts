// Official Instagram hashtag search. The publisher holds the credentials and returns only
// validated candidates. There is deliberately no refresh method: listing must never spend quota.
import { cleanText } from "../providers/reference/download.ts";
import {
	type DiscoveryCandidate,
	type DiscoveryProvider,
	DiscoveryProviderError,
	type DiscoveryRequest,
	INSTAGRAM_HASHTAG_PROVIDER,
	INSTAGRAM_HASHTAG_QUOTA,
	INSTAGRAM_HASHTAG_RECENT_SOURCE,
	INSTAGRAM_HASHTAG_WINDOW_DAYS,
	importedCandidate,
} from "./index.ts";
export const INSTAGRAM_HASHTAG_ACCESS =
	"Instagram 해시태그 검색은 앱 검수에서 Instagram Public Content Access와 instagram_basic 승인을 받아야 합니다.";
export const INSTAGRAM_HASHTAG_LIMIT = `Instagram은 계정마다 최근 ${INSTAGRAM_HASHTAG_WINDOW_DAYS}일 동안 서로 다른 해시태그 ${INSTAGRAM_HASHTAG_QUOTA}개까지 검색할 수 있습니다.`;

export function instagramHashtag(query: string): string {
	const tag = query.trim().normalize("NFC").replace(/^#/, "");
	if (!/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*$/u.test(tag) || tag.length > 200)
		throw new DiscoveryProviderError(
			"bad_response",
			"Instagram 해시태그 한 개를 입력하세요. 공백과 이모지는 쓸 수 없습니다.",
		);
	return tag.toLowerCase();
}

const count = (v: unknown) =>
	typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
export type InstagramHashtagEdge = "top_media" | "recent_media";
const limitation =
	"계정 이름과 조회수는 제공되지 않고, 숨긴 좋아요 수는 알 수 없습니다.";
const pageName = (edge: InstagramHashtagEdge) =>
	edge === "top_media" ? "인기 게시물" : "최신 게시물";
const sourceNote = (edge: InstagramHashtagEdge) =>
	`Instagram 해시태그 ${pageName(edge)} 첫 페이지에서 릴스 링크만 골랐습니다. ${limitation}`;

/** Neither a response's paging links nor its full caption or media URLs leave the reader. */
export function instagramHashtagCandidates(
	rows: readonly unknown[],
	observed: string,
	edge: InstagramHashtagEdge,
) {
	const candidates: DiscoveryCandidate[] = [];
	const seen = new Set<string>();
	for (const raw of rows) {
		if (!raw || typeof raw !== "object") continue;
		const row = raw as Record<string, unknown>;
		if (row.media_type !== "VIDEO") continue;
		let c: DiscoveryCandidate;
		try {
			c = importedCandidate(row.permalink, observed);
		} catch {
			continue;
		}
		if (c.platform !== "instagram" || seen.has(c.id)) continue;
		seen.add(c.id);
		c.title =
			cleanText(
				typeof row.caption === "string" ? row.caption.split("\n")[0] : "",
				120,
			) ?? c.url;
		const when =
			typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
		c.published_at = Number.isFinite(when)
			? new Date(when).toISOString()
			: null;
		c.metrics.likes = count(row.like_count);
		c.metrics.comments = count(row.comments_count);
		if (c.metrics.likes !== null || c.metrics.comments !== null)
			c.metrics.observed_at = observed;
		c.evidence = {
			source:
				edge === "recent_media"
					? INSTAGRAM_HASHTAG_RECENT_SOURCE
					: INSTAGRAM_HASHTAG_PROVIDER,
			observed_at: observed,
			short_form: "confirmed",
			limitations: [sourceNote(edge)],
		};
		c.api_data = {
			provider: INSTAGRAM_HASHTAG_PROVIDER,
			fetched_at: observed,
			fields: ["title", "published_at", "metrics"],
		};
		candidates.push(c);
	}
	return candidates;
}

export interface InstagramHashtagReader {
	connected(): boolean;
	read(
		tag: string,
		signal: AbortSignal,
	): Promise<{
		candidates: DiscoveryCandidate[];
		used: number;
		edge: InstagramHashtagEdge | null;
	}>;
}

export class InstagramHashtagProvider implements DiscoveryProvider {
	readonly id = INSTAGRAM_HASHTAG_PROVIDER;
	readonly name = "Instagram 해시태그";
	readonly platforms = ["instagram"] as const;
	readonly minIntervalMs = 2000;
	readonly limitation = [
		INSTAGRAM_HASHTAG_ACCESS,
		INSTAGRAM_HASHTAG_LIMIT,
		"인기 게시물 첫 페이지에 릴스 후보가 없을 때만 최신 게시물 첫 페이지를 한 번 읽습니다.",
		limitation,
	].join(" ");
	#running = false;
	constructor(private readonly reader: InstagramHashtagReader) {}
	available() {
		return this.reader.connected();
	}
	async search(request: DiscoveryRequest, signal: AbortSignal) {
		const tag = instagramHashtag(request.query);
		if (this.#running)
			throw new DiscoveryProviderError(
				"rate_limited",
				"진행 중인 Instagram 검색이 끝나면 다시 검색하세요.",
			);
		signal.throwIfAborted();
		this.#running = true;
		try {
			const result = await this.reader.read(tag, signal);
			signal.throwIfAborted();
			const days = { all: 0, week: 7, month: 30, quarter: 90, year: 365 }[
				request.period
			];
			const since = Date.now() - days * 86400000;
			const candidates = result.candidates
				.filter(
					(c) =>
						!days ||
						(c.published_at !== null && Date.parse(c.published_at) >= since),
				)
				.slice(0, request.limit);
			return {
				candidates,
				warnings: [
					`이번 검색 직전 ${INSTAGRAM_HASHTAG_WINDOW_DAYS}일간 사용한 태그 ${result.used}/${INSTAGRAM_HASHTAG_QUOTA}개. ${result.edge ? sourceNote(result.edge) : "일치하는 Instagram 해시태그가 없습니다."}`,
					...(days && result.edge
						? [
								`${pageName(result.edge)} 첫 페이지에서 게시일이 기간 안에 있는 릴스만 표시합니다.`,
							]
						: []),
				],
			};
		} catch (e) {
			if (signal.aborted) throw signal.reason;
			const code = e && typeof e === "object" && "code" in e ? e.code : null;
			if (code === "quota_exceeded")
				throw new DiscoveryProviderError(
					"quota_exceeded",
					`${INSTAGRAM_HASHTAG_LIMIT} 이미 검색한 태그를 사용하세요.`,
				);
			if (code === "rate_limited")
				throw new DiscoveryProviderError(
					"rate_limited",
					"Instagram 호출 한도에 도달했습니다.",
					Date.now() + 60000,
				);
			if (code === "scope_missing")
				throw new DiscoveryProviderError(
					"key_rejected",
					INSTAGRAM_HASHTAG_ACCESS,
				);
			if (
				code === "token_rejected" ||
				code === "needs_reconnect" ||
				code === "not_connected"
			)
				throw new DiscoveryProviderError(
					code === "token_rejected" ? "token_rejected" : "key_rejected",
					"Instagram 채널을 해시태그 검색 옵션으로 다시 연결하세요. " +
						INSTAGRAM_HASHTAG_ACCESS,
				);
			if (code === "account_restricted")
				throw new DiscoveryProviderError(
					"key_rejected",
					"Instagram이 계정을 제한했습니다. 앱에서 계정을 확인하세요.",
				);
			if (code === "refused")
				throw new DiscoveryProviderError(
					"bad_response",
					"Instagram이 해시태그 검색 요청을 거절했습니다. " +
						INSTAGRAM_HASHTAG_ACCESS,
				);
			throw new DiscoveryProviderError(
				"unreachable",
				"Instagram 해시태그 검색 결과를 확인하지 못했습니다.",
			);
		} finally {
			this.#running = false;
		}
	}
}
