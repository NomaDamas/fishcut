// CapCut text material <-> the core's text asset props (goal capcut-render row 10, render bundle 2). The rules are
// docs/capcut/field-map.md "글자 에셋"; every measured number is in TEXT_RULES below (one block, so the golden probe can
// recalibrate it in one place).
//
// Pure: plain objects in, plain objects out. Placement (position, scale, rotation, opacity of the 조각) is the picture
// rules' (picture.ts); this module only owns the asset: the words, the font, the size and the look.
import type { Props } from "../document/types.ts";
import type { Json } from "../kernel/index.ts";
import type { FontFacts } from "./font-file.ts";
import { projectFontFamily } from "./font-file.ts";
import { type JsonNode, member, parseJson } from "./json-lossless.ts";
import { asObj, isObj, num, type Obj } from "./obj.ts";

/**
 * Measured numbers. All lengths are in em unless said (em = the rendered font size in canvas px). The golden probe
 * (`fishcut-test-probe-text-size-*`) can recalibrate: change the numbers here, nothing else.
 */
export const TEXT_RULES = {
	/**
	 * px of em per size unit, per canvas width px: `em = size * canvasWidth * emPerSizePerWidth`.
	 * 1080x1920, Pretendard-Black: 5.24 px per size unit = 0.004852 x 1080.
	 * 1920x1080, SCDream6: 9.63 px per size unit = 0.005016 x 1920. The canvas height does not enter. The
	 * constant is the mean of the two (errors 1.9% and 1.5%).
	 */
	emPerSizePerWidth: 0.004934,
	/** Line pitch (em) = natural line height of the font + lineSpacingGain x `line_spacing` (0.32: 1.58 em on 1.19 em). */
	lineSpacingGain: 1.22,
	/** Natural line height (em) when the font file is not known (Pretendard's). */
	naturalLineHeight: 1.193,
	/** Box padding (em) per unit of `background_width` and `background_height`: 0.14 -> 0.41 em on all four sides. */
	boxPadEmPerUnit: 2.94,
	/** Outline: the outer thickness is `border_width` x 1.19 em (10 px at 104.7 px em); the core strokes centred, so twice that. */
	strokeEmPerUnit: 2.39,
	/** Shadow offset (em) per unit of `shadow_distance` (core default 0.06 em at CapCut's 5): not measured. */
	shadowDistanceEmPerUnit: 0.012,
	/** Shadow blur (em) per unit of `shadow_smoothing` (core default 0.08 em at 0.45): not measured. */
	shadowBlurEmPerUnit: 0.18,
	/** Wrap width as a fraction of the canvas: a 1028 px line on a 1080 px canvas was not wrapped, so CapCut's `line_max_width` is not this fraction; the full width keeps CapCut's own line breaks. */
	wrapWidth: 1,
	/** Em of an emoji sticker (fraction of the canvas width) at scale 1: not measured. */
	emojiEmPerCanvasWidth: 0.12,
} as const;

/** `check_flag` bits: 8 outline, 16 background, 32 shadow, 64 glow. */
export const CHECK_STROKE = 8;
export const CHECK_BACKGROUND = 16;
export const CHECK_SHADOW = 32;
export const CHECK_GLOW = 64;

const ALIGNS = ["left", "center", "right"] as const;

/** A style range of the `content` JSON (the part of the styled text one set of attributes covers). */
export interface StyleRun {
	readonly start: number;
	readonly end: number;
	readonly size: number | undefined;
	readonly color: string | undefined;
	readonly bold: boolean;
	readonly italic: boolean;
	readonly underline: boolean;
	readonly stroke:
		| { readonly color: string; readonly width: number }
		| undefined;
	readonly fontPath: string | undefined;
}

/** `#RRGGBB` of a 0..1 triple, or undefined. */
export function hexOfRgb(v: unknown): string | undefined {
	if (!Array.isArray(v) || v.length < 3) return undefined;
	const h = (n: unknown) =>
		Math.max(0, Math.min(255, Math.round(num(n, 0) * 255)))
			.toString(16)
			.padStart(2, "0");
	return `#${h(v[0])}${h(v[1])}${h(v[2])}`.toUpperCase();
}

