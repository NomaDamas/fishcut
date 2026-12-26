// Text extents for the preview's selection boxes, measured with Canvas2D in the fonts the page loaded for the
// compositor (the same FontFace set the canvas draws with). Results are kept per font and text.
import { canvasMeasure, type MeasureText } from "@fishcut/core/planner";

let measure: MeasureText | undefined;
const cache = new Map<string, ReturnType<MeasureText>>();

export const measureText: MeasureText = (font, text) => {
	const key = `${font}\u0000${text}`;
	const known = cache.get(key);
	if (known) return known;
	measure ??= canvasMeasure(document.createElement("canvas").getContext("2d"));
	const result = measure(font, text);
	if (cache.size > 4096) cache.clear();
	cache.set(key, result);
	return result;
};
