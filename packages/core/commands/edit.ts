// Structural-sharing writes used by command handlers. Each helper copies only the path it changes
// (document -> track -> segment, or document -> asset) and returns a new document; untouched nodes keep
// their identity, which is what diffDocuments and the history rely on.
import {
	type Asset,
	allTracks,
	assetIdsOf,
	byStart,
	CAPTURE_PROVIDER,
	type CapcutFields,
	createAsset,
	EXTRACT_AUDIO_PROVIDER,
	isFetchedProvenance,
	type Keyframe,
	type KindContract,
	type KindLookup,
	type Locator,
	type Props,
	type Provenance,
	type Segment,
	type SourceClock,
	type SourceRange,
	type Track,
	type VideoDocument,
	type WordAnchor,
} from "../document/index.ts";
import { defined } from "../kernel/index.ts";
import { SPEED_MAX, SPEED_MIN } from "../kinds/builtin.ts";
import { clipColumn, evaluateKeyframes } from "../planner/keyframes.ts";
import { sourceClockSlice, sourceTime } from "../planner/speed.ts";
import type { Params } from "./params.ts";
import type { Actor } from "./types.ts";
import { conflict, fail } from "./types.ts";

export interface SegmentLocation {
	readonly trackIndex: number;
	readonly track: Track;
	readonly index: number;
	readonly segment: Segment;
}

/** Where a segment is, on the tracks `on` takes. */
export function segmentLocation(
	doc: VideoDocument,
	id: string,
	on: (track: Track) => boolean = () => true,
): SegmentLocation | undefined {
	for (const [trackIndex, track] of doc.tracks.entries()) {
		if (!on(track)) continue;
		const index = track.segments.findIndex((s) => s.id === id);
		const segment = track.segments[index];
		if (segment) return { trackIndex, track, index, segment };
	}
	return undefined;
}

export function locateSegment(
	doc: VideoDocument,
	id: string,
	path = "params.segment_id",
): SegmentLocation {
	return (
		segmentLocation(doc, id) ??
		fail("not_found", path, `segment "${id}" does not exist`)
	);
}

export function locateTrack(
	doc: VideoDocument,
	id: string,
	path = "params.track_id",
): { readonly index: number; readonly track: Track } {
	const index = doc.tracks.findIndex((t) => t.id === id);
	if (index < 0) fail("not_found", path, `track "${id}" does not exist`);
	return { index, track: doc.tracks[index] as Track };
}

export function locateAsset(
	doc: VideoDocument,
	id: string,
	path = "params.asset_id",
): { readonly index: number; readonly asset: Asset } {
	const index = doc.assets.findIndex((m) => m.id === id);
	if (index < 0) fail("not_found", path, `asset "${id}" does not exist`);
	return { index, asset: doc.assets[index] as Asset };
}

export function setTrack(
	doc: VideoDocument,
	index: number,
	track: Track,
): VideoDocument {
	return { ...doc, tracks: doc.tracks.with(index, track) };
}

export function updateSegment(
	doc: VideoDocument,
	loc: SegmentLocation,
	segment: Segment,
): VideoDocument {
	const segments = loc.track.segments.with(loc.index, segment);
	if (segment.at_us !== loc.segment.at_us) segments.sort(byStart);
	return setTrack(doc, loc.trackIndex, { ...loc.track, segments });
}

/** `segment` with its word anchors as `move` gives them back; the same object when neither moves. */
export function withMovedAnchors(
	segment: Segment,
	move: (anchor: WordAnchor | undefined) => WordAnchor | undefined,
): Segment {
	const { anchors } = segment;
	if (!anchors) return segment;
	const start = move(anchors.start);
	const end = move(anchors.end);
	if (start === anchors.start && end === anchors.end) return segment;
	return { ...segment, anchors: defined({ start, end }) };
}

