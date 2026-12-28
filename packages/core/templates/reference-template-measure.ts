// What a 레퍼런스 템플릿 (glossary, #2540) takes from the 분석 기록 by code: the subtitle's place, look and line count,
// and the cut pace. Each value comes out only with enough evidence in the record, else a reason why not. The record's
// texts decide nothing here except which readings are one subtitle (`groupCaptions`, as the 재현 초안 groups them).
// Pure: no files, processes or documents.
import type {
	RecordCaption,
	RecordShot,
} from "../providers/reference/analysis-record.ts";
import { REMAKE_RULES } from "../remake/plan.ts";
import {
	type CaptionGroup,
	fillDistance,
	groupCaptions,
	mainFill,
} from "../remake/text-groups.ts";

/**
 * One video is one sample: a limit measured on it is widened to `low` x .. `high` x of the measurement, and is never
 * used as both ends.
 */
export const SINGLE_SAMPLE_RANGE = { low: 0.7, high: 1.3 } as const;

/** How much of the record it takes to believe a value. */
export const MEASURE_RULES = {
	/** Fewer cuts, subtitle texts or sound effects than this say nothing about how the video is made. */
	min_count: 3,
	/** A text on screen this share of the video or longer is a fixed title or watermark, not a subtitle. */
	persistent_share: 0.6,
	/** Subtitle centres this close (share of the picture height) are one place. */
	band: 0.05,
	/** A place, a line count, a colour, an outline or a box holds only when this share of the subtitle time has it. */
	min_share: 0.5,
	max_lines: 3,
} as const;

export interface MeasuredSubtitle {
	/** Centre of the subtitle block, share of the picture height. */
	readonly center_y?: number;
	readonly lines?: number;
	/** Height of one line, share of the picture height. */
	readonly line_height?: number;
	readonly fill?: string;
	/** `ratio`: the outline's outer thickness as a share of the line height. */
	readonly outline?: { readonly color: string; readonly ratio: number };
	readonly box?: string;
}

/** A value that did not come over into the template, and why. */
export interface NotCarried {
	readonly what: string;
	readonly reason: string;
}

interface Weighed<T> {
	readonly value: T;
	readonly weight: number;
}

function median(items: readonly Weighed<number>[]): number | undefined {
	const sorted = [...items].sort((a, b) => a.value - b.value);
	const half = sorted.reduce((sum, x) => sum + x.weight, 0) / 2;
	let seen = 0;
	for (const x of sorted) {
		seen += x.weight;
		if (seen >= half) return x.value;
	}
	return undefined;
}

const HEX = /^#[0-9a-f]{6}$/i;
const onScreen = (c: RecordCaption) => c.end_us - c.start_us;

/** The colour most of the subtitle time has (`pick` reads one of a caption's colours), or undefined. */
function mainColour(
	items: readonly CaptionGroup[],
	pick: (c: CaptionGroup) => string | null,
): string | undefined {
	const tolerance = REMAKE_RULES.text.fill_tolerance;
	const painted = items.map((c) => ({
		...c,
		style: { ...c.style, fill: pick(c) },
	}));
	const main = mainFill(painted, tolerance);
	if (!main || !HEX.test(main)) return undefined;
	const total = painted.reduce((sum, c) => sum + onScreen(c), 0);
	const agreeing = painted
		.filter((c) => fillDistance(main, c.style.fill) <= tolerance)
		.reduce((sum, c) => sum + onScreen(c), 0);
	return agreeing >= total * MEASURE_RULES.min_share
		? main.toUpperCase()
		: undefined;
}

const centre = (c: CaptionGroup) =>
	c.bbox ? c.bbox.y + c.bbox.h / 2 : Number.NaN;

