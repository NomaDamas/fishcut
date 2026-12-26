// 하네스 클립 (glossary: 재현 초안의 컷 방법 `harness`): the card a cut of the remake gets when the Fishcut harness
// makes it for free (goal reference-remake row 7, #1454). Pure: the shot's framing and camera, the colours measured on
// the reference's own frames and the cut's length go in; a card spec (a colour field, the subject block, the slow
// zoom, the frame count) and the ffmpeg filter that draws it come out. The CLI (`apps/cli/src/remake-producers.ts`)
// measures the frames and runs ffmpeg. Captions are never drawn here: the remake places them as text 조각.
import type { RecordShot } from "../providers/reference/analysis-record.ts";

/** The single source of truth for how a harness card follows its reference cut. */
export const HARNESS_RULES = {
	/** The colour field: the reference frame averaged to this many cells, drawn back smooth. Layout and palette in one. */
	field: { cols: 6, rows: 10 },
	/** Where in the cut the frame is read (0 = first frame, 1 = last): the middle shows what the cut is about. */
	sample_at: 0.5,
	/** The subject block: its width as a share of the canvas width per shot size (rea-video's `shot_size`). */
	subject_width: {
		"extreme close-up": 0.85,
		"close-up": 0.7,
		"medium close-up": 0.6,
		medium: 0.5,
		"medium shot": 0.5,
		"full shot": 0.38,
		wide: 0.3,
		"wide shot": 0.3,
	} as { readonly [size: string]: number },
	subject_width_default: 0.5,
	/** Block height = width x this (a face or a held object is taller than wide). */
	subject_aspect: 1.25,
	subject_opacity: 0.88,
	/** Edge softness of the block as a share of the canvas width. */
	soften: 0.035,
	/** Slow zoom over the cut (share of the picture) per measured camera motion. A static camera does not move. */
	zoom: {
		static: 0,
		static_with_subject_motion: 0.03,
		handheld_like: 0.04,
		pan: 0.05,
		smooth_move: 0.08,
	} as { readonly [motion: string]: number },
	zoom_default: 0,
	/** `framing.subject` words that name no object: the card has nothing to look up a stock picture for. */
	generic_subjects: [
		"focus",
		"face",
		"person",
		"none",
		"object",
		"scene",
		"unknown",
		"",
	],
	/** Output encoding of the clip. */
	crf: 18,
} as const;

export type Rgb = readonly [number, number, number];

/** What the CLI measured on the reference's frame inside the cut. */
export interface HarnessMeasure {
	/** `rows` rows of `cols` cells of rgb 0..255, top row first. */
	readonly field: readonly (readonly Rgb[])[];
	/** Mean colour of the area the subject block covers (null: no subject centre in the analysis). */
	readonly subject: Rgb | null;
}

export interface HarnessCardSpec {
	readonly width: number;
	readonly height: number;
	readonly fps: number;
	/** Exactly the cut's length on the frame grid. */
	readonly frames: number;
	readonly duration_us: number;
	readonly field: readonly (readonly Rgb[])[];
	/** The block that stands for the subject, in canvas pixels (null when the analysis has no subject centre). */
	readonly block: {
		readonly x: number;
		readonly y: number;
		readonly w: number;
		readonly h: number;
		readonly colour: Rgb;
	} | null;
	/** Zoom reached at the last frame (0.05 = 5 %). */
	readonly zoom: number;
	/** A name to look a stock picture up with (free licenses only), null when the shot names no object. */
	readonly stock_query: string | null;
}

export interface HarnessCardInput {
	readonly shot: RecordShot;
	readonly measure: HarnessMeasure;
	readonly start_us: number;
	readonly end_us: number;
	readonly canvas: {
		readonly width: number;
		readonly height: number;
		readonly fps: number;
	};
}

const clamp = (v: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, v));

