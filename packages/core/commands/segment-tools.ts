// The timeline menu's edits as commands (glossary 타임라인 메뉴, #1168): 붙여넣기, 특성 붙여넣기, 조각 끄기, 정지 화면,
// 거꾸로 재생, 오디오 추출 and 틈 닫기. The screen's menu and the CLI send the same commands; each is one history
// entry. Placement reuses `segment.insert` (track choice, the magnet's push) and the magnet helpers of timeline.ts,
// so a paste or a freeze frame goes where an insert would.
import {
	type Asset,
	EXTRACT_AUDIO_PROVIDER,
	isFetchedProvenance,
	isPinned,
	type Keyframe,
	magnetStarts,
	magnetWorks,
	newId,
	originParams,
	originRecordOf,
	type Props,
	type Segment,
	type SourceClock,
	type SourceRange,
	type Track,
	type VideoDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import {
	CROP_EDGES,
	TEXT_COMBO_FIELDS,
	VISUAL_FIELDS,
} from "../kinds/builtin.ts";
import { checkValue } from "../kinds/fields.ts";
import { placement } from "../planner/visual.ts";
import { CommandHandler } from "./command.ts";
import {
	addAsset,
	dropUnusedAssets,
	kindOf,
	locateAsset,
	locateSegment,
	locateTrack,
	markEdited,
	readAsset,
	readSource,
	setAsset,
	setTrack,
	updateSegment,
	without,
} from "./edit.ts";
import { Params } from "./params.ts";
import { SplitSegmentCommand } from "./split-segment.ts";
import { InsertSegmentCommand, pushIn, settle } from "./timeline.ts";
import { badParam, type CommandContext, conflict } from "./types.ts";

/** Length of a 정지 화면 when the caller gives none (CapCut식 3 seconds). */
export const FREEZE_DEFAULT_US = 3_000_000;

/** `provenance.provider` of a file made by 거꾸로 재생 (`media.reverse`): params {asset_id, in_us, out_us}. */
export const REVERSE_PROVIDER = "fishcut.reverse";

/** `provenance.provider` of a picture made by 정지 화면 (`media.freeze_frame`): params {asset_id, source_us}. */
export const FREEZE_PROVIDER = "fishcut.freeze";

/** Asset fields that are content, not looks: 특성 붙여넣기 never copies them. */
const CONTENT_FIELDS: ReadonlySet<string> = new Set([
	"text",
	...TEXT_COMBO_FIELDS,
]);

type Columns = { readonly [prop: string]: readonly Keyframe[] };

function withColumns(segment: Segment, columns: Columns): Segment {
	const base = without(segment, "keyframes");
	return Object.keys(columns).length > 0
		? { ...base, keyframes: columns }
		: base;
}

/** Keyframe columns from params, each kept to 0..duration (a pasted column longer than the segment loses its tail). */
function readColumns(raw: Json | undefined, duration: number): Columns {
	if (raw === undefined) return {};
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		badParam("keyframes", "keyframes must be an object");
	const out: { [prop: string]: readonly Keyframe[] } = {};
	for (const [prop, column] of Object.entries(raw)) {
		if (!Array.isArray(column))
			badParam(`keyframes.${prop}`, "a keyframe column is a list");
		const kept = (column as unknown as Keyframe[]).filter(
			(k) => typeof k?.at_us === "number" && k.at_us <= duration,
		);
		if (kept.length > 0) out[prop] = kept;
	}
	return out;
}

function trackIndexOf(doc: VideoDocument, segmentId: string): number {
	return doc.tracks.findIndex((t) =>
		t.segments.some((s) => s.id === segmentId),
	);
}

/**
 * 붙여넣기: a copy of a segment (as the clipboard holds it) placed the way `segment.insert` places one, with the
 * copy's props, keyframes and 조각 끄기 kept.
 */
export class PasteSegmentCommand extends CommandHandler {
	readonly type = "segment.paste";
	readonly description =
		"붙여넣기: place a copy of a segment ({kind?, asset_id, duration_us, source?, source_clock?, props?, keyframes?, disabled?, capcut?}, what 복사 holds) at at_us. The track choice is segment.insert's: the named track, a new overlay track right above it when it is busy, the main track's push when its magnet is on. The copy gets a new id and keeps props, keyframes, 조각 끄기 and the CapCut field";
	readonly params = {
		segment:
			"The copied segment: {kind?, asset_id, duration_us, source?, source_clock?, props?, keyframes?, disabled?, capcut?}",
		to: "Track id, or main | overlay | audio (default: segment.insert's choice for the kind)",
		at_us: "Wanted start (the main track with its magnet on: the nearest edge)",
		id: "Optional id of the new segment",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const copy = p.nested("segment");
		const to = p.optString("to");
		const at = p.int("at_us");
		const id = p.optString("id") ?? newId("seg");
		p.done();
		const assetId = copy.string("asset_id");
		const duration = copy.int("duration_us");
		const kind = copy.optString("kind");
		const source = copy.has("source") ? readSource(copy, "source") : undefined;
		const props = copy.optObject("props");
		const keyframes = copy.raw("keyframes");
		const clock = copy.optObject("source_clock") as unknown as
			| SourceClock
			| undefined;
		const disabled = copy.optBoolean("disabled") === true;
		const capcut = copy.optObject("capcut");
		copy.done();
		locateAsset(doc, assetId);
		const insert = new Params({
			asset_id: assetId,
			at_us: at,
			duration_us: duration,
			id,
			...(to !== undefined ? { to } : {}),
			...(kind !== undefined ? { kind } : {}),
			...(source !== undefined ? { source: { ...source } } : {}),
			...(props !== undefined ? { props } : {}),
		});
		let next = new InsertSegmentCommand().run(doc, insert, ctx);
		const columns = readColumns(keyframes, duration);
		if (
			!disabled &&
			!clock &&
			capcut === undefined &&
			Object.keys(columns).length === 0
		)
			return next;
		const loc = locateSegment(next, id);
		let pasted = withColumns(loc.segment, columns);
		if (disabled) pasted = { ...pasted, disabled: true };
		if (clock) pasted = { ...pasted, source_clock: clock };
		// CapCut keeps a 조각's settings when it is copied: the copy carries the `capcut` field (the codec gives the copy
		// its own ids and entries when it writes the draft)
		if (capcut !== undefined) pasted = { ...pasted, capcut };
		next = updateSegment(next, loc, pasted);
		return next;
	}
}

/**
 * 특성 붙여넣기: the looks of one segment onto another. Segment props the target kind has (and their keyframe
 * columns) and, for an asset that is not a file (a text, a solid), its asset props except the content.
 */
export class PasteAttributesCommand extends CommandHandler {
	readonly type = "segment.paste_attributes";
	readonly description =
		"특성 붙여넣기: copy looks onto a segment. Props the segment's kind has are set (with their keyframe columns, a column the copy lacks is removed); asset_props land on a made asset (text, solid), never its content (text). Time, length, asset and content stay";
	readonly params = {
		segment_id: "Segment that takes the looks",
		props: "Segment props of the copied segment",
		keyframes: "Keyframe columns of the copied segment (optional)",
		asset_props:
			"Asset props of the copied segment's made asset (text style, solid colour), optional",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const props = p.object("props");
		const keyframes = p.raw("keyframes");
		const assetProps = p.optObject("asset_props");
		p.done();
		const s = loc.segment;
		const kind = kindOf(ctx.kinds, s.kind, "params.segment_id");
		const fields = Object.keys(props).filter((f) => kind.hasField(f));
		const given = readColumns(keyframes, s.duration_us);
		const columns: { [prop: string]: readonly Keyframe[] } = {
			...s.keyframes,
		};
		for (const f of fields) {
			const column = given[f];
			if (column && kind.isAnimatable(f)) columns[f] = column;
			else delete columns[f];
		}
		const nextProps: { [f: string]: Json } = { ...s.props };
		for (const f of fields) nextProps[f] = props[f] as Json;
		let next = doc;
		let changedAsset = false;
		const { index: assetIndex, asset } = locateAsset(doc, s.asset_id);
		// a 복합 조각's asset is no made asset: its size and length are facts of its inner timeline
		if (assetProps && asset.source === undefined && !asset.timeline) {
			const assetKind = kindOf(ctx.kinds, asset.kind, "params.segment_id");
			const style: { [f: string]: Json } = { ...asset.props };
			for (const [f, v] of Object.entries(assetProps))
				if (!CONTENT_FIELDS.has(f) && assetKind.assetField(f) !== undefined) {
					style[f] = v;
					changedAsset = true;
				}
			if (changedAsset)
				next = setAsset(next, assetIndex, { ...asset, props: style });
		}
		if (fields.length === 0 && !changedAsset)
			badParam("props", `none of the copied fields fits a ${kind.id} segment`);
		const pasted = markEdited(
			withColumns({ ...s, props: nextProps as Props }, columns),
			ctx.actor,
			fields.map((f) => `props.${f}`),
		);
		return updateSegment(next, locateSegment(next, s.id), pasted);
	}
}

/** 조각 끄기: the segment stays on its track and the planner leaves it out of the picture and the sound. */
export class SetDisabledCommand extends CommandHandler {
	readonly type = "segment.set_disabled";
	readonly description =
		"조각 끄기: turn a segment off (it stays on its track, out of the preview and the export) or on again";
	readonly params = {
		segment_id: "Segment",
		disabled: "true turns it off, false turns it on",
	};

	run(doc: VideoDocument, p: Params): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const off = p.optBoolean("disabled");
		p.done();
		if (off === undefined) badParam("disabled", "disabled is required");
		const s = loc.segment;
		if ((s.disabled === true) === off) return doc;
		return updateSegment(
			doc,
			loc,
			off ? { ...s, disabled: true } : without(s, "disabled"),
		);
	}
}