/** The subtitles of the reference, as one place: the texts of the position that holds the most subtitle time. */
function subtitleTexts(
	captions: readonly RecordCaption[],
	picture: { readonly width: number; readonly height: number },
	durationUs: number,
): { texts: CaptionGroup[] } | { reason: string } {
	if (captions.length === 0)
		return { reason: "the record holds no on-screen text" };
	const candidates = groupCaptions(
		captions,
		REMAKE_RULES.text,
		picture,
	).groups.filter(
		(c) =>
			c.kind === "subtitle" &&
			c.bbox &&
			onScreen(c) < durationUs * MEASURE_RULES.persistent_share,
	);
	if (candidates.length < MEASURE_RULES.min_count)
		return {
			reason: `the record holds ${candidates.length} subtitle texts after noise is dropped (at least ${MEASURE_RULES.min_count} needed)`,
		};
	const time = (list: readonly CaptionGroup[]) =>
		list.reduce((sum, c) => sum + onScreen(c), 0);
	let texts: CaptionGroup[] = [];
	for (const at of candidates) {
		const near = candidates.filter(
			(c) => Math.abs(centre(c) - centre(at)) <= MEASURE_RULES.band,
		);
		if (time(near) > time(texts)) texts = near;
	}
	if (
		texts.length < MEASURE_RULES.min_count ||
		time(texts) < time(candidates) * MEASURE_RULES.min_share
	)
		return {
			reason: "the subtitle texts do not keep one place in the picture",
		};
	return { texts };
}

export function measureSubtitle(
	captions: readonly RecordCaption[],
	picture: { readonly width: number; readonly height: number },
	durationUs: number,
): { found: MeasuredSubtitle; missing: NotCarried[] } {
	const got = subtitleTexts(captions, picture, durationUs);
	if ("reason" in got)
		return {
			found: {},
			missing: [{ what: "subtitle place and look", reason: got.reason }],
		};
	const { texts } = got;
	const missing: NotCarried[] = [];
	const weighed = (value: (c: CaptionGroup) => number) =>
		texts.map((c) => ({ value: value(c), weight: onScreen(c) }));

	const total = texts.reduce((sum, c) => sum + onScreen(c), 0);
	const counts = new Map<number, number>();
	for (const c of texts)
		counts.set(c.lines.length, (counts.get(c.lines.length) ?? 0) + onScreen(c));
	const [lines, held] = [...counts].sort(
		(a, b) => b[1] - a[1] || a[0] - b[0],
	)[0] as [number, number];
	const oneCount =
		lines >= 1 &&
		lines <= MEASURE_RULES.max_lines &&
		held >= total * MEASURE_RULES.min_share;
	if (!oneCount)
		missing.push({
			what: "subtitle line count",
			reason: "the subtitle texts have no usual number of lines",
		});

	const fill = mainColour(texts, (c) => c.style.fill);
	if (!fill)
		missing.push({
			what: "subtitle colour",
			reason: "no text colour was read on most of the subtitle time",
		});
	const outlineColour = mainColour(texts, (c) => c.style.stroke);
	const ratios = texts.filter((c) => c.style.stroke_ratio !== null);
	const ratio = median(
		ratios.map((c) => ({
			value: c.style.stroke_ratio as number,
			weight: onScreen(c),
		})),
	);
	const outline =
		outlineColour && ratio !== undefined && ratio > 0 && ratio <= 0.2
			? { color: outlineColour, ratio }
			: undefined;
	const box = mainColour(texts, (c) => c.style.box);
	if (!outline)
		missing.push({
			what: "subtitle outline",
			reason:
				"no outline colour and width were read on most of the subtitle time",
		});
	if (!box)
		missing.push({
			what: "subtitle background box",
			reason: "no box was read on most of the subtitle time",
		});

	return {
		found: {
			center_y: median(weighed(centre)),
			line_height: median(
				weighed(
					(c) =>
						c.line_height ?? (c.bbox?.h ?? 0) / Math.max(1, c.lines.length),
				),
			),
			...(oneCount ? { lines } : {}),
			...(fill ? { fill } : {}),
			...(outline ? { outline } : {}),
			...(box ? { box } : {}),
		},
		missing,
	};
}

/** The pace of the cuts, or undefined when there are too few to say. */
export function measureCuts(
	shots: readonly RecordShot[],
): { first_us: number; longest_us: number; mean_us: number } | undefined {
	if (shots.length < MEASURE_RULES.min_count) return undefined;
	const sorted = [...shots].sort((a, b) => a.start_us - b.start_us);
	const lengths = sorted.map((s) => s.end_us - s.start_us);
	return {
		first_us: (sorted[0] as RecordShot).end_us,
		longest_us: Math.max(...lengths),
		mean_us: lengths.reduce((sum, n) => sum + n, 0) / lengths.length,
	};
}
