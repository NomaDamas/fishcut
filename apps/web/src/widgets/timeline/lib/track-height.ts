// Track row heights (CapCut식 timeline, #947 R7): one table for every row of the timeline, read by the layout (each
// row's inline height), the drop zones a drag measures, and the vertical scroll. Rows differ by kind: the main track
// is the tallest, an overlay track holding video or pictures is tall enough to show its frame previews (CapCut식,
// cut-11 of #1142), audio is medium, every other picture track (text, subtitles, a frame's own tracks, an empty
// overlay track) is a thin row. The person picks one of three steps (낮게, 기본, 높게) and the step scales all three classes; the step is
// a view preference on this device (`model/view.ts`), not a document field.
import type { Track } from "@fishcut/core/document";

export type TrackClass = "main" | "overlay" | "audio" | "thin";

export type TrackHeightStep = "low" | "default" | "high";

export const TRACK_HEIGHT_STEPS: readonly {
	readonly id: TrackHeightStep;
	readonly label: string;
}[] = [
	{ id: "low", label: "낮게" },
	{ id: "default", label: "기본" },
	{ id: "high", label: "높게" },
];

/**
 * The smallest a row is, in px: a head button is 24px tall (the editor's `--ctl`, and the WCAG 2.5.8 target size) and
 * the row's own 1px divider (`.tl-row`'s border-bottom) sits inside its height, so a 24px row leaves a 23px head and
 * no room for the button (#1739; a thin row was 22px and its button 17px). `track-height.test.ts` keeps this and
 * `--ctl` in step.
 */
export const MIN_ROW = 25;

/**
 * Row height in px for each step and class. The main track is 1.6 to 2.4 thin rows; audio sits between, tall enough
 * for a sound clip's name, fade shapes, fade handles and volume line (CapCut식, #1144). No row is shorter than
 * `MIN_ROW` (#1739), and the three steps of a class stay three different heights, so the row-edge drag can reach each.
 * When the rows are taller than the timeline, it scrolls vertically (CapCut식): it opens at the bottom so the main
 * track shows, and the ruler stays put (#1144 replaces #1012's "every row fits without scrolling").
 */
export const TRACK_HEIGHTS: Readonly<
	Record<TrackHeightStep, Readonly<Record<TrackClass, number>>>
> = {
	low: { main: 40, overlay: 32, audio: 28, thin: MIN_ROW },
	default: { main: 52, overlay: 40, audio: 38, thin: MIN_ROW + 1 },
	high: { main: 72, overlay: 56, audio: 52, thin: 30 },
};

/** The strip above the top track where a drop makes a new overlay track: as thin as a thin row. */
export const NEW_OVERLAY_ROW: TrackClass = "thin";

export function isTrackHeightStep(v: unknown): v is TrackHeightStep {
	return v === "low" || v === "default" || v === "high";
}

/**
 * Frame-owned visual tracks stay compact. Ordinary visual tracks use thumbnail height when they contain
 * video or pictures, including imported tracks with custom names and no Fishcut main-track designation.
 */
export function trackClass(
	track: Pick<Track, "type" | "main"> &
		Partial<Pick<Track, "name">> & {
			segments?: readonly Pick<Track["segments"][number], "kind">[];
		},
	frameOwned = false,
): TrackClass {
	if (track.main !== undefined) return "main";
	if (track.type === "audio") return "audio";
	if (frameOwned) return "thin";
	const pictured = (track.segments ?? []).some(
		(s) => s.kind === "video" || s.kind === "image",
	);
	return pictured ? "overlay" : "thin";
}

export function rowHeight(cls: TrackClass, step: TrackHeightStep): number {
	return TRACK_HEIGHTS[step][cls];
}

/**
 * The step whose height for `cls` is nearest to `px` (a drag on a row's bottom edge, CapCut식): dragging changes the
 * same three-step setting, never one row alone. A tie keeps the lower step.
 */
export function nearestStep(cls: TrackClass, px: number): TrackHeightStep {
	let best: TrackHeightStep = "default";
	let gap = Number.POSITIVE_INFINITY;
	for (const { id } of TRACK_HEIGHT_STEPS) {
		const d = Math.abs(TRACK_HEIGHTS[id][cls] - px);
		if (d < gap) {
			gap = d;
			best = id;
		}
	}
	return best;
}