export function insertSegments(
	doc: VideoDocument,
	trackIndex: number,
	added: readonly Segment[],
): VideoDocument {
	const track = doc.tracks[trackIndex] as Track;
	return setTrack(doc, trackIndex, {
		...track,
		segments: [...track.segments, ...added].sort(byStart),
	});
}

export function removeSegment(
	doc: VideoDocument,
	loc: SegmentLocation,
): VideoDocument {
	return setTrack(doc, loc.trackIndex, {
		...loc.track,
		segments: loc.track.segments.filter((_, i) => i !== loc.index),
	});
}

/** The slots without their targets on `gone` segments; a slot left with none goes. */
export function withoutSlotTargets(
	doc: VideoDocument,
	gone: ReadonlySet<string>,
): VideoDocument {
	if (!doc.slots.some((s) => s.targets.some((t) => gone.has(t.segment_id))))
		return doc;
	const slots = doc.slots
		.map((s) =>
			s.targets.some((t) => gone.has(t.segment_id))
				? { ...s, targets: s.targets.filter((t) => !gone.has(t.segment_id)) }
				: s,
		)
		.filter((s) => s.targets.length > 0);
	return { ...doc, slots };
}

export function setAsset(
	doc: VideoDocument,
	index: number,
	asset: Asset,
): VideoDocument {
	return { ...doc, assets: doc.assets.with(index, asset) };
}

/**
 * With a media bin (`docs/editor-structure.md` 8) an imported file stays in the project's asset list when its last
 * segment goes: video, image and sound assets that no provider made. Set to false and the old rule is back (every
 * unused candidate is dropped), which is the whole change when the choice B3 is "no bin".
 */
export const KEEP_IMPORTED_FILES = true;

const BIN_KINDS: readonly string[] = ["video", "image", "audio"];

/**
 * An asset a person brought in: a file kind with no provider record, or with a 출처 기록 only (a sound fetched by
 * 소리 검색 is a file the person picked, not something a provider made), or a picture cut out of a capture
 * (`CAPTURE_PROVIDER`: the mark names the capture, the file is still the person's), or the sound 오디오 추출 took from a
 * video (`EXTRACT_AUDIO_PROVIDER`: the mark only names the video's origin). The bin keeps it.
 */
export function isImportedFile(asset: {
	readonly kind: string;
	readonly provenance?: Provenance;
}): boolean {
	return (
		BIN_KINDS.includes(asset.kind) &&
		(asset.provenance === undefined ||
			isFetchedProvenance(asset.provenance) ||
			asset.provenance.provider === CAPTURE_PROVIDER ||
			asset.provenance.provider === EXTRACT_AUDIO_PROVIDER)
	);
}

/**
 * Drop assets no segment points at any more (only the given candidates are checked). Imported files stay
 * (`KEEP_IMPORTED_FILES`) unless `keepFiles` says otherwise; made assets (placeholder, text, solid, provider
 * output) go.
 */
export function dropUnusedAssets(
	doc: VideoDocument,
	candidates: readonly string[],
	options: { readonly keepFiles?: boolean } = {},
): VideoDocument {
	const keepFiles = options.keepFiles ?? KEEP_IMPORTED_FILES;
	// a dropped 복합 조각 asset takes the assets only its inner timeline used with it (nested ones too)
	const wanted = new Set(candidates);
	let dropped = new Set<string>();
	for (;;) {
		const kept = doc.assets.filter((a) => !dropped.has(a.id));
		const used = assetIdsOf(allTracks({ tracks: doc.tracks, assets: kept }));
		const next = new Set(
			kept
				.filter(
					(a) =>
						wanted.has(a.id) &&
						!used.has(a.id) &&
						!(keepFiles && isImportedFile(a)),
				)
				.map((a) => a.id),
		);
		if (next.size === 0) break;
		dropped = new Set([...dropped, ...next]);
		for (const a of doc.assets)
			if (next.has(a.id) && a.timeline)
				for (const id of assetIdsOf(a.timeline.tracks)) wanted.add(id);
	}
	if (dropped.size === 0) return doc;
	return {
		...doc,
		assets: doc.assets.filter((m) => !dropped.has(m.id)),
	};
}