type ShiftPlan =
	| { readonly state: "ready"; readonly starts: ReadonlyMap<string, number> }
	| { readonly state: "pinned"; readonly segmentId: string };

/** Shifting a suffix moves every segment in it. A pinned segment anywhere in that suffix prevents the shift. */
function planShift(track: Track, from: number, by: number): ShiftPlan {
	const starts = new Map<string, number>();
	for (const s of track.segments) {
		if (s.at_us < from) continue;
		if (isPinned(s)) return { state: "pinned", segmentId: s.id };
		starts.set(s.id, s.at_us + by);
	}
	return { state: "ready", starts };
}

function refusePinnedShift(segmentId: string): never {
	return conflict(
		"at_us",
		`segment "${segmentId}" is bound to script words and this edit would move it; unbind the words first (segment.set_anchors with null)`,
	);
}

function moveToStarts(
	track: Track,
	starts: ReadonlyMap<string, number>,
	ctx: CommandContext,
): Segment[] {
	return track.segments.map((s) => {
		const at = starts.get(s.id);
		return at === undefined
			? s
			: markEdited({ ...s, at_us: at }, ctx.actor, ["at_us"]);
	});
}

/**
 * 정지 화면: the video segment is cut at at_us and a picture segment of `duration_us` goes in there on the same
 * track; the segments after it on that track move right by that length. The picture keeps the video's placement.
 */
