// The draft's frame grid for times CapCut keeps on it (#1521).
//
// Evidence (CapCut 9.x drafts at 30 fps, 2012 timeline times of video and text 조각): `target_timerange.start` and
// `.duration` of video, photo and text 조각 sit on the grid in 98-99% of the cases (video 538 of 549, text 451 of
// 456), stored as `floor(frame * 1e6 / fps)` (1/30 s = 33333, 7.3666667 s = 7366666). Audio 조각 are not held to it
// (141 of 183 starts), and `source_timerange` is a position in the media, not on the timeline (467 of 549 on the
// grid), so neither is snapped. A time Fishcut wrote off the grid (6.188 s, 7.361 s) came back from CapCut's next save
// as 6.2 s and 7.366666 s.
import type { VideoDocument } from "../document/types.ts";

type Fps = VideoDocument["canvas"]["fps"];

/** CapCut stores frame k as G(k) = floor(k * 1e6 * den / num). Find a bound among those stored integers. */
function storedBoundary(
	us: number,
	fps: Fps,
	direction: "floor" | "ceil" | "nearest",
): number {
	if (
		!Number.isSafeInteger(fps.num) ||
		!Number.isSafeInteger(fps.den) ||
		fps.num <= 0 ||
		fps.den <= 0 ||
		!Number.isFinite(us)
	)
		return us;
	// Dividing by a non-integral speed can put an exact whole µs a fraction of an ulp below it.
	if (Math.abs(us) > Number.MAX_SAFE_INTEGER)
		throw new RangeError("frame grid time exceeds the safe integer range");
	const rounded = Math.round(us);
	const whole =
		Math.abs(us - rounded) <= Math.min(1e-6, Math.abs(us) * Number.EPSILON)
			? rounded
			: us;
	const numerator = BigInt(fps.num);
	const period = 1_000_000n * BigInt(fps.den);
	const divFloor = (a: bigint, b: bigint) =>
		a >= 0n ? a / b : -((-a + b - 1n) / b);
	let k: bigint;
	if (direction === "nearest") {
		// An integral time uses exact rounding, including ties toward positive infinity.
		k = Number.isInteger(whole)
			? divFloor(2n * BigInt(whole) * numerator + period, 2n * period)
			: BigInt(Math.round((whole * (fps.num / fps.den)) / 1e6));
	} else if (direction === "floor") {
		// G(k) <= t iff k*period < (floor(t)+1)*numerator.
		k = divFloor((BigInt(Math.floor(whole)) + 1n) * numerator - 1n, period);
	} else {
		// G(k) >= t iff k*period >= ceil(t)*numerator.
		k = -divFloor(-BigInt(Math.ceil(whole)) * numerator, period);
	}
	const result = Number(divFloor(k * period, numerator));
	if (!Number.isSafeInteger(result))
		throw new RangeError("frame grid boundary exceeds the safe integer range");
	return result;
}

/** Nearest frame, stored as its floored whole microsecond as in the draft. */
export function snapToFrameGrid(us: number, fps: Fps): number {
	return storedBoundary(us, fps, "nearest");
}

/** Latest stored frame boundary at or before us, including already-stored floored boundaries.
 * CapCut 9.8.0 save at 30 fps: audio lengths 0.145011 -> 0.133333, 2.047007 -> 2.033333, 2.0 -> 2.0 s. */
export function floorToFrameGrid(us: number, fps: Fps): number {
	return storedBoundary(us, fps, "floor");
}

/** Earliest stored frame boundary at or after us, including already-stored floored boundaries.
 * CapCut 9.8.0 save at 30 fps: audio starts 0.070 -> 0.100, 27.074 -> 27.100, 30.778 -> 30.800 s. */
export function ceilToFrameGrid(us: number, fps: Fps): number {
	return storedBoundary(us, fps, "ceil");
}

/** `1500000` -> `1.5s` style text of a shift, for the result: `+12ms`, `-3.333ms`. */
export function shiftText(deltaUs: number): string {
	const ms = deltaUs / 1000;
	const text = Number.isInteger(ms)
		? String(ms)
		: ms.toFixed(3).replace(/\.?0+$/, "");
	return `${deltaUs >= 0 ? "+" : ""}${text}ms`;
}
