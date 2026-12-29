import type {
	FillOp,
	FramePlan,
	ImageOp,
	Matrix,
	VideoOp,
} from "../planner/plan.ts";

export interface SolidRasterRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface SolidRasterOp {
	kind: "solid" | "image" | "video";
	rect: SolidRasterRect;
	matrix: Matrix;
	color?: [number, number, number, number];
	opacity: number;
	path?: string;
	timestamp_us?: number;
	width?: number;
	height?: number;
}

export interface SolidRasterPlan {
	width: number;
	height: number;
	background: [number, number, number, number];
	ops: SolidRasterOp[];
}

/**
 * Convert the strict solid-only subset of a FramePlan to the Rust worker's
 * raster protocol. Any operation with a feature the native kernel cannot prove
 * equivalent returns undefined and remains on the Chromium path.
 */
export function solidRasterPlan(
	plan: FramePlan,
	options: {
		imagePath?(source: string): string | undefined;
		videoPath?(source: string): string | undefined;
	} = {},
): SolidRasterPlan | undefined {
	const background = parseColor(plan.background);
	if (
		!background ||
		!Number.isInteger(plan.width) ||
		!Number.isInteger(plan.height)
	)
		return undefined;
	const ops: SolidRasterOp[] = [];
	for (const op of plan.ops) {
		if (op.kind === "fill") {
			if (!supportedFill(op)) return undefined;
			const color = parseColor(op.color);
			if (!color) return undefined;
			ops.push({
				kind: "solid",
				rect: rectOf(op),
				matrix: op.matrix ?? [1, 0, 0, 1, 0, 0],
				color,
				opacity: op.opacity,
			});
			continue;
		}
		if (op.kind === "image" && options.imagePath && supportedImage(op)) {
			const path = options.imagePath(op.source);
			if (!path) return undefined;
			ops.push({
				kind: "image",
				path,
				rect: rectOf(op),
				matrix: op.matrix ?? [1, 0, 0, 1, 0, 0],
				opacity: op.opacity,
			});
			continue;
		}
		if (op.kind === "video" && options.videoPath && supportedVideo(op)) {
			const path = options.videoPath(op.source);
			if (!path) return undefined;
			const width = Math.ceil(op.dst.w);
			const height = Math.ceil(op.dst.h);
			if (width <= 0 || height <= 0) return undefined;
			ops.push({
				kind: "video",
				path,
				timestamp_us: op.source_us,
				width,
				height,
				rect: rectOf(op),
				matrix: op.matrix ?? [1, 0, 0, 1, 0, 0],
				opacity: op.opacity,
			});
			continue;
		}
		return undefined;
	}
	return { width: plan.width, height: plan.height, background, ops };
}

function rectOf(op: Pick<FillOp | ImageOp, "dst">): SolidRasterRect {
	return {
		x: op.dst.x,
		y: op.dst.y,
		width: op.dst.w,
		height: op.dst.h,
	};
}

function supportedFill(op: FillOp): boolean {
	if (op.radius !== undefined || op.mask) return false;
	if (op.world_clip || op.world_clip_matrix || op.inner_clips) return false;
	if (op.blend || op.adjust) return false;
	if (!Number.isFinite(op.opacity) || op.opacity < 0 || op.opacity > 1)
		return false;
	const matrix = op.matrix ?? [1, 0, 0, 1, 0, 0];
	return (
		matrix.every(Number.isFinite) &&
		Number.isFinite(op.dst.x) &&
		Number.isFinite(op.dst.y) &&
		Number.isFinite(op.dst.w) &&
		Number.isFinite(op.dst.h) &&
		op.dst.w > 0 &&
		op.dst.h > 0
	);
}

function supportedImage(op: ImageOp): boolean {
	if (op.mask || op.chroma || op.samples || op.blur || op.backdropBounds)
		return false;
	return (
		!op.world_clip &&
		!op.world_clip_matrix &&
		!op.inner_clips &&
		!op.blend &&
		!op.adjust &&
		Number.isFinite(op.opacity) &&
		op.opacity >= 0 &&
		op.opacity <= 1 &&
		Number.isFinite(op.dst.x) &&
		Number.isFinite(op.dst.y) &&
		Number.isFinite(op.dst.w) &&
		Number.isFinite(op.dst.h) &&
		op.dst.w > 0 &&
		op.dst.h > 0 &&
		(op.matrix ?? [1, 0, 0, 1, 0, 0]).every(Number.isFinite)
	);
}

function supportedVideo(op: VideoOp): boolean {
	if (
		op.mask ||
		op.chroma ||
		op.samples ||
		op.blur ||
		op.backdropBounds ||
		op.clip
	)
		return false;
	return (
		!op.world_clip &&
		!op.world_clip_matrix &&
		!op.inner_clips &&
		!op.blend &&
		!op.adjust &&
		Number.isFinite(op.opacity) &&
		op.opacity >= 0 &&
		op.opacity <= 1 &&
		Number.isFinite(op.source_us) &&
		op.source_us >= 0 &&
		Number.isFinite(op.dst.x) &&
		Number.isFinite(op.dst.y) &&
		Number.isFinite(op.dst.w) &&
		Number.isFinite(op.dst.h) &&
		op.dst.w > 0 &&
		op.dst.h > 0 &&
		(op.matrix ?? [1, 0, 0, 1, 0, 0]).every(Number.isFinite)
	);
}

function parseColor(
	value: string,
): [number, number, number, number] | undefined {
	const text = value.trim();
	const match = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text);
	if (!match) return undefined;
	const hex = match[1];
	if (!hex) return undefined;
	if (hex.length === 3 || hex.length === 4) {
		const values = [...hex].map((digit) =>
			Number.parseInt(`${digit}${digit}`, 16),
		);
		const red = values[0] ?? 0;
		const green = values[1] ?? 0;
		const blue = values[2] ?? 0;
		const alpha = values[3] ?? 255;
		return [red, green, blue, hex.length === 4 ? alpha : 255];
	}
	return [
		Number.parseInt(hex.slice(0, 2), 16),
		Number.parseInt(hex.slice(2, 4), 16),
		Number.parseInt(hex.slice(4, 6), 16),
		hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) : 255,
	];
}
