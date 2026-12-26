// One syllable counter and length estimate (#825). The planner's estimated timing and the tempo fit after
// synthesis both call these, so a planned 45 s cannot become 66 s because two places counted differently.
import rules from "./rules.json" with { type: "json" };

export const SPEECH_RULES = rules;

export type LanguageRules = (typeof rules.languages)["ko"];

export function languageRules(language: string): LanguageRules {
	const r = (rules.languages as { [lang: string]: LanguageRules })[language];
	if (!r) throw new Error(`no speech rules for language "${language}"`);
	return r;
}

/**
 * The planning estimate of a language's speaking speed (syllables per second, rules.json `estimate_rate`, #1675):
 * what the planner lays words out at before there is narration. A narration is made at the rate of its voice preset,
 * style or job (`narrationRate` in voice-presets.ts), and only a model without a preset falls back to this.
 */
export function estimateRate(language: string): number {
	return languageRules(language).estimate_rate;
}

/** Syllables of one Latin-script word. Short all-caps words are read letter by letter (AI, GPT, MCP). */
export function englishWordSyllables(word: string): number {
	if (/^[A-Z]{2,5}$/.test(word))
		return [...word].reduce((n, ch) => n + (ch === "W" ? 3 : 1), 0);
	const w = word.toLowerCase().replace(/[^a-z]/g, "");
	if (!w) return 0;
	const groups = w.match(/[aeiouy]+/g)?.length ?? 0;
	let n = groups;
	// silent final e (make, code) but not "-le" after a consonant (simple, table)
	if (w.length > 2 && w.endsWith("e") && !/[^aeiouy]le$/.test(w) && n > 1)
		n -= 1;
	// "-ed" after a consonant other than t/d is not its own syllable (used, played)
	if (/[^aeiouytd]ed$/.test(w) && n > 1) n -= 1;
	return Math.max(1, n);
}

/** Estimated spoken syllables of a text in the language. Hangul syllables count 1 each. */
export function estimateSyllables(text: string, language: string): number {
	const r = languageRules(language);
	let n = 0;
	n += text.match(/[가-힣]/g)?.length ?? 0;
	for (const word of text.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) ?? [])
		n += englishWordSyllables(word);
	n += (text.match(/[0-9]/g)?.length ?? 0) * r.digit_syllables;
	return n;
}

/** Estimated length of one line at `rate` syllables per second, in µs (at least one frame of 30 fps). */
export function estimateLineUs(
	text: string,
	language: string,
	rate = estimateRate(language),
): number {
	return Math.max(
		33_334,
		Math.round((estimateSyllables(text, language) / rate) * 1e6),
	);
}

/** Estimated narration length: the lines joined with the standard gap, in µs. */
export function estimateNarrationUs(
	lines: readonly string[],
	language: string,
	rate = estimateRate(language),
): number {
	if (lines.length === 0) return 0;
	return (
		lines.reduce((sum, t) => sum + estimateLineUs(t, language, rate), 0) +
		rules.gap_us * (lines.length - 1)
	);
}

/**
 * Tempo (>1 speeds up) that makes clips of the given raw lengths, joined with the gap, read at `rate`
 * syllables per second. Same formula as the previous TTS tightening, with the shared syllable counter.
 */
export function tempoForRate(
	texts: readonly string[],
	clipUs: readonly number[],
	language: string,
	rate: number,
): number {
	const raw =
		clipUs.reduce((a, b) => a + b, 0) + rules.gap_us * (clipUs.length - 1);
	const syl = estimateSyllables(texts.join(" "), language);
	if (syl <= 0 || raw <= 0) return 1;
	const t = (rate * raw) / 1e6 / syl;
	return Math.min(rules.tempo.max, Math.max(rules.tempo.min, t));
}

export interface EstimatedWordTime {
	readonly start_us: number;
	readonly end_us: number;
}

/**
 * Planned word times before there is narration: lines one after another from `start_us` with the standard
 * gap, each line as long as estimateLineUs, its words sharing that length by their syllables (a word with no
 * syllables, e.g. punctuation, still gets one share). Same counter as the tempo fit, so the plan and the
 * synthesized narration agree on the length (#825).
 */
export function estimateWordTimes(
	lines: readonly {
		readonly words: readonly { id: string; text: string }[];
		readonly text: string;
	}[],
	language: string,
	rate = estimateRate(language),
	start_us = 0,
): Map<string, EstimatedWordTime> {
	const out = new Map<string, EstimatedWordTime>();
	let cursor = start_us;
	lines.forEach((line, i) => {
		if (i > 0) cursor += rules.gap_us;
		const lineUs = estimateLineUs(line.text, language, rate);
		const shares = line.words.map((w) =>
			Math.max(1, estimateSyllables(w.text, language)),
		);
		const total = shares.reduce((a, b) => a + b, 0);
		let at = cursor;
		line.words.forEach((w, k) => {
			const len = Math.round((lineUs * (shares[k] ?? 1)) / Math.max(1, total));
			const end = k === line.words.length - 1 ? cursor + lineUs : at + len;
			out.set(w.id, { start_us: at, end_us: Math.max(at + 1, end) });
			at = end;
		});
		cursor += lineUs;
	});
	return out;
}
