// 속도 and 곡선 속도 (docs/glossary.md): which source time a timed segment shows at a segment-local time. The
// source range sets the average speed; a `speed` keyframe column shapes it along the segment. Video frames,
// the audio voices, decode prefetch, waveforms and the commands that cut or trim a segment all read this one
// mapping, so preview and export show and play the same moment.
import type { Keyframe, Segment, SourceClock } from "../document/index.ts";
import {
	evaluateSourceTime,
	invertSourceTime,
	sourceClockTime,
} from "../document/source-clock.ts";

export { curveMean } from "../document/source-clock.ts";

interface CompoundSource {
	readonly parts: readonly Segment[];
	readonly exact: (t: number) => number;
	readonly rounded: (t: number) => number;
	readonly speed: number;
	readonly curved: boolean;
}

// A flattened sound or prefetch view can compose fractional time scales. The view is transient;
// persisted document slices use the serializable original clock.
const compoundSources = new WeakMap<Segment, CompoundSource>();
export function registerCompoundSource(
	segment: Segment,
	mapping: CompoundSource,
): void {
	compoundSources.set(segment, mapping);
}

/** The outer-to-inner source mappings of one transient flattened segment. */
export function compoundSourceParts(
	s: Segment,
): readonly Segment[] | undefined {
	return compoundSources.get(s)?.parts;
}

/** Original speed column of a slice, or the editable speed column of an unsliced segment. */
export function speedCurve(s: Segment): readonly Keyframe[] | undefined {
	const column = s.source_clock ? s.source_clock.speed : s.keyframes?.speed;
	return column?.length ? column : undefined;
}
export function hasSpeedCurve(s: Segment): boolean {
	return compoundSources.get(s)?.curved ?? speedCurve(s) !== undefined;
}

/** Preserve the original source clock at a new integer local origin. A unit-rate slice needs only its native range. */
export function sourceClockSlice(
	s: Segment,
	fromUs: number,
): SourceClock | undefined {
	if (!s.source) return undefined;
	const parent = s.source_clock;
	const offset = (parent?.offset_us ?? 0) + fromUs;
	if (!Number.isSafeInteger(fromUs) || !Number.isSafeInteger(offset))
		throw new RangeError("source clock offset exceeds the safe integer range");
	if (parent)
		return offset === parent.offset_us
			? parent
			: { ...parent, offset_us: offset };
	const speed = speedCurve(s);
	if (!speed && s.source.out_us - s.source.in_us === s.duration_us)
		return undefined;
	return {
		source: s.source,
		duration_us: s.duration_us,
		offset_us: offset,
		...(speed ? { speed } : {}),
	};
}

function readSource(s: Segment, t: number, rounded: boolean): number {
	const compound = compoundSources.get(s);
	if (compound) return rounded ? compound.rounded(t) : compound.exact(t);
	if (!s.source) return t;
	if (s.source_clock) return sourceClockTime(s.source_clock, t, rounded);
	return evaluateSourceTime(s.source, s.duration_us, speedCurve(s), t, rounded);
}

/** Fractional source time in µs for the mixer and exact time-clock composition. */
export function sourceTimeExact(s: Segment, t: number): number {
	return readSource(s, t, false);
}

/** Whole source µs, with the same rounding as the unsplit segment. */
export function sourceTime(s: Segment, t: number): number {
	return readSource(s, t, true);
}

/** True constant slope, or mean playback rate over the current curved segment. */
export function averageSpeed(s: Segment): number {
	const mapped = compoundSources.get(s);
	if (mapped) return mapped.speed;
	const c = s.source_clock;
	if (c) {
		if (!c.speed?.length)
			return (c.source.out_us - c.source.in_us) / c.duration_us;
		return (
			(sourceClockTime(c, s.duration_us, false) -
				sourceClockTime(c, 0, false)) /
			s.duration_us
		);
	}
	return s.source ? (s.source.out_us - s.source.in_us) / s.duration_us : 1;
}

/** Invert the original clock, then restrict to this child. Rounded native source endpoints never renormalize playback. */
export function localTimeAtSource(s: Segment, sourceUs: number): number {
	if (!s.source) return sourceUs;
	if (sourceUs <= sourceTimeExact(s, 0)) return 0;
	if (sourceUs >= sourceTimeExact(s, s.duration_us)) return s.duration_us;
	const mapped = compoundSources.get(s);
	if (mapped) {
		let lo = 0,
			hi = s.duration_us;
		for (let i = 0; i < 64; i++) {
			const mid = lo + (hi - lo) / 2;
			if (mid === lo || mid === hi) break;
			if (mapped.exact(mid) < sourceUs) lo = mid;
			else hi = mid;
		}
		return lo + (hi - lo) / 2;
	}
	const c = s.source_clock;
	const original = invertSourceTime(
		c?.source ?? s.source,
		c?.duration_us ?? s.duration_us,
		speedCurve(s),
		sourceUs,
	);
	return Math.max(0, Math.min(s.duration_us, original - (c?.offset_us ?? 0)));
}
