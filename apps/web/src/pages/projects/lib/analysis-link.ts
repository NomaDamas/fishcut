// What a person wrote in 영상 분석's one input before there is an analysis (#2542): a video link starts one, words alone
// are an ordinary conversation. Which addresses are a video is core's rule (`normalizeDiscoveryUrl`), the one 레퍼런스
// 찾기 and the daemon use, so the screen never sends a link the daemon would not know.
import { normalizeDiscoveryUrl } from "@fishcut/core/discovery";
import { ERROR_SENTENCES } from "@/shared/lib/error-sentences.ts";

/** The sentence of the daemon's own refusal: the person reads the same one whoever says it. */
export const UNSUPPORTED_LINK = ERROR_SENTENCES.analysis_link_unsupported;
export const ONE_LINK = "링크를 하나만 넣으세요.";

export type AnalysisLink =
	| { kind: "none" }
	/** `words`: the person wrote more than the link. */
	| { kind: "video"; url: string; words: boolean }
	| { kind: "refused"; message: string };

/**
 * An address in running text. It ends where a Korean particle is attached ("…/reel/abc/를 분석해 줘"), and may lack its
 * scheme when it starts with a site we know ("instagram.com/reel/abc").
 */
const ADDRESS =
	/(?:https?:\/\/|(?<![\w@.-])(?:[\w-]+\.)*(?:instagram\.com|tiktok\.com|youtube\.com|youtu\.be)\/)[^\s<>"'`()[\]{}\u1100-\u11ff\u3000-\u30ff\u3130-\u318f\uac00-\ud7a3]*/giu;
const TRAILING = /[.,!?;:]+$/;

export function readAnalysisLink(text: string): AnalysisLink {
	const found = [...text.matchAll(ADDRESS)].map(([match]) =>
		match.replace(TRAILING, ""),
	);
	if (found.length === 0) return { kind: "none" };
	const urls = new Set<string>();
	for (const address of found) {
		try {
			urls.add(
				normalizeDiscoveryUrl(
					/^https?:/i.test(address) ? address : `https://${address}`,
				).url,
			);
		} catch {
			return { kind: "refused", message: UNSUPPORTED_LINK };
		}
	}
	const [url, second] = urls;
	if (!url) return { kind: "none" };
	if (second) return { kind: "refused", message: ONE_LINK };
	return {
		kind: "video",
		url,
		words: /[\p{L}\p{N}]/u.test(text.replace(ADDRESS, "")),
	};
}
