// Executes a planner frame plan on any Canvas2D-shaped context. Chromium's CanvasRenderingContext2D /
// OffscreenCanvasRenderingContext2D (the picked compositor, F1) and Skia through @napi-rs/canvas both expose
// this API. Preview and export call this one function with the same plan; they differ only in the canvas they
// draw on and where the pixels go. No layout, timing or animation here: every value comes from the plan.
// No DOM types: core must build without lib.dom.
import type {
	Adjust,
	AdjustLayerOp,
	DrawOp,
	FillOp,
	FramePlan,
	TextOp,
	TextShadow,
} from "../planner/plan.ts";
import { type BackdropScratch, drawBackdrop } from "./backdrop.ts";
import {
	type Canvas2DLike,
	clipOperation,
	clipToRect,
	type FrameLookup,
	type PixelData,
	type ScratchCanvas,
	startScratch,
} from "./canvas.ts";
import { applyCurves } from "./curves.ts";
import { applyHsl } from "./hsl.ts";
import { applyLut, type Lut3D } from "./lut.ts";
import {
	applyMask,
	drawPictureLook,
	type LookScratch,
	lookBoxOf,
	makeScratch,
	needsScratch,
	type PictureOp,
	placeScratch,
	scratchPerSize,
} from "./picture-look.ts";
import { removeFullyCoveredClips } from "./prerender.ts";
import { applyWheels } from "./wheels.ts";

export {
	type Canvas2DLike,
	clipOperation,
	clipToWorld,
	type FrameLookup,
	type PixelData,
	type ScratchCanvas,
} from "./canvas.ts";

/** Exact decode request identity. A timeline frame number is not a source timestamp. */
export function pictureKey(
	source: string,
	segment: string,
	sourceUs: number,
): string {
	return JSON.stringify([source, segment, sourceUs]);
}
export interface PictureRequest {
	source: string;
	frame: number;
	segment: string;
	sourceUs: number;
}

const isPicture = (op: DrawOp): op is PictureOp =>
	op.kind === "video" || op.kind === "image";

/** Every picture the plan shows, in draw order: an op's own, then its 모션 블러 samples (other times of the same asset). */
function shownPictures(plan: FramePlan): PictureRequest[] {
	const effective = removeFullyCoveredClips(plan).plan;
	return effective.ops.filter(isPicture).flatMap((op) =>
		(op.kind === "video"
			? [op, ...(op.samples ?? [])]
			: [{ frame: 0, source_us: 0 }]
		).map((x) => ({
			source: op.source,
			frame: x.frame,
			segment: op.segment_id,
			sourceUs: x.source_us,
		})),
	);
}

/** The first of the pictures with the same key. */
function firstOfEach(
	pictures: readonly PictureRequest[],
	keyOf: (p: PictureRequest) => string,
): PictureRequest[] {
	const seen = new Set<string>();
	return pictures.filter((p) => {
		const key = keyOf(p);
		return !seen.has(key) && seen.add(key);
	});
}

export function pictureRequests(plan: FramePlan): PictureRequest[] {
	return firstOfEach(shownPictures(plan), (p) =>
		pictureKey(p.source, p.segment, p.sourceUs),
	);
}

export interface DrawOptions {
	/** Breaks the render on purpose for tolerance controls: shifts every op by this many px. */
	shiftX?: number;
	/** Breaks the render on purpose: alpha sources are drawn over black, as if their alpha were dropped. */
	ignoreAlpha?: boolean;
	/**
	 * Scratch canvas factory for a mask, chroma key or motion blur (picture-look.ts). Default: an OffscreenCanvas
	 * (the preview page and the export page are both Chromium); without one, a plan that needs it throws.
	 */
	lookScratch?: (width: number, height: number) => LookScratch<unknown>;
	/**
	 * Scratch canvas factory for per-pixel 조정. Default: an OffscreenCanvas when the runtime has one (the preview
	 * page and the export page are both Chromium); without either, a plan that needs one throws.
	 */
	scratch?: (width: number, height: number) => ScratchCanvas<unknown>;
	/** Blur backdrop buffers, with independent storage for each role. Defaults to OffscreenCanvas. */
	backdropScratch?: BackdropScratch<unknown>;
	/**
	 * The colour lookup tables the plan names (`lutPaths(plan)`), read by the host from the user's local CapCut files
	 * before the frame is drawn. A path it cannot give leaves the op unfiltered; without this function a plan that
	 * names a table throws.
	 */
	luts?: (path: string) => Lut3D | undefined;
}

