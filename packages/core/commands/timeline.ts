// The main track and its magnet as commands (glossary 메인 트랙, 자석, 겹침 트랙; docs/editor-structure.md 3, 4,
// 5, 10). The rules that say where the magnet puts segments are pure functions in the document module
// (`magnetStarts`, `isPinned`, `mainTrackCandidate`); this file applies them to a document. The screen and the AI
// insert through the same command (`segment.insert`), so the track choice and the push live here, not in the UI.
// The other gestures (delete, move, trim, source range) call `repack`, `moveSegment` and `settle` from here, so one
// rule decides every gesture: the magnet (4.1), segments bound to words (4.2), overlays that follow (4.3, B6) and
// overlay tracks that go when they empty (5).
import {
	type Asset,
	byStart,
	createSegment,
	createTrack,
	endOf,
	isPinned,
	type KindLookup,
	magnetStarts,
	magnetWorks,
	mainTrackCandidate,
	mainTrackOf,
	newId,
	type Props,
	type Segment,
	TIMINGS,
	type Track,
	type VideoDocument,
} from "../document/index.ts";
import { defined } from "../kernel/index.ts";
import {
	frameMainTrackId,
	frameOfDocument,
	frameTrackIds,
	regionTransform,
	trackOf,
} from "../templates/index.ts";
import { CommandHandler } from "./command.ts";
import {
	type Dependent,
	dependentsOf,
	soundAnchor,
	withSoundBinding,
} from "./dependents.ts";
import {
	addAsset,
	insertSegments,
	kindOf,
	locateAsset,
	locateTrack,
	markEdited,
	moveStarts,
	readAsset,
	readSource,
	removeSegment,
	type SegmentLocation,
	setTrack,
} from "./edit.ts";
import type { Params } from "./params.ts";
import {
	type Actor,
	badParam,
	type CommandContext,
	conflict,
	fail,
} from "./types.ts";

/**
 * The track with its gaps closed by the magnet: every segment that is not bound to script words moves left to
 * right after the one before (the first to 0). A person's move marks `at_us` edited, as a drag would. A track
 * with no gaps comes back as the same object.
 */
export function closeGaps(track: Track, actor: Actor): Track {
	const moves = magnetStarts(track.segments);
	if (moves.size === 0) return track;
	return {
		...track,
		segments: moveStarts(track.segments, moves, actor),
	};
}

export class SetMainTrackCommand extends CommandHandler {
	readonly type = "track.set_main";
	readonly description =
		"Mark the main track (at most one visual track holding video and pictures) or take the mark off, and turn its magnet on or off. Turning the magnet on closes the track's gaps; segments bound to script words stay";
	readonly params = {
		track_id:
			"Visual track to make the main track, or null to leave the document without one",
		magnet:
			"true | false (default: the track's current magnet, or true for a new main track)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		// closing the gaps moves main segments: their overlays follow (4.3)
		return settle(doc, this.#mark(doc, p, ctx), ctx);
	}

	#mark(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		if (!p.has("track_id")) badParam("track_id", "give a track id or null");
		const id = p.raw("track_id");
		const magnet = p.optBoolean("magnet");
		p.done();
		const unmark = (t: Track): Track => {
			if (t.main === undefined) return t;
			const { main: _main, ...rest } = t;
			return rest;
		};
		if (id === null) {
			if (magnet !== undefined)
				badParam("magnet", "a document without a main track has no magnet");
			return doc.tracks.some((t) => t.main !== undefined)
				? { ...doc, tracks: doc.tracks.map(unmark) }
				: doc;
		}
		if (typeof id !== "string")
			badParam("track_id", "track_id must be a string or null");
		const { index, track } = locateTrack(doc, id as string);
		if (track.type !== "visual")
			badParam("track_id", "only a visual track can be the main track");
		const on = magnet ?? track.main?.magnet ?? true;
		let next: Track = { ...unmark(track), main: { magnet: on } };
		if (on) {
			const closed = closeGaps(next, ctx.actor);
			if (closed !== next && track.locked)
				conflict(
					"track_id",
					`track "${track.id}" is locked; unlock it before the magnet closes its gaps`,
				);
			next = closed;
		}
		if (
			track.main?.magnet === on &&
			next.segments === track.segments &&
			doc.tracks.every((t, i) => i === index || t.main === undefined)
		)
			return doc;
		const others = doc.tracks.some(
			(t, i) => i !== index && t.main !== undefined,
		)
			? {
					...doc,
					tracks: doc.tracks.map((t, i) => (i === index ? t : unmark(t))),
				}
			: doc;
		return setTrack(others, index, next);
	}
}

