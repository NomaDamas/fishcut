// 조정 and 혼합 모드 (docs/glossary.md) of a segment at an instant. The kinds declare the fields
// (kinds/builtin.ts `ADJUST_FIELDS`, `BLEND_FIELDS`); the planner puts the values on the segment's draw ops and
// the compositor draws them, so preview and export match.
import type { Segment } from "../document/index.ts";
import { truthy } from "../kernel/optional.ts";
import {
	ADJUST_ONE_SIDED,
	ADJUST_PROPS,
	BLEND_MODES,
	type BlendMode,
} from "../kinds/builtin.ts";
import {
	CURVE_CHANNELS,
	HSL_COLORS,
	type HslColor,
	LOG_WHEEL_PROPS,
	PRIMARY_WHEEL_PROPS,
	parseCurvePoints,
} from "../kinds/picture-look.ts";
import { propAt } from "./keyframes.ts";
import type { Adjust, DrawOp, Matrix } from "./plan.ts";
import { speedEffectOf, speedEffectStrength } from "./speed-effects.ts";

const clamp = (v: number, lo = -1) => Math.min(1, Math.max(lo, v));

function hslValue(s: Segment, prop: string): number {
	const v = s.props[prop];
	return typeof v === "number" ? clamp(v) : 0;
}

/** The segment's adjustments at local time t; undefined when every value is 0 (the picture is unchanged). */
export function segmentAdjust(s: Segment, t: number): Adjust | undefined {
	const out: { -readonly [p in keyof Adjust]?: Adjust[p] } = {};
	for (const p of ADJUST_PROPS) {
		if (s.props[p] === undefined && !s.keyframes?.[p]) continue;
		const v = clamp(propAt(s, p, t, 0), ADJUST_ONE_SIDED.has(p) ? 0 : -1);
		if (v !== 0) out[p] = v;
	}
	// grain differs per frame and is the same for preview and export: the seed is the local time in whole ms
	if (out.grain) out.seed = Math.floor(t / 1000);
	const hue = hslValue(s, "hsl_hue");
	const sat = hslValue(s, "hsl_saturation");
	const light = hslValue(s, "hsl_lightness");
	if (hue || sat || light) {
		const color = HSL_COLORS.indexOf(
			(typeof s.props.hsl_color === "string"
				? s.props.hsl_color
				: "red") as HslColor,
		);
		out.hsl = {
			color: color < 0 ? 1 : color + 1,
			hue,
			saturation: sat,
			lightness: light,
		};
	}
	const curves: { [c: string]: readonly number[] } = {};
	for (const c of CURVE_CHANNELS) {
		const text = s.props[`curve_${c}`];
		const pts = typeof text === "string" ? parseCurvePoints(text) : undefined;
		if (pts) curves[c] = pts;
	}
	if (Object.keys(curves).length > 0) out.curves = curves;
	const wheels: { [p: string]: number } = {};
	for (const name of [...PRIMARY_WHEEL_PROPS, ...LOG_WHEEL_PROPS]) {
		const v = s.props[name];
		if (typeof v === "number" && v !== 0) wheels[name] = clamp(v);
	}
	for (const name of ["log_range_down", "log_range_up"]) {
		const v = s.props[name];
		if (
			typeof v === "number" &&
			Object.keys(wheels).some((k) => k.startsWith("log_"))
		)
			wheels[name] = clamp(v, 0);
	}
	if (Object.keys(wheels).length > 0) out.wheels = wheels;
	const lut = s.props.lut;
	if (typeof lut === "string" && lut !== "") {
		const k = s.props.lut_intensity;
		const intensity = typeof k === "number" ? clamp(k, 0) : 1;
		if (intensity > 0) out.lut = { path: lut, intensity };
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

/** The 속도 효과 look at local time t for a frame whose short side is `side` px; undefined when there is none. */
function speedLook(s: Segment, t: number, side: number) {
	const effect = speedEffectOf(s);
	if (!effect) return undefined;
	const k = speedEffectStrength(s, t);
	if (k <= 0) return undefined;
	const l = effect.look;
	const originalTime = (s.source_clock?.offset_us ?? 0) + t;
	return {
		flash: (l.flash ?? 0) * k,
		saturation: (l.saturation ?? 0) * k,
		blur: (l.blur ?? 0) * k * side,
		hue: (l.hue ?? 0) * k,
		dim: (l.dim ?? 0) * k,
		zoom: 1 + (l.zoom ?? 0) * k,
		// a shake that turns with time, the same for preview and export
		dx: (l.shake ?? 0) * k * side * Math.sin(originalTime / 23_000),
		dy: (l.shake ?? 0) * k * side * Math.cos(originalTime / 31_000),
	};
}

/** `m` with a scale by `z` about (cx, cy) and a shift by (dx, dy) after it. */
function around(
	m: Matrix | undefined,
	z: number,
	cx: number,
	cy: number,
	dx: number,
	dy: number,
): Matrix {
	const [a, b, c, d, e, f] = m ?? [1, 0, 0, 1, 0, 0];
	return [
		a * z,
		b * z,
		c * z,
		d * z,
		z * e + (1 - z) * cx + dx,
		z * f + (1 - z) * cy + dy,
	];
}

/** The segment's blend mode; undefined for normal. */
export function segmentBlend(
	s: Segment,
): Exclude<BlendMode, "normal"> | undefined {
	const b = s.props.blend;
	if (typeof b !== "string" || b === "normal") return undefined;
	return BLEND_MODES.includes(b as BlendMode)
		? (b as Exclude<BlendMode, "normal">)
		: undefined;
}

/**
 * Puts the segment's blend mode on `ops[from..]`, its adjustments on the picture ops among them, and its 속도 효과
 * (a look that follows how fast the segment runs) on all of them. `width` x `height` is the frame.
 */
export function applySegmentLook(
	s: Segment,
	t: number,
	ops: DrawOp[],
	from: number,
	width = 1080,
	height = 1920,
): void {
	if (from >= ops.length) return;
	const blend = segmentBlend(s);
	let adjust = segmentAdjust(s, t);
	const look = speedLook(s, t, Math.min(width, height));
	if (look) {
		adjust = {
			...adjust,
			...(look.saturation
				? { saturation: clamp((adjust?.saturation ?? 0) + look.saturation) }
				: {}),
			...truthy({ blur: look.blur, hue: look.hue }),
		};
		if (Object.keys(adjust).length === 0) adjust = undefined;
	}
	if (!blend && !adjust && !look) return;
	const end = ops.length;
	for (let i = from; i < end; i++) {
		const op = ops[i] as DrawOp;
		if (blend) op.blend = blend;
		if (adjust && (op.kind === "video" || op.kind === "image"))
			op.adjust = adjust;
		if (look) {
			if (look.dim) op.opacity *= 1 - look.dim;
			if (look.zoom !== 1 || look.dx || look.dy)
				op.matrix = around(
					op.matrix,
					look.zoom,
					width / 2,
					height / 2,
					look.dx,
					look.dy,
				);
		}
	}
	// 플래시: a white fill over the picture, as large as it is drawn
	const picture = ops
		.slice(from, end)
		.find((o) => o.kind === "video" || o.kind === "image");
	if (look?.flash && picture && "dst" in picture)
		ops.push({
			kind: "fill",
			layer: picture.layer,
			segment_id: picture.segment_id,
			opacity: Math.min(1, look.flash) * picture.opacity,
			dst: picture.dst,
			color: "#ffffff",
			...(picture.matrix ? { matrix: picture.matrix } : {}),
		});
}
