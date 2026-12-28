// What a phone's 레퍼런스 찾기 makes of what is typed and of what the daemon says (#2717): no React, no requests.
import {
	type DiscoveryCandidateView,
	type DiscoveryPlatform,
	discoveryIdOfUrl,
} from "@fishcut/core/discovery";
import { compactCount, dayClockText } from "@/shared/lib";
import type { ProviderState } from "./discover.ts";

/** What the text of the one field is: what 「찾기」 does with it. */
export type FieldText =
	| { kind: "empty" }
	/** A video's link: it is brought in and saved. */
	| { kind: "video"; url: string }
	/** A link, but not one of a video that can be brought. */
	| { kind: "unsupported" }
	| { kind: "search"; query: string };

/** A scheme, `www.`, or a host with a path: nothing a person searches for. */
const LINK =
	/^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)\S*$/i;
/** A video's address as people copy it without its scheme. */
const BARE_VIDEO =
	/^(?:www\.|m\.)?(?:youtube|instagram|tiktok|youtu)\.[a-z]+\//i;

export function fieldText(text: string): FieldText {
	const typed = text.trim();
	if (!typed) return { kind: "empty" };
	const url = BARE_VIDEO.test(typed) ? `https://${typed}` : typed;
	if (discoveryIdOfUrl(url)) return { kind: "video", url };
	return LINK.test(typed)
		? { kind: "unsupported" }
		: { kind: "search", query: typed };
}

export const UNSUPPORTED_LINK =
	"지원하지 않는 링크입니다. YouTube, Instagram 릴스, TikTok 영상 링크만 넣을 수 있습니다.";

/**
 * Why this platform cannot be searched now and what to do on the Mac, or null when it can. `loaded`: the providers have
 * been read, so one that is not there is not connected.
 */
export function providerLine(
	platform: DiscoveryPlatform,
	provider: ProviderState | undefined,
	loaded: boolean,
): string | null {
	const missing =
		platform === "instagram"
			? "Instagram이 연결되지 않았습니다. Mac의 설정에서 해시태그 검색 옵션으로 연결하세요."
			: platform === "tiktok"
				? "TikTok 인기 영상 검색이 연결되지 않았습니다. Mac의 설정에서 연결하세요."
				: null;
	if (!provider) return loaded ? missing : null;
	if (provider.state === "cooldown")
		return provider.retry_at
			? `${provider.name} 검색 한도를 넘었습니다. ${dayClockText(provider.retry_at)}부터 다시 찾을 수 있습니다.`
			: `${provider.name} 검색 한도를 넘었습니다.`;
	if (provider.available && provider.state === "ready") return null;
	if (provider.state === "key_missing")
		return `${provider.name} 키가 없습니다. Mac의 설정에서 넣으세요.`;
	return missing ?? `지금은 ${provider.name} 검색을 쓸 수 없습니다.`;
}

/** The Mac's words for a phone: commas where the Mac's screen has a middle dot. */
export const commaWords = (words: string): string =>
	words.replaceAll(" · ", ", ");

/** "12월 9일" in this year, "2025. 11. 23." before; null when there is no time or a broken one. */
export function dayWords(
	iso: string | null | undefined,
	now = new Date(),
): string | null {
	const at = new Date(iso ?? "");
	if (Number.isNaN(at.getTime())) return null;
	return at.getFullYear() === now.getFullYear()
		? `${at.getMonth() + 1}월 ${at.getDate()}일`
		: `${at.getFullYear()}. ${at.getMonth() + 1}. ${at.getDate()}.`;
}

/** Under a card: 「82만 회, 12월 9일」, and only what is known of it. */
export function cardLine(
	c: Pick<DiscoveryCandidateView, "metrics" | "published_at">,
	now = new Date(),
): string {
	return [
		c.metrics.views === null ? null : `${compactCount(c.metrics.views)} 회`,
		dayWords(c.published_at, now),
	]
		.filter(Boolean)
		.join(", ");
}

/** The longest name the daemon takes from a device (device-requests.ts `deviceProjectName`). */
const NAME_LIMIT = 128;

/**
 * The name of the video made for a candidate: its title with what a name cannot hold taken out, or undefined (the daemon
 * then names it). Cut by code point, so a picture character is not left as half of one.
 */
export function projectNameOf(title: string): string | undefined {
	let name = "";
	for (const char of title.replace(/[/\\]/g, " ").replace(/\s+/g, " ").trim()) {
		if (name.length + char.length > NAME_LIMIT) break;
		name += char;
	}
	return name.trim() || undefined;
}
