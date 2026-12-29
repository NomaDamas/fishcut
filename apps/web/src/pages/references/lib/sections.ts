// How 둘러보기 reads one choice (#2660). 전체 is two windows of the daemon's one list: the followed accounts and the kept
// words come first (`first` of the answer), everything else after them. Any other choice is one window.
import type { BrowsePage, BrowseRow } from "@fishcut/core/discovery/browse";
import type { BrowseFilter } from "./requests.ts";

/** How many cards each part starts with, and how many 더 보기 reads. */
export const BROWSE_SHOWN = { first: 18, rest: 12, one: 18, more: 24 } as const;
/** The most one request may ask for (the daemon's limit): more cards on screen are read in several. */
const MOST = 100;

export interface Section {
	id: "first" | "rest" | "one";
	/** Where it starts in the daemon's list, and how many it has there. */
	from: number;
	total: number;
	rows: BrowseRow[];
}

export type Browse = (
	filter: BrowseFilter,
	offset: number,
	limit: number,
) => Promise<BrowsePage>;

/** `want` rows from `offset`, with the first answer's counts. */
async function rowsFrom(
	browse: Browse,
	filter: BrowseFilter,
	offset: number,
	want: number,
) {
	const page = await browse(filter, offset, Math.min(MOST, want));
	let rows = page.rows;
	for (let at = MOST; at < want && offset + at < page.total; at += MOST) {
		const next = await browse(filter, offset + at, Math.min(MOST, want - at));
		rows = joined(rows, next.rows);
	}
	return { ...page, rows };
}

/**
 * `kept`: what is on screen of this same choice, so a read again keeps as many cards. `counts` is the answer the
 * buttons count from: a searched word or a creator narrows the list, not what the other buttons would show.
 */
export async function readSections(
	browse: Browse,
	filter: BrowseFilter,
	kept: readonly Section[] = [],
): Promise<{ page: BrowsePage; counts: BrowsePage; sections: Section[] }> {
	const want = (id: Section["id"]) =>
		Math.max(
			BROWSE_SHOWN[id],
			kept.find((section) => section.id === id)?.rows.length ?? 0,
		);
	const two = filter.group === "all" && !filter.q && !filter.creator;
	const page = await rowsFrom(browse, filter, 0, want(two ? "first" : "one"));
	const counts =
		filter.q || filter.creator
			? await browse(
					{
						group: "all",
						platform: filter.platform,
						days: filter.days,
						sort: filter.sort,
					},
					0,
					1,
				)
			: page;
	if (!two)
		return {
			page,
			counts,
			sections: [{ id: "one", from: 0, total: page.total, rows: page.rows }],
		};
	const rest = page.total - page.first;
	const after =
		rest > 0
			? await rowsFrom(browse, filter, page.first, want("rest"))
			: undefined;
	return {
		page,
		counts,
		sections: [
			{
				id: "first",
				from: 0,
				total: page.first,
				rows: page.rows.slice(0, page.first),
			},
			{ id: "rest", from: page.first, total: rest, rows: after?.rows ?? [] },
		],
	};
}

/** What 더 보기 asks for next; nothing when the part is all shown. */
export function moreOf(section: Section) {
	const offset = section.from + section.rows.length;
	const limit = Math.min(
		BROWSE_SHOWN.more,
		section.from + section.total - offset,
	);
	return limit > 0 ? { offset, limit } : undefined;
}

/** Rows read in two requests may hold one post twice when the list changed between them. */
export function joined(rows: readonly BrowseRow[], next: readonly BrowseRow[]) {
	const seen = new Set(rows.map((row) => row.id));
	return [...rows, ...next.filter((row) => !seen.has(row.id))];
}
