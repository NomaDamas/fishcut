// The commands of the approved basic-edit list. Each is one class; createDefaultCommands registers them.
// Handlers check preconditions (ids exist, params well formed); everything the document check can judge
// (overlap, ranges, layers, kinds on tracks) is left to the runner's validateDocument on the batch result.
import {
	type Asset,
	createSegment,
	createTrack,
	frameDurationCeilUs,
	INTERPOLATIONS,
	type Interpolation,
	innerOnlyAssets,
	type Keyframe,
	type KindLookup,
	MAX_CANVAS_FPS,
	MAX_CANVAS_SIDE,
	magnetWorks,
	type Props,
	resizeGuides,
	type Segment,
	type SourceRange,
	segmentsUsingAsset,
	TIMINGS,
	type Timing,
	TRACK_TYPES,
	type VideoDocument,
} from "../document/index.ts";
import { defined, type Json } from "../kernel/index.ts";
import {
	ADJUST_PROPS,
	BLEND_MODES,
	CROP_EDGES,
	SPEED_EFFECT_IDS,
	SPEED_MAX,
	SPEED_MIN,
} from "../kinds/builtin.ts";
import {
	ANIMATION_SLOTS,
	type AnimationSlot,
	animationField,
	animationPreset,
	animationPresets,
} from "../kinds/segment-animation.ts";
import { EASING_PRESET_NAMES, EASING_PRESETS } from "../planner/keyframes.ts";
import { averageSpeed, curveMean } from "../planner/speed.ts";
import { SPEED_EFFECTS } from "../planner/speed-effects.ts";
import type { Stage3dKit } from "../providers/visual/stage3d-kit-schema.ts";
import { CommandHandler, CommandRegistry } from "./command.ts";
import {
	BindSoundsCommand,
	deletedWith,
	rebindMovedSound,
} from "./dependents.ts";
import { LinkDraftCommand } from "./draft-link.ts";
import {
	addAsset,
	dropUnusedAssets,
	endedAfter,
	insertSegments,
	kindOf,
	locateAsset,
	locateSegment,
	locateTrack,
	markEdited,
	readAsset,
	readSource,
	removeSegment,
	type SegmentLocation,
	setAsset,
	setTrack,
	sliceKeyframes,
	sliceSegmentTime,
	updateSegment,
	withKeyframes,
	without,
	withoutSlotTargets,
} from "./edit.ts";
import { registerFrameSoundCommands } from "./frame-sounds.ts";
import {
	AddGuideCommand,
	ClearGuidesCommand,
	DeleteGuideCommand,
	SetGridCommand,
	SetGuideCommand,
} from "./guides.ts";
import {
	AddNoteCommand,
	DeleteNoteCommand,
	followNoteAnchors,
	ReopenNoteCommand,
	ResolveNoteCommand,
	SetNoteCommand,
} from "./notes.ts";
import { Params } from "./params.ts";
import {
	PICTURE_LOOK_COMMANDS,
	SetCurvesCommand,
	SetHslCommand,
	SetLutCommand,
	SetWheelsCommand,
} from "./picture-look.ts";
import { SetStemsCommand } from "./reference.ts";
import {
	EstimateTimesCommand,
	InsertLineCommand,
	SetAnchorsCommand,
	SetReadingCommand,
	SetScriptCommand,
	SetWordTimesCommand,
} from "./script.ts";
import { SEGMENT_TOOL_COMMANDS } from "./segment-tools.ts";
import { SplitSegmentCommand } from "./split-segment.ts";
import { SetStage3dCutCommand } from "./stage3d.ts";
import { registerTemplateCommands } from "./template-commands.ts";
import {
	InsertSegmentCommand,
	moveDependents,
	moveSegment,
	placeSegments,
	repackAt,
	SetMainTrackCommand,
	settle,
} from "./timeline.ts";
import {
	type Actor,
	badParam,
	type CommandContext,
	conflict,
	fail,
	notFound,
} from "./types.ts";

// ---------- shared pieces ----------

/** A 속도 효과 belongs to its own curve: a new speed or curve takes it away (segment.set_speed_effect sets it after). */
function withoutSpeedEffect(segment: Segment): Segment {
	if (segment.props.speed_effect === undefined) return segment;
	const { speed_effect: _gone, ...props } = segment.props;
	return { ...segment, props };
}

/** Fields a regeneration may propose for the segment. Applied only where no `edited` marker says otherwise. */
interface SegmentProposal {
	readonly duration_us?: number;
	readonly source?: SourceRange;
	readonly timing?: Timing;
	readonly props?: Props;
}

function readProposal(p: Params | undefined): SegmentProposal {
	if (!p) return {};
	const proposal: SegmentProposal = {
		...(p.has("duration_us") ? { duration_us: p.int("duration_us") } : {}),
		...(p.has("source") ? { source: readSource(p, "source") } : {}),
		...(p.has("timing") ? { timing: p.oneOf("timing", TIMINGS) } : {}),
		...(p.has("props") ? { props: p.object("props") as Props } : {}),
	};
	p.done();
	return proposal;
}

/**
 * Point a segment at another asset and keep what a person edited. The segment keeps its id, position,
 * trims, volume and keyframes; a placeholder segment turns into the kind of the finished asset. Proposed
 * values (new length, new range, new props) land only on fields without an `edited` marker.
 */
export function swapAsset(
	segment: Segment,
	asset: Asset,
	kinds: KindLookup,
	proposal: SegmentProposal,
	actor: Actor,
	/** Identical media retain the original time mapping across duration probes. A placeholder with unconfirmed
	 * media identity keeps its earlier one-frame tolerance against the completed asset length. */
	clockPolicy?: "same-media" | number,
): Segment {
	const assetKind = kindOf(kinds, asset.kind, "params.asset.kind");
	// A placeholder standing in for the segment's own kind keeps the segment kind (regeneration in place).
	const kind =
		assetKind.standsInFor(asset) === segment.kind
			? kindOf(kinds, segment.kind, "params.segment_id")
			: assetKind;
	const edited = segment.edited ?? {};
	const free = (field: string) => edited[field] !== true;
	let next: Segment = {
		...without(segment, "source_clock"),
		asset_id: asset.id,
	};

	if (segment.kind !== kind.id) {
		// Kind switch (placeholder -> video): new kind defaults, old values where the new kind has the field.
		const props: { [f: string]: Json } = { ...kind.segmentDefaults() };
		for (const [f, v] of Object.entries(segment.props))
			if (kind.hasField(f)) props[f] = v;
		const keyframes: { [prop: string]: readonly Keyframe[] } = {};
		for (const [f, column] of Object.entries(segment.keyframes ?? {}))
			if (kind.isAnimatable(f)) keyframes[f] = column;
		next = withKeyframes(
			{ ...next, kind: kind.id, props },
			Object.keys(keyframes).length > 0 ? keyframes : undefined,
		);
		if (next.edited) {
			const kept: { [f: string]: true } = {};
			for (const f of Object.keys(next.edited)) {
				const field = f.startsWith("props.")
					? f.slice(6)
					: f.startsWith("keyframes.")
						? f.slice(10)
						: undefined;
				if (
					field === undefined ||
					(f.startsWith("props.")
						? kind.hasField(field)
						: kind.isAnimatable(field))
				)
					kept[f] = true;
			}
			next = {
				...without(next, "edited"),
				...(Object.keys(kept).length > 0 ? { edited: kept } : {}),
			};
		}
	}

	if (proposal.duration_us !== undefined && free("duration_us"))
		next = { ...next, duration_us: proposal.duration_us };
	if (proposal.timing !== undefined && free("timing"))
		next = { ...next, timing: proposal.timing };
	if (proposal.props) {
		const props = { ...next.props };
		for (const [f, v] of Object.entries(proposal.props))
			if (free(`props.${f}`)) props[f] = v;
		next = { ...next, props };
	}
	if (kind.timed) {
		if (proposal.source !== undefined && free("source"))
			next = { ...next, source: proposal.source };
		else if (next.source === undefined)
			next = { ...next, source: { in_us: 0, out_us: next.duration_us } };
	} else if (next.source !== undefined) next = without(next, "source");

	const clock = segment.source_clock;
	if (
		clock &&
		clockPolicy !== undefined &&
		next.source &&
		next.source.in_us === segment.source?.in_us &&
		next.source.out_us === segment.source.out_us &&
		next.duration_us === segment.duration_us &&
		next.keyframes?.speed === segment.keyframes?.speed
	) {
		const length = assetKind.assetDuration(asset);
		if (
			clockPolicy === "same-media" ||
			length === undefined ||
			clock.source.out_us <= length + clockPolicy
		)
			next = { ...next, source_clock: clock };
	}
	return markEdited(next, actor, ["asset_id"]);
}

// ---------- assets and inserting ----------

