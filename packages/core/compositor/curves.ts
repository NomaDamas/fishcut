// Colour curves (CapCut's 곡선, feature `color-curves`): one curve each for red, green, blue and luma. A curve is a
// chain of Bezier segments (anchor, handle, handle, anchor ...) solved for y at each x by bisection on t, the ends
// extended straight (slope limited to 10). Red, green and blue are each moved by their own curve, then the luma curve
// adds the change of luma it asks for on top. What is not confirmed against a CapCut render is where this step sits
// among the other 조정 (here: after the HSL band) - a hypothesis for AC-2.
import type { PixelData } from "./canvas.ts";
import { applyPerPixel, gray } from "./wheels.ts";

/** Flat `[x0, y0, x1, y1, ...]` Bezier chain per channel (kinds `parseCurvePoints`); a missing channel is straight. */
export interface CurvesAdjust {
	readonly y?: readonly number[];
	readonly r?: readonly number[];
	readonly g?: readonly number[];
	readonly b?: readonly number[];
}

const SLOPE_STEP = 1 / 256;
const SLOPE_LIMIT = 10;
const T_EPSILON = 0.00005;

function bezier(
	p0: number,
	p1: number,
	p2: number,
	p3: number,
	t: number,
): number {
	const a = (1 - t) * p0 + t * p1;
	const b = (1 - t) * p1 + t * p2;
	const c = (1 - t) * p2 + t * p3;
	const d = (1 - t) * a + t * b;
	const e = (1 - t) * b + t * c;
	return (1 - t) * d + t * e;
}

/** The curve's y at x inside the chain's x range (the effect's `genBezierY`). */
function chainY(pts: readonly number[], x: number): number {
	const px = (i: number) => pts[i * 2] as number;
	const py = (i: number) => pts[i * 2 + 1] as number;
	const anchors = (pts.length / 2 - 1) / 3 + 1;
	const last = (anchors - 1) * 3;
	if (x < px(0)) return line(px(0), py(0), px(1), py(1), x);
	if (x > px(last))
		return line(px(last - 1), py(last - 1), px(last), py(last), x);
	let i = 1;
	while (i < anchors - 1 && x >= px(i * 3)) i++;
	const [p0, p1, p2, p3] = [
		(i - 1) * 3,
		(i - 1) * 3 + 1,
		(i - 1) * 3 + 2,
		i * 3,
	];
	const [x0, x1, x2, x3] = [px(p0), px(p1), px(p2), px(p3)];
	let t: number;
	if (Math.abs(x0 - x) < T_EPSILON) t = 0;
	else if (Math.abs(x3 - x) < T_EPSILON) t = 1;
	else {
		let lo = 0;
		let hi = 1;
		t = 0.5;
		for (let n = 0; n < 20; n++) {
			const at = bezier(x0, x1, x2, x3, t);
			if (Math.abs(at - x) < T_EPSILON) break;
			if (at < x) lo = t;
			else hi = t;
			t = (lo + hi) / 2;
		}
	}
	return bezier(py(p0), py(p1), py(p2), py(p3), t);
}

function line(
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	x: number,
): number {
	if (x2 <= x1) return x > x2 ? y2 : y1;
	return ((x - x1) * (y2 - y1)) / (x2 - x1) + y1;
}

/** One channel's curve as a function of 0..1 and a bit beyond: the table the effect bakes, then straight ends. */
export function curveFunction(pts: readonly number[]): (x: number) => number {
	const size = 1024;
	const table = Float64Array.from({ length: size + 1 }, (_, i) =>
		chainY(pts, i / size),
	);
	const at = (x: number) => {
		const f = Math.min(size, Math.max(0, x * size));
		const i = Math.min(size - 1, Math.floor(f));
		return (
			(table[i] as number) * (1 - (f - i)) + (table[i + 1] as number) * (f - i)
		);
	};
	// the end slope: the change over one step beside the end, limited
	const slope = (dy: number) =>
		Math.min(SLOPE_LIMIT, Math.max(-SLOPE_LIMIT, dy / SLOPE_STEP));
	return (x) => {
		if (x < 0) return at(0) + slope(at(SLOPE_STEP) - at(0)) * x;
		if (x > 1) return at(1) + slope(at(1) - at(1 - SLOPE_STEP)) * (x - 1);
		return at(x);
	};
}

/** One pixel (0..1 channels) through the curves. */
export function curvesPixel(
	rgb: readonly [number, number, number],
	fn: {
		readonly y?: (x: number) => number;
		readonly r?: (x: number) => number;
		readonly g?: (x: number) => number;
		readonly b?: (x: number) => number;
	},
): [number, number, number] {
	const [r, g, b] = rgb;
	const out: [number, number, number] = [
		fn.r ? fn.r(r) : r,
		fn.g ? fn.g(g) : g,
		fn.b ? fn.b(b) : b,
	];
	if (fn.y) {
		const add = fn.y(gray(r, g, b)) - gray(out[0], out[1], out[2]);
		out[0] += add;
		out[1] += add;
		out[2] += add;
	}
	return out;
}

/** Applies the curves to 8-bit RGBA pixels in place; transparent pixels are left alone. */
export function applyCurves(px: PixelData, a: CurvesAdjust): void {
	const fn = {
		y: a.y ? curveFunction(a.y) : undefined,
		r: a.r ? curveFunction(a.r) : undefined,
		g: a.g ? curveFunction(a.g) : undefined,
		b: a.b ? curveFunction(a.b) : undefined,
	};
	if (!fn.y && !fn.r && !fn.g && !fn.b) return;
	applyPerPixel(px, (rgb) => curvesPixel(rgb, fn));
}