// ---------- inserting (segment.insert) ----------

/** The length a still (picture, text) gets when an insert names none; also the import route's picture length. */
export const STILL_DEFAULT_US = 3_000_000;

/** Where an insert may start on a track: 0 and every segment's start and end, in time order. */
export function boundaries(track: Track): number[] {
	const edges = new Set<number>([0]);
	for (const s of track.segments) edges.add(s.at_us).add(endOf(s));
	return [...edges].sort((a, b) => a - b);
}

/** The boundary nearest `at`; on a tie the earlier one. 0 on an empty track. */
export function nearestBoundary(track: Track, at: number): number {
	let best = 0;
	for (const b of boundaries(track))
		if (Math.abs(b - at) < Math.abs(best - at)) best = b;
	return best;
}

function overlaps(track: Track, at: number, duration: number): boolean {
	return track.segments.some((s) => s.at_us < at + duration && at < endOf(s));
}

/**
 * The first track of `type` with room for [at, at + duration), top layer first, that an insert may use without
 * being told: never the main track, a locked track, or (unless `only` narrows the choice) a frame's own track.
 */
export function freeTrack(
	doc: VideoDocument,
	type: "visual" | "audio",
	at: number,
	duration: number,
	only?: (t: Track) => boolean,
): Track | undefined {
	const framed = only ? undefined : frameTrackIds(doc);
	return doc.tracks
		.filter(
			(t) =>
				t.type === type &&
				!t.locked &&
				t.main === undefined &&
				(only ? only(t) : !framed?.has(t.id)),
		)
		.sort((a, b) => (b.layer ?? 0) - (a.layer ?? 0))
		.find((t) => !overlaps(t, at, duration));
}

/**
 * Where a main track insert goes (docs/editor-structure.md 3, 7). The timeline reads it too: with `new`, it shows
 * the main track's stand-in row (the first insert makes the main track).
 */
export type MainPlan =
	/** The main track; `adopt` when the insert puts the mark on it (a document without one). */
	| { readonly at: "track"; readonly track: Track; readonly adopt: boolean }
	/** No track can be the main track: the insert makes one. */
	| { readonly at: "new" }
	/** A frame document whose screen track cannot be the main track: the insert goes on an overlay track. */
	| { readonly at: "overlay" };

export function mainPlan(doc: VideoDocument, kinds: KindLookup): MainPlan {
	const marked = mainTrackOf(doc);
	if (marked) return { at: "track", track: marked, adopt: false };
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	const frame = doc.frame !== undefined ? frameOfDocument(doc) : undefined;
	const found = mainTrackCandidate(
		doc.tracks,
		(s) => {
			const asset = assets.get(s.asset_id);
			return !!asset && kinds.get(s.kind)?.acceptsMainTrack(asset) === true;
		},
		doc.frame !== undefined
			? { screenTrackId: frame ? frameMainTrackId(frame) : undefined }
			: undefined,
	);
	if (found)
		return {
			at: "track",
			track: {
				...found,
				main: { magnet: magnetStarts(found.segments).size === 0 },
			},
			adopt: true,
		};
	return doc.frame !== undefined ? { at: "overlay" } : { at: "new" };
}

/**
 * Where `segment.insert {to: "main"}` puts a segment asked for at `at`: the nearest segment edge of a main track
 * with its magnet on, `at` itself with the magnet off or on an overlay track (a frame document without a main
 * track), 0 on a main track the insert makes. The screen reads it to line up several files in one batch.
 */
export function mainInsertAt(
	doc: VideoDocument,
	kinds: KindLookup,
	at: number,
): number {
	const plan = mainPlan(doc, kinds);
	if (plan.at === "new") return 0;
	if (plan.at === "overlay") return at;
	return plan.track.main?.magnet ? nearestBoundary(plan.track, at) : at;
}