/** A 0..1 triple of a `#RRGGBB(AA)` colour (alpha dropped), or undefined. */
export function rgbOfHex(v: unknown): [number, number, number] | undefined {
	if (typeof v !== "string") return undefined;
	const m =
		/^#([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})(?:[0-9A-Fa-f]{2})?$/.exec(
			v,
		);
	if (!m) return undefined;
	return [1, 2, 3].map((i) => Number.parseInt(m[i] as string, 16) / 255) as [
		number,
		number,
		number,
	];
}

function hexColor(v: unknown): string | undefined {
	if (typeof v !== "string") return undefined;
	const m = /^#([0-9A-Fa-f]{6})/.exec(v);
	return m ? `#${(m[1] as string).toUpperCase()}` : undefined;
}

const withAlpha = (hex: string, alpha: number): string =>
	alpha >= 1
		? hex
		: `${hex}${Math.round(Math.max(0, alpha) * 255)
				.toString(16)
				.padStart(2, "0")
				.toUpperCase()}`;

/** The `content` JSON of a text material, or undefined when it is not `{text, styles}`. */
export function parseContent(
	content: unknown,
): { text: string; styles: Obj[] } | undefined {
	if (typeof content !== "string") return undefined;
	try {
		const v = JSON.parse(content) as unknown;
		if (!isObj(v) || typeof v.text !== "string") return undefined;
		const styles = Array.isArray(v.styles)
			? (v.styles.filter(isObj) as Obj[])
			: [];
		return { text: v.text, styles };
	} catch {
		return undefined;
	}
}

/** The style ranges of a content document, in order. */
export function runsOf(content: { styles: Obj[] }): StyleRun[] {
	return content.styles.map((s) => {
		const range = Array.isArray(s.range) ? s.range : [];
		const strokes = Array.isArray(s.strokes) ? s.strokes : [];
		const first = asObj(strokes[0]);
		const solid = asObj(asObj(first?.content)?.solid);
		const stroke =
			first && hexOfRgb(solid?.color) !== undefined
				? {
						color: hexOfRgb(solid?.color) as string,
						width: num(first.width, 0),
					}
				: undefined;
		const fill = asObj(asObj(asObj(s.fill)?.content)?.solid);
		return {
			start: num(range[0], 0),
			end: num(range[1], 0),
			size: typeof s.size === "number" ? s.size : undefined,
			color: hexOfRgb(fill?.color),
			bold: s.bold === true,
			italic: s.italic === true,
			underline: s.underline === true,
			stroke,
			fontPath:
				typeof asObj(s.font)?.path === "string"
					? (asObj(s.font)?.path as string)
					: undefined,
		};
	});
}

/** A font as a document names it: `font_family` and `font_weight` of a text. */
export interface FontName {
	readonly family: string;
	readonly weight: number;
}

/**
 * Finds the facts of the font file a text material names (the importer reads the file; undefined = not found). `named`:
 * the font names a document has for that text already, for a finder that keeps the fonts a project used (font-files.ts).
 */
export type FontLookup = (
	material: Obj,
	named?: FontName,
) => FontFacts | undefined;

export interface TextContext {
	readonly canvasWidth: number;
	/** The resolved font file's facts, or undefined when no file could be found. */
	readonly font: FontFacts | undefined;
}

export interface TextRead {
	/** Core text asset props (the ones CapCut owns on a text). */
	readonly props: Props;
	/** What is approximated or not drawn, for the report. */
	readonly notes: readonly string[];
}

/** Rendered font size (canvas px) of a CapCut size unit. */
export function emPx(size: number, canvasWidth: number): number {
	return size * canvasWidth * TEXT_RULES.emPerSizePerWidth;
}

/** Core `line_height` (a multiple of the font size) of a CapCut `line_spacing`. */
export function lineHeightOf(
	lineSpacing: number,
	font: FontFacts | undefined,
): number {
	const natural = font
		? font.ascent + font.descent + font.lineGap
		: TEXT_RULES.naturalLineHeight;
	return natural + TEXT_RULES.lineSpacingGain * lineSpacing;
}

/** CapCut `line_spacing` of a core `line_height`: the inverse of lineHeightOf. */
export function lineSpacingOf(
	lineHeight: number,
	font: FontFacts | undefined,
): number {
	const natural = font
		? font.ascent + font.descent + font.lineGap
		: TEXT_RULES.naturalLineHeight;
	return (lineHeight - natural) / TEXT_RULES.lineSpacingGain;
}

