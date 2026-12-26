// What the daemon may ask of yt-dlp and of a picture server to put a picture on a TikTok or Instagram card (glossary 후보
// 썸네일, #2229). Pure: no `node:` import, so the rules are one place for the daemon and its tests.
//   - yt-dlp is run once per link only to print the picture's address (`--skip-download --print thumbnail`): no cookies,
//     no login, no video. The link comes last, after `--`, so it can never be read as an option.
//   - That address is fetched only if it is https on the platform's own picture hosts (`THUMBNAIL_CDN_SUFFIXES`), and
//     the bytes are kept only as a picture file (never the address: it is signed and expires).
//   - What yt-dlp or the picture server says is sorted into "this item cannot have a picture" and "this platform is
//     refusing us, stop asking for a while". The words of an error never leave this file: a reason is a code.
/** The platforms whose cards this fetches a picture for. YouTube's card builds its own address; the rest have no source. */
export const THUMBNAIL_PLATFORMS = ["tiktok", "instagram"] as const;
export type ThumbnailPlatform = (typeof THUMBNAIL_PLATFORMS)[number];
export const isThumbnailPlatform = (
	value: unknown,
): value is ThumbnailPlatform =>
	THUMBNAIL_PLATFORMS.includes(value as ThumbnailPlatform);
export const THUMBNAIL_PLATFORM_NAMES: Record<ThumbnailPlatform, string> = {
	tiktok: "TikTok",
	instagram: "Instagram",
};

/** A picture's host must be a name under one of these (`p16-sign.tiktokcdn.com` is, `tiktokcdn.com.evil.example` is not). */
export const THUMBNAIL_CDN_SUFFIXES: Record<
	ThumbnailPlatform,
	readonly string[]
> = {
	tiktok: ["tiktokcdn.com", "tiktokcdn-us.com"],
	instagram: ["cdninstagram.com", "fbcdn.net"],
};

/** The longest picture address read from yt-dlp (signed addresses are long, but not this long). */
const MAX_ADDRESS = 4000;

/**
 * The picture address yt-dlp named, if it is one this may fetch: https, a host under the platform's picture hosts,
 * no user name, no port. Anything else is null: the address is never fetched, whatever else is true of it.
 */
export function checkedThumbnailAddress(
	platform: ThumbnailPlatform,
	value: unknown,
): URL | null {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.length > MAX_ADDRESS ||
		/[\s\p{Cc}]/u.test(value)
	)
		return null;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.username || url.password || url.port)
		return null;
	const host = url.hostname.toLowerCase();
	const onCdn = THUMBNAIL_CDN_SUFFIXES[platform].some((suffix) =>
		host.endsWith(`.${suffix}`),
	);
	return onCdn ? url : null;
}

/** The arguments of the one yt-dlp run per link. The link is last, after `--`. */
export function thumbnailArgs(link: string): string[] {
	return [
		"--ignore-config",
		"--no-playlist",
		"--skip-download",
		"--print",
		"thumbnail",
		"--",
		link,
	];
}

/**
 * The picture address out of what yt-dlp printed: the first non-empty line, nothing else. `NA` (yt-dlp's word for a
 * field the site did not give) and anything that is not an address this may fetch are null.
 */
export function thumbnailFromOutput(
	platform: ThumbnailPlatform,
	stdout: string,
): URL | null {
	const first = stdout
		.split(/\r?\n/u)
		.map((line) => line.trim())
		.find((line) => line !== "");
	if (!first || first === "NA") return null;
	return checkedThumbnailAddress(platform, first);
}

/**
 * Why a fetch failed, as a code. An `item` failure is this link's (private, removed, no picture, a bad answer): ask again
 * after a day. A `pause` is the platform refusing us, said by a status code (a picture server's 429 or 403): every card
 * of that platform waits an hour, because the next card would only be refused too. A `refusal` is the same words judged
 * only from what yt-dlp printed (#2256): one such message is not proof (a logged-out Instagram sometimes sends an empty
 * media response, and yt-dlp uses the same wording for one removed or private post), so it is held against that card
 * for an hour and only a run of them on one platform, with no picture between, pauses the platform.
 */
export type ThumbnailFailure =
	| {
			kind: "item";
			reason:
				| "no_address"
				| "bad_link"
				| "tool_failed"
				| "timeout"
				| "bad_address"
				| "redirect_refused"
				| "fetch_failed"
				| "not_a_picture"
				| "too_large"
				| "store_failed"
				| "gone";
	  }
	| { kind: "pause"; reason: ThumbnailPause }
	| { kind: "refusal"; reason: ThumbnailPause };
export type ThumbnailPause = "rate_limited" | "login_required" | "blocked";

/** Short sentences for a reason code, for a screen or the CLI (no address, no tool output). */
export const THUMBNAIL_REASONS: Record<ThumbnailFailure["reason"], string> = {
	no_address: "yt-dlp가 그림 주소를 주지 않았습니다",
	bad_link: "그 플랫폼의 영상 링크가 아니라 yt-dlp에 넘기지 않았습니다",
	tool_failed: "yt-dlp가 그림 주소를 읽지 못했습니다",
	timeout: "시간 안에 끝나지 않았습니다",
	bad_address: "허용한 그림 서버의 주소가 아닙니다",
	redirect_refused: "다른 서버로 넘기는 응답이라 받지 않았습니다",
	fetch_failed: "그림을 받지 못했습니다",
	not_a_picture: "PNG, JPEG, WebP 그림이 아닙니다",
	too_large: "그림이 5 MB를 넘습니다",
	store_failed: "그림을 저장하지 못했습니다",
	gone: "그 사이 카드가 사라졌습니다",
	rate_limited: "요청이 너무 많다는 답을 받았습니다",
	login_required: "로그인을 요구하는 답을 받았습니다",
	blocked: "요청이 막혔거나 확인을 요구하는 답을 받았습니다",
};

/**
 * What yt-dlp's stderr and exit code say. Matching is on words yt-dlp and the sites use for a refusal of the caller:
 * 429 or a rate limit, a login or cookies wanted, a 403 or a check (challenge, captcha, checkpoint). Words are a guess
 * (yt-dlp says "login required" for one private post too), so this is a `refusal`, not a `pause` (#2256). Anything else
 * that exits non-zero is the link's own failure.
 */
export function classifyToolFailure(stderr: string): ThumbnailFailure {
	const text = stderr.slice(0, 20_000).toLowerCase();
	if (/\b429\b|too many requests|rate[- ]?limit/u.test(text))
		return { kind: "refusal", reason: "rate_limited" };
	if (
		/login required|log ?in|logged in|sign in|--cookies|use cookies|authentication/u.test(
			text,
		)
	)
		return { kind: "refusal", reason: "login_required" };
	if (
		/\b403\b|forbidden|challenge|captcha|checkpoint|blocked|suspicious|verify (?:you|that)/u.test(
			text,
		)
	)
		return { kind: "refusal", reason: "blocked" };
	return { kind: "item", reason: "tool_failed" };
}

/** What a picture server's status says: 429 and 403 are the platform refusing us, the rest is this picture's own. */
export function classifyImageStatus(status: number): ThumbnailFailure {
	if (status === 429) return { kind: "pause", reason: "rate_limited" };
	if (status === 403) return { kind: "pause", reason: "blocked" };
	return { kind: "item", reason: "fetch_failed" };
}