/**
 * The main track with `segment` put in at its start (a boundary): the segments from there on move right by its
 * length, a gap before them taking up the push first, up to the next segment bound to script words, which never
 * moves. Pushing into it is refused with the two ways out. A person's push marks `at_us` edited, as a drag would.
 */
export function pushIn(track: Track, segment: Segment, actor: Actor): Track {
	const moves = new Map<string, number>();
	let cursor = endOf(segment);
	for (const s of [...track.segments].sort(byStart)) {
		if (s.at_us < segment.at_us) continue;
		if (isPinned(s)) {
			if (cursor > s.at_us) conflict("at_us", pinnedInTheWay(s.id));
			break;
		}
		const at = Math.max(s.at_us, cursor);
		if (at !== s.at_us) moves.set(s.id, at);
		cursor = at + s.duration_us;
	}
	const segments = [...moveStarts(track.segments, moves, actor), segment];
	return { ...track, segments: segments.sort(byStart) };
}

/**
 * The layer of a new overlay track (docs/editor-structure.md 5): right above `above` when given (a drop on a busy
 * overlay track), else above the top overlay track or the main track, else above a frame's screen track, else on
 * top. In a frame project that is below the frame's upper tracks (title, subtitle, title card); when the number is
 * taken, every visual track from there up moves one layer up in the same command, so their order stays.
 */
function overlayLayer(
	doc: VideoDocument,
	above?: Track,
): { readonly doc: VideoDocument; readonly layer: number } {
	const visual = doc.tracks.filter((t) => t.type === "visual");
	const layerOf = (t: Track) => t.layer ?? 0;
	if (visual.length === 0) return { doc, layer: 0 };
	let base: number;
	if (above) base = layerOf(above);
	else {
		const framed = frameTrackIds(doc);
		const own = visual.filter((t) => t.main !== undefined || !framed.has(t.id));
		const frame = frameOfDocument(doc);
		const screenId = frame ? trackOf(frame, "screen")?.id : undefined;
		const screen = visual.find((t) => t.id === screenId);
		base =
			own.length > 0
				? Math.max(...own.map(layerOf))
				: screen
					? layerOf(screen)
					: Math.max(...visual.map(layerOf));
	}
	const layer = base + 1;
	if (!visual.some((t) => layerOf(t) === layer)) return { doc, layer };
	return {
		layer,
		doc: {
			...doc,
			tracks: doc.tracks.map((t) =>
				t.type === "visual" && layerOf(t) >= layer
					? { ...t, layer: layerOf(t) + 1 }
					: t,
			),
		},
	};
}

/** A picture or clip in a frame project sits in the frame's screen region (the 만들기 screen step's transform). */
function frameFit(doc: VideoDocument, asset: Asset): Props | undefined {
	const frame = frameOfDocument(doc);
	const p = asset.props as { width?: unknown; height?: unknown };
	if (
		!frame ||
		typeof p.width !== "number" ||
		typeof p.height !== "number" ||
		p.width <= 0 ||
		p.height <= 0
	)
		return undefined;
	return regionTransform(frame, frame.regions.screen, {
		width: p.width,
		height: p.height,
	});
}

function defaultLength(kinds: KindLookup, asset: Asset): number {
	const d = kinds.get(asset.kind)?.assetDuration(asset);
	return d !== undefined && Number.isSafeInteger(d) && d > 0
		? d
		: STILL_DEFAULT_US;
}

function addTrack(doc: VideoDocument, track: Track): VideoDocument {
	return { ...doc, tracks: [...doc.tracks, track] };
}

/** A new empty track `id`, the document's last, for what leaves `from`: right above an overlay track, or one more for sound. */
function addTrackFor(
	doc: VideoDocument,
	from: Track,
	id: string,
): VideoDocument {
	if (from.type === "audio")
		return addTrack(doc, createTrack({ type: "audio", id }));
	const { doc: made, layer } = overlayLayer(doc, from);
	return addTrack(made, createTrack({ type: "visual", id, layer }));
}

const indexOf = (doc: VideoDocument, id: string) =>
	doc.tracks.findIndex((t) => t.id === id);

