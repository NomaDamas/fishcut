import { ProviderError } from "./provider.ts";

/** Shared API details for Coverr's audio and video search endpoints. */
export const COVERR_PAGE_SIZE = 20;
export const COVERR_MEDIA_HOST = "storage.coverr.co";

/** Coverr numbers pages from zero; Fishcut numbers them from one. */
export function coverrSearchParams(
	query: string,
	page: number,
): URLSearchParams {
	return new URLSearchParams({
		query: query.trim(),
		page: String(page - 1),
		page_size: String(COVERR_PAGE_SIZE),
	});
}

/** Map accepted hits in source order and count those the provider filters out. */
export function coverrSearchPage<T>(
	response: unknown,
	page: number,
	parseItem: (raw: unknown) => T | undefined,
) {
	const body = response as { hits?: unknown; pages?: unknown; total?: unknown };
	if (!Array.isArray(body.hits))
		throw new ProviderError("bad_result", "Coverr 응답에 결과 목록이 없습니다");
	const items: T[] = [];
	for (const raw of body.hits) {
		const item = parseItem(raw);
		if (item !== undefined) items.push(item);
	}
	return {
		items,
		page,
		page_count: typeof body.pages === "number" ? body.pages : null,
		total: typeof body.total === "number" ? body.total : null,
		dropped: body.hits.length - items.length,
	};
}