export class FreezeFrameCommand extends CommandHandler {
	readonly type = "segment.freeze";
	readonly description =
		"정지 화면: cut a video segment at at_us and put a picture (the frame there, made by the media.freeze_frame job) in that place for duration_us; the later segments of the track move right by that length. The picture keeps the video's placement";
	readonly params = {
		segment_id: "Video segment",
		at_us:
			"Timeline time of the frame, inside the segment (its start is allowed)",
		duration_us: `Length of the picture (default ${FREEZE_DEFAULT_US} µs)`,
		asset_id: "Existing image asset (or give `asset`)",
		asset: "New image asset description, added to the pool",
		id: "Optional id of the picture segment",
		new_id: "Optional id of the right half when the cut splits the segment",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const at = p.int("at_us");
		const duration = p.optInt("duration_us") ?? FREEZE_DEFAULT_US;
		const id = p.optString("id") ?? newId("seg");
		const rightId = p.optString("new_id") ?? newId("seg");
		let next = doc;
		let asset: Asset;
		const inline = p.optNested("asset");
		if (inline) {
			asset = readAsset(inline, ctx.kinds);
			next = addAsset(next, asset);
		} else asset = locateAsset(doc, p.string("asset_id")).asset;
		p.done();
		const s = loc.segment;
		if (s.kind !== "video")
			badParam("segment_id", "정지 화면 needs a video segment");
		if (asset.kind !== "image")
			badParam("asset", "정지 화면 puts in an image asset");
		if (duration <= 0) badParam("duration_us", "duration_us must be > 0");
		if (loc.track.locked) conflict("segment_id", "the track is locked");
		if (at < s.at_us || at >= s.at_us + s.duration_us)
			badParam(
				"at_us",
				`the frame must be inside ${s.at_us}..${s.at_us + s.duration_us} µs`,
			);
		if (at > s.at_us) next = splitAt(next, s.id, at, rightId, ctx);
		const trackIndex = trackIndexOf(next, s.id);
		const track = next.tracks[trackIndex] as Track;
		const current = placement({ doc, segment: s, local: at - s.at_us });
		const props: { [f: string]: Json } = {
			x: (2 * current.cx) / doc.canvas.width - 1,
			y: (2 * current.cy) / doc.canvas.height - 1,
			scale_x: current.scaleX,
			scale_y: current.scaleY,
			rotation: current.rotation,
			opacity: current.opacity,
			flip_x: current.flip,
		};
		// Animation can put the effective placement outside the stored transform's bounds.
		// Refuse atomically rather than clamp it and silently change the frozen picture.
		for (const [field, value] of Object.entries(props)) {
			const schema = VISUAL_FIELDS[field];
			if (schema && checkValue(schema, value, field).length > 0)
				conflict(
					"at_us",
					`the frame's animated ${field} cannot be stored as a still transform; choose another time or remove the segment animation`,
				);
		}
		for (const field of CROP_EDGES)
			if (s.props[field] !== undefined) props[field] = s.props[field] as Json;
		const picture: Segment = {
			id,
			kind: "image",
			asset_id: asset.id,
			at_us: at,
			duration_us: duration,
			timing: "measured",
			props: {
				...kindOf(ctx.kinds, "image", "params.asset").segmentDefaults(),
				...props,
			},
		};
		const placed = magnetWorks(track)
			? pushIn(track, picture, ctx.actor)
			: (() => {
					const shift = planShift(track, at, duration);
					if (shift.state === "pinned") refusePinnedShift(shift.segmentId);
					return {
						...track,
						segments: [...moveToStarts(track, shift.starts, ctx), picture].sort(
							(a, b) => a.at_us - b.at_us,
						),
					};
				})();
		return settle(doc, setTrack(next, trackIndex, placed), ctx, {
			direct: [id],
		});
	}
}

