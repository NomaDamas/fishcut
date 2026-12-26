// Alignment adapter: heard words (transcript with times) -> script word times. Pure; no audio, no document.
//
// Method: character-level longest common subsequence between the script and the transcript (each heard word's
// time spread over its characters), both normalized after the reading dictionary's spoken form (so "API" heard
// as API or as 에이피아이 matches the script's API, and "3만원" matches 삼만원). A script word
// takes the time of its matched characters; a word with none is placed between its neighbours and flagged.
// Then the corrections the provider layer owns:
//   #748  a word start inside a measured silence moves to the end of that silence, and a line's first word
//         never starts before the line's measured sound onset (transcribers stretch it over leading silence)
//   #829  a long pause inside one script word (a silence, or a gap between the heard pieces of the word) is
//         flagged for listening
// And the correction of recorded speech, which has no script (자동 자막, `recordedOnsets`):
//   #1716 the first word after a pause starts where the pause ends (rules.json `recorded_onset`)
import { ProviderError } from "../provider.ts";
import { SPEECH_RULES } from "./estimate.ts";
import {
	READING_DICTIONARY,
	type ReadingDictionary,
	spokenWords,
} from "./readings.ts";
import type { HeardWord } from "./types.ts";

export interface ScriptWordRef {
	readonly id: string;
	readonly text: string;
}

export interface ScriptLineRef {
	readonly id: string;
	readonly words: readonly ScriptWordRef[];
}

export interface Span {
	readonly start_us: number;
	readonly end_us: number;
}

export interface WordTime {
	readonly word_id: string;
	readonly start_us: number;
	readonly end_us: number;
	/** False when no heard character matched and the time was interpolated. */
	readonly matched: boolean;
}

export type FlagCode =
	| "unmatched"
	| "long_pause_in_word"
	| "start_moved_out_of_silence"
	| "start_moved_to_line_onset"
	| "timing_interpolated";

export interface WordFlag {
	readonly word_id: string;
	readonly code: FlagCode;
	readonly message: string;
}

export interface MapOptions {
	readonly language: string;
	/** Measured silences of the audio (same time base as the heard words). */
	readonly silences?: readonly Span[];
	/** Measured sound onset of each line, by line id (same time base). */
	readonly lineOnsets?: { readonly [lineId: string]: number };
	readonly readings?: ReadingDictionary;
	readonly longPauseUs?: number;
	readonly minMatchedRatio?: number;
}

export interface MapResult {
	readonly words: readonly WordTime[];
	readonly flags: readonly WordFlag[];
	readonly matched_ratio: number;
}

export function normalizeWord(text: string): string {
	return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** A spelling anchor for a line break. Ignore surrounding quotes, brackets and sentence punctuation added
 * by ASR, keeping decimal points, thousands separators and symbols such as % and ~ that change a reading. */
function boundarySpelling(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(
			/^[\p{Ps}\p{Pi}"']+|[\p{Pe}\p{Pf}\p{Sentence_Terminal}…,，、:：;；"']+$/gu,
			"",
		);
}

/** Longest common subsequence of two code-point arrays; returns pairs [i, j]. */
function lcs(a: readonly string[], b: readonly string[]): [number, number][] {
	const n = a.length;
	const m = b.length;
	const w = m + 1;
	const table = new Uint32Array((n + 1) * w);
	for (let i = n - 1; i >= 0; i--)
		for (let j = m - 1; j >= 0; j--)
			table[i * w + j] =
				a[i] === b[j]
					? (table[(i + 1) * w + j + 1] as number) + 1
					: Math.max(
							table[(i + 1) * w + j] as number,
							table[i * w + j + 1] as number,
						);
	const pairs: [number, number][] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			pairs.push([i, j]);
			i++;
			j++;
		} else if (
			(table[(i + 1) * w + j] as number) >= (table[i * w + j + 1] as number)
		)
			i++;
		else j++;
	}
	return pairs;
}

