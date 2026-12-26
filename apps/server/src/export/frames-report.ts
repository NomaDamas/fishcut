// What a `frames.render` folder holds (frames-job.ts, frames.ts): the file names, the report's shape and the contact
// sheet's grid. Pure, so the daemon reads it without loading the renderer.
import type { GuidesReport } from "@fishcut/core/document";
import type { FramePick } from "./frames-select.ts";
import type { SegmentBounds } from "./page/page.ts";

export const FRAMES_REPORT = "frames.json";
export const FRAMES_SHEET = "sheet.png";
export const FRAMES_SCHEMA = "fishcut.frames";

/** The longest side of one picture on the contact sheet, px. */
const THUMB_SIDE = 480;
/** The widest a contact sheet goes, px (the pictures per row follow from it). */
const SHEET_WIDTH = 1800;

export interface FramesFile {
	/** Name in the folder. */
	file: string;
	/** Output frame index at the document's frame rate. */
	frame: number;
	time_us: number;
	sha256: string;
	picks: readonly FramePick[];
	/** Where each drawn segment is on this picture, whole canvas px, bottom layer first. */
	boxes: readonly SegmentBounds[];
}

export interface FramesReport {
	schema: typeof FRAMES_SCHEMA;
	version: 1;
	name: string;
	revision: number;
	document_hash: string;
	width: number;
	height: number;
	fps: { num: number; den: number };
	duration_us: number;
	/** The pictures, in time order; the sheet lists them left to right, top to bottom. */
	frames: FramesFile[];
	sheet: {
		file: string;
		sha256: string;
		columns: number;
		rows: number;
		thumb_width: number;
		thumb_height: number;
	} | null;
	/** The renderer that drew them (the export's: Electron and its Chromium). */
	electron: string;
	chrome: string;
	missing_luts: string[];
	/** The document's 안내선 and 미리보기 격자 when it has any (`guidesReport`). */
	guides?: GuidesReport;
	/** The lines are drawn over the pictures and the sheet, so they are not what an export shows. */
	guides_drawn?: true;
}

/** `001-0.400s.png`: the picture's place in the list and its time, so the name alone says where it is. */
export function frameFileName(index: number, timeUs: number): string {
	return `${String(index + 1).padStart(3, "0")}-${(timeUs / 1e6).toFixed(3)}s.png`;
}

/** The contact sheet's grid: pictures that fit the longest side, as many per row as the sheet's width takes. */
export function sheetLayout(
	width: number,
	height: number,
	count: number,
): { columns: number; rows: number; thumbWidth: number; thumbHeight: number } {
	const scale = Math.min(1, THUMB_SIDE / Math.max(width, height));
	// even sizes: yuv-free here, but the scaler keeps every cell the same
	const thumbWidth = Math.max(2, Math.round((width * scale) / 2) * 2);
	const thumbHeight = Math.max(2, Math.round((height * scale) / 2) * 2);
	const columns = Math.max(
		1,
		Math.min(count, Math.floor(SHEET_WIDTH / thumbWidth)),
	);
	return {
		columns,
		rows: Math.ceil(count / columns),
		thumbWidth,
		thumbHeight,
	};
}
