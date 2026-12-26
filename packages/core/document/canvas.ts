// Canvas sizes by screen ratio (glossary 화면 비율, 프로젝트 설정; #1141). The one list of ratios the project settings
// window offers and the CLI accepts: wide ratios first, then tall ones, then square (CapCut-style order). A ratio's
// canvas keeps the short side at 1080 px and rounds the long side to an even number (H.264 needs even sizes).
// "원본" (the size of the first picture or video in the project) is not a fixed ratio; `originalCanvasSize` reads it.
import type { Asset, Canvas } from "./types.ts";

/** Limits shared by canvas.set and newly installed template layouts. */
export const MAX_CANVAS_SIDE = 7680;
export const MAX_CANVAS_FPS = 240;

export interface CanvasRatio {
	/** The id the CLI and the screen send, e.g. "9:16". */
	readonly id: string;
	readonly label: string;
	/** Width over height. */
	readonly w: number;
	readonly h: number;
	/** wide, tall or square: the screen draws a separator between the groups. */
	readonly group: "wide" | "tall" | "square";
}

export const CANVAS_RATIOS: readonly CanvasRatio[] = [
	{ id: "16:9", label: "16:9", w: 16, h: 9, group: "wide" },
	{ id: "4:3", label: "4:3", w: 4, h: 3, group: "wide" },
	{ id: "2.35:1", label: "2.35:1", w: 2.35, h: 1, group: "wide" },
	{ id: "2:1", label: "2:1", w: 2, h: 1, group: "wide" },
	{ id: "1.85:1", label: "1.85:1", w: 1.85, h: 1, group: "wide" },
	{ id: "9:16", label: "9:16", w: 9, h: 16, group: "tall" },
	{ id: "3:4", label: "3:4", w: 3, h: 4, group: "tall" },
	{ id: "1:1", label: "1:1", w: 1, h: 1, group: "square" },
];

export interface FrameRate {
	/** The id the CLI and the screen send, e.g. "29.97". */
	readonly id: string;
	readonly label: string;
	readonly fps: { readonly num: number; readonly den: number };
}

/** The one list of frame rates the project settings window (canvas.set) and the export dialog (export.render `fps`)
 * offer, slowest first (CapCut-style list). The document keeps any fraction; one not listed shows as itself. */
export const FRAME_RATES: readonly FrameRate[] = [
	{ id: "24", label: "24fps", fps: { num: 24, den: 1 } },
	{ id: "25", label: "25fps", fps: { num: 25, den: 1 } },
	{ id: "29.97", label: "29.97fps", fps: { num: 30000, den: 1001 } },
	{ id: "30", label: "30fps", fps: { num: 30, den: 1 } },
	{ id: "50", label: "50fps", fps: { num: 50, den: 1 } },
	{ id: "59.94", label: "59.94fps", fps: { num: 60000, den: 1001 } },
	{ id: "60", label: "60fps", fps: { num: 60, den: 1 } },
];

/** The listed frame rate equal to `fps` (30000/1001 is 29.97), if any. */
export function frameRateOf(fps: {
	readonly num: number;
	readonly den: number;
}): FrameRate | undefined {
	return FRAME_RATES.find((f) => f.fps.num * fps.den === fps.num * f.fps.den);
}

/** A full frame rounded up to whole microseconds, for the source-range tolerance. */
export function frameDurationCeilUs(fps: Canvas["fps"]): number {
	return Math.ceil((1_000_000 * fps.den) / fps.num);
}

/** The short side of a ratio's canvas, px. */
export const CANVAS_SHORT_SIDE = 1080;

export const evenPixelSize = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The canvas size of a ratio (short side 1080, even long side). */
export function canvasSizeOf(ratio: CanvasRatio): {
	width: number;
	height: number;
} {
	if (ratio.w >= ratio.h)
		return {
			width: evenPixelSize((CANVAS_SHORT_SIDE * ratio.w) / ratio.h),
			height: CANVAS_SHORT_SIDE,
		};
	return {
		width: CANVAS_SHORT_SIDE,
		height: evenPixelSize((CANVAS_SHORT_SIDE * ratio.h) / ratio.w),
	};
}

export function findCanvasRatio(id: string): CanvasRatio | undefined {
	return CANVAS_RATIOS.find((r) => r.id === id);
}

/** The listed ratio a canvas has, if any (9:16 for 1080x1920). */
export function ratioOfCanvas(
	canvas: Pick<Canvas, "width" | "height">,
): CanvasRatio | undefined {
	return CANVAS_RATIOS.find((r) => {
		const s = canvasSizeOf(r);
		return s.width === canvas.width && s.height === canvas.height;
	});
}

/**
 * "원본": the even-rounded size of the first picture or video asset that knows its size, or undefined when the
 * project has none (the screen then turns the choice off).
 */
export function originalCanvasSize(
	assets: readonly Asset[],
): { width: number; height: number } | undefined {
	for (const a of assets) {
		if (a.kind !== "video" && a.kind !== "image") continue;
		const w = Number(a.props.width);
		const h = Number(a.props.height);
		if (w > 0 && h > 0)
			return { width: evenPixelSize(w), height: evenPixelSize(h) };
	}
	return undefined;
}
