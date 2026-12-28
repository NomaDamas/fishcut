// Followed accounts of reference discovery (glossary 팔로우 계정): a YouTube, Instagram or TikTok account the person
// registered so its new videos arrive as reference candidates (like an RSS subscription). Nothing here follows the account
// on the service. This file holds the shape, the limits and the reading of what a person typed or pasted; the readers
// are `youtube-feed.ts` (the channel's public Atom feed) and `instagram-follow.ts` (Graph API Business Discovery). TikTok
// has no reader: there is no official way to read another account, so the person adds its videos with `discover import`.
import type { DiscoveryCandidate, DiscoveryPlatform } from "./index.ts";

/** Most accounts one daemon follows. */
export const FOLLOW_MAX_ACCOUNTS = 50;
/** Unsaved candidates kept per account (newest first); saved ones are never dropped by this. */
export const FOLLOW_KEEP_PER_ACCOUNT = 30;
/** Candidate ids remembered per account, so a video that was already announced is not announced as new again. */
export const FOLLOW_SEEN_LIMIT = 200;
/** A running daemon reads each YouTube account again when its last attempt is older than this. */
export const FOLLOW_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** After a failed read the next automatic read waits this long. */
export const FOLLOW_RETRY_MS = 60 * 60 * 1000;

/** `evidence.source` and `api_data.provider` of candidates read from a YouTube channel feed. */
export const YOUTUBE_FEED_PROVIDER = "youtube-channel-feed";
/** `evidence.source` and `api_data.provider` of candidates read through Graph API Business Discovery. */
export const INSTAGRAM_FOLLOW_PROVIDER = "instagram-business-discovery";

/**
 * Who saw a candidate's own numbers (`metrics`): a service, through its API or its channel feed, or else an 외부 관측 (an
 * agent's or a person's research, an imported link), which is never shown as the service's (YouTube Developer Policies
 * III.C.5, III.E.4.h). `source` is the provider's id or what the observation names itself.
 */
export function numbersSource({
	api_data,
	evidence,
}: Pick<DiscoveryCandidate, "api_data" | "evidence">): {
	external: boolean;
	source: string;
} {
	// an API that filled only other fields gave no number
	if (api_data?.fields.includes("metrics"))
		return { external: false, source: api_data.provider };
	return {
		external: evidence.source !== YOUTUBE_FEED_PROVIDER,
		source: evidence.source,
	};
}

export interface FollowedAccount {
	/** `<platform>:<account_id>`. */
	id: string;
	platform: DiscoveryPlatform;
	/** A YouTube channel id (UC...), or the lowercase Instagram or TikTok username. */
	account_id: string;
	/** The name the service gave (YouTube feed author, Instagram `name`); null until the first read. */
	name: string | null;
	/** The account's public page, for the open link. */
	profile_url: string;
	created_at: string;
	/**
	 * The last read that worked (YouTube, Instagram), or the last time a person marked the account checked by hand
	 * (TikTok, which is never read).
	 */
	checked_at: string | null;
	/** The last read attempt, whether it worked or not (decides when the daemon reads again). */
	attempted_at: string | null;
	/** Candidates the last read announced as new. */
	added: number;
	/** Why the last read failed; null after a read that worked. Words only, never a token. */
	error: { code: string; message: string; at: string } | null;
	/** Candidate ids already announced as new. */
	seen: string[];
}

/** What the screen and CLI see of an account (the seen-id list stays inside). */
export interface FollowedAccountView extends Omit<FollowedAccount, "seen"> {
	/** `feed`: the daemon reads it by itself. `business_discovery`: a person's refresh reads it. `manual`: never read. */
	mode: "feed" | "business_discovery" | "manual";
	/** A refresh can run now (Instagram needs a connected Instagram channel; TikTok's "refresh" only marks it checked). */
	ready: boolean;
	/** Candidates held for this account. */
	candidates: number;
	/** When the daemon reads it next (feed accounts only). */
	next_auto_at: string | null;
}

export type FollowErrorCode =
	| "bad_target"
	| "platform_required"
	| "needs_channel_id"
	| "not_found"
	| "not_professional"
	| "not_connected"
	| "token_rejected"
	| "scope_missing"
	| "rate_limited"
	| "unreachable"
	| "bad_response"
	| "refused"
	| "canceled"
	| "unsupported";

/** A reading failure whose words are safe to show: no token, no address with a key, none of the service's own text. */
export class FollowError extends Error {
	constructor(
		readonly code: FollowErrorCode,
		message: string,
	) {
		super(message);
		this.name = "FollowError";
	}
}

export const accountKey = (platform: DiscoveryPlatform, accountId: string) =>
	`${platform}:${accountId}`;

