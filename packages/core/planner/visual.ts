// Per-asset-kind draw planning. Each visual kind turns one active segment at one instant into draw ops.
// Registered by asset kind (open-closed, like kinds and commands): a segment of kind "video" that points at
// a placeholder asset draws the placeholder card until the provider fills it.

import type { Asset, Segment, VideoDocument } from "../document/index.ts";
import {
	IMAGE_WATERMARK_REPEAT_SPACING_DEFAULT,
	TEXT_FONT_SIZE_DEFAULT,
	TEXT_GLOW_SIZE_DEFAULT,
	TEXT_SHADOW_DEFAULTS,
	type TextCase,
	WATERMARK_REPEAT_ANGLE_DEFAULT,
	WATERMARK_REPEAT_SPACING_DEFAULT,
	WATERMARK_REPEAT_TEXT_UNITS_MAX,
	WATERMARK_REPEAT_TILES_MAX,
} from "../kinds/builtin.ts";
import { segmentAdjust } from "./adjust.ts";
import type { EffectRegistry } from "./effects.ts";
import { propAt } from "./keyframes.ts";
import type { DrawOp, Matrix, Rect } from "./plan.ts";
import { animationAt } from "./segment-animation.ts";
import { sourceTime } from "./speed.ts";
import type { TextBlock, TextRequest } from "./text-layout.ts";
import { type Fps, frameAtUs } from "./time.ts";

export interface VisualContext {
	readonly doc: VideoDocument;
	readonly segment: Segment;
	readonly asset: Asset;
	readonly layer: number;
	/** Frame time, µs on the timeline. */
	readonly time: number;
	/** time - segment.at_us. */
	readonly local: number;
	readonly fps: Fps;
	readonly effects: EffectRegistry;
	/** Cached text layout. */
	layout(request: TextRequest): TextBlock;
}

export interface VisualKindPlanner {
	/** Asset kind it plans. */
	readonly kind: string;
	/** Only an explicit false permits callers to skip text-layout preparation. Unknown/new planners are conservative. */
	readonly usesText?: boolean;
	plan(c: VisualContext, out: DrawOp[]): void;
}

export interface Placement {
	cx: number;
	cy: number;
	scaleX: number;
	scaleY: number;
	rotation: number;
	opacity: number;
	/** 좌우 반전 (glossary): mirrored about the vertical axis through the centre, before the rotation. */
	flip: boolean;
}

export interface RepeatCenter {
	cx: number;
	cy: number;
	angle: number;
}

/**
 * Staggered watermark grid over the canvas, at most `maxTiles` tiles (WATERMARK_REPEAT_TILES_MAX). A spacing that
 * would make more tiles than that widens both steps until the grid fits, so a tiny spacing, a tiny scale or a huge
 * canvas gives a sparser grid over the whole canvas, never a grid cut off part way (#1253). The spacing's own grid
 * is tried first whenever the area guess is within twice the cap, and kept when it fits: a grid under the cap is the
 * spacing's (20,000 random grids under 2,000 tiles came out the same as before the cap, review of #1254).
 */
export function repeatedCenters(
	cx: number,
	cy: number,
	spacing: number,
	tileW: number,
	tileH: number,
	width: number,
	height: number,
	angle: number,
	maxTiles: number = WATERMARK_REPEAT_TILES_MAX,
): RepeatCenter[] {
	const limit = Math.max(1, Math.floor(maxTiles));
	const radians = (angle * Math.PI) / 180;
	const cos = Math.cos(radians);
	const sin = Math.sin(radians);
	/** The grid at these steps, or null as soon as it has more than `limit` tiles on the canvas. */
	const staggeredGrid = (
		stepX: number,
		stepY: number,
	): RepeatCenter[] | null => {
		const rows = Math.ceil(height / stepY) + 2;
		const cols = Math.ceil(width / stepX) + 2;
		const out: RepeatCenter[] = [];
		for (let row = -rows; row <= rows; row++) {
			const oy = cy + row * stepY - height / 2;
			const stagger = Math.abs(row) % 2 === 1 ? stepX / 2 : 0;
			for (let col = -cols; col <= cols; col++) {
				const ox = cx + col * stepX + stagger - width / 2;
				const x = width / 2 + ox * cos - oy * sin;
				const y = height / 2 + ox * sin + oy * cos;
				if (
					x < -tileW / 2 ||
					x > width + tileW / 2 ||
					y < -tileH / 2 ||
					y > height + tileH / 2
				)
					continue;
				if (out.length >= limit) return null;
				out.push({ cx: x, cy: y, angle });
			}
		}
		return out;
	};
	const safeSpacing = Math.max(12, spacing || WATERMARK_REPEAT_SPACING_DEFAULT);
	let stepX = Math.max(12, tileW + safeSpacing);
	let stepY = Math.max(12, tileH + safeSpacing);
	// the covered area guesses the tile count, so a grid far past the cap is not walked just to learn it is too big;
	// near the cap the grid at the spacing's own steps is tried first and kept when it fits
	const estimate = ((width + tileW) * (height + tileH)) / (stepX * stepY);
	if (estimate <= 2 * limit) {
		const exact = staggeredGrid(stepX, stepY);
		if (exact) return exact;
	}
	const widen = Math.max(1, Math.sqrt(estimate / limit));
	stepX *= widen;
	stepY *= widen;
	for (;;) {
		const out = staggeredGrid(stepX, stepY);
		if (out) return out;
		stepX *= 1.05;
		stepY *= 1.05;
	}
}

