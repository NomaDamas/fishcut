// What a word search of 레퍼런스 찾기 sends (#2660): the screen's period stands for the search's, and TikTok's trends
// take a week or a month only.
import {
	type DiscoveryPeriod,
	INSTAGRAM_HASHTAG_PROVIDER,
	TIKTOK_TRENDS_PROVIDER,
} from "@fishcut/core/discovery";

export type SearchService = "youtube" | "instagram" | "tiktok";

/** The provider a search names; none for YouTube, where the daemon picks. */
export const SEARCH_PROVIDERS: Record<SearchService, string | undefined> = {
	youtube: undefined,
	instagram: INSTAGRAM_HASHTAG_PROVIDER,
	tiktok: TIKTOK_TRENDS_PROVIDER,
};

export function periodOf(
	days: number | undefined,
	service: SearchService,
): DiscoveryPeriod {
	if (service === "tiktok") return days === 7 ? "week" : "month";
	return days === 7
		? "week"
		: days === 30
			? "month"
			: days === 90
				? "quarter"
				: "all";
}

/** What a section of found videos says it was searched over. */
export const PERIOD_WORDS: Record<DiscoveryPeriod, string> = {
	week: "최근 7일",
	month: "최근 30일",
	quarter: "최근 90일",
	year: "최근 1년",
	all: "전체 기간",
};

/** The button that searches again over `period`. */
export const againLabel = (period: DiscoveryPeriod): string =>
	`${PERIOD_WORDS[period]}${period === "all" ? "으로" : "로"} 다시 찾기`;
