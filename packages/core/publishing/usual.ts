// The arithmetic behind 평소 (glossary 평소), in a module of its own so that metrics-report.ts and watch-curve.ts share it
// without importing each other. Pure: the web imports it through both.

/** 평소 of a number needs this many videos that have it. */
export const USUAL_MIN_VIDEOS = 4;

/** The value `q` of the way up the sorted values (linear between the two around it); undefined for nothing. */
export function quantile(
	values: readonly number[],
	q: number,
): number | undefined {
	if (!values.length) return undefined;
	const sorted = [...values].sort((a, b) => a - b);
	const at = (sorted.length - 1) * q;
	const below = sorted[Math.floor(at)] ?? 0;
	const above = sorted[Math.ceil(at)] ?? 0;
	return below + (above - below) * (at - Math.floor(at));
}

/** The one in the middle, or the mean of the two there; undefined for nothing. */
export const median = (values: readonly number[]): number | undefined =>
	quantile(values, 0.5);