/** The lookup table paths the ops of a plan name, each once. */
export function lutPaths(plan: FramePlan): string[] {
	const paths = new Set<string>();
	for (const op of plan.ops)
		if ((isPicture(op) || op.kind === "adjust-layer") && op.adjust?.lut)
			paths.add(op.adjust.lut.path);
	return [...paths];
}

/** The CSS filter of an op's 조정 (brightness x exposure, contrast, saturation, a 속도 효과's blur and hue), or undefined. */
export function adjustFilter(a: Adjust | undefined): string | undefined {
	if (!a) return undefined;
	const parts: string[] = [];
	const bright = (1 + (a.brightness ?? 0)) * 2 ** (a.exposure ?? 0);
	if (bright !== 1) parts.push(`brightness(${round4(bright)})`);
	if (a.contrast) parts.push(`contrast(${round4(1 + a.contrast)})`);
	if (a.saturation) parts.push(`saturate(${round4(1 + a.saturation)})`);
	if (a.hue) parts.push(`hue-rotate(${round4(a.hue)}deg)`);
	if (a.blur) parts.push(`blur(${round4(a.blur)}px)`);
	return parts.length > 0 ? parts.join(" ") : undefined;
}

function round4(n: number): number {
	return Math.round(n * 10_000) / 10_000;
}

