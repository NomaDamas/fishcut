// 안내선 and 미리보기 격자 (glossary, #2595): lines a person puts on the preview to line pictures and words up with. They
// belong to the document, so the screen, the CLI and an agent read the same ones and every change is one history entry,
// but nothing draws them into a video, a cover or a card picture, and a person's draft approval does not depend on them
// (stages.ts `draftSha256`). Positions are whole canvas pixels from the left or the top edge. Everything that shows,
// sticks to or reports them asks this file where the lines are.
import type { Canvas, VideoDocument } from "./types.ts";

/** `x`: an upright line, `at` px from the left edge. `y`: a level line, `at` px from the top edge. */
export type GuideAxis = "x" | "y";
export const GUIDE_AXES: readonly GuideAxis[] = ["x", "y"];

export interface Guide {
	readonly id: string;
	readonly axis: GuideAxis;
	readonly at: number;
	/** What the line is for ("제목 위"), so a person and an agent can call it by name. */
	readonly name?: string;
}

export interface GridMargin {
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
}

/** `cells`: columns and rows inside a margin, `gap` px apart. `square`: square cells of `size` px from the middle out. */
export type GuideGrid =
	| {
			readonly kind: "cells";
			readonly columns: number;
			readonly rows: number;
			readonly gap: number;
			readonly margin: GridMargin;
	  }
	| { readonly kind: "square"; readonly size: number };

export const GUIDES_MAX = 100;
export const GUIDE_NAME_MAX = 40;
/** The most columns or rows of a grid. */
export const GRID_COUNT_MAX = 24;
export const GRID_SQUARE_MIN = 8;

type Size = Pick<Canvas, "width" | "height">;

export const guideSide = (axis: GuideAxis, canvas: Size): number =>
	axis === "x" ? canvas.width : canvas.height;

const NO_MARGIN: GridMargin = { top: 0, right: 0, bottom: 0, left: 0 };

export const GRID_PRESETS = ["thirds", "center", "square"] as const;
export type GridPreset = (typeof GRID_PRESETS)[number];

/** A grid to start from: 3등분, 중앙선, or 정사각 (12 cells on the short side). */
export function gridPreset(preset: GridPreset, canvas: Size): GuideGrid {
	if (preset === "square")
		return {
			kind: "square",
			size: Math.max(
				GRID_SQUARE_MIN,
				Math.round(Math.min(canvas.width, canvas.height) / 12),
			),
		};
	const n = preset === "thirds" ? 3 : 2;
	return { kind: "cells", columns: n, rows: n, gap: 0, margin: NO_MARGIN };
}

/** The preset a grid still is, or undefined once someone changed it. */
export function gridPresetOf(
	grid: GuideGrid,
	canvas: Size,
): GridPreset | undefined {
	return GRID_PRESETS.find((id) => sameGrid(grid, gridPreset(id, canvas)));
}

export function sameGrid(a: GuideGrid, b: GuideGrid): boolean {
	if (a.kind === "square") return b.kind === "square" && a.size === b.size;
	return (
		b.kind === "cells" &&
		a.columns === b.columns &&
		a.rows === b.rows &&
		a.gap === b.gap &&
		a.margin.top === b.margin.top &&
		a.margin.right === b.margin.right &&
		a.margin.bottom === b.margin.bottom &&
		a.margin.left === b.margin.left
	);
}

/** From and to of one column (or row), whole canvas px. */
export type GridBand = readonly [from: number, to: number];

/** The columns (`x`) or rows (`y`) of a cells grid; none when the margin and the gaps leave no room for them. */
export function gridBands(
	grid: GuideGrid,
	axis: GuideAxis,
	canvas: Size,
): GridBand[] {
	if (grid.kind === "square") return [];
	const { margin, gap } = grid;
	const [count, from, after] =
		axis === "x"
			? [grid.columns, margin.left, margin.right]
			: [grid.rows, margin.top, margin.bottom];
	const cell =
		(guideSide(axis, canvas) - from - after - gap * (count - 1)) / count;
	if (cell < 1) return [];
	return Array.from({ length: count }, (_, i) => {
		const start = from + i * (cell + gap);
		return [Math.round(start), Math.round(start + cell)] as const;
	});
}

