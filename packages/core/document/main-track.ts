// The main track and its magnet (glossary 메인 트랙, 자석; docs/editor-structure.md 3, 4). These are the pure rules;
// the commands that move segments by them are in packages/core/commands/timeline.ts.
import { byStart, endOf } from "./query.ts";
import type { Segment, Track, VideoDocument } from "./types.ts";

/** The one track with the main mark, if any. */
export function mainTrackOf(doc: VideoDocument): Track | undefined {
	return doc.tracks.find((t) => t.main !== undefined);
}

/** Whether the magnet works on this track: the main track with its magnet on, not locked (a locked track never moves). */
export function magnetWorks(track: Track): boolean {
	return track.main?.magnet === true && !track.locked;
}

/** What the magnet reads of a segment. */
export type MagnetSegment = Pick<Segment, "id" | "at_us" | "duration_us"> & {
	readonly anchors?: unknown;
};

/**
 * A segment bound to script words (`anchors`, glossary 단어에 묶인 조각 in docs/editor-structure.md 4): the magnet
 * never moves it, its words do.
 */
export function isPinned(segment: MagnetSegment): boolean {
	return segment.anchors !== undefined;
}

/**
 * Where the magnet puts each segment of a track: the segments in time order, each one right after the one before
 * (the first at 0), except a pinned segment, which stays and starts the next stretch. The gap before a pinned
 * segment stays (that script line has no picture yet). Returns only the segments that move, id -> new `at_us`;
 * empty means the track has no gaps for the magnet to close. Moving only ever goes left, so it never overlaps.
 */
export function magnetStarts(
	segments: readonly MagnetSegment[],
): Map<string, number> {
	const moves = new Map<string, number>();
	let cursor = 0;
	for (const s of [...segments].sort(byStart)) {
		if (isPinned(s)) {
			cursor = endOf(s);
			continue;
		}
		if (s.at_us !== cursor) moves.set(s.id, cursor);
		cursor += s.duration_us;
	}
	return moves;
}

/**
 * The track that should carry the main mark when a document has none (docs/editor-structure.md 3): the rule of the
 * first `segment.insert` into a document without a main track:
 *
 * 1. A frame document (`frame` given): the frame's screen track, when it is in the document and holds only what
 *    `fits` (empty is fine); otherwise none. This is the default of open choice B4; `frame.screenTrackId` comes
 *    from the templates (`frameMainTrackId`), so answering B4 "no main track in frame projects" there is enough.
 * 2. Any other document: the lowest visual track that has segments and holds only what `fits`.
 */
export function mainTrackCandidate(
	tracks: readonly Track[],
	fits: (segment: Segment) => boolean,
	frame: { readonly screenTrackId: string | undefined } | undefined,
): Track | undefined {
	const holdsMedia = (t: Track) =>
		t.type === "visual" && t.segments.every(fits);
	if (frame) {
		const screen = tracks.find((t) => t.id === frame.screenTrackId);
		return screen && holdsMedia(screen) ? screen : undefined;
	}
	return tracks
		.filter((t) => t.segments.length > 0 && holdsMedia(t))
		.sort((a, b) => Number(a.layer) - Number(b.layer))[0];
}
