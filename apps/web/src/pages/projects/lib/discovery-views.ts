// What the 레퍼런스 찾기 page shows from the daemon's discovery answers: which search is "the latest" (a link import also
// leaves a search record, and it is not one), the 임시 후보 list (every candidate that is neither saved nor a followed
// account's, so a candidate is not hidden when a later search or import comes), and the picture a card shows.
import {
	DISCOVERY_IMPORT_PROVIDER,
	type DiscoveryCandidateView,
	type DiscoverySearch,
	discoveryIdOfUrl,
} from "@fishcut/core/discovery";
import {
	type Asset,
	REFERENCE_KIND,
	type VideoDocument,
} from "@fishcut/core/document";
import { cardPicture, httpUrl } from "@/entities/reference";

export type { CardPicture } from "@/entities/reference";
export { cardPicture, httpUrl };

/**
 * The newest search a person ran (searches come newest first, as `GET /api/discover/searches` answers). A link import
 * leaves a record too (`external-import`, one per call), but it is not a search: its candidates are in the 임시 후보 list,
 * and it must not take the search box, the status line or the search results from the last real search.
 */
export function latestSearch(
	searches: readonly DiscoverySearch[],
): DiscoverySearch | undefined {
	return searches.find((s) => s.provider !== DISCOVERY_IMPORT_PROVIDER);
}

/**
 * The 임시 후보 tab: the candidates `GET /api/discover/results` (no `search_id`) answers, newest first by when they were
 * last found or imported. The daemon keeps them for 7 days (at most 200), so what is in the answer is what is still there.
 */
export function temporaryCandidates(
	pool: readonly DiscoveryCandidateView[],
): DiscoveryCandidateView[] {
	return [...pool].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

/** Only a candidate with a link can be downloaded (a video the API no longer returns has lost its link). */
export const downloadable = (c: Pick<DiscoveryCandidateView, "url">): boolean =>
	httpUrl(c.url) !== undefined;

/**
 * The project's reference that is already this candidate's video (glossary 레퍼런스): a reference asset whose `source_url`
 * names the same platform and video id as the candidate (`discoveryIdOfUrl`, the id the 받은 자리 record uses too). 가져가
 * 분석 does not download that video into the same project again. It reads the document's own assets, not the candidate's
 * 받은 자리 (`downloads`): that record stays when a person deletes the reference.
 */
export function referenceOfCandidate(
	doc: Pick<VideoDocument, "assets">,
	candidate: Pick<DiscoveryCandidateView, "id" | "url">,
): Asset | undefined {
	const video = discoveryIdOfUrl(candidate.url) ?? candidate.id;
	return doc.assets.find(
		(a) =>
			a.kind === REFERENCE_KIND &&
			discoveryIdOfUrl(a.props.source_url) === video,
	);
}

/** A count with every digit, or the words for one that is not known. */
export const countText = (n: number | null | undefined): string =>
	n == null ? "확인 안 됨" : n.toLocaleString("ko-KR");