/** Frames of a cut: the length on the frame grid, at least one. Never shorter than the cut. */
export function harnessFrames(
	start_us: number,
	end_us: number,
	fps: number,
): number {
	return Math.max(1, Math.ceil(((end_us - start_us) * fps) / 1e6 - 1e-6));
}

/** The time inside the cut the reference frame is read at (microseconds on the reference's timeline). */
export function harnessSampleUs(start_us: number, end_us: number): number {
	return Math.max(
		start_us,
		Math.min(
			end_us - 1,
			Math.round(start_us + (end_us - start_us) * HARNESS_RULES.sample_at),
		),
	);
}

/** Where the subject block sits and how big: the analysed centre and shot size, kept inside the canvas. */
export function harnessBlockBox(
	shot: RecordShot,
	canvas: { readonly width: number; readonly height: number },
): { x: number; y: number; w: number; h: number } | null {
	const c = shot.framing.center;
	if (!c) return null;
	const size = (shot.framing.shot_size ?? "").toLowerCase();
	const share =
		HARNESS_RULES.subject_width[size] ?? HARNESS_RULES.subject_width_default;
	const w = Math.round(canvas.width * share);
	const h = Math.min(
		canvas.height,
		Math.round(w * HARNESS_RULES.subject_aspect),
	);
	return {
		w,
		h,
		x: clamp(Math.round(c.x * canvas.width - w / 2), 0, canvas.width - w),
		y: clamp(Math.round(c.y * canvas.height - h / 2), 0, canvas.height - h),
	};
}

export function harnessStockQuery(shot: RecordShot): string | null {
	const s = (shot.framing.subject ?? "").trim().toLowerCase();
	return (HARNESS_RULES.generic_subjects as readonly string[]).includes(s)
		? null
		: s;
}

export function harnessCardSpec(input: HarnessCardInput): HarnessCardSpec {
	const { shot, measure, canvas } = input;
	const frames = harnessFrames(input.start_us, input.end_us, canvas.fps);
	const box = harnessBlockBox(shot, canvas);
	const motion = shot.camera.motion ?? "";
	return {
		width: canvas.width,
		height: canvas.height,
		fps: canvas.fps,
		frames,
		duration_us: Math.round((frames * 1e6) / canvas.fps),
		field: measure.field,
		block: box && measure.subject ? { ...box, colour: measure.subject } : null,
		zoom: HARNESS_RULES.zoom[motion] ?? HARNESS_RULES.zoom_default,
		stock_query: harnessStockQuery(shot),
	};
}

const hex = (c: Rgb) =>
	`0x${c.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("")}`;

/** The raw rgb24 bytes of the colour field (what ffmpeg reads as a `cols`x`rows` picture). */
export function harnessFieldBytes(spec: HarnessCardSpec): Uint8Array {
	const bytes: number[] = [];
	for (const row of spec.field)
		for (const cell of row)
			bytes.push(...cell.map((v) => clamp(Math.round(v), 0, 255)));
	return Uint8Array.from(bytes);
}

/** The ffmpeg video filter that draws the card from the raw field picture. */
export function harnessFilter(spec: HarnessCardSpec): string {
	const parts = [`scale=${spec.width}:${spec.height}:flags=bicubic`];
	if (spec.block) {
		const b = spec.block;
		parts.push(
			`drawbox=x=${b.x}:y=${b.y}:w=${b.w}:h=${b.h}:color=${hex(b.colour)}@${HARNESS_RULES.subject_opacity}:t=fill`,
		);
		const r = Math.max(1, Math.round(spec.width * HARNESS_RULES.soften));
		parts.push(`boxblur=luma_radius=${r}:luma_power=2`);
	}
	const z = spec.zoom;
	parts.push(
		`zoompan=z='1+${z}*on/${Math.max(1, spec.frames - 1)}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${spec.frames}:s=${spec.width}x${spec.height}:fps=${spec.fps}`,
		"format=yuv420p",
	);
	return parts.join(",");
}