export class InsertSegmentCommand extends CommandHandler {
	readonly type = "segment.insert";
	readonly description =
		"Insert a segment the way a person does (the screen's file picker, drop, text button). It picks the track: the main track for video and pictures, an overlay track (the first free one, else a new one above the others) for text, an audio track for sound, or the track you name. A track it needs is made in the same step. On the main track with its magnet on the segment goes in at the segment edge nearest at_us (never splitting one) and the later segments move right by its length; segments bound to script words never move, and pushing into one is refused. In a frame project video and pictures are fitted to the frame's screen region. One command = one history entry; changed_ids lists every segment that moved";
	readonly params = {
		asset_id: "Existing asset (or give `asset`)",
		asset:
			"New asset description, added to the pool (same fields as asset.add)",
		to: "main | overlay | new_overlay | audio | a track id (default: main for video and pictures, audio for sound, overlay for the rest). new_overlay always makes an overlay track above the others (a drop on the room above the tracks); a busy overlay track named by id gets a new overlay track right above it",
		at_us:
			"Wanted start. On a main track with the magnet on: the nearest segment edge (0 on an empty or new main track)",
		duration_us: "Length (default: the asset's duration_us, else 3 s)",
		source:
			"{in_us, out_us} range of the asset, timed kinds only (default 0..duration)",
		props: "Segment props, merged over the frame fit",
		kind: "Segment kind, defaults to the asset kind",
		id: "Optional segment id",
		timing: "estimated | measured (default estimated)",
		new_track_id: "Id for a track this insert makes (default: generated)",
		bind: "true: 효과음 묶기 for a sound (an audio track only): bind its start to the start word of the main segment starting within 250 ms (keeping its distance to that segment), else to a measured word start within 250 ms; nothing to bind leaves it as placed (default false)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const bind = p.optBoolean("bind") === true;
		// the segments the magnet pushed carry their dependents along (4.3)
		const next = settle(doc, this.#place(doc, p, ctx), ctx);
		return bind ? bindInserted(doc, next) : next;
	}

	#place(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		let next = doc;
		let asset: Asset;
		const inline = p.optNested("asset");
		if (inline) {
			asset = readAsset(inline, ctx.kinds);
			if (p.has("asset_id"))
				badParam("asset_id", "give asset_id or asset, not both");
			next = addAsset(next, asset);
		} else asset = locateAsset(doc, p.string("asset_id")).asset;
		const kindId = p.optString("kind") ?? asset.kind;
		const kind = kindOf(ctx.kinds, kindId, "params.kind");
		const to = p.optString("to");
		const at = p.int("at_us");
		const duration = p.optInt("duration_us") ?? defaultLength(ctx.kinds, asset);
		const source = p.has("source") ? readSource(p, "source") : undefined;
		const given = p.optObject("props") as Props | undefined;
		const id = p.optString("id");
		const timing = p.has("timing") ? p.oneOf("timing", TIMINGS) : undefined;
		const trackId = p.optString("new_track_id");
		p.done();
		if (at < 0) badParam("at_us", "at_us must be 0 or more");
		if (trackId !== undefined && doc.tracks.some((t) => t.id === trackId))
			conflict("new_track_id", `track "${trackId}" already exists`);

		const media = kind.acceptsMainTrack(asset);
		const target =
			to ??
			(media ? "main" : kind.acceptsTrack("visual") ? "overlay" : "audio");
		const fit = kind.acceptsTrack("visual") ? frameFit(doc, asset) : undefined;
		const props = fit || given ? { ...fit, ...given } : undefined;
		const make = (start: number) =>
			createSegment(ctx.kinds, {
				kind: kindId,
				asset_id: asset.id,
				at_us: start,
				duration_us: duration,
				...defined({ id, source, timing, props }),
			});
		const newTrack = (type: "visual" | "audio", layer?: number) =>
			createTrack({ type, ...defined({ id: trackId, layer }) });
		const onNewOverlay = (base: VideoDocument, above?: Track) => {
			const { doc: made, layer } = overlayLayer(base, above);
			const track = newTrack("visual", layer);
			return insertSegments(addTrack(made, track), made.tracks.length, [
				make(at),
			]);
		};
		const onOverlay = (base: VideoDocument) => {
			const free = freeTrack(base, "visual", at, duration);
			return free
				? insertSegments(base, indexOf(base, free.id), [make(at)])
				: onNewOverlay(base);
		};
		const onMain = (base: VideoDocument) => {
			if (!media)
				badParam(
					"to",
					`a ${kindId} segment cannot go on the main track (video and pictures only); use to: "overlay"${kind.acceptsTrack("visual") ? "" : ' or "audio"'}`,
				);
			const plan = mainPlan(base, ctx.kinds);
			if (plan.at === "overlay") return onOverlay(base);
			if (plan.at === "new") {
				const layers = base.tracks
					.filter((t) => t.type === "visual")
					.map((t) => t.layer ?? 0);
				const track = createTrack({
					type: "visual",
					...defined({ id: trackId }),
					layer: layers.length > 0 ? Math.min(...layers) - 1 : 0,
					main: { magnet: true },
					segments: [make(0)],
				});
				return addTrack(base, track);
			}
			const { track } = plan;
			if (track.locked)
				conflict(
					"to",
					`the main track "${track.id}" is locked; unlock it first`,
				);
			const index = indexOf(base, track.id);
			const placed = track.main?.magnet
				? pushIn(track, make(nearestBoundary(track, at)), ctx.actor)
				: { ...track, segments: [...track.segments, make(at)].sort(byStart) };
			return setTrack(base, index, placed);
		};

		if (target === "main") return onMain(next);
		if (target === "overlay") return onOverlay(next);
		if (target === "new_overlay") return onNewOverlay(next);
		if (target === "audio") {
			const free = freeTrack(next, "audio", at, duration);
			if (free) return insertSegments(next, indexOf(next, free.id), [make(at)]);
			return insertSegments(
				addTrack(next, newTrack("audio")),
				next.tracks.length,
				[make(at)],
			);
		}
		const { index, track } = locateTrack(next, target, "params.to");
		if (track.locked)
			conflict("to", `track "${track.id}" is locked; unlock it first`);
		if (track.main !== undefined) return onMain(next);
		if (
			track.type === "visual" &&
			overlaps(track, at, duration) &&
			!frameTrackIds(next).has(track.id)
		)
			return onNewOverlay(next, track);
		return insertSegments(next, index, [make(at)]);
	}
}

