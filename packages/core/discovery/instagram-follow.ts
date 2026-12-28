// Graph API Business Discovery (`GET /{ig-user-id}?fields=business_discovery.username(...)`) read through the person's own
// Instagram connection (packages/core/publishing, `Publisher.businessDiscovery`): the recent media of another Instagram
// professional (business or creator) account. This file only turns the answer into candidates; the call, the token and
// the Graph error codes stay in the publishing module. The data is Meta Platform Data: its candidates carry `api_data`,
// so the daemon's 30-day clearing applies to them (docs/decisions.md 2026-11-24). Only reels become candidates (the
// candidate contract takes Instagram reels only). No thumbnail is stored: Instagram's image hosts are not in the app's
// image policy and their addresses expire.

import { cleanText } from "../providers/reference/download.ts";
import {
	FollowError,
	type FollowRead,
	INSTAGRAM_FOLLOW_PROVIDER,
} from "./follow.ts";
import {
	candidateMetrics,
	type DiscoveryCandidate,
	importedCandidate,
	normalizeDiscoveryUrl,
} from "./index.ts";
import { obj } from "./wire.ts";

export const INSTAGRAM_FOLLOW_LIMITATION =
	"Instagram Graph API 비즈니스 디스커버리가 준 프로페셔널 계정의 공개 릴스입니다. 조회수, 좋아요, 댓글은 읽은 시각의 값이고, 계정이 좋아요 수를 숨기면 확인 안 됨입니다. 길이와 미리보기 그림은 받지 않습니다. 새로 고침할 때만 읽고, 읽은 지 30일이 지나면 이 칸들을 지웁니다.";

const count = (v: unknown): number | null =>
	typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

/**
 * The reels of a Business Discovery answer as candidates tagged with `account`. A post that is not a reel is skipped
 * (counted in a warning), as is a media without a usable permalink. `observed` is the time of the call.
 */
export function parseBusinessDiscovery(
	body: unknown,
	account: string,
	observed: string,
): FollowRead {
	const found = obj(obj(body).business_discovery);
	if (!Object.keys(found).length)
		throw new FollowError(
			"bad_response",
			"Instagram이 비즈니스 디스커버리 결과를 돌려주지 않았습니다",
		);
	const username = cleanText(found.username, 60) ?? null;
	const name = cleanText(found.name, 300) ?? username;
	const rows = obj(found.media).data;
	const candidates: DiscoveryCandidate[] = [];
	let skipped = 0;
	for (const raw of Array.isArray(rows) ? rows : []) {
		const media = obj(raw);
		const product = media.media_product_type;
		let link: ReturnType<typeof normalizeDiscoveryUrl> | undefined;
		try {
			link = normalizeDiscoveryUrl(media.permalink);
		} catch {}
		if (
			link?.platform !== "instagram" ||
			(typeof product === "string" && product !== "REELS")
		) {
			skipped++;
			continue;
		}
		const c = importedCandidate(link.url, observed);
		const caption = cleanText(
			typeof media.caption === "string" ? media.caption.split("\n")[0] : "",
			120,
		);
		c.title = caption ?? c.url;
		c.creator = username;
		const ms =
			typeof media.timestamp === "string" ? Date.parse(media.timestamp) : NaN;
		c.published_at = Number.isFinite(ms) ? new Date(ms).toISOString() : null;
		const views = count(media.view_count);
		const likes = count(media.like_count);
		const comments = count(media.comments_count);
		c.metrics = candidateMetrics({
			views,
			likes,
			comments,
			observed_at:
				views === null && likes === null && comments === null ? null : observed,
		});
		c.evidence = {
			source: INSTAGRAM_FOLLOW_PROVIDER,
			observed_at: observed,
			short_form: "confirmed",
			limitations: [INSTAGRAM_FOLLOW_LIMITATION],
		};
		c.api_data = {
			provider: INSTAGRAM_FOLLOW_PROVIDER,
			fetched_at: observed,
			fields: ["title", "creator", "published_at", "metrics"],
		};
		c.account = account;
		candidates.push(c);
	}
	return {
		name,
		candidates,
		warnings: skipped
			? [`릴스가 아닌 게시물 ${skipped}개는 후보로 받지 않았습니다`]
			: [],
	};
}
