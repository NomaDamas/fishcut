// The geometry of the 시청 유지 graph (#2865): seconds across, percent left up, the line nearest the pointer, and where its
// words and its tip stand. Pure; the drawing is `ui/WatchGraph.tsx`. A line is drawn in a box of 1000 by 1000 that the
// screen stretches, so a change of width draws no line again; words and pointers are in px.
import {
	type CurvePoint,
	leftAt,
	leftAtEnd,
	type WatchCurve,
	type WatchDrop,
} from "@fishcut/core/publishing/watch-curve";

/** The percent at the graph's top edge. Replays count, so a line can start above it: it is cut there. */
export const TOP_LEFT = 150;
/** The lines across, from the top. */
export const LEFT_LINES = [150, 100, 50, 0] as const;
/** The graph's height in px (WatchGraph.module.css). */
export const PLOT_HEIGHT = 300;
/** A press takes the nearest line within this many px, up or down. */
const REACH = 16;
/** The step of a second a person chooses, on the graph and on the card. */
export const SECOND_STEP = 0.5;

/** The last second a curve has a value at: the video's end when it reaches it. */
export const curveEnd = (curve: WatchCurve): number =>
	leftAtEnd(curve) === undefined
		? (curve.points.at(-1)?.second ?? 0)
		: curve.seconds;

/**
 * What was left at a second of a curve. A curve that reaches the end says it for the video's last instants too, which are
 * past its last point when that stands at the 99th hundredth.
 */
export const leftOn = (curve: WatchCurve, second: number): number | undefined =>
	leftAt(curve, second) ??
	(second <= curveEnd(curve) ? leftAtEnd(curve) : undefined);

/** The points a curve is drawn through: from the video's first instant, which is before its first point. */
export function drawnPoints(curve: WatchCurve): readonly CurvePoint[] {
	const [first] = curve.points;
	return first && first.second > 0
		? [{ second: 0, left: first.left }, ...curve.points]
		: curve.points;
}

/** The seconds across: the longest video rounded up to ten, at least twenty. */
export const secondsAcross = (curves: readonly WatchCurve[]): number =>
	Math.max(
		20,
		Math.ceil(Math.max(0, ...curves.map((curve) => curve.seconds)) / 10) * 10,
	);

/** The seconds with a label: every ten, or fewer where the labels would run into each other. */
export function secondLabels(across: number, width: number): number[] {
	const room = 32;
	const step =
		[10, 20, 30, 60].find((by) => (by / across) * width >= room) ?? 60;
	return Array.from(
		{ length: Math.floor(across / step) + 1 },
		(_, i) => i * step,
	);
}

/** How far from the top a percent stands, as a part of the height; one past the top is on the edge. */
export const fromTop = (left: number, top: number = TOP_LEFT): number =>
	1 - Math.min(left, top) / top;

/** The path of a line in the stretched box, `across` seconds wide and `top` percent high. */
export const linePath = (
	points: readonly CurvePoint[],
	across: number,
	top: number = TOP_LEFT,
): string =>
	points
		.map(
			({ second, left }, i) =>
				`${i ? "L" : "M"}${((second / across) * 1000).toFixed(1)} ${((1 - left / top) * 1000).toFixed(1)}`,
		)
		.join("");

export type Plot = {
	width: number;
	height: number;
	/** The seconds across it. */
	across: number;
};
export type Spot = { x: number; y: number };

/** Where a second and a percent stand in the plot, in px. */
export const spotOf = (
	{ second, left }: CurvePoint,
	{ width, height, across }: Plot,
): Spot => ({ x: (second / across) * width, y: fromTop(left) * height });

/** The second under a place across the plot, on the step a person chooses by. */
export const secondUnder = (x: number, { width, across }: Plot): number =>
	Math.min(
		across,
		Math.max(0, Math.round(((x / width) * across) / SECOND_STEP) * SECOND_STEP),
	);

/** The line nearest the pointer at the second under it, and that second; none when no line is within reach. */
export function nearestLine(
	lines: Iterable<readonly [key: string, curve: WatchCurve]>,
	pointer: Spot,
	plot: Plot,
): { key: string; second: number; left: number } | undefined {
	const second = secondUnder(pointer.x, plot);
	let nearest: { key: string; second: number; left: number } | undefined;
	let far = REACH;
	for (const [key, curve] of lines) {
		const left = leftOn(curve, second);
		if (left === undefined) continue;
		const away = Math.abs(fromTop(left) * plot.height - pointer.y);
		if (away > far || (nearest && away === far)) continue;
		far = away;
		nearest = { key, second, left };
	}
	return nearest;
}

/** The words at the lines' ends, with the room each takes. */
const WORD = { height: 18, usual: 34, picked: 60 };
type Box = { left: number; top: number };