/**
 * Centre (from -1..1), scale, rotation and opacity at the context's instant: the segment's values (keyframes or
 * props), then its 조각 애니메이션 on top (segment-animation.ts: opacity and scale multiply, position and rotation add).
 */
export function placement(
	c: Pick<VisualContext, "doc" | "segment" | "local">,
): Placement {
	const { segment: s, local: t } = c;
	const { width: W, height: H } = c.doc.canvas;
	const a = animationAt(s, t);
	const opacity = propAt(s, "opacity", t, 1) * a.opacity;
	return {
		cx: ((propAt(s, "x", t, 0) + a.x + 1) / 2) * W,
		cy: ((propAt(s, "y", t, 0) + a.y + 1) / 2) * H,
		scaleX: propAt(s, "scale_x", t, 1) * a.scale,
		scaleY: propAt(s, "scale_y", t, 1) * a.scale,
		rotation: propAt(s, "rotation", t, 0) + a.rotation,
		opacity: Math.min(1, Math.max(0, opacity)),
		flip: s.props.flip_x === true,
	};
}

/** Rotation by `deg` clockwise about (cx, cy), after a mirror when `flip`; undefined for none. */
export function rotationAbout(
	deg: number,
	cx: number,
	cy: number,
	flip = false,
): Matrix | undefined {
	return scaleRotateAbout(flip ? -1 : 1, 1, deg, cx, cy);
}

/** The turn and mirror of a placement about its own centre. */
const turnOf = (p: Placement) => rotationAbout(p.rotation, p.cx, p.cy, p.flip);

/** Scale and rotation about (cx, cy); undefined for identity. */
function scaleRotateAbout(
	sx: number,
	sy: number,
	deg: number,
	cx: number,
	cy: number,
): Matrix | undefined {
	if (sx === 1 && sy === 1 && deg % 360 === 0) return undefined;
	const r = (deg * Math.PI) / 180;
	const cos = Math.cos(r);
	const sin = Math.sin(r);
	const a = cos * sx;
	const b = sin * sx;
	const c = -sin * sy;
	const d = cos * sy;
	return [a, b, c, d, cx - a * cx - c * cy, cy - b * cx - d * cy];
}

/**
 * Rect of a w x h picture at scale 1 = "natural fit": contained in the canvas (the whole picture visible,
 * aspect kept), then scaled about its centre.
 */
export function fitRect(
	c: VisualContext,
	p: Placement,
	w: number,
	h: number,
): Rect {
	const { width: W, height: H } = c.doc.canvas;
	const fit = Math.min(W / w, H / h);
	const dw = w * fit * p.scaleX;
	const dh = h * fit * p.scaleY;
	return { x: p.cx - dw / 2, y: p.cy - dh / 2, w: dw, h: dh };
}

/** `fitRect` of the asset's own size (the canvas's when it names none). */
function assetRect(c: VisualContext, p: Placement): Rect {
	return fitRect(
		c,
		p,
		num(c.asset, "width", c.doc.canvas.width),
		num(c.asset, "height", c.doc.canvas.height),
	);
}

/** What every op carries around what it draws: whose op it is first, its opacity and place last. */
const opFields = <Drawn extends object, Place extends object>(
	c: VisualContext,
	p: Placement,
	drawn: Drawn,
	place: Place,
) => ({
	layer: c.layer,
	segment_id: c.segment.id,
	...drawn,
	opacity: p.opacity,
	...place,
});

