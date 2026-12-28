// Where each segment lands, read from a frame plan: what the preview draws its selection boxes around and what
// `frames.render` writes as `boxes` (#2595). A segment's box is the union of its ops' rectangles before their matrix
// (the planner gives every op of one segment the same matrix), then that matrix: an oriented rectangle. Text ops have
// glyph pen positions, so their rectangles come from a text measure the caller passes in (Canvas2D with the loaded
// fonts).
import type { DrawOp, FramePlan, Matrix, Rect } from "./plan.ts";

export interface Point {
	x: number;
	y: number;
}

export interface SegmentBox {
	segment_id: string;
	layer: number;
	/** Union of the segment's op rectangles before `matrix`, canvas px. */
	rect: Rect;
	matrix: Matrix;
}

/** Width and the extent above and below the baseline of `text` drawn in a CSS `font`, px. */
export type MeasureText = (
	font: string,
	text: string,
) => { width: number; ascent: number; descent: number };

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function opRect(op: DrawOp, measure: MeasureText): Rect | undefined {
	if (op.kind === "adjust-layer") return undefined; // the whole frame, no box of its own
	if (op.kind !== "text") return op.dst;
	let left = Number.POSITIVE_INFINITY;
	let top = Number.POSITIVE_INFINITY;
	let right = Number.NEGATIVE_INFINITY;
	let bottom = Number.NEGATIVE_INFINITY;
	for (const g of op.glyphs) {
		const m = measure(op.font, g.text);
		left = Math.min(left, g.x);
		right = Math.max(right, g.x + m.width);
		top = Math.min(top, g.y - m.ascent);
		bottom = Math.max(bottom, g.y + m.descent);
	}
	if (!Number.isFinite(left)) return undefined;
	return { x: left, y: top, w: right - left, h: bottom - top };
}

function union(a: Rect, b: Rect): Rect {
	const x = Math.min(a.x, b.x);
	const y = Math.min(a.y, b.y);
	return {
		x,
		y,
		w: Math.max(a.x + a.w, b.x + b.w) - x,
		h: Math.max(a.y + a.h, b.y + b.h) - y,
	};
}

/** One box per drawn segment, bottom layer first (the plan's draw order). */
export function segmentBoxes(
	plan: FramePlan,
	measure: MeasureText,
): SegmentBox[] {
	const boxes = new Map<string, SegmentBox>();
	for (const op of plan.ops) {
		const rect = opRect(op, measure);
		if (!rect) continue;
		const known = boxes.get(op.segment_id);
		if (known) known.rect = union(known.rect, rect);
		else
			boxes.set(op.segment_id, {
				segment_id: op.segment_id,
				layer: op.layer,
				rect,
				matrix: op.matrix ?? IDENTITY,
			});
	}
	return [...boxes.values()];
}

export function apply(m: Matrix, p: Point): Point {
	return {
		x: m[0] * p.x + m[2] * p.y + m[4],
		y: m[1] * p.x + m[3] * p.y + m[5],
	};
}

/** The upright rectangle around a box as drawn (its matrix applied), canvas px: what the 맞춤 buttons line up. */
export function boundsOf(box: SegmentBox): Rect {
	const r = box.rect;
	const corners = [
		apply(box.matrix, { x: r.x, y: r.y }),
		apply(box.matrix, { x: r.x + r.w, y: r.y }),
		apply(box.matrix, { x: r.x, y: r.y + r.h }),
		apply(box.matrix, { x: r.x + r.w, y: r.y + r.h }),
	];
	const xs = corners.map((c) => c.x);
	const ys = corners.map((c) => c.y);
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** `MeasureText` over a 2D context that has the fonts the frame is drawn with. */
export function canvasMeasure(
	ctx: {
		font: string;
		measureText(text: string): {
			width: number;
			fontBoundingBoxAscent: number;
			fontBoundingBoxDescent: number;
		};
	} | null,
): MeasureText {
	return (font, text) => {
		const size = Number(/([\d.]+)px/.exec(font)?.[1] ?? 16);
		if (!ctx)
			return {
				width: size * 0.6 * text.length,
				ascent: size * 0.8,
				descent: size * 0.2,
			};
		ctx.font = font;
		const m = ctx.measureText(text);
		return {
			width: m.width,
			ascent: m.fontBoundingBoxAscent || size * 0.8,
			descent: m.fontBoundingBoxDescent || size * 0.2,
		};
	};
}
