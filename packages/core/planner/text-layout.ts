// Text layout for the planner: line breaks and glyph pen positions computed once, outside the backend, so
// preview and export draw glyphs at the same coordinates. The measurement function is injected: a browser
// canvas `measureText`, a Skia canvas `measureText`, or HarfBuzz advances (`harfbuzz.ts`, the one the planner
// uses: F1 measured it against Chrome HTML, scripts/proof/bench/compositor/RESULTS.md).
//
// The rules follow what Chrome does for `white-space: normal; word-break: keep-all; letter-spacing: Lpx` with
// left alignment, because Chrome HTML text is the reference the bench compares against:
//   - Break opportunities are spaces only (keep-all: Korean words do not break between syllables).
//   - Letter spacing is added after every character, including the last one of a line and spaces.
//   - A space at the end of a line hangs (it does not count toward the line width).
//   - A word wider than the box stays on its own line and overflows (overflow-wrap: normal).
//   - An explicit "\n" starts a new line.
//   - Glyph positions come from shaping the whole line (kerning across every pair, as Chrome's line layout).

/** Width in px of a run of text, without letter spacing. */
export type Measure = (text: string) => number;

export interface TextBox {
	/** Left edge and first baseline in output pixels. */
	x: number;
	y: number;
	maxWidth: number;
	lineHeight: number;
	letterSpacing: number;
}

export interface PlacedGlyph {
	/** Index of the character in the source text (UTF-16 code unit index). */
	index: number;
	text: string;
	line: number;
	x: number;
	y: number;
}

export interface TextLayout {
	lines: string[];
	glyphs: PlacedGlyph[];
	/** Width of each line without the hanging trailing space. */
	widths: number[];
}

function chars(text: string): string[] {
	// Precomposed Hangul syllables, Latin and digits are one code point each; Array.from keeps surrogate pairs.
	return Array.from(text);
}

function runWidth(text: string, measure: Measure, letterSpacing: number) {
	return measure(text) + letterSpacing * chars(text).length;
}

/** Splits a paragraph into lines at spaces (keep-all). */
export function breakLines(
	paragraph: string,
	maxWidth: number,
	measure: Measure,
	letterSpacing: number,
): string[] {
	const words = paragraph.split(" ");
	const lines: string[] = [];
	let line = "";
	for (const word of words) {
		const candidate = line === "" ? word : `${line} ${word}`;
		if (line !== "" && runWidth(candidate, measure, letterSpacing) > maxWidth) {
			lines.push(line);
			line = word;
		} else {
			line = candidate;
		}
	}
	lines.push(line);
	return lines;
}

export function layoutText(
	text: string,
	box: TextBox,
	measure: Measure,
): TextLayout {
	const lines: string[] = [];
	for (const paragraph of text.split("\n"))
		lines.push(
			...breakLines(paragraph, box.maxWidth, measure, box.letterSpacing),
		);
	const glyphs: PlacedGlyph[] = [];
	const widths: number[] = [];
	let offset = 0;
	lines.forEach((line, lineIndex) => {
		// Skip what separated this line from the previous one (a space or a newline).
		if (lineIndex > 0) offset += 1;
		const cs = chars(line);
		const full = measure(line);
		let unit = 0;
		cs.forEach((c, i) => {
			// Pen position = width of the whole line minus the width of the rest. Measuring the prefix instead
			// would drop the kerning between the last prefix character and this one (k|e, 1|2, comma|space).
			const x =
				box.x + full - measure(cs.slice(i).join("")) + box.letterSpacing * i;
			if (c !== " ")
				glyphs.push({
					index: offset + unit,
					text: c,
					line: lineIndex,
					x,
					y: box.y + lineIndex * box.lineHeight,
				});
			unit += c.length;
		});
		widths.push(runWidth(line.trimEnd(), measure, box.letterSpacing));
		offset += line.length;
	});
	return { lines, glyphs, widths };
}

export interface FontMetrics {
	/** px above and below the baseline (hhea ascender, -descender). */
	ascent: number;
	descent: number;
}

/**
 * The first baseline of a CSS line box: half-leading plus ascent. Chrome rounds the font's ascent and descent
 * to whole pixels and floors the half-leading (measured in F1: 56px Pretendard in a 76px line puts the
 * baseline at 57, not 57.5), so the planner does the same.
 */
export function firstBaseline(m: FontMetrics, lineHeight: number): number {
	const a = Math.round(m.ascent);
	const d = Math.round(m.descent);
	return Math.floor((lineHeight - (a + d)) / 2) + a;
}

/** Everything that decides a text block's layout, in px. */
export interface TextRequest {
	text: string;
	family: string;
	weight: number;
	size: number;
	lineHeight: number;
	letterSpacing: number;
	maxWidth: number;
}

/** A laid-out block: glyph x from the block's left edge, y from its top (each y is that line's baseline). */
export interface TextBlock {
	lines: string[];
	glyphs: PlacedGlyph[];
	widths: number[];
	/** First baseline from the block top. */
	baseline: number;
	/** lines * lineHeight. */
	height: number;
}

/** Turns a request into a block. The planner caches blocks per request key. */
export type TextLayouter = (request: TextRequest) => TextBlock;

/** The key a layouter result is cached and tabled under. */
export function textKey(r: TextRequest): string {
	return JSON.stringify([
		r.text,
		r.family,
		r.weight,
		r.size,
		r.lineHeight,
		r.letterSpacing,
		r.maxWidth,
	]);
}

/** A block from a measurement and font metrics (what a shaper-backed layouter calls). */
export function layoutBlock(
	request: TextRequest,
	measure: Measure,
	metrics: FontMetrics,
): TextBlock {
	const baseline = firstBaseline(metrics, request.lineHeight);
	const l = layoutText(
		request.text,
		{
			x: 0,
			y: baseline,
			maxWidth: request.maxWidth,
			lineHeight: request.lineHeight,
			letterSpacing: request.letterSpacing,
		},
		measure,
	);
	return {
		...l,
		baseline,
		height: l.lines.length * request.lineHeight,
	};
}

/** A table of blocks made earlier (by `recordingLayouter`), e.g. sent to a page that has no shaper loaded. */
export type TextTable = Record<string, TextBlock>;

export function tableLayouter(table: TextTable): TextLayouter {
	return (r) => {
		const hit = table[textKey(r)];
		if (!hit) throw new Error(`no text layout for ${textKey(r)}`);
		return hit;
	};
}

/** Wraps a layouter and records every block it returns into `table`. */
export function recordingLayouter(
	inner: TextLayouter,
	table: TextTable,
): TextLayouter {
	return (r) => {
		const key = textKey(r);
		const b = table[key] ?? inner(r);
		table[key] = b;
		return b;
	};
}