export function mapWords(
	lines: readonly ScriptLineRef[],
	heard: readonly HeardWord[],
	options: MapOptions,
): MapResult {
	const readings = options.readings ?? READING_DICTIONARY;
	const longPause = options.longPauseUs ?? SPEECH_RULES.long_pause_us;
	const minRatio = options.minMatchedRatio ?? SPEECH_RULES.min_matched_ratio;
	const silences = options.silences ?? [];

	// script characters -> word index
	const words: { id: string; line: string; first: boolean; chars: number }[] =
		[];
	const scriptChars: string[] = [];
	const scriptOwner: number[] = [];
	for (const line of lines) {
		const forms = spokenWords(
			line.words.map((w) => w.text),
			options.language,
			readings,
		);
		line.words.forEach((word, k) => {
			const chars = [...normalizeWord(forms[k] as string)];
			const index = words.length;
			words.push({
				id: word.id,
				line: line.id,
				first: k === 0,
				chars: chars.length,
			});
			for (const c of chars) {
				scriptChars.push(c);
				scriptOwner.push(index);
			}
		});
	}

	// heard characters with times
	const heardChars: string[] = [];
	const heardTime: Span[] = [];
	const heardOwner: number[] = [];
	const transcript = heard.map((w) => w.text);
	const cuts = [0];
	if (lines.length > 1) {
		// ASR contains no line breaks. When both words around a script line break occur next to each other
		// in the transcript, preserve that boundary so two separately spoken names cannot become a phrase.
		const scriptLines = lines.map((line) =>
			line.words.map((w) => boundarySpelling(w.text)).filter(Boolean),
		);
		// Punctuation-only tokens provide no anchor. Keep transcript indices so a timed punctuation mark
		// does not shift the cut passed to spokenWords.
		const heardTokens = transcript
			.map((text, index) => ({ key: boundarySpelling(text), index }))
			.filter((t) => t.key);
		const rawMatches = new Map(
			lcs(
				scriptLines.flat(),
				heardTokens.map((t) => t.key),
			),
		);
		let offset = 0;
		for (const tokens of scriptLines) {
			const before = rawMatches.get(offset - 1);
			const after = rawMatches.get(offset);
			if (tokens.length && before !== undefined && after === before + 1)
				cuts.push((heardTokens[after] as { index: number }).index);
			offset += tokens.length;
		}
	}
	const heardForms = cuts.flatMap((start, i) =>
		spokenWords(
			transcript.slice(start, cuts[i + 1]),
			options.language,
			readings,
		),
	);
	heard.forEach((h, hi) => {
		const chars = [...normalizeWord(heardForms[hi] as string)];
		const len = Math.max(0, h.end_us - h.start_us);
		chars.forEach((c, k) => {
			heardChars.push(c);
			heardTime.push({
				start_us: h.start_us + (len * k) / chars.length,
				end_us: h.start_us + (len * (k + 1)) / chars.length,
			});
			heardOwner.push(hi);
		});
	});

	const pairs = lcs(scriptChars, heardChars);
	const ratio =
		scriptChars.length === 0 ? 1 : pairs.length / scriptChars.length;
	if (scriptChars.length > 0 && ratio < minRatio)
		throw new ProviderError(
			"timing_unresolved",
			`only ${Math.round(ratio * 100)}% of the script characters were heard (need ${Math.round(minRatio * 100)}%); listen to the audio and check the script`,
		);

	const spans: (Span | undefined)[] = words.map(() => undefined);
	const pieces: Set<number>[] = words.map(() => new Set());
	for (const [si, hi] of pairs) {
		const w = scriptOwner[si] as number;
		const t = heardTime[hi] as Span;
		const cur = spans[w];
		spans[w] = cur
			? {
					start_us: Math.min(cur.start_us, t.start_us),
					end_us: Math.max(cur.end_us, t.end_us),
				}
			: t;
		(pieces[w] as Set<number>).add(heardOwner[hi] as number);
	}

	const flags: WordFlag[] = [];
	const audioEnd = heard.reduce((m, h) => Math.max(m, h.end_us), 0);
	// interpolate unmatched runs between their matched neighbours, by character length
	for (let i = 0; i < words.length; ) {
		if (spans[i]) {
			i++;
			continue;
		}
		let j = i;
		while (j < words.length && !spans[j]) j++;
		const from = i > 0 ? (spans[i - 1] as Span).end_us : 0;
		const to = j < words.length ? (spans[j] as Span).start_us : audioEnd;
		const total = words
			.slice(i, j)
			.reduce((n, w) => n + Math.max(1, w.chars), 0);
		let at = from;
		for (let k = i; k < j; k++) {
			const w = words[k] as (typeof words)[number];
			const len = ((to - from) * Math.max(1, w.chars)) / total;
			spans[k] = { start_us: at, end_us: at + len };
			at += len;
			flags.push({
				word_id: w.id,
				code: "unmatched",
				message: "no heard word matched; time placed between its neighbours",
			});
		}
		i = j;
	}

	// Some recognizers place the opening words of a line entirely before its measured onset. Recover only the
	// inconsistent prefix: use the next matched start in this line, or a later matched end when it is the last word.
	for (const [first, w] of words.entries()) {
		const onset = w.first ? options.lineOnsets?.[w.line] : undefined;
		const span = spans[first] as Span;
		if (onset === undefined || onset <= span.start_us || onset < span.end_us)
			continue;
		let stop = first;
		let until = onset;
		while (words[stop]?.line === w.line) {
			const anchor = spans[stop] as Span;
			const matched = (pieces[stop] as Set<number>).size > 0;
			if (matched && anchor.start_us > onset) {
				until = anchor.start_us;
				break;
			}
			stop++;
			if (matched && anchor.end_us > onset) {
				until = anchor.end_us;
				break;
			}
		}
		if (until <= onset || until - onset < stop - first)
			throw new ProviderError(
				"timing_unresolved",
				`line ${w.line}: measured onset ${onset} µs leaves no supported interval for word ${w.id}`,
			);
		const prefix = words.slice(first, stop);
		const weight = prefix.reduce(
			(sum, word) => sum + Math.max(1, word.chars),
			0,
		);
		let used = 0;
		let start = onset;
		for (const [k, word] of prefix.entries()) {
			used += Math.max(1, word.chars);
			const end =
				onset +
				k +
				1 +
				Math.round(((until - onset - prefix.length) * used) / weight);
			spans[first + k] = { start_us: start, end_us: end };
			flags.push({
				word_id: word.id,
				code: "timing_interpolated",
				message:
					"word timing interpolated from the measured line onset; review the line by ear",
			});
			start = end;
		}
	}

	const out: WordTime[] = [];
	let prevStart = 0;
	words.forEach((w, i) => {
		let { start_us: start, end_us: end } = spans[i] as Span;
		// #748: out of a measured silence
		const inside = silences.find(
			(s) => start >= s.start_us && start < s.end_us && s.end_us < end,
		);
		if (inside) {
			flags.push({
				word_id: w.id,
				code: "start_moved_out_of_silence",
				message: `start moved ${Math.round((inside.end_us - start) / 1000)} ms to the end of a silence`,
			});
			start = inside.end_us;
		}
		// #748: a line's first word does not start before the line's sound onset
		const onset = w.first ? options.lineOnsets?.[w.line] : undefined;
		if (onset !== undefined && start < onset) {
			flags.push({
				word_id: w.id,
				code: "start_moved_to_line_onset",
				message: `start moved ${Math.round((onset - start) / 1000)} ms to the line's sound onset`,
			});
			start = onset;
		}
		start = Math.max(start, prevStart);
		end = Math.max(end, start);
		prevStart = start;
		// #829: long pause inside one script word
		const pause = silences.find(
			(s) =>
				s.start_us > start &&
				s.end_us < end &&
				s.end_us - s.start_us >= longPause,
		);
		const parts = [...(pieces[i] as Set<number>)].sort((a, b) => a - b);
		let gap = 0;
		for (let k = 1; k < parts.length; k++) {
			const a = heard[parts[k - 1] as number] as HeardWord;
			const b = heard[parts[k] as number] as HeardWord;
			gap = Math.max(gap, b.start_us - a.end_us);
		}
		const longest = Math.max(pause ? pause.end_us - pause.start_us : 0, gap);
		if (longest >= longPause)
			flags.push({
				word_id: w.id,
				code: "long_pause_in_word",
				message: `a ${Math.round(longest / 1000)} ms pause inside the word; listen and consider another reading (this video's: readings set)`,
			});
		out.push({
			word_id: w.id,
			start_us: Math.round(start),
			end_us: Math.round(end),
			matched: !flags.some((f) => f.word_id === w.id && f.code === "unmatched"),
		});
	});
	return { words: out, flags, matched_ratio: ratio };
}

