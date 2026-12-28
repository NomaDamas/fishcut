// Draws a picture op's 마스크, 크로마 키, 모션 블러 and blur (planner/picture-look.ts, docs/glossary.md, #1169) with
// Canvas2D, for drawPlan (draw.ts). The pictures go onto a scratch canvas of the frame size (모션 블러 blends them
// there in equal parts), the chroma key works on its pixels, the mask cuts it with the shape (blurred for the
// feather), then the scratch goes onto the frame with the op's opacity. Preview and export run this same code.
import type {
	ImageOp,
	Matrix,
	PictureLook,
	PlannedMask,
	Rect,
	VideoOp,
} from "../planner/plan.ts";
import {
	type Canvas2DLike,
	clipOperation,
	clipToRect,
	type FrameLookup,
	type PixelData,
	type ScratchContext,
	startScratch,
} from "./canvas.ts";

/** The Canvas2D calls a look needs beyond those of every scratch: paths and text. */
export interface LookContext<Image> extends ScratchContext<Image> {
	textAlign: string;
	beginPath(): void;
	closePath(): void;
	moveTo(x: number, y: number): void;
	lineTo(x: number, y: number): void;
	bezierCurveTo(
		c1x: number,
		c1y: number,
		c2x: number,
		c2y: number,
		x: number,
		y: number,
	): void;
	arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void;
	ellipse(
		x: number,
		y: number,
		rx: number,
		ry: number,
		rotation: number,
		start: number,
		end: number,
	): void;
	fill(): void;
	measureText(text: string): { width: number };
}

/** An off-screen canvas of the frame size and the picture the frame context draws it as. */
export interface LookScratch<Image> {
	readonly ctx: LookContext<Image>;
	readonly image: Image;
}

export type PictureOp = VideoOp | ImageOp;

/** Whether the op needs the scratch canvas (a blur alone is a filter on the frame context). */
export function needsScratch(op: PictureLook): boolean {
	return !!(op.mask || op.chroma || (op.samples && op.samples.length > 1));
}

/** A new scratch: an OffscreenCanvas (the preview and export pages are both Chromium). `need` is what it is for. */
export function makeScratch(
	w: number,
	h: number,
	need: string,
): LookScratch<unknown> {
	const Offscreen = (
		globalThis as {
			OffscreenCanvas?: new (
				w: number,
				h: number,
			) => { getContext(type: "2d"): unknown };
		}
	).OffscreenCanvas;
	if (!Offscreen)
		throw new Error(`this plan has ${need} and no scratch canvas`);
	const canvas = new Offscreen(w, h);
	return {
		ctx: canvas.getContext("2d") as LookContext<unknown>,
		image: canvas,
	};
}

/** Makes a scratch once per frame size and keeps it for the next frames. */
export function scratchPerSize(
	need: string,
): (w: number, h: number) => LookScratch<unknown> {
	const kept = new Map<string, LookScratch<unknown>>();
	return (w, h) => {
		const key = `${w}x${h}`;
		const scratch = kept.get(key) ?? makeScratch(w, h, need);
		kept.set(key, scratch);
		return scratch;
	};
}

/** Puts a finished scratch onto the frame at the op's opacity and 혼합, inside its clips. */
export function placeScratch<Image>(
	ctx: Canvas2DLike<Image>,
	op: PictureOp,
	image: Image,
	frameSize: { width: number; height: number },
	dx: number,
): void {
	ctx.save();
	ctx.globalAlpha = op.opacity;
	if (op.blend) ctx.globalCompositeOperation = op.blend;
	clipOperation(ctx, op, dx);
	ctx.drawImage(image, 0, 0, frameSize.width, frameSize.height);
	ctx.restore();
}

/** Whole-pixel box of `r` through an optional matrix and a shift, clipped to the frame. */
export function lookBoxOf(
	r: Rect,
	m: Matrix | undefined,
	dx: number,
	w: number,
	h: number,
): Rect | undefined {
	const xs: number[] = [];
	const ys: number[] = [];
	for (const [x, y] of [
		[r.x + dx, r.y],
		[r.x + dx + r.w, r.y],
		[r.x + dx, r.y + r.h],
		[r.x + dx + r.w, r.y + r.h],
	] as const) {
		xs.push(m ? m[0] * x + m[2] * y + m[4] : x);
		ys.push(m ? m[1] * x + m[3] * y + m[5] : y);
	}
	const x0 = Math.max(0, Math.floor(Math.min(...xs)));
	const y0 = Math.max(0, Math.floor(Math.min(...ys)));
	const x1 = Math.min(w, Math.ceil(Math.max(...xs)));
	const y1 = Math.min(h, Math.ceil(Math.max(...ys)));
	return x1 > x0 && y1 > y0
		? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
		: undefined;
}

