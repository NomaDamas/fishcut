// Read-only queries over a document. Writes go through commands.
import {
	type Asset,
	type Note,
	type NoteAnchor,
	REFERENCE_KIND,
	type ScriptLine,
	type Segment,
	type Timing,
	type Track,
	type VideoDocument,
} from "./types.ts";

/** Time order, for `sort`: segments, notes and keyframes all start at `at_us`. */
export const byStart = (
	a: { readonly at_us: number },
	b: { readonly at_us: number },
): number => a.at_us - b.at_us;

/** Where a segment ends, in µs. */
export const endOf = (s: Pick<Segment, "at_us" | "duration_us">): number =>
	s.at_us + s.duration_us;

/** End of the last segment on any track, in µs. The duration is derived, never stored. */
export function documentDuration(doc: VideoDocument): number {
	let end = 0;
	for (const track of doc.tracks)
		for (const s of track.segments) end = Math.max(end, endOf(s));
	return end;
}

export function findAsset(doc: VideoDocument, id: string): Asset | undefined {
	return doc.assets.find((m) => m.id === id);
}

export function findSegment(
	doc: VideoDocument,
	id: string,
):
	| { readonly track: Track; readonly segment: Segment; readonly index: number }
	| undefined {
	for (const track of doc.tracks) {
		const index = track.segments.findIndex((s) => s.id === id);
		const segment = track.segments[index];
		if (segment) return { track, segment, index };
	}
	return undefined;
}

/** Visual tracks from bottom to top (draw order). */
export function visualTracksInDrawOrder(doc: VideoDocument): Track[] {
	return doc.tracks
		.filter((t) => t.type === "visual")
		.sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0));
}

/** Freeze every object and array in place, for tests and debug builds that want the convention enforced. */
export function deepFreeze<T>(value: T): T {
	if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const child of Object.values(value)) deepFreeze(child);
	}
	return value;
}

/** Where a script line sits on the timeline, and how that time is known. */
export interface LineSpan {
	readonly start_us: number;
	readonly end_us: number;
	/** measured: from the words' aligned times; estimated: from the segments bound to its words (planned). */
	readonly timing: Timing;
}

/** Segments bound (anchors) to any word of the line, in timeline order. */
export function segmentsOfLine(
	doc: VideoDocument,
	line: ScriptLine,
): { readonly track: Track; readonly segment: Segment }[] {
	const words = new Set(line.words.map((w) => w.id));
	const out: { track: Track; segment: Segment }[] = [];
	for (const track of doc.tracks)
		for (const segment of track.segments) {
			const a = segment.anchors;
			if (
				(a?.start && words.has(a.start.word_id)) ||
				(a?.end && words.has(a.end.word_id))
			)
				out.push({ track, segment });
		}
	return out.sort((x, y) => x.segment.at_us - y.segment.at_us);
}

/**
 * The line's time: its measured words when it has any, else the segments bound to its words (planned times),
 * else undefined (no time yet). One source for the review list and for notes anchored to a line.
 */
export function lineSpan(
	doc: VideoDocument,
	line: ScriptLine,
): LineSpan | undefined {
	let start = Number.POSITIVE_INFINITY;
	let end = Number.NEGATIVE_INFINITY;
	for (const w of line.words)
		if (w.start_us !== undefined && w.end_us !== undefined) {
			start = Math.min(start, w.start_us);
			end = Math.max(end, w.end_us);
		}
	if (start !== Number.POSITIVE_INFINITY)
		return { start_us: start, end_us: end, timing: "measured" };
	for (const { segment } of segmentsOfLine(doc, line)) {
		start = Math.min(start, segment.at_us);
		end = Math.max(end, endOf(segment));
	}
	if (start === Number.POSITIVE_INFINITY) return undefined;
	return { start_us: start, end_us: end, timing: "estimated" };
}

/**
 * Start of what a note anchor follows: the segment's start or the line's start. `missing` when the target
 * is gone, `undefined` start when the line has no time yet.
 */
export function anchorStart(
	doc: VideoDocument,
	anchor: Omit<NoteAnchor, "offset_us">,
): { readonly missing: true } | { readonly start_us: number | undefined } {
	if (anchor.segment_id !== undefined) {
		const found = findSegment(doc, anchor.segment_id);
		if (found) return { start_us: found.segment.at_us };
		// A compound asset can be played by several outer segments. Its inner clock has no single project time.
		const nested = doc.assets.some((asset) =>
			asset.timeline?.tracks.some((track) =>
				track.segments.some((s) => s.id === anchor.segment_id),
			),
		);
		return nested ? { start_us: undefined } : { missing: true };
	}
	const line = doc.script.lines.find((l) => l.id === anchor.line_id);
	if (!line) return { missing: true };
	return { start_us: lineSpan(doc, line)?.start_us };
}

/** The references of the project (glossary 레퍼런스): assets of kind REFERENCE_KIND, in the order they were added. */
export function referenceAssets(doc: VideoDocument): Asset[] {
	return doc.assets.filter((m) => m.kind === REFERENCE_KIND);
}

/** The two parts a 소리 분리 (glossary) gives a reference, in the order the screen and the CLI list them. */
export const STEMS = ["vocals", "background"] as const;
export type Stem = (typeof STEMS)[number];

/** Screen words of the two parts (glossary 소리 분리). */
export const STEM_LABELS: { readonly [stem in Stem]: string } = {
	vocals: "말소리",
	background: "배경음",
};

