// #1012: the frame's top title lines stay up for the whole video ("영상 내내 고정"), and so do the
// frame's banner pieces (post-app's bars, body and post meta line, #1040): the same rule keeps both. A title line
// is not bound to words; it runs from 0 to the end of everything else, and a document rule (registered with the
// template commands) keeps it there after every batch. So the edit that changes the length (a new line and its
// narration, a moved picture, the music) also moves the title's end, in the same history entry.
// #1672: a title line is empty while an enlarged screen segment (크게 보이기, enlarged.ts) covers it. The rule then
// keeps the line as several pieces, [0, end] minus the enlarged spans, so a CapCut draft shows the same picture. The
// pieces are the rule's own: new ones share the title's asset, and they are named `<title id>`, `<title id>.2`,
// `<title id>.3` in time order. A title cut some other way is a person's cut and stays where they put it.

import {
	byStart,
	endOf,
	type Segment,
	type Track,
	type VideoDocument,
} from "../document/index.ts";
import {
	enlargedCoversTitle,
	enlargedFrame,
	enlargedSpans,
} from "../templates/enlarged.ts";
import { BUNDLED_TEMPLATES, type TrackRole } from "../templates/index.ts";
import { withKeyframes, without } from "./edit.ts";
import { clipKeyframes, hasMeasuredWords } from "./script.ts";
import type { CommandContext } from "./types.ts";

// Runtime skills must not change title ownership in unrelated open projects.
const builtInRoles = new Map(
	BUNDLED_TEMPLATES.frames.flatMap((f) =>
		f.tracks.map((t) => [t.id, t.role] as const),
	),
);
function trackRoles(doc?: VideoDocument): ReadonlyMap<string, TrackRole> {
	const frame = doc?.template_snapshot?.frame;
	return frame
		? new Map(frame.tracks.map((t) => [t.id, t.role]))
		: builtInRoles;
}
function isTitleTrack(role?: TrackRole): boolean {
	return role === "title" || role === "banner";
}

const handPlaced = (s: Segment) =>
	s.anchors !== undefined || s.edited?.at_us || s.edited?.duration_us;

/**
 * The segments of a track the rule owns, in time order; undefined when the track is not the rule's. A whole-video
 * title (or banner piece) is one segment on a frame's title track, not bound to words and not moved or trimmed by a
 * person (`edited.at_us` / `edited.duration_us`). A title line may also be the rule's own pieces around enlarged
 * segments (#1672): the first is the title, the others are named `<title id>.2`, `<title id>.3`... in time order and
 * are not bound or moved by a person. A title a person cut in two, moved or trimmed by hand stays where they put it;
 * `frame.set_title` places a fresh one again.
 */
function ownedSegments(
	track: Track,
	role: TrackRole | undefined,
): readonly Segment[] | undefined {
	if (!isTitleTrack(role) || track.segments.length === 0) return undefined;
	const list = [...track.segments].sort(byStart);
	const [head, ...rest] = list as [Segment, ...Segment[]];
	if (handPlaced(head)) return undefined;
	if (rest.length === 0) return list;
	if (role !== "title") return undefined;
	// the asset is not compared: a CapCut draft keeps one text asset per segment, so pieces read back from a draft
	// have an asset each
	const pieces = rest.every(
		(s, i) => s.id === `${head.id}.${i + 2}` && !handPlaced(s),
	);
	return pieces ? list : undefined;
}

/** The end of everything but the whole-video title lines: where they end. */
export function titleSpanEnd(doc: VideoDocument): number {
	const roles = trackRoles(doc);
	let end = 0;
	for (const track of doc.tracks) {
		const owned = ownedSegments(track, roles.get(track.id));
		for (const s of track.segments)
			if (!owned?.includes(s)) end = Math.max(end, endOf(s));
	}
	return end;
}

function fitted(
	s: Segment,
	at: number,
	duration: number,
	measured: boolean,
): Segment {
	const timing = measured ? "measured" : "estimated";
	if (s.at_us === at && s.duration_us === duration && s.timing === timing)
		return s;
	const next: Segment = {
		...(duration === s.duration_us ? s : without(s, "source_clock")),
		at_us: at,
		duration_us: duration,
		timing,
	};
	// keyframes past a shorter end cannot play; keeping them would make the check reject the whole batch
	return s.keyframes
		? withKeyframes(next, clipKeyframes(next).keyframes)
		: next;
}

/**
 * Where the title shows: [0, end] minus the enlarged spans (#1672). The spans count only when the document's frame
 * has an enlarged region that reaches its title lines (`enlargedCoversTitle`). When the spans leave nothing (every
 * moment is enlarged) the title keeps the whole video instead of vanishing: its pieces are what the rule finds the
 * title by, and the style check reports the overlap.
 */
function titleRanges(
	doc: VideoDocument,
	end: number,
): readonly (readonly [number, number])[] {
	const frame = enlargedFrame(doc);
	if (!frame || !enlargedCoversTitle(frame)) return [[0, end]];
	const ranges: [number, number][] = [];
	let from = 0;
	for (const [a, b] of enlargedSpans(doc)) {
		if (a > from) ranges.push([from, Math.min(a, end)]);
		from = Math.max(from, b);
		if (from >= end) break;
	}
	if (from < end) ranges.push([from, end]);
	return ranges.length > 0 ? ranges : [[0, end]];
}

/** A new piece after the first: the title's clone under the next piece id, without keyframes (they start the title). */
function pieceOf(head: Segment, n: number): Segment {
	const { keyframes: _keys, source_clock: _clock, ...rest } = head;
	return { ...rest, id: `${head.id}.${n}` };
}

/**
 * The document rule: every whole-video title line runs 0 .. titleSpanEnd, cut around the enlarged spans when the
 * frame's enlarged region reaches the title (#1672). Its timing follows the words (measured once the narration is
 * aligned). Nothing else to end on (an empty frame) leaves it as it is. Returns the same document when every title
 * already fits.
 */
export function fitTitleSpans(
	doc: VideoDocument,
	_ctx?: CommandContext,
): VideoDocument {
	const roles = trackRoles(doc);
	const isBannerTrack = (id: string) => roles.get(id) === "banner";
	if (!doc.tracks.some((t) => isTitleTrack(roles.get(t.id)))) return doc;
	let end = titleSpanEnd(doc);
	// nothing else yet: the banner (post-app) keeps the title line's planned length, the title stays as placed
	let only: ((id: string) => boolean) | undefined;
	if (end <= 0) {
		for (const t of doc.tracks) {
			const owned = ownedSegments(t, roles.get(t.id));
			if (owned && !isBannerTrack(t.id))
				for (const s of owned) end = Math.max(end, endOf(s));
		}
		only = isBannerTrack;
	}
	if (end <= 0) return doc;
	const measured = hasMeasuredWords(doc);
	const ranges = titleRanges(doc, end);
	let changed = false;
	const tracks = doc.tracks.map((t) => {
		const owned = ownedSegments(t, roles.get(t.id));
		if (!owned || (only && !only(t.id))) return t;
		const head = owned[0] as Segment;
		// a banner piece is one whole segment; a title line is one piece per range
		const next =
			roles.get(t.id) === "title"
				? ranges.map(([from, to], i) =>
						fitted(owned[i] ?? pieceOf(head, i + 1), from, to - from, measured),
					)
				: [fitted(head, 0, end, measured)];
		if (next.length === owned.length && next.every((s, i) => s === owned[i]))
			return t;
		changed = true;
		return { ...t, segments: next };
	});
	return changed ? { ...doc, tracks } : doc;
}
