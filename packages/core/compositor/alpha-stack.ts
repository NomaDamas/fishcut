// Alpha through WebCodecs (#1347). Chromium's VideoDecoder decodes VP9 only as I420 (no alpha: the alpha of a WebM sits
// in a BlockAdditional that EncodedVideoChunk cannot carry), so a video with alpha is derived as ONE H.264 stream of
// double height: the top half is the picture premultiplied by its alpha (over black), the bottom half is the alpha as
// gray. `stackedAlpha` turns a decoded frame of such a stream back into a picture with straight alpha.
// Alpha a (0..255) is stored as limited-range luma, so the decoder's own YUV->RGB turns it back into R = G = B = a
// (exact for an 8-bit source; a 10-bit alpha of 1023 comes back as 254, 0.4% of the picture shows through).

/** The response header a derived stacked copy is served with (the preview reads it to know the layout). */
export const ALPHA_LAYOUT_HEADER = "x-fishcut-alpha-layout";
export const ALPHA_LAYOUT_STACKED = "stacked";

interface Ctx2d {
	drawImage(
		image: never,
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		dx: number,
		dy: number,
		dw: number,
		dh: number,
	): void;
	getImageData(
		x: number,
		y: number,
		w: number,
		h: number,
	): { data: Uint8ClampedArray };
	createImageData?(w: number, h: number): { data: Uint8ClampedArray };
	putImageData(data: never, x: number, y: number): void;
	clearRect(x: number, y: number, w: number, h: number): void;
}

export interface AlphaCanvas {
	width: number;
	height: number;
	getContext(kind: "2d", options?: { willReadFrequently: boolean }): unknown;
}

/** What the combine needs of a decoded frame. */
export interface StackedFrame {
	readonly displayWidth: number;
	readonly displayHeight: number;
}

interface CopyableStackedFrame extends StackedFrame {
	readonly visibleRect?: {
		x: number;
		y: number;
		width: number;
		height: number;
	} | null;
	readonly rotation?: number;
	readonly flip?: boolean;
	clone?(): CopyableStackedFrame;
	close?(): void;
	copyTo?(
		destination: Uint8ClampedArray,
		options: {
			format: "RGBA";
			colorSpace: "srgb";
			layout: { offset: number; stride: number }[];
		},
	): Promise<{ offset: number; stride: number }[]>;
}

function combine(c: Uint8ClampedArray, a: Uint8ClampedArray): void {
	for (let i = 0; i < c.length; i += 4) {
		const v = a[i] as number;
		if (v === 0) {
			c[i] = 0;
			c[i + 1] = 0;
			c[i + 2] = 0;
			c[i + 3] = 0;
			continue;
		}
		if (v < 255) {
			const k = 255 / v;
			c[i] = Math.min(255, Math.round((c[i] as number) * k));
			c[i + 1] = Math.min(255, Math.round((c[i + 1] as number) * k));
			c[i + 2] = Math.min(255, Math.round((c[i + 2] as number) * k));
		}
		c[i + 3] = v;
	}
}

/**
 * Synchronous canvas implementation retained for callers without VideoFrame.copyTo and for unsupported geometry.
 */
export function stackedAlpha<Canvas extends AlphaCanvas>(
	frame: StackedFrame,
	make: (width: number, height: number) => Canvas,
): Canvas {
	const w = frame.displayWidth;
	const h = Math.floor(frame.displayHeight / 2);
	const canvas = make(w, h);
	const ctx = canvas.getContext("2d", { willReadFrequently: true }) as Ctx2d;
	ctx.drawImage(frame as never, 0, 0, w, h, 0, 0, w, h);
	const color = ctx.getImageData(0, 0, w, h);
	ctx.clearRect(0, 0, w, h);
	ctx.drawImage(frame as never, 0, h, w, h, 0, 0, w, h);
	const alpha = ctx.getImageData(0, 0, w, h);
	combine(color.data, alpha.data);
	ctx.clearRect(0, 0, w, h);
	ctx.putImageData(color as never, 0, 0);
	return canvas;
}

/**
 * Async WebCodecs fast path. It reads a full, unrotated RGBA stack once. Unsupported geometry/layout uses the
 * synchronous canvas implementation. Copying a clone keeps the source frame alive for this operation; errors from
 * a closed/cancelled source still reject instead of silently retrying via canvas.
 */
export async function stackedAlphaAsync<Canvas extends AlphaCanvas>(
	frame: StackedFrame,
	make: (width: number, height: number) => Canvas,
): Promise<Canvas> {
	const f = frame as CopyableStackedFrame;
	const w = f.displayWidth;
	const fullHeight = f.displayHeight;
	const h = fullHeight / 2;
	if (
		!f.clone ||
		!f.copyTo ||
		!Number.isSafeInteger(w) ||
		!Number.isSafeInteger(fullHeight) ||
		w <= 0 ||
		fullHeight <= 0 ||
		fullHeight % 2 !== 0 ||
		(f.rotation ?? 0) !== 0 ||
		f.flip === true ||
		!f.visibleRect ||
		f.visibleRect.width !== w ||
		f.visibleRect.height !== fullHeight
	)
		return stackedAlpha(frame, make);

	const canvas = make(w, h);
	const ctx = canvas.getContext("2d", { willReadFrequently: true }) as Ctx2d;
	if (!ctx.createImageData) return stackedAlpha(frame, make);
	// ImageData can be larger than its destination canvas; putImageData clips the lower alpha half.
	const image = ctx.createImageData(w, fullHeight);
	const pixels = image.data;
	// Clone synchronously, before any await, so an already-closed frame rejects here and copyTo owns a stable frame.
	const copy = f.clone();
	const copyTo = copy.copyTo;
	if (!copyTo) {
		copy.close?.();
		return stackedAlpha(frame, make);
	}
	try {
		let layout: { offset: number; stride: number }[];
		try {
			layout = await copyTo.call(copy, pixels, {
				format: "RGBA",
				colorSpace: "srgb",
				layout: [{ offset: 0, stride: w * 4 }],
			});
		} catch (error) {
			const name = (error as { name?: string })?.name;
			if (name === "NotSupportedError" || name === "TypeError")
				return stackedAlpha(copy, make);
			throw error;
		}
		const plane = layout[0];
		if (
			layout.length !== 1 ||
			!plane ||
			plane.offset !== 0 ||
			plane.stride !== w * 4 ||
			pixels.length !== w * fullHeight * 4
		)
			return stackedAlpha(copy, make);
		const halfLength = w * h * 4;
		combine(pixels.subarray(0, halfLength), pixels.subarray(halfLength));
		ctx.putImageData(image as never, 0, 0);
		return canvas;
	} finally {
		copy.close?.();
	}
}