/** A YouTube channel id: `UC` and 22 URL-safe characters. */
export const YOUTUBE_CHANNEL_ID = /^UC[\w-]{22}$/;
/** Instagram usernames: letters, digits, dots and underscores, at most 30. The one rule; the Graph client reads it from here. */
export const INSTAGRAM_USERNAME = /^[A-Za-z0-9._]{1,30}$/;
/** YouTube @handles: 3 to 30 word characters, dots and hyphens. The one rule; the Data API lookup reads it from here. */
export const YOUTUBE_HANDLE = /^[\w.-]{3,30}$/;
const TIKTOK_USER = /^[A-Za-z0-9._]{1,24}$/;
/** First path segments of instagram.com that are pages, not accounts. */
const INSTAGRAM_RESERVED = new Set([
	"p",
	"reel",
	"reels",
	"tv",
	"stories",
	"explore",
	"accounts",
	"direct",
	"about",
	"legal",
	"developer",
	"web",
	"challenge",
	"emails",
	"oauth",
	"graphql",
	"api",
]);

/** What a person is told when a YouTube @handle cannot be looked up (the lookup is the Data API's, which needs the key). */
export const HANDLE_NEEDS_KEY =
	"@핸들 링크는 YouTube Data API 키가 있어야 채널을 찾을 수 있습니다(설정 > API 키). 키 없이는 채널 링크(youtube.com/channel/UC...)를 붙여 넣어 주세요";

export type FollowTarget =
	| {
			platform: DiscoveryPlatform;
			account_id: string;
			profile_url: string;
			handle?: undefined;
	  }
	/** A YouTube `@handle`: it names no channel id by itself and needs a lookup (`YoutubeDataApiProvider.channelIdForHandle`). */
	| {
			platform: "youtube";
			handle: string;
			account_id?: undefined;
			profile_url?: undefined;
	  };

export const profileUrl = (platform: DiscoveryPlatform, accountId: string) =>
	platform === "youtube"
		? `https://www.youtube.com/channel/${accountId}`
		: platform === "instagram"
			? `https://www.instagram.com/${accountId}/`
			: `https://www.tiktok.com/@${accountId}`;

const accountTarget = (
	platform: DiscoveryPlatform,
	id: string,
): FollowTarget => ({
	platform,
	account_id: id,
	profile_url: profileUrl(platform, id),
});

function instagramUser(name: string): FollowTarget {
	if (
		!INSTAGRAM_USERNAME.test(name) ||
		INSTAGRAM_RESERVED.has(name.toLowerCase())
	)
		throw new FollowError(
			"bad_target",
			"Instagram 계정 이름이나 프로필 링크(instagram.com/계정)가 필요합니다",
		);
	return accountTarget("instagram", name.toLowerCase());
}
function tiktokUser(name: string): FollowTarget {
	if (!TIKTOK_USER.test(name))
		throw new FollowError(
			"bad_target",
			"TikTok 계정 이름이나 프로필 링크(tiktok.com/@계정)가 필요합니다",
		);
	return accountTarget("tiktok", name.toLowerCase());
}

/**
 * Reads what a person typed or pasted: a profile link, a YouTube channel link (`/channel/UC...` or the feed address), a
 * bare YouTube channel id, or `@name` with the platform given. A YouTube `@handle` link comes back as `{handle}` because
 * the feed is addressed by channel id. A video link is refused: it names a video, and its channel cannot be told without
 * reading the page. Same strictness as `normalizeDiscoveryUrl`: http(s) only, no credentials, no port, never followed.
 */