/** Cb and Cr (BT.601, -127.5..127.5) of an RGB colour. */
function chromaOf(r: number, g: number, b: number): [number, number] {
	return [
		-0.168736 * r - 0.331264 * g + 0.5 * b,
		0.5 * r - 0.418688 * g - 0.081312 * b,
	];
}

/**
 * 크로마 키 in place on 8-bit RGBA: a pixel's distance to the key colour in the Cb/Cr plane (0..1 of the widest)
 * below `strength x 0.6` goes transparent, above it plus the edge width stays, smooth between. Kept pixels near the
 * edge lose the key colour's spill (their chroma moves away from it by the same weight).
 */
export function chromaKeyPixels(
	px: PixelData,
	key: { r: number; g: number; b: number; strength: number; edge: number },
): void {
	const [kb, kr] = chromaOf(key.r, key.g, key.b);
	const low = key.strength * 0.6;
	const high = low + key.edge * 0.4 + 1e-3;
	const d = px.data;
	for (let i = 0; i < d.length; i += 4) {
		const a = d[i + 3] as number;
		if (a === 0) continue;
		const r = d[i] as number;
		const g = d[i + 1] as number;
		const b = d[i + 2] as number;
		const [cb, cr] = chromaOf(r, g, b);
		const dist = Math.hypot(cb - kb, cr - kr) / 255;
		if (dist >= high) continue;
		let k = 0;
		if (dist > low) {
			const x = (dist - low) / (high - low);
			k = x * x * (3 - 2 * x);
		}
		d[i + 3] = Math.round(a * k);
		if (k > 0) {
			// spill: grey the pixel toward its luminance as far as it is near the key
			const y = 0.299 * r + 0.587 * g + 0.114 * b;
			d[i] = y + (r - y) * k;
			d[i + 1] = y + (g - y) * k;
			d[i + 2] = y + (b - y) * k;
		}
	}
}

/** Builds the mask shape's path on `s`, in the shape's own frame (centre at 0,0, unrotated). */
function shapePath<Image>(
	s: LookContext<Image>,
	m: NonNullable<PictureLook["mask"]>,
	reach: number,
): void {
	const hw = m.w / 2;
	const hh = m.h / 2;
	s.beginPath();
	switch (m.shape) {
		case "split":
			// the side below the line through the centre
			s.moveTo(-reach, 0);
			s.lineTo(reach, 0);
			s.lineTo(reach, reach);
			s.lineTo(-reach, reach);
			break;
		case "band":
			s.moveTo(-reach, -hh);
			s.lineTo(reach, -hh);
			s.lineTo(reach, hh);
			s.lineTo(-reach, hh);
			break;
		case "circle":
			s.ellipse(0, 0, Math.max(0, hw), Math.max(0, hh), 0, 0, Math.PI * 2);
			break;
		case "rectangle": {
			const r = Math.min(m.round, hw, hh);
			s.moveTo(-hw + r, -hh);
			s.arcTo(hw, -hh, hw, hh, r);
			s.arcTo(hw, hh, -hw, hh, r);
			s.arcTo(-hw, hh, -hw, -hh, r);
			s.arcTo(-hw, -hh, hw, -hh, r);
			break;
		}
		case "star":
			for (let i = 0; i < 10; i++) {
				const a = -Math.PI / 2 + (i * Math.PI) / 5;
				const k = i % 2 === 0 ? 1 : 0.4;
				const x = Math.cos(a) * hw * k;
				const y = Math.sin(a) * hh * k;
				if (i === 0) s.moveTo(x, y);
				else s.lineTo(x, y);
			}
			break;
		case "heart": {
			const p = (u: number, v: number): [number, number] => [u * m.w, v * m.h];
			s.moveTo(...p(0, -0.2));
			s.bezierCurveTo(...p(-0.05, -0.45), ...p(-0.5, -0.5), ...p(-0.5, -0.15));
			s.bezierCurveTo(...p(-0.5, 0.15), ...p(-0.1, 0.3), ...p(0, 0.5));
			s.bezierCurveTo(...p(0.1, 0.3), ...p(0.5, 0.15), ...p(0.5, -0.15));
			s.bezierCurveTo(...p(0.5, -0.5), ...p(0.05, -0.45), ...p(0, -0.2));
			break;
		}
		case "text":
			break;
	}
	s.closePath();
}