export class AddAssetCommand extends CommandHandler {
	readonly type = "asset.add";
	readonly description =
		"Add an asset (file, text, placeholder) to the pool without placing it";
	readonly params = {
		id: "Optional id",
		kind: "Kind id (video, image, audio, text, placeholder, ...)",
		name: "Optional display name",
		source: "Locator {root, path, sha256, bytes?} for file kinds",
		provenance:
			"Provider record for generated assets, or the capture a cropped picture was cut from (provider fishcut.capture, recipe_hash, params.capture_source)",
		props: "Kind props (merged over the kind defaults)",
		capcut:
			"CapCut fields of a new asset in a document imported from a draft ({list, new_entry}); carried as given",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		return addAsset(doc, readAsset(p, ctx.kinds));
	}
}

export class DeleteAssetCommand extends CommandHandler {
	readonly type = "asset.delete";
	readonly description =
		"Remove an asset nothing uses from the project's asset list (the media bin's delete). A segment that points at it, or a reference note on it, refuses with conflict; the file in the project folder stays";
	readonly params = { asset_id: "Asset to remove" };

	run(doc: VideoDocument, p: Params): VideoDocument {
		const { asset } = locateAsset(doc, p.string("asset_id"));
		p.done();
		const users = segmentsUsingAsset(doc.tracks, asset.id).map((s) => s.id);
		if (users.length > 0)
			conflict(
				"asset_id",
				`asset "${asset.id}" is used by ${users.length} segment${users.length === 1 ? "" : "s"} (${users.slice(0, 3).join(", ")}${users.length > 3 ? ", ..." : ""}); delete them first`,
			);
		const compound = innerOnlyAssets(doc).get(asset.id);
		if (compound)
			conflict(
				"asset_id",
				`asset "${asset.id}" is used inside the 복합 조각 asset "${compound.id}", whose inner timeline is read only; delete the 조각 that use the compound instead`,
			);
		if (doc.notes?.some((n) => n.reference_id === asset.id))
			conflict(
				"asset_id",
				`asset "${asset.id}" has reference notes; resolve or delete them first`,
			);
		return { ...doc, assets: doc.assets.filter((a) => a.id !== asset.id) };
	}
}

/** The props that come from probing a file; `asset.refresh_props` may change these and nothing else. */
export const PROBE_FACT_PROPS = [
	"duration_us",
	"width",
	"height",
	"has_audio",
	"has_alpha",
] as const;

export class RefreshAssetPropsCommand extends CommandHandler {
	readonly type = "asset.refresh_props";
	readonly description =
		"Write what a fresh probe of the asset's file says (size as shown, length, sound, alpha) over its stored facts, e.g. after the probe learned to read a phone clip's display rotation";
	readonly params = {
		asset_id: "Asset whose facts change",
		props: `Probe facts to set: ${PROBE_FACT_PROPS.join(", ")}`,
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const { index, asset } = locateAsset(doc, p.string("asset_id"));
		const given = p.object("props");
		p.done();
		for (const key of Object.keys(given))
			if (!(PROBE_FACT_PROPS as readonly string[]).includes(key))
				badParam(
					`props.${key}`,
					`${key} is not a probe fact (${PROBE_FACT_PROPS.join(", ")})`,
				);
		const props = { ...asset.props, ...(given as Props) };
		const assets = doc.assets.slice();
		assets[index] = { ...asset, props };
		return { ...doc, assets };
	}
}

export class AddSegmentCommand extends CommandHandler {
	readonly type = "segment.add";
	readonly description =
		"Place a segment on a track, optionally adding its asset in the same step";
	readonly params = {
		track_id: "Track to place on",
		id: "Optional segment id",
		asset_id: "Existing asset (or give `asset`)",
		asset:
			"New asset description, added to the pool (same fields as asset.add)",
		kind: "Segment kind, defaults to the asset kind",
		at_us: "Timeline start",
		duration_us: "Length on the timeline",
		source:
			"{in_us, out_us} range of the asset, timed kinds only (default 0..duration)",
		timing: "estimated | measured (default estimated)",
		props: "Segment props (merged over the kind defaults)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const { index } = locateTrack(doc, p.string("track_id"));
		let next = doc;
		let asset: Asset;
		const inline = p.optNested("asset");
		if (inline) {
			asset = readAsset(inline, ctx.kinds);
			next = addAsset(next, asset);
			if (p.has("asset_id"))
				badParam("asset_id", "give asset_id or asset, not both");
		} else asset = locateAsset(doc, p.string("asset_id")).asset;
		const kind = p.optString("kind") ?? asset.kind;
		kindOf(ctx.kinds, kind, "params.kind");
		const segment = createSegment(ctx.kinds, {
			kind,
			asset_id: asset.id,
			at_us: p.int("at_us"),
			duration_us: p.int("duration_us"),
			...(p.has("id") ? { id: p.string("id") } : {}),
			...(p.has("source") ? { source: readSource(p, "source") } : {}),
			...(p.has("timing") ? { timing: p.oneOf("timing", TIMINGS) } : {}),
			...(p.has("props") ? { props: p.object("props") as Props } : {}),
		});
		p.done();
		return insertSegments(next, index, [segment]);
	}
}

// ---------- cutting and timing ----------

/**
 * 워터마크 follow their 도형 in time (#1252), in the same command: a 도형 moved by Δ moves its watermarks by Δ; a 도형
 * whose length changed (trimmed) gives its watermarks its own start and length (keyframes keep their timeline
 * instants). A watermark that would overlap a segment of its track goes onto a new track right above, as overlays
 * following the main track do. Watermarks the gesture already moved (overlays that followed the main track) and
 * those on locked tracks stay.
 */
function followShapes(
	before: VideoDocument,
	after: VideoDocument,
	ctx: CommandContext,
): VideoDocument {
	if (after === before) return after;
	const was = new Map(
		before.tracks.flatMap((t) => t.segments).map((x) => [x.id, x]),
	);
	const changed = new Map<string, Map<string, Segment>>();
	for (const track of after.tracks) {
		if (track.locked) continue;
		for (const child of track.segments) {
			const ownerId = child.props.watermark_owner_id;
			if (typeof ownerId !== "string") continue;
			const old = was.get(ownerId);
			const owner = after.tracks
				.flatMap((t) => t.segments)
				.find((x) => x.id === ownerId);
			const childWas = was.get(child.id);
			if (old?.kind !== "solid" || owner?.kind !== "solid" || !childWas)
				continue;
			if (old.at_us === owner.at_us && old.duration_us === owner.duration_us)
				continue;
			if (
				childWas.at_us !== child.at_us ||
				childWas.duration_us !== child.duration_us
			)
				continue;
			let next: Segment;
			if (old.duration_us === owner.duration_us)
				next = markEdited(
					{ ...child, at_us: child.at_us + owner.at_us - old.at_us },
					ctx.actor,
					["at_us"],
				);
			else {
				const from = owner.at_us - child.at_us;
				next = markEdited(
					withKeyframes(
						{
							...without(child, "source_clock"),
							at_us: owner.at_us,
							duration_us: owner.duration_us,
						},
						sliceKeyframes(child.keyframes, from, from + owner.duration_us),
					),
					ctx.actor,
					["at_us", "duration_us"],
				);
			}
			const onTrack = changed.get(track.id) ?? new Map<string, Segment>();
			onTrack.set(child.id, next);
			changed.set(track.id, onTrack);
		}
	}
	let doc = after;
	for (const [trackId, segments] of changed)
		doc = placeSegments(doc, trackId, segments);
	return doc;
}

export class TrimSegmentCommand extends CommandHandler {
	readonly type = "segment.trim";
	readonly description =
		"Drag one edge of a segment to a timeline time; the asset range follows at the same speed. On the main track with its magnet on the segment keeps its start (a start trim moves only the asset in-point) and the segments after it follow the change of length; a segment bound to script words does not move, so pushing into it is refused, and a trim that shortens a segment before it leaves a gap before it (the screen warns). A 도형 (solid) gives its 워터마크 its new start and length. With the magnet off, a main segment's moved start takes the sounds that mark it (its 딸린 조각 by the audio rule) along; a word-bound sound's moved start is bound again where it now starts";
	readonly params = {
		segment_id: "Segment to trim",
		edge: "start | end",
		to_us: "New timeline time of that edge",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const edge = p.oneOf("edge", ["start", "end"] as const);
		const to = p.int("to_us");
		p.done();
		const s = loc.segment;
		// an edge dragged back to where it was (a press that moved and came back) is no change, so no history entry
		if (to === (edge === "start" ? s.at_us : s.at_us + s.duration_us))
			return doc;
		const magnet = magnetWorks(loc.track);
		let next: Segment;
		if (edge === "start") {
			const sliced = sliceSegmentTime(s, to - s.at_us, s.duration_us);
			// The magnet keeps the start in place on a start trim.
			next = markEdited(magnet ? sliced : { ...sliced, at_us: to }, ctx.actor, [
				...(magnet ? [] : ["at_us"]),
				"duration_us",
				...(s.source ? ["source"] : []),
			]);
		} else {
			next = markEdited(endedAfter(s, to - s.at_us), ctx.actor, [
				"duration_us",
				...(s.source ? ["source"] : []),
			]);
		}
		if (!magnet) {
			let after = updateSegment(doc, loc, next);
			// a moved start of a main segment takes the sounds that mark it along; a moved start of a word-bound sound
			// is bound again where it now starts (#1626)
			if (next.at_us !== s.at_us)
				after =
					loc.track.main !== undefined
						? moveDependents(
								doc,
								after,
								new Map([[s.id, next.at_us - s.at_us]]),
								ctx.actor,
								(d) => d.rule === "sound" && !d.outlasts,
							)
						: rebindMovedSound(after, s.id);
			return followShapes(doc, after, ctx);
		}
		// the magnet cannot pull a segment bound to words, so a shorter segment leaves a gap before it; the trim is
		// taken and the screen warns (#1814, widerGapBeforePinned)
		return followShapes(
			doc,
			settle(
				doc,
				repackAt(updateSegment(doc, loc, next), loc.trackIndex, ctx.actor),
				ctx,
			),
			ctx,
		);
	}
}

