// Translation (glossary 번역, #1162): lines of text in one language to lines in another. The request is plain data
// (the lines, the languages, the model); the result has one line per line asked, in order. A provider never sees the
// video document: the daemon job `captions.translate` (apps/server/src/captions-jobs.ts) sends a subtitle track's
// words and puts the answer on a second subtitle track (glossary 이중 언어 자막).
// No provider is registered by default (2026-11-14: no free local translation model is installed on the machines this
// was made on, and a model download is the person's call). A provider module adds one with
// FISHCUT_PROVIDER_MODULES (setup.ts), the way the tests add a fake one (providers/test/fake-translate.ts).
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

/** Most lines one request carries; a subtitle track of a short has far fewer. */
export const MAX_TRANSLATION_LINES = 2000;

export interface TranslationRequest {
	readonly model: ModelEntry;
	/** The lines to translate, in order. A line may hold "\n" (a subtitle of two lines). */
	readonly texts: readonly string[];
	/** Language of the lines (BCP 47, e.g. ko); absent: the provider finds it. */
	readonly from?: string;
	/** Language to translate into (BCP 47, e.g. en). */
	readonly to: string;
}

export interface TranslationResult {
	/** One per requested line, in order. */
	readonly texts: readonly string[];
}

/** Capability "translation". */
export interface Translation {
	translate(
		req: TranslationRequest,
		ctx: RunContext,
	): Promise<TranslationResult>;
}

/** Checks that a provider answered one line per line asked; throws with what came back otherwise. */
export function checkTranslation(
	req: TranslationRequest,
	result: unknown,
): TranslationResult {
	const texts = (result as { texts?: unknown } | null)?.texts;
	if (!Array.isArray(texts) || texts.length !== req.texts.length)
		throw new Error(
			`translation answered ${Array.isArray(texts) ? `${texts.length} lines` : "no lines"} for ${req.texts.length}`,
		);
	for (let i = 0; i < texts.length; i++) {
		if (typeof texts[i] !== "string")
			throw new Error(`translation line ${i + 1} must be a string`);
	}
	return { texts: texts as string[] };
}
