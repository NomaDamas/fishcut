import type { Rect } from "../planner/plan.ts";
import type { Canvas2DLike, ScratchCanvas } from "./canvas.ts";

// Keep enough kernel samples after a two-to-one pixel average. Weak blurs
// and odd-sized canvases use the full grid, where no additional detail is lost.
const MIN_HALVED_RADIUS = 12;
const TILE_SIZE = 1280;

export type BackdropScratch<Image> = (
	width: number,
	height: number,
	role: "downsampled" | "sample" | "padded" | "combined",
) => ScratchCanvas<Image>;

export function drawBackdrop<Image>(
	ctx: Canvas2DLike<Image>,
	picture: Image,
	dst: Rect,
	bounds: Rect,
	blur: number,
	dx: number,
	needsSingleDraw: boolean,
	scratch: BackdropScratch<Image>,
): void {
	const longest = Math.max(bounds.w, bounds.h);
	// At 4K, one more box-filter pass avoids several large blur tiles at
	// maximum strength. The intermediate image is at most half-sized.
	const quarter =
		blur >= 4 * MIN_HALVED_RADIUS &&
		longest > 2 * TILE_SIZE &&
		longest <= 4 * TILE_SIZE &&
		bounds.w % 4 === 0 &&
		bounds.h % 4 === 0;
	const half =
		blur >= 2 * MIN_HALVED_RADIUS && bounds.w % 2 === 0 && bounds.h % 2 === 0;
	const scale = quarter ? 0.25 : half ? 0.5 : 1;
	const width = Math.max(1, Math.round(bounds.w * scale));
	const height = Math.max(1, Math.round(bounds.h * scale));
	const scaleX = width / bounds.w;
	const scaleY = height / bounds.h;
	const x = bounds.x + dx;
	const y = bounds.y;
	const local = {
		x: dst.x - bounds.x,
		y: dst.y - bounds.y,
		w: dst.w,
		h: dst.h,
	};
	const placement = quarter
		? { x: 0, y: 0, w: width, h: height }
		: {
				x: local.x * scaleX,
				y: local.y * scaleY,
				w: local.w * scaleX,
				h: local.h * scaleY,
			};
	const source = quarter
		? downsample(picture, local, bounds, scratch)
		: picture;
	const radius = blur * scale;
	const halo = Math.ceil(4 * radius);
	const tileW = Math.min(width, TILE_SIZE);
	const tileH = Math.min(height, TILE_SIZE);
	const sampleW = Math.min(width, tileW + 2 * halo);
	const sampleH = Math.min(height, tileH + 2 * halo);
	const paddedW = tileW + 2 * halo;
	const paddedH = tileH + 2 * halo;
	const sampled = scratch(sampleW, sampleH, "sample");
	const padded = scratch(paddedW, paddedH, "padded");
	const tiled = tileW !== width || tileH !== height;
	// Compose once before an affine transform or a rescale, so independently
	// upsampled tile edges cannot create seams in the output.
	const combined =
		tiled &&
		(needsSingleDraw ||
			scale !== 1 ||
			!Number.isInteger(x) ||
			!Number.isInteger(y))
			? scratch(width, height, "combined")
			: undefined;
	combined?.ctx.clearRect(0, 0, width, height);

	for (let top = 0; top < height; top += tileH) {
		const h = Math.min(tileH, height - top);
		const rows = sampleAxis(top, h, height, halo);
		for (let left = 0; left < width; left += tileW) {
			const w = Math.min(tileW, width - left);
			const columns = sampleAxis(left, w, width, halo);
			sample(sampled.ctx, source, sampleW, sampleH, {
				...placement,
				x: placement.x - columns.start,
				y: placement.y - rows.start,
			});

			padded.ctx.clearRect(0, 0, paddedW, paddedH);
			padded.ctx.save();
			padded.ctx.imageSmoothingEnabled = false;
			for (const [sx, sw, px, pw] of columns.strips) {
				for (const [sy, sh, py, ph] of rows.strips) {
					padded.ctx.drawImage(sampled.image, sx, sy, sw, sh, px, py, pw, ph);
				}
			}
			padded.ctx.restore();

			sampled.ctx.clearRect(0, 0, sampleW, sampleH);
			sampled.ctx.save();
			sampled.ctx.filter = `blur(${radius}px)`;
			sampled.ctx.drawImage(padded.image, -halo, -halo, paddedW, paddedH);
			sampled.ctx.restore();
			if (!tiled) {
				ctx.drawImage(sampled.image, x, y, bounds.w, bounds.h);
				return;
			}
			if (combined) {
				combined.ctx.drawImage(sampled.image, 0, 0, w, h, left, top, w, h);
			} else {
				ctx.drawImage(sampled.image, 0, 0, w, h, x + left, y + top, w, h);
			}
		}
	}
	if (combined) ctx.drawImage(combined.image, x, y, bounds.w, bounds.h);
}

function sample<Image>(
	ctx: ScratchCanvas<Image>["ctx"],
	picture: Image,
	width: number,
	height: number,
	dst: Rect,
): void {
	ctx.clearRect(0, 0, width, height);
	ctx.save();
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = "low";
	ctx.drawImage(picture, dst.x, dst.y, dst.w, dst.h);
	ctx.restore();
}

function downsample<Image>(
	picture: Image,
	dst: Rect,
	bounds: Rect,
	scratch: BackdropScratch<Image>,
): Image {
	const w = bounds.w / 2;
	const h = bounds.h / 2;
	const buffer = scratch(w, h, "downsampled");
	sample(buffer.ctx, picture, w, h, {
		x: dst.x / 2,
		y: dst.y / 2,
		w: dst.w / 2,
		h: dst.h / 2,
	});
	return buffer.image;
}

/** Sample actual neighbours inside the canvas, replicating pixels only at its outer edge. */
function sampleAxis(
	origin: number,
	size: number,
	length: number,
	halo: number,
) {
	const first = origin - halo;
	const last = origin + size + halo;
	const start = Math.max(first, 0);
	const end = Math.min(last, length);
	const before = start - first;
	const after = last - end;
	const span = end - start;
	const strips: [number, number, number, number][] = [[0, span, before, span]];
	if (before > 0) strips.push([0, 1, 0, before]);
	if (after > 0) strips.push([span - 1, 1, before + span, after]);
	return { start, strips };
}
