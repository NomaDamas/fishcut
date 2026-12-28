// Where each segment landed on the preview, read from the frame plan the compositor drew, and the math of a drag
// on the preview. Pure functions in canvas pixels (the document's own pixel size); the overlay converts pointer
// positions into canvas pixels with the canvas element's on-screen box, so the result holds at any fit or zoom.
// The boxes themselves are `segmentBoxes` of core's planner (boxes.ts), which `frames.render` uses too.
import {
	apply,
	type Matrix,
	type Point,
	type SegmentBox,
} from "@fishcut/core/planner";

export {
	apply,
	boundsOf,
	type MeasureText,
	type Point,
	type SegmentBox,
	segmentBoxes,
} from "@fishcut/core/planner";

/** Same boxes in the same order (playback of a still layout keeps the old list, so nothing re-renders). */
export function sameBoxes(
	a: readonly SegmentBox[],
	b: readonly SegmentBox[],
): boolean {
	if (a.length !== b.length) return false;
	return a.every((x, i) => {
		const y = b[i] as SegmentBox;
		return (
			x.segment_id === y.segment_id &&
			x.layer === y.layer &&
			x.rect.x === y.rect.x &&
			x.rect.y === y.rect.y &&
			x.rect.w === y.rect.w &&
			x.rect.h === y.rect.h &&
			x.matrix.every((v, j) => v === y.matrix[j])
		);
	});
}

function invert(m: Matrix): Matrix | undefined {
	const det = m[0] * m[3] - m[1] * m[2];
	if (Math.abs(det) < 1e-9) return undefined;
	const a = m[3] / det;
	const b = -m[1] / det;
	const c = -m[2] / det;
	const d = m[0] / det;
	return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export function contains(box: SegmentBox, p: Point): boolean {
	const inv = invert(box.matrix);
	if (!inv || box.rect.w <= 0 || box.rect.h <= 0) return false;
	const q = apply(inv, p);
	const r = box.rect;
	return q.x >= r.x && q.x <= r.x + r.w && q.y >= r.y && q.y <= r.y + r.h;
}

/** The top box under `p` that `pickable` allows (the plan draws later boxes over earlier ones). */
export function pick(
	boxes: readonly SegmentBox[],
	p: Point,
	pickable: (segmentId: string) => boolean = () => true,
): SegmentBox | undefined {
	for (let i = boxes.length - 1; i >= 0; i--) {
		const b = boxes[i] as SegmentBox;
		if (pickable(b.segment_id) && contains(b, p)) return b;
	}
	return undefined;
}

/** The box as a centre, a size and a clockwise angle (degrees): what a rotated CSS box needs. */
export function orientedBox(box: SegmentBox): {
	cx: number;
	cy: number;
	w: number;
	h: number;
	angle: number;
} {
	const m = box.matrix;
	const r = box.rect;
	const c = apply(m, { x: r.x + r.w / 2, y: r.y + r.h / 2 });
	return {
		cx: c.x,
		cy: c.y,
		w: Math.hypot(m[0], m[1]) * r.w,
		h: Math.hypot(m[2], m[3]) * r.h,
		angle: (Math.atan2(m[1], m[0]) * 180) / Math.PI,
	};
}

// --- drags ------------------------------------------------------------------------------------------------

/** A segment's transform where the drag began (the values at the playhead, keyframes included). */
export interface StartTransform {
	x: number;
	y: number;
	scale_x: number;
	scale_y: number;
	rotation: number;
}

export interface CanvasSize {
	width: number;
	height: number;
}

export const SCALE_MIN = 0.01;
export const SCALE_MAX = 100;
/** Shift while rotating snaps to this many degrees. */
export const ROTATION_SNAP_DEG = 15;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const round = (v: number, digits: number) => {
	const k = 10 ** digits;
	return Math.round(v * k) / k;
};

/** The segment's pivot in canvas px: its position (-1..1 from the centre), which scale and rotation turn about. */
export function pivot(start: StartTransform, canvas: CanvasSize): Point {
	return {
		x: ((start.x + 1) / 2) * canvas.width,
		y: ((start.y + 1) / 2) * canvas.height,
	};
}

/** Moving by (dx, dy) canvas px: the new position, kept inside -1..1 (the document's range for the centre). */
export function moveBy(
	start: StartTransform,
	dx: number,
	dy: number,
	canvas: CanvasSize,
): { x: number; y: number } {
	return {
		x: round(clamp(start.x + (2 * dx) / canvas.width, -1, 1), 5),
		y: round(clamp(start.y + (2 * dy) / canvas.height, -1, 1), 5),
	};
}

/** How far a drag goes: with `axisLock` (Shift) only along the larger of the two directions. */
export function dragBy(
	dx: number,
	dy: number,
	axisLock: boolean,
): [dx: number, dy: number] {
	if (!axisLock) return [dx, dy];
	return Math.abs(dx) >= Math.abs(dy) ? [dx, 0] : [0, dy];
}

/** `p` in the segment's own axes: relative to the pivot, rotated back by the segment's rotation. */
function local(start: StartTransform, centre: Point, p: Point): Point {
	const r = (-start.rotation * Math.PI) / 180;
	const dx = p.x - centre.x;
	const dy = p.y - centre.y;
	return {
		x: dx * Math.cos(r) - dy * Math.sin(r),
		y: dx * Math.sin(r) + dy * Math.cos(r),
	};
}

/**
 * Dragging a corner handle from `from` to `to` (canvas px): the scale turns about the pivot, so each axis
 * scales by how far the pointer now is from the pivot along it. `keepRatio` (Shift) scales both by the change
 * of the distance.
 */
export function scaleFromHandle(
	start: StartTransform,
	canvas: CanvasSize,
	from: Point,
	to: Point,
	keepRatio = false,
): { scale_x: number; scale_y: number } {
	const c = pivot(start, canvas);
	const a = local(start, c, from);
	const b = local(start, c, to);
	const fix = (v: number) => round(clamp(v, SCALE_MIN, SCALE_MAX), 4);
	const uniform = Math.hypot(b.x, b.y) / Math.max(1e-6, Math.hypot(a.x, a.y));
	if (keepRatio)
		return {
			scale_x: fix(start.scale_x * uniform),
			scale_y: fix(start.scale_y * uniform),
		};
	// a press almost on the pivot's axis has no lever on that axis: that axis follows the distance instead
	const fx = Math.abs(a.x) < 2 ? uniform : Math.abs(b.x) / Math.abs(a.x);
	const fy = Math.abs(a.y) < 2 ? uniform : Math.abs(b.y) / Math.abs(a.y);
	return { scale_x: fix(start.scale_x * fx), scale_y: fix(start.scale_y * fy) };
}

/**
 * Dragging the rotation handle from `from` to `to`: the rotation changes by the angle the pointer swept about
 * the pivot (clockwise positive, as the planner draws). `snap` (Shift) lands on whole 15 degree steps.
 */
export function rotateFromHandle(
	start: StartTransform,
	canvas: CanvasSize,
	from: Point,
	to: Point,
	snap = false,
): { rotation: number } {
	const c = pivot(start, canvas);
	const a = Math.atan2(from.y - c.y, from.x - c.x);
	const b = Math.atan2(to.y - c.y, to.x - c.x);
	let delta = ((b - a) * 180) / Math.PI;
	if (delta > 180) delta -= 360;
	if (delta <= -180) delta += 360;
	let rotation = start.rotation + delta;
	if (snap)
		rotation = Math.round(rotation / ROTATION_SNAP_DEG) * ROTATION_SNAP_DEG;
	return { rotation: round(clamp(rotation, -36000, 36000), 1) };
}
