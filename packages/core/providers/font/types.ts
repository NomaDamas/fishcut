// FontRecognition (단어장 "폰트 식별"): find font candidates for the lettering in one still image. The request is plain
// data (an absolute image path); the result is a ranked list of candidates. A candidate is a guess, never a fact:
// the daemon keeps them for a person to confirm and does not change the document.
import { isAbsolute } from "node:path";
import type { ModelEntry } from "../catalog.ts";
import { ProviderError, type RunContext } from "../provider.ts";

/** Most candidates one request asks for. */
export const FONT_CANDIDATE_LIMIT = 5;

export interface FontRecognitionRequest {
	readonly model: ModelEntry;
	/** Absolute path of a PNG or JPEG still (it is sent to the service as it is). */
	readonly image: string;
}

export interface FontCandidate {
	readonly name: string;
	/** The service's licence class: free, commercial, or unknown when it did not say. */
	readonly license: "free" | "commercial" | "unknown";
	/** The font's page at the service, when it gave one. */
	readonly url: string | null;
}

export interface FontRecognitionResult {
	/** Best first, as the service ranked them; empty means it found no match. */
	readonly candidates: readonly FontCandidate[];
}

export interface FontRecognition {
	identify(
		req: FontRecognitionRequest,
		ctx: RunContext,
	): Promise<FontRecognitionResult>;
}

/** The image path is absolute and a PNG or JPEG. */
export function checkFontImage(image: string): void {
	if (!isAbsolute(image) || !/\.(png|jpe?g)$/i.test(image))
		throw new ProviderError(
			"bad_request",
			`font recognition needs an absolute .png or .jpg path, got ${image}`,
		);
}