function splitAt(
	doc: VideoDocument,
	segmentId: string,
	at: number,
	rightId: string,
	ctx: CommandContext,
): VideoDocument {
	return new SplitSegmentCommand().run(
		doc,
		new Params({ segment_id: segmentId, at_us: at, new_id: rightId }),
		ctx,
	);
}

/** The reversal asset of a pair (current, target), with the range of the original it covers. */
function reversal(
	current: Asset,
	target: Asset,
): { readonly out_us: number } | undefined {
	for (const [made, original] of [
		[target, current],
		[current, target],
	] as const) {
		const prov = made.provenance;
		const params = prov?.params;
		if (
			prov?.provider === REVERSE_PROVIDER &&
			params?.asset_id === original.id &&
			typeof params.out_us === "number"
		)
			return { out_us: params.out_us };
	}
	return undefined;
}

/**
 * 거꾸로 재생: point the segment at the reversed file of what it plays (or back at the original). The reversed file
 * covers [in_us, out_us] of the original backwards, so original time t is reversed time out_us - t; the segment's
 * range maps through that, and its length, keyframes and edits stay. An asset only the old side used goes.
 */
export class ReverseSegmentCommand extends CommandHandler {
	readonly type = "segment.reverse";
	readonly description =
		`거꾸로 재생: point a video segment at the reversed file of its range (made by the media.reverse job, provenance provider ${REVERSE_PROVIDER} with {asset_id, in_us, out_us}) or back at the original; the source range maps through the reversal and the rest of the segment stays`;
	readonly params = {
		segment_id: "Video segment",
		asset_id:
			"The reversed asset, or the original when the segment plays a reversed one (or give `asset`)",
		asset: "New reversed asset description, added to the pool",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		let next = doc;
		let target: Asset;
		const inline = p.optNested("asset");
		if (inline) {
			target = readAsset(inline, ctx.kinds);
			next = addAsset(next, target);
		} else target = locateAsset(doc, p.string("asset_id")).asset;
		p.done();
		const s = loc.segment;
		if (s.kind !== "video" || !s.source)
			badParam("segment_id", "거꾸로 재생 needs a video segment");
		const current = locateAsset(doc, s.asset_id).asset;
		const pair = reversal(current, target);
		if (!pair)
			badParam(
				"asset_id",
				`asset "${target.id}" is not the reversal of "${current.id}" (or the other way round)`,
			);
		const source: SourceRange = {
			in_us: pair.out_us - s.source.out_us,
			out_us: pair.out_us - s.source.in_us,
		};
		const turned = markEdited(
			{ ...without(s, "source_clock"), asset_id: target.id, source },
			ctx.actor,
			["asset_id", "source"],
		);
		next = updateSegment(next, locateSegment(next, s.id), turned);
		return current.provenance?.provider === REVERSE_PROVIDER
			? dropUnusedAssets(next, [current.id], { keepFiles: false })
			: next;
	}
}

