// A CapCut 9.8.0 curve names positions in the source window. The target interval between two points is
// the source distance divided by their arithmetic mean speed. The smooth interpolation is
// described in docs/capcut/field-map.md.
import type { Keyframe, Segment, VideoDocument } from "../document/index.ts";
import { SPEED_MIN } from "../kinds/builtin.ts";
import { asInt, asObj, type Obj } from "./mapping.ts";
import { jsonEquals } from "./namespace.ts";
import {
	isSpeedCurve,
	SPEED_CURVE_KEPT,
	SPEED_CURVE_UNMAPPED,
} from "./unmapped.ts";

export interface NativeSpeedPoint {
	readonly x: number;
	readonly y: number;
}

const NATIVE_SPEED_MAX = 10;

export const NATIVE_SPEED_BEZIER = [1 / 3, 0, 2 / 3, 1] as const;

export function validSpeedPoints(points: readonly NativeSpeedPoint[]): boolean {
	return (
		points.length >= 2 &&
		points[0]?.x === 0 &&
		points.at(-1)?.x === 1 &&
		points.every(
			(p, i) =>
				Number.isFinite(p.x) &&
				p.y >= SPEED_MIN &&
				p.y <= NATIVE_SPEED_MAX &&
				(i === 0 || p.x > (points[i - 1] as NativeSpeedPoint).x),
		)
	);
}

/** The mode-1 shape that the international CapCut draft writes. Other shapes stay raw. */
export function speedCurvePoints(
	entry: unknown,
): NativeSpeedPoint[] | undefined {
	const e = asObj(entry);
	const points = asObj(e?.curve_speed)?.speed_points;
	if (e?.mode !== 1 || !Array.isArray(points)) return undefined;
	const out: NativeSpeedPoint[] = [];
	for (const raw of points) {
		const p = asObj(raw);
		if (typeof p?.x !== "number" || typeof p.y !== "number") return undefined;
		out.push({ x: p.x, y: p.y });
	}
	return validSpeedPoints(out) ? out : undefined;
}

/** One target knot per source point, in fractions of the target duration. */
export function targetKnots(points: readonly NativeSpeedPoint[]): number[] {
	let t = 0;
	const knots = points.map((point, i) => {
		const last = points[i - 1];
		if (last) t += (point.x - last.x) / ((last.y + point.y) / 2);
		return t;
	});
	return knots.map((k) => k / t);
}

export function speedColumn(
	entry: unknown,
	duration: number,
): Keyframe[] | undefined {
	const points = speedCurvePoints(entry);
	if (!points || !Number.isSafeInteger(duration) || duration <= 0)
		return undefined;
	const knots = targetKnots(points);
	const column = points.map(
		(p, i): Keyframe => ({
			at_us: Math.round((knots[i] as number) * duration),
			value: p.y,
			interp: "bezier",
			bezier: NATIVE_SPEED_BEZIER,
		}),
	);
	return column.some(
		(k, i) => i > 0 && k.at_us <= (column[i - 1] as Keyframe).at_us,
	)
		? undefined
		: column;
}

/** The inverse for a core curve that CapCut can encode in its fixed easing shape. */
export function nativeSpeedPoints(
	column: readonly Keyframe[],
	duration: number,
): { readonly points: NativeSpeedPoint[]; readonly mean: number } | undefined {
	if (
		column.length < 2 ||
		column[0]?.at_us !== 0 ||
		column.at(-1)?.at_us !== duration
	)
		return undefined;
	let distance = 0;
	const points: NativeSpeedPoint[] = [];
	for (const [i, key] of column.entries()) {
		const prev = column[i - 1];
		if (prev) {
			if (
				key.at_us <= prev.at_us ||
				(key.value !== prev.value &&
					(prev.interp !== "bezier" ||
						!NATIVE_SPEED_BEZIER.every((v, j) => prev.bezier?.[j] === v)))
			)
				return undefined;
			distance += ((key.at_us - prev.at_us) * (prev.value + key.value)) / 2;
		}
		points.push({ x: distance, y: key.value });
	}
	const normalized = points.map((p) => ({ x: p.x / distance, y: p.y }));
	return validSpeedPoints(normalized)
		? { points: normalized, mean: distance / duration }
		: undefined;
}

