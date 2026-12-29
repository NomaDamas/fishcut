// What a person wrote in 레퍼런스 찾기's one input (#2660): a video link is kept, an account link is followed, any other
// link is refused with the reason, and words are searched. Which address is what is core's rule, the daemon's own, so
// the screen never sends a link the daemon would not take.
import { discoveryIdOfUrl, isShareLink } from "@fishcut/core/discovery";
import { BROWSE_LIMITS } from "@fishcut/core/discovery/browse";
import { FollowError, parseFollowTarget } from "@fishcut/core/discovery/follow";

export type Typed =
	| { kind: "empty" }
	| { kind: "video"; url: string }
	| { kind: "account"; url: string }
	| { kind: "refused"; reason: string }
	| { kind: "words"; words: string };

/** An address: with its scheme, or starting with a site a person copies links from. */
const LINK =
	/^(?:https?:\/\/|(?:www\.|m\.|mobile\.)?(?:youtube\.com|youtu\.be|instagram\.com|tiktok\.com|x\.com|twitter\.com|reddit\.com|linkedin\.com|facebook\.com)\/)\S*$/i;
const LINK_INSIDE =
	/https?:\/\/|(?:instagram\.com|tiktok\.com|youtube\.com|youtu\.be)\//i;

export const ONE_LINK = "링크는 하나만, 다른 말 없이 넣으세요.";

/** Services whose links cannot be kept yet, by the end of their host. */
const NOT_YET: readonly (readonly [RegExp, string])[] = [
	[/(^|\.)(x|twitter)\.com$/, "X"],
	[/(^|\.)reddit\.com$/, "Reddit"],
	[/(^|\.)linkedin\.com$/, "LinkedIn"],
	[/(^|\.)facebook\.com$/, "Facebook"],
];

const TAKEN =
	"YouTube 영상과 Shorts, Instagram 릴스, TikTok 영상 링크를 담고, 채널과 프로필 링크를 팔로우합니다.";

function refusal(url: string): string {
	if (isShareLink(url))
		return "짧은 공유 링크는 담을 수 없습니다. 영상 페이지의 주소를 붙여 넣으세요.";
	let host = "";
	let path = "";
	try {
		({ hostname: host, pathname: path } = new URL(url));
	} catch {
		return `올바른 링크가 아닙니다. ${TAKEN}`;
	}
	const service = NOT_YET.find(([hosts]) => hosts.test(host.toLowerCase()));
	if (service) return `${service[1]} 링크는 지금 담을 수 없습니다.`;
	if (/(^|\.)instagram\.com$/i.test(host) && /\/(p|tv)\//.test(path))
		return "Instagram의 /p/와 /tv/ 링크는 사진일 수 있어 담지 않습니다. 릴스 주소를 붙여 넣으세요.";
	return `이 링크는 담을 수 없습니다. ${TAKEN}`;
}

/** Why these words are not searched: the daemon takes no longer ones. Undefined when it does. */
export const tooLong = (words: string): string | undefined =>
	words.length > BROWSE_LIMITS.text
		? `찾는 말은 ${BROWSE_LIMITS.text}자까지입니다.`
		: undefined;

export function readInput(text: string): Typed {
	const typed = text.trim();
	if (!typed) return { kind: "empty" };
	if (!/\s/.test(typed) && LINK.test(typed)) {
		const url = /^https?:/i.test(typed) ? typed : `https://${typed}`;
		if (discoveryIdOfUrl(url)) return { kind: "video", url };
		return account(url);
	}
	// a bare channel id is an account as its link is
	if (/^UC[\w-]{22}$/.test(typed)) return { kind: "account", url: typed };
	if (LINK_INSIDE.test(typed)) return { kind: "refused", reason: ONE_LINK };
	const long = tooLong(typed);
	if (long) return { kind: "refused", reason: long };
	return { kind: "words", words: typed };
}

function account(url: string): Typed {
	try {
		parseFollowTarget(url);
		return { kind: "account", url };
	} catch (error) {
		// a YouTube playlist or /c/ link names no channel: core's words say which link does
		return {
			kind: "refused",
			reason:
				error instanceof FollowError && error.code === "needs_channel_id"
					? error.message
					: refusal(url),
		};
	}
}

/** What the input's button says for what is in it. */
export const askLabel = ({ kind }: Typed): string =>
	kind === "video" ? "담기" : kind === "account" ? "팔로우" : "찾기";

/** Two words that differ only in case, composition or runs of space are one (as the daemon keeps them). */
export const sameWord = (a: string, b: string): boolean =>
	normal(a) === normal(b);
const normal = (text: string) =>
	text.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
