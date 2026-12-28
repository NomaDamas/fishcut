// The exposure check of a channel (glossary 노출 점검, #2203): account settings on the service that can keep posts from being
// found or shared. No service API we use reads or changes them, so Fishcut only says where each one is and keeps the day the
// person says they looked (`Channel.exposureCheckedAt`). It never claims that a setting is on.
//
// Pure data, no Node import: the settings screen and the CLI read the same list. A service without items has no check.
import type { Platform } from "./types.ts";

export interface ExposureItem {
	readonly id: string;
	/** What the setting lets happen, in the screen's words. */
	readonly label: string;
	/** The way to it in the service's app, in the words of the app's English screens. */
	readonly path: readonly string[];
	/** The names of the switches there. */
	readonly settings: readonly string[];
}

/** Read in the Instagram iPhone app on 2026-12-11 (English). Every switch here is wanted on. */
const INSTAGRAM: readonly ExposureItem[] = [
	{
		id: "search-engines",
		label: "검색 엔진 결과에 사진과 영상 노출",
		path: ["Settings and activity", "Profile privacy"],
		settings: [
			"Allow public photos and videos to appear in search engine results",
		],
	},
	{
		id: "shares",
		label: "게시물과 릴스의 스토리 공유와 리포스트",
		path: ["Settings and activity", "Sharing and reuse"],
		settings: ["Posts and reels to stories", "Reposts on posts and reels"],
	},
	{
		id: "embeds",
		label: "다른 웹사이트에 게시물 넣기",
		path: ["Settings and activity", "Sharing and reuse"],
		settings: ["Website embeds"],
	},
];

const ITEMS: Partial<Record<Platform, readonly ExposureItem[]>> = {
	instagram: INSTAGRAM,
};

/** The items of a service, empty for one without a check. */
export const exposureItems = (platform: string): readonly ExposureItem[] =>
	Object.hasOwn(ITEMS, platform) ? (ITEMS[platform as Platform] ?? []) : [];
