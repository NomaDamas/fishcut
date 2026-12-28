// Reading dictionary (#829, #866). readings.json is the one source: synthesis speaks the spoken form of the text
// (words and phrases, links, numbers with units), and the alignment adapter puts both the script words and the
// heard words through the same function before matching them. It carries the number and unit rules, the letter names
// an all-capital abbreviation is spelled with (`acronyms`, #2193) and the model quirks found by listening; the Korean
// spelling of a name is each video's own reading (`script.readings`, #2193), and `unreadWords` names the Latin-letter
// words of a Korean line that still have none.
import data from "./readings.json" with { type: "json" };

export interface Reading {
	readonly written: string;
	readonly language: string;
	readonly spoken: string;
	readonly status: "ok" | "avoid";
	readonly note?: string;
	/**
	 * Where the written form ends. "word" (the default, every entry of readings.json): an edge made of a letter must not
	 * touch another letter, so 클로드 does not match inside 클로드의... only when no letter follows. "open": a written form
	 * that ends in a Hangul letter may be followed by more Hangul (a particle, an ending): 24시간을 matches the entry
	 * "24시간". The overrides a person makes (a project's or the user's dictionary) are "open", because the written form
	 * they pick is what the reading rules matched (`readingSpans`), and the rules end a counter before its particle.
	 */
	readonly edge?: "word" | "open";
}

export interface NumberUnit {
	readonly unit: string;
	/** What the unit is read as when it differs from how it is written ("%" -> "퍼센트"). */
	readonly spoken?: string;
	/** "attach": 삼만원; "space": 사 주. */
	readonly join: "attach" | "space";
}

/**
 * A `a~b` range before a counter that takes native Korean numerals ("2~3배" -> "두세 배"). Only well-established
 * pairs of neighbouring digits are listed; anything else (2~4개) keeps the unit rule on its end number.
 */
export interface NativeRanges {
	/** "2~3" -> "두세". */
	readonly pairs: { readonly [range: string]: string };
	readonly counters: readonly string[];
	/** A counter followed by one of these is another unit (개월, 달러) and is left alone. */
	readonly except_before: readonly string[];
}

/**
 * A single number before a counter that takes native numerals up to 스물 ("3개" -> "세 개", "20명" -> "스무 명") and Sino-Korean
 * numerals above ("24시간" -> "이십사 시간"). The counter must end the word or be followed by a particle or ending, so a counter
 * that begins another word (개월, 개국, 시간제) is left to the unit rule. #1946
 */
export interface NativeCounters {
	readonly counters: readonly string[];
	/** The numeral before a counter, indexed by the number (1 -> "한", 3 -> "세", 20 -> "스무"). Its last index is the largest native number. */
	readonly numerals: readonly string[];
	/** What may follow the counter without making it part of another word: particles, endings and attached suffixes ("씩", "가", "입니다"). */
	readonly followed_by: readonly string[];
	/** A number right after one of these is an ordinal ("제3장") and is left alone. */
	readonly ordinal_prefix: readonly string[];
}

/**
 * An abbreviation written in capital letters ("AI", "GPU", "HTML") is read by naming its letters one after the other,
 * joined without a space ("에이아이"): the one reading of it that does not depend on the video (#2193). Only a run of
 * `min_letters`..`max_letters` ASCII capitals is one: a longer run is a name written in capitals ("NVIDIA", "GRANTER"),
 * and a word with a digit or a small letter in it is not (4K, H100, SaaS, OpenAI: those are readings each video sets).
 * An entry of the dictionary or a person's reading for the same word is applied first and keeps what it says, the
 * identity reading ("GPU" -> "GPU") included.
 */
export interface AcronymReading {
	/** A capital letter -> its name ("A" -> "에이", "W" -> "더블유"). */
	readonly letters: { readonly [letter: string]: string };
	readonly min_letters: number;
	readonly max_letters: number;
	/**
	 * Capital words that are said as words, not spelled ("RAG" -> 래그, "NASA" -> 나사). The rule leaves them alone, so
	 * they stay without a reading until the video (or the person's dictionary) gives one.
	 */
	readonly as_words: readonly string[];
}