export function parseFollowTarget(
	input: unknown,
	platform?: DiscoveryPlatform,
): FollowTarget {
	if (typeof input !== "string" || input.length > 500)
		throw new FollowError("bad_target", "계정 링크나 이름이 필요합니다");
	const typed = input.trim();
	if (!typed || /\s/.test(typed))
		throw new FollowError("bad_target", "계정 링크나 이름이 필요합니다");
	// a pasted address without its scheme (instagram.com/example)
	const text = /^(?:www\.|m\.)?(?:youtube|instagram|tiktok)\.com\//i.test(typed)
		? `https://${typed}`
		: typed;
	if (/^UC[\w-]{22}$/.test(text) && (!platform || platform === "youtube"))
		return accountTarget("youtube", text);
	if (text.startsWith("@") || !/^[a-z]+:/i.test(text)) {
		const name = text.replace(/^@/, "");
		if (!platform)
			throw new FollowError(
				"platform_required",
				"@이름만으로는 서비스를 알 수 없습니다. 프로필 링크를 붙여 넣거나 서비스를 지정해 주세요",
			);
		if (platform === "instagram") return instagramUser(name);
		if (platform === "tiktok") return tiktokUser(name);
		if (!YOUTUBE_HANDLE.test(name))
			throw new FollowError("bad_target", "YouTube 핸들이 올바르지 않습니다");
		return { platform: "youtube", handle: name };
	}
	let u: URL;
	try {
		u = new URL(text);
	} catch {
		throw new FollowError("bad_target", "올바른 링크가 아닙니다");
	}
	if (
		!["https:", "http:"].includes(u.protocol) ||
		u.username ||
		u.password ||
		u.port
	)
		throw new FollowError(
			"bad_target",
			"사용자 정보나 포트가 없는 공개 http(s) 링크만 받습니다",
		);
	const host = u.hostname.toLowerCase();
	const segments = u.pathname.split("/").filter(Boolean);
	if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(host)) {
		if (platform && platform !== "youtube")
			throw new FollowError("bad_target", "선택한 서비스와 링크가 다릅니다");
		const [first = "", second = ""] = segments;
		if (first === "channel" && YOUTUBE_CHANNEL_ID.test(second))
			return accountTarget("youtube", second);
		const feed = u.searchParams.get("channel_id") ?? "";
		if (
			segments.join("/") === "feeds/videos.xml" &&
			YOUTUBE_CHANNEL_ID.test(feed)
		)
			return accountTarget("youtube", feed);
		if (first.startsWith("@") && YOUTUBE_HANDLE.test(first.slice(1)))
			return { platform: "youtube", handle: first.slice(1) };
		throw new FollowError(
			"needs_channel_id",
			"채널 링크(youtube.com/channel/UC...)나 @핸들 링크가 필요합니다. 영상, 재생목록, 옛 /c/ 와 /user/ 링크는 채널을 알 수 없어 받지 않습니다",
		);
	}
	if (["instagram.com", "www.instagram.com"].includes(host)) {
		if (platform && platform !== "instagram")
			throw new FollowError("bad_target", "선택한 서비스와 링크가 다릅니다");
		const [name = "", ...rest] = segments;
		if (!name || rest.length > 1 || (rest.length === 1 && rest[0] !== "reels"))
			throw new FollowError(
				"bad_target",
				"Instagram 프로필 링크(instagram.com/계정)가 필요합니다. 릴스나 게시물 링크는 받지 않습니다",
			);
		return instagramUser(name);
	}
	if (["tiktok.com", "www.tiktok.com", "m.tiktok.com"].includes(host)) {
		if (platform && platform !== "tiktok")
			throw new FollowError("bad_target", "선택한 서비스와 링크가 다릅니다");
		const [name = "", ...rest] = segments;
		if (!name.startsWith("@") || rest.length > 0)
			throw new FollowError(
				"bad_target",
				"TikTok 프로필 링크(tiktok.com/@계정)가 필요합니다. 영상 링크는 받지 않습니다",
			);
		return tiktokUser(name.slice(1));
	}
	throw new FollowError(
		"bad_target",
		"YouTube 채널, Instagram 프로필, TikTok 프로필 링크만 받습니다",
	);
}

/**
 * The account a candidate's video belongs to, as `FollowedAccount.id` and the link 팔로우 takes, or undefined when the
 * candidate does not say it: a followed account's own candidate, a YouTube video whose channel the Data API gave, a TikTok
 * video (its link names the account). An Instagram reel's link names no account.
 */
export function candidateAccount(
	c: Pick<DiscoveryCandidate, "account" | "channel_url" | "platform" | "url">,
): { id: string; url: string } | undefined {
	const name =
		c.platform === "tiktok"
			? /\/@([^/]+)\/video\//.exec(c.url)?.[1]
			: undefined;
	const link =
		c.account !== undefined
			? profileUrl(c.platform, c.account.slice(c.platform.length + 1))
			: (c.channel_url ?? (name && profileUrl("tiktok", name)));
	if (!link) return undefined;
	try {
		const to = parseFollowTarget(link, c.platform);
		return to.account_id === undefined
			? undefined
			: { id: accountKey(to.platform, to.account_id), url: to.profile_url };
	} catch {
		return undefined;
	}
}

/** Does a stored row look like an account? Used to read the file leniently: a bad row is dropped, not the whole file. */
export function readAccount(value: unknown): FollowedAccount | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const v = value as Record<string, unknown>;
	const platform = v.platform;
	if (
		(platform !== "youtube" &&
			platform !== "instagram" &&
			platform !== "tiktok") ||
		typeof v.account_id !== "string" ||
		typeof v.created_at !== "string"
	)
		return null;
	const id = accountKey(platform, v.account_id);
	if (v.id !== id) return null;
	const text = (x: unknown) => (typeof x === "string" ? x : null);
	const error = v.error as Record<string, unknown> | null | undefined;
	return {
		id,
		platform,
		account_id: v.account_id,
		name: text(v.name),
		profile_url: profileUrl(platform, v.account_id),
		created_at: v.created_at,
		checked_at: text(v.checked_at),
		attempted_at: text(v.attempted_at),
		added: typeof v.added === "number" && v.added >= 0 ? v.added : 0,
		error:
			error &&
			typeof error.code === "string" &&
			typeof error.message === "string" &&
			typeof error.at === "string"
				? { code: error.code, message: error.message, at: error.at }
				: null,
		seen: Array.isArray(v.seen)
			? v.seen
					.filter((s): s is string => typeof s === "string")
					.slice(-FOLLOW_SEEN_LIMIT)
			: [],
	};
}

/** What one read of an account gives: the name the service uses, the candidates, and what could not be read. */
export interface FollowRead {
	name: string | null;
	candidates: DiscoveryCandidate[];
	warnings: string[];
}
