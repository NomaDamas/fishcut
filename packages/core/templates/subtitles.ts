// Subtitle chunks from script words: one line on screen, at most `max_words` words (eojeol), about `target_us`
// long, within the subtitle box and optional character limit. A single word that exceeds a limit stands alone. The chunk changes
// when its first word is heard, so a chunk's time is its words' times (measured after alignment, estimated before).
export interface ChunkRules {
	readonly max_words: number;
	readonly target_us: number;
	/** Widest text in canvas px at `font_size`. */
	readonly max_width_px: number;
	readonly font_size: number;
	/**
	 * Most characters of a chunk's text (its words joined by one space, spaces and marks counted, in code points;
	 * 자동 자막's `max_chars`, #1716). No bound when absent. A word longer than this is a chunk of its own.
	 */
	readonly max_chars?: number;
}

export interface TimedWord {
	readonly id: string;
	readonly text: string;
	readonly start_us: number;
	readonly end_us: number;
}

/**
 * Advance of a text in em, close to Pretendard: Hangul about 0.93 em, Latin letters 0.58, digits 0.62,
 * spaces 0.27, other marks 0.35. An estimate for chunking and the one-line check; the planner lays the text
 * out with HarfBuzz and the real font.
 */
export function textWidthEm(text: string): number {
	let em = 0;
	for (const ch of text) {
		if (/[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(ch)) em += 0.93;
		else if (/[A-Za-z]/.test(ch)) em += 0.58;
		else if (/[0-9]/.test(ch)) em += 0.62;
		else if (/\s/.test(ch)) em += 0.27;
		else em += 0.35;
	}
	return em;
}

export function textWidthPx(text: string, fontSize: number): number {
	return textWidthEm(text) * fontSize;
}

/**
 * Lines a subtitle chunk may wrap to: one when the style asks for one-line subtitles (hey-claude on fullscreen),
 * else the frame's subtitle lines (two on the HyperFrames frames, one elsewhere). subtitles.build and the style
 * check both read it, so a chunk the build makes is one the check accepts.
 */
export function subtitleLines(
	box: { readonly lines?: number },
	rules?: { readonly one_line: boolean },
): number {
	return rules?.one_line ? 1 : (box.lines ?? 1);
}

/** Number of words (eojeol) in a chunk text. */
export function eojeolCount(text: string): number {
	return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Split one line's words into chunks. Greedy: a chunk closes when the next word would make it longer than
 * max_words, wider than the box, longer than max_chars, or when it already lasts target_us. A last chunk of one word
 * joins the one before when that still fits, and otherwise takes that chunk's last word (unless the two words are
 * together exceed a chunk limit).
 */
export function chunkWords(
	words: readonly TimedWord[],
	rules: ChunkRules,
): TimedWord[][] {
	const chars = (chunk: readonly TimedWord[]) =>
		rules.max_chars === undefined ||
		[...chunk.map((w) => w.text).join(" ")].length <= rules.max_chars;
	const fits = (chunk: readonly TimedWord[]) =>
		chunk.length <= rules.max_words &&
		textWidthPx(chunk.map((w) => w.text).join(" "), rules.font_size) <=
			rules.max_width_px &&
		chars(chunk);
	const chunks: TimedWord[][] = [];
	let cur: TimedWord[] = [];
	for (const w of words) {
		if (cur.length > 0) {
			const first = cur[0] as TimedWord;
			const longEnough = w.start_us - first.start_us >= rules.target_us;
			if (longEnough || !fits([...cur, w])) {
				chunks.push(cur);
				cur = [];
			}
		}
		cur.push(w);
	}
	if (cur.length > 0) chunks.push(cur);
	if (chunks.length >= 2) {
		const last = chunks.at(-1) as TimedWord[];
		const prev = chunks.at(-2) as TimedWord[];
		if (last.length === 1 && fits([...prev, ...last])) {
			chunks.splice(-2, 2, [...prev, ...last]);
		} else if (
			last.length === 1 &&
			prev.length > 1 &&
			fits([...prev.slice(-1), ...last])
		) {
			// Borrow the preceding word only if the new pair still fits the subtitle box.
			const moved = prev.slice(-1);
			chunks.splice(-2, 2, prev.slice(0, -1), [...moved, ...last]);
		}
	}
	return chunks;
}
