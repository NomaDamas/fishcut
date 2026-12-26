import type { Keyframe } from "./types.ts";

/** A point in the (time µs, value) plane. */
export type CurvePoint = readonly [number, number];
/** A cubic bezier move in the (time, value) plane: start, two handles, end. */
export type Curve = readonly [CurvePoint, CurvePoint, CurvePoint, CurvePoint];

const lerpPt = (p: CurvePoint, q: CurvePoint, s: number): CurvePoint => [
	p[0] + (q[0] - p[0]) * s,
	p[1] + (q[1] - p[1]) * s,
];

/** The curve cut at parameter s (de Casteljau): the part before and the part after. */
export function splitCurve(c: Curve, s: number): [Curve, Curve] {
	const ab = lerpPt(c[0], c[1], s);
	const bc = lerpPt(c[1], c[2], s);
	const cd = lerpPt(c[2], c[3], s);
	const abc = lerpPt(ab, bc, s);
	const bcd = lerpPt(bc, cd, s);
	const m = lerpPt(abc, bcd, s);
	return [
		[c[0], ab, abc, m],
		[m, bcd, cd, c[3]],
	];
}

/** The parameter where the curve reaches time `t` (the time of a keyframe move only goes forward). */
export function paramAt(c: Curve, t: number): number {
	const x = (s: number) =>
		(1 - s) ** 3 * c[0][0] +
		3 * (1 - s) ** 2 * s * c[1][0] +
		3 * (1 - s) * s * s * c[2][0] +
		s ** 3 * c[3][0];
	let lo = 0;
	let hi = 1;
	for (let i = 0; i < 64; i++) {
		const mid = (lo + hi) / 2;
		if (x(mid) < t) lo = mid;
		else hi = mid;
	}
	return (lo + hi) / 2;
}

/** The move from keyframe `a` to `b` as a curve (a straight one for linear). */
export function curveOf(a: Keyframe, b: Keyframe): Curve {
	const p0: CurvePoint = [a.at_us, a.value];
	const p3: CurvePoint = [b.at_us, b.value];
	if (a.interp === "bezier" && a.bezier) {
		const dt = b.at_us - a.at_us;
		const dv = b.value - a.value;
		const [x1, y1, x2, y2] = a.bezier;
		return [
			p0,
			[a.at_us + x1 * dt, a.value + y1 * dv],
			[a.at_us + x2 * dt, a.value + y2 * dv],
			p3,
		];
	}
	return [p0, lerpPt(p0, p3, 1 / 3), lerpPt(p0, p3, 2 / 3), p3];
}