/**
 * Where the sound of `video` comes from, so a post still credits it after the video is gone (#2734). The sound asset is
 * the same file: a fetched video gives its own 출처 기록, a video made from a fetched one only the origin it carries (its
 * provider's own params describe the picture: a second 거꾸로 재생 asset would be found as the reversal of the original).
 */
function soundProvenance(video: Asset): Pick<Asset, "provenance"> {
	const made = video.provenance;
	if (made && isFetchedProvenance(made)) return { provenance: made };
	if (!made || !originRecordOf(video)) return {};
	return {
		provenance: {
			provider: EXTRACT_AUDIO_PROVIDER,
			recipe_hash: made.recipe_hash,
			params: originParams(video),
		},
	};
}

/**
 * 오디오 추출: the sound of a video segment as an audio segment at the same time with the same range, volume, fades
 * and volume keyframes; the video segment's volume goes to 0. The audio asset points at the same file.
 */
export class ExtractAudioCommand extends CommandHandler {
	readonly type = "segment.extract_audio";
	readonly description =
		"오디오 추출: put a video segment's sound on an audio track as an audio segment (same time, range, volume, fades and volume keyframes; the asset is an audio asset on the same file) and set the video segment's volume to 0";
	readonly params = {
		segment_id: "Video segment",
		to: "Audio track id (default: the first free audio track, else a new one)",
		id: "Optional id of the audio segment",
		asset_id: "Optional id of the audio asset when one is made",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const to = p.optString("to");
		const id = p.optString("id") ?? newId("seg");
		const wantedAssetId = p.optString("asset_id");
		p.done();
		const s = loc.segment;
		const video = locateAsset(doc, s.asset_id).asset;
		if (s.kind !== "video" || !video.source)
			badParam("segment_id", "오디오 추출 needs a video segment");
		if (video.props.has_audio === false)
			badParam("segment_id", "the video has no sound");
		if (
			to !== undefined &&
			locateTrack(doc, to, "params.to").track.type !== "audio"
		)
			badParam("to", `track "${to}" is not an audio track`);
		let next = doc;
		const same = doc.assets.find(
			(a) =>
				a.kind === "audio" &&
				a.source?.sha256 === video.source?.sha256 &&
				a.source?.path === video.source?.path &&
				a.source?.root === video.source?.root,
		);
		let audioId: string;
		if (same) audioId = same.id;
		else {
			audioId = wantedAssetId ?? newId("asset");
			const duration = video.props.duration_us;
			next = addAsset(next, {
				id: audioId,
				kind: "audio",
				name: `${video.name ?? video.id} 오디오`,
				source: video.source,
				...soundProvenance(video),
				props: typeof duration === "number" ? { duration_us: duration } : {},
			});
		}
		const sound: { [f: string]: Json } = {};
		for (const f of ["volume", "fade_in_us", "fade_out_us"])
			if (s.props[f] !== undefined) sound[f] = s.props[f] as Json;
		next = new InsertSegmentCommand().run(
			next,
			new Params({
				asset_id: audioId,
				to: to ?? "audio",
				at_us: s.at_us,
				duration_us: s.duration_us,
				id,
				...(s.source ? { source: { ...s.source } } : {}),
				...(Object.keys(sound).length > 0 ? { props: sound } : {}),
			}),
			ctx,
		);
		const volume = s.keyframes?.volume;
		const speed = s.keyframes?.speed;
		if (volume || speed || s.source_clock) {
			const placed = locateSegment(next, id);
			next = updateSegment(
				next,
				placed,
				withColumns(
					{
						...placed.segment,
						...(s.source_clock ? { source_clock: s.source_clock } : {}),
					},
					{ ...(volume ? { volume } : {}), ...(speed ? { speed } : {}) },
				),
			);
		}
		const vloc = locateSegment(next, s.id);
		const { volume: _gone, ...rest } = vloc.segment.keyframes ?? {};
		const muted = markEdited(
			withColumns(
				{ ...vloc.segment, props: { ...vloc.segment.props, volume: 0 } },
				rest,
			),
			ctx.actor,
			["props.volume"],
		);
		return updateSegment(next, vloc, muted);
	}
}