/**
 * The core text props of a CapCut text material (`materials.texts[]`), or a reason the core cannot hold it.
 * Not drawn, with a note: several different style ranges (the first range's style is drawn), vertical typesetting,
 * text on a path, text effect, glow, per-character boxes, karaoke colour.
 */
export function readText(
	material: Obj,
	ctx: TextContext,
): TextRead | { readonly refused: string } {
	const content = parseContent(material.content);
	if (!content) return { refused: "the text content is not readable" };
	const runs = runsOf(content);
	const first = runs[0];
	const notes: string[] = [];
	const sizeUnits = first?.size ?? num(material.font_size, 5);
	if (!(sizeUnits > 0)) return { refused: "font size is not positive" };
	const em = emPx(sizeUnits, ctx.canvasWidth);
	const flags = num(material.check_flag, 0);
	const props: { [k: string]: Json } = {
		text: content.text,
		font_size: Math.min(1000, Math.max(1, em)),
		color: withAlpha(
			first?.color ?? hexColor(material.text_color) ?? "#FFFFFF",
			num(material.text_alpha, 1) * num(material.global_alpha, 1),
		),
		align:
			ALIGNS[Math.max(0, Math.min(2, num(material.alignment, 1)))] ?? "center",
		line_height: lineHeightOf(num(material.line_spacing, 0.02), ctx.font),
		letter_spacing: num(material.letter_spacing, 0),
		max_width: TEXT_RULES.wrapWidth,
	};
	if (ctx.font) {
		props.font_family = projectFontFamily(ctx.font);
		props.font_weight = ctx.font.weight;
	} else if (
		(typeof material.font_path === "string" && material.font_path !== "") ||
		(typeof material.font_resource_id === "string" &&
			material.font_resource_id !== "")
	)
		notes.push(
			"the font file is not on this Mac, or has no glyph for these words: the default font is used",
		);
	if (first?.italic || num(material.italic_degree, 0) > 0) props.italic = true;
	if (first?.underline || material.underline === true) props.underline = true;
	// outline: the style's `strokes` (the first), drawn when check_flag has the outline bit
	const stroke = first?.stroke;
	if (stroke && stroke.width > 0 && (flags & CHECK_STROKE) !== 0) {
		props.stroke_color = stroke.color;
		props.stroke_width = Math.min(
			100,
			stroke.width * TEXT_RULES.strokeEmPerUnit * em,
		);
	}
	// background box
	if (
		num(material.background_style, 0) !== 0 &&
		(flags & CHECK_BACKGROUND) !== 0
	) {
		const alpha = num(material.background_alpha, 1);
		const color = hexColor(material.background_color) ?? "#000000";
		if (alpha > 0) {
			props.background = withAlpha(color, alpha);
			props.background_pad_x = Math.min(
				500,
				num(material.background_width, 0.14) * TEXT_RULES.boxPadEmPerUnit * em,
			);
			props.background_pad_y = Math.min(
				500,
				num(material.background_height, 0.14) * TEXT_RULES.boxPadEmPerUnit * em,
			);
			const round = num(material.background_round_radius, 0);
			if (round > 0)
				props.background_radius = Math.min(
					500,
					round * (lineHeightOf(0, ctx.font) + 2 * 0.4116) * em,
				);
			if (
				num(material.background_horizontal_offset, 0) !== 0 ||
				num(material.background_vertical_offset, 0) !== 0
			)
				notes.push("background box offset is not drawn");
		}
	}
	// shadow
	if (material.has_shadow === true && (flags & CHECK_SHADOW) !== 0) {
		const color = hexColor(material.shadow_color) ?? "#000000";
		props.shadow_color = withAlpha(color, num(material.shadow_alpha, 0.9));
		props.shadow_distance = Math.min(
			500,
			num(material.shadow_distance, 5) *
				TEXT_RULES.shadowDistanceEmPerUnit *
				em,
		);
		props.shadow_blur = Math.min(
			500,
			num(material.shadow_smoothing, 0.45) *
				TEXT_RULES.shadowBlurEmPerUnit *
				em,
		);
		props.shadow_angle = num(material.shadow_angle, -45);
	}
	// what the core does not draw
	const different = new Set(
		runs.map((r) =>
			JSON.stringify([
				r.size,
				r.color,
				r.bold,
				r.italic,
				r.underline,
				r.stroke,
				r.fontPath,
			]),
		),
	);
	if (different.size > 1)
		notes.push(
			`${runs.length} style ranges that differ: the first range's style is drawn for all`,
		);
	if (num(material.typesetting, 0) === 1)
		notes.push("vertical typesetting is not drawn");
	if ((flags & CHECK_GLOW) !== 0) notes.push("glow is not drawn");
	if (
		material.text_curve ||
		material.text_loop_on_path ||
		material.enable_path_typesetting === true
	)
		notes.push("text on a path is not drawn");
	if (material.single_char_bg_enable === true)
		notes.push("per-character background is not drawn");
	if (num(material.bold_width, 0) > 0 || first?.bold)
		notes.push(
			"bold is not drawn (CapCut thickens the glyphs; the font's own weight is used)",
		);
	if (num(material.fixed_width, -1) > 0)
		notes.push("fixed text box width is not drawn (unit unknown)");
	return { props, notes };
}

