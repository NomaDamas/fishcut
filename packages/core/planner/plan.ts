// What the planner hands to the compositor and the mixer. A frame plan is a flat, ordered list of draw
// operations in output pixels with every value already computed (keyframes, effects, text layout, source
// time). Backends only execute plans; they never decide layout, timing or animation. Preview and export draw
// the same plan (design rule 3).
import type { AdjustProp, BlendMode } from "../kinds/builtin.ts";
import type { MaskShape } from "../kinds/picture-look.ts";
import type { Fps } from "./time.ts";

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** 2D affine [a, b, c, d, e, f] as in Canvas2D `transform`. Absent means identity. */
export type Matrix = readonly [number, number, number, number, number, number];

/**
 * 조정 values at the instant (-1..1, the one-sided ones 0..1); only the non-zero ones are present. A 속도 효과 adds
 * `blur` (frame px) and `hue` (degrees); `seed` makes the grain of one frame differ from the next and stay the same
 * between preview and export.
 */
export type Adjust = { readonly [p in AdjustProp]?: number } & {
	readonly blur?: number;
	readonly hue?: number;
	readonly seed?: number;
	/** HSL of one colour band (compositor/hsl.ts): `color` is the band 1..8, the three values -1..1. */
	readonly hsl?: {
		readonly color: number;
		readonly hue: number;
		readonly saturation: number;
		readonly lightness: number;
	};
	/** Curves per channel as flat Bezier-chain points (compositor/curves.ts); only the channels that have one. */
	readonly curves?: {
		readonly y?: readonly number[];
		readonly r?: readonly number[];
		readonly g?: readonly number[];
		readonly b?: readonly number[];
	};
	/** The colour wheels' sliders by prop name, -1..1, the non-zero ones only (compositor/wheels.ts). */
	readonly wheels?: { readonly [prop: string]: number };
	/** A colour lookup table by its document path (kinds/picture-look.ts `lut`) and how much of it shows (0..1). */
	readonly lut?: { readonly path: string; readonly intensity: number };
};

interface OpBase {
	/** Track layer the op came from (ops are sorted by it, bottom first). */
	layer: number;
	segment_id: string;
	opacity: number;
	matrix?: Matrix;
	/** Canvas-space clip applied before the operation's own matrix (shape-owned overlays). */
	world_clip?: Rect;
	/** Transform of the owner shape's rectangle for `world_clip`. */
	world_clip_matrix?: Matrix;
	/** Additional transformed clips inside a compound. Each rectangle intersects the outer world_clip. */
	inner_clips?: readonly { rect: Rect; matrix: Matrix }[];
	/** 혼합 모드 with what is under it (Canvas2D globalCompositeOperation); absent = normal (source-over). */
	blend?: Exclude<BlendMode, "normal">;
	/** 조정 of a picture op (video, image); absent = unchanged. */
	adjust?: Adjust;
}

/**
 * 마스크 of a picture op in output pixels, before the op's matrix (the compositor draws it under the same matrix, so
 * it turns with the picture). `cx, cy` is the shape's centre, `w, h` its box, `rotation` its own clockwise turn.
 */
export interface PlannedMask {
	shape: MaskShape;
	cx: number;
	cy: number;
	w: number;
	h: number;
	rotation: number;
	/** Edge blur radius, px (0 = sharp). */
	feather: number;
	/** Rectangle corner radius, px. */
	round: number;
	invert: boolean;
	/**
	 * A mask on a solid or text (they have no picture box of their own): `cx, cy, w, h` are in output pixels over the
	 * whole frame and the mask does not follow the op's matrix.
	 */
	in_frame?: true;
	/** Letters and CSS font of a text mask. */
	text?: string;
	font?: string;
}

/** 크로마 키 of a picture op: the key colour (0..255) and the planned strength and edge (0..1). */
export interface PlannedChroma {
	r: number;
	g: number;
	b: number;
	strength: number;
	edge: number;
}

/** One 모션 블러 picture: the same op at another instant within the shutter. */
export interface PictureSample {
	/** Video frame index (images: 0). */
	frame: number;
	/** Asset time of `frame`, µs (images: 0); what the decoder seeks, like VideoOp.source_us. */
	source_us: number;
	dst: Rect;
	matrix?: Matrix;
	/** 화면 자르기 of the sample, like the op's `clip`. */
	clip?: Rect;
}