/** The clip of a watermark as op fields; empty for a segment that is none. */
type WorldClip = Pick<DrawOp, "world_clip" | "world_clip_matrix">;

/**
 * A watermark's clip (glossary 워터마크): the rectangle of the 도형 that owns it (`watermark_owner_id`) at this
 * instant, with that 도형's rotation, as op fields; no fields when the segment has no owner. Null when the owner is
 * gone or not on screen at this instant (a watermark shows only inside its 도형, so without one it is not drawn).
 */
function watermarkClip(c: VisualContext): WorldClip | null {
	const ownerId = c.segment.props.watermark_owner_id;
	if (typeof ownerId !== "string") return {};
	const ownerTrack = c.doc.tracks.find((track) =>
		track.segments.some((segment) => segment.id === ownerId),
	);
	const owner = ownerTrack?.segments.find((segment) => segment.id === ownerId);
	const ownerAsset = owner
		? c.doc.assets.find((asset) => asset.id === owner.asset_id)
		: undefined;
	if (owner?.kind !== "solid" || ownerAsset?.kind !== "solid") return null;
	// outside its 도형's time (the 도형 moved or trimmed on the timeline) the watermark has nothing to sit on
	const local = c.time - owner.at_us;
	if (local < 0 || local >= owner.duration_us) return null;
	const ownerContext = { ...c, segment: owner, asset: ownerAsset, local };
	const ownerPlacement = placement(ownerContext);
	const matrix = turnOf(ownerPlacement);
	return {
		world_clip: assetRect(ownerContext, ownerPlacement),
		...(matrix ? { world_clip_matrix: matrix } : {}),
	};
}

function num(
	m: { readonly props: Asset["props"] },
	field: string,
	fallback: number,
): number {
	const v = m.props[field];
	return typeof v === "number" ? v : fallback;
}

function str(m: Asset, field: string, fallback: string): string {
	const v = m.props[field];
	return typeof v === "string" ? v : fallback;
}

/**
 * 화면 자르기 (glossary): the part of `dst` left after the crop edges (shares of the picture), or undefined for none.
 * Each pair of opposite edges leaves at least 5% of the picture.
 */
export function cropRect(s: Segment, dst: Rect): Rect | undefined {
	const edge = (f: string) => {
		const v = s.props[f];
		return typeof v === "number" && v > 0 ? Math.min(v, 0.95) : 0;
	};
	const pair = (a: number, b: number) =>
		a + b > 0.95 ? [(a / (a + b)) * 0.95, (b / (a + b)) * 0.95] : [a, b];
	const [l, r] = pair(edge("crop_left"), edge("crop_right")) as [
		number,
		number,
	];
	const [t, b] = pair(edge("crop_top"), edge("crop_bottom")) as [
		number,
		number,
	];
	if (l === 0 && r === 0 && t === 0 && b === 0) return undefined;
	return {
		x: dst.x + dst.w * l,
		y: dst.y + dst.h * t,
		w: dst.w * (1 - l - r),
		h: dst.h * (1 - t - b),
	};
}

/** What a video and an image op share: the asset's picture at this placement, cropped and turned. */
function pictureFields<Moment extends object>(
	c: VisualContext,
	p: Placement,
	moment: Moment,
	worldClip: WorldClip = {},
) {
	const dst = assetRect(c, p);
	const matrix = turnOf(p);
	const clip = cropRect(c.segment, dst);
	return opFields(
		c,
		p,
		{ source: c.asset.id, ...moment, dst },
		{
			alpha: c.asset.props.has_alpha === true,
			...worldClip,
			...(matrix ? { matrix } : {}),
			...(clip ? { clip } : {}),
		},
	);
}

const video: VisualKindPlanner = {
	kind: "video",
	usesText: false,
	plan(c, out) {
		const p = placement(c);
		if (p.opacity <= 0) return;
		const source_us = sourceTime(c.segment, c.local);
		const frame = frameAtUs(source_us, c.fps);
		out.push({ kind: "video", ...pictureFields(c, p, { source_us, frame }) });
	},
};

