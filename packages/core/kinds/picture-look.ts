// What a picture segment (video, image) can do to its own pixels besides placement (docs/glossary.md): 마스크,
// 크로마 키, 배경 채우기 and 모션 블러 (CapCut식, #1169). The kinds declare these fields once; the planner turns them
// into plan values at an instant (planner/picture-look.ts) and the one compositor draws them in preview and export
// (compositor/picture-look.ts). Every field is optional: absent = off, so older documents keep their look and hash.
import {
	choice,
	type FieldSchema,
	flag,
	num,
	OPTIONAL,
	str,
} from "./fields.ts";

// limits several fields share (fields.ts `num`, `str`)
const OPTIONAL_COLOR = { pattern: "#[0-9A-Fa-f]{6}", optional: true } as const;
/** A panel slider, -1..1, and a part of a whole, 0..1; PLACE and SHARE are the same with keyframes. */
const SLIDER = { min: -1, max: 1, optional: true } as const;
const PART = { min: 0, max: 1, optional: true } as const;
const PLACE = { ...SLIDER, animatable: true } as const;
const SHARE = { ...PART, animatable: true } as const;
const SIZE = {
	min: 0,
	exclusiveMin: true,
	max: 4,
	optional: true,
	animatable: true,
} as const;

/**
 * Mask shapes, in the CapCut식 order. `split` keeps one side of a line through the centre, `band` the strip between
 * two parallel lines (its height), `text` the glyphs of `mask_text`. 브러시 and 펜 masks are not built (#1169).
 */
export const MASK_SHAPES = [
	"split",
	"band",
	"circle",
	"rectangle",
	"star",
	"heart",
	"text",
] as const;
export type MaskShape = (typeof MASK_SHAPES)[number];

/** Korean names the screen shows for the shapes (docs/glossary.md "마스크"). */
export const MASK_SHAPE_LABELS: { readonly [s in MaskShape]: string } = {
	split: "분할",
	band: "띠",
	circle: "원",
	rectangle: "직사각형",
	star: "별",
	heart: "하트",
	text: "글자",
};

/** Size a new mask starts at, as a fraction of the picture's width and height (CapCut식: a middle-sized shape). */
export const MASK_DEFAULT_SIZE = 0.5;

/** Fields `segment.set_mask` writes. Position and size are in the picture's own box, so the mask moves with it. */
export const MASK_FIELDS: FieldSchema = {
	mask: choice("Mask shape (absent = no mask)", MASK_SHAPES, OPTIONAL),
	mask_x: num(
		"Mask centre x in the picture, -1 left edge .. 1 right edge (absent = 0)",
		PLACE,
	),
	mask_y: num(
		"Mask centre y in the picture, -1 top edge .. 1 bottom edge (absent = 0)",
		PLACE,
	),
	mask_width: num(
		`Mask width as a fraction of the picture width (absent = ${MASK_DEFAULT_SIZE})`,
		SIZE,
	),
	mask_height: num(
		`Mask height as a fraction of the picture height (absent = ${MASK_DEFAULT_SIZE}); the band's thickness`,
		SIZE,
	),
	mask_rotation: num("Clockwise rotation of the mask (absent = 0)", {
		min: -36000,
		max: 36000,
		optional: true,
		animatable: true,
		unit: "deg",
	}),
	mask_feather: num(
		"Edge softness, 0 sharp .. 1 a blur as wide as half the shorter picture side (absent = 0)",
		SHARE,
	),
	mask_round: num(
		"Rectangle corner rounding, 0 square .. 1 fully round (absent = 0)",
		SHARE,
	),
	mask_invert: flag(
		"Show the outside of the shape instead (absent = false)",
		OPTIONAL,
	),
	mask_text: str("Letters of a text mask (absent = 텍스트)", {
		maxLength: 200,
		optional: true,
	}),
};

/** Fields `segment.set_chroma_key` writes. */
export const CHROMA_FIELDS: FieldSchema = {
	chroma_color: str(
		"Colour to remove #RRGGBB (absent = no chroma key)",
		OPTIONAL_COLOR,
	),
	chroma_strength: num(
		"How far from the colour a pixel still goes transparent, 0 .. 1 (absent = 0.4)",
		SHARE,
	),
	chroma_edge: num(
		"Width of the soft edge between removed and kept pixels, 0 .. 1 (absent = 0.1)",
		SHARE,
	),
};

