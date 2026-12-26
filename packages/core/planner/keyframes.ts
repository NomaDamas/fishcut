// Keyframe values. The document stores keyframe columns; the planner computes the value at a segment-local
// time (CapCut evaluates keyframes inside its engine; Fishcut does it here so the CLI, the daemon, preview and
// export all read the same numbers).
import {
	type Curve,
	type CurvePoint,
	curveOf,
	paramAt,
	splitCurve,
} from "../document/bezier.ts";
import type { Keyframe, Segment } from "../document/index.ts";

export { type Curve, type CurvePoint, curveOf, paramAt, splitCurve };

/**
 * 키프레임 곡선 presets (docs/glossary.md): the shapes a person picks for the move from one keyframe to the next.
 * Each is stored as the keyframe's `interp` (+ `bezier`); a custom curve is any other `bezier`. The control
 * points are the CSS easing curves of the same names.
 */
export const EASING_PRESETS = {
	linear: { interp: "linear" },
	hold: { interp: "hold" },
	ease_in: { interp: "bezier", bezier: [0.42, 0, 1, 1] },
	ease_out: { interp: "bezier", bezier: [0, 0, 0.58, 1] },
	ease_in_out: { interp: "bezier", bezier: [0.42, 0, 0.58, 1] },
	// the named easing families (sine, quad, cubic, circ, back), as their usual cubic-bezier fits
	sine_in: { interp: "bezier", bezier: [0.12, 0, 0.39, 0] },
	quad_in: { interp: "bezier", bezier: [0.11, 0, 0.5, 0] },
	cubic_in: { interp: "bezier", bezier: [0.32, 0, 0.67, 0] },
	sine_out: { interp: "bezier", bezier: [0.61, 1, 0.88, 1] },
	quad_out: { interp: "bezier", bezier: [0.5, 1, 0.89, 1] },
	cubic_out: { interp: "bezier", bezier: [0.33, 1, 0.68, 1] },
	sine_in_out: { interp: "bezier", bezier: [0.37, 0, 0.63, 1] },
	quad_in_out: { interp: "bezier", bezier: [0.45, 0, 0.55, 1] },
	cubic_in_out: { interp: "bezier", bezier: [0.65, 0, 0.35, 1] },
	circ_in_out: { interp: "bezier", bezier: [0.85, 0, 0.15, 1] },
	// back: overshoots below the start (in) or past the end (out), y outside 0..1
	back_in: { interp: "bezier", bezier: [0.36, 0, 0.66, -0.56] },
	back_out: { interp: "bezier", bezier: [0.34, 1.56, 0.64, 1] },
} as const satisfies {
	readonly [name: string]: Pick<Keyframe, "interp" | "bezier">;
};
export type EasingPreset = keyof typeof EASING_PRESETS;
export const EASING_PRESET_NAMES = Object.keys(
	EASING_PRESETS,
) as readonly EasingPreset[];

/** The preset a keyframe's curve matches, or "custom" for any other bezier. */
export function easingOf(
	kf: Pick<Keyframe, "interp" | "bezier">,
): EasingPreset | "custom" {
	if (kf.interp !== "bezier") return kf.interp;
	const b = kf.bezier;
	for (const name of EASING_PRESET_NAMES) {
		const p: Pick<Keyframe, "interp" | "bezier"> = EASING_PRESETS[name];
		if (p.bezier && b && p.bezier.every((v, i) => v === b[i])) return name;
	}
	return "custom";
}

/**
 * y of a CSS-style cubic bezier easing (P0 = 0,0, P3 = 1,1) at x in 0..1. Newton steps with a bisection
 * fallback; x1 and x2 lie in 0..1 (the document checks), so x(s) is monotonic and the root is unique.
 */
export function cubicBezier(
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	x: number,
): number {
	if (x <= 0) return 0;
	if (x >= 1) return 1;
	const cx = 3 * x1;
	const bx = 3 * (x2 - x1) - cx;
	const ax = 1 - cx - bx;
	const cy = 3 * y1;
	const by = 3 * (y2 - y1) - cy;
	const ay = 1 - cy - by;
	const sx = (s: number) => ((ax * s + bx) * s + cx) * s;
	let s = x;
	for (let i = 0; i < 8; i++) {
		const err = sx(s) - x;
		if (Math.abs(err) < 1e-13) return ((ay * s + by) * s + cy) * s;
		const d = (3 * ax * s + 2 * bx) * s + cx;
		if (Math.abs(d) < 1e-6) break;
		s -= err / d;
		if (s < 0 || s > 1) break;
	}
	let lo = 0;
	let hi = 1;
	s = x;
	for (let i = 0; i < 40; i++) {
		const v = sx(s);
		if (Math.abs(v - x) < 1e-13) break;
		if (v < x) lo = s;
		else hi = s;
		s = (lo + hi) / 2;
	}
	return ((ay * s + by) * s + cy) * s;
}

/**
 * Value of a keyframe column at segment-local time `t` (µs). Before the first keyframe the first value holds,
 * after the last the last value holds. Between two keyframes the left keyframe's `interp` decides.
 */
