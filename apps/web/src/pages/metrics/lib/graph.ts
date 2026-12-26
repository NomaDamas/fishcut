// The geometry of the 영상별 graph: a bar a video from the 평소 line on a log scale, a small gap between days, and which
// day labels and best videos have room. Pure; the drawing is `ui/VideoGraph.tsx`. Heights are px, places across are
// fractions of the plot's width.

/** Up to this many places across, the bars are wide enough for their pictures and numbers. */
export const FEW_PLACES = 27;
/** The most a bar goes from the line, in tenfolds. */
const DECADES = 3.2;

export type GraphScale = {
	few: boolean;
	/** The 평소 line from the top of the plot. */
	zero: number;
	/** The height of a tenfold. */
	step: number;
	/** The most a bar goes under the line: the pictures or the day labels are there. */
	below: number;
};
export const graphScale = (places: number): GraphScale =>
	places <= FEW_PLACES
		? { few: true, zero: 138, step: 34, below: 50 }
		: { few: false, zero: 198, step: 40, below: 78 };

/** A bar of this many times 평소: where it starts from the top and how tall it is. A real 0 goes all the way down. */
export function barBox(
	multiple: number,
	{ zero, step, below }: GraphScale,
): { top: number; height: number; under: boolean } {
	const under = multiple < 1;
	const tall = Math.max(
		2,
		Math.min(DECADES, Math.abs(Math.log10(multiple))) * step,
	);
	const height = Math.min(tall, under ? below : DECADES * step);
	return { top: under ? zero : zero - height, height, under };
}

/** The lines across: 평소 and the tenfolds around it, the lowest one without a word. */
export function gridLines({
	few,
	zero,
	step,
}: GraphScale): { y: number; label: string; base: boolean }[] {
	const lines: [number, string][] = [
		[3, "1,000배"],
		[2, "100배"],
		[1, "10배"],
		[0, "평소"],
		[-1, "10분의 1"],
	];
	if (!few) lines.push([-2, ""]);
	return lines.map(([decade, label]) => ({
		y: zero - decade * step,
		label,
		base: decade === 0,
	}));
}

/**
 * A place for each video, oldest first, with a gap between days: each video's left edge and each day's start and middle,
 * in places of `places`.
 */
export function videoPlaces(days: readonly string[]): {
	places: number;
	left: number[];
	days: { day: string; from: number; mid: number }[];
} {
	const gap = days.length > 60 ? 1.4 : 0.7;
	const runs: { day: string; start: number; end: number }[] = [];
	let at = 0;
	const left = days.map((day) => {
		const run = runs.at(-1);
		if (run?.day !== day) {
			if (run) at += gap;
			runs.push({ day, start: at, end: at });
		}
		const own = at;
		at += 1;
		const last = runs.at(-1);
		if (last) last.end = at;
		return own;
	});
	return {
		places: at || 1,
		left,
		days: runs.map((run, i) => ({
			day: run.day,
			from: Math.max(0, run.start - (i ? gap / 2 : 0)),
			mid: (run.start + run.end) / 2,
		})),
	};
}

/** The days whose label does not run into the one before it, `apart` of the plot's width between two labels. */
export function labelledDays(
	days: readonly { day: string; mid: number }[],
	places: number,
	apart = 0.058,
): ReadonlySet<string> {
	const shown = new Set<string>();
	let edge = -1;
	for (const { day, mid } of days)
		if (mid / places - edge > apart) {
			shown.add(day);
			edge = mid / places;
		}
	return shown;
}

/** The videos whose picture stands over their bar when there are many: the best five at 10배 or more, apart from each other. */
export function topPlaces(
	bars: readonly { multiple: number | undefined; mid: number }[],
	places: number,
): number[] {
	const picked: number[] = [];
	const best = bars
		.map((bar, i) => ({ ...bar, i }))
		.sort((a, b) => (b.multiple ?? 0) - (a.multiple ?? 0));
	for (const bar of best) {
		if (picked.length === 5 || (bar.multiple ?? 0) < 10) break;
		if (
			picked.every(
				(i) => Math.abs((bars[i]?.mid ?? 0) - bar.mid) / places > 0.062,
			)
		)
			picked.push(bar.i);
	}
	return picked;
}

/** A line of values in a box, oldest first (the 추이 of a video). */
export function linePoints(
	values: readonly number[],
	width: number,
	height: number,
): string {
	const max = Math.max(...values);
	const min = Math.min(...values);
	const span = max - min || 1;
	return values
		.map((value, i) => {
			const x =
				values.length === 1 ? width / 2 : (i / (values.length - 1)) * width;
			const y = height - 2 - ((value - min) / span) * (height - 4);
			return `${x.toFixed(1)},${y.toFixed(1)}`;
		})
		.join(" ");
}