const image: VisualKindPlanner = {
	kind: "image",
	usesText: false,
	plan(c, out) {
		const p = placement(c);
		if (p.opacity <= 0) return;
		const base = assetRect(c, p);
		const worldClip = watermarkClip(c);
		if (worldClip === null) return;
		const centers =
			c.segment.props.repeat_mode === "grid"
				? repeatedCenters(
						p.cx,
						p.cy,
						num(
							c.segment,
							"repeat_spacing",
							IMAGE_WATERMARK_REPEAT_SPACING_DEFAULT,
						),
						base.w,
						base.h,
						c.doc.canvas.width,
						c.doc.canvas.height,
						num(c.segment, "repeat_angle", 0),
					)
				: [{ cx: p.cx, cy: p.cy, angle: 0 }];
		for (const { cx, cy, angle } of centers) {
			const tile = { ...p, cx, cy, rotation: p.rotation + angle };
			out.push({ kind: "image", ...pictureFields(c, tile, {}, worldClip) });
		}
	},
};

/** `a` after `b`: the matrix that applies b first, then a. */
export function composeMatrix(a: Matrix, b: Matrix): Matrix {
	return [
		a[0] * b[0] + a[2] * b[1],
		a[1] * b[0] + a[3] * b[1],
		a[0] * b[2] + a[2] * b[3],
		a[1] * b[2] + a[3] * b[3],
		a[0] * b[4] + a[2] * b[5] + a[4],
		a[1] * b[4] + a[3] * b[5] + a[5],
	];
}

/** How far an italic text leans: x moves by this much per pixel above its centre line (about 11 degrees). */
export const ITALIC_SLANT = 0.2;

/** Under-line of an underlined text: its top below the baseline and its thickness, as fractions of the font size. */
export const UNDERLINE = { offset: 0.12, thickness: 0.06 } as const;

/** The letters a text shows for its `text_case` (absent: as typed). Title: each word's first letter upper. */
export function casedText(
	text: string,
	textCase: TextCase | undefined,
): string {
	if (textCase === "upper") return text.toUpperCase();
	if (textCase === "lower") return text.toLowerCase();
	if (textCase === "title")
		return text
			.toLowerCase()
			.replace(
				/(^|\s)(\S)/gu,
				(_m, space: string, ch: string) => space + ch.toUpperCase(),
			);
	return text;
}

/** CSS font shorthand the compositor sets; the layout used the same family, weight and size. */
export function cssFont(weight: number, size: number, family: string): string {
	return `${weight} ${size}px ${family}`;
}

/**
 * How far each glyph of a justified block moves right so that every line but a paragraph's last fills the wrap
 * width: the extra width goes into the spaces of the line, or between its glyphs when it has no space (one long
 * word). `shift` is by glyph index in the block, `stretched` the lines that were spread.
 */
export function justifyShifts(
	block: TextBlock,
	text: string,
	maxWidth: number,
): { shift: number[]; stretched: Set<number> } {
	// line starts in the text, as layoutText counted them: one separator (a space or a newline) between lines
	const starts: number[] = [];
	let offset = 0;
	block.lines.forEach((line, i) => {
		if (i > 0) offset += 1;
		starts.push(offset);
		offset += line.length;
	});
	const shift = block.glyphs.map(() => 0);
	const stretched = new Set<number>();
	block.lines.forEach((line, i) => {
		const end = (starts[i] ?? 0) + line.length;
		if (end >= text.length || text[end] === "\n") return; // a paragraph's last line keeps its width
		const extra = maxWidth - (block.widths[i] ?? 0);
		if (extra <= 0) return;
		const body = line.trimEnd();
		const lead = body.length - body.trimStart().length;
		const gaps: number[] = [];
		for (let k = lead; k < body.length; k++) if (body[k] === " ") gaps.push(k);
		const members = block.glyphs
			.map((g, index) => ({ g, index }))
			.filter((x) => x.g.line === i);
		if (gaps.length === 0 && members.length < 2) return;
		members.forEach(({ g, index }, order) => {
			const local = g.index - (starts[i] ?? 0);
			shift[index] =
				gaps.length > 0
					? (extra * gaps.filter((k) => k < local).length) / gaps.length
					: (extra * order) / (members.length - 1);
		});
		stretched.add(i);
	});
	return { shift, stretched };
}