export class SetSourceCommand extends CommandHandler {
	readonly type = "segment.set_source";
	readonly description =
		"Set the in/out points of the asset range; the timeline length follows at the same speed, or with duration_us it is that length and the speed follows (on the main track with its magnet on, the segments after it follow the change of length)";
	readonly params = {
		segment_id: "Timed segment (video, audio)",
		in_us: "Asset time where playback starts",
		out_us: "Asset time where playback ends",
		duration_us:
			"Optional timeline length to keep (the speed becomes range / length), e.g. a made file that already plays at the segment's pace",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const in_us = p.int("in_us");
		const out_us = p.int("out_us");
		const length = p.optInt("duration_us");
		p.done();
		const s = loc.segment;
		if (!s.source)
			badParam("segment_id", `segment "${s.id}" has no asset range`);
		if (out_us <= in_us) badParam("out_us", "out_us must be after in_us");
		if (length !== undefined && length < 1)
			badParam("duration_us", "duration_us must be positive");
		const curve = s.keyframes?.speed ?? s.source_clock?.speed;
		if (
			in_us === s.source.in_us &&
			out_us === s.source.out_us &&
			(length === undefined || (length === s.duration_us && !curve?.length))
		)
			return doc;
		const duration =
			length ?? Math.max(1, Math.round((out_us - in_us) / averageSpeed(s)));
		let next: Segment = {
			...without(s, "source_clock"),
			source: { in_us, out_us },
			duration_us: duration,
		};
		const sliced = sliceKeyframes(s.keyframes, 0, duration);
		// a given length means the file already plays at the segment's pace: a speed curve no longer applies
		const kept =
			length !== undefined && sliced
				? Object.fromEntries(
						Object.entries(sliced).filter(([prop]) => prop !== "speed"),
					)
				: sliced;
		next = withKeyframes(next, kept);
		const set = updateSegment(
			doc,
			loc,
			markEdited(next, ctx.actor, ["source", "duration_us"]),
		);
		if (!magnetWorks(loc.track)) return set;
		return settle(doc, repackAt(set, loc.trackIndex, ctx.actor), ctx);
	}
}

