// How the 지표 page writes numbers and dates. Pure, so the words are tested without a window. A missing number is "미확인"
// at the top and in a picked video, "–" in a cell of the table, and never 0.

import { multipleDigits } from "@fishcut/core/publishing/metrics-report";

export { shortCount } from "@/shared/lib/services.ts";

export const count = (value: number) =>
	Math.round(value).toLocaleString("ko-KR");
export const UNREAD = "미확인";
export const NONE = "–";

/** 평소 대비: `0배`, `0.09배`, `2.4배`, `26배`. */
export function times(multiple: number): string {
	if (multiple === 0) return "0배";
	if (multiple >= 10) return `${count(multiple)}배`;
	return `${multiple.toFixed(multipleDigits(multiple))}배`;
}

/** A percent a service gives (3초 건너뜀, 시청 유지율, 완주율). */
export const percent = (value: number) => `${value.toFixed(1)}%`;
/** What was left at a second, on a curve: a tenth of a percent there is nothing a person can act on. */
export const wholePercent = (value: number) => `${Math.round(value)}%`;
/** 공유 비율, given as a fraction. */
export const shareOf = (fraction: number) =>
	fraction === 0 ? "0%" : `${(fraction * 100).toFixed(2)}%`;
export const seconds = (value: number) => `${value.toFixed(1)}초`;
/** 시청 시간: all the time watched, given in seconds. */
export function duration(total: number): string {
	if (total < 3600) return `${count(total / 60)}분`;
	if (total < 360_000) return `${(total / 3600).toFixed(1)}시간`;
	return `${count(total / 3600)}시간`;
}

export const signed = (value: number, digits = 0) =>
	`${value > 0 ? "+" : ""}${value.toLocaleString("ko-KR", {
		maximumFractionDigits: digits,
	})}`;

export const dateLabel = (value: string | number) =>
	new Date(value).toLocaleDateString("ko-KR", {
		month: "numeric",
		day: "numeric",
	});
export const followerWord = (platform: "youtube" | "instagram" | "tiktok") =>
	platform === "youtube" ? "구독자" : "팔로워";
