// Segment map: the timeline cut at every segment edge into intervals, each with the segments active in it
// (visual in draw order, audio in track order). A time lookup is a binary search. After an edit only the
// intervals touched by the changed segments and tracks are rebuilt (CapCut's buildClipSegments /
// rebuildSegment idea); `update(doc, changed_ids) ` must give the same intervals as `SegmentMap.build(doc)`.
import type { Segment, Track, VideoDocument } from "../document/index.ts";

export interface Interval {
	/** [start_us, end_us). */
	readonly start: number;
	readonly end: number;
	/** Segment ids on visual tracks, bottom layer first. */
	readonly visual: readonly string[];
	/** Segment ids on audio tracks, in document track order. */
	readonly audio: readonly string[];
}

export interface Placed {
	readonly segment: Segment;
	readonly track: Track;
	/** Index of the track in doc.tracks (audio order, tie-break). */
	readonly trackIndex: number;
}

interface Span {
	start: number;
	end: number;
}

function endOf(s: Segment): number {
	return s.at_us + s.duration_us;
}

const spanOf = (s: Segment): Span => ({ start: s.at_us, end: endOf(s) });

/** Cut `segs` (all overlapping [from, to)) into intervals clipped to [from, to). */
function cut(segs: readonly Placed[], from: number, to: number): Interval[] {
	const edges = new Set<number>([from, to]);
	for (const p of segs) {
		const a = p.segment.at_us;
		const b = endOf(p.segment);
		if (a > from && a < to) edges.add(a);
		if (b > from && b < to) edges.add(b);
	}
	const points = [...edges].sort((x, y) => x - y);
	// Sweep: segments sorted by start, an active set updated at each edge.
	const byStart = [...segs].sort((x, y) => x.segment.at_us - y.segment.at_us);
	const out: Interval[] = [];
	const active = new Set<Placed>();
	const activeIds = (visual: boolean, order: (p: Placed) => number) =>
		[...active]
			.filter((p) => (p.track.type === "visual") === visual)
			.sort((x, y) => order(x) - order(y))
			.map((p) => p.segment.id);
	let next = 0;
	for (let i = 0; i + 1 < points.length; i++) {
		const a = points[i] as number;
		const b = points[i + 1] as number;
		for (const p of active) if (endOf(p.segment) <= a) active.delete(p);
		while (next < byStart.length) {
			const p = byStart[next] as Placed;
			if (p.segment.at_us > a) break;
			if (endOf(p.segment) > a) active.add(p);
			next++;
		}
		if (active.size === 0) continue;
		out.push({
			start: a,
			end: b,
			visual: activeIds(true, (p) => p.track.layer ?? 0),
			audio: activeIds(false, (p) => p.trackIndex),
		});
	}
	return out;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** The ids of the tracks of `a` that `b` has too, in the order of `a`. */
function sharedTrackIds(a: readonly Track[], b: readonly Track[]): string[] {
	const there = new Set(b.map((t) => t.id));
	return a.map((t) => t.id).filter((id) => there.has(id));
}

function mergeable(a: Interval, b: Interval): boolean {
	return (
		a.end === b.start &&
		sameIds(a.visual, b.visual) &&
		sameIds(a.audio, b.audio)
	);
}

export class SegmentMap {
	private constructor(
		private doc: VideoDocument,
		private intervalList: Interval[],
		private placedById: Map<string, Placed>,
		private tracksById: Map<string, Track>,
	) {}

	static build(doc: VideoDocument): SegmentMap {
		const placed = new Map<string, Placed>();
		const tracks = new Map<string, Track>();
		let end = 0;
		doc.tracks.forEach((track, trackIndex) => {
			tracks.set(track.id, track);
			for (const segment of track.segments) {
				placed.set(segment.id, { segment, track, trackIndex });
				end = Math.max(end, endOf(segment));
			}
		});
		const intervals = cut([...placed.values()], 0, end);
		return new SegmentMap(doc, intervals, placed, tracks);
	}

	get document(): VideoDocument {
		return this.doc;
	}

	get intervals(): readonly Interval[] {
		return this.intervalList;
	}

	placed(id: string): Placed | undefined {
		return this.placedById.get(id);
	}

	track(id: string): Track | undefined {
		return this.tracksById.get(id);
	}

	/** End of the last interval (= document duration). */
	get duration(): number {
		return this.intervalList[this.intervalList.length - 1]?.end ?? 0;
	}

	/** Index of the interval containing t, or -1 (a gap or outside). `hint` speeds up sequential playback. */
	indexAt(t: number, hint = -1): number {
		const list = this.intervalList;
		const h = list[hint];
		if (h && h.start <= t && t < h.end) return hint;
		const n = list[hint + 1];
		if (n && n.start <= t && t < n.end) return hint + 1;
		let lo = 0;
		let hi = list.length - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			const iv = list[mid] as Interval;
			if (t < iv.start) hi = mid - 1;
			else if (t >= iv.end) lo = mid + 1;
			else return mid;
		}
		return -1;
	}

	at(t: number): Interval | undefined {
		return this.intervalList[this.indexAt(t)];
	}

	/** Intervals overlapping [from, to). */
	range(from: number, to: number): Interval[] {
		return to <= from
			? []
			: this.intervalList.slice(...this.overlapping(from, to));
	}

	/** The intervals overlapping [from, to) as list indexes: the first one and the one after the last. */
	private overlapping(from: number, to: number): [number, number] {
		const first = this.firstEndingAfter(from);
		let after = first;
		while ((this.intervalList[after]?.start ?? to) < to) after++;
		return [first, after];
	}

	/** Index of the first interval whose end is after t. */
	private firstEndingAfter(t: number): number {
		let lo = 0;
		let hi = this.intervalList.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if ((this.intervalList[mid] as Interval).end <= t) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}

	/**
	 * Apply an edit. `changedIds` are the ids a command reported (segments, tracks, assets, ...). Relies on
	 * structural sharing (an unchanged track is the same object), as commands guarantee. Returns the time spans
	 * that were rebuilt. Asset-only changes rebuild nothing (intervals hold segment ids, not assets).
	 */
	update(doc: VideoDocument, changedIds: Iterable<string>): Span[] {
		const changed = new Set(changedIds);
		const before = this.doc.tracks;
		// Audio order follows track order; if surviving tracks were reordered every interval may change.
		if (
			!sameIds(
				sharedTrackIds(before, doc.tracks),
				sharedTrackIds(doc.tracks, before),
			)
		) {
			const full = SegmentMap.build(doc);
			this.doc = doc;
			this.intervalList = full.intervalList;
			this.placedById = full.placedById;
			this.tracksById = full.tracksById;
			return [{ start: 0, end: full.duration }];
		}
		const placed = this.placedById;
		const dirty: Span[] = [];
		const fresh = new Set<string>();
		const takeOff = (old: Track, whole: boolean) => {
			for (const s of old.segments) {
				if (whole || changed.has(s.id)) dirty.push(spanOf(s));
				if (placed.get(s.id)?.track === old) placed.delete(s.id);
			}
		};
		const tracks = new Map<string, Track>();
		doc.tracks.forEach((track, trackIndex) => {
			tracks.set(track.id, track);
			const old = this.tracksById.get(track.id);
			if (old === track) {
				// Same object: only the index may have shifted (a track before it was added or removed).
				for (const segment of track.segments) {
					const p = placed.get(segment.id);
					if (p && p.trackIndex !== trackIndex)
						placed.set(segment.id, { segment, track, trackIndex });
				}
				return;
			}
			const headerChanged =
				!old ||
				changed.has(track.id) ||
				old.layer !== track.layer ||
				old.type !== track.type;
			if (old) takeOff(old, headerChanged);
			for (const segment of track.segments) {
				if (headerChanged || changed.has(segment.id)) {
					dirty.push(spanOf(segment));
					fresh.add(segment.id);
				}
				placed.set(segment.id, { segment, track, trackIndex });
			}
		});
		for (const [id, old] of this.tracksById)
			if (!tracks.has(id)) takeOff(old, true);
		this.doc = doc;
		this.tracksById = tracks;
		const spans = mergeSpans(dirty);
		for (const span of spans) this.rebuild(span.start, span.end, fresh);
		return spans;
	}

	/** Re-cut [from, to) from the segments there before (still placed) plus the changed ones now overlapping. */
	private rebuild(from: number, to: number, fresh: ReadonlySet<string>): void {
		const list = this.intervalList;
		const [i, j] = this.overlapping(from, to);
		// Widen to whole intervals so no surviving interval is cut.
		const a = Math.min(from, list[i]?.start ?? from);
		const b = Math.max(to, j > i ? (list[j - 1] as Interval).end : to);
		const there = list.slice(i, j).flatMap((iv) => [...iv.visual, ...iv.audio]);
		const ids = new Set([...there, ...fresh]);
		const segs: Placed[] = [];
		for (const id of ids) {
			const p = this.placedById.get(id);
			if (p && p.segment.at_us < b && endOf(p.segment) > a) segs.push(p);
		}
		const cutList = cut(segs, a, b);
		list.splice(i, j - i, ...cutList);
		// Merge across the splice edges where the old split was only an edge of a changed segment.
		for (const at of [i + cutList.length, i]) {
			const [left, right] = [list[at - 1], list[at]];
			if (left && right && mergeable(left, right))
				list.splice(at - 1, 2, { ...left, end: right.end });
		}
	}
}

function mergeSpans(spans: Span[]): Span[] {
	const sorted = spans
		.filter((s) => s.end > s.start)
		.sort((x, y) => x.start - y.start);
	const out: Span[] = [];
	for (const s of sorted) {
		const last = out[out.length - 1];
		if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
		else out.push({ ...s });
	}
	return out;
}
