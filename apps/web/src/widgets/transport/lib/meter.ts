// The 음량 막대 (CapCut식 level meter, #1142): how full a bar is for a peak sample value. Pure, so the unit test and
// the screen read the same scale.

/** Quietest level the bar shows, in dB below full scale; quieter is an empty bar. */
export const METER_FLOOR_DB = 60;

/** A bar's fill (0..1) for a peak (0..1): on a dB scale from -60 dB (empty) to 0 dB (full). */
export function meterFill(peak: number): number {
	if (peak <= 0) return 0;
	return Math.max(0, Math.min(1, 1 + (20 * Math.log10(peak)) / METER_FLOOR_DB));
}
