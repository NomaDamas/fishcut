// CapCut placement of a picture 조각 (video, photo) <-> the core's placement props (goal capcut-render row 9, render
// bundle 1). The rules and their evidence are docs/capcut/field-map.md "그림 조각의 배치"; in short:
//   - CapCut fits the picture inside the canvas (contain) and multiplies by `clip.scale`; the core's scale 1 is the
//     same "natural fit", so the scales are equal when nothing is cropped;
//   - `clip.transform` is the picture centre in half canvas widths / heights from the canvas centre with y up; the
//     core's x, y are the same unit with y down;
//   - rotation is clockwise degrees about the picture centre in both; a vertical flip is a horizontal flip turned
//     180 degrees (the core has only 좌우 반전);
//   - a CapCut crop (on the asset entry, corners in 0..1 of the source picture) is fitted again as if the cropped
//     part were the picture; the core cuts in place (`crop_*`), so the scale and centre absorb the difference;
//   - the background fill (`canvases` entry) counts on the main track only, like CapCut.
// Pure: no document or draft types beyond plain objects, so the reader and the writer share every formula.
import type { Props } from "../document/types.ts";
import type { Json } from "../kernel/index.ts";
import { POSITION_LIMIT } from "../kinds/builtin.ts";
import { asObj, num, type Obj } from "./obj.ts";

/** Core props the CapCut placement owns on every picture 조각. */
export const PICTURE_PROPS = [
	"x",
	"y",
	"scale_x",
	"scale_y",
	"rotation",
	"opacity",
	"flip_x",
	"crop_left",
	"crop_top",
	"crop_right",
	"crop_bottom",
] as const;
/** Core props the background fill owns on a main-track picture 조각 (elsewhere they are Fishcut-only). */
export const BACKDROP_PROPS = [
	"backdrop",
	"backdrop_color",
	"backdrop_blur",
	"backdrop_asset",
] as const;

/** Bounds the core's fields accept (kinds/builtin.ts VISUAL_FIELDS, CROP_FIELDS). */
const POSITION_MAX = POSITION_LIMIT;
const SCALE_MAX = 100;
const ROTATION_MAX = 36000;
const CROP_MAX = 0.95;
const EPS = 1e-9;

export interface PictureInput {
	/** The 조각's `clip` (undefined = CapCut's defaults). */
	readonly clip: unknown;
	/** The asset entry's `crop` (undefined = whole picture). */
	readonly crop: unknown;
	/** The 조각's `canvases` entry when the 조각 is on the main track, else undefined. */
	readonly fill: unknown;
	/** Picture size in pixels. */
	readonly width: number;
	readonly height: number;
	readonly canvasWidth: number;
	readonly canvasHeight: number;
}

export type PictureResult =
	| { readonly props: Props; readonly notes: readonly string[] }
	| { readonly refused: string };

interface Clip {
	readonly sx: number;
	readonly sy: number;
	readonly rotation: number;
	readonly tx: number;
	readonly ty: number;
	readonly h: boolean;
	readonly v: boolean;
	readonly alpha: number;
}

function clipOf(raw: unknown): Clip {
	const c = asObj(raw);
	const scale = asObj(c?.scale);
	const tr = asObj(c?.transform);
	const flip = asObj(c?.flip);
	return {
		sx: num(scale?.x, 1),
		sy: num(scale?.y, 1),
		rotation: num(c?.rotation, 0),
		tx: num(tr?.x, 0),
		ty: num(tr?.y, 0),
		h: flip?.horizontal === true,
		v: flip?.vertical === true,
		alpha: num(c?.alpha, 1),
	};
}

export interface CropEdges {
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
}
const NO_CROP: CropEdges = { left: 0, top: 0, right: 0, bottom: 0 };

const tiny = (v: number) => (Math.abs(v) < EPS ? 0 : v);

/** The crop corners as edges, NO_CROP for none, or a reason when the core cannot draw it. */
export function cropEdgesOf(raw: unknown): CropEdges | string {
	const c = asObj(raw);
	if (!c) return NO_CROP;
	const g = (k: string, d: number) => num(c[k], d);
	const ulx = g("upper_left_x", 0);
	const uly = g("upper_left_y", 0);
	const urx = g("upper_right_x", 1);
	const ury = g("upper_right_y", 0);
	const llx = g("lower_left_x", 0);
	const lly = g("lower_left_y", 1);
	const lrx = g("lower_right_x", 1);
	const lry = g("lower_right_y", 1);
	if (
		Math.abs(ulx - llx) > EPS ||
		Math.abs(urx - lrx) > EPS ||
		Math.abs(uly - ury) > EPS ||
		Math.abs(lly - lry) > EPS
	)
		return "crop is not an upright rectangle";
	const e = {
		left: tiny(ulx),
		top: tiny(uly),
		right: tiny(1 - urx),
		bottom: tiny(1 - lly),
	};
	if (Object.values(e).some((v) => v < 0))
		return "crop reaches outside the picture";
	if (e.left + e.right > CROP_MAX || e.top + e.bottom > CROP_MAX)
		return "crop keeps less than 5% of the picture";
	return e;
}

