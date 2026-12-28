// Canvas adapters shared by drawing and pixel effects. They run against either Chromium or Skia.
import type { DrawOp, Matrix, Rect } from "../planner/plan.ts";

export interface Canvas2DLike<Image> {
	fillStyle: unknown;
	strokeStyle: unknown;
	lineWidth: number;
	lineJoin: string;
	globalAlpha: number;
	/** Canvas2D blend: "source-over" or a 혼합 모드 name. */
	globalCompositeOperation: string;
	/** CSS filter list ("none" when off); 조정 brightness, contrast, saturation and exposure use it. */
	filter: string;
	font: string;
	textBaseline: string;
	shadowColor: string;
	shadowBlur: number;
	shadowOffsetX: number;
	shadowOffsetY: number;
	imageSmoothingEnabled?: boolean;
	imageSmoothingQuality?: string;
	save(): void;
	restore(): void;
	transform(...matrix: Matrix): void;
	fillRect(x: number, y: number, w: number, h: number): void;
	/** Only for a "transparent" plan background (an alpha export). */
	clearRect?(x: number, y: number, w: number, h: number): void;
	fillText(text: string, x: number, y: number): void;
	strokeText(text: string, x: number, y: number): void;
	drawImage(image: Image, dx: number, dy: number, dw: number, dh: number): void;
	drawImage(
		image: Image,
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		dx: number,
		dy: number,
		dw: number,
		dh: number,
	): void;
	/** Paths: rounded boxes (a context without them draws square corners) and 화면 자르기 (a picture op with `clip`
	 *  draws inside that rectangle; a recorder without them draws the whole picture). Every real Canvas2D has them. */
	beginPath?(): void;
	roundRect?(x: number, y: number, w: number, h: number, radius: number): void;
	fill?(): void;
	rect?(x: number, y: number, w: number, h: number): void;
	clip?(): void;
	/** Only for an adjustment layer (it works on the pixels drawn so far). Every real Canvas2D has them. */
	getImageData?(x: number, y: number, w: number, h: number): PixelData;
	putImageData?(data: PixelData, x: number, y: number): void;
}

/** Returns the decoded picture for a source at a frame, ready to draw. Missing frames are a backend bug. */
export type FrameLookup<Image> = (
	source: string,
	frame: number,
	segment: string,
	sourceUs: number,
) => Image;

/** Pixels read back from a canvas (Canvas2D ImageData shape). */
export interface PixelData {
	readonly data: Uint8ClampedArray;
	readonly width: number;
	readonly height: number;
}

/** What a scratch canvas always has besides `Canvas2DLike`. */
export type ScratchContext<Image> = Canvas2DLike<Image> &
	Required<
		Pick<Canvas2DLike<Image>, "clearRect" | "getImageData" | "putImageData">
	> & { setTransform(...matrix: Matrix): void };

/**
 * An off-screen canvas of the frame size for 조정 that need per-pixel work (temperature, tint, highlights,
 * shadows). The op is drawn on it, adjusted, then drawn onto the frame with its blend and opacity.
 */
export interface ScratchCanvas<Image> {
	readonly ctx: ScratchContext<Image>;
	/** The scratch canvas as a picture the frame context can draw. */
	readonly image: Image;
}

/** Empties a scratch and puts the settings an op changes at their defaults, until the caller's `restore()`. */
export function startScratch<Image>(
	s: ScratchContext<Image>,
	w: number,
	h: number,
): void {
	s.save();
	s.setTransform(1, 0, 0, 1, 0, 0);
	s.globalCompositeOperation = "source-over";
	s.globalAlpha = 1;
	s.filter = "none";
	s.clearRect(0, 0, w, h);
}

/** Clips to `rect` under the context's own transform. */
export function clipToRect<Image>(
	ctx: Canvas2DLike<Image>,
	rect: Rect,
	dx: number,
): void {
	if (!ctx.beginPath || !ctx.rect || !ctx.clip) return;
	ctx.beginPath();
	ctx.rect(rect.x + dx, rect.y, rect.w, rect.h);
	ctx.clip();
}

/** A compound can carry clips from several different rotated or scaled coordinate systems. */
export function clipOperation<Image>(
	ctx: Canvas2DLike<Image>,
	op: DrawOp,
	dx: number,
): void {
	if (op.world_clip) clipToWorld(ctx, op.world_clip, op.world_clip_matrix, dx);
	for (const clip of op.inner_clips ?? [])
		clipToWorld(ctx, clip.rect, clip.matrix, dx);
}

/**
 * Clips to a 워터마크's 도형 rectangle (`world_clip`, in the 도형's own frame by `world_clip_matrix`). Only the path is
 * built under that matrix: the inverse is applied before `clip()`, so the context's transform is what it was and the
 * watermark's own matrix is not turned again by the 도형's rotation. A 도형 squashed to nothing clips everything away.
 */
export function clipToWorld<Image>(
	ctx: Canvas2DLike<Image>,
	rect: Rect,
	matrix: Matrix | undefined,
	dx: number,
): void {
	if (!ctx.beginPath || !ctx.rect || !ctx.clip) return;
	if (!matrix) {
		clipToRect(ctx, rect, dx);
		return;
	}
	const [a, b, c, d, e, f] = matrix;
	const det = a * d - b * c;
	if (det === 0) {
		clipToRect(ctx, { x: 0, y: 0, w: 0, h: 0 }, 0);
		return;
	}
	ctx.beginPath();
	ctx.transform(...matrix);
	ctx.rect(rect.x + dx, rect.y, rect.w, rect.h);
	ctx.transform(
		d / det,
		-b / det,
		-c / det,
		a / det,
		(c * f - d * e) / det,
		(b * e - a * f) / det,
	);
	ctx.clip();
}
