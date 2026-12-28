// The editor's two panel arrangements (#2471): 가로 (wide: tools, preview and 속성, the timeline under all three) and
// 세로 (tall: tools, 속성 and preview, the preview the full height under the toolbar, the timeline under the first two).
// The AI 작업실's column beside the toolbar is not part of an arrangement (#2498). Which one is shown is a view setting of this device, never part of the document and never in the history:
// with nothing picked a video opens in the arrangement of its ratio, and a picked one holds for every video.
import {
	readViewSetting,
	writeViewSetting,
} from "../../../shared/lib/view-settings.ts";

export type Arrangement = "wide" | "tall";

export const ARRANGEMENT_KEY = "fishcut.editor-arrangement";

export const ARRANGEMENT_NAMES: { [a in Arrangement]: string } = {
	wide: "가로",
	tall: "세로",
};

/** The arrangement shown: the pick, else 가로 for a landscape or square canvas and 세로 for a portrait one. */
export function arrangementOf(
	pick: Arrangement | null,
	canvas: { readonly width: number; readonly height: number },
): Arrangement {
	return pick ?? (canvas.width >= canvas.height ? "wide" : "tall");
}

/** The arrangement picked on this device; null follows the ratio. */
export function readArrangementPick(): Arrangement | null {
	const kept = readViewSetting(ARRANGEMENT_KEY);
	return kept === "wide" || kept === "tall" ? kept : null;
}

export function writeArrangementPick(pick: Arrangement | null): void {
	writeViewSetting(ARRANGEMENT_KEY, pick);
}