export interface NumberReading {
	readonly digits: readonly string[];
	readonly small_units: readonly string[];
	readonly section_units: readonly string[];
	readonly point: string;
	readonly units: readonly NumberUnit[];
	readonly native_ranges?: NativeRanges;
	readonly native_counters?: NativeCounters;
}

export interface ReadingDictionary {
	/**
	 * What a web search cannot answer: a model quirk found by listening ("Cua" -> "Kua"). The Korean name of a company, a
	 * person or an abbreviation said as a word is not here: the agent looks it up for each video and sets it as that
	 * video's reading (#2193). An abbreviation spelled by its letters is `acronyms`, not an entry.
	 */
	readonly entries: readonly Reading[];
	/** What a URL is read as, per language. */
	readonly links: { readonly [language: string]: string };
	/**
	 * Languages whose lines must not reach the voice model with a Latin-letter word that has no reading (`unreadWords`): a
	 * Korean voice given "Strategy" spells it or says it as English, so the name needs the video's reading first.
	 */
	readonly latin_checked_languages?: readonly string[];
	/** How an all-capital abbreviation is spelled, per language (#2193). */
	readonly acronyms?: { readonly [language: string]: AcronymReading };
	/** Number + unit reading, per language. */
	readonly numbers: { readonly [language: string]: NumberReading };
}

export const READING_DICTIONARY: ReadingDictionary =
	data as unknown as ReadingDictionary;

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const ASCII_ALNUM = /[A-Za-z0-9]/;

/** Words as one regex alternation, the longest first so a longer word wins over its own prefix. */
const longestFirst = (words: readonly string[]) =>
	[...words]
		.sort((a, b) => b.length - a.length)
		.map(escapeRegExp)
		.join("|");

/**
 * The pattern of one written form: case is ignored, a space matches any run of spaces, and an edge made of an
 * ASCII letter or digit must not touch another one (Korean particles may follow), any other edge must not touch
 * a letter or digit.
 */
function writtenPattern(written: string, edge: "word" | "open"): RegExp {
	const body = written.trim().split(/\s+/).map(escapeRegExp).join("\\s+");
	const first = written.trim()[0] ?? "";
	const last = written.trim().at(-1) ?? "";
	const before = ASCII_ALNUM.test(first)
		? "(?<![A-Za-z0-9])"
		: "(?<![\\p{L}\\p{N}])";
	const after = ASCII_ALNUM.test(last)
		? "(?![A-Za-z0-9])"
		: edge === "open"
			? ""
			: "(?![\\p{L}\\p{N}])";
	return new RegExp(`${before}${body}${after}`, "giu");
}

const URL = /https?:\/\/\S+|www\.\S+/giu;

/** The verified spoken form of one written word or phrase, if the dictionary has one (case ignored). */
export function readingOf(
	word: string,
	language: string,
	dictionary: ReadingDictionary = READING_DICTIONARY,
): string | undefined {
	const want = writtenKey(word);
	return dictionary.entries.find(
		(r) =>
			r.status === "ok" &&
			r.language === language &&
			writtenKey(r.written) === want,
	)?.spoken;
}

function underTenThousand(n: number, t: NumberReading): string {
	if (n === 0) return t.digits[0] ?? "";
	const digits = [...String(n)].map(Number);
	let out = "";
	digits.forEach((d, i) => {
		if (d === 0) return;
		const pos = digits.length - i - 1;
		out +=
			d === 1 && pos > 0
				? t.small_units[pos]
				: t.digits[d] + (t.small_units[pos] ?? "");
	});
	return out;
}

/** A whole number in Sino-Korean reading (the previous `_int_to_ko`): 30000 -> 삼만, 10000 -> 일만. */
export function readInteger(digits: string, t: NumberReading): string {
	let n = BigInt(digits);
	if (n === 0n) return t.digits[0] ?? "";
	const parts: string[] = [];
	let section = 0;
	while (n > 0n) {
		const chunk = Number(n % 10000n);
		if (chunk)
			parts.push(underTenThousand(chunk, t) + (t.section_units[section] ?? ""));
		n /= 10000n;
		section++;
	}
	return parts.reverse().join("");
}