/** A text's drop shadow in canvas px: blur and the offset its angle and distance give, at the segment's scale. */
function textShadow(
	m: Asset,
	size: number,
	scale: number,
	color: string,
): { color: string; blur: number; dx: number; dy: number } {
	const blur = num(m, "shadow_blur", size * TEXT_SHADOW_DEFAULTS.blur) * scale;
	const distance =
		num(m, "shadow_distance", size * TEXT_SHADOW_DEFAULTS.distance) * scale;
	const rad =
		(num(m, "shadow_angle", TEXT_SHADOW_DEFAULTS.angle) * Math.PI) / 180;
	// the angle counts with Y up; the canvas y grows down
	return {
		color,
		blur,
		dx: distance * Math.cos(rad),
		dy: -distance * Math.sin(rad),
	};
}

/** A text's outline, when it has a width and a colour. */
function textStroke(m: Asset): { color: string; width: number } | undefined {
	const width = num(m, "stroke_width", 0);
	const color = m.props.stroke_color;
	return width > 0 && typeof color === "string" ? { color, width } : undefined;
}

/** A text's transform, `angle` further round, about the centre it or one of its tiles has. */
const textMatrix = (p: Placement, { cx, cy, angle }: RepeatCenter) =>
	scaleRotateAbout(
		p.flip ? -p.scaleX : p.scaleX,
		p.scaleY,
		p.rotation + angle,
		cx,
		cy,
	);

/** What the text planner asks the layouter for: the asset's own font, size, spacing and wrap width, in canvas px. */
export function textRequest(m: Asset, canvasWidth: number): TextRequest {
	const size = num(m, "font_size", TEXT_FONT_SIZE_DEFAULT);
	const textCase = m.props.text_case;
	return {
		text: casedText(
			str(m, "text", ""),
			typeof textCase === "string" ? (textCase as TextCase) : undefined,
		),
		family: str(m, "font_family", "Pretendard"),
		weight: num(m, "font_weight", 700),
		size,
		lineHeight: num(m, "line_height", 1.2) * size,
		letterSpacing: num(m, "letter_spacing", 0) * size,
		maxWidth: num(m, "max_width", 0.9) * canvasWidth,
	};
}

/** Where a laid-out block sits at a placement: the block's left and top, each line's offset and width. */
export interface PlacedTextBox {
	readonly left: number;
	readonly top: number;
	readonly justified: ReturnType<typeof justifyShifts> | undefined;
	/** Each line's left edge from `left` (by the asset's `align`). */
	readonly offsets: readonly number[];
	/** Each line's width; a justified line that was spread fills the wrap width. */
	readonly widths: readonly number[];
}

export function textBox(
	m: Asset,
	p: Placement,
	request: TextRequest,
	block: TextBlock,
): PlacedTextBox {
	const left = p.cx - request.maxWidth / 2;
	const vertical = str(m, "vertical_align", "middle");
	const top =
		vertical === "top"
			? p.cy
			: vertical === "bottom"
				? p.cy - block.height
				: p.cy - block.height / 2;
	const align = str(m, "align", "center");
	const justified =
		align === "justify"
			? justifyShifts(block, request.text, request.maxWidth)
			: undefined;
	const offsets = block.widths.map((w) =>
		align === "left" || align === "justify"
			? 0
			: align === "right"
				? request.maxWidth - w
				: (request.maxWidth - w) / 2,
	);
	// a justified line fills the wrap width: the box and the under-line follow it
	const widths = block.widths.map((w, i) =>
		justified?.stretched.has(i) ? request.maxWidth : w,
	);
	return { left, top, justified, offsets, widths };
}

/**
 * The panel a text with a `background` draws behind its lines, before the segment's transform: the widest span of the
 * lines plus `background_pad_x` on both sides, the block height plus `background_pad_y` (a quarter of the size when
 * the asset names none).
 */
export function backgroundRect(
	m: Asset,
	request: TextRequest,
	block: TextBlock,
	box: PlacedTextBox,
): Rect {
	const padX = num(m, "background_pad_x", request.size * 0.25);
	const padY = num(m, "background_pad_y", request.size * 0.25);
	const minOff = Math.min(...box.offsets);
	const maxW =
		Math.max(...box.widths.map((w, i) => (box.offsets[i] ?? 0) + w)) - minOff;
	return {
		x: box.left + minOff - padX,
		y: box.top - padY,
		w: maxW + 2 * padX,
		h: block.height + 2 * padY,
	};
}

/** The smallest rectangle around what a text segment draws, in canvas px (y grows down). */
export interface TextExtent {
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
}