/** Core text props the CapCut mapping owns (a change to any of them is written back to the material). */
export const TEXT_OWNED_PROPS = [
	"text",
	"font_size",
	"color",
	"align",
	"line_height",
	"letter_spacing",
	"italic",
	"underline",
	"stroke_color",
	"stroke_width",
	"background",
	"background_pad_x",
	"background_pad_y",
	"background_radius",
	"shadow_color",
	"shadow_distance",
	"shadow_blur",
	"shadow_angle",
	"font_family",
	"font_weight",
	"max_width",
] as const;

const same = (a: Json | undefined, b: Json | undefined): boolean =>
	typeof a === "number" && typeof b === "number"
		? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b))
		: JSON.stringify(a) === JSON.stringify(b);

export interface TextWrite {
	/** The material with the edits applied (the base object when nothing changed). */
	readonly material: Obj;
	/** Core props that changed and that the material cannot hold (the writer refuses with these). */
	readonly unsupported: readonly string[];
}

/** The alpha byte of `#RRGGBB(AA)` (255 without one). */
function alphaByte(hex: unknown): number {
	const a =
		typeof hex === "string"
			? /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})$/.exec(hex)
			: null;
	return a ? Number.parseInt(a[1] as string, 16) : 255;
}

/**
 * CapCut's 0..1 value for an alpha byte of a core colour: the shortest decimal that is that byte (0.5 for 0x80, 0.9 for
 * 0xE6), so a value given in CapCut's units comes back as it was given, not as byte / 255.
 */
export function alphaOfByte(byte: number): number {
	if (byte >= 255) return 1;
	if (byte <= 0) return 0;
	const exact = byte / 255;
	for (let digits = 1; digits <= 6; digits++) {
		const scale = 10 ** digits;
		const near = Math.round(exact * scale);
		const hits = [near, near - 1, near + 1]
			.map((n) => n / scale)
			.filter((c) => c >= 0 && c <= 1 && Math.round(c * 255) === byte)
			.sort((a, b) => Math.abs(a - exact) - Math.abs(b - exact));
		if (hits.length > 0) return hits[0] as number;
	}
	return exact;
}

/** The value to write for an alpha field: the field as it is when it already is that byte, else `alphaOfByte`. */
function alphaField(current: unknown, byte: number, fallback: number): number {
	const now = typeof current === "number" ? current : fallback;
	return Math.round(now * 255) === byte ? now : alphaOfByte(byte);
}

const rgbPart = (hex: unknown): string | undefined =>
	typeof hex === "string" && rgbOfHex(hex)
		? hex.slice(0, 7).toLowerCase()
		: undefined;

/**
 * Core props -> the CapCut material, built on the base one. A prop equal to what the base material maps to leaves the
 * material alone (the base-copy rule); a changed prop is written in CapCut's spelling. `props` and `base` are the core
 * props now and the ones `readText` made from the base material.
 */
