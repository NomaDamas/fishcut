// Timeline geometry: µs <-> px at a zoom level, and ruler tick spacing. Pure, so the e2e test and the unit
// tests can check the playhead position with the same numbers the screen uses.

/** Track head column with the track names (150px). */
export const HEAD_WIDTH = 150;
/**
 * Track head column with the names turned off (CapCut식, #947 R7): the kind icon and the most buttons a head has
 * (lock, hide, mute, ...).
 */
export const HEAD_WIDTH_ICONS = 116;

/** The head column's width for the timeline's view setting: the one number the layout and the time maths use. */
export const headWidth = (trackNames: boolean): number =>
	trackNames ? HEAD_WIDTH : HEAD_WIDTH_ICONS;
/** Room after the end of the last segment so it is not glued to the edge (px). */
export const TAIL_ROOM = 240;
export const ZOOM_MIN = 10; // px per second
export const ZOOM_MAX = 2000;
export const ZOOM_DEFAULT = 160;
export const ZOOM_STEP = 1.5;

export const timeToX = (us: number, pxPerSecond: number): number =>
	(us / 1e6) * pxPerSecond;

export const xToTime = (x: number, pxPerSecond: number): number =>
	Math.round((Math.max(0, x) / pxPerSecond) * 1e6);

export function clampZoom(pxPerSecond: number): number {
	return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, pxPerSecond));
}

const STEPS_S = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

/** The smallest tick step that keeps labels at least `minPx` apart. */
export function tickStepUs(pxPerSecond: number, minPx = 64): number {
	for (const s of STEPS_S) if (s * pxPerSecond >= minPx) return s * 1e6;
	return (STEPS_S[STEPS_S.length - 1] ?? 600) * 1e6;
}

/**
 * Ruler label (CapCut식, #1747): a step of a second or more reads as m:ss ("0:05", "1:30"), a step under a second as
 * seconds with a tenth ("0.5s", "1.5s") and, past a minute, as m:ss.s ("1:00.5").
 */
export function tickLabel(us: number, stepUs: number): string {
	const whole = stepUs >= 1e6;
	const tenths = Math.round(us / 1e5);
	const s = whole ? Math.round(us / 1e6) : tenths / 10;
	const m = Math.floor(s / 60);
	if (whole || m > 0) {
		const rest = s - m * 60;
		const sec = whole
			? String(rest).padStart(2, "0")
			: rest.toFixed(1).padStart(4, "0");
		return `${m}:${sec}`;
	}
	return `${s.toFixed(1)}s`;
}

/**
 * The end of the ruler in microseconds: the later of the end of the lanes (the duration and the room after it) and
 * the right edge of what the timeline shows, so ticks run to the edge of the view and not only to where the
 * segments end (#1747).
 */
export function rulerEndUs(
	durationUs: number,
	pxPerSecond: number,
	laneViewPx: number,
): number {
	return Math.max(
		durationUs + xToTime(TAIL_ROOM, pxPerSecond),
		xToTime(laneViewPx, pxPerSecond),
	);
}

/** The zoom that fits `durationUs` into `widthPx` of lane (전체 맞춤). */
export function fitZoom(durationUs: number, widthPx: number): number {
	if (durationUs <= 0 || widthPx <= 0) return ZOOM_DEFAULT;
	return clampZoom(widthPx / (durationUs / 1e6));
}

/**
 * The scroll that keeps the playhead where it is on screen when the zoom goes from `from` to `to` px per second
 * (CapCut식 zoom about the playhead). A playhead off screen is brought to the middle of the lanes first. Never
 * below 0.
 */
export function playheadScroll(
	timeUs: number,
	from: number,
	to: number,
	scrollLeft: number,
	viewWidth: number,
	head: number,
): number {
	const lanes = Math.max(0, viewWidth - head);
	const onScreen = timeToX(timeUs, from) - scrollLeft;
	const at = onScreen >= 0 && onScreen <= lanes ? onScreen : lanes / 2;
	return Math.max(0, timeToX(timeUs, to) - at);
}