/**
 * Where a text segment draws, in canvas px, `c.local` µs into the segment: its lines (each at its own width and
 * `align` offset), the block's top and height, the outline's outer half (a stroke is centred on the glyph edge, see
 * `drawText` in the compositor), the background panel when there is one, then the segment's scale, rotation and mirror
 * about its centre. The request, the box and the panel come from the same functions `text.plan` draws with, so a check
 * made on this rectangle and the export agree on where the text is. The vertical edges are the line boxes (block top
 * and height), not the ink. Not counted: shadow, glow, the italic slant, 글자 효과 (`text_in`) and the extra tiles of a
 * repeated watermark. `undefined` when the segment draws nothing (no text, opacity 0, only empty lines).
 */
export function textExtent(
	c: Pick<VisualContext, "doc" | "segment" | "asset" | "local" | "layout">,
): TextExtent | undefined {
	const p = placement(c);
	if (p.opacity <= 0) return undefined;
	const m = c.asset;
	const request = textRequest(m, c.doc.canvas.width);
	if (request.text === "") return undefined;
	const block = c.layout(request);
	const box = textBox(m, p, request, block);
	let left = Number.POSITIVE_INFINITY;
	let right = Number.NEGATIVE_INFINITY;
	box.widths.forEach((w, i) => {
		if (w <= 0) return;
		const from = box.left + (box.offsets[i] ?? 0);
		left = Math.min(left, from);
		right = Math.max(right, from + w);
	});
	if (left > right) return undefined;
	const half = (textStroke(m)?.width ?? 0) / 2;
	let top = box.top - half;
	let bottom = box.top + block.height + half;
	left -= half;
	right += half;
	if (typeof m.props.background === "string" && block.widths.length > 0) {
		const back = backgroundRect(m, request, block, box);
		left = Math.min(left, back.x);
		right = Math.max(right, back.x + back.w);
		top = Math.min(top, back.y);
		bottom = Math.max(bottom, back.y + back.h);
	}
	const matrix = textMatrix(p, { cx: p.cx, cy: p.cy, angle: 0 });
	if (!matrix) return { left, top, right, bottom };
	const [a, b, cc, d, e, f] = matrix;
	const corners = [
		[left, top],
		[right, top],
		[left, bottom],
		[right, bottom],
	].map(([x, y]) => [
		a * (x as number) + cc * (y as number) + e,
		b * (x as number) + d * (y as number) + f,
	]);
	const xs = corners.map((k) => k[0] as number);
	const ys = corners.map((k) => k[1] as number);
	return {
		left: Math.min(...xs),
		top: Math.min(...ys),
		right: Math.max(...xs),
		bottom: Math.max(...ys),
	};
}