/** Every line of a grid along one axis, whole canvas px, in order; a line on the canvas's own edge is left out. */
export function gridLines(
	grid: GuideGrid,
	axis: GuideAxis,
	canvas: Size,
): number[] {
	const side = guideSide(axis, canvas);
	const at: number[] = [];
	if (grid.kind === "square") {
		at.push(side / 2);
		for (let k = 1; side / 2 - k * grid.size > 0; k++)
			at.push(side / 2 - k * grid.size, side / 2 + k * grid.size);
	} else for (const band of gridBands(grid, axis, canvas)) at.push(...band);
	const lines = new Set(at.map((v) => Math.round(v)));
	return [...lines].filter((v) => v > 0 && v < side).sort((a, b) => a - b);
}

/** A line something can stand on. `guide` names a placed 안내선. */
export interface GuideStop {
	readonly at: number;
	readonly kind: "guide" | "grid" | "center";
	readonly guide?: string;
}

/**
 * The lines along one axis, placed ones first: of two at the same place the placed one is meant. `center` is the
 * canvas's own middle, which is there without any line.
 */
export function guideStops(
	doc: Pick<VideoDocument, "canvas" | "guides" | "grid">,
	axis: GuideAxis,
): GuideStop[] {
	return [
		...(doc.guides ?? [])
			.filter((g) => g.axis === axis)
			.map((g) => ({ at: g.at, kind: "guide" as const, guide: g.id })),
		{ at: guideSide(axis, doc.canvas) / 2, kind: "center" as const },
		...(doc.grid ? gridLines(doc.grid, axis, doc.canvas) : []).map((at) => ({
			at,
			kind: "grid" as const,
		})),
	];
}

/**
 * The same lines on a canvas of another size: they keep their place as a share of the picture, as the segments do
 * (their positions are shares of the canvas). A gap and a square cell follow the short side.
 */
export function resizeGuides(
	doc: VideoDocument,
	from: Size,
	to: Size,
): Pick<VideoDocument, "guides" | "grid"> {
	const kx = to.width / from.width;
	const ky = to.height / from.height;
	const short =
		Math.min(to.width, to.height) / Math.min(from.width, from.height);
	const px = (v: number, k: number) => Math.round(v * k);
	const guides = doc.guides?.map((g) => ({
		...g,
		at: px(g.at, g.axis === "x" ? kx : ky),
	}));
	let grid = doc.grid;
	if (grid?.kind === "square")
		grid = {
			...grid,
			size: Math.max(GRID_SQUARE_MIN, px(grid.size, short)),
		};
	else if (grid) {
		const m = grid.margin;
		const next = {
			...grid,
			gap: px(grid.gap, short),
			margin: {
				top: px(m.top, ky),
				right: px(m.right, kx),
				bottom: px(m.bottom, ky),
				left: px(m.left, kx),
			},
		};
		// many rows on a side that became short: the gaps alone could fill it
		grid = gridFits(next, to) ? next : { ...next, gap: 0 };
	}
	return { ...(guides ? { guides } : {}), ...(grid ? { grid } : {}) };
}

/** Whether every column and row of a grid has room on the canvas. */
export function gridFits(grid: GuideGrid, canvas: Size): boolean {
	return (
		grid.kind === "square" ||
		GUIDE_AXES.every((axis) => gridBands(grid, axis, canvas).length > 0)
	);
}

/** `at` px as the `x` or `y` of `segment.set_transform` (-1..1, 0 the middle): where a segment's middle has to be. */
export function guidePosition(
	axis: GuideAxis,
	at: number,
	canvas: Size,
): number {
	return Math.round((2 * at * 1e5) / guideSide(axis, canvas) - 1e5) / 1e5;
}

export interface GuidesReport {
	canvas: { width: number; height: number };
	guides: (Guide & { position: number })[];
	grid:
		| (GuideGrid & {
				/** Columns and rows of a cells grid, or the lines of a square one, px. */
				x: readonly (GridBand | number)[];
				y: readonly (GridBand | number)[];
		  })
		| null;
}

/** What the CLI and an agent read: the lines in canvas px, each with its `position` for `segment.set_transform`. */
export function guidesReport(
	doc: Pick<VideoDocument, "canvas" | "guides" | "grid">,
): GuidesReport {
	const { width, height } = doc.canvas;
	const { grid } = doc;
	const along = (axis: GuideAxis) =>
		!grid
			? []
			: grid.kind === "square"
				? gridLines(grid, axis, doc.canvas)
				: gridBands(grid, axis, doc.canvas);
	return {
		canvas: { width, height },
		guides: (doc.guides ?? []).map((g) => ({
			...g,
			position: guidePosition(g.axis, g.at, doc.canvas),
		})),
		grid: grid ? { ...grid, x: along("x"), y: along("y") } : null,
	};
}
