// Colour wheels (CapCut's 색 휠, feature `color-wheels`): the primary wheels (lift, gamma, gain, offset per channel and
// for luma and saturation) and the log wheels (shadow, midtone, highlight, offset per channel and saturation). Here
// are how the panel's -1..1 sliders become the wheel values, the per-channel wheel curve, the luma and saturation
// steps, and the log wheels' cubic joins between ranges. What is not confirmed against a CapCut render is where these
// steps sit among the other 조정 (here: after the curves, primary before log) and whether a segment can hold both at
// once - hypotheses for AC-2.
import { LOG_RANGE_DEFAULT } from "../kinds/picture-look.ts";
import type { PixelData } from "./canvas.ts";

/** The panel's sliders by core prop name (`wheel_lift_r`, `log_shadow_s` ...), each -1..1; a missing one is 0. */
export type WheelValues = { readonly [prop: string]: number };

export const gray = (r: number, g: number, b: number) =>
	0.2126 * r + 0.7152 * g + 0.0722 * b;
const clamp = (v: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, v));
const slider = (v: WheelValues, name: string) => clamp(v[name] ?? 0, -1, 1);

function adjustSaturation(
	c: [number, number, number],
	p: number,
): [number, number, number] {
	const y = gray(c[0], c[1], c[2]) * (1 - p);
	return [y + p * c[0], y + p * c[1], y + p * c[2]];
}

// ---- primary wheels ----

const liftOf = (v: number) => (v > 0 ? v * 0.5 : v);
const gammaOf = (v: number) => (v < 0 ? 1 - v * 4 : 1 / (1 + v * 4));
const gammaSatOf = (v: number) => (v < 0 ? 1 - v * 4 : 1 / (1 + v * v * 4));
const gainOf = (v: number) => (v < 0 ? 1 + v * 0.999 : 1 + v * v * 4);
const gainSatOf = (v: number) => (v < 0 ? 1 + v * 0.999 : 1 + v * v * 2);

function primaryWheel(
	src: number,
	liftIn: number,
	gamma: number,
	gainIn: number,
	offset: number,
): number {
	const lift = Math.min(liftIn, 0.4995);
	let liftX = lift / (lift - 0.5);
	const gainX = 1 / Math.max(gainIn, 0.001);
	liftX = Math.min(liftX, gainX - 0.0005);
	const res = (src - offset - liftX) / (gainX - liftX) + offset;
	return res >= 0 ? res ** gamma : -((-res) ** gamma);
}

/** One pixel (0..1 channels) through the primary wheels. */
export function primaryWheelPixel(
	rgb: readonly [number, number, number],
	values: WheelValues,
): [number, number, number] {
	const s = (n: string) => slider(values, n);
	const off = [
		s("wheel_offset_r"),
		s("wheel_offset_g"),
		s("wheel_offset_b"),
	] as const;
	const res: [number, number, number] = [
		rgb[0] + off[0],
		rgb[1] + off[1],
		rgb[2] + off[2],
	];
	const baseY = primaryWheel(
		gray(res[0], res[1], res[2]),
		liftOf(s("wheel_lift_y")),
		gammaOf(s("wheel_gamma_y")),
		gainOf(s("wheel_gain_y")),
		gray(off[0], off[1], off[2]),
	);
	const channels = ["r", "g", "b"] as const;
	for (const [i, c] of channels.entries())
		res[i] = primaryWheel(
			res[i] as number,
			liftOf(s(`wheel_lift_${c}`)),
			gammaOf(s(`wheel_gamma_${c}`)),
			gainOf(s(`wheel_gain_${c}`)),
			off[i] as number,
		);
	// keep the luma the luma wheel asked for (LumaMix is 1 in CapCut's start state)
	const keep = baseY - gray(res[0], res[1], res[2]);
	res[0] += keep;
	res[1] += keep;
	res[2] += keep;
	const y = gray(res[0], res[1], res[2]);
	const delta =
		s("wheel_offset_s") +
		(primaryWheel(y, s("wheel_lift_s") * 0.5, 1, 1, 0) - y) +
		(primaryWheel(y, 0, gammaSatOf(s("wheel_gamma_s")), 1, 0) - y) +
		(primaryWheel(y, 0, 1, gainSatOf(s("wheel_gain_s")), 0) - y);
	return adjustSaturation(res, clamp(delta + 1, 0, 3));
}

// ---- log wheels ----

const EPS = 1e-6;
const MAX_SLOPE = 9;
const RNG_T = 0.05;

