// 마스크, 크로마 키, 배경 채우기 and 모션 블러 of a picture segment at an instant (docs/glossary.md, #1169). The kinds
// declare the fields (kinds/picture-look.ts); here they become plan values on the segment's picture op, and a
// 배경 채우기 becomes ops drawn before it, so preview and export (one compositor) draw the same thing.
import {
	type Asset,
	backdropAssetId,
	type Segment,
} from "../document/index.ts";
import {
	BACKDROP_BLUR_MAX,
	CHROMA_DEFAULTS,
	MASK_DEFAULT_SIZE,
	MASK_SHAPES,
	type MaskShape,
	MOTION_BLUR_MAX_FRAMES,
	MOTION_BLUR_SAMPLES,
} from "../kinds/picture-look.ts";
import { propAt } from "./keyframes.ts";
import type {
	DrawOp,
	FillOp,
	ImageOp,
	PictureSample,
	PlannedChroma,
	PlannedMask,
	Rect,
	TextOp,
	VideoOp,
} from "./plan.ts";
import type { VisualContext, VisualKindPlanner } from "./visual.ts";

type PictureOp = VideoOp | ImageOp;

const isPicture = (op: DrawOp | undefined): op is PictureOp =>
	op?.kind === "video" || op?.kind === "image";

/** The letters a text mask shows when it names none (CapCut식 default). */
export const MASK_TEXT_DEFAULT = "텍스트";

/** The segment's mask in the picture box `dst` at local time t; undefined without one. */
export function planMask(
	s: Segment,
	t: number,
	dst: Rect,
	inFrame = false,
): PlannedMask | undefined {
	const shape = s.props.mask;
	if (typeof shape !== "string" || !MASK_SHAPES.includes(shape as MaskShape))
		return undefined;
	const w = Math.max(0, propAt(s, "mask_width", t, MASK_DEFAULT_SIZE)) * dst.w;
	const h = Math.max(0, propAt(s, "mask_height", t, MASK_DEFAULT_SIZE)) * dst.h;
	const feather = Math.min(1, Math.max(0, propAt(s, "mask_feather", t, 0)));
	const round = Math.min(1, Math.max(0, propAt(s, "mask_round", t, 0)));
	const mask: PlannedMask = {
		shape: shape as MaskShape,
		cx: dst.x + ((propAt(s, "mask_x", t, 0) + 1) / 2) * dst.w,
		cy: dst.y + ((propAt(s, "mask_y", t, 0) + 1) / 2) * dst.h,
		w,
		h,
		rotation: propAt(s, "mask_rotation", t, 0),
		feather: feather * 0.5 * Math.min(dst.w, dst.h),
		round: (round * Math.min(w, h)) / 2,
		invert: s.props.mask_invert === true,
		...(inFrame ? { in_frame: true as const } : {}),
	};
	if (shape === "text") {
		mask.text =
			typeof s.props.mask_text === "string" && s.props.mask_text !== ""
				? s.props.mask_text
				: MASK_TEXT_DEFAULT;
		mask.font = `800 ${Math.max(1, Math.round(h))}px Pretendard`;
	}
	return mask;
}