/** Add `edited` markers when a person made the change; AI and system edits leave the markers as they are. */
export function markEdited(
	segment: Segment,
	actor: Actor,
	fields: readonly string[],
): Segment {
	if (actor !== "human" || fields.length === 0) return segment;
	if (fields.every((f) => segment.edited?.[f] === true)) return segment;
	const edited: { [field: string]: true } = { ...segment.edited };
	for (const f of fields) edited[f] = true;
	return { ...segment, edited };
}

/** `segments` with the ones in `starts` (id -> start) moved there; a person's move marks `at_us` edited, as a drag would. */
export function moveStarts(
	segments: readonly Segment[],
	starts: ReadonlyMap<string, number>,
	actor: Actor,
): Segment[] {
	return segments.map((s) => {
		const at_us = starts.get(s.id);
		return at_us === undefined
			? s
			: markEdited({ ...s, at_us }, actor, ["at_us"]);
	});
}

/** Copy of an object without one key (to keep stored JSON free of undefined values). */
export function without<T extends object, K extends keyof T>(
	value: T,
	key: K,
): Omit<T, K> {
	const { [key]: _drop, ...rest } = value;
	return rest;
}

// ---------- reading what an insert names (segment.add, segment.insert) ----------

export function kindOf(
	kinds: KindLookup,
	id: string,
	path: string,
): KindContract {
	const kind = kinds.get(id);
	if (!kind) fail("bad_params", path, `kind "${id}" is not registered`);
	return kind;
}

/**
 * Read an asset description ({id?, kind, name?, source?, provenance?, props?, capcut?}) and build the node. `capcut`
 * (CapCut fields, for a document imported from a draft) is carried as given and never read here: the CapCut writer
 * makes the new entry from it (packages/core/capcut/new-entries.ts).
 */
export function readAsset(p: Params, kinds: KindLookup): Asset {
	const kind = p.string("kind");
	kindOf(kinds, kind, "params.kind");
	const capcut = p.optObject("capcut") as CapcutFields | undefined;
	const made = createAsset(kinds, {
		kind,
		...defined({
			id: p.optString("id"),
			name: p.has("name") ? p.text("name") : undefined,
			source: p.optObject("source") as Locator | undefined,
			provenance: p.optObject("provenance") as Provenance | undefined,
			props: p.optObject("props") as Props | undefined,
		}),
	});
	p.done();
	return capcut === undefined ? made : { ...made, capcut };
}

export function addAsset(doc: VideoDocument, asset: Asset): VideoDocument {
	if (doc.assets.some((m) => m.id === asset.id))
		conflict("asset.id", `asset "${asset.id}" already exists`);
	return { ...doc, assets: [...doc.assets, asset] };
}

export function readSource(p: Params, key: string): SourceRange {
	const s = p.nested(key);
	const range = { in_us: s.int("in_us"), out_us: s.int("out_us") };
	s.done();
	return range;
}

// ---------- keyframes and the end edge of a segment ----------

/**
 * The speed curve (곡선 속도) on [from, to] of the old segment time, shifted so `from` becomes 0, with the curve's
 * values at both ends and the retained parts of its easing curves. Source time uses the planner's numerical integral.
 */
function sliceSpeed(
	column: readonly Keyframe[],
	from: number,
	to: number,
): Keyframe[] {
	const clipped = clipColumn(column, from, to);
	// Outside its first/last point the original speed holds; keep explicit end points on the new piece.
	if (clipped[0]?.at_us !== 0)
		clipped.unshift({
			at_us: 0,
			value: evaluateKeyframes(column, from),
			interp: "hold",
		});
	const end = to - from;
	if (clipped.at(-1)?.at_us !== end)
		clipped.push({
			at_us: end,
			value: evaluateKeyframes(column, to),
			interp: "linear",
		});
	return clipped;
}