/** Keyframe times stretched by `k` (a new length at the same source range); two landing on one µs keep the later. */
function scaleKeyframes(
	keyframes: Segment["keyframes"],
	k: number,
	duration: number,
): Segment["keyframes"] | undefined {
	if (!keyframes) return undefined;
	const out: { [prop: string]: readonly Keyframe[] } = {};
	for (const [prop, column] of Object.entries(keyframes)) {
		const byTime = new Map<number, Keyframe>();
		for (const kf of column) {
			const at = Math.min(duration, Math.round(kf.at_us * k));
			byTime.set(at, { ...kf, at_us: at });
		}
		out[prop] = [...byTime.values()].sort((a, b) => a.at_us - b.at_us);
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

/** The timed segment (with a source range and the speed fields) or a bad_params error. */
function requireSpeed(loc: SegmentLocation, ctx: CommandContext): void {
	const kind = kindOf(ctx.kinds, loc.segment.kind, "params.segment_id");
	if (!loc.segment.source || !kind.hasField("keep_pitch"))
		badParam(
			"segment_id",
			`a ${kind.id} segment has no speed (only video and audio segments with an asset range)`,
		);
}

function readSpeed(p: Params, key: string, path: string): number {
	const v = p.number(key);
	if (!(v >= SPEED_MIN && v <= SPEED_MAX))
		fail("bad_params", path, `speed must lie in ${SPEED_MIN}..${SPEED_MAX}`);
	return v;
}

/** The new length and keyframes of a segment, then the magnet's follow-up: one history entry. */
function applyLength(
	doc: VideoDocument,
	loc: SegmentLocation,
	next: Segment,
	ctx: CommandContext,
	fields: readonly string[],
): VideoDocument {
	const set = updateSegment(
		doc,
		loc,
		markEdited(without(next, "source_clock"), ctx.actor, fields),
	);
	if (!magnetWorks(loc.track)) return set;
	return settle(doc, repackAt(set, loc.trackIndex, ctx.actor), ctx);
}

export class SetSpeedCommand extends CommandHandler {
	readonly type = "segment.set_speed";
	readonly description =
		"Set the constant 속도 of a video or audio segment (0.1-100x): the asset range stays, the timeline length becomes range / speed and keyframes stretch with it; a speed curve goes. On the main track with its magnet on the segments after it follow";
	readonly params = {
		segment_id: "Video or audio segment",
		speed: `Source time per timeline time, ${SPEED_MIN}..${SPEED_MAX}; leave it out to change only keep_pitch (a speed curve stays)`,
		keep_pitch:
			"Optional: true keeps the sound's pitch (the default), false lets the pitch follow the speed",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const speed = p.has("speed")
			? readSpeed(p, "speed", "params.speed")
			: undefined;
		const keepPitch = p.optBoolean("keep_pitch");
		p.done();
		requireSpeed(loc, ctx);
		const s = loc.segment;
		const curve = !!(
			s.keyframes?.speed?.length || s.source_clock?.speed?.length
		);
		if (speed === undefined || (!curve && speed === averageSpeed(s))) {
			// Keep the original source clock even when the user resubmits its constant speed alongside a pitch edit.
			if (keepPitch === undefined) {
				if (speed !== undefined) return doc;
				badParam("speed", "give speed, keep_pitch or both");
			}
			const props: { [field: string]: Json } = { ...s.props };
			if (keepPitch) delete props.keep_pitch;
			else props.keep_pitch = false;
			if (props.keep_pitch === s.props.keep_pitch) return doc;
			return updateSegment(
				doc,
				loc,
				markEdited({ ...s, props }, ctx.actor, ["props.keep_pitch"]),
			);
		}
		const src = s.source as SourceRange;
		const duration = Math.max(1, Math.round((src.out_us - src.in_us) / speed));
		const props: { [field: string]: Json } = { ...s.props };
		if (keepPitch === true) delete props.keep_pitch;
		if (keepPitch === false) props.keep_pitch = false;
		if (
			duration === s.duration_us &&
			!s.source_clock &&
			!curve &&
			props.keep_pitch === s.props.keep_pitch
		)
			return doc;
		const rest = s.keyframes ? { ...s.keyframes } : undefined;
		if (rest) delete rest.speed;
		const next = withKeyframes(
			withoutSpeedEffect({ ...s, duration_us: duration, props }),
			scaleKeyframes(
				rest && Object.keys(rest).length > 0 ? rest : undefined,
				duration / s.duration_us,
				duration,
			),
		);
		return applyLength(doc, loc, next, ctx, [
			"duration_us",
			...(keepPitch !== undefined ? ["props.keep_pitch"] : []),
			...(curve ? ["keyframes.speed"] : []),
		]);
	}
}

export class SetSpeedCurveCommand extends CommandHandler {
	readonly type = "segment.set_speed_curve";
	readonly description =
		"Set the 곡선 속도 of a video or audio segment: speed points along it (x = 0..1 of its length); the whole asset range still plays and the timeline length becomes range / the curve's mean speed. null removes the curve (constant speed at the same length)";
	readonly params = {
		segment_id: "Video or audio segment",
		points: `[{x: 0..1, speed: ${SPEED_MIN}..${SPEED_MAX}, easing?: ${EASING_PRESET_NAMES.join(" | ")}}] (2 or more, x rising), or null`,
		snap_to_frame:
			"Round a new length to the nearest whole canvas frame (default: false)",
		bezier:
			"Optional common [x1,y1,x2,y2] interpolation for all points. Give either this or per-point easing.",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const raw = p.raw("points");
		const bezier = p.raw("bezier");
		const snapToFrame = p.optBoolean("snap_to_frame") ?? false;
		p.done();
		requireSpeed(loc, ctx);
		const kind = kindOf(ctx.kinds, loc.segment.kind, "params.segment_id");
		if (!kind.isAnimatable("speed") && raw !== null && raw !== undefined)
			badParam(
				"segment_id",
				`a ${kind.id} segment plays at one constant speed (a curve would move its picture and its sound apart); use segment.set_speed`,
			);
		const s = loc.segment;
		if (raw === null || raw === undefined) {
			if (!s.keyframes?.speed && !s.source_clock?.speed?.length) return doc;
			const rest = { ...s.keyframes };
			delete rest.speed;
			return applyLength(
				doc,
				loc,
				withKeyframes(
					withoutSpeedEffect(s),
					Object.keys(rest).length > 0 ? rest : undefined,
				),
				ctx,
				["keyframes.speed"],
			);
		}
		if (!Array.isArray(raw) || raw.length < 2)
			badParam("points", "points needs 2 or more points");
		if (
			bezier !== undefined &&
			(!Array.isArray(bezier) ||
				bezier.length !== 4 ||
				bezier.some((v) => typeof v !== "number" || !Number.isFinite(v)) ||
				![bezier[0], bezier[2]].every(
					(x) => typeof x === "number" && x >= 0 && x <= 1,
				))
		)
			badParam("bezier", "bezier must be [x1,y1,x2,y2] with x in 0..1");
		const SCALE = 1_000_000;
		const unit: Keyframe[] = [];
		raw.forEach((item, i) => {
			const q = new Params(item, `params.points[${i}]`);
			const x = q.number("x");
			const speed = readSpeed(q, "speed", `params.points[${i}].speed`);
			const easing = q.optOneOf("easing", EASING_PRESET_NAMES);
			q.done();
			if (bezier !== undefined && easing !== undefined)
				badParam("bezier", "give a common bezier or per-point easing");
			const prev = unit[unit.length - 1];
			if (!(x >= 0 && x <= 1) || (prev && Math.round(x * SCALE) <= prev.at_us))
				badParam(`points[${i}].x`, "x must rise strictly inside 0..1");
			const curve: Pick<Keyframe, "interp" | "bezier"> =
				bezier === undefined
					? EASING_PRESETS[easing ?? "linear"]
					: {
							interp: "bezier",
							bezier: bezier as unknown as NonNullable<Keyframe["bezier"]>,
						};
			unit.push({
				at_us: Math.round(x * SCALE),
				value: speed,
				interp: curve.interp,
				...(curve.bezier ? { bezier: [...curve.bezier] as const } : {}),
			} as Keyframe);
		});
		const src = s.source as SourceRange;
		const mean = curveMean(unit, SCALE);
		const exact = (src.out_us - src.in_us) / mean;
		const frameUs = (1_000_000 * doc.canvas.fps.den) / doc.canvas.fps.num;
		const duration = snapToFrame
			? Math.floor(Math.max(1, Math.round(exact / frameUs)) * frameUs)
			: Math.max(1, Math.round(exact));
		const column = unit.map((k) => ({
			...k,
			at_us: Math.round((k.at_us / SCALE) * duration),
		}));
		const others = s.keyframes ? { ...s.keyframes } : {};
		delete others.speed;
		const scaled =
			scaleKeyframes(
				Object.keys(others).length > 0 ? others : undefined,
				duration / s.duration_us,
				duration,
			) ?? {};
		const next = withKeyframes(
			withoutSpeedEffect({ ...s, duration_us: duration }),
			{ ...scaled, speed: column },
		);
		return applyLength(doc, loc, next, ctx, ["duration_us", "keyframes.speed"]);
	}
}

export class SetSpeedEffectCommand extends CommandHandler {
	readonly type = "segment.set_speed_effect";
	readonly description =
		"Set the 속도 효과 of a video or audio segment: its speed ramp (the 곡선 속도, so the length changes) and the look drawn where it runs fast. null takes the effect and its curve away (the length stays)";
	readonly params = {
		segment_id: "Video or audio segment",
		effect: `${SPEED_EFFECT_IDS.join(" | ")} | null`,
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const id = p.string("segment_id");
		const raw = p.raw("effect");
		p.done();
		const effect =
			raw === null || raw === undefined
				? null
				: (SPEED_EFFECT_IDS as readonly unknown[]).includes(raw)
					? (raw as (typeof SPEED_EFFECT_IDS)[number])
					: badParam(
							"effect",
							`effect must be one of ${SPEED_EFFECT_IDS.join(", ")} or null`,
						);
		const curved = new SetSpeedCurveCommand().run(
			doc,
			new Params(
				{
					segment_id: id,
					points: effect ? SPEED_EFFECTS[effect].points : null,
				},
				"params",
			),
			ctx,
		);
		const loc = locateSegment(curved, id);
		const { speed_effect: _old, ...props } = loc.segment.props;
		return updateSegment(
			curved,
			loc,
			markEdited(
				{
					...loc.segment,
					props: effect ? { ...props, speed_effect: effect } : props,
				},
				ctx.actor,
				["props.speed_effect"],
			),
		);
	}
}

export class MoveSegmentCommand extends CommandHandler {
	readonly type = "segment.move";
	readonly description =
		"Move a segment in time, to another track, or both. On the main track with its magnet on it goes in at the segment edge nearest at_us and the others close up behind it; taken off the main track it leaves no gap. The 딸린 조각 of every main segment that moved (the dragged one included) follow it, the 워터마크 on a moved 도형 (solid) move with it, a word-bound sound moved by hand is bound again where it now is (효과음 묶기), and an overlay track the move empties goes in the same command";
	readonly params = {
		segment_id: "Segment to move",
		at_us: "New timeline start (default: unchanged)",
		track_id:
			"Target track (default: unchanged); with to_new_track the track to put the new one above",
		to_new_track:
			"true: put the segment on a new overlay track right above track_id (or its own track); an audio track for sound",
		new_track_id: "Id for the new track (to_new_track only, default generated)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const at = p.optInt("at_us");
		const trackId = p.optString("track_id");
		const toNewTrack = p.optBoolean("to_new_track") === true;
		const newTrackId = p.optString("new_track_id");
		p.done();
		if (at === undefined && trackId === undefined && !toNewTrack)
			fail("bad_params", "params", "give at_us, track_id or both");
		if (newTrackId !== undefined && !toNewTrack)
			badParam("new_track_id", "new_track_id goes with to_new_track");
		const moved = moveSegment(
			doc,
			loc,
			{
				...defined({ at, trackId }),
				...(toNewTrack ? { toNewTrack } : {}),
				...defined({ newTrackId }),
			},
			ctx,
		);
		// a word-bound sound moved by hand is bound again where it now is (효과음 묶기, #1626)
		return followShapes(
			doc,
			moved === doc ? doc : rebindMovedSound(moved, loc.segment.id),
			ctx,
		);
	}
}

export class DeleteSegmentCommand extends CommandHandler {
	readonly type = "segment.delete";
	readonly description =
		"Remove a segment; its asset stays in the pool, slot targets on it are dropped. A main segment takes its 딸린 조각 with it (sounds that mark it and what starts on it on other tracks, not a frame's own tracks or locked ones); dependents: keep leaves them. A 도형 (solid) takes the 워터마크 put on it (watermark_owner_id) with it. On the main track with its magnet on the segments after it close up; an overlay track it empties goes in the same command";
	readonly params = {
		segment_id: "Segment to remove",
		dependents:
			"delete | keep: what happens to a main segment's 딸린 조각 (default delete)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const dependents =
			p.optOneOf("dependents", ["delete", "keep"] as const) ?? "delete";
		p.done();
		return settle(doc, this.#remove(doc, loc, ctx, dependents), ctx, {
			cleanup: true,
		});
	}

	#remove(
		doc: VideoDocument,
		loc: SegmentLocation,
		ctx: CommandContext,
		dependents: "delete" | "keep",
	): VideoDocument {
		const removedIds = new Set([loc.segment.id]);
		// 딸린 조각 go with their main segment (decision 2026-11-23, #1626)
		if (dependents === "delete" && loc.track.main !== undefined)
			for (const d of deletedWith(doc, loc.segment.id)) removedIds.add(d.id);
		const all = doc.tracks.flatMap((track) => track.segments);
		const solids = new Set(
			all
				.filter((s) => removedIds.has(s.id) && s.kind === "solid")
				.map((s) => s.id),
		);
		if (solids.size > 0)
			for (const child of all) {
				const owner = child.props.watermark_owner_id;
				if (typeof owner === "string" && solids.has(owner))
					removedIds.add(child.id);
			}
		let next = doc;
		for (const id of [...removedIds].reverse()) {
			const target = locateSegment(next, id);
			next = repackAt(
				removeSegment(next, target),
				target.trackIndex,
				ctx.actor,
			);
		}
		return withoutSlotTargets(next, removedIds);
	}
}

// ---------- tracks ----------

