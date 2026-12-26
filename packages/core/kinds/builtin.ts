// The kinds the editor ships with. Each is one class; createDefaultKinds registers them.
import {
	type Asset,
	CAPCUT_KIND,
	COMPOUND_KIND,
	ErrorSink,
	REFERENCE_KIND,
	type Segment,
	type TrackType,
	type ValidationError,
} from "../document/index.ts";
import { POST_TEXT_MAX } from "../kernel/index.ts";
import {
	choice,
	type Field,
	type FieldSchema,
	flag,
	type NumberField,
	num,
	OPTIONAL,
	str,
} from "./fields.ts";
import { Kind } from "./kind.ts";
import {
	LUT_FIELDS,
	MASK_FIELDS,
	PICTURE_LOOK_FIELDS,
} from "./picture-look.ts";
import { KindRegistry } from "./registry.ts";
import { ANIMATION_FIELDS } from "./segment-animation.ts";

const HEX_COLOR = "#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?";

// limits several fields share (fields.ts `num`, `str`)
const LENGTH = { min: 1, integer: true, unit: "us" } as const;
const OPTIONAL_TIME = { ...OPTIONAL, min: 0, integer: true, unit: "us" };
const PIXELS = { min: 1, integer: true, unit: "px" } as const;
const OPTIONAL_PIXELS = { ...OPTIONAL, min: 0, max: 500, unit: "px" };
const OPTIONAL_COLOR = { ...OPTIONAL, pattern: HEX_COLOR };
const WHITE = { default: "#FFFFFF", pattern: HEX_COLOR };
/** What a site says about a video it gave (ReferenceKind). */
const SITE_TEXT = { ...OPTIONAL, maxLength: 500 };

/** Where the files of a 소리 분리 live in the project: one run folder per separation, two wav files. */
export const STEM_PATH_PATTERN =
	"media/stems/[A-Za-z0-9_-]{1,64}/(vocals|background)\\.wav";
const STEM_PATH = { ...OPTIONAL, pattern: STEM_PATH_PATTERN };

/**
 * Farthest centre position, in half canvas sizes from the centre. CapCut lets a picture sit partly or wholly off the
 * canvas (drafts hold x = -1.8), so the range is wider than the canvas; dragging on the canvas still stops at the edge.
 */
export const POSITION_LIMIT = 10;

const POSITION = {
	default: 0,
	min: -POSITION_LIMIT,
	max: POSITION_LIMIT,
	animatable: true,
};
const SCALE = {
	default: 1,
	min: 0,
	exclusiveMin: true,
	max: 100,
	animatable: true,
};

/**
 * Placement shared by every visual kind, and its 조각 애니메이션 (segment-animation.ts). Position -1..1 is canvas
 * centre-relative (-1 left/top, 1 right/bottom).
 */
export const VISUAL_FIELDS: FieldSchema = {
	x: num(
		"Centre x, -1 left edge .. 1 right edge (beyond = outside the canvas)",
		POSITION,
	),
	y: num(
		"Centre y, -1 top edge .. 1 bottom edge (beyond = outside the canvas)",
		POSITION,
	),
	scale_x: num("Horizontal scale, 1 = natural fit", SCALE),
	scale_y: num("Vertical scale, 1 = natural fit", SCALE),
	rotation: num("Clockwise rotation", {
		default: 0,
		min: -36000,
		max: 36000,
		animatable: true,
		unit: "deg",
	}),
	opacity: num("0 transparent .. 1 opaque", {
		default: 1,
		min: 0,
		max: 1,
		animatable: true,
	}),
	flip_x: flag(
		"좌우 반전: mirrored about the vertical axis through the centre, before the rotation (absent = false)",
		OPTIONAL,
	),
	...ANIMATION_FIELDS,
};

/**
 * 혼합 모드 (glossary): how a visual segment's pixels combine with what lies under it. The names are Canvas2D's
 * `globalCompositeOperation` blend modes (the one compositor draws them in preview and export); absent = normal.
 */
