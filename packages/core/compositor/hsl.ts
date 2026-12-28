// HSL per colour (CapCut's 색상별 조정, feature `hsl`): hue, saturation and lightness of one of eight colour bands.
// Each band has its own hue range, slider scales, and saturation and lightness curves, set to match CapCut's. What is
// not confirmed against a CapCut render is where this step sits among the other 조정 (here: right after the colour
// lookup, before temperature, tint and the tone steps) - a hypothesis for AC-2.
import type { PixelData } from "./canvas.ts";
import { applyPerPixel } from "./wheels.ts";

/** [left_left, left, right, right_right] hue degrees: full effect from left to right, fading out to the outer two. */
const RANGES: readonly (readonly [number, number, number, number])[] = [
	[315, 330, 5, 20],
	[350, 20, 40, 60],
	[25, 50, 70, 90],
	[50, 70, 160, 190],
	[135, 165, 195, 225],
	[145, 180, 235, 275],
	[235, 255, 315, 335],
	[255, 285, 335, 5],
];
/** How the -100..100 sliders scale into degrees (hue), a share (saturation) and a share (lightness), per band. */
const HUE_SCALE = [0.25, 0.15, 0.3, 0.3, 0.4, 0.4, 0.4, 0.4];
const SAT_SCALE = [1, 1, 1, 1.1, 1, 1.2, 1, 1];
const LIGHT_DIVISOR = [2.7, 2.7, 2.7, 2.7, 2.2, 2.0, 2.7, 2.7];

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** 0..1 weight of hue `h` (degrees) in a band: 1 between left and right, a straight fade to 0 at the outer edges. */
export function hslBandWeight(
	h: number,
	band: readonly [number, number, number, number],
): number {
	const [ll, l, r, rr] = band;
	if (mod(h - l, 360) <= mod(r - l, 360)) return 1;
	const up = mod(l - ll, 360);
	const dUp = mod(h - ll, 360);
	if (up > 0 && dUp <= up) return dUp / up;
	const down = mod(rr - r, 360);
	const dDown = mod(h - r, 360);
	if (down > 0 && dDown <= down) return 1 - dDown / down;
	return 0;
}

export interface HslAdjust {
	/** Band index 1..8 (`HSL_COLORS`). */
	readonly color: number;
	/** -1..1 (the slider / 100). */
	readonly hue: number;
	readonly saturation: number;
	readonly lightness: number;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const delta = max - min;
	const l = (max + min) / 2;
	if (delta === 0) return [0, 0, l];
	const s = l <= 0.5 ? delta / (max + min) : delta / (2 - (max + min));
	let h: number;
	if (max === r) h = (60 * (g - b)) / delta + (g >= b ? 0 : 360);
	else if (max === g) h = (60 * (b - r)) / delta + 120;
	else h = (60 * (r - g)) / delta + 240;
	return [h, s, l];
}

function hueToRgb(p: number, q: number, t: number): number {
	let x = t;
	if (x < 0) x += 1;
	if (x > 1) x -= 1;
	if (x < 1 / 6) return p + (q - p) * 6 * x;
	if (x < 1 / 2) return q;
	if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
	return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
	if (s === 0) return [l, l, l];
	const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
	const p = 2 * l - q;
	const hh = h / 360;
	return [
		hueToRgb(p, q, hh + 1 / 3),
		hueToRgb(p, q, hh),
		hueToRgb(p, q, hh - 1 / 3),
	];
}

/** One pixel (0..1 channels) through the adjustment of one band. */
export function hslPixel(
	rgb: readonly [number, number, number],
	a: HslAdjust,
): [number, number, number] {
	const k = a.color - 1;
	const band = RANGES[k] as readonly [number, number, number, number];
	let [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
	const w = hslBandWeight(h, band);
	if (w === 0) return [rgb[0], rgb[1], rgb[2]];
	const dHue = a.hue * 100 * (HUE_SCALE[k] as number) * w;
	let dSat = a.saturation * 100 * (SAT_SCALE[k] as number) * w;
	let dLight = (a.lightness * 100 * w) / (LIGHT_DIVISOR[k] as number);
	h = mod(h + dHue, 360);
	dSat = Math.min(1, Math.max(-1, dSat / 100));
	if (dSat < 0) s *= 1 + dSat;
	else {
		dSat /= 2;
		s *= 1 + dSat;
	}
	dLight = Math.min(1, Math.max(-1, dLight / 100));
	const ratio = l >= 0.5 ? s : s * 2 * l;
	if (dLight <= 0) l += ratio * (1 - l) * dLight;
	else l += ratio * (1.15 - l) * ((1 - dSat) * dLight);
	s = Math.min(1, Math.max(0, s));
	l = Math.min(1, Math.max(0, l));
	const out = hslToRgb(h, s, l);
	return [
		Math.min(1, Math.max(0, out[0])),
		Math.min(1, Math.max(0, out[1])),
		Math.min(1, Math.max(0, out[2])),
	];
}

/** Applies the adjustment to 8-bit RGBA pixels in place; transparent pixels are left alone. */
export function applyHsl(px: PixelData, a: HslAdjust): void {
	if (a.hue === 0 && a.saturation === 0 && a.lightness === 0) return;
	applyPerPixel(px, (rgb) => hslPixel(rgb, a));
}
