// Volume as people read it (CapCut-style, #1144): decibels against the stored factor. The document keeps `volume`
// as a factor (0..VOLUME_MAX, packages/core/kinds); the inspector's 음량 field and slider show and take dB. 0 dB is
// the factor 1 and the bottom of the scale is silence (factor 0). The slider and the volume line span up to factor 4
// (about +12 dB); the field reads and takes up to the document's limit, so a louder sound from a CapCut draft keeps
// its value. A selected sound segment on the timeline also has its fade handles (fade in and fade out lengths,
// segment.set_audio) and its volume line (its height in proportion to the factor, values on 0.1 dB steps).
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { VOLUME_MAX } from "@fishcut/core/kinds";
import { frameAtUs, frameStartUs } from "@fishcut/core/planner";
import type { CommandJson } from "@/shared/api";

/** The quietest dB shown; this and below store silence (factor 0). */
export const VOLUME_DB_MIN = -60;
/** The top of the volume slider and of the volume line: factor 4, about +12 dB (the screen's span, not a limit). */
const VOLUME_SPAN_MAX = 4;
export const VOLUME_DB_MAX = Number(
	(20 * Math.log10(VOLUME_SPAN_MAX)).toFixed(1),
);
/** The dB of the document's largest volume factor. */
const VOLUME_DB_LIMIT = 20 * Math.log10(VOLUME_MAX);

/** The factor in dB, one decimal (silence reads as the bottom of the scale). */
export function volumeToDb(volume: number): number {
	if (!(volume > 0)) return VOLUME_DB_MIN;
	const db = 20 * Math.log10(volume);
	return Number(
		Math.min(VOLUME_DB_LIMIT, Math.max(VOLUME_DB_MIN, db)).toFixed(1),
	);
}

/** dB to the stored factor, clamped to the document's range; the bottom of the scale is silence. */
export function dbToVolume(db: number): number {
	if (!Number.isFinite(db) || db <= VOLUME_DB_MIN) return 0;
	const v = 10 ** (Math.min(db, VOLUME_DB_LIMIT) / 20);
	return Math.min(VOLUME_MAX, Number(v.toFixed(6)));
}

/**
 * Where the volume line of a selected sound segment sits: 0 (bottom, silence) .. 1 (top, +12 dB), in proportion to the
 * volume factor like the waveform's height, so 0 dB is a quarter up. A louder sound sits at the top.
 */
export function volumeLevel(volume: number): number {
	return Math.min(1, Math.max(0, volume / VOLUME_SPAN_MAX));
}

/** The volume (stored factor) a volume line dragged to `level` (0..1, as `volumeLevel`) means, on 0.1 dB steps. */
export function volumeAtLevel(level: number): number {
	const clamped = Math.min(1, Math.max(0, level));
	return dbToVolume(volumeToDb(clamped * VOLUME_SPAN_MAX));
}

export type FadeSide = "in" | "out";

export const FADE_FIELD: { [side in FadeSide]: "fade_in_us" | "fade_out_us" } =
	{ in: "fade_in_us", out: "fade_out_us" };

/** The longest fade a side can take: the segment's length less the other side's fade (the document's rule). */
export function fadeLimit(
	segment: Pick<Segment, "duration_us" | "props">,
	side: FadeSide,
): number {
	const other = Number(
		segment.props[FADE_FIELD[side === "in" ? "out" : "in"]] ?? 0,
	);
	return Math.max(0, segment.duration_us - other);
}

/**
 * Setting one fade's length (the inspector's slider and field, the fade handle on the timeline): one
 * segment.set_audio, clamped to 0..`fadeLimit` and rounded to the frame grid (a handle dragged to the end stays at
 * the limit).
 */
export function fadeCommand(
	doc: VideoDocument,
	segment: Segment,
	side: FadeSide,
	us: number,
): CommandJson {
	const limit = fadeLimit(segment, side);
	const fps = doc.canvas.fps;
	const framed = frameStartUs(frameAtUs(Math.max(0, Math.round(us)), fps), fps);
	const value = Math.round(Math.min(limit, Math.max(0, framed)));
	return {
		type: "segment.set_audio",
		params: {
			segment_id: segment.id,
			props: { [FADE_FIELD[side]]: value },
		},
	};
}

/** The volume line dragged to `level` (0..1 from the bottom): one segment.set_audio of the volume there. */
export function volumeLineCommand(
	segment: Pick<Segment, "id">,
	level: number,
): CommandJson {
	return {
		type: "segment.set_audio",
		params: { segment_id: segment.id, props: { volume: volumeAtLevel(level) } },
	};
}
