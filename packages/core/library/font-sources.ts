// Online fonts a text can use (glossary 온라인 글꼴): the list of packages/core/library/font-sources.json, read by the
// 글자 inspector's font list, the CLI `fonts` and the daemon's `fonts/import`, which downloads a font by its id (the
// URL is never taken from a client). Browser safe (data only, no Node imports). An entry is a name, the official page
// and a one-line condition, like the 받는 곳 list (audio-sources.ts).
import data from "./font-sources.json" with { type: "json" };

export type FontProvider = "google" | "noonnu";
export type FontCategory =
	| "gothic"
	| "serif"
	| "handwriting"
	| "display"
	| "monospace";

export interface FontSource {
	id: string;
	/** What the list shows (the provider's own name, Korean for 눈누). */
	name: string;
	/** The family the text asset names (`font_family`) and the project file is called by. */
	family: string;
	provider: FontProvider;
	category: FontCategory;
	/** The provider's popularity order when the list was made (smaller first). */
	rank: number;
	korean: boolean;
	/** The weights the provider serves, multiples of 100. A 눈누 entry is one file with the weight its OS/2 table declares. */
	weights: number[];
	/** 눈누 only: the font file. Google Fonts files come from the css2 API for the family and weight. */
	file?: string;
	/** The official page with the licence, opened in the system browser. */
	page: string;
	/** One line, Korean. */
	condition: string;
}

export const FONT_SOURCES: readonly FontSource[] = data.sources as FontSource[];

export const FONT_PROVIDER_NAMES: Record<FontProvider, string> = {
	noonnu: "눈누",
	google: "Google Fonts",
};

export const fontSource = (id: string): FontSource | undefined =>
	FONT_SOURCES.find((s) => s.id === id);

/** The served weight closest to `weight` (ties go to the heavier one, like pickFont). */
export function nearestWeight(source: FontSource, weight: number): number {
	let best = source.weights[0] ?? 400;
	for (const w of source.weights) {
		const d = Math.abs(w - weight);
		const bd = Math.abs(best - weight);
		if (d < bd || (d === bd && w > best)) best = w;
	}
	return best;
}
