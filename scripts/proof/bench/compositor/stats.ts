// Timing helpers shared by both candidates (runs in the Electron page and in bun).

export interface Quantiles {
	p50: number;
	p95: number;
	max: number;
	mean: number;
}

export function quantiles(xs: number[]): Quantiles {
	const s = [...xs].sort((a, b) => a - b);
	const q = (p: number) =>
		s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] ?? 0;
	return {
		p50: round2(q(0.5)),
		p95: round2(q(0.95)),
		max: round2(s[s.length - 1] ?? 0),
		mean: round2(xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)),
	};
}

export function round2(x: number): number {
	return Math.round(x * 100) / 100;
}

export interface Throughput {
	/** Frames rendered as fast as possible, after one warm-up frame. */
	frames: number;
	fps: number;
	frameMs: Quantiles;
	warmupMs: number;
}

/** Renders `total` frames back to back; the first call is reported separately as warm-up. */
export async function throughput(
	total: number,
	render: (n: number) => Promise<void>,
): Promise<Throughput> {
	const w = performance.now();
	await render(0);
	const warmupMs = performance.now() - w;
	const times: number[] = [];
	const t0 = performance.now();
	for (let n = 1; n <= total; n++) {
		const s = performance.now();
		await render(n);
		times.push(performance.now() - s);
	}
	const elapsed = performance.now() - t0;
	return {
		frames: total,
		fps: round2((total / elapsed) * 1000),
		frameMs: quantiles(times),
		warmupMs: round2(warmupMs),
	};
}

export interface Paced {
	/** Frames played on a real-time clock at `fps`. */
	frames: number;
	fps: number;
	/** Frames finished after their presentation deadline (would be dropped or shown late). */
	late: number;
	worstLateMs: number;
}

/**
 * Real-time playback: frame n must be ready by t0 + (n + 1) / fps. The loop waits for the next tick when it
 * is early and carries on when it is late (a late frame is counted, not skipped, so lateness is not hidden).
 */
export async function paced(
	total: number,
	fps: number,
	render: (n: number) => Promise<void>,
): Promise<Paced> {
	const period = 1000 / fps;
	await render(0); // warm-up, not on the clock
	let late = 0;
	let worst = 0;
	const t0 = performance.now();
	for (let n = 1; n <= total; n++) {
		await render(n);
		const deadline = t0 + n * period;
		const now = performance.now();
		if (now > deadline) {
			late++;
			worst = Math.max(worst, now - deadline);
		} else {
			await new Promise((r) => setTimeout(r, deadline - now));
		}
	}
	return { frames: total, fps, late, worstLateMs: round2(worst) };
}