const shadowOf = (v: number) => (v < 0 ? -2.7 * v * v : v);
const highlightOf = (v: number) => (v > 0 ? 3.6 * v * v : v);

function getShadow(x: number, shadow: number, down: number): number {
	if (shadow > 0) return x * (1 - shadow) + down * shadow;
	const slope = (down - shadow) / Math.max(down, EPS);
	return slope <= MAX_SLOPE
		? x * slope + shadow
		: x * MAX_SLOPE + (1 - MAX_SLOPE) * down;
}

function shadowSlope(shadow: number, down: number): number {
	if (shadow > 0) return 1 - shadow;
	if (down < 0.01) return 1 + 100 * (MAX_SLOPE - 1) * down;
	return Math.min((down - shadow) / Math.max(down, EPS), MAX_SLOPE);
}

function getHighlights(x: number, hi: number, up: number): number {
	if (hi > 0) {
		const slope = (1 - up + hi) / Math.max(1 - up, EPS);
		return slope <= MAX_SLOPE
			? x * slope - (up * hi) / Math.max(1 - up, EPS)
			: x * MAX_SLOPE + (1 - MAX_SLOPE) * up;
	}
	return x * (1 + hi) - up * hi;
}

function highlightSlope(hi: number, up: number): number {
	if (hi > 0) {
		if (up > 0.99) return 1 + 100 * (MAX_SLOPE - 1) * (1 - up);
		return Math.min((1 - up + hi) / Math.max(1 - up, EPS), MAX_SLOPE);
	}
	return 1 + hi;
}

function midtoneParam(m: number): number {
	return (
		1 -
		1.10145 * m +
		0.906076 * m ** 2 -
		0.681492 * m ** 3 -
		0.253415 * m ** 4 +
		0.272653 * m ** 5 +
		1.09324 * m ** 6 -
		0.909166 * m ** 7
	);
}

function getMidtone(x: number, mid: number, down: number, up: number): number {
	const diff = up - down;
	const m = midtoneParam(mid);
	const u = (x - down) / Math.max(diff, EPS);
	const r = 1 - u ** m;
	return (1 - r ** (1 / m)) * diff + down;
}

function midtoneSlope(
	x: number,
	mid: number,
	down: number,
	up: number,
): number {
	const diff = up - down;
	const m = midtoneParam(mid);
	const u = (x - down) / Math.max(diff, EPS);
	const r = 1 - u ** m;
	return r ** (1 / m - 1) * Math.max(u, EPS) ** (m - 1);
}

type Cubic = readonly [number, number, number, number];

function cubicThrough(
	x1: number,
	y1: number,
	k1: number,
	x2: number,
	y2: number,
	k2: number,
): Cubic {
	const f = x1 === x2 ? -EPS : x1 - x2;
	const a3 = -(2 * (y1 - y2) - (k1 + k2) * f) / f ** 3;
	const a2 = ((k1 - k2) / f - 3 * a3 * (x1 + x2)) * 0.5;
	const a1 = k1 - 2 * a2 * x1 - 3 * a3 * x1 * x1;
	const a0 = y1 - a1 * x1 - a2 * x1 * x1 - a3 * x1 ** 3;
	return [a0, a1, a2, a3];
}

interface LogChannel {
	readonly shadow: number;
	readonly midtone: number;
	readonly highlights: number;
	readonly offset: number;
	readonly s2m: Cubic;
	readonly h2m: Cubic;
	readonly s2h: Cubic;
}

function logChannel(
	shadow: number,
	midtone: number,
	highlights: number,
	offset: number,
	down: number,
	up: number,
): LogChannel {
	const mid = (down + up) / 2;
	const sx = Math.max(down - RNG_T, -down);
	const s2mX2 = Math.min(down + RNG_T, mid);
	const h2mX1 = Math.max(up - RNG_T, mid);
	const hx = Math.min(up + RNG_T, 2 - up);
	return {
		shadow,
		midtone,
		highlights,
		offset,
		s2m: cubicThrough(
			sx,
			getShadow(sx, shadow, down),
			shadowSlope(shadow, down),
			s2mX2,
			getMidtone(s2mX2, midtone, down, up),
			midtoneSlope(s2mX2, midtone, down, up),
		),
		h2m: cubicThrough(
			h2mX1,
			getMidtone(h2mX1, midtone, down, up),
			midtoneSlope(h2mX1, midtone, down, up),
			hx,
			getHighlights(hx, highlights, up),
			highlightSlope(highlights, up),
		),
		s2h: cubicThrough(
			sx,
			getShadow(sx, shadow, down),
			shadowSlope(shadow, down),
			hx,
			getHighlights(hx, highlights, up),
			highlightSlope(highlights, up),
		),
	};
}