/**
 * Where 「평소」 and 「고른 영상」 stand: over the end of their lines and inside the plot. Where the two would lie on each other
 * the picked video's word gives way, to the side of 평소 its line ends on.
 */
export function endWords(
	{ usual, picked }: { usual?: CurvePoint; picked?: CurvePoint },
	plot: Plot,
): { usual?: Box; picked?: Box } {
	const place = (end: CurvePoint | undefined, width: number) => {
		if (!end) return undefined;
		const { x, y } = spotOf(end, plot);
		return {
			left: Math.max(0, Math.min(x + 4, plot.width - width)),
			top: Math.max(0, Math.min(y - 22, plot.height - WORD.height)),
		};
	};
	const own = place(usual, WORD.usual);
	const its = place(picked, WORD.picked);
	if (!own || !its || !usual || !picked) return { usual: own, picked: its };
	const beside =
		its.left >= own.left + WORD.usual || own.left >= its.left + WORD.picked;
	if (beside || Math.abs(its.top - own.top) >= WORD.height)
		return { usual: own, picked: its };
	const under = own.top + WORD.height + 1;
	const over = own.top - WORD.height - 1;
	const fits = (top: number) => top >= 0 && top <= plot.height - WORD.height;
	const wanted = picked.left <= usual.left ? [under, over] : [over, under];
	return {
		usual: own,
		picked: { left: its.left, top: wanted.find(fits) ?? under },
	};
}

/** The tip's box (WatchGraph.module.css keeps it within this height). */
const TIP = { width: 250, height: 130, gap: 14, edge: 8 };

/**
 * Where the tip stands so that it covers neither the pointer nor the dot on the line and stays in the plot: beside them
 * at the top, else, where neither side has room, over or under them.
 */
export function tipPlace(
	spots: readonly [Spot, ...Spot[]],
	{ width }: Plot,
): { left: number; width: number; top?: number; bottom?: number } {
	const own = Math.min(TIP.width, width);
	const xs = spots.map((spot) => spot.x);
	const right = Math.max(...xs) + TIP.gap;
	if (right + own <= width) return { left: right, width: own, top: TIP.edge };
	const left = Math.min(...xs) - TIP.gap - own;
	if (left >= 0) return { left, width: own, top: TIP.edge };
	const middle = Math.max(0, Math.min(spots[0].x - own / 2, width - own));
	const highest = Math.min(...spots.map((spot) => spot.y));
	return highest > TIP.edge + TIP.height
		? { left: middle, width: own, top: TIP.edge }
		: { left: middle, width: own, bottom: TIP.edge };
}

/**
 * The percent at the top edge of the card's curve. It stops at 200: a video can start at ten times that, and on a card this
 * low everything under 100% would be pressed flat. A line over it runs along the edge (`keptUnder`).
 */
export const cardTop = (curve: WatchCurve): number =>
	curve.points.some((point) => point.left > TOP_LEFT) ? 200 : TOP_LEFT;

/**
 * The points of a line that runs along the top edge while it is over it. It has a point where it crosses the edge, so under
 * it the line, and the mark on it, stand where they would.
 */
export const keptUnder = (
	points: readonly CurvePoint[],
	top: number,
): CurvePoint[] =>
	points.flatMap((point, i) => {
		const before = points[i - 1];
		const kept = { ...point, left: Math.min(point.left, top) };
		if (!before || before.left > top === point.left > top) return [kept];
		const along = (top - before.left) / (point.left - before.left);
		const second = before.second + (point.second - before.second) * along;
		return [{ second, left: top }, kept];
	});

/** The points of a curve from one second to another, which are on it whether or not it has points there. */
export function partOf(
	curve: WatchCurve,
	from: number,
	to: number,
): CurvePoint[] {
	const at = (second: number) => {
		const left = leftOn(curve, second);
		return left === undefined ? [] : [{ second, left }];
	};
	return [
		...at(from),
		...curve.points.filter(({ second }) => second > from && second < to),
		...at(to),
	];
}

/** Where the card starts when no second was pressed and the video lost no more than usual anywhere: just past its hook. */
const HOOK_SECOND = 3;

/** The second the card stands at first: the pressed one, else the start of the place that lost the most over 평소. */
export function firstSecond(
	pressed: number | undefined,
	curve: WatchCurve,
	drops: readonly WatchDrop[],
): number {
	const over = ({ lost, usual }: WatchDrop) => lost - usual;
	const [first, ...others] = drops;
	const worst =
		first && others.reduce((a, b) => (over(b) > over(a) ? b : a), first);
	return Math.min(pressed ?? worst?.from ?? HOOK_SECOND, curveEnd(curve));
}