export function evaluateKeyframes(
	column: readonly Keyframe[],
	t: number,
): number {
	const n = column.length;
	const first = column[0];
	if (!first) throw new Error("empty keyframe column");
	if (t <= first.at_us) return first.value;
	const last = column[n - 1] as Keyframe;
	if (t >= last.at_us) return last.value;
	// Binary search for the last keyframe at or before t.
	let lo = 0;
	let hi = n - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if ((column[mid] as Keyframe).at_us <= t) lo = mid;
		else hi = mid;
	}
	const a = column[lo] as Keyframe;
	const b = column[hi] as Keyframe;
	if (a.interp === "hold") return a.value;
	const u = (t - a.at_us) / (b.at_us - a.at_us);
	const e =
		a.interp === "bezier" && a.bezier
			? cubicBezier(a.bezier[0], a.bezier[1], a.bezier[2], a.bezier[3], u)
			: u;
	return a.value + (b.value - a.value) * e;
}

/** A numeric segment prop at local time `t`: the keyframe column when there is one, else the stored prop. */
export function propAt(
	segment: Segment,
	field: string,
	t: number,
	fallback: number,
): number {
	const column = segment.keyframes?.[field];
	if (column && column.length > 0) return evaluateKeyframes(column, t);
	const v = segment.props[field];
	return typeof v === "number" ? v : fallback;
}

const MAX_DEPTH = 12;
const EDGE = 1e-9;

/**
 * Keyframes that draw the curve from its start (its end point is the next keyframe's business): one bezier keyframe
 * when its handles stay inside its span in time, else the curve cut in halves until each part's do. A part whose
 * value does not move is linear when it is flat. Times are not rounded here.
 */
export function curveKeyframes(c: Curve, depth = 0): Keyframe[] {
	const [p0, p1, p2, p3] = c;
	const dt = p3[0] - p0[0];
	const dv = p3[1] - p0[1];
	const start = { at_us: p0[0], value: p0[1] };
	const line: Keyframe[] = [{ ...start, interp: "linear" }];
	if (dt <= 0) return line;
	const x1 = (p1[0] - p0[0]) / dt;
	const x2 = (p2[0] - p0[0]) / dt;
	const fits = x1 >= -EDGE && x1 <= 1 + EDGE && x2 >= -EDGE && x2 <= 1 + EDGE;
	const onChord = (p: CurvePoint) =>
		Math.abs((p[1] - p0[1]) * dt - dv * (p[0] - p0[0])) <=
		1e-12 * Math.max(1, Math.abs(dv) * dt);
	if (onChord(p1) && onChord(p2) && fits) return line;
	if (dv !== 0 && fits) {
		const unit = (v: number) => Math.min(1, Math.max(0, v));
		return [
			{
				...start,
				interp: "bezier",
				bezier: [
					unit(x1),
					(p1[1] - p0[1]) / dv,
					unit(x2),
					(p2[1] - p0[1]) / dv,
				],
			},
		];
	}
	if (depth >= MAX_DEPTH) return line;
	const [left, right] = splitCurve(c, 0.5);
	return [
		...curveKeyframes(left, depth + 1),
		...curveKeyframes(right, depth + 1),
	];
}

/**
 * The column cut to [from, to] (µs, from < to) and shifted so `from` becomes 0, drawing the same values over that
 * span: a move that crosses an edge is cut there (a new keyframe on the edge, the curve split exactly; a part whose
 * handles would leave its span is cut again, so a few keyframes may be added). A column whose keyframes all lie
 * outside becomes one keyframe holding the value of the span. Added keyframes sit on whole µs.
 */
export function clipColumn(
	column: readonly Keyframe[],
	from: number,
	to: number,
	sample = evaluateKeyframes,
): Keyframe[] {
	const first = column[0];
	if (!first) return [];
	const out: Keyframe[] = [];
	const n = column.length;
	// the move [a, b] cut to [lo, hi] (both inside it): its keyframes from lo on
	const piece = (a: Keyframe, b: Keyframe, lo: number, hi: number) => {
		if (a.interp === "hold") return [{ ...a, at_us: lo }];
		let c = curveOf(a, b);
		if (lo > a.at_us) c = splitCurve(c, paramAt(c, lo))[1];
		if (hi < b.at_us) c = splitCurve(c, paramAt(c, hi))[0];
		return curveKeyframes(c);
	};
	for (let i = 0; i < n; i++) {
		const a = column[i] as Keyframe;
		const b = column[i + 1];
		if (a.at_us > to) break;
		if (a.at_us === to || !b) {
			if (a.at_us >= from) out.push(a);
			break;
		}
		if (b.at_us <= from) continue;
		// the move [a, b] reaches into [from, to]
		const lo = Math.max(a.at_us, from);
		const hi = Math.min(b.at_us, to);
		if (lo === a.at_us && hi === b.at_us) out.push(a);
		else out.push(...piece(a, b, lo, hi));
		if (b.at_us > to) {
			out.push({
				at_us: to,
				value: sample([a, b], to),
				interp: "linear",
			});
			break;
		}
	}
	if (out.length === 0) {
		const t = first.at_us >= to ? from : to;
		return [{ at_us: 0, value: sample(column, t), interp: "linear" }];
	}
	return onWholeUs(out.map((k) => ({ ...k, at_us: k.at_us - from })));
}

/** Keyframe times rounded to whole µs; a keyframe that lands on the one before it takes that one's place. */
export function onWholeUs(column: readonly Keyframe[]): Keyframe[] {
	const out: Keyframe[] = [];
	for (const k of column) {
		const at = Math.round(k.at_us) || 0; // never -0
		const prev = out[out.length - 1];
		if (prev && at <= prev.at_us) {
			out[out.length - 1] = { ...k, at_us: prev.at_us };
			continue;
		}
		out.push(at === k.at_us ? k : { ...k, at_us: at });
	}
	return out;
}
