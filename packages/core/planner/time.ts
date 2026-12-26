// Frame and sample snapping. Document times are integer microseconds; frames and audio samples are derived
// here with exact integer arithmetic, so frame k always maps to the same microsecond and back, at any length
// (no accumulated float error: 30 fps is 33333.33 µs per frame, 30000/1001 fps is 33366.67 µs).
//
// Rule: frame k starts at ceil(k * 1e6 * den / num) µs, the first whole microsecond inside the frame. A time t
// belongs to frame floor(t * num / (1e6 * den)). The planner samples frame k at its start time.

export interface Fps {
	readonly num: number;
	readonly den: number;
}

const US = 1_000_000;

/** floor(a / b) for safe integers a >= 0, b > 0, exact even where a / b rounds in floating point. */
function floorDiv(a: number, b: number): number {
	let q = Math.floor(a / b);
	let r = a - q * b;
	while (r < 0) {
		q--;
		r += b;
	}
	while (r >= b) {
		q++;
		r -= b;
	}
	return q;
}

function safe(value: number, what: string): number {
	if (!Number.isSafeInteger(value))
		throw new RangeError(`${what} (${value}) is beyond exact integer range`);
	return value;
}

/** Whether this stored rate can label frames with distinct, exactly representable microsecond boundaries. */
export function isFrameRateRenderable(fps: Fps): boolean {
	return (
		Number.isSafeInteger(fps.num) &&
		fps.num > 0 &&
		Number.isSafeInteger(fps.den) &&
		fps.den > 0 &&
		Number.isSafeInteger(US * fps.den) &&
		fps.num <= US * fps.den
	);
}

function framePeriodNumerator(fps: Fps): number {
	if (!isFrameRateRenderable(fps))
		throw new RangeError(
			fps.num > US * fps.den
				? "frame rate exceeds the microsecond clock (1000000 fps)"
				: "frame rate needs a positive integer fraction with a representable microsecond period",
		);
	return US * fps.den;
}

/** ceil(a / b) for nonnegative integer a, without adding b to a near the safe-integer limit. */
function ceilDiv(a: number, b: number): number {
	return a === 0 ? 0 : floorDiv(a - 1, b) + 1;
}

/** First microsecond of frame k (k >= 0). */
export function frameStartUs(k: number, fps: Fps): number {
	const period = framePeriodNumerator(fps);
	return ceilDiv(safe(k * period, "frame time"), fps.num);
}

/** Frame that contains time t (t >= 0). */
export function frameAtUs(t: number, fps: Fps): number {
	const period = framePeriodNumerator(fps);
	return floorDiv(safe(t * fps.num, "time"), period);
}

/** Number of frames whose start lies before `durationUs`. */
export function frameCount(durationUs: number, fps: Fps): number {
	return durationUs <= 0 ? 0 : frameAtUs(durationUs - 1, fps) + 1;
}

/** First audio sample at or after time t, at `rate` Hz. */
export function sampleAtOrAfterUs(t: number, rate: number): number {
	return ceilDiv(safe(t * rate, "time"), US);
}

/** Time of sample s at `rate` Hz, in (fractional) microseconds. */
export function sampleTimeUs(s: number, rate: number): number {
	return (s * US) / rate;
}