/** The 조정 the CSS filter list has no word for: they are done per pixel on a scratch canvas. */
const PIXEL_PROPS = [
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

/** Whether an op's 조정 needs per-pixel work. */
export function needsPixels(a: Adjust | undefined): boolean {
	return (
		!!a &&
		(!!a.lut ||
			!!a.hsl ||
			!!a.curves ||
			!!a.wheels ||
			PIXEL_PROPS.some((p) => !!a[p]))
	);
}

/**
 * Sharpen (fine unsharp mask, box radius 1) and clarity (wide unsharp mask on the mid-tones, box radius about a sixtieth
 * of the short side), per colour channel, in place on 8-bit RGBA. Each blur is two passes of a running sum, rounded to
 * 32-bit float between passes. The two blurs share their passes, the vertical pass walks row by row with one running
 * sum per column (the additions come in the same order as walking column by column) and the result is written
 * straight into the pixels, so the numbers equal the earlier one-blur-at-a-time version while reading and writing the
 * frame far less (#1305: a full-canvas 1080x1920 frame took about 50 ms here).
 */
function detail(
	d: Uint8ClampedArray,
	w: number,
	h: number,
	sharpen: number,
	clarity: number,
): void {
	const n = w * h;
	const rf = 1;
	const rw = Math.max(2, Math.round(Math.min(w, h) / 60));
	const nf = 2 * rf + 1;
	const nw = 2 * rw + 1;
	const plane = new Float32Array(n);
	const tmpF = new Float32Array(sharpen ? n : 0);
	const tmpW = new Float32Array(clarity ? n : 0);
	const accF = new Float64Array(sharpen ? w : 0);
	const accW = new Float64Array(clarity ? w : 0);
	const clampX = (x: number) => Math.min(w - 1, Math.max(0, x));
	for (let c = 0; c < 3; c++) {
		for (let j = 0; j < n; j++) plane[j] = d[j * 4 + c] as number;
		// horizontal passes
		for (let y = 0; y < h; y++) {
			const row = y * w;
			if (sharpen) {
				let sum = 0;
				for (let x = -rf; x <= rf; x++) sum += plane[row + clampX(x)] as number;
				for (let x = 0; x < w; x++) {
					tmpF[row + x] = sum / nf;
					sum +=
						(plane[row + clampX(x + rf + 1)] as number) -
						(plane[row + clampX(x - rf)] as number);
				}
			}
			if (clarity) {
				let sum = 0;
				for (let x = -rw; x <= rw; x++) sum += plane[row + clampX(x)] as number;
				for (let x = 0; x < w; x++) {
					tmpW[row + x] = sum / nw;
					sum +=
						(plane[row + clampX(x + rw + 1)] as number) -
						(plane[row + clampX(x - rw)] as number);
				}
			}
		}
		// vertical passes: the first running sums, then one row at a time
		for (let x = 0; x < w; x++) {
			if (sharpen) {
				let sum = 0;
				for (let y = -rf; y <= rf; y++)
					sum += tmpF[Math.min(h - 1, Math.max(0, y)) * w + x] as number;
				accF[x] = sum;
			}
			if (clarity) {
				let sum = 0;
				for (let y = -rw; y <= rw; y++)
					sum += tmpW[Math.min(h - 1, Math.max(0, y)) * w + x] as number;
				accW[x] = sum;
			}
		}
		for (let y = 0; y < h; y++) {
			const row = y * w;
			const addF = Math.min(h - 1, y + rf + 1) * w;
			const subF = Math.max(0, y - rf) * w;
			const addW = Math.min(h - 1, y + rw + 1) * w;
			const subW = Math.max(0, y - rw) * w;
			for (let x = 0; x < w; x++) {
				const v = plane[row + x] as number;
				let out = v;
				if (sharpen) {
					const sum = accF[x] as number;
					const fine = Math.fround(sum / nf);
					accF[x] =
						sum + ((tmpF[addF + x] as number) - (tmpF[subF + x] as number));
					out += 1.5 * sharpen * (v - fine);
				}
				if (clarity) {
					const sum = accW[x] as number;
					const wide = Math.fround(sum / nw);
					accW[x] =
						sum + ((tmpW[addW + x] as number) - (tmpW[subW + x] as number));
					const m = v / 255;
					out += 0.8 * clarity * 4 * m * (1 - m) * (v - wide);
				}
				d[(row + x) * 4 + c] = out;
			}
		}
	}
}

/** A small fixed hash to noise in -1..1, so the grain of a frame is the same wherever it is drawn. */
function noise(i: number, seed: number): number {
	let x = (i * 374761393 + seed * 668265263) | 0;
	x = Math.imul(x ^ (x >>> 13), 1274126177);
	x ^= x >>> 16;
	return (x & 0xffff) / 0x8000 - 1;
}

/**
 * The per-pixel 조정, in place on 8-bit RGBA: temperature (warm adds red, takes blue), tint (magenta takes green),
 * shadows and highlights (lift or lower by luminance weight), whites and blacks (levels), fade (lifted blacks,
 * softer contrast), sharpen (fine unsharp mask) and clarity (wide unsharp mask on the mid-tones), vignette (edges
 * by distance from the middle of the box) and grain (seeded noise).
 */
export function adjustPixels(
	px: PixelData,
	a: Adjust,
	luts?: (path: string) => Lut3D | undefined,
): void {
	// the colour lookup first (CapCut's filter sits under the adjustments; golden check pending)
	if (a.lut) {
		if (!luts)
			throw new Error(
				"this plan has a colour lookup (필터, LUT) and no luts function to find its table",
			);
		const table = luts(a.lut.path);
		if (table) applyLut(px, table, a.lut.intensity);
	}
	// HSL of one colour band (hsl.ts)
	if (a.hsl) applyHsl(px, a.hsl);
	// curves, then the primary and log wheels (curves.ts, wheels.ts; their place among the steps is a hypothesis)
	if (a.curves) applyCurves(px, a.curves);
	if (a.wheels) applyWheels(px, a.wheels);
	const t = a.temperature ?? 0;
	const u = a.tint ?? 0;
	const hi = a.highlights ?? 0;
	const sh = a.shadows ?? 0;
	const wh = a.whites ?? 0;
	const bl = a.blacks ?? 0;
	const fade = a.fade ?? 0;
	const vig = a.vignette ?? 0;
	const grain = a.grain ?? 0;
	const kr = 1 + 0.2 * t;
	const kb = 1 - 0.2 * t;
	const kg = 1 - 0.2 * u;
	// levels: blacks moves the black point (positive lifts), whites the white point (positive brightens)
	const lo = -0.15 * bl * 255;
	const span = (255 + 0.25 * wh * 255 - lo) / 255;
	const d = px.data;
	const { width: w, height: h } = px;
	// with temperature, tint, tone, levels and fade all at 0 this loop writes back what it read: skip it (#1305)
	const tonal = !!(t || u || hi || sh || wh || bl || fade);
	for (let i = 0; tonal && i < d.length; i += 4) {
		if (d[i + 3] === 0) continue;
		let r = (d[i] as number) * kr;
		let g = (d[i + 1] as number) * kg;
		let b = (d[i + 2] as number) * kb;
		if (hi || sh) {
			const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
			const lift = 127.5 * (sh * (1 - l) * (1 - l) + hi * l * l);
			r += lift;
			g += lift;
			b += lift;
		}
		if (wh || bl) {
			r = lo + r * span;
			g = lo + g * span;
			b = lo + b * span;
		}
		if (fade) {
			const k = 1 - 0.3 * fade;
			const add = 0.3 * fade * 110;
			r = r * k + add;
			g = g * k + add;
			b = b * k + add;
		}
		d[i] = r;
		d[i + 1] = g;
		d[i + 2] = b;
	}
	const sharpen = a.sharpen ?? 0;
	const clarity = a.clarity ?? 0;
	if (sharpen || clarity) detail(d, w, h, sharpen, clarity);
	if (vig || grain) {
		const cx = (w - 1) / 2;
		const cy = (h - 1) / 2;
		const rr = cx * cx + cy * cy || 1;
		const seed = a.seed ?? 0;
		for (let y = 0; y < h; y++)
			for (let x = 0; x < w; x++) {
				const i = (y * w + x) * 4;
				if (d[i + 3] === 0) continue;
				let k = 1;
				if (vig) {
					const q = ((x - cx) ** 2 + (y - cy) ** 2) / rr;
					k = 1 - 0.8 * vig * q * q;
				}
				const n = grain ? 40 * grain * noise(y * w + x, seed) : 0;
				d[i] = (d[i] as number) * k + n;
				d[i + 1] = (d[i + 1] as number) * k + n;
				d[i + 2] = (d[i + 2] as number) * k + n;
			}
	}
}

const PIXEL_WORK = "per-pixel adjustments or a blur backdrop";
const defaultScratch = scratchPerSize(PIXEL_WORK);
const defaultLookScratch = scratchPerSize("a mask, chroma key or motion blur");
const backdropScratches = new Map<
	Parameters<BackdropScratch<unknown>>[2],
	{ w: number; h: number; canvas: ScratchCanvas<unknown> }
>();

const backdropScratch: BackdropScratch<unknown> = (w, h, role) => {
	const hit = backdropScratches.get(role);
	if (hit?.w === w && hit.h === h) return hit.canvas;
	const canvas = makeScratch(w, h, PIXEL_WORK);
	backdropScratches.set(role, { w, h, canvas });
	return canvas;
};

/** A picture op with per-pixel 조정: drawn on the scratch, adjusted there, then drawn with its blend and opacity. */
function drawThroughScratch<Image>(
	ctx: Canvas2DLike<Image>,
	plan: FramePlan,
	op: PictureOp,
	lookup: FrameLookup<Image>,
	dx: number,
	ignoreAlpha: boolean,
	scratch: ScratchCanvas<Image>,
	luts?: DrawOptions["luts"],
): void {
	const { width: W, height: H } = plan;
	const box = lookBoxOf(op.dst, op.matrix, dx, W, H);
	if (!box) return;
	const s = scratch.ctx;
	startScratch(s, W, H);
	s.filter = adjustFilter(op.adjust) ?? "none";
	clipOperation(s, op, dx);
	if (op.matrix) s.transform(...op.matrix);
	if (op.clip) clipToRect(s, op.clip, dx);
	drawOp(s, { ...op, opacity: 1 }, lookup, dx, ignoreAlpha);
	s.restore();
	const px = s.getImageData(box.x, box.y, box.w, box.h);
	adjustPixels(px, op.adjust as Adjust, luts);
	s.putImageData(px, box.x, box.y);
	placeScratch(ctx, op, scratch.image, plan, dx);
}

/**
 * An adjustment layer: the frame drawn so far goes through the op's 조정 and colour lookup, and what shows is
 * `opacity` of the result over the frame as it was. The frame is read back, drawn on the scratch canvas, put back
 * through the CSS filter of the 조정, then given its per-pixel part.
 */
function drawAdjustLayer<Image>(
	ctx: Canvas2DLike<Image>,
	plan: FramePlan,
	op: AdjustLayerOp,
	dx: number,
	scratch: ScratchCanvas<Image>,
	luts?: DrawOptions["luts"],
): void {
	if (!ctx.getImageData || !ctx.putImageData)
		throw new Error(
			"an adjustment layer needs a frame canvas that can read its pixels (getImageData)",
		);
	const { width: W, height: H } = plan;
	const adjust = op.adjust as Adjust;
	const s = scratch.ctx;
	const drawScratch = (composite: string, alpha: number, filter = "none") => {
		ctx.save();
		ctx.globalCompositeOperation = composite;
		ctx.globalAlpha = alpha;
		ctx.filter = filter;
		clipOperation(ctx, op, dx);
		ctx.drawImage(scratch.image, 0, 0, W, H);
		ctx.restore();
	};
	const original = ctx.getImageData(0, 0, W, H);
	s.putImageData(original, 0, 0);
	drawScratch("copy", 1, adjustFilter(adjust));
	if (needsPixels(adjust)) {
		const px = ctx.getImageData(0, 0, W, H);
		adjustPixels(px, adjust, luts);
		if (op.world_clip) {
			// putImageData ignores clipping. Composite the adjusted scratch through the clip instead.
			s.putImageData(px, 0, 0);
			drawScratch("copy", 1);
			if (op.opacity < 1) s.putImageData(original, 0, 0);
		} else ctx.putImageData(px, 0, 0);
	}
	// the frame as it was, over the adjusted one: result = was * (1 - k) + adjusted * k
	if (op.opacity < 1) drawScratch("source-over", 1 - Math.max(0, op.opacity));
}

function pictureFor<Image>(op: PictureOp, lookup: FrameLookup<Image>): Image {
	return lookup(
		op.source,
		op.kind === "video" ? op.frame : 0,
		op.segment_id,
		op.kind === "video" ? op.source_us : 0,
	);
}

/**
 * A solid or text with a mask: the shape is drawn at full opacity on the scratch under its matrix and clip, the mask
 * cuts the scratch, and the scratch goes onto the frame at the op's opacity and 혼합 (like a picture's look).
 */
function drawMaskedShape<Image>(
	ctx: Canvas2DLike<Image>,
	op: FillOp | TextOp,
	lookup: FrameLookup<Image>,
	frameSize: { width: number; height: number },
	dx: number,
	scratch: LookScratch<Image>,
): void {
	const { width: W, height: H } = frameSize;
	const s = scratch.ctx;
	startScratch(s, W, H);
	s.textBaseline = "alphabetic";
	clipOperation(s, op, dx);
	if (op.matrix) s.transform(...op.matrix);
	drawOp(s, { ...op, opacity: 1 } as DrawOp, lookup, dx, false);
	s.restore();
	applyMask(s, op, dx, W, H);
	ctx.save();
	ctx.globalAlpha = op.opacity;
	if (op.blend) ctx.globalCompositeOperation = op.blend;
	ctx.drawImage(scratch.image, 0, 0, W, H);
	ctx.restore();
}

function drawOp<Image>(
	ctx: Canvas2DLike<Image>,
	op: DrawOp,
	lookup: FrameLookup<Image>,
	dx: number,
	ignoreAlpha: boolean,
): void {
	switch (op.kind) {
		case "fill":
			ctx.globalAlpha = op.opacity;
			ctx.fillStyle = op.color;
			if (op.radius && ctx.beginPath && ctx.roundRect && ctx.fill) {
				const r = Math.min(op.radius, op.dst.w / 2, op.dst.h / 2);
				ctx.beginPath();
				ctx.roundRect(op.dst.x + dx, op.dst.y, op.dst.w, op.dst.h, r);
				ctx.fill();
			} else ctx.fillRect(op.dst.x + dx, op.dst.y, op.dst.w, op.dst.h);
			break;
		case "video":
		case "image":
			ctx.globalAlpha = op.opacity;
			if (op.alpha && ignoreAlpha) {
				ctx.fillStyle = "#000000";
				ctx.fillRect(op.dst.x + dx, op.dst.y, op.dst.w, op.dst.h);
			}
			ctx.drawImage(
				pictureFor(op, lookup),
				op.dst.x + dx,
				op.dst.y,
				op.dst.w,
				op.dst.h,
			);
			break;
		case "adjust-layer":
			break;
		case "text":
			drawText(ctx, op, dx);
			break;
	}
}

/** Puts a shadow on what is drawn next; `undefined` takes it off. */
function setShadow<Image>(
	ctx: Canvas2DLike<Image>,
	shadow: TextShadow | undefined,
): void {
	ctx.shadowColor = shadow ? shadow.color : "transparent";
	ctx.shadowBlur = shadow ? shadow.blur : 0;
	ctx.shadowOffsetX = shadow ? shadow.dx : 0;
	ctx.shadowOffsetY = shadow ? shadow.dy : 0;
}

/**
 * Glow, then outline, then fill. The glow is a blurred copy of the bottom pass in its own colour (covered by
 * the passes after it); the shadow rides on the bottom pass (the outline when there is one), so a glyph casts
 * one shadow, not one per pass.
 */
function drawText<Image>(
	ctx: Canvas2DLike<Image>,
	op: TextOp,
	dx: number,
): void {
	ctx.font = op.font;
	const stroke = op.stroke;
	const pass = (
		shadow: TextShadow | undefined,
		draw: (g: (typeof op.glyphs)[number]) => void,
	) => {
		if (shadow) setShadow(ctx, shadow);
		for (const g of op.glyphs) {
			ctx.globalAlpha = op.opacity * g.opacity;
			draw(g);
		}
		if (shadow) setShadow(ctx, undefined);
	};
	const outline = (color: string, shadow: TextShadow | undefined) => {
		if (!stroke) return;
		ctx.strokeStyle = color;
		ctx.lineWidth = stroke.width;
		ctx.lineJoin = "round";
		pass(shadow, (g) => ctx.strokeText(g.text, g.x + dx, g.y));
	};
	if (op.glow) {
		const glow = { color: op.glow.color, blur: op.glow.blur, dx: 0, dy: 0 };
		if (stroke) outline(op.glow.color, glow);
		else {
			ctx.fillStyle = op.glow.color;
			pass(glow, (g) => ctx.fillText(g.text, g.x + dx, g.y));
		}
	}
	outline(stroke?.color ?? "", op.shadow);
	ctx.fillStyle = op.color;
	pass(stroke ? undefined : op.shadow, (g) =>
		ctx.fillText(g.text, g.x + dx, g.y),
	);
}

export function drawPlan<Image>(
	ctx: Canvas2DLike<Image>,
	plan: FramePlan,
	lookup: FrameLookup<Image>,
	options: DrawOptions = {},
): void {
	const effectivePlan = removeFullyCoveredClips(plan).plan;
	const dx = options.shiftX ?? 0;
	const ignoreAlpha = options.ignoreAlpha ?? false;
	const { width: W, height: H } = effectivePlan;
	const pixelScratch = () =>
		(options.scratch ?? defaultScratch)(W, H) as ScratchCanvas<Image>;
	const lookScratch = () =>
		(options.lookScratch ?? defaultLookScratch)(W, H) as LookScratch<Image>;
	ctx.save();
	ctx.globalAlpha = 1;
	// a "transparent" background (HEVC 알파 export) clears the last frame's pixels; any other one paints over them
	if (effectivePlan.background === "transparent") ctx.clearRect?.(0, 0, W, H);
	else {
		ctx.fillStyle = effectivePlan.background;
		ctx.fillRect(0, 0, W, H);
	}
	ctx.textBaseline = "alphabetic";
	for (const op of effectivePlan.ops) {
		if (op.kind === "adjust-layer") {
			if (op.opacity <= 0) continue;
			drawAdjustLayer(ctx, effectivePlan, op, dx, pixelScratch(), options.luts);
			continue;
		}
		if ((op.kind === "fill" || op.kind === "text") && op.mask) {
			// 마스크 of a solid or text (over the frame): drawn on the scratch, cut, then onto the frame
			drawMaskedShape(ctx, op, lookup, effectivePlan, dx, lookScratch());
			continue;
		}
		const picture = isPicture(op) ? op : undefined;
		if (picture && needsScratch(picture)) {
			// 마스크, 크로마 키, 모션 블러 (with the op's 조정 and 혼합 on the same scratch)
			const { adjust } = picture;
			const scratch = lookScratch();
			drawPictureLook(
				ctx,
				picture,
				lookup,
				effectivePlan,
				dx,
				ignoreAlpha,
				scratch,
				{
					filter: adjustFilter(adjust),
					...(adjust && needsPixels(adjust)
						? {
								pixels: (px: PixelData) =>
									adjustPixels(px, adjust, options.luts),
							}
						: {}),
				},
			);
			continue;
		}
		if (picture && needsPixels(picture.adjust)) {
			drawThroughScratch(
				ctx,
				effectivePlan,
				picture,
				lookup,
				dx,
				ignoreAlpha,
				pixelScratch(),
				options.luts,
			);
			continue;
		}
		const worldClip = op.world_clip;
		const clip = picture?.clip;
		const blur = picture?.blur;
		const bounds = picture?.backdropBounds;
		const filter =
			[blur && !bounds ? `blur(${blur}px)` : undefined, adjustFilter(op.adjust)]
				.filter(Boolean)
				.join(" ") || undefined;
		if (op.matrix || op.blend || filter || clip || worldClip || bounds) {
			ctx.save();
			if (op.blend) ctx.globalCompositeOperation = op.blend;
			if (filter) ctx.filter = filter;
			clipOperation(ctx, op, dx);
			if (op.matrix) ctx.transform(...op.matrix);
			if (clip) clipToRect(ctx, clip, dx);
			if (picture && bounds && blur) {
				ctx.globalAlpha = op.opacity;
				drawBackdrop(
					ctx,
					pictureFor(picture, lookup),
					picture.dst,
					bounds,
					blur,
					dx,
					Boolean(op.matrix || op.blend || filter),
					(options.backdropScratch ??
						backdropScratch) as BackdropScratch<Image>,
				);
			} else drawOp(ctx, op, lookup, dx, ignoreAlpha);
			ctx.restore();
		} else drawOp(ctx, op, lookup, dx, ignoreAlpha);
	}
	ctx.restore();
}

/**
 * Every (asset id, frame) a plan shows, in draw order without repeats, so a backend can decode or seek
 * before drawing. One asset can appear at two frames (two segments of the same file on two tracks).
 */
export function sourceFrames(plan: FramePlan): [string, number][] {
	return firstOfEach(shownPictures(plan), (p) => `${p.source}#${p.frame}`).map(
		(p) => [p.source, p.frame],
	);
}
