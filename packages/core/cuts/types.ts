// Cut suggestions (glossary 잘라 낼 구간 제안, #672): the shapes the `cuts.suggest` job answers and the apply step reads.
// Times are on the asset's own clock (the file's time, like a transcript), not the timeline's, so a suggestion
// stays true when segments of the asset move or are cut again.

/** What kind of part a cut suggestion marks. */
export type CutKind = "silence" | "filler" | "retake";

/** Why a suggestion is shown but cannot be picked. */
export type BlockedReason = "number" | "negation" | "differs";

export interface CutSuggestion {
	/** `c1`, `c2`, ... in time order within one result. */
	readonly id: string;
	readonly kind: CutKind;
	readonly from_us: number;
	readonly to_us: number;
	/** The words it is based on, for the person to judge: the filler, the neighbours of a silence, the take that is repeated. */
	readonly words: readonly string[];
	/** Retake only: the words of the take that stays. */
	readonly kept_words?: readonly string[];
	/** False when the person may only look at it (a retake that differs in a number, a negation or a name). */
	readonly selectable: boolean;
	readonly blocked?: BlockedReason;
}

/** What `cuts.suggest` returns. The document is not changed. */
export interface CutSuggestions {
	readonly segment_id: string;
	readonly asset_id: string;
	/** Hash of the asset file the words were heard in; apply refuses when the asset has changed since. */
	readonly asset_sha256: string;
	readonly range: { readonly in_us: number; readonly out_us: number };
	readonly language: string;
	readonly model: string;
	/** Words the transcriber heard inside the range; 0 means no speech was heard and nothing can be suggested. */
	readonly heard_words: number;
	readonly suggestions: readonly CutSuggestion[];
}