/** `#RRGGBB` to 0..255 channels. */
function rgb(hex: string): [number, number, number] {
	const n = Number.parseInt(hex.slice(1, 7), 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The segment's chroma key at local time t; undefined without one. */
export function planChroma(s: Segment, t: number): PlannedChroma | undefined {
	const color = s.props.chroma_color;
	if (typeof color !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(color))
		return undefined;
	const [r, g, b] = rgb(color);
	return {
		r,
		g,
		b,
		strength: Math.min(
			1,
			Math.max(0, propAt(s, "chroma_strength", t, CHROMA_DEFAULTS.strength)),
		),
		edge: Math.min(
			1,
			Math.max(0, propAt(s, "chroma_edge", t, CHROMA_DEFAULTS.edge)),
		),
	};
}

/** Centred aspect-preserving placement that covers the canvas. */
export function coverRect(W: number, H: number, pw: number, ph: number): Rect {
	const k = Math.max(W / pw, H / ph);
	const w = pw * k;
	const h = ph * k;
	return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

/**
 * The ops a 배경 채우기 puts under the picture op `pic`: a fill of the whole canvas (color), the same picture covering
 * the canvas and blurred (blur), or an image asset covering it (image). Same layer and segment as the picture.
 */
export function backdropOps(
	c: VisualContext,
	pic: PictureOp,
	asset: (id: string) => Asset | undefined,
): DrawOp[] {
	const s = c.segment;
	const kind = s.props.backdrop;
	const { width: W, height: H } = c.doc.canvas;
	const base = { layer: pic.layer, segment_id: s.id, opacity: 1 };
	if (kind === "color") {
		const color =
			typeof s.props.backdrop_color === "string"
				? s.props.backdrop_color
				: "#000000";
		return [{ ...base, kind: "fill", dst: { x: 0, y: 0, w: W, h: H }, color }];
	}
	if (kind === "blur") {
		const level =
			typeof s.props.backdrop_blur === "number" ? s.props.backdrop_blur : 0.5;
		const blur =
			Math.round(level * BACKDROP_BLUR_MAX * Math.min(W, H) * 10) / 10;
		const pw = Number(c.asset.props.width ?? W);
		const ph = Number(c.asset.props.height ?? H);
		const dst = coverRect(W, H, pw, ph);
		const op: PictureOp =
			pic.kind === "video"
				? {
						...base,
						kind: "video",
						source: pic.source,
						source_us: pic.source_us,
						frame: pic.frame,
						dst,
						alpha: false,
					}
				: { ...base, kind: "image", source: pic.source, dst, alpha: false };
		if (blur > 0) {
			op.blur = blur;
			op.backdropBounds = { x: 0, y: 0, w: W, h: H };
		}
		return [op];
	}
	if (kind === "image") {
		const id = backdropAssetId(s.props);
		const m = id === undefined ? undefined : asset(id);
		if (m?.kind !== "image") return [];
		const pw = Number(m.props.width ?? W);
		const ph = Number(m.props.height ?? H);
		return [
			{
				...base,
				kind: "image",
				source: m.id,
				dst: coverRect(W, H, pw, ph),
				alpha: false,
			},
		];
	}
	return [];
}

/**
 * 모션 블러 pictures of the segment around local time t: MOTION_BLUR_SAMPLES instants spread evenly over a shutter of
 * `motion_blur` x MOTION_BLUR_MAX_FRAMES frames centred on t (kept inside the segment), each planned the way the kind
 * plans the segment then. Undefined when the strength is 0.
 */
export function motionSamples(
	c: VisualContext,
	kind: VisualKindPlanner,
): PictureSample[] | undefined {
	const s = c.segment;
	const strength = Math.min(
		1,
		Math.max(0, propAt(s, "motion_blur", c.local, 0)),
	);
	if (strength <= 0) return undefined;
	const frameUs = (1e6 * c.fps.den) / c.fps.num;
	const shutter = strength * MOTION_BLUR_MAX_FRAMES * frameUs;
	const out: PictureSample[] = [];
	for (let i = 0; i < MOTION_BLUR_SAMPLES; i++) {
		const offset = (i / (MOTION_BLUR_SAMPLES - 1) - 0.5) * shutter;
		const local = Math.min(
			s.duration_us - 1,
			Math.max(0, Math.round(c.local + offset)),
		);
		const ops: DrawOp[] = [];
		kind.plan({ ...c, local, time: s.at_us + local }, ops);
		const op = ops.find(isPicture);
		if (!op) continue;
		out.push({
			frame: op.kind === "video" ? op.frame : 0,
			source_us: op.kind === "video" ? op.source_us : 0,
			dst: op.dst,
			...(op.matrix ? { matrix: op.matrix } : {}),
			...(op.clip ? { clip: op.clip } : {}),
		});
	}
	return out.length > 1 ? out : undefined;
}

/**
 * Puts the segment's mask, chroma key and motion blur on its picture op among `ops[from..]` and its 배경 채우기 ops
 * before it. Kinds without a picture op (text, solid) are left as they are.
 */
export function applyPictureLook(
	c: VisualContext,
	kind: VisualKindPlanner,
	ops: DrawOp[],
	from: number,
	asset: (id: string) => Asset | undefined,
): void {
	const at = ops.findIndex((op, i) => i >= from && isPicture(op));
	if (at < 0) {
		// a solid or text has no picture box: its mask sits over the whole frame
		const shape = ops.find(
			(op, i) => i >= from && (op.kind === "fill" || op.kind === "text"),
		) as FillOp | TextOp | undefined;
		if (!shape) return;
		const mask = planMask(
			c.segment,
			c.local,
			{ x: 0, y: 0, w: c.doc.canvas.width, h: c.doc.canvas.height },
			true,
		);
		if (mask) shape.mask = mask;
		return;
	}
	const pic = ops[at] as PictureOp;
	const s = c.segment;
	const mask = planMask(s, c.local, pic.dst);
	if (mask) pic.mask = mask;
	const chroma = planChroma(s, c.local);
	if (chroma) pic.chroma = chroma;
	const samples = motionSamples(c, kind);
	if (samples) pic.samples = samples;
	if (typeof s.props.backdrop === "string") {
		const under = backdropOps(c, pic, asset);
		if (under.length > 0) ops.splice(at, 0, ...under);
	}
}
