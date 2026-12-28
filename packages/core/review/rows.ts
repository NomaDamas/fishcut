// The review list (glossary 검토 목록, #766): every script line with its time and the segments bound to its
// words, in script order. Read-only: it adds no stored data and changes nothing; the screen and the CLI read it.
import {
	type LineSpan,
	lineSpan,
	type Note,
	type ScriptLine,
	type Segment,
	segmentsOfLine,
	type Track,
	timelineNotes,
	type VideoDocument,
} from "../document/index.ts";

/**
 * Why a row cannot be trusted as is. The list shows these instead of guessing.
 * - no_time: the line has no aligned words and no segments bound to it
 * - estimated: only planned times (before narration is aligned)
 * - partial_alignment: some words have aligned times and some do not (the text changed after alignment)
 * - stale_segment: the line is aligned but a segment bound to it still has a planned time
 * - no_segment: no segment is bound to the line's words
 * - many_segments: more than one segment is bound; the row lists them all and picks none
 */
export type ReviewFlag =
	| "no_time"
	| "estimated"
	| "partial_alignment"
	| "stale_segment"
	| "no_segment"
	| "many_segments";

export interface ReviewSegment {
	readonly id: string;
	readonly kind: string;
	readonly track_id: string;
	readonly track_name: string;
	readonly at_us: number;
	readonly duration_us: number;
	readonly timing: Segment["timing"];
	/** Text content for a text segment, else the asset's name or kind. */
	readonly label: string;
}

export interface ReviewRow {
	readonly line_id: string;
	/** 1-based position in the script. */
	readonly index: number;
	readonly text: string;
	readonly span?: LineSpan;
	readonly segments: readonly ReviewSegment[];
	readonly flags: readonly ReviewFlag[];
	/** Notes anchored to this line or to one of its segments. */
	readonly note_ids: readonly string[];
}

function segmentLabel(doc: VideoDocument, segment: Segment): string {
	const asset = doc.assets.find((a) => a.id === segment.asset_id);
	const content = asset?.props.text;
	if (typeof content === "string" && content !== "") return content;
	return asset?.name ?? asset?.kind ?? segment.kind;
}

function flagsOf(
	line: ScriptLine,
	span: LineSpan | undefined,
	segments: readonly { readonly segment: Segment }[],
): ReviewFlag[] {
	const flags: ReviewFlag[] = [];
	const timed = line.words.filter((w) => w.start_us !== undefined).length;
	if (!span) flags.push("no_time");
	else if (span.timing === "estimated") flags.push("estimated");
	if (timed > 0 && timed < line.words.length) flags.push("partial_alignment");
	if (
		span?.timing === "measured" &&
		segments.some((s) => s.segment.timing === "estimated")
	)
		flags.push("stale_segment");
	if (segments.length === 0) flags.push("no_segment");
	else if (segments.length > 1) flags.push("many_segments");
	return flags;
}

function anchoredTo(
	notes: readonly Note[],
	lineId: string,
	segmentIds: ReadonlySet<string>,
): string[] {
	return notes
		.filter(
			(n) =>
				n.anchor?.line_id === lineId ||
				(n.anchor?.segment_id !== undefined &&
					segmentIds.has(n.anchor.segment_id)),
		)
		.map((n) => n.id);
}

export function reviewRows(doc: VideoDocument): ReviewRow[] {
	return doc.script.lines.map((line, i) => {
		const bound = segmentsOfLine(doc, line);
		const span = lineSpan(doc, line);
		const segments = bound.map(
			({ track, segment }: { track: Track; segment: Segment }) => ({
				id: segment.id,
				kind: segment.kind,
				track_id: track.id,
				track_name: track.name,
				at_us: segment.at_us,
				duration_us: segment.duration_us,
				timing: segment.timing,
				label: segmentLabel(doc, segment),
			}),
		);
		return {
			line_id: line.id,
			index: i + 1,
			text: line.text,
			...(span ? { span } : {}),
			segments,
			flags: flagsOf(line, span, bound),
			note_ids: anchoredTo(
				timelineNotes(doc),
				line.id,
				new Set(segments.map((s) => s.id)),
			),
		};
	});
}

/** Where selecting a row moves the playhead: the line start, else its first segment, else nowhere. */
export function rowSeekUs(row: ReviewRow): number | undefined {
	return row.span?.start_us ?? row.segments[0]?.at_us;
}