const text: VisualKindPlanner = {
	kind: "text",
	usesText: true,
	plan(c, out) {
		const p = placement(c);
		if (p.opacity <= 0) return;
		const m = c.asset;
		const s = c.segment;
		const request = textRequest(m, c.doc.canvas.width);
		const { size, family, weight } = request;
		if (request.text === "") return;
		const block = c.layout(request);
		const box = textBox(m, p, request, block);
		const { left, top, justified, offsets, widths } = box;
		const effectId =
			typeof s.props.text_in === "string" ? s.props.text_in : "none";
		const effect = c.effects.text(effectId);
		const params = {
			stagger_us: Number(s.props.text_in_stagger_us ?? 0),
			duration_us: Number(s.props.text_in_duration_us ?? 0),
			rise_px: Number(s.props.text_in_rise ?? 0) * size,
		};
		const glyphs = [];
		const count = block.glyphs.length;
		for (let i = 0; i < count; i++) {
			const g = block.glyphs[i] as (typeof block.glyphs)[number];
			const e = effect.glyph(i, count, c.local, params);
			if (e.opacity <= 0) continue;
			glyphs.push({
				text: g.text,
				x:
					left +
					(offsets[g.line] ?? 0) +
					g.x +
					(justified?.shift[i] ?? 0) +
					e.dx,
				y: top + g.y + e.dy,
				opacity: Math.min(1, e.opacity),
			});
		}
		// the tile is the laid-out block at the segment's scale, the size it is drawn at
		const centers =
			s.props.repeat_mode === "grid"
				? repeatedCenters(
						p.cx,
						p.cy,
						num(s, "repeat_spacing", WATERMARK_REPEAT_SPACING_DEFAULT),
						Math.max(...widths, 0) * Math.abs(p.scaleX),
						block.height * Math.abs(p.scaleY),
						c.doc.canvas.width,
						c.doc.canvas.height,
						num(s, "repeat_angle", WATERMARK_REPEAT_ANGLE_DEFAULT),
						// every tile copies the glyphs (and a box and under-lines): the laid-out count, so a 글자 효과
						// that hides glyphs does not change the grid from frame to frame
						Math.min(
							WATERMARK_REPEAT_TILES_MAX,
							WATERMARK_REPEAT_TEXT_UNITS_MAX /
								(block.glyphs.length + block.widths.length + 1),
						),
					)
				: [{ cx: p.cx, cy: p.cy, angle: 0 }];
		const bg = m.props.background;
		// canvas shadows are not transformed by the op matrix, so blur and offsets are scaled here
		const effectScale = Math.sqrt(Math.abs(p.scaleX * p.scaleY));
		const shadowColor = m.props.shadow_color;
		const shadow =
			typeof shadowColor === "string"
				? textShadow(m, size, effectScale, shadowColor)
				: undefined;
		const glowColor = m.props.glow_color;
		const glow =
			typeof glowColor === "string"
				? {
						color: glowColor,
						blur:
							num(m, "glow_size", size * TEXT_GLOW_SIZE_DEFAULT) * effectScale,
					}
				: undefined;
		const stroke = textStroke(m);
		const color = str(m, "color", "#FFFFFF");
		const worldClip = watermarkClip(c);
		if (worldClip === null) return;
		const baselines = new Map<number, number>();
		for (const g of block.glyphs)
			if (!baselines.has(g.line)) baselines.set(g.line, g.y);
		for (const center of centers) {
			const dx = center.cx - p.cx;
			const dy = center.cy - p.cy;
			const tileGlyphs = glyphs.map((g) => ({
				...g,
				x: g.x + dx,
				y: g.y + dy,
			}));
			const matrix = textMatrix(p, center);
			// italic: an oblique of the same glyphs about the tile's centre line, under the segment's own transform
			const slant: Matrix | undefined =
				m.props.italic === true
					? [1, 0, -ITALIC_SLANT, 1, ITALIC_SLANT * center.cy, 0]
					: undefined;
			const glyphMatrix = slant
				? matrix
					? composeMatrix(matrix, slant)
					: slant
				: matrix;
			const lettering = glyphMatrix
				? { ...worldClip, matrix: glyphMatrix }
				: worldClip;
			if (typeof bg === "string" && block.widths.length > 0) {
				const radius = num(m, "background_radius", 0);
				const back = backgroundRect(m, request, block, box);
				const drawn = {
					dst: { x: back.x + dx, y: back.y + dy, w: back.w, h: back.h },
					color: bg,
					...(radius > 0 ? { radius } : {}),
				};
				const place = matrix ? { ...worldClip, matrix } : worldClip;
				out.push({ kind: "fill", ...opFields(c, p, drawn, place) });
			}
			// the box shows while a 글자 효과 hides every glyph (the first frame of a fade); only the text op goes
			if (glyphs.length === 0) continue;
			const drawn = {
				font: cssFont(weight, size, family),
				color,
				...(stroke ? { stroke } : {}),
				...(shadow ? { shadow } : {}),
				...(glow && glow.blur > 0 ? { glow } : {}),
				glyphs: tileGlyphs,
			};
			out.push({ kind: "text", ...opFields(c, p, drawn, lettering) });
			if (m.props.underline === true) {
				widths.forEach((w, line) => {
					const baseline = baselines.get(line);
					if (baseline === undefined || w <= 0) return;
					const dst = {
						x: left + (offsets[line] ?? 0) + dx,
						y: top + baseline + size * UNDERLINE.offset + dy,
						w,
						h: Math.max(1, size * UNDERLINE.thickness),
					};
					out.push({
						kind: "fill",
						...opFields(c, p, { dst, color }, lettering),
					});
				});
			}
		}
	},
};

/** Colour rectangle (no file): width x height fitted like an image of that size. */
const solid: VisualKindPlanner = {
	kind: "solid",
	usesText: false,
	plan(c, out) {
		const p = placement(c);
		if (p.opacity <= 0) return;
		const matrix = turnOf(p);
		const drawn = {
			dst: assetRect(c, p),
			color: str(c.asset, "color", "#FFFFFF"),
		};
		out.push({
			kind: "fill",
			...opFields(c, p, drawn, matrix ? { matrix } : {}),
		});
	},
};