/** `segment.insert {bind: true}`: the new segment (the one `before` did not have) gets 효과음 묶기. */
function bindInserted(
	before: VideoDocument,
	after: VideoDocument,
): VideoDocument {
	const had = new Set(
		before.tracks.flatMap((t) => t.segments.map((s) => s.id)),
	);
	for (let t = 0; t < after.tracks.length; t++) {
		const track = after.tracks[t] as Track;
		const index = track.segments.findIndex((s) => !had.has(s.id));
		if (index < 0) continue;
		if (track.type !== "audio")
			badParam("bind", "bind goes with a sound on an audio track");
		const segment = track.segments[index] as Segment;
		const binding = soundAnchor(after, segment.at_us);
		if (!binding?.start) return after;
		const segments = track.segments.slice();
		segments[index] = withSoundBinding(segment, binding);
		return setTrack(after, t, { ...track, segments });
	}
	return after;
}

// ---------- the magnet in every gesture (docs/editor-structure.md 4, 5) ----------

/** The refusal when the magnet would push into a segment bound to words, with the two ways out (4.2). */
function pinnedInTheWay(id: string): string {
	return `segment "${id}" is bound to script words and this edit would push into it; put the segment on an overlay track (to: "overlay", or segment.move with to_new_track) or unbind the words first (segment.set_anchors with null)`;
}

/**
 * The gap the magnet leaves before each segment bound to words, `repack`'s walk: every stretch packed left from 0 (or
 * from the end of the bound segment before it), so a bound segment's gap is its start minus where the segments before
 * it end once packed. Negative means the stretch before it would push into it.
 */
function gapsBeforePinned(track: Track): Map<string, number> {
	const gaps = new Map<string, number>();
	let cursor = 0;
	for (const s of [...track.segments].sort(byStart)) {
		if (isPinned(s)) {
			gaps.set(s.id, s.at_us - cursor);
			cursor = endOf(s);
		} else cursor += s.duration_us;
	}
	return gaps;
}

