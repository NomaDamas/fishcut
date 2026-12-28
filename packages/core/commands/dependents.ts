// 딸린 조각 and 효과음 묶기 (glossary; docs/decisions.md 2026-11-23, #1626). Which segments belong to a main
// segment is not stored: each gesture computes it from the document it starts from, so a person's drag, a new
// alignment of the narration and a CapCut round trip never leave a stale link behind. The gestures that use it are in
// timeline.ts (`settle`: dependents follow the main segment a gesture moved), builtin.ts (`segment.delete` takes them
// along, `segment.trim` moves the sounds of a start it moved, `segment.move` binds a moved sound again) and
// `segment.bind` below.
import {
	byStart,
	endOf,
	isPinned,
	mainTrackOf,
	type Segment,
	type Track,
	type VideoDocument,
	type WordAnchor,
} from "../document/index.ts";
import { frameTrackRoles } from "../templates/index.ts";
import { CommandHandler } from "./command.ts";
import {
	locateSegment,
	segmentLocation,
	updateSegment,
	without,
} from "./edit.ts";
import type { Params } from "./params.ts";
import { badParam, type CommandContext, fail } from "./types.ts";

/** The numbers of the rules, in one place. */
export const DEPENDENT_RULES = {
	/**
	 * How far a sound's start may be from a main segment's start (or, with no main segment there, from a word's start)
	 * and still belong to it. A sound effect starts 110-230 ms before its cut so its loudest point lands on the cut's
	 * first frame (.agents/skills/fishcut/references/audio-mix.md). The reference sound matcher's `anchor_window_us`
	 * (packages/core/providers/reference/sfx-match.ts) has the same size for another question and is not this value.
	 */
	sound_window_us: 250_000,
} as const;

/** How a segment belongs to its main segment: `sound` by the audio rule, `start` by where it starts. */
export type DependentRule = "sound" | "start";

export interface Dependent {
	readonly id: string;
	readonly trackId: string;
	/** The main segment it belongs to. */
	readonly owner: string;
	readonly rule: DependentRule;
	/** Its start in the document it was computed from. */
	readonly at_us: number;
	/**
	 * It moves when its main segment moves. Not a word-bound dependent by the `start` rule: it follows its words.
	 */
	readonly followsMove: boolean;
	/**
	 * A sound longer than its main segment (a narration or music under several main segments). It stays when its main
	 * segment is deleted, dragged or has its start trimmed: one picture does not take a sound that also plays under the
	 * others. It still moves when the magnet moves its main segment (the whole stretch shifts).
	 */
	readonly outlasts: boolean;
}

/** The main track and its segments in time order. */
function mainOf(
	doc: VideoDocument,
):
	| { readonly track: Track; readonly segments: readonly Segment[] }
	| undefined {
	const track = mainTrackOf(doc);
	return track && { track, segments: [...track.segments].sort(byStart) };
}

/** The segment of `list` whose start is nearest `at`, no further than `window`; the later one on a tie. */
function nearest(
	list: readonly Segment[],
	at: number,
	window: number,
): Segment | undefined {
	let best: Segment | undefined;
	let bestGap = Number.POSITIVE_INFINITY;
	for (const m of list) {
		const gap = Math.abs(m.at_us - at);
		if (gap > window) continue;
		if (gap < bestGap || (gap === bestGap && best && m.at_us > best.at_us)) {
			best = m;
			bestGap = gap;
		}
	}
	return best;
}

/**
 * The main segment a sound starting at `at` belongs to (the audio rule): of the main segments that start within the
 * window, the one whose start word anchor is the sound's start word edge, else the nearest one (the later on a tie).
 */
