// Source-time evaluation is shared by the planner and validation of a persisted original clock.
import { type Curve, curveOf, paramAt, splitCurve } from "./bezier.ts";
import type { Keyframe, SourceClock, SourceRange } from "./types.ts";

interface SpeedPiece {
	from: number;
	to: number;
	first: number;
	last: number;
	/** Integral from 0 to from. */
	before: number;
	curve?: Curve;
}

interface SpeedTable {
	duration: number;
	first: number;
	last: number;
	total: number;
	pieces: SpeedPiece[];
}

const tables = new WeakMap<readonly Keyframe[], SpeedTable>();

/** On a nonnegative Bézier span, integrate v(u) * x'(u). This polynomial has degree at most five,
 * so three-point Gauss–Legendre quadrature is exact in real arithmetic, including for a partial span. */
function bezierArea(c: Curve, end: number): number {
	const density = (u: number) => {
		const v = 1 - u;
		const speed =
			v * v * v * c[0][1] +
			3 * v * v * u * c[1][1] +
			3 * v * u * u * c[2][1] +
			u * u * u * c[3][1];
		const dx =
			3 *
			(v * v * (c[1][0] - c[0][0]) +
				2 * v * u * (c[2][0] - c[1][0]) +
				u * u * (c[3][0] - c[2][0]));
		return Math.max(0, speed) * dx;
	};
	const mid = end / 2;
	const offset = mid * Math.sqrt(3 / 5);
	return (
		mid *
		((5 / 9) * (density(mid - offset) + density(mid + offset)) +
			(8 / 9) * density(mid))
	);
}

function pieceArea(p: SpeedPiece, t: number): number {
	if (p.curve) return bezierArea(p.curve, t === p.to ? 1 : paramAt(p.curve, t));
	const dt = t - p.from;
	return dt * (p.first + ((p.last - p.first) * dt) / (2 * (p.to - p.from)));
}

function tableOf(column: readonly Keyframe[], duration: number): SpeedTable {
	const hit = tables.get(column);
	if (hit && hit.duration === duration) return hit;
	const first = column[0] as Keyframe,
		last = column[column.length - 1] as Keyframe;
	const table: SpeedTable = {
		duration,
		first: Math.max(0, first.value),
		last: Math.max(0, last.value),
		total: 0,
		pieces: [],
	};
	function append(
		from: number,
		to: number,
		a: number,
		b: number,
		curve?: Curve,
	) {
		if (to <= from) return;
		const p: SpeedPiece = {
			from,
			to,
			first: a,
			last: b,
			before: table.total,
			...(curve ? { curve } : {}),
		};
		table.pieces.push(p);
		table.total += pieceArea(p, to);
	}
	// Overshooting handles can take an otherwise positive curve below zero. The control polygon bounds
	// the curve. Split only spans straddling zero; each span with uniform sign integrates either the cubic or zero.
	function appendCurve(c: Curve, depth = 0): void {
		if (!c.every((p) => Number.isFinite(p[1]))) {
			table.total = Number.NaN;
			return;
		}
		if (c.every((p) => p[1] <= 0)) {
			append(c[0][0], c[3][0], 0, 0);
			return;
		}
		if (c.every((p) => p[1] >= 0) || depth >= 48) {
			append(c[0][0], c[3][0], c[0][1], c[3][1], c);
			return;
		}
		const [left, right] = splitCurve(c, 0.5);
		appendCurve(left, depth + 1);
		appendCurve(right, depth + 1);
	}
	append(0, first.at_us, table.first, table.first);
	for (let i = 1; i < column.length; i++) {
		const a = column[i - 1] as Keyframe,
			b = column[i] as Keyframe;
		if (a.interp === "bezier" && a.bezier) appendCurve(curveOf(a, b));
		else
			append(
				a.at_us,
				b.at_us,
				a.value,
				a.interp === "hold" ? a.value : b.value,
			);
	}
	append(last.at_us, duration, table.last, table.last);
	tables.set(column, table);
	return table;
}

/** Integral from 0 to t; an outward trim extends the nearest endpoint speed. */
function integral(table: SpeedTable, t: number): number {
	if (t <= 0) return table.first * t;
	if (t >= table.duration)
		return table.total + table.last * (t - table.duration);
	let lo = 0,
		hi = table.pieces.length - 1;
	while (lo < hi) {
		const mid = lo + Math.floor((hi - lo) / 2);
		if ((table.pieces[mid] as SpeedPiece).to <= t) lo = mid + 1;
		else hi = mid;
	}
	const piece = table.pieces[lo] as SpeedPiece;
	return piece.before + pieceArea(piece, t);
}

/** Compute a rounded video/command time or fractional audio time using the original range and curve. */
export function evaluateSourceTime(
	source: SourceRange,
	duration: number,
	speed: readonly Keyframe[] | undefined,
	t: number,
	rounded: boolean,
): number {
	if (t === 0) return source.in_us;
	if (t === duration) return source.out_us;
	const span = source.out_us - source.in_us;
	if (!speed?.length) {
		// Ordinary 1x media remain exactly 1x, including when t*duration would lose integer precision.
		const delta = span === duration ? t : (t * span) / duration;
		return source.in_us + (rounded ? Math.round(delta) : delta);
	}
	const table = tableOf(speed, duration);
	const value =
		source.in_us +
		(table.total <= 0
			? (t * span) / duration
			: (span * integral(table, t)) / table.total);
	return rounded ? Math.round(value) : value;
}

/** A slice translates local time onto the preserved original clock, including an outward trim's extrapolation. */
export function sourceClockTime(
	clock: SourceClock,
	localUs: number,
	rounded = true,
): number {
	const t = clock.offset_us + localUs;
	if (!Number.isFinite(t) || Math.abs(t) > Number.MAX_SAFE_INTEGER)
		throw new RangeError("source clock time exceeds the safe integer range");
	return evaluateSourceTime(
		clock.source,
		clock.duration_us,
		clock.speed,
		t,
		rounded,
	);
}

/** Inverse on the original clock. A source moment beyond the original window uses its outward-trim endpoint speed. */
export function invertSourceTime(
	source: SourceRange,
	duration: number,
	speed: readonly Keyframe[] | undefined,
	wanted: number,
): number {
	if (wanted === source.in_us) return 0;
	if (wanted === source.out_us) return duration;
	const span = source.out_us - source.in_us;
	if (!speed?.length) return (wanted - source.in_us) / (span / duration);
	const table = tableOf(speed, duration);
	if (table.total <= 0) return (wanted - source.in_us) / (span / duration);
	if (wanted < source.in_us)
		return ((wanted - source.in_us) * table.total) / span / table.first;
	if (wanted > source.out_us)
		return (
			duration + ((wanted - source.out_us) * table.total) / span / table.last
		);
	let lo = 0,
		hi = duration;
	for (let i = 0; i < 64; i++) {
		const mid = lo + (hi - lo) / 2;
		if (mid === lo || mid === hi) break;
		const at = source.in_us + (span * integral(table, mid)) / table.total;
		if (at < wanted) lo = mid;
		else hi = mid;
	}
	return lo + (hi - lo) / 2;
}

/** Mean speed of a curve over duration, including any held leading or trailing span. */
export function curveMean(
	column: readonly Keyframe[],
	duration: number,
): number {
	return tableOf(column, duration).total / duration;
}
