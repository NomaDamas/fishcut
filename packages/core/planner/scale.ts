// Re-expresses a frame plan on a finer or coarser pixel grid. A plan is in output pixels with every value computed
// (plan.ts), so drawing it on a bigger canvas needs every length in it multiplied: positions and sizes by the
// horizontal and vertical factor, lengths without a direction (font size, outline width, blur radius, corner radius)
// by their geometric mean. The layout stays what the planner decided in document units; only the pixel density the
// compositor draws at changes. This is how an export larger than the document draws natively (#2207): a 4K clip in a
// 1080 document is drawn from its own pixels, and text and shapes are rasterized at the export size, instead of
// drawing at the document size and enlarging the picture afterwards.
import type {
	Adjust,
	DrawOp,
	FramePlan,
	Matrix,
	PictureSample,
	PlannedMask,
	Rect,
	TextShadow,
} from "./plan.ts";

/** The first `<number>px` of a CSS font shorthand (`700 64px Pretendard`) times `k`; other fonts are left as they are. */
export function scaleFont(font: string, k: number): string {
	return k === 1
		? font
		: font.replace(
				/(\d+(?:\.\d+)?)px/,
				(_m, size: string) => `${round(Number(size) * k)}px`,
			);
}

/** A number without the float noise a product leaves (`33.3 * 1.5` is `49.949999999999996`). */
function round(n: number): number {
	return Math.round(n * 1e4) / 1e4;
}

/**
 * The plan drawn on a `width` x `height` canvas instead of its own. The same plan comes back when the size is the
 * plan's size, so a same-size export is not touched. Frame, time and background are kept.
 */
export function scalePlan(
	plan: FramePlan,
	width: number,
	height: number,
): FramePlan {
	if (width === plan.width && height === plan.height) return plan;
	const sx = width / plan.width;
	const sy = height / plan.height;
	const k = Math.sqrt(sx * sy);
	// a matrix M acting on the plan's pixels becomes S M S^-1 on the scaled ones
	const ratio = sy / sx;
	const matrix = (m: Matrix): Matrix => [
		m[0],
		m[1] * ratio,
		m[2] / ratio,
		m[3],
		m[4] * sx,
		m[5] * sy,
	];
	const rect = (r: Rect): Rect => ({
		x: r.x * sx,
		y: r.y * sy,
		w: r.w * sx,
		h: r.h * sy,
	});
	const adjust = (a: Adjust): Adjust =>
		a.blur ? { ...a, blur: a.blur * k } : a;
	const mask = (m: PlannedMask): PlannedMask => ({
		...m,
		cx: m.cx * sx,
		cy: m.cy * sy,
		w: m.w * sx,
		h: m.h * sy,
		feather: m.feather * k,
		round: m.round * k,
		...(m.font !== undefined ? { font: scaleFont(m.font, k) } : {}),
	});
	const shadow = (s: TextShadow): TextShadow => ({
		...s,
		blur: s.blur * k,
		dx: s.dx * sx,
		dy: s.dy * sy,
	});
	const sample = (p: PictureSample): PictureSample => ({
		...p,
		dst: rect(p.dst),
		...(p.matrix ? { matrix: matrix(p.matrix) } : {}),
		...(p.clip ? { clip: rect(p.clip) } : {}),
	});
	const op = (o: DrawOp): DrawOp => {
		// what every op carries (plan.ts OpBase)
		const base = {
			...(o.matrix ? { matrix: matrix(o.matrix) } : {}),
			...(o.world_clip ? { world_clip: rect(o.world_clip) } : {}),
			...(o.world_clip_matrix
				? { world_clip_matrix: matrix(o.world_clip_matrix) }
				: {}),
			...(o.inner_clips
				? {
						inner_clips: o.inner_clips.map((c) => ({
							rect: rect(c.rect),
							matrix: matrix(c.matrix),
						})),
					}
				: {}),
			...(o.adjust ? { adjust: adjust(o.adjust) } : {}),
		};
		switch (o.kind) {
			case "video":
			case "image":
				return {
					...o,
					...base,
					dst: rect(o.dst),
					...(o.clip ? { clip: rect(o.clip) } : {}),
					...(o.samples ? { samples: o.samples.map(sample) } : {}),
					...(o.blur ? { blur: o.blur * k } : {}),
					...(o.backdropBounds
						? { backdropBounds: rect(o.backdropBounds) }
						: {}),
					...(o.mask ? { mask: mask(o.mask) } : {}),
				};
			case "text":
				return {
					...o,
					...base,
					font: scaleFont(o.font, k),
					...(o.stroke
						? { stroke: { ...o.stroke, width: o.stroke.width * k } }
						: {}),
					...(o.shadow ? { shadow: shadow(o.shadow) } : {}),
					...(o.glow ? { glow: { ...o.glow, blur: o.glow.blur * k } } : {}),
					glyphs: o.glyphs.map((g) => ({ ...g, x: g.x * sx, y: g.y * sy })),
					...(o.mask ? { mask: mask(o.mask) } : {}),
				};
			case "fill":
				return {
					...o,
					...base,
					dst: rect(o.dst),
					...(o.radius ? { radius: o.radius * k } : {}),
					...(o.mask ? { mask: mask(o.mask) } : {}),
				};
			case "adjust-layer":
				return { ...o, ...base };
		}
	};
	return { ...plan, width, height, ops: plan.ops.map(op) };
}