export class AddTrackCommand extends CommandHandler {
	readonly type = "track.add";
	readonly description =
		"Add an empty track; a visual track goes on top unless a layer is given";
	readonly params = {
		id: "Optional id",
		type: "visual | audio",
		name: "Optional name",
		layer:
			"Visual only: integer layer, higher draws on top (default: above the current top)",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const type = p.oneOf("type", TRACK_TYPES);
		const id = p.optString("id");
		const name = p.optString("name");
		let layer = p.optInt("layer");
		p.done();
		if (id !== undefined && doc.tracks.some((t) => t.id === id))
			conflict("id", `track "${id}" already exists`);
		if (type === "visual" && layer === undefined) {
			const layers = doc.tracks
				.filter((t) => t.type === "visual")
				.map((t) => t.layer ?? 0);
			layer = layers.length > 0 ? Math.max(...layers) + 1 : 0;
		}
		if (type === "audio" && layer !== undefined)
			badParam("layer", "audio tracks have no layer");
		const track = createTrack({
			type,
			...defined({ id, name, layer }),
		});
		return { ...doc, tracks: [...doc.tracks, track] };
	}
}

export class SetLayerCommand extends CommandHandler {
	readonly type = "track.set_layer";
	readonly description =
		"Change the draw order of a visual track; swap two layers by sending two of these in one batch";
	readonly params = {
		track_id: "Visual track",
		layer: "New integer layer, unique among visual tracks",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const { index, track } = locateTrack(doc, p.string("track_id"));
		const layer = p.int("layer");
		p.done();
		if (track.type !== "visual")
			badParam("track_id", "only visual tracks have a layer");
		return track.layer === layer
			? doc
			: setTrack(doc, index, { ...track, layer });
	}
}

// ---------- project settings (#1141, glossary 프로젝트 설정) ----------

export class SetCanvasCommand extends CommandHandler {
	readonly type = "canvas.set";
	readonly description =
		"Change the canvas size (screen ratio) or frame rate. A frame project keeps its frame's size";
	readonly params = {
		width: "Canvas width px (even, with height)",
		height: "Canvas height px (even, with width)",
		fps_num: "Frame rate numerator (with fps_den)",
		fps_den: "Frame rate denominator (with fps_num)",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const width = p.optInt("width");
		const height = p.optInt("height");
		const num = p.optInt("fps_num");
		const den = p.optInt("fps_den");
		p.done();
		if ((width === undefined) !== (height === undefined))
			fail("bad_params", "params", "width and height go together");
		if ((num === undefined) !== (den === undefined))
			fail("bad_params", "params", "fps_num and fps_den go together");
		if (width === undefined && num === undefined)
			fail(
				"bad_params",
				"params",
				"nothing to change: give width and height, or fps_num and fps_den",
			);
		for (const [key, v] of [
			["width", width],
			["height", height],
		] as const)
			if (v !== undefined && (v < 2 || v > MAX_CANVAS_SIDE || v % 2 !== 0))
				badParam(
					`${key}`,
					`${key} must be an even number of pixels from 2 to ${MAX_CANVAS_SIDE}`,
				);
		if (
			num !== undefined &&
			den !== undefined &&
			(num < 1 || den < 1 || num / den > MAX_CANVAS_FPS)
		)
			badParam(
				"fps_num",
				`the frame rate must be above 0 and at most ${MAX_CANVAS_FPS}`,
			);
		const size =
			width !== undefined && height !== undefined
				? { width, height }
				: undefined;
		// a frame's regions are pixel places on its own canvas: another size would put them in the wrong place
		if (
			size &&
			doc.frame &&
			(size.width !== doc.canvas.width || size.height !== doc.canvas.height)
		)
			conflict(
				"width",
				`a project made with the frame "${doc.frame}" keeps its canvas (${doc.canvas.width}x${doc.canvas.height}): its segments sit in the frame's pixel places; another shape the frame offers is chosen when the project is made (create --frame ${doc.frame} --aspect A)`,
			);
		const next = {
			...doc.canvas,
			...(size ?? {}),
			...(num !== undefined && den !== undefined ? { fps: { num, den } } : {}),
		};
		const same =
			next.width === doc.canvas.width &&
			next.height === doc.canvas.height &&
			next.fps.num === doc.canvas.fps.num &&
			next.fps.den === doc.canvas.fps.den;
		return same
			? doc
			: { ...doc, ...resizeGuides(doc, doc.canvas, next), canvas: next };
	}
}

export class SetDocumentNameCommand extends CommandHandler {
	readonly type = "document.set_name";
	readonly description =
		"Rename the video (the document's name; the project folder stays)";
	readonly params = { name: "New name, not empty" };

	run(doc: VideoDocument, p: Params): VideoDocument {
		const name = p.string("name").trim();
		p.done();
		if (!name) badParam("name", "the name must not be empty");
		return name === doc.name ? doc : { ...doc, name };
	}
}

export class SetTrackCommand extends CommandHandler {
	readonly type = "track.set";
	readonly description =
		"Rename a track or change its mute, hide and lock flags";
	readonly params = {
		track_id: "Track",
		name: "New name",
		muted: "true | false",
		hidden: "true | false",
		locked: "true | false",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const { index, track } = locateTrack(doc, p.string("track_id"));
		const name = p.optString("name");
		const muted = p.optBoolean("muted");
		const hidden = p.optBoolean("hidden");
		const locked = p.optBoolean("locked");
		p.done();
		return setTrack(doc, index, {
			...track,
			...defined({ name, muted, hidden, locked }),
		});
	}
}

// ---------- text ----------

function textAssetOf(
	doc: VideoDocument,
	loc: SegmentLocation,
): { index: number; asset: Asset } {
	const found = locateAsset(doc, loc.segment.asset_id, "params.segment_id");
	if (found.asset.kind !== "text")
		badParam("segment_id", `segment "${loc.segment.id}" is not a text segment`);
	return found;
}

export class SetTextCommand extends CommandHandler {
	readonly type = "text.set_content";
	readonly description =
		"Replace the words of a text segment (content lives on its text asset)";
	readonly params = {
		segment_id: "Text segment",
		text: "New content, \\n breaks lines",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const text = p.text("text");
		p.done();
		const { index, asset } = textAssetOf(doc, loc);
		return setAsset(doc, index, {
			...asset,
			props: { ...asset.props, text },
		});
	}
}

export class ApplyTextStyleCommand extends CommandHandler {
	readonly type = "text.apply_style";
	readonly description =
		"Apply a text style preset: its props go onto the text asset and style_preset records the id";
	readonly params = {
		segment_id: "Text segment",
		preset_id: "Preset id, e.g. dev-demo.title",
		props:
			"Preset props (font, size, colour, stroke, ...); omitted props keep their value",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const preset = p.string("preset_id");
		const props = (p.optObject("props") ?? {}) as Props;
		p.done();
		if ("text" in props)
			badParam("props.text", "a style preset does not carry content");
		const { index, asset } = textAssetOf(doc, loc);
		return setAsset(doc, index, {
			...asset,
			props: { ...asset.props, ...props, style_preset: preset },
		});
	}
}

export class SetTextStyleCommand extends CommandHandler {
	readonly type = "text.set_style";
	readonly description =
		"Set glyph fields of a text segment by hand (font, size, weight, colour, spacing, alignment and vertical_align, outline, box and its corner radius, shadow, glow, italic, underline, letter case); null removes an optional field. The content and the preset it was made from stay unless style_preset is null";
	readonly params = {
		segment_id: "Text segment",
		props:
			'Any text field but text, e.g. {font_size: 72, color: "#F4C70F", italic: true}; style_preset may only be null',
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const props = p.object("props");
		p.done();
		const keys = Object.keys(props);
		if (keys.length === 0) badParam("props", "props is empty");
		const { index, asset } = textAssetOf(doc, loc);
		const kind = kindOf(ctx.kinds, asset.kind, "params.segment_id");
		const next: { [field: string]: Props[string] } = { ...asset.props };
		for (const key of keys) {
			const value = props[key] as Props[string];
			if (key === "text")
				badParam("props.text", "the content changes with text.set_content");
			if (key === "style_preset" && value !== null)
				badParam(
					"props.style_preset",
					"a preset is applied with text.apply_style; here it can only be cleared (null)",
				);
			const field = kind.assetField(key);
			if (!field) badParam(`props.${key}`, `a text has no ${key}`);
			if (value === null) {
				if (!field.optional)
					badParam(`props.${key}`, `${key} cannot be removed, only changed`);
				delete next[key];
			} else next[key] = value;
		}
		return setAsset(doc, index, { ...asset, props: next });
	}
}