/** A gap the magnet leaves before a segment bound to words that an edit widened: that segment and by how much. */
export interface WiderGap {
	readonly segmentId: string;
	readonly widenedUs: number;
}

/**
 * The first segment bound to words (in time order) whose gap the magnet leaves is wider on `after` than on `before`,
 * or undefined. `after` may be the track as an edit left it before the magnet packs it, or the packed track: the walk
 * is `repack`'s, so both give the same gap. A trim that shortens a segment before a bound one is taken and leaves
 * this gap (#1814, the user's choice of 2026-12-03); the screen uses this to warn about it, and a delete may leave
 * the same gap on purpose (the script line then has no picture yet, docs/editor-structure.md 4).
 */
export function widerGapBeforePinned(
	before: Track,
	after: Track,
): WiderGap | undefined {
	const was = gapsBeforePinned(before);
	for (const [id, gap] of gapsBeforePinned(after)) {
		const widenedUs = gap - Math.max(0, was.get(id) ?? 0);
		if (gap > 0 && widenedUs > 0) return { segmentId: id, widenedUs };
	}
	return undefined;
}

/**
 * A magnet main track after an edit took a segment out or changed a length: every stretch (from 0, or from the end
 * of a segment bound to words) packed left with no gap, in time order. A segment that grew pushes the ones after
 * it, one that shrank or went pulls them; a segment bound to words stays and the gap before it takes up the change.
 * Pushing into it is refused. A trim that shortens a segment before it widens that gap and is taken (the screen
 * warns, `widerGapBeforePinned`, #1814). A person's move marks `at_us` edited. Without a change the same track comes back.
 */
export function repack(track: Track, actor: Actor): Track {
	for (const [id, gap] of gapsBeforePinned(track))
		if (gap < 0) fail("conflict", "params", pinnedInTheWay(id));
	const packed = closeGaps(track, actor);
	return packed === track
		? track
		: { ...packed, segments: [...packed.segments].sort(byStart) };
}

/** `doc` with track `index` repacked when the magnet works on it (else unchanged). */
export function repackAt(
	doc: VideoDocument,
	index: number,
	actor: Actor,
): VideoDocument {
	const track = doc.tracks[index];
	if (!track || !magnetWorks(track)) return doc;
	const packed = repack(track, actor);
	return packed === track ? doc : setTrack(doc, index, packed);
}

/** Where `segment.move` puts a segment: `track_id`, or a new track right above it (`to_new_track`). */
export interface MoveTarget {
	readonly at?: number;
	readonly trackId?: string;
	readonly toNewTrack?: boolean;
	readonly newTrackId?: string;
}

/**
 * `segment.move` with the magnet (4.1): taking a segment off a magnet main track pulls the ones after it; putting one
 * on it goes in at the segment edge nearest the asked time and pushes the ones after it (a segment bound to words is
 * placed where asked). Within the main track that is one take-out and one put-in. On any other track the segment
 * goes exactly where asked; `to_new_track` makes an overlay track (an audio track for sound) right above the named
 * or current track and puts it there. Overlays follow and emptied overlay tracks go (`settle`).
 */
