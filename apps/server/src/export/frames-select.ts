// Which frames `frames.render` draws (glossary 프레임 뽑기): the times a person names (`at_us`), every `every_us`, and
// the middle of each 조각 on the screen track plus the first and last frame (`segments`). Pure: the same Planner the
// export uses maps a time to a frame, with the same clamp as the export's cover frame (export.ts), so
// `frames --at S` and `export --cover-at S` name the same frame.
import type { Segment, Track, VideoDocument } from "@fishcut/core/document";
import { frameStartUs, Planner } from "@fishcut/core/planner";
import { frameOfDocument, trackOf } from "@fishcut/core/templates";

/** One request can draw this many frames: a sheet of more is not a visual check anyone reads. */
export const MAX_FRAMES = 120;

export interface FrameRequest {
	/** Times to draw, µs. */
	readonly at_us?: readonly number[];
	/** The middle of each 조각 on the screen track, and the first and last frame. */
	readonly segments?: boolean;
	/** One frame every this many µs from 0 (the last frame included when it is not on the grid). */
	readonly every_us?: number;
}

/** Why a frame is in the list. A frame several reasons name is drawn once and keeps all of them. */
export type FramePick =
	| { readonly kind: "at"; readonly time_us: number }
	| {
			readonly kind: "every";
			readonly time_us: number;
			/** Additional grid instants on this frame can be reconstructed as time_us + i * step_us, 0 <= i < count. */
			readonly count?: number;
			readonly step_us?: number;
	  }
	| { readonly kind: "segment"; readonly segment_id: string }
	| { readonly kind: "first" }
	| { readonly kind: "last" };

export interface PickedFrame {
	/** Output frame index at the document's frame rate. */
	readonly frame: number;
	/** Timeline time of the frame's first microsecond. */
	readonly time_us: number;
	readonly picks: readonly FramePick[];
}

export class FrameSelectError extends Error {
	constructor(
		readonly code: "bad_params" | "no_screen_track" | "too_many_frames",
		message: string,
	) {
		super(message);
	}
}

/**
 * The screen track: the track of the document's frame that has the screen role, else the main track, else the visual
 * track at the lowest layer that holds a 조각 (a document made without a frame, such as an imported draft).
 */
export function screenTrack(doc: VideoDocument): Track | undefined {
	const frame = frameOfDocument(doc);
	const id = frame ? trackOf(frame, "screen")?.id : undefined;
	const named = id ? doc.tracks.find((t) => t.id === id) : undefined;
	if (named && named.segments.length > 0) return named;
	const main = doc.tracks.find((t) => t.main !== undefined);
	if (main && main.segments.length > 0) return main;
	return doc.tracks
		.filter((t) => t.type === "visual" && t.segments.length > 0)
		.sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0))[0];
}

const middleOf = (s: Segment): number =>
	s.at_us + Math.floor(s.duration_us / 2);

/** The frames to draw, in time order, each once. */
export function pickFrames(
	doc: VideoDocument,
	request: FrameRequest,
): PickedFrame[] {
	const planner = new Planner(doc);
	const total = planner.frames;
	if (total === 0) return [];
	const found = new Map<number, FramePick[]>();
	const add = (frame: number, pick: FramePick) => {
		const list = found.get(frame);
		if (list) list.push(pick);
		else {
			if (found.size === MAX_FRAMES)
				throw new FrameSelectError(
					"too_many_frames",
					`more than ${MAX_FRAMES} frames asked: name fewer times or a longer --every`,
				);
			found.set(frame, [pick]);
		}
	};
	const last = total - 1;
	const clamped = (us: number) => Math.min(last, planner.frameAt(us));

	for (const at of request.at_us ?? []) {
		// the end itself is the last frame (like the cover); past it is a mistake, not a request for the last frame
		if (at > planner.duration)
			throw new FrameSelectError(
				"bad_params",
				`${at / 1e6}s is after the end of the document (${planner.duration / 1e6}s)`,
			);
		add(clamped(at), { kind: "at", time_us: at });
	}
	if (request.every_us !== undefined) {
		const step = request.every_us;
		if (!Number.isSafeInteger(step) || step <= 0)
			throw new FrameSelectError(
				"bad_params",
				"every_us must be a positive integer",
			);
		// Keep the individual picks of short grids. For dense grids, jump to the first grid point on the next
		// occupied frame and encode all intervening instants without allocating a pick per microsecond.
		const dense = Math.ceil(planner.duration / step) > MAX_FRAMES;
		for (let at = 0; at < planner.duration; ) {
			const frame = clamped(at);
			const end =
				dense && frame < last
					? frameStartUs(frame + 1, planner.fps)
					: planner.duration;
			const count = dense ? Math.ceil((end - at) / step) : 1;
			add(
				frame,
				count === 1
					? { kind: "every", time_us: at }
					: { kind: "every", time_us: at, count, step_us: step },
			);
			at += count * step;
		}
		add(last, { kind: "last" });
	}
	if (request.segments) {
		const track = screenTrack(doc);
		if (!track)
			throw new FrameSelectError(
				"no_screen_track",
				"the document has no screen track with 조각 (no frame screen track, no main track, no visual track): name times with --at",
			);
		add(0, { kind: "first" });
		for (const s of track.segments)
			if (!s.disabled)
				add(clamped(middleOf(s)), { kind: "segment", segment_id: s.id });
		add(last, { kind: "last" });
	}
	return [...found.entries()]
		.sort(([a], [b]) => a - b)
		.map(([frame, picks]) => ({
			frame,
			time_us: frameStartUs(frame, planner.fps),
			picks,
		}));
}