/** What a picture op (video, image) may carry besides placement (kinds/picture-look.ts). */
export interface PictureLook {
	mask?: PlannedMask;
	chroma?: PlannedChroma;
	/** 모션 블러: every picture blended in equal parts (the op's own frame is one of them). */
	samples?: PictureSample[];
	/** Gaussian blur radius, px (a blur 배경 채우기). */
	blur?: number;
	/** Canvas rectangle to sample before blurring, in the same local coordinates as dst. */
	backdropBounds?: Rect;
}

/** One frame of a video asset into `dst`. */
export interface VideoOp extends OpBase, PictureLook {
	kind: "video";
	/** Asset id; backends key their decoders and caches by it. */
	source: string;
	/** Source time to show, µs from the start of the file. */
	source_us: number;
	/** The same time as a frame index at the document frame rate (0-based). */
	frame: number;
	dst: Rect;
	/** The frames carry alpha and blend with it (straight alpha, source-over). */
	alpha: boolean;
	/** 화면 자르기: only this part of `dst` shows (same space as `dst`, before the matrix). */
	clip?: Rect;
}

export interface ImageOp extends OpBase, PictureLook {
	kind: "image";
	source: string;
	dst: Rect;
	alpha: boolean;
	/** 화면 자르기: only this part of `dst` shows (same space as `dst`, before the matrix). */
	clip?: Rect;
}

/** One glyph (a grapheme) at a pen position on the alphabetic baseline. */
export interface PlannedGlyph {
	text: string;
	x: number;
	y: number;
	/** Multiplies the op opacity (effects animate it per glyph). */
	opacity: number;
}

export interface TextOp extends OpBase {
	kind: "text";
	/** CSS font shorthand, e.g. `700 64px Pretendard`. */
	font: string;
	color: string;
	stroke?: { color: string; width: number };
	/** Drop shadow behind the outline and fill, in canvas px (not transformed by `matrix`). */
	shadow?: TextShadow;
	/** Soft light around the glyphs: a blur of `blur` canvas px in `color`, drawn under the text. */
	glow?: { color: string; blur: number };
	glyphs: PlannedGlyph[];
	/** 마스크 over the frame (`PlannedMask.in_frame`). */
	mask?: PlannedMask;
}

export interface TextShadow {
	color: string;
	blur: number;
	dx: number;
	dy: number;
}

export interface FillOp extends OpBase {
	kind: "fill";
	dst: Rect;
	color: string;
	/** Rounded corners of this radius in px (absent: square). */
	radius?: number;
	/** 마스크 over the frame (`PlannedMask.in_frame`). */
	mask?: PlannedMask;
}

/**
 * An adjustment layer: the 조정 and colour lookup (`adjust`) are applied to everything drawn before this op, over the
 * whole frame; `opacity` is how much of the result shows (1 = all of it).
 */
export interface AdjustLayerOp extends OpBase {
	kind: "adjust-layer";
}

export type DrawOp = VideoOp | ImageOp | TextOp | FillOp | AdjustLayerOp;

export interface FramePlan {
	width: number;
	height: number;
	/** Output frame index at `fps`. */
	frame: number;
	/** Start of the frame, µs (the instant every value was computed at). */
	time_us: number;
	fps: Fps;
	background: string;
	ops: DrawOp[];
}

/** One sound source inside an audio block. */
export interface AudioVoice {
	segment_id: string;
	/** Asset id of the PCM to read. */
	source: string;
	/** Output samples [from, to) of the block where the segment plays. */
	from: number;
	to: number;
	/** Source time at sample `from`, µs. */
	source_us: number;
	/** Half-open source PCM window for interpolation and pitch-preserving grains of a curved voice, shared across untouched split boundaries. */
	source_window?: { readonly in_us: number; readonly out_us: number };
	/** Source µs per output µs (from the segment's source range and speed curve). */
	speed: number;
	/** Linear gain at sample `from` and at sample `to`; the mixer ramps linearly between them. */
	gain_from: number;
	gain_to: number;
	/** Left-right balance -1..1 (absent = centre); only a stereo mix applies it. */
	pan?: number;
	/** 음높이 유지: the mixer reads the source in grains at its natural rate (speed changes timing only). */
	keep_pitch?: boolean;
}

export interface AudioBlockPlan {
	sample_rate: number;
	/** First output sample of the block. */
	start: number;
	length: number;
	voices: AudioVoice[];
}

/** An asset and the source ranges the next frames need, for decode warm-up. */
export interface PrefetchItem {
	source: string;
	asset_kind: string;
	/** First frame (of the asked window) that needs it. */
	first_frame: number;
	/** Merged source ranges [in_us, out_us); empty for untimed assets (images). */
	ranges: { in_us: number; out_us: number }[];
}