export function soundOwner(
	mains: readonly Segment[],
	at: number,
	start?: WordAnchor,
): Segment | undefined {
	const window = DEPENDENT_RULES.sound_window_us;
	const near = mains.filter((m) => Math.abs(m.at_us - at) <= window);
	if (start) {
		const same = near.filter(
			(m) =>
				m.anchors?.start?.word_id === start.word_id &&
				m.anchors.start.edge === start.edge,
		);
		const hit = nearest(same, at, window);
		if (hit) return hit;
	}
	return nearest(near, at, window);
}

/**
 * Every 딸린 조각 of the document, by its id. A track counts when it is not the main track, not locked and not a
 * frame's own track (the frame's sound effect track counts, with the audio rule only). A sound belongs by the audio
 * rule (`soundOwner`); anything else, and a sound the audio rule gives no main segment, belongs to the main segment
 * its start sits on (`start`). What moves and what goes with the main segment: `followsMove`, `outlasts` (the
 * table in packages/core/commands/README.md "딸린 조각").
 */
export function dependentsOf(doc: VideoDocument): Map<string, Dependent> {
	const out = new Map<string, Dependent>();
	const main = mainOf(doc);
	if (!main) return out;
	const roles = frameTrackRoles(doc);
	for (const track of doc.tracks) {
		if (track.id === main.track.id || track.locked) continue;
		const role = roles.get(track.id);
		if (role !== undefined && role !== "sfx") continue;
		for (const s of track.segments) {
			let owner =
				track.type === "audio"
					? soundOwner(main.segments, s.at_us, s.anchors?.start)
					: undefined;
			let rule: DependentRule = "sound";
			if (!owner && role === undefined) {
				owner = main.segments.find(
					(m) => s.at_us >= m.at_us && s.at_us < endOf(m),
				);
				rule = "start";
			}
			if (owner)
				out.set(s.id, {
					id: s.id,
					trackId: track.id,
					owner: owner.id,
					rule,
					at_us: s.at_us,
					followsMove: rule === "sound" || !isPinned(s),
					outlasts: track.type === "audio" && s.duration_us > owner.duration_us,
				});
		}
	}
	return out;
}

/** The dependents that go when main segment `mainId` is deleted. */
export function deletedWith(doc: VideoDocument, mainId: string): Dependent[] {
	return [...dependentsOf(doc).values()].filter(
		(d) => d.owner === mainId && !d.outlasts,
	);
}

/**
 * The segments of `ids` that deleting another segment of `ids` does not already take: what a batch of
 * `segment.delete` should name (a second delete of a dependent would find nothing and fail the batch).
 */
export function withoutDependents(
	doc: VideoDocument,
	ids: readonly string[],
): string[] {
	const all = dependentsOf(doc);
	const named = new Set(ids);
	return ids.filter((id) => {
		const d = all.get(id);
		return !d || d.outlasts || !named.has(d.owner);
	});
}

/** Where a sound's start is bound (효과음 묶기): the start anchor, and the main segment it belongs to, if any. */
export interface SoundBinding {
	readonly start?: WordAnchor;
	readonly owner?: Segment;
}

/**
 * 효과음 묶기 for a sound starting at `at`. With a main segment within the window (`soundOwner`) the sound takes that
 * segment's start word edge, offset so that it keeps its distance to the main segment (when the words move, both
 * land the same distance apart); when that segment is not bound to words, neither is the sound (it follows the
 * segment as its dependent). With no main segment there, the nearest measured word start within the window.
 * `undefined` when neither is there.
 */
export function soundAnchor(
	doc: VideoDocument,
	at: number,
): SoundBinding | undefined {
	const main = mainOf(doc);
	const owner = main && soundOwner(main.segments, at);
	if (owner) {
		const a = owner.anchors?.start;
		if (!a) return { owner };
		return {
			owner,
			start: {
				word_id: a.word_id,
				edge: a.edge,
				offset_us: a.offset_us + (at - owner.at_us),
			},
		};
	}
	const window = DEPENDENT_RULES.sound_window_us;
	let best: { id: string; start: number } | undefined;
	for (const line of doc.script.lines)
		for (const w of line.words) {
			if (w.start_us === undefined) continue;
			const gap = Math.abs(w.start_us - at);
			if (gap <= window && (!best || gap < Math.abs(best.start - at)))
				best = { id: w.id, start: w.start_us };
		}
	if (!best) return undefined;
	return {
		start: { word_id: best.id, edge: "start", offset_us: at - best.start },
	};
}