/** The gap of a track that holds `at` ([end of the segment before, start of the one after)), or undefined. */
function gapAt(
	track: Track,
	at: number,
): { from: number; to: number } | undefined {
	let from = 0;
	for (const s of [...track.segments].sort((a, b) => a.at_us - b.at_us)) {
		if (at < s.at_us)
			return at >= from && s.at_us > from ? { from, to: s.at_us } : undefined;
		from = Math.max(from, s.at_us + s.duration_us);
	}
	return undefined;
}

/** The same gap decision drives the timeline menu and track.close_gaps. Closing all packs each unpinned stretch. */
export function planCloseGaps(
	track: Track,
	at?: number,
): ShiftPlan | { readonly state: "locked" } | { readonly state: "no_gap" } {
	if (track.locked) return { state: "locked" };
	if (at === undefined) {
		const starts = magnetStarts(track.segments);
		return starts.size ? { state: "ready", starts } : { state: "no_gap" };
	}
	const gap = gapAt(track, at);
	return gap
		? planShift(track, gap.to, gap.from - gap.to)
		: { state: "no_gap" };
}

/**
 * 틈 닫기 and 모든 틈 닫기: pull the segments of a track left over the gap at at_us, or over every gap. A segment
 * bound to script words stays where it is (the stretch after it closes up to it).
 */
export class CloseGapsCommand extends CommandHandler {
	readonly type = "track.close_gaps";
	readonly description =
		"틈 닫기: pull the later segments of a track left over the gap that holds at_us; without at_us (모든 틈 닫기) close every gap of the track. Segments bound to script words stay; closing into one is refused";
	readonly params = {
		track_id: "Track",
		at_us: "A time inside the gap to close (omit to close every gap)",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const { index, track } = locateTrack(doc, p.string("track_id"));
		const at = p.optInt("at_us");
		p.done();
		const plan = planCloseGaps(track, at);
		switch (plan.state) {
			case "locked":
				return conflict("track_id", `track "${track.id}" is locked`);
			case "pinned":
				return refusePinnedShift(plan.segmentId);
			case "no_gap":
				if (at === undefined) badParam("track_id", "the track has no gap");
				return badParam("at_us", "no gap at at_us");
		}
		const segments = moveToStarts(track, plan.starts, ctx);
		if (at !== undefined) segments.sort((a, b) => a.at_us - b.at_us);
		return settle(doc, setTrack(doc, index, { ...track, segments }), ctx);
	}
}

/** The commands of this file, registered by createDefaultCommands. */
export const SEGMENT_TOOL_COMMANDS: readonly (new () => CommandHandler)[] = [
	PasteSegmentCommand,
	PasteAttributesCommand,
	SetDisabledCommand,
	FreezeFrameCommand,
	ReverseSegmentCommand,
	ExtractAudioCommand,
	CloseGapsCommand,
];