/** Adjustment layer (CapCut's filter track): the segment's look over everything under it, no picture of its own. */
const adjustment: VisualKindPlanner = {
	kind: "adjustment",
	usesText: false,
	plan(c, out) {
		const adjust = segmentAdjust(c.segment, c.local);
		if (!adjust) return;
		out.push({
			kind: "adjust-layer",
			layer: c.layer,
			segment_id: c.segment.id,
			opacity: 1,
			adjust,
		});
	},
};

/** Font the placeholder card writes its label in. */
export const PLACEHOLDER_FONT = { family: "Pretendard", weight: 600 };

/** "rendering..." card: a dark panel the size the asset will have (canvas fit), its label and progress. */
const placeholder: VisualKindPlanner = {
	kind: "placeholder",
	usesText: true,
	plan(c, out) {
		const p = placement(c);
		if (p.opacity <= 0) return;
		const m = c.asset;
		const { width: W, height: H } = c.doc.canvas;
		const dst = fitRect(c, p, W, H);
		const matrix = turnOf(p);
		const base = opFields(c, p, {}, matrix ? { matrix } : {});
		const fill = (rect: Rect, color: string) =>
			out.push({ kind: "fill", ...base, dst: rect, color });
		fill(dst, "#1E2430");
		const progress =
			typeof m.props.progress === "number" ? m.props.progress : undefined;
		if (progress !== undefined) {
			const w = dst.w * 0.6;
			const bar = {
				x: dst.x + (dst.w - w) / 2,
				y: dst.y + dst.h * 0.56,
				w,
				h: Math.max(4, dst.h * 0.012),
			};
			fill(bar, "#3A4252");
			if (progress > 0)
				fill({ ...bar, w: w * Math.min(1, progress) }, "#4C8DFF");
		}
		const label = str(m, "label", "") || "rendering...";
		const size = Math.max(12, Math.round(dst.h * 0.03));
		const request: TextRequest = {
			text:
				progress === undefined
					? label
					: `${label} ${Math.round(progress * 100)}%`,
			family: PLACEHOLDER_FONT.family,
			weight: PLACEHOLDER_FONT.weight,
			size,
			lineHeight: size * 1.3,
			letterSpacing: 0,
			maxWidth: dst.w * 0.8,
		};
		const block = c.layout(request);
		const top = dst.y + dst.h * 0.5 - block.height;
		out.push({
			kind: "text",
			...base,
			font: cssFont(request.weight, size, request.family),
			color: "#C9D1E0",
			glyphs: block.glyphs.map((g) => ({
				text: g.text,
				x: dst.x + (dst.w - (block.widths[g.line] ?? 0)) / 2 + g.x,
				y: top + g.y,
				opacity: 1,
			})),
		});
	},
};

export const VISUAL_PLANNERS: readonly VisualKindPlanner[] = [
	video,
	image,
	text,
	solid,
	adjustment,
	placeholder,
];

/**
 * Immutable inputs to the built-in planners' layout requests, in document order.
 * Text and placeholder requests read their own track/segment, asset, and canvas. Keep
 * the whole document for compound timelines and any new planner without this contract.
 */
export function textLayoutInputs(doc: VideoDocument): object[] {
	const kinds = new Map(VISUAL_PLANNERS.map((p) => [p.kind, p]));
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	const inputs: object[] = [];
	for (const track of doc.tracks) {
		if (track.type !== "visual" || track.hidden) continue;
		let included = false;
		for (const segment of track.segments) {
			if (segment.disabled) continue;
			const asset = assets.get(segment.asset_id);
			const planner = asset && kinds.get(asset.kind);
			if (planner?.usesText === false) continue;
			if (!asset || (planner !== text && planner !== placeholder)) return [doc];
			if (!included) {
				if (!inputs.length) inputs.push(doc.canvas);
				inputs.push(track);
				included = true;
			}
			inputs.push(asset);
		}
	}
	return inputs;
}

/** Whether any visible segment may ask its kind planner for text layout. No frame/opacity approximation. */
export function requiresTextLayout(
	doc: VideoDocument,
	planners: readonly VisualKindPlanner[] = VISUAL_PLANNERS,
): boolean {
	const kinds = new Map(planners.map((p) => [p.kind, p]));
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	return doc.tracks.some(
		(track) =>
			track.type === "visual" &&
			!track.hidden &&
			track.segments.some((segment) => {
				if (segment.disabled) return false;
				const asset = assets.get(segment.asset_id);
				return !asset || kinds.get(asset.kind)?.usesText !== false;
			}),
	);
}