export function hasCrop(e: CropEdges): boolean {
	return e.left > 0 || e.top > 0 || e.right > 0 || e.bottom > 0;
}

/** contain fit of a w x h picture in the canvas */
function fitOf(w: number, h: number, W: number, H: number): number {
	return Math.min(W / w, H / h);
}

/** Core scale per CapCut scale: the cropped part fitted again, over the whole picture's fit. */
function cropFactor(e: CropEdges, i: Dims): number {
	const cw = i.width * (1 - e.left - e.right);
	const ch = i.height * (1 - e.top - e.bottom);
	return (
		fitOf(cw, ch, i.canvasWidth, i.canvasHeight) /
		fitOf(i.width, i.height, i.canvasWidth, i.canvasHeight)
	);
}

interface Dims {
	readonly width: number;
	readonly height: number;
	readonly canvasWidth: number;
	readonly canvasHeight: number;
}

/**
 * Offset (px) from the core's placement centre to the centre of the cropped part on screen: the cut-in-place crop
 * leaves the part off centre, then the core's mirror and rotation (about the centre) move it.
 */
function cropOffset(
	e: CropEdges,
	i: Dims,
	scaleX: number,
	scaleY: number,
	rotation: number,
	flip: boolean,
): { dx: number; dy: number } {
	const f = fitOf(i.width, i.height, i.canvasWidth, i.canvasHeight);
	let ox = ((e.left - e.right) / 2) * i.width * f * scaleX;
	const oy = ((e.top - e.bottom) / 2) * i.height * f * scaleY;
	if (flip) ox = -ox;
	const r = (rotation * Math.PI) / 180;
	const cos = Math.cos(r);
	const sin = Math.sin(r);
	return { dx: cos * ox - sin * oy, dy: sin * ox + cos * oy };
}

/** `#RRGGBB` of a CapCut colour (`#RRGGBB` or `#RRGGBBAA`), undefined for empty or unreadable. */
function hexOf(v: unknown): string | undefined {
	if (typeof v !== "string") return undefined;
	const m = /^#([0-9A-Fa-f]{6})([0-9A-Fa-f]{2})?$/.exec(v);
	return m ? `#${(m[1] as string).toUpperCase()}` : undefined;
}

/** Core backdrop props of a main-track 조각's `canvases` entry ({} = none, which draws the black canvas). */
export function backdropOf(fill: unknown): {
	props: Props;
	notes: string[];
} {
	const f = asObj(fill);
	if (!f) return { props: {}, notes: [] };
	if (f.type === "canvas_blur") {
		const b = num(f.blur, 0);
		return b > 0
			? {
					props: { backdrop: "blur", backdrop_blur: Math.min(1, b) },
					notes: [],
				}
			: { props: {}, notes: [] };
	}
	if (f.type === "canvas_color") {
		const c = hexOf(f.color);
		return c === undefined || c === "#000000"
			? { props: {}, notes: [] }
			: { props: { backdrop: "color", backdrop_color: c }, notes: [] };
	}
	if (f.type === "canvas_image")
		return {
			props: {},
			notes: ["background image fill is not drawn yet (no image asset)"],
		};
	return { props: {}, notes: [`unknown background fill ${String(f.type)}`] };
}

/** CapCut placement -> core props, or why the core cannot hold it (the 조각 then stays kind capcut). */
export function pictureProps(i: PictureInput): PictureResult {
	const c = clipOf(i.clip);
	const crop = cropEdgesOf(i.crop);
	if (typeof crop === "string") return { refused: crop };
	const rotation = c.rotation + (c.v ? 180 : 0);
	const flip = c.h !== c.v;
	let x = c.tx;
	let y = c.ty === 0 ? 0 : -c.ty;
	let sx = c.sx;
	let sy = c.sy;
	if (hasCrop(crop)) {
		const k = cropFactor(crop, i);
		sx *= k;
		sy *= k;
		const o = cropOffset(crop, i, sx, sy, rotation, flip);
		x -= (2 * o.dx) / i.canvasWidth;
		y -= (2 * o.dy) / i.canvasHeight;
	}
	if (Math.abs(x) > POSITION_MAX || Math.abs(y) > POSITION_MAX)
		return { refused: "position far outside the canvas" };
	if (!(sx > 0 && sy > 0) || sx > SCALE_MAX || sy > SCALE_MAX)
		return { refused: "scale out of range" };
	if (Math.abs(rotation) > ROTATION_MAX)
		return { refused: "rotation out of range" };
	if (c.alpha < 0 || c.alpha > 1) return { refused: "opacity out of range" };
	const props: { [k: string]: Json } = {
		x,
		y,
		scale_x: sx,
		scale_y: sy,
		rotation,
		opacity: c.alpha,
	};
	if (flip) props.flip_x = true;
	if (crop.left > 0) props.crop_left = crop.left;
	if (crop.top > 0) props.crop_top = crop.top;
	if (crop.right > 0) props.crop_right = crop.right;
	if (crop.bottom > 0) props.crop_bottom = crop.bottom;
	const fill = backdropOf(i.fill);
	return { props: { ...props, ...fill.props }, notes: fill.notes };
}

