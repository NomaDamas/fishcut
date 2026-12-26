// Korean text layout for the bench: HarfBuzz (WASM) measurement for the planner layout, the first baseline from
// the font's hhea metrics, and the geometry comparison against the Chrome HTML reference.
import { loadHarfBuzzFont } from "../../../../packages/core/planner/harfbuzz.ts";
import {
	type FontMetrics,
	firstBaseline,
	layoutText,
	type Measure,
	type TextLayout,
} from "../../../../packages/core/planner/index.ts";
import type { TextSample } from "./scene.ts";

export { type FontMetrics, firstBaseline };

export interface HbFont {
	measure(size: number): Measure;
	metrics(size: number): FontMetrics;
}

/** HarfBuzz shaping of the whole run (kerning included): the planner's own measurement. */
export async function loadHbFont(path: string): Promise<HbFont> {
	return loadHarfBuzzFont(await Bun.file(path).arrayBuffer());
}

/** Layout of a sample with a given measurement, boxed at (0, baseline) like the reference div. */
export function sampleLayout(
	sample: TextSample,
	measure: Measure,
	metrics: FontMetrics,
	letterSpacingDelta = 0,
	maxWidthDelta = 0,
): { baseline: number; layout: TextLayout } {
	const baseline = firstBaseline(metrics, sample.lineHeight);
	return {
		baseline,
		layout: layoutText(
			sample.text,
			{
				x: 0,
				y: baseline,
				maxWidth: sample.maxWidth + maxWidthDelta,
				lineHeight: sample.lineHeight,
				letterSpacing: sample.letterSpacing + letterSpacingDelta,
			},
			measure,
		),
	};
}

/** A measurement from a table of substring widths (what the candidates report). */
export function tableMeasure(widths: Record<string, number>): Measure {
	return (text) => {
		const w = widths[text];
		if (w === undefined) throw new Error(`no width for "${text}"`);
		return w;
	};
}

export interface TextReference {
	baseline: number;
	rect: { x: number; y: number; w: number; h: number };
	glyphs: { index: number; text: string; x: number; line: number }[];
	capture?: { file: string; width: number; height: number };
}

export interface Geometry {
	/** Glyphs whose line differs from the reference (line breaks). */
	lineMismatches: number;
	lines: number;
	refLines: number;
	/** Largest |x - x_ref| over glyphs on the same line, px. */
	maxDx: number;
	baselineDelta: number;
	missing: number;
}

export function compareGeometry(
	ref: TextReference,
	baseline: number,
	layout: TextLayout,
): Geometry {
	const byIndex = new Map(layout.glyphs.map((g) => [g.index, g]));
	let lineMismatches = 0;
	let maxDx = 0;
	let missing = 0;
	for (const r of ref.glyphs) {
		const g = byIndex.get(r.index);
		if (!g) {
			missing++;
			continue;
		}
		if (g.line !== r.line) lineMismatches++;
		else maxDx = Math.max(maxDx, Math.abs(g.x - r.x));
	}
	return {
		lineMismatches,
		lines: layout.lines.length,
		refLines: Math.max(0, ...ref.glyphs.map((g) => g.line)) + 1,
		maxDx: Math.round(maxDx * 1000) / 1000,
		baselineDelta: Math.round((baseline - ref.baseline) * 1000) / 1000,
		missing,
	};
}

/** Glyph positions to draw: the layout's glyphs (y is already the baseline of each line). */
export function glyphsToDraw(layout: TextLayout) {
	return layout.glyphs.map((g) => ({ text: g.text, x: g.x, y: g.y }));
}

/**
 * Layout read back from pixels: for each reference glyph cell (from its pen x to the next glyph's, one line
 * high), the ink-weighted centroid in both images. Returns the largest centroid distance in px. Two
 * rasterizers that put the same glyphs at the same places land within a fraction of a pixel even when their
 * antialiasing differs; a letter-spacing or line-break change moves centroids by whole pixels or empties
 * cells (reported as Infinity).
 */
export function centroidShift(
	ref: TextReference,
	lineHeight: number,
	a: Uint8Array,
	b: Uint8Array,
): number {
	const { w, h } = ref.rect;
	let worst = 0;
	ref.glyphs.forEach((g, i) => {
		const next = ref.glyphs[i + 1];
		const x0 = Math.max(0, Math.floor(g.x));
		const x1 = Math.min(
			w,
			Math.ceil(next && next.line === g.line ? next.x : g.x + lineHeight),
		);
		const y0 = Math.max(0, g.line * lineHeight);
		const y1 = Math.min(h, y0 + lineHeight);
		const ca = centroid(a, w, x0, x1, y0, y1);
		const cb = centroid(b, w, x0, x1, y0, y1);
		if (!ca && !cb) return;
		if (!ca || !cb) {
			worst = Number.POSITIVE_INFINITY;
			return;
		}
		worst = Math.max(worst, Math.hypot(ca.x - cb.x, ca.y - cb.y));
	});
	return Math.round(worst * 1000) / 1000;
}

function centroid(
	rgb: Uint8Array,
	w: number,
	x0: number,
	x1: number,
	y0: number,
	y1: number,
): { x: number; y: number } | null {
	let sum = 0;
	let sx = 0;
	let sy = 0;
	for (let y = y0; y < y1; y++)
		for (let x = x0; x < x1; x++) {
			const i = (y * w + x) * 3;
			const ink =
				255 - ((rgb[i] ?? 255) + (rgb[i + 1] ?? 255) + (rgb[i + 2] ?? 255)) / 3;
			if (ink <= 0) continue;
			sum += ink;
			sx += ink * (x + 0.5);
			sy += ink * (y + 0.5);
		}
	return sum < 255 ? null : { x: sx / sum, y: sy / sum };
}