/** A number as written ("3", "2.5") in its spoken form (the previous `_number_to_ko`): 2.5 -> 이 점 오. */
export function readNumber(num: string, t: NumberReading): string {
	const [whole = "0", frac] = num.split(".");
	const spoken = readInteger(whole.replaceAll(",", ""), t);
	if (frac === undefined) return spoken;
	return `${spoken} ${t.point} ${[...frac].map((d) => t.digits[Number(d)]).join(" ")}`;
}

/** Digits grouped in threes ("1,500", "12,345,678", optionally with decimals). Lists like "3, 4" or "1,2,3" are not one number. */
const GROUPED_THOUSANDS = "\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?";

type ReplaceReading = (
	pattern: RegExp,
	render: (match: string, ...groups: string[]) => string,
) => void;

function readNativeRanges(replace: ReplaceReading, r: NativeRanges): void {
	const counters = longestFirst(r.counters);
	const except = r.except_before.map(escapeRegExp).join("|");
	const pattern = new RegExp(
		`(?<![A-Za-z0-9])(?<!\\d\\.)(\\d)\\s*~\\s*(\\d)(?!\\d|\\.\\d)\\s*(${counters})(?![A-Za-z0-9])${except ? `(?!${except})` : ""}`,
		"gu",
	);
	replace(pattern, (all, a: string, b: string, counter: string) => {
		const pair = r.pairs[`${a}~${b}`];
		return pair === undefined ? all : `${pair} ${counter}`;
	});
}

const NUMBER = `${GROUPED_THOUSANDS}|\\d+(?:\\.\\d+)?`;
const HANGUL_OR_ASCII_ALNUM = "\\p{Script=Hangul}A-Za-z0-9";

function readNativeCounters(
	replace: ReplaceReading,
	t: NumberReading,
	c: NativeCounters,
): void {
	const counters = longestFirst(c.counters);
	const tails = longestFirst(c.followed_by);
	const ordinal = longestFirst(c.ordinal_prefix);
	// "(?:tail)*(?![Hangul])": after the counter come only particles and endings, then the word ends.
	const pattern = new RegExp(
		`(?<![A-Za-z0-9.])${ordinal ? `(?<!(?:^|[^\\p{Script=Hangul}])(?:${ordinal}))` : ""}(${NUMBER})\\s*(${counters})(?=${tails ? `(?:${tails})*` : ""}(?![${HANGUL_OR_ASCII_ALNUM}]))`,
		"gu",
	);
	replace(pattern, (_all, num: string, counter: string) => {
		// only a plain whole number (no sign of a decimal, a thousands separator or a leading zero) has a native reading
		const native = /^[1-9]\d?$/u.test(num)
			? c.numerals[Number(num)]
			: undefined;
		return `${native || readNumber(num, t)} ${counter}`;
	});
}

function readNumbersWithUnits(replace: ReplaceReading, t: NumberReading): void {
	const units = [...t.units].sort((a, b) => b.unit.length - a.unit.length);
	const pattern = new RegExp(
		`(?<![A-Za-z0-9.])(${NUMBER})\\s*(${units.map((u) => escapeRegExp(u.unit)).join("|")})(?![A-Za-z0-9])`,
		"gu",
	);
	replace(pattern, (_all, num: string, written: string) => {
		const unit = units.find((u) => u.unit === written) as NumberUnit;
		const said = unit.spoken ?? unit.unit;
		return `${readNumber(num, t)}${unit.join === "space" ? " " : ""}${said}`;
	});
}

/**
 * A run of capitals that is a whole word: no letter or digit next to it ("4K", "H100", "GPT4", "NVIDIA" are not one),
 * no dot with a letter or digit across it (a file name or a dotted name, "SKILL.md", "ASP.NET": those stay one word for
 * a reading to give), no hyphen and digit after it (a version, "GPT-5": whether the 5 is 오 or 파이브 is the name's own),
 * no hyphen to a word with a small letter on either side (a compound, "AI-powered", "K-pop", "pre-AI": one name for a
 * reading to give) and no apostrophe-s after it ("AI's"). A hyphen to another capital word or a slash may touch it
 * ("AI-ML", "A/B").
 */
