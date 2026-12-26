// 크게 보이기 (glossary, #1672): a picture or clip on a frame's screen track shown over the frame's `regions.enlarged`
// instead of `regions.screen`. One place defines what counts as enlarged, so the title rule (title-span.ts), the
// command (segment.set_enlarged), the style check and the editor read the same thing:
//   - the mark is the segment prop `enlarged: true` (kinds/builtin.ts ENLARGED_FIELDS); absent = off,
//   - the segment sits on a track of the document's frame with the role `screen`,
//   - a segment that is switched off (조각 끄기) draws nothing, so it does not count.
// The frame decides whether the enlarged region reaches the title lines (letterbox: yes, post-app: no); the numbers
// stay in the frame JSON and are read here, never copied.
import type { Segment, Track, VideoDocument } from "../document/index.ts";
import { type Frame, frameForCanvas, frameOfDocument } from "./catalog.ts";

/** The segment prop that marks a segment as enlarged. */
export const ENLARGED_PROP = "enlarged";

/**
 * The kinds that declare the mark (`ENLARGED_FIELDS`): the pictures and clips a screen track holds. Compound clips
 * and the other kinds do not (a test compares this list with the kinds).
 */
export const ENLARGEABLE_KINDS: readonly string[] = ["video", "image"];

/** The frame of the document as its canvas reads it (regions of the aspect it is drawn at); none for a frameless document. */
export function enlargedFrame(doc: VideoDocument): Frame | undefined {
	const frame = frameOfDocument(doc);
	return frame ? frameForCanvas(frame, doc.canvas) : undefined;
}

/** Is this track one of the frame's screen tracks? */
export function isScreenTrack(frame: Frame, trackId: string): boolean {
	return frame.tracks.some((t) => t.id === trackId && t.role === "screen");
}

/** Is the segment shown enlarged: marked, on the frame's screen track, and not switched off. */
export function isEnlarged(
	frame: Frame,
	track: Track,
	segment: Segment,
): boolean {
	return (
		segment.props[ENLARGED_PROP] === true &&
		segment.disabled !== true &&
		isScreenTrack(frame, track.id)
	);
}

/** The enlarged segments of the document in time order, each with its track. Empty for a frameless document. */
export function enlargedSegments(
	doc: VideoDocument,
): { readonly track: Track; readonly segment: Segment }[] {
	const frame = enlargedFrame(doc);
	if (!frame) return [];
	return doc.tracks
		.flatMap((track) =>
			track.segments
				.filter((segment) => isEnlarged(frame, track, segment))
				.map((segment) => ({ track, segment })),
		)
		.sort((a, b) => a.segment.at_us - b.segment.at_us);
}

/** The time ranges `[from, to)` covered by enlarged segments, sorted, with overlapping and touching ones joined. */
export function enlargedSpans(
	doc: VideoDocument,
): readonly (readonly [number, number])[] {
	const spans: [number, number][] = [];
	for (const { segment } of enlargedSegments(doc)) {
		const from = segment.at_us;
		const to = segment.at_us + segment.duration_us;
		const last = spans.at(-1);
		if (last && from <= last[1]) last[1] = Math.max(last[1], to);
		else spans.push([from, to]);
	}
	return spans;
}

/**
 * Does the frame's enlarged region cover its title lines? True for letterbox (the region starts above the lines).
 * False when the frame has no title lines (the HyperFrames frames) or the region leaves them visible (post-app's
 * region lies under its post title). Each line takes a band of one `pitch` around its centre.
 */
export function enlargedCoversTitle(frame: Frame): boolean {
	const title = frame.regions.title;
	if (!title || title.lines < 1) return false;
	const region = frame.regions.enlarged;
	const first = title.center_y - (title.pitch * title.lines) / 2;
	const last = title.center_y + (title.pitch * title.lines) / 2;
	return first >= region.y && last <= region.y + region.h;
}

/**
 * Why this segment cannot be enlarged, or undefined when it can: the document needs a frame, the segment must be a
 * picture or clip on the frame's screen track, and its asset must say how big it is (the fit reads the picture's
 * size). The command rejects with this text (`bad_params`) and the editor shows the control only when it is undefined.
 */
export function enlargeProblem(
	doc: VideoDocument,
	track: Track,
	segment: Segment,
): string | undefined {
	const frame = enlargedFrame(doc);
	if (!frame) return "the document has no frame (frame.apply first)";
	if (!isScreenTrack(frame, track.id))
		return `segment "${segment.id}" is on track "${track.id}", not on a screen track of frame "${frame.id}"`;
	if (!ENLARGEABLE_KINDS.includes(segment.kind))
		return `a ${segment.kind} segment cannot be enlarged (only ${ENLARGEABLE_KINDS.join(" and ")})`;
	const asset = doc.assets.find((a) => a.id === segment.asset_id);
	const { width, height } = (asset?.props ?? {}) as {
		width?: unknown;
		height?: unknown;
	};
	if (
		typeof width !== "number" ||
		typeof height !== "number" ||
		width <= 0 ||
		height <= 0
	)
		return `asset "${segment.asset_id}" has no width and height to fit`;
	return undefined;
}