export const CHROMA_DEFAULTS = { strength: 0.4, edge: 0.1 } as const;

/** What fills the canvas behind a picture segment (배경 채우기). */
export const BACKDROPS = ["color", "blur", "image"] as const;
export type Backdrop = (typeof BACKDROPS)[number];

export const BACKDROP_LABELS: { readonly [b in Backdrop]: string } = {
	color: "색",
	blur: "흐림",
	image: "사진",
};

/** Largest 배경 채우기 blur radius, as a fraction of the canvas's shorter side (backdrop_blur 1). */
export const BACKDROP_BLUR_MAX = 0.05;

/** Fields `segment.set_backdrop` writes. */
export const BACKDROP_FIELDS: FieldSchema = {
	backdrop: choice(
		"Fill of the canvas behind the segment: color, blur (the segment itself, enlarged and blurred) or image (absent = none)",
		BACKDROPS,
		OPTIONAL,
	),
	backdrop_color: str(
		"Colour of a color backdrop (absent = #000000)",
		OPTIONAL_COLOR,
	),
	backdrop_blur: num(
		"Blur strength of a blur backdrop, 0 .. 1 (absent = 0.5)",
		PART,
	),
	backdrop_asset: str("Image asset id of an image backdrop", OPTIONAL),
};

/** Fields `segment.set_motion_blur` writes. */
export const MOTION_BLUR_FIELDS: FieldSchema = {
	motion_blur: num(
		"Motion blur, 0 none .. 1 a shutter two frames long (absent = 0)",
		SHARE,
	),
};

/** Pictures blended per frame for motion blur, and the longest shutter in frames (motion_blur 1). */
export const MOTION_BLUR_SAMPLES = 5;
export const MOTION_BLUR_MAX_FRAMES = 2;

/**
 * Project lookup files and CapCut cache entries share the same intensity and renderer.
 */
export const LUT_FIELDS: FieldSchema = {
	lut: str(
		"Project luts/<sha256>.cube or a CapCut colour lookup table: a .cube, a 512x512 lookup picture (.png) or a .vf volume, or the folder of a CapCut filter, as a path relative to CapCut's User Data folder, resolved at draw time on this Mac (absent = none)",
		{ maxLength: 500, optional: true },
	),
	lut_intensity: num(
		"How much of the lookup shows, 0 none .. 1 full (absent = 1)",
		PART,
	),
};

/** The eight bands of CapCut's HSL panel, in its order (`hsl_color_type` 1..8 in the draft). */
export const HSL_COLORS = [
	"red",
	"orange",
	"yellow",
	"green",
	"cyan",
	"blue",
	"purple",
	"magenta",
] as const;
export type HslColor = (typeof HSL_COLORS)[number];

/**
 * Fields `segment.set_hsl` writes: hue, saturation and lightness of one colour band (CapCut keeps one band per 조각).
 * The three values are the panel's sliders as -1..1.
 */
export const HSL_FIELDS: FieldSchema = {
	hsl_color: choice(
		"Which colour band the three HSL values adjust (absent = red)",
		HSL_COLORS,
		OPTIONAL,
	),
	hsl_hue: num(
		"Hue shift of the band, -1 .. 1 (the panel's slider / 100; absent = 0)",
		SLIDER,
	),
	hsl_saturation: num(
		"Saturation of the band, -1 grey .. 1 vivid (absent = 0)",
		SLIDER,
	),
	hsl_lightness: num(
		"Lightness of the band, -1 darker .. 1 brighter (absent = 0)",
		SLIDER,
	),
};

/** Channels of CapCut's curves panel: luma (`y`) and red, green, blue. */
export const CURVE_CHANNELS = ["y", "r", "g", "b"] as const;

/**
 * Reads a curve written as `x,y` pairs separated by spaces: a chain of Bezier segments, anchor, handle, handle, anchor,
 * handle, handle, anchor ... (so 3n+1 points, at least 4), x rising along the anchors, all in 0..1 like the picture's
 * channel values. Returns the flat `[x0, y0, x1, y1, ...]` list, or undefined when the text is not such a curve.
 */
