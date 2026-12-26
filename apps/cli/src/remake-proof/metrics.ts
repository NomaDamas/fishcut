// Pure metric functions of the remake Proof. No file, process or daemon: plain numbers in, numbers out, so a test can
// feed synthetic data. Times are integer microseconds.

function pearsonAt(
	a: ArrayLike<number>,
	aStart: number,
	b: ArrayLike<number>,
	bStart: number,
	n: number,
): number {
	if (n === 0) return 0;
	let ma = 0;
	let mb = 0;
	for (let i = 0; i < n; i++) {
		ma += a[aStart + i] as number;
		mb += b[bStart + i] as number;
	}
	ma /= n;
	mb /= n;
	let sab = 0;
	let saa = 0;
	let sbb = 0;
	for (let i = 0; i < n; i++) {
		const x = (a[aStart + i] as number) - ma;
		const y = (b[bStart + i] as number) - mb;
		sab += x * y;
		saa += x * x;
		sbb += y * y;
	}
	return saa === 0 || sbb === 0 ? 0 : sab / Math.sqrt(saa * sbb);
}

/** Pearson correlation of two sample arrays over their common length (0 when either is flat). */
export function pearson(a: ArrayLike<number>, b: ArrayLike<number>): number {
	return pearsonAt(a, 0, b, 0, Math.min(a.length, b.length));
}

export interface Lagged {
	/** Best normalised correlation inside the lag window. */
	readonly corr: number;
	/** Lag in samples at the best correlation: positive = `b` is late (its content is `lag` samples after `a`'s). */
	readonly lag: number;
}

/** Correlation of `a` against `b` shifted by every lag in [-maxLag, maxLag] samples; the best one wins. */
export function laggedCorrelation(
	a: ArrayLike<number>,
	b: ArrayLike<number>,
	maxLag: number,
): Lagged {
	let best: Lagged = { corr: Number.NEGATIVE_INFINITY, lag: 0 };
	for (let lag = -maxLag; lag <= maxLag; lag++) {
		// b[i + lag] against a[i]
		const aStart = Math.max(0, -lag);
		const bStart = Math.max(0, lag);
		const n = Math.min(a.length - aStart, b.length - bStart);
		if (n < 2) continue;
		const c = pearsonAt(a, aStart, b, bStart, n);
		if (c > best.corr) best = { corr: c, lag };
	}
	return best.corr === Number.NEGATIVE_INFINITY ? { corr: 0, lag: 0 } : best;
}

/** Mean of every `k` samples: the signal kept below `rate / (2k)`. */
export function poolMean(x: ArrayLike<number>, k: number): Float32Array {
	const out = new Float32Array(Math.floor(x.length / k));
	for (let i = 0; i < out.length; i++) {
		let sum = 0;
		for (let j = 0; j < k; j++) sum += x[i * k + j] as number;
		out[i] = sum / k;
	}
	return out;
}

/**
 * Correlation of two sounds in their low band (`poolMean` of `k` samples) outside the given spans (seconds, which are
 * set to silence in both): a short loud sound effect cannot carry it, so it scores the music underneath. The best lag
 * within `maxLagMs` wins, as in `laggedCorrelation`.
 */
export function lowBandCorrelation(
	a: ArrayLike<number>,
	b: ArrayLike<number>,
	o: {
		rate: number;
		k: number;
		skip: readonly (readonly [number, number])[];
		maxLagMs: number;
	},
): number {
	const pa = poolMean(a, o.k);
	const pb = poolMean(b, o.k);
	const per = o.rate / o.k;
	for (const [from, to] of o.skip) {
		const i0 = Math.max(0, Math.floor(from * per));
		const i1 = Math.min(pa.length, pb.length, Math.ceil(to * per));
		for (let i = i0; i < i1; i++) {
			pa[i] = 0;
			pb[i] = 0;
		}
	}
	return laggedCorrelation(pa, pb, Math.round((o.maxLagMs / 1000) * per)).corr;
}

export interface TimedMatch {
	readonly event: number;
	readonly placed: number;
	readonly error_us: number;
}

/**
 * One-to-one match of analysed event times to placed times: the closest pairs first, each side used once. An event
 * with no placed time within `tolUs` is missing; a placed time no event took is extra.
 */