export function moveSegment(
	doc: VideoDocument,
	loc: SegmentLocation,
	target: MoveTarget,
	ctx: CommandContext,
): VideoDocument {
	const seg = loc.segment;
	const at = target.at ?? seg.at_us;
	const same =
		!target.toNewTrack &&
		(target.trackId === undefined || target.trackId === loc.track.id);
	if (same && at === seg.at_us) return doc;
	const placed = (start: number) =>
		start === seg.at_us
			? seg
			: markEdited({ ...seg, at_us: start }, ctx.actor, ["at_us"]);
	if (same && !magnetWorks(loc.track)) {
		const segments = loc.track.segments
			.map((s) => (s.id === seg.id ? placed(at) : s))
			.sort(byStart);
		// a main segment moved with its magnet off still takes its dependents along (#1626)
		return settle(
			doc,
			setTrack(doc, loc.trackIndex, { ...loc.track, segments }),
			ctx,
			{ direct: [seg.id] },
		);
	}
	// take it out (the magnet pulls the rest of a main track together)
	let next = repackAt(removeSegment(doc, loc), loc.trackIndex, ctx.actor);
	let index: number;
	if (target.toNewTrack) {
		const above = target.trackId
			? locateTrack(next, target.trackId)
			: { index: loc.trackIndex, track: next.tracks[loc.trackIndex] as Track };
		if (
			target.newTrackId !== undefined &&
			next.tracks.some((t) => t.id === target.newTrackId)
		)
			conflict("new_track_id", `track "${target.newTrackId}" already exists`);
		next = addTrackFor(next, above.track, target.newTrackId ?? newId("trk"));
		index = next.tracks.length - 1;
	} else index = locateTrack(next, target.trackId ?? loc.track.id).index;
	// put it in
	const track = next.tracks[index] as Track;
	if (magnetWorks(track) && !isPinned(seg)) {
		const start = nearestBoundary(track, at);
		next = setTrack(next, index, pushIn(track, placed(start), ctx.actor));
	} else {
		next = insertSegments(next, index, [placed(at)]);
		next = repackAt(next, index, ctx.actor);
	}
	// a take-out and put-in that left every segment where it was (a small drag the magnet snaps back) is no change
	if (samePlaces(doc, next)) return doc;
	return settle(doc, next, ctx, { direct: [seg.id], cleanup: true });
}

/** Every track and segment of `b` is in `a` with the same id, track, start and length, and nothing else is. */
function samePlaces(a: VideoDocument, b: VideoDocument): boolean {
	if (a.tracks.length !== b.tracks.length) return false;
	return a.tracks.every((ta, i) => {
		const tb = b.tracks[i];
		if (!tb || tb.id !== ta.id || tb.segments.length !== ta.segments.length)
			return false;
		const byId = new Map(tb.segments.map((s) => [s.id, s]));
		return ta.segments.every((s) => {
			const o = byId.get(s.id);
			return o?.at_us === s.at_us && o.duration_us === s.duration_us;
		});
	});
}

/**
 * What every gesture does after its own change, in the same command (one history entry): 딸린 조각 follow the main
 * segments the gesture moved (`followMain`), and with `cleanup` (a segment was taken off a track) an overlay track or
 * a person's audio track that the gesture emptied goes (5). `direct` are the segments the gesture itself placed; they
 * never follow, but a main segment among them still takes its dependents along.
 */
export function settle(
	before: VideoDocument,
	after: VideoDocument,
	ctx: CommandContext,
	options: {
		readonly direct?: readonly string[];
		readonly cleanup?: boolean;
	} = {},
): VideoDocument {
	if (after === before) return after;
	// 딸린 조각 follow their main segment (docs/editor-structure.md 4, decision 2026-11-23)
	let doc = followMain(before, after, ctx.actor, new Set(options.direct));
	if (options.cleanup) doc = dropEmptiedTracks(before, doc);
	return doc;
}

/**
 * 딸린 조각 follow their main segment (4.3, #1626): when a gesture moves a main segment by Δ (the magnet, or a person
 * dragging it), its dependents (`dependentsOf` on the document before the gesture) move by Δ too. A word-bound
 * dependent by the start rule follows its words instead, and the segments the gesture placed itself stay. A follower
 * that would overlap a segment of its track goes onto a new track right above it (sound onto a new audio track) in
 * the same command.
 */
function followMain(
	before: VideoDocument,
	after: VideoDocument,
	actor: Actor,
	direct: ReadonlySet<string>,
): VideoDocument {
	const was = mainTrackOf(before);
	const now = was && after.tracks.find((t) => t.id === was.id);
	if (!was || !now) return after;
	const at = new Map(now.segments.map((s) => [s.id, s.at_us]));
	const by = new Map<string, number>();
	for (const o of was.segments) {
		const a = at.get(o.id);
		if (a !== undefined && a !== o.at_us) by.set(o.id, a - o.at_us);
	}
	if (by.size === 0) return after;
	return moveDependents(
		before,
		after,
		by,
		actor,
		// a sound longer than a main segment the gesture placed itself stays (a narration or music under the others)
		(d) =>
			d.followsMove &&
			!direct.has(d.id) &&
			!(d.outlasts && direct.has(d.owner)),
	);
}