const close = (a: number, b: number) =>
	Math.abs(a - b) <= EPS * Math.max(1, Math.abs(b));

/** The new value, or the base one when it is the same number up to rounding (keeps the donor's bytes). */
function keep(next: number, base: number): number {
	return close(next, base) ? base : next;
}

export interface PictureWrite {
	readonly clip: Obj;
	/** New `crop` of the asset entry, or undefined when the base one stands. */
	readonly crop: Obj | undefined;
}

/**
 * Core props -> CapCut `clip` (built on the base one) and asset `crop`. The inverse of pictureProps for the same
 * picture and canvas size; a vertical flip in the base stays a vertical flip.
 */
export function pictureClip(
	props: Props,
	base: { readonly clip: unknown; readonly crop: unknown },
	i: Dims,
): PictureWrite {
	const b = clipOf(base.clip);
	const n = (k: string, d: number) => num(props[k], d);
	const rotation = n("rotation", 0);
	const flip = props.flip_x === true;
	const v = b.v;
	const h = flip !== v;
	const crop: CropEdges = {
		left: n("crop_left", 0),
		top: n("crop_top", 0),
		right: n("crop_right", 0),
		bottom: n("crop_bottom", 0),
	};
	const px = n("x", 0);
	const py = n("y", 0);
	const psx = n("scale_x", 1);
	const psy = n("scale_y", 1);
	let tx = px;
	let ty = py === 0 ? 0 : -py;
	let sx = psx;
	let sy = psy;
	if (hasCrop(crop)) {
		const o = cropOffset(crop, i, psx, psy, rotation, flip);
		tx = px + (2 * o.dx) / i.canvasWidth;
		ty = -(py + (2 * o.dy) / i.canvasHeight);
		const k = cropFactor(crop, i);
		sx = psx / k;
		sy = psy / k;
	}
	const baseClip = asObj(base.clip) ?? {};
	const clip: Obj = {
		...baseClip,
		scale: {
			...(asObj(baseClip.scale) ?? {}),
			x: keep(sx, b.sx),
			y: keep(sy, b.sy),
		},
		rotation: keep(rotation - (v ? 180 : 0), b.rotation),
		transform: {
			...(asObj(baseClip.transform) ?? {}),
			x: keep(tx, b.tx),
			y: keep(ty, b.ty),
		},
		flip: { ...(asObj(baseClip.flip) ?? {}), vertical: v, horizontal: h },
		alpha: keep(n("opacity", 1), b.alpha),
	};
	const baseEdges = cropEdgesOf(base.crop);
	const same =
		typeof baseEdges !== "string" &&
		(["left", "top", "right", "bottom"] as const).every((k) =>
			close(crop[k], baseEdges[k]),
		);
	return {
		clip,
		crop: same
			? undefined
			: {
					...(asObj(base.crop) ?? {}),
					upper_left_x: crop.left,
					upper_left_y: crop.top,
					upper_right_x: 1 - crop.right,
					upper_right_y: crop.top,
					lower_left_x: crop.left,
					lower_left_y: 1 - crop.bottom,
					lower_right_x: 1 - crop.right,
					lower_right_y: 1 - crop.bottom,
				},
	};
}

/**
 * Core backdrop props -> the `canvases` entry built on the base one, or why it cannot be written (an image fill
 * needs an image entry the writer does not make yet).
 */
export function fillEntry(props: Props, base: Obj): Obj | string {
	const kind = props.backdrop;
	if (kind === undefined) {
		// none: CapCut's black colour fill
		const now = backdropOf(base).props;
		return Object.keys(now).length === 0
			? base
			: { ...base, type: "canvas_color", color: "", blur: 0 };
	}
	if (kind === "color") {
		const c =
			typeof props.backdrop_color === "string"
				? props.backdrop_color.toUpperCase()
				: "#000000";
		const baseHex = hexOf(base.color);
		return {
			...base,
			type: "canvas_color",
			color:
				baseHex === c && base.type === "canvas_color"
					? (base.color as Json)
					: `${c}FF`,
		};
	}
	if (kind === "blur") {
		const bl = num(props.backdrop_blur, 0.5);
		return {
			...base,
			type: "canvas_blur",
			blur: base.type === "canvas_blur" ? keep(bl, num(base.blur, 0)) : bl,
		};
	}
	return "an image background fill cannot be written yet";
}