/** The native speed entries named by this 조각, whether stored on it or shared. */
export function segmentSpeedEntries(
	doc: VideoDocument,
	segment: Segment,
): { value: Obj; owned: boolean }[] {
	const refs = segment.capcut?.owned_entries;
	if (!Array.isArray(refs)) return [];
	const shared = asObj(doc.capcut?.shared_entries)?.speeds;
	return refs.flatMap((raw) => {
		const ref = asObj(raw);
		if (ref?.list !== "speeds") return [];
		const owned = "value" in ref;
		const value = owned
			? asObj(ref.value)
			: Array.isArray(shared)
				? shared.map(asObj).find((entry) => entry?.id === ref.ref)
				: undefined;
		return value ? [{ value, owned }] : [];
	});
}

export function hasUnmappedSpeed(
	doc: VideoDocument,
	segment: Segment,
): boolean {
	return (
		!segment.keyframes?.speed &&
		segmentSpeedEntries(doc, segment).some(({ value }) => isSpeedCurve(value))
	);
}

/** Preserve the donor's spelling and metadata unless the core timing actually changes. */
export function writeSpeedCurve(
	segment: Segment,
	raw: Obj,
	entries: readonly { value: Obj; owned: boolean }[],
): { entry: Obj; previous?: Obj } | { refused: string } | undefined {
	if ((segment.kind !== "video" && segment.kind !== "audio") || !segment.source)
		return undefined;
	const curves = entries.filter((entry) => isSpeedCurve(entry.value));
	const duration = asInt(asObj(raw.target_timerange)?.duration) ?? 0;
	const source = asObj(raw.source_timerange);
	const base =
		curves.length === 1 ? speedColumn(curves[0]?.value, duration) : undefined;
	const wanted = segment.keyframes?.speed;
	const span = segment.source.out_us - segment.source.in_us;
	const resized =
		duration !== segment.duration_us || span !== asInt(source?.duration);
	if (!base && curves.length > 0) {
		return wanted || resized || segment.source.in_us !== asInt(source?.start)
			? { refused: SPEED_CURVE_KEPT }
			: undefined;
	}
	if (
		(!base && !wanted) ||
		(!resized && jsonEquals(base ?? null, wanted ?? null))
	)
		return undefined;
	const previous = entries[0]?.value;
	if (entries.length > 1 || (entries[0] && !entries[0].owned))
		return {
			refused:
				"a speed entry shared with another 조각, or multiple speed entries, cannot be changed for one",
		};
	const native = wanted && nativeSpeedPoints(wanted, segment.duration_us);
	if (wanted && !native) return { refused: SPEED_CURVE_UNMAPPED };
	// CapCut 9.8.0 writes this built-in entry for a custom curve.
	const metadata = asObj(previous?.curve_speed) ?? {
		id: "6768730851543880206",
		source_platform: 0,
		name: "사용자 지정",
	};
	const oldPoints = metadata.speed_points;
	const entry: Obj = native
		? {
				...previous,
				type: "speed",
				mode: 1,
				speed: native.mean,
				curve_speed: {
					...metadata,
					speed_points: native.points.map(({ x, y }, i) => ({
						// The same knot may carry future fields that the core does not read.
						...(Array.isArray(oldPoints) &&
						oldPoints.length === native.points.length
							? asObj(oldPoints[i])
							: undefined),
						x,
						y,
					})),
				},
			}
		: {
				...previous,
				type: "speed",
				mode: 0,
				speed: span / segment.duration_us,
				curve_speed: null,
			};
	return { entry, ...(previous ? { previous } : {}) };
}