function readAcronyms(
	replace: ReplaceReading,
	a: AcronymReading,
	owned: ReadonlySet<string>,
): void {
	const pattern = new RegExp(
		`(?<![A-Za-z0-9])(?<![A-Za-z0-9]\\.)(?<![a-z]-)[A-Z]{${a.min_letters},${a.max_letters}}(?![A-Za-z0-9])(?!\\.[A-Za-z0-9])(?!-[0-9a-z])(?![\u0027\u2019][A-Za-z])`,
		"gu",
	);
	const words = new Set(a.as_words);
	replace(pattern, (word) => {
		// said as a word, or the word has a reading of its own (an identity reading says it as it is): not spelled
		if (words.has(word) || owned.has(writtenKey(word))) return word;
		const names = [...word].map((letter) => a.letters[letter]);
		return names.every((name) => name !== undefined) ? names.join("") : word;
	});
}

/**
 * The spoken form of a text: links, then verified words and phrases (longest written form first), then numbers
 * followed by a unit (a `~` range before a native-numeral counter first, then a single number before a native-numeral
 * counter), then the capital abbreviations that are left (spelled by their letter names, so "3 GB" is read as a number
 * with its unit before "GB" could be spelled). The same function prepares the synthesis text and both sides of the
 * alignment match.
 */
function applyReadings(
	language: string,
	dictionary: ReadingDictionary,
	replace: ReplaceReading,
): void {
	const link = dictionary.links[language];
	if (link !== undefined) replace(URL, () => link);
	const entries = dictionary.entries
		.filter((r) => r.status === "ok" && r.language === language)
		.sort((a, b) => b.written.length - a.written.length);
	for (const r of entries)
		replace(writtenPattern(r.written, r.edge ?? "word"), () => r.spoken);
	const numbers = dictionary.numbers[language];
	if (numbers?.native_ranges) readNativeRanges(replace, numbers.native_ranges);
	if (numbers?.native_counters)
		readNativeCounters(replace, numbers, numbers.native_counters);
	if (numbers) readNumbersWithUnits(replace, numbers);
	const acronyms = dictionary.acronyms?.[language];
	if (acronyms)
		readAcronyms(
			replace,
			acronyms,
			new Set(entries.map((r) => writtenKey(r.written))),
		);
}

export function spokenText(
	text: string,
	language: string,
	dictionary: ReadingDictionary = READING_DICTIONARY,
): string {
	let out = text;
	applyReadings(language, dictionary, (pattern, render) => {
		out = out.replace(pattern, render);
	});
	return out;
}

/** Apply the same whole-line readings as synthesis while carrying each source word's boundary through replacements.
 * A phrase with one spoken word per original word keeps those boundaries. Without a one-to-one reading,
 * distribute the replacement's code points across its source words in order, without splitting surrogate pairs.
 */
export function spokenWords(
	words: readonly string[],
	language: string,
	dictionary: ReadingDictionary,
): string[] {
	if (words.length === 0) return [];
	let text = words.join(" ");
	const starts = [0];
	for (const word of words.slice(0, -1))
		starts.push((starts.at(-1) ?? 0) + word.length + 1);
	applyReadings(language, dictionary, (pattern, render) => {
		let next = 0;
		let shift = 0;
		text = text.replace(pattern, (match, ...args) => {
			const replacement = render(match, ...args.slice(0, -2));
			if (replacement === match) return match;
			const at = args.at(-2) as number;
			while (next < starts.length && (starts[next] as number) <= at) {
				starts[next] = (starts[next] as number) + shift;
				next++;
			}
			const first = next;
			while (
				next < starts.length &&
				(starts[next] as number) < at + match.length
			)
				next++;
			const inside = next - first;
			if (inside) {
				const breaks = [...replacement.matchAll(/\s+(?=\S)/gu)].map(
					(m) => m.index + m[0].length,
				);
				const chars = [...replacement];
				for (let j = 0; j < inside; j++) {
					const boundary =
						breaks.length === inside
							? (breaks[j] as number)
							: chars
									.slice(0, Math.round((chars.length * (j + 1)) / (inside + 1)))
									.join("").length;
					starts[first + j] = at + shift + boundary;
				}
			}
			shift += replacement.length - match.length;
			return replacement;
		});
		if (shift)
			while (next < starts.length) {
				starts[next] = (starts[next] as number) + shift;
				next++;
			}
	});
	return starts.map((start, i) => text.slice(start, starts[i + 1]).trim());
}