export const BLEND_MODES = [
	"normal",
	"multiply",
	"screen",
	"overlay",
	"darken",
	"lighten",
	"color-dodge",
	"color-burn",
	"hard-light",
	"soft-light",
	"difference",
	"exclusion",
	"hue",
	"saturation",
	"color",
	"luminosity",
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

/** Blend shared by every visual kind. Optional: absent = normal (old documents keep their look and hash). */
export const BLEND_FIELDS: FieldSchema = {
	blend: choice(
		"Blend mode with what lies under the segment (absent = normal)",
		BLEND_MODES,
		OPTIONAL,
	),
};

/**
 * 조정 (glossary): colour adjustments of a picture segment, each keyframeable. Most are -1..1 with 0 = unchanged;
 * the 편집효과 ones that only add (sharpen, clarity, grain, fade) are 0..1. The planner hands the values at the
 * instant to the compositor (planner/plan.ts `Adjust`). All optional: absent = 0.
 */
export const ADJUST_PROPS = [
	"brightness",
	"contrast",
	"saturation",
	"exposure",
	"temperature",
	"tint",
	"highlights",
	"shadows",
	"whites",
	"blacks",
	"sharpen",
	"clarity",
	"grain",
	"fade",
	"vignette",
] as const;
export type AdjustProp = (typeof ADJUST_PROPS)[number];
/** The 조정 that only add (0..1); the rest are -1..1. */
export const ADJUST_ONE_SIDED: ReadonlySet<AdjustProp> = new Set([
	"sharpen",
	"clarity",
	"grain",
	"fade",
]);
const ADJUST_TEXT: { readonly [p in AdjustProp]: string } = {
	brightness: "Brightness, -1 darker .. 1 brighter",
	contrast: "Contrast, -1 flat .. 1 strong",
	saturation: "Saturation, -1 grey .. 1 vivid",
	exposure: "Exposure in stops, -1 .. 1 (2x per stop)",
	temperature: "Colour temperature, -1 cool (blue) .. 1 warm (orange)",
	tint: "Tint, -1 green .. 1 magenta",
	highlights: "Highlights, -1 darker .. 1 brighter bright parts",
	shadows: "Shadows, -1 darker .. 1 brighter dark parts",
	whites: "White point, -1 dimmer .. 1 brighter whites (levels)",
	blacks: "Black point, -1 deeper .. 1 lifted blacks (levels)",
	sharpen: "Sharpen, 0 .. 1 (fine edges)",
	clarity: "Clarity, 0 .. 1 (local contrast of the mid-tones)",
	grain: "Film grain, 0 .. 1",
	fade: "Fade, 0 .. 1 (lifted blacks, softer contrast)",
	vignette: "Vignette, -1 lighter edges .. 1 darker edges",
};
export const ADJUST_FIELDS: FieldSchema = Object.fromEntries(
	ADJUST_PROPS.map((p) => [
		p,
		num(`${ADJUST_TEXT[p]} (absent = 0)`, {
			min: ADJUST_ONE_SIDED.has(p) ? 0 : -1,
			max: 1,
			optional: true,
			animatable: true,
		}),
	]),
);

/** 화면 자르기 (glossary, #1168): how much of each edge of a picture is cut away, as a share of its width or height. */
export const CROP_EDGES = [
	"crop_left",
	"crop_top",
	"crop_right",
	"crop_bottom",
] as const;
export const CROP_FIELDS: FieldSchema = Object.fromEntries(
	CROP_EDGES.map((edge) => [
		edge,
		num(
			`화면 자르기: share of the picture cut away at the ${edge.slice(5)} edge (absent = 0)`,
			{ optional: true, min: 0, max: 0.95 },
		),
	]),
);

/** Lowest and highest constant 속도 (glossary): source time per timeline time. */
export const SPEED_MIN = 0.1;
export const SPEED_MAX = 100;

/** 속도 효과 (glossary) ids: a speed ramp with a look on its fast part (planner/speed-effects.ts). */
export const SPEED_EFFECT_IDS = [
	"flash",
	"blur_shake",
	"fade_blur",
	"retro_zoom",
	"rainbow",
] as const;
export type SpeedEffectId = (typeof SPEED_EFFECT_IDS)[number];

/**
 * 속도 of timed kinds besides the source range (which sets the average speed): whether the sound keeps its pitch
 * (absent = keeps it), and `speed`, a keyframe-only column (곡선 속도, glossary) whose values shape the speed along
 * the segment while the whole source range still plays (planner/speed.ts).
 */
export const SPEED_FIELDS: FieldSchema = {
	speed_effect: choice(
		"속도 효과: a look drawn where the speed curve runs fast (segment.set_speed_effect writes it with its curve)",
		SPEED_EFFECT_IDS,
		OPTIONAL,
	),
	keep_pitch: flag(
		"Sound keeps its pitch when the speed is not 1 (absent = true); false lets the pitch follow the speed",
		OPTIONAL,
	),
	speed: num(
		"곡선 속도: keyframe column only, the speed at each moment (segment.set_speed_curve writes it with the length)",
		{ min: SPEED_MIN, max: SPEED_MAX, optional: true, animatable: true },
	),
};

/** The speed column is keyframes only: a stored constant would mean nothing (the source range sets the speed). */
function checkSpeedProp(segment: Segment, path: string): ValidationError[] {
	const sink = new ErrorSink();
	if (segment.props.speed !== undefined)
		sink.add(
			`${path}.props.speed`,
			"bad_value",
			"speed is a keyframe column only (the source range sets the constant speed)",
		);
	return sink.errors;
}

/** The largest linear gain a 조각 takes (CapCut's control goes to about +15 dB). */
export const VOLUME_MAX = 6;

const FADE = { default: 0, min: 0, integer: true, unit: "us" };

/** Sound controls shared by kinds that play audio. */
export const SOUND_FIELDS: FieldSchema = {
	volume: num(
		"Linear gain, 1 = unchanged, 6 = about +15.6 dB (CapCut's volume control goes past +12 dB)",
		{ default: 1, min: 0, max: VOLUME_MAX, animatable: true },
	),
	fade_in_us: num("Fade-in length", FADE),
	fade_out_us: num("Fade-out length", FADE),
	fade_curve: choice(
		"Sine amplitude fade curve (absent = linear)",
		["sine"],
		OPTIONAL,
	),
	pan: num(
		"Left-right balance of a stereo sound, -1 all left, 0 unchanged, 1 all right (absent = 0; CapCut audio_pannings)",
		{ optional: true, min: -1, max: 1 },
	),
	loudness_target_lufs: num(
		"음량 맞춤: the integrated loudness (LUFS) the sound is brought to; absent = off (CapCut loudnesses.target_loudness)",
		{ optional: true, min: -70, max: 0 },
	),
	loudness_source_lufs: num(
		"Measured integrated loudness (LUFS) of the sound as it plays; 음량 맞춤 gains by target minus this, and does nothing without it",
		{ optional: true, min: -100, max: 20 },
	),
};

/** Text entrance effect, evaluated per glyph by the planner (planner/effects.ts). Optional: absent = none. */
export const TEXT_IN_FIELDS: FieldSchema = {
	text_in: choice(
		"Entrance effect, glyph by glyph",
		["none", "fade", "rise"],
		OPTIONAL,
	),
	text_in_stagger_us: num("Delay between two glyphs starting", OPTIONAL_TIME),
	text_in_duration_us: num("Time one glyph takes to appear", OPTIONAL_TIME),
	text_in_rise: num("Rise distance as a multiple of the font size", {
		optional: true,
		min: 0,
		max: 10,
	}),
};

/**
 * 크게 보이기 (glossary): a picture or clip on a frame's screen track shown over the frame's `regions.enlarged`
 * instead of `regions.screen`. `segment.set_enlarged` places the segment and stores the mark; the title rule
 * (commands/title-span.ts) empties the title lines for its span. Stored only as `true`, absent = off. It is a
 * Fishcut-only value: the planner does not read it, the CapCut codec keeps it in the `fishcut` namespace.
 */
export const ENLARGED_FIELDS: FieldSchema = {
	enlarged: flag(
		"크게 보이기: shown over the frame's enlarged region (the title lines are empty for its span); true only, absent = off",
		OPTIONAL,
	),
};

function checkFades(segment: Segment, path: string): ValidationError[] {
	const sink = new ErrorSink();
	const fadeIn = Number(segment.props.fade_in_us ?? 0);
	const fadeOut = Number(segment.props.fade_out_us ?? 0);
	if (fadeIn + fadeOut > segment.duration_us)
		sink.add(
			`${path}.props`,
			"bad_value",
			`fades (${fadeIn} + ${fadeOut} µs) are longer than the segment (${segment.duration_us} µs)`,
		);
	return sink.errors;
}

/** A kind that plays a file with its sound. */
abstract class SoundKind extends Kind {
	override readonly timed = true;
	override readonly needsSource = true;

	protected override checkSegment(
		segment: Segment,
		_m: Asset,
		_t: TrackType,
		path: string,
	): ValidationError[] {
		return [...checkFades(segment, path), ...checkSpeedProp(segment, path)];
	}
}

/** What a video and a picture have in common. */
const PICTURE_FIELDS: FieldSchema = {
	...VISUAL_FIELDS,
	...BLEND_FIELDS,
	...ADJUST_FIELDS,
	...CROP_FIELDS,
	...PICTURE_LOOK_FIELDS,
	...ENLARGED_FIELDS,
};

export class VideoKind extends SoundKind {
	readonly id = "video";
	readonly label = "Video";
	readonly tracks: readonly TrackType[] = ["visual"];
	override readonly mainTrack = true;
	readonly segmentFields: FieldSchema = {
		...PICTURE_FIELDS,
		...SOUND_FIELDS,
		...SPEED_FIELDS,
	};
	readonly assetFields: FieldSchema = {
		duration_us: num("Length of the file", LENGTH),
		width: num("Frame width", PIXELS),
		height: num("Frame height", PIXELS),
		has_alpha: flag("Frames carry transparency", { default: false }),
		has_audio: flag("File has an audio stream", { default: true }),
	};
}

export class ImageKind extends Kind {
	readonly id = "image";
	readonly label = "Image";
	readonly tracks: readonly TrackType[] = ["visual"];
	override readonly mainTrack = true;
	override readonly needsSource = true;
	readonly segmentFields: FieldSchema = {
		...PICTURE_FIELDS,
		...watermarkFields(IMAGE_WATERMARK_REPEAT_SPACING_DEFAULT, 0),
	};
	readonly assetFields: FieldSchema = {
		width: num("Image width", PIXELS),
		height: num("Image height", PIXELS),
		has_alpha: flag("Image carries transparency", { default: false }),
	};
}

export class AudioKind extends SoundKind {
	readonly id = "audio";
	readonly label = "Audio";
	readonly tracks: readonly TrackType[] = ["audio"];
	readonly segmentFields: FieldSchema = {
		...SOUND_FIELDS,
		...SPEED_FIELDS,
		ai_beats: flag(
			"CapCut's automatic beat marks on the sound (absent = off; CapCut beats.enable_ai_beats). Nothing is drawn",
			OPTIONAL,
		),
	};
	readonly assetFields: FieldSchema = {
		duration_us: num("Length of the file", LENGTH),
		sample_rate: num("Sample rate", {
			optional: true,
			min: 1,
			integer: true,
			unit: "Hz",
		}),
		channels: num("Channel count", {
			optional: true,
			min: 1,
			max: 8,
			integer: true,
		}),
	};
}

/**
 * Size a new text gets when it names none, in canvas px: readable on a 1080x1920 short (a twentieth of its height,
 * the size of the neutral 제목 preset in templates/text-styles/sample.title.json; 64 was hard to see and to grab, #1001). The
 * planner falls back to the same value. A document keeps the size it was made with: segment.add stores it.
 */
export const TEXT_FONT_SIZE_DEFAULT = 96;

/** Letter cases a text can show (`text_case`); the planner applies it, the content keeps what was typed. */
export const TEXT_CASES = ["upper", "lower", "title"] as const;
export type TextCase = (typeof TEXT_CASES)[number];

/** Line alignments a text can take (`align`); justify leaves a paragraph's last line at the left. */
export const TEXT_ALIGNS = ["left", "center", "right", "justify"] as const;

/**
 * The text fields that tie a text to a 글자 조합 placement (text.insert_combo): not part of its look, so a preset never
 * carries them (my presets, lookOf) and a look applied to the text keeps them.
 */
export const TEXT_COMBO_FIELDS = [
	"combo_id",
	"combo_group",
	"combo_paragraph",
] as const;

/** Edges of the text block that can sit at its position (`vertical_align`); absent is middle. */
export const TEXT_VERTICAL_ALIGNS = ["top", "middle", "bottom"] as const;

/** Shadow values when a shadowed text names none: blur and distance as fractions of the font size, angle in degrees. */
export const TEXT_SHADOW_DEFAULTS = {
	blur: 0.08,
	distance: 0.06,
	angle: -45,
} as const;

/** Glow spread when a glowing text names none, as a fraction of the font size. */
export const TEXT_GLOW_SIZE_DEFAULT = 0.15;

/**
 * 워터마크 반복 (glossary 워터마크): `grid` repeats the segment as a staggered grid over the canvas. The spacing is
 * the gap between neighbouring tiles in canvas px (tile size + spacing from centre to centre); the angle turns the
 * whole pattern about the canvas centre and each tile with it.
 */
export const WATERMARK_REPEAT_SPACING_DEFAULT = 420;
export const WATERMARK_REPEAT_ANGLE_DEFAULT = -32;
export const IMAGE_WATERMARK_REPEAT_SPACING_DEFAULT = 72;
/**
 * What one repeated segment may put in one frame plan: tiles, and for a 글자 워터마크 tiles x (glyphs + lines + 1),
 * the glyphs plus its box and under-lines. Past either cap the grid gets sparser (wider steps) and still covers the
 * canvas; a grid that fits keeps the spacing's own steps (planner/visual.ts `repeatedCenters`, #1253). A text with
 * more units than the cap is drawn once.
 */
export const WATERMARK_REPEAT_TILES_MAX = 2_000;
export const WATERMARK_REPEAT_TEXT_UNITS_MAX = 50_000;
export const WATERMARK_REPEAT_MODES = ["none", "grid"] as const;

/** The 워터마크 fields of a text or image segment: the 도형 it was put on, and its repeat (absent: once). */
function watermarkFields(spacing: number, angle: number): FieldSchema {
	return {
		watermark_owner_id: str(
			"The 도형 (solid segment) this watermark was put on: drawn only inside its rectangle, deleted with it",
			OPTIONAL,
		),
		repeat_mode: choice(
			"none: once; grid: a staggered grid over the canvas (at most 12,000 tiles)",
			WATERMARK_REPEAT_MODES,
			OPTIONAL,
		),
		repeat_spacing: num(
			`Gap between neighbouring tiles (absent: ${spacing}px)`,
			{ optional: true, min: 12, max: 4000, unit: "px" },
		),
		repeat_angle: num(`Turn of the pattern and each tile (absent: ${angle}°)`, {
			optional: true,
			min: -180,
			max: 180,
			unit: "deg",
		}),
	};
}

/** Text content and style live on the asset (like CapCut식 구조); placement lives on the segment. */
export class TextKind extends Kind {
	readonly id = "text";
	readonly label = "Text";
	readonly tracks: readonly TrackType[] = ["visual"];
	readonly segmentFields: FieldSchema = {
		...VISUAL_FIELDS,
		...BLEND_FIELDS,
		...MASK_FIELDS,
		...TEXT_IN_FIELDS,
		...watermarkFields(
			WATERMARK_REPEAT_SPACING_DEFAULT,
			WATERMARK_REPEAT_ANGLE_DEFAULT,
		),
	};
	readonly assetFields: FieldSchema = {
		text: str("Text content, \\n breaks lines", {
			default: "",
			maxLength: 10000,
		}),
		font_family: str("Font family name", { default: "Pretendard" }),
		font_file: str(
			"The font file a CapCut text names (its font_path, an absolute path); drawing uses font_family",
			OPTIONAL,
		),
		font_weight: num("CSS font weight", {
			default: 700,
			min: 100,
			max: 900,
			integer: true,
		}),
		font_size: num("Size in canvas pixels", {
			default: TEXT_FONT_SIZE_DEFAULT,
			min: 1,
			max: 1000,
			unit: "px",
		}),
		color: str("Fill colour #RRGGBB or #RRGGBBAA", WHITE),
		align: choice(
			"Line alignment across the wrap width: left, center, right, or justify (each line but a paragraph's last stretched to the full width)",
			TEXT_ALIGNS,
			{ default: "center" },
		),
		vertical_align: choice(
			"Which edge of the text block sits at the position (absent: middle): top, middle or bottom, so added lines grow down, both ways or up",
			TEXT_VERTICAL_ALIGNS,
			OPTIONAL,
		),
		line_height: num("Line height as a multiple of font size", {
			default: 1.2,
			min: 0.5,
			max: 4,
		}),
		letter_spacing: num("Extra spacing as a fraction of font size", {
			default: 0,
			min: -1,
			max: 2,
		}),
		max_width: num("Wrap width as a fraction of the canvas width", {
			default: 0.9,
			min: 0,
			exclusiveMin: true,
			max: 1,
		}),
		stroke_color: str("Outline colour", OPTIONAL_COLOR),
		stroke_width: num("Outline width", {
			default: 0,
			min: 0,
			max: 100,
			unit: "px",
		}),
		background: str("Box colour behind the text", OPTIONAL_COLOR),
		background_pad_x: num(
			"Box padding left and right of the text (absent: 0.25 x font size)",
			OPTIONAL_PIXELS,
		),
		background_pad_y: num(
			"Box padding above and below the text (absent: 0.25 x font size)",
			OPTIONAL_PIXELS,
		),
		background_radius: num(
			"Corner radius of the box (absent: square corners)",
			OPTIONAL_PIXELS,
		),
		shadow_color: str(
			"Shadow colour #RRGGBB or #RRGGBBAA (absent: no shadow); the shadow falls behind the outline and the fill",
			OPTIONAL_COLOR,
		),
		shadow_blur: num(
			`Shadow softness (absent: ${TEXT_SHADOW_DEFAULTS.blur} x font size)`,
			OPTIONAL_PIXELS,
		),
		shadow_distance: num(
			`How far the shadow falls from the text (absent: ${TEXT_SHADOW_DEFAULTS.distance} x font size)`,
			OPTIONAL_PIXELS,
		),
		shadow_angle: num(
			`Direction the shadow falls, degrees counter-clockwise from the right with Y up (absent: ${TEXT_SHADOW_DEFAULTS.angle}, down and right)`,
			{ optional: true, min: -180, max: 180, unit: "deg" },
		),
		glow_color: str(
			"Glow colour #RRGGBB or #RRGGBBAA (absent: no glow); a soft light around the glyphs",
			OPTIONAL_COLOR,
		),
		glow_size: num(
			`How far the glow spreads (absent: ${TEXT_GLOW_SIZE_DEFAULT} x font size)`,
			OPTIONAL_PIXELS,
		),
		italic: flag(
			"Slanted glyphs (absent: upright). Drawn as an oblique of the same font file",
			OPTIONAL,
		),
		underline: flag(
			"A line under each line of text, in the fill colour",
			OPTIONAL,
		),
		text_case: choice(
			"Letter case shown (absent: as typed): upper, lower, or title (each word's first letter upper). The content keeps what was typed",
			TEXT_CASES,
			OPTIONAL,
		),
		style_preset: str("Id of the text style preset it was made from", OPTIONAL),
		combo_id: str(
			"Id of the text combo (글자 조합) it was placed from (text.insert_combo)",
			OPTIONAL,
		),
		combo_group: str(
			"One placement of a text combo: the texts with the same value are that placement's paragraphs (단락)",
			OPTIONAL,
		),
		combo_paragraph: num(
			"Which paragraph (단락) of its combo placement the text is, from 1 (the combo's first layer)",
			{ optional: true, min: 1, integer: true },
		),
	};

	protected override checkAsset(asset: Asset, path: string): ValidationError[] {
		const sink = new ErrorSink();
		if (
			asset.props.stroke_width !== 0 &&
			asset.props.stroke_color === undefined
		)
			sink.add(
				`${path}.props.stroke_color`,
				"missing_field",
				"a stroke width needs a stroke colour",
			);
		return sink.errors;
	}
}

/**
 * A plain colour rectangle with no file: panels, bars, a frame's background. Drawn at its width x height
 * fitted to the canvas like an image of that size, so position and scale work the same way.
 */
export class SolidKind extends Kind {
	readonly id = "solid";
	readonly label = "Solid";
	readonly tracks: readonly TrackType[] = ["visual"];
	readonly segmentFields: FieldSchema = {
		...VISUAL_FIELDS,
		...BLEND_FIELDS,
		...MASK_FIELDS,
	};
	readonly assetFields: FieldSchema = {
		color: str("Fill colour #RRGGBB or #RRGGBBAA", WHITE),
		width: num("Rectangle width before the canvas fit", {
			default: 1080,
			min: 1,
			max: 100000,
			unit: "px",
		}),
		height: num("Rectangle height before the canvas fit", {
			default: 1920,
			min: 1,
			max: 100000,
			unit: "px",
		}),
	};
}

/**
 * An adjustment layer (CapCut's filter track): no picture of its own, a look applied to everything drawn under it
 * while it lasts. The 조정 and a colour lookup of the segment are the look; its asset only carries CapCut's entry.
 */
export class AdjustmentKind extends Kind {
	readonly id = "adjustment";
	readonly label = "Adjustment layer";
	readonly tracks: readonly TrackType[] = ["visual"];
	readonly segmentFields: FieldSchema = { ...ADJUST_FIELDS, ...LUT_FIELDS };
	readonly assetFields: FieldSchema = {};
}

/**
 * Stand-in for an asset a provider is still making (e.g. a 3D cut rendering). The asset carries the
 * provenance so the finished file can replace it in the same segment.
 */
export class PlaceholderKind extends Kind {
	readonly id = "placeholder";
	readonly label = "Rendering";
	readonly tracks: readonly TrackType[] = ["visual", "audio"];
	readonly segmentFields: FieldSchema = {};
	readonly assetFields: FieldSchema = {
		for_kind: choice(
			"Kind of the asset being made",
			["video", "image", "audio"],
			{ default: "video" },
		),
		label: str("Shown on the placeholder", { default: "" }),
		progress: num("Provider-reported progress", {
			optional: true,
			min: 0,
			max: 1,
		}),
		expected_duration_us: num("Planned length, when known", {
			optional: true,
			min: 1,
			integer: true,
			unit: "us",
		}),
	};

	override standsInFor(asset: Asset): string | undefined {
		const k = asset.props.for_kind;
		return typeof k === "string" ? k : undefined;
	}

	/** A placeholder for a video or a picture may hold its place on the main track. */
	override acceptsMainTrack(asset: Asset): boolean {
		return asset.props.for_kind === "video" || asset.props.for_kind === "image";
	}

	override assetDuration(asset: Asset): number | undefined {
		const d = asset.props.expected_duration_us;
		return typeof d === "number" ? d : undefined;
	}

	protected override checkAsset(asset: Asset, path: string): ValidationError[] {
		const sink = new ErrorSink();
		if (asset.provenance === undefined)
			sink.add(
				`${path}.provenance`,
				"missing_field",
				"a placeholder needs the provenance of the job that fills it",
			);
		return sink.errors;
	}

	protected override checkSegment(
		_s: Segment,
		asset: Asset,
		track: TrackType,
		path: string,
	): ValidationError[] {
		const sink = new ErrorSink();
		const wanted: TrackType =
			asset.props.for_kind === "audio" ? "audio" : "visual";
		if (track !== wanted)
			sink.add(
				`${path}.kind`,
				"wrong_track",
				`a placeholder for ${String(asset.props.for_kind)} belongs on a ${wanted} track`,
			);
		return sink.errors;
	}
}

/**
 * A reference (glossary 레퍼런스): a video put into the project to be analysed. It takes no track, so it is never
 * placed and never part of the exported video. Notes with `reference_id` sit on its own time (#904).
 */
export class ReferenceKind extends Kind {
	readonly id = REFERENCE_KIND;
	readonly label = "Reference";
	readonly tracks: readonly TrackType[] = [];
	override readonly needsSource = true;
	readonly segmentFields: FieldSchema = {};
	readonly assetFields: FieldSchema = {
		duration_us: num("Length of the file", LENGTH),
		width: num("Frame width", PIXELS),
		height: num("Frame height", PIXELS),
		has_audio: flag("File has an audio stream", { default: true }),
		// Source facts a 내려받기 (reference.download, #904) leaves; a reference put in from a file has none.
		source_url: str("The page the video was downloaded from", {
			optional: true,
			maxLength: 2000,
		}),
		title: str("Title the site gave the video", SITE_TEXT),
		description: str(
			"What the uploader wrote with the video: the caption on Instagram and TikTok, the description on YouTube; line breaks kept",
			{ ...OPTIONAL, maxLength: POST_TEXT_MAX },
		),
		uploader: str("Who uploaded it, as the site names them", SITE_TEXT),
		channel: str("Channel it was uploaded to", SITE_TEXT),
		upload_date: str("Upload date, YYYY-MM-DD", {
			optional: true,
			pattern: "\\d{4}-\\d{2}-\\d{2}",
		}),
		view_count: num("Views when it was downloaded", {
			optional: true,
			min: 0,
			integer: true,
		}),
		license: str("License the site states, when it states one", SITE_TEXT),
		music_track: str(
			"Title of the music the platform tags the video with (TikTok's sound), when it names a song; read by 원곡 찾기",
			SITE_TEXT,
		),
		music_artist: str("Artist of that music tag", SITE_TEXT),
		downloaded_with: str(
			"Tool and version that downloaded it, e.g. yt-dlp 2026.10.26",
			{ optional: true, maxLength: 100 },
		),
		// What a 소리 분리 (reference.separate, #904) leaves: the two files in the project and what made them.
		// Set together by reference.set_stems; a reference that was never separated has none.
		vocals_path: str(
			"말소리 file of the 소리 분리, project-relative (media/stems/<run>/vocals.wav)",
			STEM_PATH,
		),
		background_path: str(
			"배경음 file of the 소리 분리, project-relative (media/stems/<run>/background.wav)",
			STEM_PATH,
		),
		separated_with: str(
			"Model and versions that separated it, e.g. htdemucs, demucs 4.1.0, torch 2.15.0, cpu",
			{ optional: true, maxLength: 200 },
		),
	};
}

/**
 * A CapCut 조각 the core cannot draw (glossary CapCut 조각, #1298): a sticker, an effect, a filter, unmapped text or a
 * video whose file is missing. Its time and place are core fields and everything else stays in the `capcut` field
 * of the 조각 and its asset (packages/core/document/README.md "CapCut 조각"). It draws nothing and makes no sound;
 * commands move, trim, split and delete it like any 조각. It sits on any track, the main track too, because it keeps
 * the place CapCut gave it. Not timed: CapCut's source range stays in the `capcut` field.
 */
export class CapcutKind extends Kind {
	readonly id = CAPCUT_KIND;
	readonly label = "CapCut";
	readonly tracks: readonly TrackType[] = ["visual", "audio"];
	override readonly mainTrack = true;
	readonly segmentFields: FieldSchema = {};
	readonly assetFields: FieldSchema = {};
}

/** What a 복합 조각 holds (CompoundKind): the picture fields but 혼합 모드, one volume without keyframes, the pitch rule. */
const COMPOUND_SEGMENT_FIELDS: FieldSchema = {
	...VISUAL_FIELDS,
	volume: {
		...(SOUND_FIELDS.volume as NumberField),
		animatable: false,
		description:
			"Linear gain of the whole inner sound, 1 = unchanged (no keyframes: the inner sound would not follow them)",
	},
	loudness_source_lufs: SOUND_FIELDS.loudness_source_lufs as Field,
	keep_pitch: SPEED_FIELDS.keep_pitch as Field,
};

/**
 * A 복합 조각 (glossary, CapCut's compound clip, #1368): the asset owns an inner timeline (`Asset.timeline`) and a
 * 조각 plays a range of it like a video file. The asset's size is the inner canvas (the picture the inner timeline
 * makes, fitted into the canvas like a video frame) and its length the inner timeline's. The outer 조각 has only
 * what the planner applies to the whole inner timeline: the placement and its keyframes, the animations, one volume
 * (no keyframes), a constant speed and its pitch rule. A 혼합 모드, fades, 음량 맞춤, balance and a speed curve are
 * not fields of a compound: the picture and the sound of the inner timeline would not follow them alike
 * (packages/core/planner/README.md "복합 조각"). Colour, crop, mask and the background are not drawn either.
 */
export class CompoundKind extends Kind {
	readonly id = COMPOUND_KIND;
	readonly label = "Compound";
	readonly tracks: readonly TrackType[] = ["visual"];
	override readonly mainTrack = true;
	override readonly timed = true;
	override readonly nestsTimeline = true;
	readonly segmentFields: FieldSchema = COMPOUND_SEGMENT_FIELDS;
	readonly assetFields: FieldSchema = {
		duration_us: num("Length of the inner timeline", LENGTH),
		width: num("Width of the inner canvas", PIXELS),
		height: num("Height of the inner canvas", PIXELS),
		has_audio: flag("The inner timeline has sound", { default: true }),
	};
}

export function createDefaultKinds(): KindRegistry {
	return new KindRegistry()
		.register(new VideoKind())
		.register(new ImageKind())
		.register(new AudioKind())
		.register(new TextKind())
		.register(new SolidKind())
		.register(new AdjustmentKind())
		.register(new PlaceholderKind())
		.register(new ReferenceKind())
		.register(new CapcutKind())
		.register(new CompoundKind());
}