export function writeText(
	material: Obj,
	base: Props,
	props: Props,
	ctx: TextContext,
): TextWrite {
	const changed = (k: string) => !same(props[k], base[k]);
	// a value converted back from pixels to CapCut's units keeps 9 decimals: 20, not 19.999999999999996
	const units = (n: number) => Math.round(n * 1e9) / 1e9;
	const next: Obj = { ...material };
	const content = parseContent(material.content);
	const unsupported: string[] = [];
	if (!content) return { material, unsupported: ["text content"] };
	let styles = content.styles.map((s) => ({ ...s }));
	let contentDirty = false;
	const em = (units: number) => emPx(units, ctx.canvasWidth);
	const sizeNow = (): number => {
		const fs = props.font_size;
		return typeof fs === "number"
			? units(fs / (ctx.canvasWidth * TEXT_RULES.emPerSizePerWidth))
			: 0;
	};
	const setStyles = (fn: (s: Obj) => void) => {
		styles = styles.map((s) => {
			const c = { ...s };
			fn(c);
			return c;
		});
		contentDirty = true;
	};
	if (changed("font_size")) {
		const size = sizeNow();
		if (!(size > 0)) unsupported.push("font_size");
		else {
			next.font_size = size;
			setStyles((s) => {
				s.size = size;
			});
		}
	}
	if (changed("color")) {
		const c = typeof props.color === "string" ? props.color : "#FFFFFF";
		const rgb = rgbOfHex(c);
		if (!rgb) unsupported.push("color");
		else {
			// the colour and the opacity are separate CapCut fields: each is written only when it changed
			if (rgbPart(c) !== rgbPart(base.color)) {
				next.text_color = c.slice(0, 7).toLowerCase();
				setStyles((s) => {
					const fill = asObj(s.fill) ?? {};
					const content2 = asObj(fill.content) ?? {};
					s.fill = {
						...fill,
						content: {
							...content2,
							solid: { ...(asObj(content2.solid) ?? {}), color: rgb },
							render_type: "solid",
						},
					};
				});
			}
			const byte = alphaByte(c);
			if (byte !== alphaByte(base.color)) {
				// the core's opacity is text_alpha x global_alpha (readText): write what makes the product the wanted one
				const global = num(material.global_alpha, 1);
				const want = alphaOfByte(byte);
				if (global === 1) next.text_alpha = want;
				else if (global > 0 && want / global <= 1 + 1 / 255 / global)
					next.text_alpha = Math.min(1, units(want / global));
				else unsupported.push("color");
			}
		}
	}
	if (changed("align")) {
		const i = ALIGNS.indexOf(props.align as (typeof ALIGNS)[number]);
		if (i < 0) unsupported.push("align");
		else next.alignment = i;
	}
	if (changed("line_height") && typeof props.line_height === "number")
		next.line_spacing = Math.max(
			0,
			units(lineSpacingOf(props.line_height, ctx.font)),
		);
	if (changed("letter_spacing") && typeof props.letter_spacing === "number")
		next.letter_spacing = props.letter_spacing;
	// the look is read from the style ranges as well as from the entry, so a change goes to both
	if (changed("italic")) {
		next.italic_degree = props.italic === true ? 10 : 0;
		setStyles((s) => {
			s.italic = props.italic === true;
		});
	}
	if (changed("underline")) {
		next.underline = props.underline === true;
		setStyles((s) => {
			s.underline = props.underline === true;
		});
	}
	if (changed("stroke_color") || changed("stroke_width")) {
		const width =
			typeof props.stroke_width === "number" ? props.stroke_width : 0;
		const rgb = rgbOfHex(props.stroke_color);
		const flags = num(next.check_flag, 0);
		const strokeUnits = units(
			width / (TEXT_RULES.strokeEmPerUnit * em(sizeNow() || 1)),
		);
		if (width > 0 && rgb) {
			next.check_flag = flags | CHECK_STROKE;
			next.border_width = strokeUnits; // CapCut keeps the thickness in the entry as well as in the style range
			setStyles((s) => {
				s.strokes = [
					{
						width: strokeUnits,
						mode: 0,
						content: { solid: { color: rgb }, render_type: "solid" },
					},
				];
			});
		} else {
			next.check_flag = flags & ~CHECK_STROKE;
			setStyles((s) => {
				s.strokes = [];
			});
		}
	}
	if (changed("background")) {
		const flags = num(next.check_flag, 0);
		const bg = props.background;
		if (typeof bg === "string") {
			const was = typeof base.background === "string";
			if (!was) {
				next.check_flag = flags | CHECK_BACKGROUND;
				next.background_style = 1;
			}
			if (!was || rgbPart(bg) !== rgbPart(base.background))
				next.background_color = bg.slice(0, 7).toLowerCase();
			if (!was || alphaByte(bg) !== alphaByte(base.background))
				next.background_alpha = alphaField(
					material.background_alpha,
					alphaByte(bg),
					1,
				);
		} else {
			next.check_flag = flags & ~CHECK_BACKGROUND;
			next.background_style = 0;
		}
	}
	if (changed("background_pad_x") && typeof props.background_pad_x === "number")
		next.background_width = units(
			props.background_pad_x /
				(TEXT_RULES.boxPadEmPerUnit * em(sizeNow() || 1)),
		);
	if (changed("background_pad_y") && typeof props.background_pad_y === "number")
		next.background_height = units(
			props.background_pad_y /
				(TEXT_RULES.boxPadEmPerUnit * em(sizeNow() || 1)),
		);
	if (changed("background_radius")) unsupported.push("background_radius");
	if (
		changed("shadow_color") ||
		changed("shadow_distance") ||
		changed("shadow_blur") ||
		changed("shadow_angle")
	) {
		const flags = num(next.check_flag, 0);
		const sc = props.shadow_color;
		if (typeof sc === "string") {
			const was = typeof base.shadow_color === "string";
			if (!was) {
				next.check_flag = flags | CHECK_SHADOW;
				next.has_shadow = true;
			}
			if (!was || rgbPart(sc) !== rgbPart(base.shadow_color))
				next.shadow_color = sc.slice(0, 7).toLowerCase();
			if (!was || alphaByte(sc) !== alphaByte(base.shadow_color))
				next.shadow_alpha = alphaField(
					material.shadow_alpha,
					alphaByte(sc),
					0.9,
				);
			const e = em(sizeNow() || 1);
			if (
				changed("shadow_distance") &&
				typeof props.shadow_distance === "number"
			)
				next.shadow_distance = units(
					props.shadow_distance / (TEXT_RULES.shadowDistanceEmPerUnit * e),
				);
			if (changed("shadow_blur") && typeof props.shadow_blur === "number")
				next.shadow_smoothing = units(
					props.shadow_blur / (TEXT_RULES.shadowBlurEmPerUnit * e),
				);
			if (changed("shadow_angle") && typeof props.shadow_angle === "number")
				next.shadow_angle = props.shadow_angle;
		} else {
			next.check_flag = flags & ~CHECK_SHADOW;
			next.has_shadow = false;
		}
	}
	if (changed("font_family") || changed("font_weight"))
		unsupported.push("font_family/font_weight (use `text font`)");
	if (changed("max_width")) unsupported.push("max_width");
	if (contentDirty)
		next.content = pyJson(
			{
				...(JSON.parse(material.content as string) as Obj),
				styles: styles as unknown as Json,
			},
			material.content as string,
		);
	// the words are the asset-level text rule (replaceContentText in from-document.ts), not this one
	return {
		material: Object.keys(next).every((k) => next[k] === material[k])
			? material
			: next,
		unsupported,
	};
}