export function parseCurvePoints(text: string): number[] | undefined {
	const pairs = text.trim().split(/\s+/);
	if (pairs.length < 4 || (pairs.length - 1) % 3 !== 0) return undefined;
	const out: number[] = [];
	for (const pair of pairs) {
		const parts = pair.split(",");
		if (parts.length !== 2) return undefined;
		const x = Number(parts[0]);
		const y = Number(parts[1]);
		if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
		out.push(x, y);
	}
	for (let i = 3; i < pairs.length; i += 3)
		if ((out[i * 2] as number) < (out[(i - 3) * 2] as number)) return undefined;
	return out;
}

const CURVE_POINTS = "[-0-9.]+,[-0-9.]+";

/**
 * Fields `segment.set_curves` writes: one curve per channel (CapCut's 곡선 panel, RGB and luma). A channel with no curve
 * is the straight line. The text form is `parseCurvePoints`'s.
 */
export const CURVE_FIELDS: FieldSchema = Object.fromEntries(
	CURVE_CHANNELS.map((c) => [
		`curve_${c}`,
		str(
			`Curve of the ${c === "y" ? "luma" : `${{ r: "red", g: "green", b: "blue" }[c]} channel`}: Bezier chain as "x,y" pairs (anchor handle handle anchor ...), 3n+1 pairs, all 0..1 (absent = straight)`,
			{
				pattern: `${CURVE_POINTS}( ${CURVE_POINTS}){3,}`,
				maxLength: 2000,
				optional: true,
			},
		),
	]),
);

/** Slider names of the primary wheels: lift, gamma and gain per channel (luma, red, green, blue, saturation). */
export const PRIMARY_WHEEL_PROPS = [
	...(["lift", "gamma", "gain"] as const).flatMap((w) =>
		(["y", "r", "g", "b", "s"] as const).map((c) => `wheel_${w}_${c}`),
	),
	...(["r", "g", "b", "s"] as const).map((c) => `wheel_offset_${c}`),
] as const;

/** Slider names of the log wheels: shadow, midtone and highlight per channel (red, green, blue, saturation), offset. */
export const LOG_WHEEL_PROPS = [
	...(["shadow", "midtone", "highlight", "offset"] as const).flatMap((w) =>
		(["r", "g", "b", "s"] as const).map((c) => `log_${w}_${c}`),
	),
] as const;

/** Where the log wheels' shadow and highlight ranges meet the midtones when a draft says nothing (CapCut's own start). */
export const LOG_RANGE_DEFAULT = { down: 0.333, up: 0.55 } as const;

/**
 * Fields `segment.set_wheels` writes: CapCut's 색 휠, the primary wheels (lift, gamma, gain, offset) and the log wheels
 * (shadow, midtone, highlight, offset). Every value is the panel's slider as -1..1; absent = 0 (the wheels' rest).
 */
export const WHEEL_FIELDS: FieldSchema = {
	...Object.fromEntries(
		[...PRIMARY_WHEEL_PROPS, ...LOG_WHEEL_PROPS].map((n) => [
			n,
			num(`${n.replace(/_/g, " ")}, -1 .. 1 (absent = 0)`, SLIDER),
		]),
	),
	log_range_down: num(
		`Top of the log wheels' shadow range, 0 .. 1 (absent = ${LOG_RANGE_DEFAULT.down})`,
		PART,
	),
	log_range_up: num(
		`Bottom of the log wheels' highlight range, 0 .. 1 (absent = ${LOG_RANGE_DEFAULT.up})`,
		PART,
	),
};

/** All of the above, for the kinds that draw a picture (video, image). */
export const PICTURE_LOOK_FIELDS: FieldSchema = {
	...CURVE_FIELDS,
	...WHEEL_FIELDS,
	...HSL_FIELDS,
	...LUT_FIELDS,
	...MASK_FIELDS,
	...CHROMA_FIELDS,
	...BACKDROP_FIELDS,
	...MOTION_BLUR_FIELDS,
};
