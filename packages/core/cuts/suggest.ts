// Cut suggestions from a transcript (glossary 잘라 낼 구간 제안, #672): silence, 군말 and 다시 말한 구간 as spans of the
// asset's own time. Pure: words in, suggestions out. The numbers and the filler list live in rules.json.
// Silence is the gap between heard words (and before the first, after the last) that reaches `silence.min_us`;
// the cut leaves `keep_us` of room on each side of the speech. A filler is a heard word that is in `fillers`;
// the words of `when_paused` count only beside a pause (그 is a real word too). A retake is a sentence said again
// right after: the earlier take is the suggestion. An exact repeat, or a later take that continues the earlier
// one, can be picked; a repeat that differs in a number, a negation or other words is only shown.
import rules from "./rules.json" with { type: "json" };
import type { BlockedReason, CutSuggestion } from "./types.ts";

export const CUT_RULES = rules;

/** One heard word on the asset's clock (the alignment provider's HeardWord). */
export interface TimedWord {
	readonly text: string;
	readonly start_us: number;
	readonly end_us: number;
}

const NOISE = /[\p{P}\p{S}\s]/gu;
const normalize = (text: string): string =>
	text.replace(NOISE, "").toLowerCase();

const ALWAYS = new Set(rules.fillers.always);
const PAUSED = new Set(rules.fillers.when_paused);
const NEGATIONS = rules.negations;

interface Sentence {
	readonly words: readonly TimedWord[];
	/** The compared text: normalized, fillers left out. */
	readonly chars: string;
	readonly start_us: number;
	readonly end_us: number;
}

function sentences(words: readonly TimedWord[]): Sentence[] {
	const out: Sentence[] = [];
	let cur: TimedWord[] = [];
	const flush = () => {
		const spoken = cur.filter((w) => !ALWAYS.has(normalize(w.text)));
		const first = cur[0];
		const last = cur.at(-1);
		if (first && last && spoken.length > 0)
			out.push({
				words: spoken,
				chars: spoken.map((w) => normalize(w.text)).join(""),
				start_us: first.start_us,
				end_us: last.end_us,
			});
		cur = [];
	};
	for (const [i, w] of words.entries()) {
		const prev = words[i - 1];
		if (prev && w.start_us - prev.end_us >= rules.retake.sentence_gap_us)
			flush();
		cur.push(w);
		const last = w.text.trim().at(-1);
		if (last && rules.sentence_end.includes(last)) flush();
	}
	flush();
	return out;
}

/** Edit distance over characters, as a ratio of the longer text (1 = same). */
export function similarity(a: string, b: string): number {
	const x = [...a];
	const y = [...b];
	if (x.length === 0 && y.length === 0) return 1;
	let row = Array.from({ length: y.length + 1 }, (_, j) => j);
	for (let i = 1; i <= x.length; i++) {
		const next = [i];
		for (let j = 1; j <= y.length; j++)
			next[j] = Math.min(
				(row[j] ?? 0) + 1,
				(next[j - 1] ?? 0) + 1,
				(row[j - 1] ?? 0) + (x[i - 1] === y[j - 1] ? 0 : 1),
			);
		row = next;
	}
	return 1 - (row[y.length] ?? 0) / Math.max(x.length, y.length);
}

const digitsOf = (s: string): string => s.replace(/\D/g, "");
const negationsIn = (s: string): number =>
	NEGATIONS.reduce((n, w) => n + s.split(w).length - 1, 0);

function blockedReason(a: string, b: string): BlockedReason {
	if (digitsOf(a) !== digitsOf(b)) return "number";
	if (negationsIn(a) !== negationsIn(b)) return "negation";
	return "differs";
}

export interface SuggestRange {
	readonly in_us: number;
	readonly out_us: number;
}

/** Suggestions for the words inside `range`, in time order, with ids `c1`, `c2`, ... */
export function suggestCuts(
	allWords: readonly TimedWord[],
	range: SuggestRange,
): CutSuggestion[] {
	const words = allWords
		.filter((w) => w.end_us > range.in_us && w.start_us < range.out_us)
		.map((w) => ({
			text: w.text,
			start_us: Math.max(w.start_us, range.in_us),
			end_us: Math.min(w.end_us, range.out_us),
		}));
	const found: Omit<CutSuggestion, "id">[] = [];
	const s = rules.silence;
	const add = (
		kind: CutSuggestion["kind"],
		from_us: number,
		to_us: number,
		words: readonly string[],
		extra: Partial<CutSuggestion> = {},
	) => {
		if (to_us > from_us)
			found.push({ kind, from_us, to_us, words, selectable: true, ...extra });
	};
	// silence suggestions shorter than the smallest cut are no use
	const addSilence = (from: number, to: number, beside: readonly string[]) => {
		if (to - from >= s.min_cut_us) add("silence", from, to, beside);
	};

	// silence: before the first word, between words, after the last
	const first = words[0];
	const last = words.at(-1);
	if (first && last) {
		if (first.start_us - range.in_us >= s.min_us)
			addSilence(range.in_us, first.start_us - s.keep_us, [first.text]);
		for (const [i, w] of words.entries()) {
			const next = words[i + 1];
			if (next && next.start_us - w.end_us >= s.min_us)
				addSilence(w.end_us + s.keep_us, next.start_us - s.keep_us, [
					w.text,
					next.text,
				]);
		}
		if (range.out_us - last.end_us >= s.min_us)
			addSilence(last.end_us + s.keep_us, range.out_us, [last.text]);
	}

	// fillers
	for (const [i, w] of words.entries()) {
		const n = normalize(w.text);
		const prevEnd = words[i - 1]?.end_us ?? range.in_us;
		const nextStart = words[i + 1]?.start_us ?? range.out_us;
		const paused =
			w.start_us - prevEnd >= rules.fillers.pause_us ||
			nextStart - w.end_us >= rules.fillers.pause_us;
		if (ALWAYS.has(n) || (PAUSED.has(n) && paused))
			add("filler", w.start_us, w.end_us, [w.text]);
	}

	// retakes: a sentence said again within the next few sentences
	const list = sentences(words);
	const r = rules.retake;
	for (const [i, a] of list.entries()) {
		if (a.chars.length < r.min_chars) continue;
		for (let k = 1; k <= r.look_ahead; k++) {
			const b = list[i + k];
			if (!b || b.start_us - a.end_us > r.max_gap_us) break;
			const same = a.chars === b.chars;
			const continues = !same && b.chars.startsWith(a.chars);
			const near =
				!same && !continues && similarity(a.chars, b.chars) >= r.min_similarity;
			if (!same && !continues && !near) continue;
			const to = Math.max(a.end_us, b.start_us - s.keep_us);
			add(
				"retake",
				a.start_us,
				to,
				a.words.map((w) => w.text),
				{
					kept_words: b.words.map((w) => w.text),
					selectable: !near,
					...(near ? { blocked: blockedReason(a.chars, b.chars) } : {}),
				},
			);
			break;
		}
	}

	return found
		.sort((x, y) => x.from_us - y.from_us || x.to_us - y.to_us)
		.map((f, i) => ({ ...f, id: `c${i + 1}` }));
}