export function matchTimes(
	events: readonly number[],
	placed: readonly number[],
	tolUs: number,
): {
	matches: TimedMatch[];
	missing: number[];
	extra: number[];
	maxErrorUs: number;
} {
	const pairs: TimedMatch[] = [];
	events.forEach((e, event) => {
		placed.forEach((p, index) => {
			const error = Math.abs(p - e);
			if (error <= tolUs) pairs.push({ event, placed: index, error_us: error });
		});
	});
	pairs.sort((x, y) => x.error_us - y.error_us || x.event - y.event);
	const usedEvent = new Set<number>();
	const usedPlaced = new Set<number>();
	const matches: TimedMatch[] = [];
	for (const p of pairs) {
		if (usedEvent.has(p.event) || usedPlaced.has(p.placed)) continue;
		usedEvent.add(p.event);
		usedPlaced.add(p.placed);
		matches.push(p);
	}
	return {
		matches,
		missing: events.map((_, i) => i).filter((i) => !usedEvent.has(i)),
		extra: placed.map((_, i) => i).filter((i) => !usedPlaced.has(i)),
		maxErrorUs: matches.reduce((m, x) => Math.max(m, x.error_us), 0),
	};
}

/** `#rrggbb` -> [r,g,b] 0..255, undefined for anything else. */
export function rgb(
	hex: string | null | undefined,
): [number, number, number] | undefined {
	const m = /^#([0-9a-f]{6})$/i.exec(hex ?? "");
	if (!m?.[1]) return undefined;
	const n = Number.parseInt(m[1], 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Euclidean RGB distance 0..441; Infinity when either colour is unreadable. */
export function colourDistance(
	a: string | null | undefined,
	b: string | null | undefined,
): number {
	const x = rgb(a);
	const y = rgb(b);
	if (!x || !y) return Number.POSITIVE_INFINITY;
	return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** Text compared without row separators (`/` of the record, newline in a draft) and spacing. */
export const normaliseText = (t: string): string =>
	t.replace(/[\s/]+/g, "").toLowerCase();

export interface CaptionIn {
	readonly start_us: number;
	readonly end_us: number;
	readonly text: string;
	/** Centre of the box in 0..1 of the picture (y down), null when the record has no box. */
	readonly centre: { x: number; y: number } | null;
	readonly fill: string | null;
	readonly stroke: string | null;
	readonly anim_in: string | null;
}

export interface TextCoverage {
	/** OCR readings in the analysis. */
	readonly readings: number;
	/** Readings a text 조각 holds. */
	readonly in_texts: number;
	/** Readings the summary drops with a reason. */
	readonly dropped: number;
	/** Readings neither held nor dropped with a reason. */
	readonly unaccounted: readonly string[];
	/** Readings held or dropped more than once. */
	readonly twice: readonly string[];
}

/**
 * Every OCR reading of the analysis is held by exactly one text 조각 of the summary or dropped there with a reason
 * (#1488): joining readings into one text or dropping noise never loses one silently.
 */
export function textCoverage(
	readingIds: readonly string[],
	texts: readonly {
		readonly caption_id: string;
		readonly caption_ids?: readonly string[];
	}[],
	skipped: readonly {
		readonly what: string;
		readonly id: string;
		readonly reason: string;
	}[],
): TextCoverage {
	const seen = new Map<string, number>();
	const count = (id: string) => seen.set(id, (seen.get(id) ?? 0) + 1);
	let inTexts = 0;
	let dropped = 0;
	for (const t of texts)
		for (const id of t.caption_ids ?? [t.caption_id]) {
			count(id);
			inTexts++;
		}
	for (const s of skipped)
		if (s.what === "text" && s.reason.trim() !== "") {
			count(s.id);
			dropped++;
		}
	return {
		readings: readingIds.length,
		in_texts: inTexts,
		dropped,
		unaccounted: readingIds.filter((id) => !seen.has(id)),
		twice: readingIds.filter((id) => (seen.get(id) ?? 0) > 1),
	};
}

export interface TextOut {
	readonly at_us: number;
	readonly duration_us: number;
	readonly text: string;
	/** Core position units: -1..1 of the picture, y down. */
	readonly x: number;
	readonly y: number;
	readonly colour: string | null;
	readonly stroke_width: number;
	readonly anim_in: string | null;
}

export interface TextTolerance {
	readonly frame_us: number;
	readonly frames: number;
	readonly position: number;
	readonly colour: number;
}

export interface TextScore {
	readonly captions: number;
	readonly texts: number;
	readonly matched: number;
	readonly time_ok: number;
	readonly position_ok: number;
	readonly position_checked: number;
	readonly colour_ok: number;
	readonly colour_checked: number;
	readonly stroke_ok: number;
	readonly stroke_checked: number;
	readonly anim_ok: number;
	readonly anim_checked: number;
	readonly max_dstart_us: number;
	readonly max_dend_us: number;
	readonly max_position_err: number;
	readonly max_colour_err: number;
}

/** Each caption takes the unused text 조각 with the same words whose start is closest; then the criteria are counted. */
export function scoreText(
	captions: readonly CaptionIn[],
	texts: readonly TextOut[],
	tol: TextTolerance,
): TextScore {
	const used = new Set<number>();
	let s: TextScore = {
		captions: captions.length,
		texts: texts.length,
		matched: 0,
		time_ok: 0,
		position_ok: 0,
		position_checked: 0,
		colour_ok: 0,
		colour_checked: 0,
		stroke_ok: 0,
		stroke_checked: 0,
		anim_ok: 0,
		anim_checked: 0,
		max_dstart_us: 0,
		max_dend_us: 0,
		max_position_err: 0,
		max_colour_err: 0,
	};
	const limit = tol.frames * tol.frame_us;
	for (const c of captions) {
		let pick = -1;
		let bestGap = Number.POSITIVE_INFINITY;
		texts.forEach((t, i) => {
			if (used.has(i) || normaliseText(t.text) !== normaliseText(c.text))
				return;
			const gap = Math.abs(t.at_us - c.start_us);
			if (gap < bestGap) {
				bestGap = gap;
				pick = i;
			}
		});
		if (pick < 0) continue;
		used.add(pick);
		const t = texts[pick] as TextOut;
		const dStart = Math.abs(t.at_us - c.start_us);
		const dEnd = Math.abs(t.at_us + t.duration_us - c.end_us);
		s = {
			...s,
			matched: s.matched + 1,
			time_ok: s.time_ok + (dStart <= limit && dEnd <= limit ? 1 : 0),
			max_dstart_us: Math.max(s.max_dstart_us, dStart),
			max_dend_us: Math.max(s.max_dend_us, dEnd),
		};
		if (c.centre) {
			const err = Math.hypot(
				t.x - (c.centre.x * 2 - 1),
				t.y - (c.centre.y * 2 - 1),
			);
			s = {
				...s,
				position_checked: s.position_checked + 1,
				position_ok: s.position_ok + (err <= tol.position ? 1 : 0),
				max_position_err: Math.max(s.max_position_err, err),
			};
		}
		if (c.fill) {
			const err = colourDistance(c.fill, t.colour);
			s = {
				...s,
				colour_checked: s.colour_checked + 1,
				colour_ok: s.colour_ok + (err <= tol.colour ? 1 : 0),
				max_colour_err: Math.max(
					s.max_colour_err,
					Number.isFinite(err) ? err : 999,
				),
			};
		}
		if (c.stroke) {
			s = {
				...s,
				stroke_checked: s.stroke_checked + 1,
				stroke_ok: s.stroke_ok + (t.stroke_width > 0 ? 1 : 0),
			};
		}
		if (c.anim_in) {
			s = {
				...s,
				anim_checked: s.anim_checked + 1,
				anim_ok: s.anim_ok + (t.anim_in ? 1 : 0),
			};
		}
	}
	return s;
}

export interface CutIn {
	readonly index: number;
	readonly method: string;
	/**
	 * The method the remake's own rule (`decideMethod` of @fishcut/core/remake: a method file, then the default by
	 * the kind `readCut` reads, a 판독 answer's where that settles it) gives this cut; null when a method file chose it (a person's choice, any of the
	 * two methods is right as long as it says why).
	 */
	readonly expected: "previz" | "harness" | null;
	/** False: the summary gives no reason, or a different decider than the rule finds; counted as a wrong method. */
	readonly explained: boolean;
}

export function inventoryCuts(cuts: readonly CutIn[]): {
	counts: Record<string, number>;
	placeholders: number[];
	wrong_method: number[];
} {
	const counts: Record<string, number> = {};
	const placeholders: number[] = [];
	const wrong: number[] = [];
	for (const c of cuts) {
		counts[c.method] = (counts[c.method] ?? 0) + 1;
		if (c.method !== "harness" && c.method !== "previz")
			placeholders.push(c.index);
		else if (!c.explained || (c.expected !== null && c.method !== c.expected))
			wrong.push(c.index);
	}
	return { counts, placeholders, wrong_method: wrong };
}