/**
 * JSON the way CapCut writes `content`: `, ` and `: ` separators (one spelling for every writer of that field). With
 * `was`, the `content` text this rewrites, a number keeps the spelling `was` had at the same place, so a float CapCut
 * spells `6.0` (the caption seed's `size`, `contentJson`) is not printed `6` after a parse (#1716: two captions of one
 * job read `"size": 6.0` and `"size": 6`). A changed number at a place `was` spelled as a float is spelled as a float
 * too; a place `was` lacks, or a `was` that does not parse, gets the plain spelling.
 */
export function pyJson(v: unknown, was?: string): string {
	let root: JsonNode | undefined;
	try {
		root = was === undefined ? undefined : parseJson(was).root;
	} catch {
		root = undefined;
	}
	const go = (x: unknown, at: JsonNode | undefined): string => {
		if (Array.isArray(x))
			return `[${x
				.map((e, i) => go(e, at?.t === "arr" ? at.items[i]?.value : undefined))
				.join(", ")}]`;
		if (x !== null && typeof x === "object")
			return `{${Object.entries(x as { [k: string]: unknown })
				.map(
					([k, e]) =>
						`${JSON.stringify(k)}: ${go(e, at?.t === "obj" ? member(at, k)?.value : undefined)}`,
				)
				.join(", ")}}`;
		if (typeof x === "number" && at?.t === "num") {
			if (Number(at.raw) === x) return at.raw;
			if (/[.eE]/.test(at.raw) && Number.isInteger(x)) return x.toFixed(1);
		}
		return JSON.stringify(x);
	};
	return go(v, root);
}