/**
 * The sound with its start bound as `binding` says (an end anchor stays). It shares its main segment's fate: placed
 * by hand where the main segment was placed by hand (`edited.at_us`), else following its words.
 */
export function withSoundBinding(
	segment: Segment,
	binding: SoundBinding | undefined,
): Segment {
	const anchors: { start?: WordAnchor; end?: WordAnchor } = {
		...segment.anchors,
	};
	if (binding?.start) anchors.start = binding.start;
	else delete anchors.start;
	const next: Segment =
		anchors.start || anchors.end
			? { ...segment, anchors }
			: without(segment, "anchors");
	const edited: { [field: string]: true } = { ...next.edited };
	if (binding?.owner?.edited?.at_us === true && anchors.start)
		edited.at_us = true;
	else delete edited.at_us;
	return Object.keys(edited).length > 0
		? { ...next, edited }
		: without(next, "edited");
}

/** A sound a gesture moved, bound again where it now starts (only a sound that was bound to a word). */
export function rebindMovedSound(
	doc: VideoDocument,
	id: string,
): VideoDocument {
	const loc = locateSoundSegment(doc, id);
	if (!loc?.segment.anchors?.start) return doc;
	const binding = soundAnchor(doc, loc.segment.at_us);
	return updateSegment(doc, loc, withSoundBinding(loc.segment, binding));
}

/** The segment when it is a sound on a track other than the main track. */
const locateSoundSegment = (doc: VideoDocument, id: string) =>
	segmentLocation(doc, id, (t) => t.type === "audio" && t.main === undefined);

export class BindSoundsCommand extends CommandHandler {
	readonly type = "segment.bind";
	readonly description =
		"효과음 묶기 for sounds already on the timeline: bind each sound's start to the start word of the main segment starting within 250 ms of it (keeping its distance to that segment), else to the nearest measured word start within 250 ms. The sound does not move now; it follows the words from the next alignment. A sound placed by hand stays where its main segment was placed by hand. Refused for a segment that is not a sound on an audio track, or with no main segment bound to words and no word within 250 ms";
	readonly params = {
		segment_ids: "Sounds to bind (audio segments on audio tracks)",
	};

	run(doc: VideoDocument, p: Params, _ctx: CommandContext): VideoDocument {
		const raw = p.raw("segment_ids");
		p.done();
		if (
			!Array.isArray(raw) ||
			raw.length === 0 ||
			!raw.every((x) => typeof x === "string" && x !== "")
		)
			badParam(
				"segment_ids",
				"segment_ids must be a non-empty list of segment ids",
			);
		let next = doc;
		(raw as string[]).forEach((id, i) => {
			const path = `params.segment_ids[${i}]`;
			const any = locateSegment(next, id, path);
			const loc = locateSoundSegment(next, id);
			if (!loc)
				fail(
					"bad_params",
					path,
					`segment "${id}" is not a sound on an audio track (track "${any.track.id}")`,
				);
			const binding = soundAnchor(next, loc.segment.at_us);
			if (!binding?.start)
				fail(
					"not_found",
					path,
					binding?.owner
						? `segment "${id}" belongs to main segment "${binding.owner.id}", which is not bound to script words; bind that segment first (segment.set_anchors)`
						: `no main segment starts and no measured word starts within ${DEPENDENT_RULES.sound_window_us / 1000} ms of segment "${id}"`,
				);
			next = updateSegment(next, loc, withSoundBinding(loc.segment, binding));
		});
		return next;
	}
}