export class SetTextEffectCommand extends CommandHandler {
	readonly type = "text.set_effect";
	readonly description =
		"Set or clear a CapCut inline text effect on a text asset; the effect bundle remains outside Fishcut's renderer";
	readonly params = {
		segment_id: "Text segment",
		effect: "CapCut effectStyle object, or null to clear it",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		if (!p.has("effect")) badParam("effect", "effect is required");
		const effect = p.raw("effect");
		p.done();
		const { index, asset } = textAssetOf(doc, loc);
		if (!asset.capcut)
			conflict(
				"segment_id",
				`text asset "${asset.id}" has no CapCut fields to hold an effect`,
			);
		if (effect === undefined)
			badParam("effect", "effect must be an object or null");
		if (effect !== null) {
			const entry = objectOf(effect);
			if (!entry) badParam("effect", "effect must be an object or null");
			if (typeof entry.id !== "string" || entry.id === "")
				badParam("effect.id", "effect.id must be a non-empty string");
			if (typeof entry.path !== "string" || entry.path === "")
				badParam("effect.path", "effect.path must be a non-empty string");
		}
		const content = asset.capcut.content;
		if (typeof content !== "string")
			conflict("segment_id", "text asset has no CapCut content JSON");
		let parsed: Json;
		try {
			parsed = JSON.parse(content) as Json;
		} catch {
			conflict("segment_id", "text asset CapCut content is not JSON");
		}
		const root = objectOf(parsed);
		if (!root || !Array.isArray(root.styles) || root.styles.length === 0)
			conflict("segment_id", "text asset CapCut content has no style ranges");
		const styles = root.styles.map((raw) => {
			const style = objectOf(raw);
			if (!style)
				conflict(
					"segment_id",
					"text asset CapCut content has an invalid style range",
				);
			if (effect === null) {
				const { effectStyle: _effectStyle, ...withoutEffect } = style;
				return withoutEffect;
			}
			return { ...style, effectStyle: effect };
		});
		return setAsset(doc, index, {
			...asset,
			capcut: { ...asset.capcut, content: JSON.stringify({ ...root, styles }) },
		});
	}
}

// ---------- segment props and keyframes ----------

/** Set segment props from a fixed group of fields. Subclasses name the group. */
export abstract class SetSegmentPropsCommand extends CommandHandler {
	abstract readonly fields: readonly string[];

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const props = p.object("props");
		p.done();
		const kind = kindOf(ctx.kinds, loc.segment.kind, "params.segment_id");
		const keys = Object.keys(props);
		if (keys.length === 0) badParam("props", "props is empty");
		for (const key of keys) {
			if (!this.fields.includes(key))
				badParam(
					`props.${key}`,
					`${this.type} sets only ${this.fields.join(", ")}`,
				);
			if (!kind.hasField(key))
				badParam(`props.${key}`, `a ${kind.id} segment has no ${key}`);
		}
		// null clears an optional field (it goes back to its absent default)
		const merged: { [field: string]: Json } = { ...loc.segment.props };
		for (const key of keys) {
			const value = props[key] as Json;
			if (value === null) delete merged[key];
			else merged[key] = value;
		}
		const next = markEdited(
			{ ...loc.segment, props: merged },
			ctx.actor,
			keys.map((k) => `props.${k}`),
		);
		return updateSegment(doc, loc, next);
	}
}

export class SetTransformCommand extends SetSegmentPropsCommand {
	readonly type = "segment.set_transform";
	readonly description =
		"Set position (-1..1), scale, rotation, opacity or the mirror (flip_x) of a visual segment";
	readonly params = {
		segment_id: "Visual segment",
		props: "Any of x, y, scale_x, scale_y, rotation, opacity, flip_x",
	};
	readonly fields = [
		"x",
		"y",
		"scale_x",
		"scale_y",
		"rotation",
		"opacity",
		"flip_x",
	];
}

export class SetRepeatCommand extends SetSegmentPropsCommand {
	readonly type = "segment.set_repeat";
	readonly description =
		"Set or clear the repeat of a text or image 워터마크: once (none) or a staggered grid over the canvas";
	readonly params = {
		segment_id: "Text or image segment",
		props:
			"Any of repeat_mode (none|grid), repeat_spacing (gap between tiles, px), repeat_angle (deg)",
	};
	readonly fields = ["repeat_mode", "repeat_spacing", "repeat_angle"];

	override run(
		doc: VideoDocument,
		p: Params,
		ctx: CommandContext,
	): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		if (loc.segment.kind !== "text" && loc.segment.kind !== "image")
			badParam(
				"segment_id",
				"segment.set_repeat accepts only text or image segments",
			);
		return super.run(doc, p, ctx);
	}
}

export class SetAudioCommand extends SetSegmentPropsCommand {
	readonly type = "segment.set_audio";
	readonly description =
		"Set volume, fades or left-right balance of a segment that plays sound";
	readonly params = {
		segment_id: "Video or audio segment",
		props:
			"Any of volume, fade_in_us, fade_out_us, pan, loudness_target_lufs, loudness_source_lufs, ai_beats (audio only; null clears an optional one)",
	};
	readonly fields = [
		"volume",
		"fade_in_us",
		"fade_out_us",
		"pan",
		"loudness_target_lufs",
		"loudness_source_lufs",
		"ai_beats",
	];
}

export class SetBlendCommand extends SetSegmentPropsCommand {
	readonly type = "segment.set_blend";
	readonly description =
		"Set the 혼합 모드 of a visual segment with what lies under it (opacity is set with segment.set_transform)";
	readonly params = {
		segment_id: "Visual segment",
		props: `{ blend: ${BLEND_MODES.join(" | ")} } (null = normal)`,
	};
	readonly fields = ["blend"];
}

/**
 * Keep a CapCut transition entry on the left-hand visual segment. The core does not draw transitions yet, but the
 * CapCut codec can carry the entry losslessly so the app can open and render it. `entry: null` removes every transition
 * reference owned by the segment.
 */
export class SetTransitionCommand extends CommandHandler {
	readonly type = "segment.set_transition";
	readonly description =
		"Set or clear the CapCut transition entry on a visual segment; Fishcut preserves the entry but does not draw the transition";
	readonly params = {
		segment_id: "Video, image or compound segment before the cut",
		entry:
			"A CapCut transition-list object with id, type transition, resource_id or effect_id, duration and is_overlap; null clears it",
	};

	run(doc: VideoDocument, p: Params, _ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const entry = p.raw("entry");
		p.done();
		if (
			loc.segment.kind !== "video" &&
			loc.segment.kind !== "image" &&
			loc.segment.kind !== "compound"
		)
			badParam(
				"segment_id",
				"segment.set_transition accepts only video, image or compound segments",
			);
		if (entry === undefined) badParam("entry", "entry is required");
		if (entry !== null) validateTransitionEntry(entry);

		const capcut = loc.segment.capcut;
		if (!capcut)
			conflict(
				"segment_id",
				`segment "${loc.segment.id}" has no CapCut fields to hold a transition`,
			);
		const owned = Array.isArray(capcut.owned_entries)
			? capcut.owned_entries
			: [];
		const first = owned.findIndex((raw) => {
			const item = objectOf(raw);
			return item?.list === "transitions";
		});
		const kept = owned.filter((raw) => {
			const item = objectOf(raw);
			return item?.list !== "transitions";
		});
		if (entry !== null) {
			const next = { list: "transitions", value: entry };
			if (first < 0) kept.push(next);
			else kept.splice(Math.min(first, kept.length), 0, next);
		}
		if (JSON.stringify(kept) === JSON.stringify(owned)) return doc;
		return updateSegment(doc, loc, {
			...loc.segment,
			capcut: { ...capcut, owned_entries: kept },
		});
	}
}

function objectOf(
	value: Json | undefined,
): { [key: string]: Json } | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as { [key: string]: Json })
		: undefined;
}

function validateTransitionEntry(value: Json): void {
	const entry = objectOf(value);
	if (!entry) badParam("entry", "entry must be an object or null");
	if (entry.type !== "transition")
		badParam("entry.type", 'entry.type must be "transition"');
	if (typeof entry.id !== "string" || entry.id === "")
		badParam("entry.id", "entry.id must be a non-empty string");
	if (
		(typeof entry.resource_id !== "string" || entry.resource_id === "") &&
		(typeof entry.effect_id !== "string" || entry.effect_id === "")
	)
		badParam(
			"entry.resource_id",
			"entry needs a non-empty resource_id or effect_id",
		);
	if (
		typeof entry.duration !== "number" ||
		!Number.isSafeInteger(entry.duration) ||
		entry.duration <= 0
	)
		badParam(
			"entry.duration",
			"entry.duration must be a positive integer in microseconds",
		);
	if (typeof entry.is_overlap !== "boolean")
		badParam("entry.is_overlap", "entry.is_overlap must be true or false");
}

export class SetAdjustCommand extends SetSegmentPropsCommand {
	readonly type = "segment.set_adjust";
	readonly description =
		"Set 조정 (colour adjustments, -1..1, 0 = unchanged) of a video or image segment; each one can also take keyframes";
	readonly params = {
		segment_id: "Video or image segment",
		props: `Any of ${ADJUST_PROPS.join(", ")} (null = 0)`,
	};
	readonly fields: readonly string[] = ADJUST_PROPS;
}