/** The rule of `recordedOnsets` (rules.json `recorded_onset`). */
export type RecordedOnsetRules = Pick<
	typeof SPEECH_RULES.recorded_onset,
	"late_us" | "max_shift_us"
>;

/** A heard word that says something: a letter or a digit (a lone mark is not the first word after a pause). */
const SAYS = /[\p{L}\p{N}]/u;

/**
 * #1716: word starts of recorded speech, on the file's clock, against the pauses measured in the same file. For each
 * pause, the first word (with a letter or a digit) that starts at or after the pause's start moves to the pause's end
 * when its start lies inside the pause (the word still ends after it) or up to `late_us` after its end, and the move is
 * at most `max_shift_us` either way. A word is moved once. A start never moves back into or before a word heard ahead
 * of it (a lone mark included), so the words keep their order in time; ends stay. Returns the words in their order
 * (moved ones as new objects) and how many moved. Pure.
 */
export function recordedOnsets<W extends HeardWord>(
	words: readonly W[],
	pauses: readonly Span[],
	rules: RecordedOnsetRules = SPEECH_RULES.recorded_onset,
): { words: W[]; moved: number } {
	const out = [...words];
	const order = words
		.map((w, i) => ({ w, i }))
		.filter((x) => SAYS.test(x.w.text))
		.sort((a, b) => a.w.start_us - b.w.start_us);
	const done = new Set<number>();
	let moved = 0;
	for (const p of [...pauses].sort((a, b) => a.start_us - b.start_us)) {
		const first = order.find((x) => x.w.start_us >= p.start_us);
		if (!first || done.has(first.i)) continue;
		const { w } = first;
		const to = p.end_us;
		const inside = w.start_us < to && to < w.end_us;
		const late = w.start_us >= to && w.start_us - to <= rules.late_us;
		if (!inside && !late) continue;
		if (Math.abs(to - w.start_us) > rules.max_shift_us) continue;
		if (
			words.some(
				(x, j) => j !== first.i && x.start_us <= w.start_us && x.end_us > to,
			)
		)
			continue;
		done.add(first.i);
		if (to === w.start_us) continue;
		out[first.i] = { ...w, start_us: to };
		moved++;
	}
	return { words: out, moved };
}