/** The key two written forms share when they are the same word or phrase (case ignored, any run of spaces is one). */
export function writtenKey(written: string): string {
	return written.trim().toLowerCase().split(/\s+/).join(" ");
}

/**
 * One reading a person set (#2168): the written form and how it is spoken, for one language. It is the shape of an
 * entry of readings.json with `status: "ok"` and `edge: "open"`, so every function that takes a dictionary takes it.
 */
export interface ReadingOverride {
	readonly written: string;
	readonly spoken: string;
}

/** The two layers of readings a person sets, the one the project keeps and the user's own dictionary. */
export interface ReadingOverrides {
	/** The project's readings (`doc.script.readings`): only for this video. */
	readonly project?: readonly ReadingOverride[];
	/** The user's dictionary (the data folder's `readings.json`): for every video of this user. */
	readonly user?: readonly ReadingOverride[];
}

function asEntry(o: ReadingOverride, language: string): Reading {
	return {
		written: o.written,
		language,
		spoken: o.spoken,
		status: "ok",
		edge: "open",
	};
}

/**
 * The dictionary with a person's readings put over it. The project's reading beats the user's and the user's beats
 * readings.json: an entry of a lower layer with the same written form (case and spaces ignored) and language is
 * dropped, so the override takes effect whatever the order of the matches (`applyReadings` runs the longest written
 * form first and a shadowed entry would otherwise still be applied before or after it). The result is a plain
 * dictionary: synthesis, the alignment match and the editor's annotation (`readingSpans`) all take it.
 */
export function mergeReadings(
	language: string,
	overrides: ReadingOverrides,
	base: ReadingDictionary = READING_DICTIONARY,
): ReadingDictionary {
	const project = overrides.project ?? [];
	const user = overrides.user ?? [];
	if (project.length === 0 && user.length === 0) return base;
	const mine = new Set([...project, ...user].map((o) => writtenKey(o.written)));
	const own = new Set(project.map((o) => writtenKey(o.written)));
	const kept = base.entries.filter(
		(r) => r.language !== language || !mine.has(writtenKey(r.written)),
	);
	return {
		...base,
		entries: [
			...kept,
			...user
				.filter((o) => !own.has(writtenKey(o.written)))
				.map((o) => asEntry(o, language)),
			...project.map((o) => asEntry(o, language)),
		],
	};
}

/** Which layer a written form is read from: a person's own readings first, then readings.json, else none. */
export function readingLayerOf(
	written: string,
	language: string,
	overrides: ReadingOverrides,
	base: ReadingDictionary = READING_DICTIONARY,
): "project" | "user" | "dictionary" | undefined {
	const key = writtenKey(written);
	if ((overrides.project ?? []).some((o) => writtenKey(o.written) === key))
		return "project";
	if ((overrides.user ?? []).some((o) => writtenKey(o.written) === key))
		return "user";
	return readingOf(written, language, base) !== undefined
		? "dictionary"
		: undefined;
}