/** 화면 자르기: the share of each edge of a video or picture segment cut away (0..0.95; opposite edges leave 5%). */
export class SetCropCommand extends SetSegmentPropsCommand {
	readonly type = "segment.set_crop";
	readonly description =
		"화면 자르기: cut away part of a video or picture segment's edges (crop_left, crop_top, crop_right, crop_bottom as shares 0..0.95 of its width or height); the rest stays where it was";
	readonly params = {
		segment_id: "Video or image segment",
		props: "Any of crop_left, crop_top, crop_right, crop_bottom",
	};
	readonly fields: readonly string[] = CROP_EDGES;
}

/**
 * 조각 애니메이션 (CapCut식, #1167): one slot (in, out or combo) of a visual segment, one history step. A combo
 * replaces in and out and the other way round; preset null takes the slot off. Without preset the slot's length
 * changes. A length longer than the segment plays over the whole segment.
 */
export class AnimateSegmentCommand extends CommandHandler {
	readonly type = "segment.animate";
	readonly description =
		"Set the in, out or combo animation of a visual segment (preset and length); a combo replaces in and out";
	readonly params = {
		segment_id: "Visual segment",
		slot: "in | out | combo",
		preset: `Preset id of the slot (in: ${animationPresets("in")
			.map((x) => x.id)
			.join(", ")}; out: ${animationPresets("out")
			.map((x) => x.id)
			.join(", ")}; combo: ${animationPresets("combo")
			.map((x) => x.id)
			.join(", ")}), or null to remove; omit to change only the length`,
		duration_us:
			"Length in µs (in and out default 0.5 s, a combo the whole segment)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const slot = p.oneOf("slot", ANIMATION_SLOTS) as AnimationSlot;
		const hasPreset = p.has("preset");
		const raw = hasPreset ? p.raw("preset") : undefined;
		const duration = p.optInt("duration_us");
		p.done();
		const s = loc.segment;
		const kind = kindOf(ctx.kinds, s.kind, "params.segment_id");
		const f = animationField(slot);
		if (!kind.hasField(f.preset))
			badParam("segment_id", `a ${kind.id} segment has no animation`);
		if (hasPreset && raw !== null && typeof raw !== "string")
			badParam("preset", "preset must be a string or null");
		const preset = typeof raw === "string" ? raw : undefined;
		if (preset !== undefined && !animationPreset(slot, preset))
			badParam(
				"preset",
				`no ${slot} preset "${preset}" (${animationPresets(slot)
					.map((x) => x.id)
					.join(", ")})`,
			);
		if (duration !== undefined && duration <= 0)
			badParam("duration_us", "duration_us must be > 0");
		if (!hasPreset && duration === undefined)
			fail("bad_params", "params", "give preset, duration_us or both");
		if (!hasPreset && typeof s.props[f.preset] !== "string")
			badParam(
				"duration_us",
				`the segment has no ${slot} animation to lengthen`,
			);
		const props: { [field: string]: Props[string] } = { ...s.props };
		const touched: string[] = [];
		const drop = (other: AnimationSlot) => {
			const o = animationField(other);
			for (const key of [o.preset, o.duration])
				if (key in props) {
					delete props[key];
					touched.push(`props.${key}`);
				}
		};
		if (raw === null) drop(slot);
		else {
			if (preset !== undefined) {
				props[f.preset] = preset;
				touched.push(`props.${f.preset}`);
				if (slot === "combo") {
					drop("in");
					drop("out");
				} else drop("combo");
			}
			if (duration !== undefined) {
				props[f.duration] = duration;
				touched.push(`props.${f.duration}`);
			}
		}
		if (touched.length === 0) return doc;
		const next = markEdited({ ...s, props }, ctx.actor, touched);
		return updateSegment(doc, loc, next);
	}
}

function requireAnimatable(
	loc: SegmentLocation,
	prop: string,
	ctx: CommandContext,
): void {
	const kind = kindOf(ctx.kinds, loc.segment.kind, "params.segment_id");
	if (!kind.isAnimatable(prop))
		badParam("prop", `${prop} is not animatable on a ${kind.id} segment`);
}

function setColumn(
	segment: Segment,
	prop: string,
	column: readonly Keyframe[],
): Segment {
	const keyframes: { [p: string]: readonly Keyframe[] } = {
		...segment.keyframes,
	};
	if (column.length > 0) keyframes[prop] = column;
	else delete keyframes[prop];
	return withKeyframes(
		segment,
		Object.keys(keyframes).length > 0 ? keyframes : undefined,
	);
}

/** `loc`'s segment with the column of `prop` replaced, marked edited. */
function updateColumn(
	doc: VideoDocument,
	loc: SegmentLocation,
	prop: string,
	column: readonly Keyframe[],
	actor: Actor,
): VideoDocument {
	return updateSegment(
		doc,
		loc,
		markEdited(setColumn(loc.segment, prop, column), actor, [
			`keyframes.${prop}`,
		]),
	);
}

/** The speed column changes the segment length with it, so only segment.set_speed_curve writes it. */
function refuseSpeedColumn(prop: string): void {
	if (prop === "speed")
		badParam(
			"prop",
			"the speed curve changes the segment length: use segment.set_speed_curve",
		);
}

/** The keyframe of `prop` at `at`, or a not_found error. */
function keyframeAt(
	loc: SegmentLocation,
	prop: string,
	at: number,
): readonly Keyframe[] {
	const column = loc.segment.keyframes?.[prop] ?? [];
	if (!column.some((k) => k.at_us === at))
		notFound("at_us", `no ${prop} keyframe at ${at} µs`);
	return column;
}

export class SetKeyframeCommand extends CommandHandler {
	readonly type = "keyframe.set";
	readonly description =
		"Add a keyframe, or replace the one at the same time, on an animatable prop";
	readonly params = {
		segment_id: "Segment",
		prop: "Animatable prop (x, y, scale_x, scale_y, rotation, opacity, volume)",
		at_us: "Time relative to the segment start",
		value: "Value at that time",
		interp:
			"linear | hold | bezier, the move towards the next keyframe (default: the curve of the keyframe it replaces, else linear)",
		bezier: "[x1, y1, x2, y2] with interp bezier",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const prop = p.string("prop");
		const at = p.int("at_us");
		const value = p.number("value");
		const given = p.optOneOf("interp", INTERPOLATIONS);
		const raw = p.raw("bezier");
		p.done();
		requireAnimatable(loc, prop, ctx);
		refuseSpeedColumn(prop);
		// a new value at an existing keyframe keeps its 키프레임 곡선 unless the call names one
		const old = loc.segment.keyframes?.[prop]?.find((k) => k.at_us === at);
		const interp: Interpolation = given ?? old?.interp ?? "linear";
		const bezier = given === undefined && raw === undefined ? old?.bezier : raw;
		const kf: Keyframe = {
			at_us: at,
			value,
			interp,
			...(bezier !== undefined
				? { bezier: bezier as unknown as Keyframe["bezier"] & {} }
				: {}),
		};
		const column = (loc.segment.keyframes?.[prop] ?? []).filter(
			(k) => k.at_us !== at,
		);
		column.push(kf);
		column.sort((a, b) => a.at_us - b.at_us);
		return updateColumn(doc, loc, prop, column, ctx.actor);
	}
}

export class RemoveKeyframeCommand extends CommandHandler {
	readonly type = "keyframe.remove";
	readonly description =
		"Remove the keyframe at a time; the column goes away with its last keyframe";
	readonly params = {
		segment_id: "Segment",
		prop: "Animated prop",
		at_us: "Time of the keyframe",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const prop = p.string("prop");
		const at = p.int("at_us");
		p.done();
		refuseSpeedColumn(prop);
		const column = keyframeAt(loc, prop, at);
		return updateColumn(
			doc,
			loc,
			prop,
			column.filter((k) => k.at_us !== at),
			ctx.actor,
		);
	}
}

export class MoveKeyframeCommand extends CommandHandler {
	readonly type = "keyframe.move";
	readonly description =
		"Move a keyframe to another time inside the segment; a keyframe already there is replaced";
	readonly params = {
		segment_id: "Segment",
		prop: "Animated prop",
		at_us: "Time of the keyframe",
		to_us: "New time relative to the segment start (0..duration)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const prop = p.string("prop");
		const at = p.int("at_us");
		const to = p.int("to_us");
		p.done();
		refuseSpeedColumn(prop);
		const column = keyframeAt(loc, prop, at);
		if (to < 0 || to > loc.segment.duration_us)
			badParam("to_us", `to_us must lie in 0..${loc.segment.duration_us} µs`);
		if (to === at) return doc;
		const moved = column.find((k) => k.at_us === at) as Keyframe;
		const next = column
			.filter((k) => k.at_us !== at && k.at_us !== to)
			.concat({ ...moved, at_us: to })
			.sort((a, b) => a.at_us - b.at_us);
		return updateColumn(doc, loc, prop, next, ctx.actor);
	}
}

