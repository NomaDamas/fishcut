// Draw order of a CapCut draft -> the core's track layers (goal capcut-render row 9). CapCut draws each 조각 by its
// own `render_index`, lowest first; the core draws whole tracks by `layer`. Two tracks get an order only where their
// 조각 are on screen at the same time; the layers are the track order that keeps every such pair (a
// topological order, ties by the track list). Pairs that disagree with each other (a cycle) cannot be one track order:
// they are counted and the track list breaks the tie.
import type { Json } from "../kernel/index.ts";
import { asInt, asObj, type Obj } from "./obj.ts";

export interface LayerTrack {
	/** Audio tracks take no layer. */
	readonly visual: boolean;
	readonly segments: readonly {
		readonly start: number;
		readonly end: number;
		readonly renderIndex: number;
	}[];
}

export interface Layers {
	/** Layer per track (undefined for audio), 0 at the bottom. */
	readonly layers: readonly (number | undefined)[];
	/** Overlapping 조각 pairs whose CapCut order the layers do not keep. */
	readonly conflicts: number;
}

/**
 * The layers of a draft's raw `tracks` list (`visual` says which of them are picture tracks): the draw-order facts of
 * each 조각 are its place on the timeline and its `render_index`.
 */
export function draftLayers(
	tracks: readonly unknown[],
	visual: (track: Obj | undefined) => boolean,
): Layers {
	return layersOf(
		tracks.map((raw) => {
			const t = asObj(raw);
			return {
				visual: visual(t),
				segments: ((t?.segments as Json[] | undefined) ?? []).map((sraw) => {
					const so = asObj(sraw);
					const tr = asObj(so?.target_timerange);
					const start = asInt(tr?.start) ?? 0;
					return {
						start,
						end: start + (asInt(tr?.duration) ?? 0),
						renderIndex:
							typeof so?.render_index === "number" ? so.render_index : 0,
					};
				}),
			};
		}),
	);
}

export function layersOf(tracks: readonly LayerTrack[]): Layers {
	const visual = tracks.flatMap((t, i) => (t.visual ? [i] : []));
	const n = visual.length;
	// below[a][b]: some 조각 of a must be under some 조각 of b
	const below: Set<number>[] = visual.map(() => new Set());
	for (let a = 0; a < n; a++)
		for (let b = 0; b < n; b++) {
			if (a === b) continue;
			const sa = (tracks[visual[a] as number] as LayerTrack).segments;
			const sb = (tracks[visual[b] as number] as LayerTrack).segments;
			for (const x of sa)
				for (const y of sb)
					if (
						x.start < y.end &&
						y.start < x.end &&
						x.renderIndex < y.renderIndex
					)
						below[a]?.add(b);
		}
	const indeg = visual.map(() => 0);
	for (let a = 0; a < n; a++)
		for (const b of below[a] as Set<number>)
			indeg[b] = (indeg[b] as number) + 1;
	const order: number[] = [];
	const done = new Set<number>();
	while (order.length < n) {
		let pick = -1;
		for (let a = 0; a < n; a++)
			if (!done.has(a) && indeg[a] === 0) {
				pick = a;
				break;
			}
		// a cycle: the lowest track in the list goes next
		if (pick < 0)
			for (let a = 0; a < n && pick < 0; a++) if (!done.has(a)) pick = a;
		done.add(pick);
		order.push(pick);
		for (const b of below[pick] as Set<number>)
			indeg[b] = (indeg[b] as number) - 1;
	}
	const rank = new Map(order.map((a, r) => [a, r]));
	let conflicts = 0;
	for (let a = 0; a < n; a++)
		for (let b = 0; b < n; b++) {
			if (a === b || (rank.get(a) as number) < (rank.get(b) as number))
				continue;
			// a is drawn over b: count b's 조각 that CapCut puts over a's
			const sa = (tracks[visual[a] as number] as LayerTrack).segments;
			const sb = (tracks[visual[b] as number] as LayerTrack).segments;
			for (const x of sa)
				for (const y of sb)
					if (
						x.start < y.end &&
						y.start < x.end &&
						x.renderIndex < y.renderIndex
					)
						conflicts++;
		}
	const layers: (number | undefined)[] = tracks.map(() => undefined);
	visual.forEach((ti, a) => {
		layers[ti] = rank.get(a);
	});
	return { layers, conflicts };
}
