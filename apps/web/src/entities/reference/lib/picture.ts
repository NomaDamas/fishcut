// The one picture a card of a 레퍼런스 shows, and the web address a link may use. The Mac's and the phone's screens and
// the picture requests share them.
import type { DiscoveryCandidateView } from "@fishcut/core/discovery";

/** A web address as a link may use it, or undefined for anything else. */
export const httpUrl = (value: string | null | undefined) => {
	try {
		const u = new URL(value ?? "");
		return u.protocol === "https:" || u.protocol === "http:"
			? u.href
			: undefined;
	} catch {
		return undefined;
	}
};

/** The picture of a card (glossary 후보 썸네일), or null for "미리보기 없음". */
export interface CardPicture {
	kind: "image" | "video";
	src: string;
}

/**
 * The one picture a candidate's card shows, in this order: the picture address the YouTube API gave (only the allowed
 * YouTube image origin ever gets here; the browser loads it), then the daemon's `preview` (a picture file it holds for an
 * imported Instagram or TikTok link, or the first frame of a downloaded reference, both on this page's own origin).
 * Instagram and TikTok picture servers are never loaded: the page's image policy does not allow them.
 */
export function cardPicture(
	c: Pick<DiscoveryCandidateView, "thumbnail_url" | "preview">,
): CardPicture | null {
	const api = httpUrl(c.thumbnail_url);
	if (api) return { kind: "image", src: api };
	const preview = c.preview;
	if (preview?.url.startsWith("/api/"))
		return { kind: preview.kind, src: preview.url };
	return null;
}