/**
 * The dependents of the main segments in `by` (main id -> Δ) moved by their main segment's Δ, those `which` takes and
 * that are still where they were before the gesture. A start before 0 becomes 0. A person's move marks `at_us` edited.
 */
export function moveDependents(
	before: VideoDocument,
	after: VideoDocument,
	by: ReadonlyMap<string, number>,
	actor: Actor,
	which: (d: Dependent) => boolean,
): VideoDocument {
	const shifts = new Map<string, Map<string, number>>();
	for (const d of dependentsOf(before).values()) {
		const delta = by.get(d.owner);
		if (!delta || !which(d)) continue;
		const track = after.tracks.find((t) => t.id === d.trackId);
		const s = track?.segments.find((x) => x.id === d.id);
		if (!track || track.locked || s?.at_us !== d.at_us) continue;
		const moves = shifts.get(track.id) ?? new Map<string, number>();
		moves.set(d.id, Math.max(0, d.at_us + delta));
		shifts.set(track.id, moves);
	}
	let doc = after;
	for (const [trackId, moves] of shifts)
		doc = placeFollowers(doc, trackId, moves, actor);
	return doc;
}

const clash = (a: Segment, b: Segment) =>
	a.at_us < endOf(b) && b.at_us < endOf(a);

/** Move the followers of one track; those that would overlap go up onto new tracks, as many as it takes. */
function placeFollowers(
	doc: VideoDocument,
	trackId: string,
	shifts: ReadonlyMap<string, number>,
	actor: Actor,
): VideoDocument {
	const track = doc.tracks.find((t) => t.id === trackId) as Track;
	const followers = track.segments.filter((s) => shifts.has(s.id));
	return placeSegments(
		doc,
		trackId,
		new Map(moveStarts(followers, shifts, actor).map((s) => [s.id, s])),
	);
}

/**
 * Put changed segments of one track back (new start or length, same id): those that would overlap a segment that
 * stays go up onto new tracks right above, as many as it takes (the overlays' follow rule, 4.3).
 */
export function placeSegments(
	doc: VideoDocument,
	trackId: string,
	changed: ReadonlyMap<string, Segment>,
): VideoDocument {
	let track = doc.tracks.find((t) => t.id === trackId) as Track;
	const moved = track.segments
		.filter((s) => changed.has(s.id))
		.map((s) => changed.get(s.id) as Segment)
		.sort(byStart);
	let kept = track.segments.filter((s) => !changed.has(s.id));
	let next = doc;
	let pending = moved;
	for (;;) {
		const spill: Segment[] = [];
		for (const m of pending)
			if (kept.some((k) => clash(k, m))) spill.push(m);
			else kept.push(m);
		next = setTrack(next, indexOf(next, track.id), {
			...track,
			segments: [...kept].sort(byStart),
		});
		if (spill.length === 0) return next;
		const id = newId("trk");
		next = addTrackFor(next, next.tracks[indexOf(next, track.id)] as Track, id);
		track = next.tracks.find((t) => t.id === id) as Track;
		kept = [];
		pending = spill;
	}
}

/**
 * Overlay tracks and a person's audio tracks that the gesture emptied go (5). Kept: the main track, a frame's own
 * tracks, locked tracks, renamed tracks (a name other than the default, e.g. 자막), and tracks that were empty before
 * (made empty with `track.add`, the timeline's "+ 화면 트랙").
 */
function dropEmptiedTracks(
	before: VideoDocument,
	after: VideoDocument,
): VideoDocument {
	const had = new Map(before.tracks.map((t) => [t.id, t.segments.length]));
	const framed = frameTrackIds(before);
	const gone = (t: Track) =>
		t.segments.length === 0 &&
		(had.get(t.id) ?? 0) > 0 &&
		t.main === undefined &&
		!t.locked &&
		!framed.has(t.id) &&
		t.name === t.type;
	return after.tracks.some(gone)
		? { ...after, tracks: after.tracks.filter((t) => !gone(t)) }
		: after;
}
