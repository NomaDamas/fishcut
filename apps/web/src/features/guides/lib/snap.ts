// 붙기 (glossary, #2595): which line a dragged box goes to. Pure, in canvas pixels.
import {
	type GuideAxis,
	type GuideStop,
	guideStops,
	type VideoDocument,
} from "@fishcut/core/document";
import type { Rect } from "@fishcut/core/planner";
import type { GuideView } from "../model/guide-view.ts";

/** How near, in CSS px on the screen, an edge or a middle has to come to a line before it goes there. */
export const SNAP_REACH_PX = 7;

export type GuideLines = Pick<VideoDocument, "canvas" | "guides" | "grid">;
export type SnapStops = { readonly [axis in GuideAxis]: readonly GuideStop[] };

const NONE: SnapStops = { x: [], y: [] };

/** What a dragged 조각 can stick to: the lines this device shows and the picture's middle; nothing with 붙기 off. */
export function snapStops(lines: GuideLines, view: GuideView): SnapStops {
	if (!view.snap) return NONE;
	const shown: GuideLines = {
		canvas: lines.canvas,
		...(view.guides && lines.guides ? { guides: lines.guides } : {}),
		...(view.grid && lines.grid ? { grid: lines.grid } : {}),
	};
	return { x: guideStops(shown, "x"), y: guideStops(shown, "y") };
}

export interface Snap {
	/** How far to go on to stand on the line, px. */
	readonly by: number;
	readonly stop: GuideStop;
}

/** The nearest line within `reach` of any of `values`; of two as near, the one listed first (a placed line). */
export function nearestStop(
	values: readonly number[],
	stops: readonly GuideStop[],
	reach: number,
): Snap | undefined {
	let best: Snap | undefined;
	for (const stop of stops)
		for (const value of values) {
			const by = stop.at - value;
			if (Math.abs(by) > reach) continue;
			if (!best || Math.abs(by) < Math.abs(best.by) - 1e-6) best = { by, stop };
		}
	return best;
}

/** A box's two edges and its middle along one axis. */
export const boxEdges = (box: Rect, axis: GuideAxis): number[] =>
	axis === "x"
		? [box.x, box.x + box.w / 2, box.x + box.w]
		: [box.y, box.y + box.h / 2, box.y + box.h];