/** What a person's readings file or a project's `script.readings` may hold: a list of `{written, spoken}`. */
export function checkReadingOverrides(
	value: unknown,
	where: string,
):
	| { readonly ok: true; readonly list: ReadingOverride[] }
	| {
			readonly ok: false;
			readonly message: string;
	  } {
	if (!Array.isArray(value))
		return { ok: false, message: `${where} must be a list` };
	const list: ReadingOverride[] = [];
	const seen = new Set<string>();
	for (const [i, item] of value.entries()) {
		const at = `${where}[${i}]`;
		if (typeof item !== "object" || item === null || Array.isArray(item))
			return { ok: false, message: `${at} must be an object` };
		const keys = Object.keys(item);
		if (keys.some((k) => k !== "written" && k !== "spoken"))
			return { ok: false, message: `${at} may only have written and spoken` };
		const { written, spoken } = item as { written?: unknown; spoken?: unknown };
		if (typeof written !== "string" || written.trim() === "")
			return { ok: false, message: `${at}.written must be a non-empty string` };
		if (typeof spoken !== "string" || spoken.trim() === "")
			return { ok: false, message: `${at}.spoken must be a non-empty string` };
		if (/[\r\n]/u.test(written) || /[\r\n]/u.test(spoken))
			return { ok: false, message: `${at} must be one line` };
		const key = writtenKey(written);
		if (seen.has(key))
			return {
				ok: false,
				message: `${at}.written "${written}" is listed twice`,
			};
		seen.add(key);
		list.push({ written: written.trim(), spoken: spoken.trim() });
	}
	return { ok: true, list };
}

/**
 * One stretch of a text that is read differently from how it is written: `start`..`end` index the text, `written`
 * is that stretch and `spoken` what the voice model is given for it. A stretch is what one reading matched (a word,
 * a phrase, a URL, a number with its unit: "2~3배" is one stretch, "24시간을" is "24시간" and the particle stays out).
 */
export interface ReadingSpan {
	readonly start: number;
	readonly end: number;
	readonly written: string;
	readonly spoken: string;
}

interface Origin {
	readonly from: number;
	readonly to: number;
	/** The char is (part of) a replacement. */
	readonly changed: boolean;
}

/**
 * Where `spokenText` reads a text differently: the same rules, run the same way (`applyReadings`), while every
 * char of the result keeps the stretch of the written text it came from. The spans, applied to the text, give
 * `spokenText(text, language, dictionary)` exactly; that is what the editor shows above a script line and what the
 * synthesis is given, from one function. A replacement that is later matched by another rule (or joins a match
 * with its neighbours) is one span from the first char of the written stretch to the last.
 */
export function readingSpans(
	text: string,
	language: string,
	dictionary: ReadingDictionary = READING_DICTIONARY,
): ReadingSpan[] {
	let out = text;
	let origin: Origin[] = Array.from({ length: text.length }, (_, i) => ({
		from: i,
		to: i + 1,
		changed: false,
	}));
	applyReadings(language, dictionary, (pattern, render) => {
		const next: Origin[] = [];
		let cursor = 0;
		out = out.replace(pattern, (match: string, ...args: unknown[]) => {
			const replacement = render(match, ...(args.slice(0, -2) as string[]));
			const at = args.at(-2) as number;
			next.push(...origin.slice(cursor, at));
			const covered = origin.slice(at, at + match.length);
			cursor = at + match.length;
			if (replacement === match) {
				next.push(...covered);
				return match;
			}
			const from = Math.min(...covered.map((o) => o.from));
			const to = Math.max(...covered.map((o) => o.to));
			for (let i = 0; i < replacement.length; i++)
				next.push({ from, to, changed: true });
			return replacement;
		});
		next.push(...origin.slice(cursor));
		origin = next;
	});
	const spans: {
		from: number;
		to: number;
		outStart: number;
		outEnd: number;
	}[] = [];
	for (let i = 0; i < origin.length; i++) {
		const o = origin[i] as Origin;
		if (!o.changed) continue;
		const last = spans.at(-1);
		if (last && last.outEnd === i && last.from === o.from && last.to === o.to)
			last.outEnd = i + 1;
		else spans.push({ from: o.from, to: o.to, outStart: i, outEnd: i + 1 });
	}
	// stretches that overlap (a later rule matched part of an earlier replacement) become one
	const merged: typeof spans = [];
	for (const s of spans) {
		const last = merged.at(-1);
		if (last && s.from < last.to) {
			last.to = Math.max(last.to, s.to);
			last.outEnd = s.outEnd;
		} else merged.push({ ...s });
	}
	return merged
		.map((s) => ({
			start: s.from,
			end: s.to,
			written: text.slice(s.from, s.to),
			spoken: out.slice(s.outStart, s.outEnd),
		}))
		.filter((s) => s.spoken !== s.written);
}