/**
 * The keyframes of [from, to] of the old segment time, shifted so `from` becomes 0, drawing the same values there:
 * a move that crosses an edge is cut on it (planner/keyframes.ts clipColumn), so a split half or a trimmed segment
 * keeps its motion. `from` and `to` may lie outside the old segment (an edge trimmed outwards). The speed column
 * keeps its values at both ends.
 */
export function sliceKeyframes(
	keyframes: Segment["keyframes"],
	from: number,
	to: number,
	clock?: SourceClock,
): Segment["keyframes"] | undefined {
	if (!keyframes && !clock?.speed) return undefined;
	const out: { [prop: string]: readonly Keyframe[] } = {};
	const columns = clock?.speed
		? { ...keyframes, speed: clock.speed }
		: keyframes;
	for (const [prop, column] of Object.entries(columns ?? {})) {
		if (prop === "speed" && column.length > 0) {
			// Re-extending a trimmed piece can reveal points outside its current editable curve.
			const offset = clock?.speed ? clock.offset_us : 0;
			out[prop] = sliceSpeed(column, offset + from, offset + to);
			continue;
		}
		const kept = to > from ? clipColumn(column, from, to) : [];
		if (kept.length > 0) out[prop] = kept;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

export function withKeyframes(
	segment: Segment,
	keyframes: Segment["keyframes"] | undefined,
): Segment {
	const base = without(segment, "keyframes");
	return keyframes ? { ...base, keyframes } : base;
}

/**
 * `segment` with its end at `duration` after its start: the asset range follows at the same speed (a speed curve is
 * cut or held on the new end) and the keyframes are cut on it. The one end-edge trim: `segment.trim`'s end edge and
 * the retime that makes a video give way to the next segment (`script.set_word_times`, #1755) both call it. The
 * `edited` markers are the caller's.
 */
export function endedAfter(segment: Segment, duration: number): Segment {
	return sliceSegmentTime(segment, 0, duration);
}

/** Slice a segment's editable range and keyframes, retaining the original media clock for playback. */
export function sliceSegmentTime(
	segment: Segment,
	from: number,
	to: number,
): Segment {
	if (from === 0 && to === segment.duration_us) return segment;
	const duration = to - from;
	if (!Number.isSafeInteger(duration) || duration <= 0)
		fail(
			"bad_params",
			"params",
			"the edited segment must keep a positive duration in whole microseconds",
		);
	let next: Segment = { ...segment, duration_us: duration };
	const columns = sliceKeyframes(
		segment.keyframes,
		from,
		to,
		segment.source_clock,
	);
	if (segment.source) {
		const baseOffset = segment.source_clock?.offset_us ?? 0;
		if (
			!Number.isSafeInteger(baseOffset + from) ||
			!Number.isSafeInteger(baseOffset + to)
		)
			fail(
				"bad_params",
				"params",
				"the edit exceeds the source clock's exact microsecond range",
			);
		const source = {
			in_us: from === 0 ? segment.source.in_us : sourceTime(segment, from),
			out_us:
				to === segment.duration_us
					? segment.source.out_us
					: sourceTime(segment, to),
		};
		if (source.out_us <= source.in_us)
			fail(
				"bad_params",
				"params",
				"the edit would leave an empty rounded source range; choose another timeline position",
			);
		if (columns?.speed?.some((k) => k.value < SPEED_MIN || k.value > SPEED_MAX))
			fail(
				"bad_params",
				"params",
				"the cut crosses a speed curve outside the editable speed range; choose another timeline position",
			);
		const clock = sourceClockSlice(segment, from);
		next = { ...next, source, ...(clock ? { source_clock: clock } : {}) };
	}
	return withKeyframes(next, columns);
}
