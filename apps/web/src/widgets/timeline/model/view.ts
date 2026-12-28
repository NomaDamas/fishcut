// The timeline's view preferences (CapCut식, #947 R7): the track height step (낮게, 기본, 높게), whether track
// heads show their names, 오디오 파형 크기 (#1177, `lib/wave-size.ts`) and 자동 스냅 (#1720, `lib/snap.ts`). Kept with the editor's view settings on this device (`shared/lib/view-settings.ts`), the
// same way as the timeline's own height; they never touch the document or the history.
import { readViewSetting, Store, writeViewSetting } from "@/shared/lib";
import {
	isTrackHeightStep,
	type TrackHeightStep,
} from "../lib/track-height.ts";
import {
	DEFAULT_WAVE_SIZE,
	isWaveSize,
	type WaveSize,
} from "../lib/wave-size.ts";

export const TRACK_HEIGHT_KEY = "fishcut.timeline-track-height";
export const TRACK_NAMES_KEY = "fishcut.timeline-track-names";
export const WAVE_SIZE_KEY = "fishcut.timeline-wave-size";
export const SNAP_KEY = "fishcut.timeline-snap";

export interface TimelineView {
	readonly trackHeight: TrackHeightStep;
	/** Track heads show the track's name next to its icon (always readable by a screen reader). */
	readonly trackNames: boolean;
	/** 오디오 파형 크기: the share of a video clip with sound its waveform takes. */
	readonly waveSize: WaveSize;
	/** 자동 스냅: a dragged edge sticks to other clips' edges and the playhead (on until turned off). */
	readonly snap: boolean;
}

export function readTimelineView(): TimelineView {
	const step = readViewSetting(TRACK_HEIGHT_KEY);
	return {
		trackHeight: isTrackHeightStep(step) ? step : "default",
		trackNames: readViewSetting(TRACK_NAMES_KEY) !== "off",
		waveSize: waveSizeOf(readViewSetting(WAVE_SIZE_KEY)),
		snap: readViewSetting(SNAP_KEY) !== "off",
	};
}

/** One store for every timeline on the page, read once from storage. */
export const timelineView = new Store<TimelineView>(readTimelineView());

export function setTrackHeight(step: TrackHeightStep): void {
	writeViewSetting(TRACK_HEIGHT_KEY, step === "default" ? null : step);
	timelineView.set((v) => ({ ...v, trackHeight: step }));
}

export function setTrackNames(on: boolean): void {
	writeViewSetting(TRACK_NAMES_KEY, on ? null : "off");
	timelineView.set((v) => ({ ...v, trackNames: on }));
}

export function setWaveSize(size: WaveSize): void {
	writeViewSetting(
		WAVE_SIZE_KEY,
		size === DEFAULT_WAVE_SIZE ? null : String(size),
	);
	timelineView.set((v) => ({ ...v, waveSize: size }));
}

export function setSnap(on: boolean): void {
	writeViewSetting(SNAP_KEY, on ? null : "off");
	timelineView.set((v) => ({ ...v, snap: on }));
}

/** The N key's edit and the toolbar button's: the other way from now. */
export function toggleSnap(): void {
	setSnap(!timelineView.get().snap);
}

function waveSizeOf(stored: string | null): WaveSize {
	const n = Number(stored);
	return stored !== null && isWaveSize(n) ? n : DEFAULT_WAVE_SIZE;
}