const cubic = (x: number, c: Cubic) =>
	c[0] + c[1] * x + c[2] * x * x + c[3] * x ** 3;

function logWheel(x0: number, c: LogChannel, down: number, up: number): number {
	const x = x0 + c.offset;
	const mid = (down + up) / 2;
	if (up - down < 0.05 && down - RNG_T < x && x < up + RNG_T)
		return cubic(x, c.s2h);
	if (x <= down - RNG_T) return getShadow(x, c.shadow, down);
	if (down - RNG_T < x && x < Math.min(down + RNG_T, mid))
		return cubic(x, c.s2m);
	if (down + RNG_T <= x && x <= up - RNG_T)
		return getMidtone(x, c.midtone, down, up);
	if (Math.max(up - RNG_T, mid) < x && x < up + RNG_T) return cubic(x, c.h2m);
	return getHighlights(x, c.highlights, up);
}

/** The log wheels' values for one set of sliders, ready for `logWheelPixel` (the work done once per segment). */
export interface LogWheelSetup {
	readonly down: number;
	readonly up: number;
	readonly r: LogChannel;
	readonly g: LogChannel;
	readonly b: LogChannel;
	readonly s: LogChannel;
	readonly offsetS: number;
}

export function logWheelSetup(values: WheelValues): LogWheelSetup {
	const s = (n: string) => slider(values, n);
	const up = clamp(values.log_range_up ?? LOG_RANGE_DEFAULT.up, 0, 1);
	const down = Math.min(
		clamp(values.log_range_down ?? LOG_RANGE_DEFAULT.down, 0, 1),
		up,
	);
	const channel = (c: "r" | "g" | "b" | "s") => {
		const half = c === "s" ? 0.5 : 1;
		return logChannel(
			shadowOf(s(`log_shadow_${c}`) * half),
			s(`log_midtone_${c}`),
			highlightOf(s(`log_highlight_${c}`) * half),
			c === "s" ? 0 : s(`log_offset_${c}`),
			down,
			up,
		);
	};
	return {
		down,
		up,
		r: channel("r"),
		g: channel("g"),
		b: channel("b"),
		s: channel("s"),
		offsetS: s("log_offset_s"),
	};
}

/** One pixel (0..1 channels) through the log wheels. */
export function logWheelPixel(
	rgb: readonly [number, number, number],
	w: LogWheelSetup,
): [number, number, number] {
	const res: [number, number, number] = [
		logWheel(rgb[0], w.r, w.down, w.up),
		logWheel(rgb[1], w.g, w.down, w.up),
		logWheel(rgb[2], w.b, w.down, w.up),
	];
	const y = gray(res[0], res[1], res[2]);
	const dst = logWheel(y, w.s, w.down, w.up);
	const delta = (dst - y) * 12 + w.offsetS;
	return adjustSaturation(res, clamp(delta + 1, 0, 12));
}

/** Whether any slider of the group is set. */
export function hasWheelValues(values: WheelValues, prefix: string): boolean {
	return Object.entries(values).some(
		([k, v]) => k.startsWith(prefix) && v !== 0,
	);
}

/** Runs `f` over the colour of every non-transparent pixel (0..1 channels) and writes the clamped result back. */
export function applyPerPixel(
	px: PixelData,
	f: (rgb: [number, number, number]) => [number, number, number],
): void {
	const d = px.data;
	for (let i = 0; i < d.length; i += 4) {
		if (d[i + 3] === 0) continue;
		const [r, g, b] = f([
			(d[i] as number) / 255,
			(d[i + 1] as number) / 255,
			(d[i + 2] as number) / 255,
		]);
		d[i] = Math.round(clamp(r, 0, 1) * 255);
		d[i + 1] = Math.round(clamp(g, 0, 1) * 255);
		d[i + 2] = Math.round(clamp(b, 0, 1) * 255);
	}
}

/** Applies the primary wheels, then the log wheels, to 8-bit RGBA pixels in place. */
export function applyWheels(px: PixelData, values: WheelValues): void {
	if (hasWheelValues(values, "wheel_"))
		applyPerPixel(px, (rgb) => primaryWheelPixel(rgb, values));
	if (hasWheelValues(values, "log_")) {
		const setup = logWheelSetup(values);
		applyPerPixel(px, (rgb) => logWheelPixel(rgb, setup));
	}
}
