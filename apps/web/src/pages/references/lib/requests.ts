// The daemon's `/api/discover` routes as the Mac's 레퍼런스 찾기 calls them (#2660). The daemon filters and orders; the
// screen draws what it answers.
import type {
	DiscoveryCandidateView as Candidate,
	DiscoverySearch as Search,
} from "@fishcut/core/discovery";
import {
	BROWSE_LIMITS,
	type BrowsePage,
	type BrowsePost,
	type BrowseSort,
} from "@fishcut/core/discovery/browse";
import type {
	DatasetPlatform,
	DatasetSummary,
} from "@fishcut/core/discovery/dataset";
import type { FollowedAccountView as Account } from "@fishcut/core/discovery/follow";
import type { ShelfEntry } from "@fishcut/core/discovery/shelf";
import type { PictureAnswer, ThumbnailsState } from "@/entities/reference";
import {
	type DiscoverRefusal,
	discover,
	type ProviderState,
} from "@/shared/api";

/** The refusals the daemon may word in English: told in these words unless it sent Korean ones. */
const UNWORDED: Readonly<Record<string, string>> = {
	not_found: "이미 없어진 것입니다.",
	bad_params: "이 요청은 받지 않습니다.",
};

const worded = ({
	code,
	message,
	details,
}: DiscoverRefusal): string | undefined =>
	code === "discovery_rate_limited"
		? `${details?.retry_after_s ?? ""}초 뒤 다시 검색`
		: code === "discovery_quota"
			? "검색 한도 초과"
			: code === "discovery_full"
				? "담거나 팔로우할 수 있는 수를 넘었습니다. 몇 개를 빼고 다시 하세요."
				: code === "words_full"
					? `적어 둔 말은 ${BROWSE_LIMITS.words}개까지입니다. 하나를 빼고 남기세요.`
					: typeof code !== "string" || /[가-힣]/.test(String(message ?? ""))
						? undefined
						: UNWORDED[code];

const ask = <T>(path: string, body?: unknown) =>
	discover<T>(path, body, worded);
const part = encodeURIComponent;

/** One list of 둘러보기: which posts, in which order. */
export interface BrowseFilter {
	group: "all" | "follow" | "word";
	word?: string | undefined;
	q?: string | undefined;
	creator?: string | undefined;
	platform?: DatasetPlatform | undefined;
	days?: number | undefined;
	sort: BrowseSort;
}

export function browseParams(
	filter: BrowseFilter,
	offset: number,
	limit: number,
): string {
	const params = new URLSearchParams();
	for (const [name, value] of Object.entries({ ...filter, offset, limit }))
		if (value !== undefined) params.set(name, String(value));
	return params.toString();
}

export const browse = (filter: BrowseFilter, offset: number, limit: number) =>
	ask<BrowsePage>(`browse?${browseParams(filter, offset, limit)}`);
export const browseRow = (id: string) =>
	ask<BrowsePost>(`browse/row?id=${part(id)}`);
export const addWord = (text: string) =>
	ask<{ words: string[] }>("words", { text });
export const removeWord = (text: string) =>
	ask<{ words: string[] }>("words/remove", { text });

export const shelf = () => ask<{ entries: ShelfEntry[] }>("shelf");

export const importLink = (url: string) =>
	ask<{ candidate: Candidate }>("import", { url });
export const saveCandidate = (id: string) =>
	ask<{ candidate: Candidate }>(`candidates/${part(id)}/save`, {});
export const unsaveCandidate = (id: string) =>
	ask<{ candidate: Candidate }>(`candidates/${part(id)}/unsave`, {});
/** Saves a dataset's post with what the dataset says of it (its title, maker and numbers). */
export const saveDatasetRow = (dataset: string, row: string) =>
	ask<{ candidate: Candidate }>(
		`datasets/${part(dataset)}/rows/${part(row)}/candidate`,
		{},
	);

export const providers = () =>
	ask<{
		providers: ProviderState[];
		store_error: { moved_to: string } | null;
		thumbnails?: ThumbnailsState;
	}>("providers");
export const datasets = () => ask<{ datasets: DatasetSummary[] }>("datasets");

export const searches = () => ask<{ searches: Search[] }>("searches");
export const searchOf = (id: string) =>
	ask<{ search: Search }>(`searches/${part(id)}`);
export const startSearch = (body: {
	query: string;
	platform: Search["platform"];
	provider?: string | undefined;
	country_code?: string | undefined;
	period: string;
}) => ask<{ search: Search }>("search", { ...body, limit: 12 });
export const cancelSearch = (id: string) =>
	ask<unknown>(`searches/${part(id)}/cancel`, {});
export const results = (search: string) =>
	ask<{ candidates: Candidate[] }>(`results?search_id=${part(search)}`);

export const accounts = () => ask<{ accounts: Account[] }>("accounts");
export const followAccount = (url: string) =>
	ask<{ account: Account; added: number; existing: boolean }>("accounts", {
		url,
	});
export const refreshAccount = (id: string) =>
	ask<{ added: number }>(`accounts/${part(id)}/refresh`, {});
/** Reads every YouTube account; Instagram only by its own button. */
export const refreshFeeds = () =>
	ask<{ results: { id: string; ok: boolean; added: number }[] }>(
		"accounts/refresh",
		{},
	);
export const unfollowAccount = (id: string) =>
	ask<unknown>(`accounts/${part(id)}/unfollow`, {});

export const candidatePictures = (ids: string[]) =>
	ask<PictureAnswer>("thumbnails", { ids });
export const datasetPictures = (dataset: string, rows: string[]) =>
	ask<PictureAnswer>(`datasets/${part(dataset)}/pictures`, { rows });

/**
 * Keeps a row in 보관함. A candidate is saved as it is; a dataset's post that is none yet becomes one with what the
 * dataset says of it.
 */
export const keepRow = (row: {
	id: string;
	candidate?: true | undefined;
	dataset?: { id: string; row: string } | undefined;
}) =>
	row.dataset && !row.candidate
		? saveDatasetRow(row.dataset.id, row.dataset.row)
		: saveCandidate(row.id);