/** What a 소리 분리 left on a reference (ReferenceKind `vocals_path`, `background_path`, `separated_with`), or undefined. */
export function referenceStems(
	asset: Asset,
):
	| ({ readonly [stem in Stem]: string } & { readonly separated_with: string })
	| undefined {
	const { vocals_path, background_path, separated_with } = asset.props;
	if (
		asset.kind !== REFERENCE_KIND ||
		typeof vocals_path !== "string" ||
		typeof background_path !== "string"
	)
		return undefined;
	return {
		vocals: vocals_path,
		background: background_path,
		separated_with: typeof separated_with === "string" ? separated_with : "",
	};
}

/** Notes on the timeline (not on a reference's own time). The review list, the review loop and the ruler read these. */
export function timelineNotes(doc: VideoDocument): Note[] {
	return (doc.notes ?? []).filter((n) => n.reference_id === undefined);
}

/** Notes on one reference's own time, oldest time first. */
export function referenceNotes(
	doc: VideoDocument,
	referenceId: string,
): Note[] {
	return (doc.notes ?? [])
		.filter((n) => n.reference_id === referenceId)
		.sort(byStart);
}

/** A note over a span (glossary 구간 노트): it has an end time after its start. */
export function isSpanNote(
	note: Note,
): note is Note & { readonly end_us: number } {
	return note.end_us !== undefined;
}

/** A note covers start..end (a note at one time covers its time) and falls in [from, to) when the two meet. */
function noteMeets(note: Note, from: number, to: number): boolean {
	return note.end_us === undefined
		? note.at_us >= from && note.at_us < to
		: note.at_us < to && note.end_us > from;
}

/** One side of a span compare: a range and the notes in it. */
export interface CompareRange {
	readonly start_us: number;
	readonly end_us: number;
	/** Other notes in the range, oldest time first (the compared span note is not among them). */
	readonly notes: readonly Note[];
}

export interface SpanCompare {
	/** The span note on the reference; its text is the hypothesis. */
	readonly note: Note & { readonly end_us: number };
	readonly reference: CompareRange & { readonly id: string };
	readonly timeline: CompareRange & {
		/** The timeline's length (documentDuration); the range may run past it. */
		readonly length_us: number;
		/** Script lines whose time meets the range, in script order. */
		readonly lines: readonly {
			readonly id: string;
			readonly text: string;
			readonly start_us: number;
			readonly end_us: number;
			readonly timing: Timing;
		}[];
		/** Segments that meet the range, in time order. */
		readonly segments: readonly {
			readonly id: string;
			readonly track_id: string;
			readonly asset_id: string;
			readonly at_us: number;
			readonly duration_us: number;
		}[];
	};
}

export type SpanCompareResult =
	| ({ readonly ok: true } & SpanCompare)
	| {
			readonly ok: false;
			readonly code: "not_found" | "not_a_span" | "bad_params";
			readonly message: string;
	  };

/**
 * A span compare (glossary 구간 비교): a reference's span note next to the same length of the timeline from
 * `timelineStartUs` (default: the span's own start, so the hook 0-3 s meets the timeline's 0-3 s). View data only;
 * nothing of it is stored. The screen plays both ranges together; the CLI prints this.
 */
export function spanCompare(
	doc: VideoDocument,
	noteId: string,
	timelineStartUs?: number,
): SpanCompareResult {
	const note = (doc.notes ?? []).find((n) => n.id === noteId);
	if (!note)
		return {
			ok: false,
			code: "not_found",
			message: `note "${noteId}" does not exist`,
		};
	if (!isSpanNote(note) || note.reference_id === undefined)
		return {
			ok: false,
			code: "not_a_span",
			message: `note "${noteId}" is not a span note on a reference (it needs reference_id and end_us)`,
		};
	const start = timelineStartUs ?? note.at_us;
	if (!Number.isSafeInteger(start) || start < 0)
		return {
			ok: false,
			code: "bad_params",
			message: `the timeline start must be a whole number of µs >= 0, not ${String(timelineStartUs)}`,
		};
	const end = start + (note.end_us - note.at_us);
	const referenceId = note.reference_id;
	const lines: SpanCompare["timeline"]["lines"][number][] = [];
	for (const line of doc.script.lines) {
		const span = lineSpan(doc, line);
		if (span && span.start_us < end && span.end_us > start)
			lines.push({ id: line.id, text: line.text, ...span });
	}
	const segments: SpanCompare["timeline"]["segments"][number][] = [];
	for (const track of doc.tracks)
		for (const s of track.segments)
			if (s.at_us < end && endOf(s) > start)
				segments.push({
					id: s.id,
					track_id: track.id,
					asset_id: s.asset_id,
					at_us: s.at_us,
					duration_us: s.duration_us,
				});
	segments.sort(byStart);
	return {
		ok: true,
		note,
		reference: {
			id: referenceId,
			start_us: note.at_us,
			end_us: note.end_us,
			notes: referenceNotes(doc, referenceId).filter(
				(n) => n.id !== note.id && noteMeets(n, note.at_us, note.end_us),
			),
		},
		timeline: {
			start_us: start,
			end_us: end,
			length_us: documentDuration(doc),
			notes: timelineNotes(doc)
				.filter((n) => noteMeets(n, start, end))
				.sort(byStart),
			lines,
			segments,
		},
	};
}
