export interface PixelParityMetrics {
	equal: boolean;
	psnr_db: number;
	mean_abs: number;
	max_abs: number;
}

/** Compare RGBA buffers without hiding length or colour-conversion errors. */
export function pixelParityMetrics(
	a: ArrayLike<number>,
	b: ArrayLike<number>,
): PixelParityMetrics {
	if (a.length !== b.length || a.length === 0)
		return {
			equal: false,
			psnr_db: 0,
			mean_abs: Number.POSITIVE_INFINITY,
			max_abs: 255,
		};
	let sumAbs = 0;
	let sumSquared = 0;
	let maxAbs = 0;
	for (let index = 0; index < a.length; index++) {
		const difference = Math.abs((a[index] ?? 0) - (b[index] ?? 0));
		sumAbs += difference;
		sumSquared += difference * difference;
		maxAbs = Math.max(maxAbs, difference);
	}
	const meanSquared = sumSquared / a.length;
	return {
		equal: sumSquared === 0,
		psnr_db:
			meanSquared === 0 ? 100 : 10 * Math.log10((255 * 255) / meanSquared),
		mean_abs: sumAbs / a.length,
		max_abs: maxAbs,
	};
}
