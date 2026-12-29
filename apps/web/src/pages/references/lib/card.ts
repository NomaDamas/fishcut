// What a card of 레퍼런스 찾기 says about its post (#2660): its one number, the day, and who saw the number. Pure.
import {
	INSTAGRAM_HASHTAG_PROVIDER,
	TIKTOK_TRENDS_PROVIDER,
} from "@fishcut/core/discovery";
import type { BrowseReaction } from "@fishcut/core/discovery/browse";
import {
	INSTAGRAM_FOLLOW_PROVIDER,
	YOUTUBE_FEED_PROVIDER,
} from "@fishcut/core/discovery/follow";
import { dayClockText, shortCount } from "@/shared/lib";

/** 조회 is said as a count of plays; an unknown number is not said at all. */
export function reactionText({ count, unit }: BrowseReaction): string {
	return unit === "views"
		? `${shortCount(count)}회`
		: `${unit === "upvotes" ? "추천" : "좋아요"} ${shortCount(count)}`;
}

const UNIT_NAMES = { views: "조회", upvotes: "추천", likes: "좋아요" } as const;
const SERVICES: Record<string, string> = {
	[YOUTUBE_FEED_PROVIDER]: "YouTube 피드",
	[INSTAGRAM_FOLLOW_PROVIDER]: "Instagram",
	[INSTAGRAM_HASHTAG_PROVIDER]: "Instagram",
	[TIKTOK_TRENDS_PROVIDER]: "TikTok",
	// youtube.ts names it, but reaches node modules a browser cannot load
	"youtube-data-api": "YouTube",
};

/**
 * The hint of a number: the exact count, who saw it and when. A number no service gave says 외부 관측 and names who did
 * (YouTube Developer Policies III.C.5, III.E.4.h: it must not read as the service's).
 */
export function reactionHint(seen: BrowseReaction): string {
	const who = seen.external
		? `외부 관측(${seen.source})`
		: (SERVICES[seen.source] ?? seen.source);
	return `${UNIT_NAMES[seen.unit]} ${seen.count.toLocaleString("ko-KR")}\n${who}, ${dayClockText(seen.observed_at)}에 본 숫자`;
}

/** 「11. 27.」, with the year before it for another year; empty for an unknown day. */
export function dayText(iso: string | null | undefined, now = new Date()) {
	const day = iso ? new Date(iso) : undefined;
	if (!day || Number.isNaN(day.getTime())) return "";
	const year =
		day.getFullYear() === now.getFullYear() ? "" : `${day.getFullYear()}. `;
	return `${year}${day.getMonth() + 1}. ${day.getDate()}.`;
}

/** A writing, not a video: its card shows its words where a video has its picture. */
export const isWriting = ({ platform }: { platform: string | null }): boolean =>
	platform === "x" || platform === "reddit" || platform === "linkedin";