/** Cuts the scratch with the mask: keeps the inside (or the outside when inverted), the edge blurred by the feather. */
export function applyMask<Image>(
	s: LookContext<Image>,
	op: { readonly mask?: PlannedMask; readonly matrix?: Matrix },
	dx: number,
	W: number,
	H: number,
): void {
	const m = op.mask;
	if (!m) return;
	s.save();
	s.setTransform(1, 0, 0, 1, 0, 0);
	s.globalAlpha = 1;
	s.globalCompositeOperation = m.invert ? "destination-out" : "destination-in";
	s.filter =
		m.feather > 0 ? `blur(${Math.round(m.feather * 10) / 10}px)` : "none";
	s.fillStyle = "#ffffff";
	// a mask over the frame (solid, text) stays where it is when the op's matrix moves or turns the op
	if (op.matrix && !m.in_frame) s.transform(...op.matrix);
	const r = (m.rotation * Math.PI) / 180;
	s.transform(
		Math.cos(r),
		Math.sin(r),
		-Math.sin(r),
		Math.cos(r),
		m.cx + dx,
		m.cy,
	);
	if (m.shape === "text") {
		const text = m.text ?? "";
		s.font = m.font ?? `800 ${Math.round(m.h)}px Pretendard`;
		s.textAlign = "center";
		s.textBaseline = "middle";
		const tw = s.measureText(text).width;
		if (tw > 0) s.transform(m.w / tw, 0, 0, 1, 0, 0);
		s.fillText(text, 0, 0);
	} else {
		shapePath(s, m, 4 * (W + H));
		s.fill();
	}
	s.restore();
}

/**
 * Draws one picture op with its look: the pictures (모션 블러 samples blended equally, or the op itself) onto the
 * scratch, the chroma key on their pixels, the mask, then the scratch onto the frame at the op's opacity.
 */
export function drawPictureLook<Image>(
	ctx: Canvas2DLike<Image>,
	op: PictureOp,
	lookup: FrameLookup<Image>,
	frameSize: { width: number; height: number },
	dx: number,
	ignoreAlpha: boolean,
	scratch: LookScratch<Image>,
	adjust: {
		/** The op's 조정 as a CSS filter (draw.ts adjustFilter). */
		filter?: string | undefined;
		/** The op's per-pixel 조정 (draw.ts adjustPixels), after the chroma key. */
		pixels?: (px: PixelData) => void;
	} = {},
): void {
	const { width: W, height: H } = frameSize;
	const s = scratch.ctx;
	const pictures =
		op.samples && op.samples.length > 1
			? op.samples
			: [
					{
						frame: op.kind === "video" ? op.frame : 0,
						source_us: op.kind === "video" ? op.source_us : 0,
						dst: op.dst,
						...(op.matrix ? { matrix: op.matrix } : {}),
						...(op.clip ? { clip: op.clip } : {}),
					},
				];
	startScratch(s, W, H);
	s.filter =
		[op.blur ? `blur(${op.blur}px)` : undefined, adjust.filter]
			.filter(Boolean)
			.join(" ") || "none";
	let box: Rect | undefined;
	pictures.forEach((p, i) => {
		s.save();
		// equal parts: picture k drawn over the mean of the first k-1 at 1/k is the mean of k
		s.globalAlpha = 1 / (i + 1);
		clipOperation(s, op, dx);
		if (p.matrix) s.transform(...p.matrix);
		if (p.clip) clipToRect(s, p.clip, dx);
		if (op.alpha && ignoreAlpha) {
			s.fillStyle = "#000000";
			s.fillRect(p.dst.x + dx, p.dst.y, p.dst.w, p.dst.h);
		}
		s.drawImage(
			lookup(
				op.source,
				op.kind === "video" ? p.frame : 0,
				op.segment_id,
				op.kind === "video" ? p.source_us : 0,
			),
			p.dst.x + dx,
			p.dst.y,
			p.dst.w,
			p.dst.h,
		);
		s.restore();
		const b = lookBoxOf(p.dst, p.matrix, dx, W, H);
		if (b)
			box = box
				? {
						x: Math.min(box.x, b.x),
						y: Math.min(box.y, b.y),
						w: Math.max(box.x + box.w, b.x + b.w) - Math.min(box.x, b.x),
						h: Math.max(box.y + box.h, b.y + b.h) - Math.min(box.y, b.y),
					}
				: b;
	});
	s.restore();
	if ((op.chroma || adjust.pixels) && box) {
		const px = s.getImageData(box.x, box.y, box.w, box.h);
		if (op.chroma) chromaKeyPixels(px, op.chroma);
		adjust.pixels?.(px);
		s.putImageData(px, box.x, box.y);
	}
	applyMask(s, op, dx, W, H);
	placeScratch(ctx, op, scratch.image, frameSize, dx);
}
