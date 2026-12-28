// Waveforms on the timeline's sound clips (#1005). The peaks come from shared/lib peaks.ts (fetched once per
// file); this module turns them into one bar height per screen pixel of a clip for any zoom and trim: the source
// span under each pixel (speed from the source range), its largest peak, times the clip's gain there (volume, keyframes, fades), so a fade or a quiet clip reads as such.
import type { Segment } from "@fishcut/core/document";
import { segmentGain, sourceTime } from "@fishcut/core/planner";
import type { Peaks } from "@/shared/lib";

/** The quietest level drawn, dB below full scale (Audacity's dB meter range is 60; 48 keeps loud parts apart). */
export const DB_RANGE = 48;

/** Bar height 0..1 of a level 0..(gain) on the dB scale. */
export function heightOf(level: number): number {
	if (!(level > 0)) return 0;
	return Math.min(1, Math.max(0, 1 + (20 * Math.log10(level)) / DB_RANGE));
}

/**
 * Bar heights (0..1) for the clip's pixels [fromPx, fromPx + count) at `pxPerSecond`, pixel 0 being the clip's
 * left edge. A pixel wider than a bucket takes the largest peak under it; a narrower one (zoomed in) reads
 * between the two nearest buckets so the shape stays smooth. Heights are in dB over the last DB_RANGE dB below
 * full scale (peak x gain), clamped to 0..1: quiet speech stays visible next to loud music, silence is 0.
 */
export function waveColumns(
	segment: Segment,
	peaks: Peaks,
	pxPerSecond: number,
	fromPx: number,
	count: number,
): Float32Array {
	const out = new Float32Array(Math.max(0, count));
	const { rate, values } = peaks;
	const last = values.length - 1;
	if (last < 0) return out;
	const usPerPx = 1e6 / pxPerSecond;
	const at = (i: number) => (values[Math.min(last, Math.max(0, i))] ?? 0) / 255;
	for (let c = 0; c < out.length; c++) {
		const t0 = (fromPx + c) * usPerPx;
		const t1 = t0 + usPerPx;
		if (t0 >= segment.duration_us) break;
		const b0 = (sourceTime(segment, Math.max(0, t0)) * rate) / 1e6;
		const b1 =
			(sourceTime(segment, Math.min(segment.duration_us, t1)) * rate) / 1e6;
		let peak: number;
		if (b1 - b0 >= 1) {
			peak = 0;
			for (let i = Math.floor(b0); i < Math.ceil(b1); i++)
				peak = Math.max(peak, at(i));
		} else {
			const mid = (b0 + b1) / 2 - 0.5;
			const i = Math.floor(mid);
			const f = mid - i;
			peak = at(i) * (1 - f) + at(i + 1) * f;
		}
		if (b0 > last + 1) peak = 0;
		const gain = segmentGain(
			segment,
			Math.min(segment.duration_us, (t0 + t1) / 2),
		);
		out[c] = heightOf(peak * gain);
	}
	return out;
}