/**
 * One Latin-letter word or phrase of a text that no reading covers (#2193): `start`..`end` index the text and `written`
 * is that stretch ("Strategy", "Michael Saylor", "SKILL.md", "4K").
 */
export interface UnreadWord {
	readonly start: number;
	readonly end: number;
	readonly written: string;
}

/**
 * A word of Latin letters and digits that has a letter in it ("4K", "H100", "GPT"); a number alone is not one. A decimal
 * or thousands number in front ("0.5ms", "1,500Hz") and a version tail ("Qwen3.5", "v1.2beta", "GPT-5.6") belong to the word.
 */
const LATIN_TOKEN =
	/(?<![A-Za-z0-9])(?:[0-9]+(?:[.,][0-9]+)*)?[A-Za-z][A-Za-z0-9]*(?:\.[0-9]+[A-Za-z0-9]*)*(?:-[0-9]+(?:\.[0-9]+)*[A-Za-z0-9]*)*/gu;
/** What may join two words into one phrase: spaces ("New York Times") or one mark inside a word ("SKILL.md", "o'clock"). */
const PHRASE_GAP = /^(?: +|[-.'’])$/u;

/**
 * The Latin-letter words of `text` that nothing reads (#2193). In a language listed in `latin_checked_languages` (Korean),
 * a word such as "Strategy" reaches the voice model as letters, which it spells or says as English, so each video gives
 * it a reading first (its official Korean spelling, `readings set`). A word is read when a reading covers it: a rule of
 * `readingSpans` (a link, a number with its unit, a capital abbreviation spelled by its letters) or an entry of the
 * dictionary that matches it, including an entry whose
 * spoken form is its written form (the person's choice to let the model say it as it is). Words next to each other
 * ("Michael Saylor") come back as one phrase, the way a reading is written. Other languages return nothing.
 */
export function unreadWords(
	text: string,
	language: string,
	dictionary: ReadingDictionary = READING_DICTIONARY,
): UnreadWord[] {
	if (!dictionary.latin_checked_languages?.includes(language)) return [];
	const covered: [number, number][] = readingSpans(
		text,
		language,
		dictionary,
	).map((s) => [s.start, s.end]);
	for (const r of dictionary.entries) {
		if (r.status !== "ok" || r.language !== language) continue;
		for (const m of text.matchAll(writtenPattern(r.written, r.edge ?? "word")))
			covered.push([m.index, m.index + m[0].length]);
	}
	const words: { start: number; end: number }[] = [];
	for (const m of text.matchAll(LATIN_TOKEN)) {
		const start = m.index;
		const end = start + m[0].length;
		if (covered.some(([from, to]) => start < to && end > from)) continue;
		const last = words.at(-1);
		const gap = last ? text.slice(last.end, start) : "";
		// two words join across spaces only when the second starts with a letter ("3GB 10GB" are two, "New York" is one)
		if (
			last &&
			PHRASE_GAP.test(gap) &&
			(!gap.startsWith(" ") || /^[A-Za-z]/u.test(m[0]))
		)
			last.end = end;
		else words.push({ start, end });
	}
	return words.map((w) => ({ ...w, written: text.slice(w.start, w.end) }));
}

/** An unread word with the script lines it is in, one entry per written form (case and spaces ignored). */
export interface UnreadSummary {
	readonly written: string;
	readonly lines: readonly string[];
}

/** `unreadWords` over the lines of a script, listed once per word in the order they first appear. */
export function summarizeUnread(
	lines: readonly { readonly id: string; readonly text: string }[],
	language: string,
	dictionary: ReadingDictionary = READING_DICTIONARY,
): UnreadSummary[] {
	const found = new Map<string, { written: string; lines: string[] }>();
	for (const line of lines)
		for (const w of unreadWords(line.text, language, dictionary)) {
			const key = writtenKey(w.written);
			const entry = found.get(key) ?? { written: w.written, lines: [] };
			if (!entry.lines.includes(line.id)) entry.lines.push(line.id);
			found.set(key, entry);
		}
	return [...found.values()];
}