export class SetKeyframeEasingCommand extends CommandHandler {
	readonly type = "keyframe.set_easing";
	readonly description =
		"Set the 키프레임 곡선 from a keyframe to the next one: a preset or a custom bezier";
	readonly params = {
		segment_id: "Segment",
		prop: "Animated prop",
		at_us: "Time of the keyframe",
		easing: `${EASING_PRESET_NAMES.join(" | ")} | custom`,
		bezier: "[x1, y1, x2, y2] with easing custom (x in 0..1)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const prop = p.string("prop");
		const at = p.int("at_us");
		const easing = p.oneOf("easing", [
			...EASING_PRESET_NAMES,
			"custom",
		] as const);
		const bezier = p.raw("bezier");
		p.done();
		refuseSpeedColumn(prop);
		const column = keyframeAt(loc, prop, at);
		if (easing === "custom" && bezier === undefined)
			badParam("bezier", "easing custom needs bezier");
		if (easing !== "custom" && bezier !== undefined)
			badParam("bezier", "bezier goes with easing custom");
		const curve: Pick<Keyframe, "interp" | "bezier"> =
			easing === "custom"
				? {
						interp: "bezier",
						bezier: bezier as unknown as NonNullable<Keyframe["bezier"]>,
					}
				: EASING_PRESETS[easing];
		const next = column.map((k) => {
			if (k.at_us !== at) return k;
			const { bezier: _old, ...rest } = k;
			return {
				...rest,
				interp: curve.interp,
				...(curve.bezier ? { bezier: [...curve.bezier] as const } : {}),
			} as Keyframe;
		});
		return updateColumn(doc, loc, prop, next, ctx.actor);
	}
}

// ---------- replacing assets ----------

export class ReplaceAssetCommand extends CommandHandler {
	readonly type = "asset.replace";
	readonly description =
		"Point one segment at another asset (same slot) and keep the fields a person edited";
	readonly params = {
		segment_id: "Segment whose asset changes",
		asset_id: "Existing asset (or give `asset`)",
		asset: "New asset description, added to the pool",
		segment:
			"Proposed {duration_us, source, timing, props}; applied only where not marked edited",
		keep_old: "Keep the old asset in the pool even if unused (default false)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		let next = doc;
		let asset: Asset;
		const inline = p.optNested("asset");
		if (inline) {
			asset = readAsset(inline, ctx.kinds);
			next = addAsset(next, asset);
		} else asset = locateAsset(doc, p.string("asset_id")).asset;
		const proposal = readProposal(p.optNested("segment"));
		const keepOld = p.optBoolean("keep_old") ?? false;
		p.done();
		const old = loc.segment.asset_id;
		const previousAsset = locateAsset(doc, old).asset;
		const sameMedia =
			old === asset.id ||
			(previousAsset.source !== undefined &&
				previousAsset.source.sha256 === asset.source?.sha256);
		const swapped = swapAsset(
			loc.segment,
			asset,
			ctx.kinds,
			proposal,
			ctx.actor,
			sameMedia ? "same-media" : undefined,
		);
		next = updateSegment(next, locateSegment(next, loc.segment.id), swapped);
		return keepOld ? next : dropUnusedAssets(next, [old]);
	}
}

/**
 * The write-back rule for asynchronous results. A long job (TTS, 3D cut, provider render) starts by placing
 * a `placeholder` asset with a known id. When the job finishes, every segment that still points at that
 * placeholder id switches to the finished asset (swapAsset: kind, defaults, kept edits), and the
 * placeholder leaves the pool. A document without that placeholder id is left as it is (returns undefined),
 * so undoing past the insertion or a person's own replacement wins over the late result.
 */
export function fillPlaceholder(
	doc: VideoDocument,
	kinds: KindLookup,
	placeholderId: string,
	asset: Asset,
	proposal: SegmentProposal = {},
): VideoDocument | undefined {
	const index = doc.assets.findIndex((m) => m.id === placeholderId);
	const placeholder = doc.assets[index];
	if (placeholder?.kind !== "placeholder") return undefined;
	let assets = doc.assets.slice();
	if (asset.id === placeholderId) assets[index] = asset;
	else {
		assets = assets.filter((m) => m.id !== placeholderId);
		if (!assets.some((m) => m.id === asset.id)) assets.push(asset);
	}
	const tracks = doc.tracks.map((track) => {
		if (!track.segments.some((s) => s.asset_id === placeholderId)) return track;
		return {
			...track,
			segments: track.segments.map((s) =>
				s.asset_id === placeholderId
					? swapAsset(
							s,
							asset,
							kinds,
							proposal,
							"system",
							frameDurationCeilUs(doc.canvas.fps),
						)
					: s,
			),
		};
	});
	return { ...doc, assets, tracks };
}

export class FillPlaceholderCommand extends CommandHandler {
	readonly type = "asset.fill_placeholder";
	readonly description =
		"Swap a placeholder for the finished asset in every segment that still uses it";
	readonly params = {
		placeholder_id: "Id of the placeholder asset",
		asset: "Finished asset description (same fields as asset.add)",
		segment:
			"Proposed {duration_us, source, timing, props}; applied only where not marked edited",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const id = p.string("placeholder_id");
		const asset = readAsset(p.nested("asset"), ctx.kinds);
		const proposal = readProposal(p.optNested("segment"));
		p.done();
		const next = fillPlaceholder(doc, ctx.kinds, id, asset, proposal);
		if (!next)
			notFound("placeholder_id", `placeholder "${id}" is not in the document`);
		return next;
	}
}

export { readAsset, readProposal, type SegmentProposal };

export interface DefaultCommandOptions {
	/** The 3D kit's modules, for `stage3d.set_cut` to check module ids and values (the daemon loads packages/core/providers/visual/stage3d/kit). */
	readonly stage3dKit?: () => Stage3dKit | undefined;
}

export function createDefaultCommands(
	options: DefaultCommandOptions = {},
): CommandRegistry {
	const registry = new CommandRegistry()
		.register(new AddAssetCommand())
		.register(new DeleteAssetCommand())
		.register(new RefreshAssetPropsCommand())
		.register(new AddSegmentCommand())
		.register(new SplitSegmentCommand())
		.register(new TrimSegmentCommand())
		.register(new SetSourceCommand())
		.register(new MoveSegmentCommand())
		.register(new DeleteSegmentCommand())
		.register(new AddTrackCommand())
		.register(new SetLayerCommand())
		.register(new SetTrackCommand())
		.register(new SetCanvasCommand())
		.register(new SetDocumentNameCommand())
		.register(new SetMainTrackCommand())
		.register(new InsertSegmentCommand())
		.register(new SetTextCommand())
		.register(new ApplyTextStyleCommand())
		.register(new SetTextStyleCommand())
		.register(new SetTextEffectCommand())
		.register(new SetTransformCommand())
		.register(new SetRepeatCommand())
		.register(new AnimateSegmentCommand())
		.register(new SetAudioCommand())
		.register(new SetBlendCommand())
		.register(new SetTransitionCommand())
		.register(new SetAdjustCommand())
		.register(new SetSpeedCommand())
		.register(new SetSpeedCurveCommand())
		.register(new SetSpeedEffectCommand());
	// Keep colour adjustments after the mask in the list shown by the CLI and editor.
	const [Mask, ...otherPictureLooks] = PICTURE_LOOK_COMMANDS;
	for (const Look of [
		Mask,
		SetLutCommand,
		SetHslCommand,
		SetCurvesCommand,
		SetWheelsCommand,
		...otherPictureLooks,
	])
		registry.register(new Look());
	registry
		.register(new SetKeyframeCommand())
		.register(new MoveKeyframeCommand())
		.register(new SetKeyframeEasingCommand())
		.register(new RemoveKeyframeCommand())
		.register(new ReplaceAssetCommand())
		.register(new FillPlaceholderCommand())
		.register(new SetScriptCommand())
		.register(new SetReadingCommand())
		.register(new SetWordTimesCommand())
		.register(new SetAnchorsCommand())
		.register(new BindSoundsCommand())
		.register(new EstimateTimesCommand())
		.register(new InsertLineCommand())
		.register(new AddNoteCommand())
		.register(new SetNoteCommand())
		.register(new ResolveNoteCommand())
		.register(new ReopenNoteCommand())
		.register(new DeleteNoteCommand())
		.register(new AddGuideCommand())
		.register(new SetGuideCommand())
		.register(new DeleteGuideCommand())
		.register(new ClearGuidesCommand())
		.register(new SetGridCommand())
		.register(new SetStemsCommand())
		.register(new LinkDraftCommand())
		.register(new SetStage3dCutCommand(options.stage3dKit));
	for (const Tool of [...SEGMENT_TOOL_COMMANDS, SetCropCommand])
		registry.register(new Tool());
	// notes follow their anchors after the template rules moved anything (rules run in the order added)
	registerFrameSoundCommands(registerTemplateCommands(registry));
	return registry.addRule(followNoteAnchors);
}
