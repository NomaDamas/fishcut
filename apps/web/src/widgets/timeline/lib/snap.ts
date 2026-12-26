// 자동 스냅 (glossary, CapCut식, #1720): while a clip is dragged or an edge trimmed, an edge that comes close enough to
// another clip's edge, the playhead or the start of the timeline sticks to it. Pure maths for `Timeline`'s drag: the
// targets are read once when the press starts (the document and the playhead change under a drag, and a trim moves the
// playhead to its own edge), and the nearest edge and target within the threshold win.

import {
	magnetWorks,
	type Segment,
	type Track,
	type VideoDocument,
} from "@fishcut/core/document";
import { frameStartUs } from "@fishcut/core/planner";

/**
 * How near, in screen pixels, an edge must come to a target to stick to it. Converted by the zoom, so it is the same
 * pull on screen at every scale. An unmeasured choice: CapCut's distance is not known (docs/decisions.md 2026-11-25).
 */
export const SNAP_THRESHOLD_PX = 10;

/**
 * True when the playhead stands where the clip's own edge is: on its start or end, or on the last frame inside its end,
 * where trimming an end leaves it (the playhead follows the trimmed edge). Such a playhead says nothing about where the
 * clip should go: as a target it would pull the next small move or trim back to where the clip already is.
 */
function onOwnEdge(own: Segment, playheadUs: number, frameUs: number): boolean {
	const end = own.at_us + own.duration_us;
	return [own.at_us, end, end - frameUs].some(
		(edge) => Math.abs(playheadUs - edge) <= 1,
	);
}

/**
 * The times an edge sticks to: 0, the start and end of every other clip on every track, and the playhead unless it is
 * on the dragged clip's own edge (`onOwnEdge`; another clip's edge at that same time stays a target).
 */
export function snapTargets(
	doc: VideoDocument,
	skip: string,
	playheadUs: number,
): number[] {
	const times = new Set<number>([0]);
	let own: Segment | undefined;
	for (const track of doc.tracks)
		for (const s of track.segments) {
			if (s.id === skip) {
				own = s;
				continue;
			}
			times.add(s.at_us);
			times.add(s.at_us + s.duration_us);
		}
	const head = Math.max(0, Math.round(playheadUs));
	if (!own || !onOwnEdge(own, head, frameStartUs(1, doc.canvas.fps)))
		times.add(head);
	return [...times].sort((a, b) => a - b);
}

/**
 * True when core, not the pointer, says where a clip ends up on this track: the main track while its magnet works
 * (`track.set_main`, #1094). A drag onto it is not snapped a second time; a track to be made (none yet) is the pointer's.
 */
export function placedByCore(track: Track | undefined): boolean {
	return track !== undefined && magnetWorks(track);
}

/** One edge that came to one target: the shift that puts it there, which edge (index in `edges`) and the target. */
export interface Stick {
	readonly shift: number;
	readonly edge: number;
	readonly target: number;
}

/**
 * The pair of an edge and a target nearest to each other, when that distance is within `SNAP_THRESHOLD_PX` at this zoom;
 * null when none is. Equal distances go to the first edge, then the earlier target.
 */
export function nearestStick(
	edges: readonly number[],
	targets: readonly number[],
	pxPerSecond: number,
): Stick | null {
	const reach = (SNAP_THRESHOLD_PX / pxPerSecond) * 1e6;
	let best: Stick | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;
	edges.forEach((time, edge) => {
		for (const target of targets) {
			const distance = Math.abs(target - time);
			if (distance <= reach && distance < bestDistance) {
				best = { shift: target - time, edge, target };
				bestDistance = distance;
			}
		}
	});
	return best;
}

export type DragKind = "move" | "start" | "end";

export interface DragInput {
	readonly kind: DragKind;
	/** The dragged clip as the press found it. */
	readonly at_us: number;
	readonly duration_us: number;
	/** How far the pointer is from where it pressed, in µs. */
	readonly dt: number;
	/** `snapTargets`, or none while 자동 스냅 is off or core places the clip itself. */
	readonly targets: readonly number[];
	readonly pxPerSecond: number;
	/** The frame start of a time, as the edit puts it (`snapToFrame`). */
	readonly toFrame: (us: number) => number;
}

export interface DragLanding {
	/** What `moveCommand` (the new start) or `trimCommand` (the dragged edge) is given. */
	readonly to: number;
	/** Where the edge that stuck stands once the edit has put it on a frame, for the guide line; null if none stuck. */
	readonly stuck: number | null;
}

/**
 * Where a drag lands. A move may stick either edge of the clip (the nearest pair wins) and a trim sticks the edge it
 * drags. With nothing in reach the pointer's own place is returned, as it was before 자동 스냅.
 */
export function snapDrag(input: DragInput): DragLanding {
	const { kind, dt, duration_us } = input;
	// the clip's start for a move or a start trim, its end for an end trim, where the pointer has carried it
	const moved = (kind === "end" ? input.at_us + duration_us : input.at_us) + dt;
	const edges = kind === "move" ? [moved, moved + duration_us] : [moved];
	const stick = nearestStick(edges, input.targets, input.pxPerSecond);
	if (!stick) return { to: moved, stuck: null };
	const to = moved + stick.shift;
	const landed = input.toFrame(to);
	return { to, stuck: stick.edge === 1 ? landed + duration_us : landed };
}
