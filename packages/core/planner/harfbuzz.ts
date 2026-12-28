// HarfBuzz (WASM, harfbuzzjs) text layouter for the planner. Shapes whole runs (kerning across every pair) and
// reads the first baseline from the font's hhea metrics. F1 measured this against Chrome HTML text: line
// breaks equal, glyph x within 0.015 px, baseline equal (scripts/proof/bench/compositor/RESULTS.md).
// Separate entry (`@fishcut/core/planner/harfbuzz`) so a page bundle that receives a layout table does not
// pull the WASM module in.
import * as hb from "harfbuzzjs";
import {
	type FontMetrics,
	layoutBlock,
	type Measure,
	type TextLayouter,
} from "./text-layout.ts";

export interface FontSource {
	family: string;
	weight: number;
	/** The font file bytes (OTF/TTF). */
	data: ArrayBuffer | Uint8Array;
}

export interface HarfBuzzFont {
	measure(size: number): Measure;
	metrics(size: number): FontMetrics;
}

function toArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
	if (data instanceof ArrayBuffer) return data;
	return data.slice().buffer as ArrayBuffer;
}

export function loadHarfBuzzFont(data: ArrayBuffer | Uint8Array): HarfBuzzFont {
	const face = new hb.Face(new hb.Blob(toArrayBuffer(data)));
	const font = new hb.Font(face);
	const ext = font.hExtents();
	const measures = new Map<number, Measure>();
	return {
		measure(size) {
			const known = measures.get(size);
			if (known) return known;
			const scale = size / face.upem;
			const cache = new Map<string, number>();
			const m: Measure = (text) => {
				const hit = cache.get(text);
				if (hit !== undefined) return hit;
				const buf = new hb.Buffer();
				buf.addText(text);
				buf.guessSegmentProperties();
				hb.shape(font, buf);
				const w = buf
					.getGlyphPositions()
					.reduce((s, p) => s + p.xAdvance * scale, 0);
				cache.set(text, w);
				return w;
			};
			measures.set(size, m);
			return m;
		},
		metrics(size) {
			const scale = size / face.upem;
			return { ascent: ext.ascender * scale, descent: -ext.descender * scale };
		},
	};
}

/**
 * A layouter over registered fonts. A request for a weight that is not registered uses the nearest registered
 * weight of the family (CSS font matching, simplified); an unknown family is an error.
 */
export function createHarfBuzzLayouter(
	fonts: readonly FontSource[],
): TextLayouter {
	const loaded = fonts.map((f) => ({
		family: f.family,
		weight: f.weight,
		font: loadHarfBuzzFont(f.data),
	}));
	return (r) => {
		let best: (typeof loaded)[number] | undefined;
		for (const f of loaded)
			if (
				f.family === r.family &&
				(!best ||
					Math.abs(f.weight - r.weight) < Math.abs(best.weight - r.weight))
			)
				best = f;
		if (!best) throw new Error(`no font registered for family "${r.family}"`);
		return layoutBlock(r, best.font.measure(r.size), best.font.metrics(r.size));
	};
}
