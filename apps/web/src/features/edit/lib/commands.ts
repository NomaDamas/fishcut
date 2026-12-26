// What each editing control sends: pure functions from the document and the view state (playhead, selection) to
// daemon commands. They never change the document themselves; the daemon runs the commands and the result comes
// back through the project's event stream. Ids for new nodes are made here so one batch can refer to them.
import { freeTrack, mainInsertAt } from "@fishcut/core/commands";
import {
	allTracks,
	findSegment,
	type Segment,
	segmentsUsingAsset,
	type Track,
	type VideoDocument,
	visualTracksInDrawOrder,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	ADJUST_PROPS,
	CHROMA_FIELDS,
	createDefaultKinds,
	MASK_FIELDS,
	MOTION_BLUR_FIELDS,
	TEXT_COMBO_FIELDS,
} from "@fishcut/core/kinds";
import { frameAtUs, frameStartUs, propAt } from "@fishcut/core/planner";
import {
	type Frame,
	frameOfDocument,
	frameTrackIds,
	SUBTITLE_TRACK_NAME,
	SUBTITLE_Y,
	TEXT_TRACK_NAME,
} from "@fishcut/core/templates";
import {
	findCombo,
	findPreset,
	PLAIN_TEXT_LOOK,
	SUBTITLE_PRESET_ID,
	TEXT_LOOK_FIELDS,
} from "@/entities/text-style";
import type { CommandJson, ImportAnswer } from "@/shared/api";

export const TEXT_DEFAULT_US = 3_000_000;
export const SUBTITLE_DEFAULT_US = 2_000_000;

const rand = () =>
	new DataView(crypto.getRandomValues(new Uint8Array(4)).buffer)
		.getUint32(0)
		.toString(16)
		.padStart(8, "0");
export const newSegmentId = () => `seg_${rand()}`;
export const newTrackId = () => `trk_${rand()}`;
export const newAssetId = () => `asset_${rand()}`;

export const cmd = (
	type: string,
	params: { [key: string]: Json },
): CommandJson => ({ type, params });

/** A time snapped to the start of the frame it falls in, so edits land on frames. */
export function snapToFrame(doc: VideoDocument, us: number): number {
	const fps = doc.canvas.fps;
	return frameStartUs(frameAtUs(Math.max(0, Math.round(us)), fps), fps);
}

/** The frame whose tracks the document has (a project created from it), if any; one copy, in core. */
export const frameOf: (doc: VideoDocument) => Frame | undefined =
	frameOfDocument;

/** Which track an insert may use without being told, and the frame's own tracks: one copy, in core. */
export { frameTrackIds, freeTrack };

/** The kinds the daemon checks with, for where a main track insert lands (`mainInsertAt`). */
const kinds = createDefaultKinds();

/**
 * Imported files as one batch of `segment.insert` (one history entry). Core picks the track and fits a frame
 * project's pictures to its screen region; here only the times are lined up: video and pictures one after another
 * on the main track from the edge nearest `at` (`mainInsertAt`), in the order given; sound starts at `at`, one file
 * after another when `spread` (files dropped at a time), all at `at` otherwise (the file picker at the playhead).
 */
export function insertFiles(
	doc: VideoDocument,
	files: readonly ImportAnswer[],
	at: number,
	spread = false,
	options: { newOverlay?: boolean; bind?: boolean } = {},
): { commands: CommandJson[]; segmentIds: string[]; showId?: string } {
	const start = snapToFrame(doc, at);
	let main = options.newOverlay ? start : mainInsertAt(doc, kinds, start);
	let sound = start;
	const commands: CommandJson[] = [];
	const segmentIds: string[] = [];
	const overlay = newOverlayTarget();
	for (const media of files) {
		const duration = Math.max(1, media.default_duration_us ?? 3_000_000);
		const audio = media.kind === "audio";
		const id = newSegmentId();
		commands.push(
			cmd("segment.insert", {
				id,
				asset: { ...media.asset, id: newAssetId() },
				...(audio
					? { to: "audio", ...(options.bind ? { bind: true } : {}) }
					: options.newOverlay
						? overlay()
						: { to: "main" }),
				at_us: audio ? sound : main,
				duration_us: duration,
			}),
		);
		segmentIds.push(id);
		if (audio) {
			if (spread) sound += duration;
		} else main += duration;
	}
	return { commands, segmentIds };
}

/**
 * `segment.insert` targets for a drop on the room above the tracks (glossary 겹침 트랙): the first picture or clip
 * makes a new overlay track (`new_overlay`, its id made here), the next ones go on that same track after it.
 */
function newOverlayTarget(): () => { [key: string]: Json } {
	let made: string | undefined;
	return (): { [key: string]: Json } => {
		if (made) return { to: made };
		made = newTrackId();
		return { to: "new_overlay", new_track_id: made };
	};
}

/** Imported files as one batch of `asset.add` (the media bin's import, one history entry): nothing is placed. */
export function addAssets(files: readonly ImportAnswer[]): {
	commands: CommandJson[];
	assetIds: string[];
} {
	const assetIds: string[] = [];
	const commands = files.map((media) => {
		const id = newAssetId();
		assetIds.push(id);
		return cmd("asset.add", { ...media.asset, id });
	});
	return { commands, assetIds };
}

/** The drag data type of bin cards: a JSON array of asset ids, in the order they go in. */
export const MEDIA_DRAG_TYPE = "application/x-fishcut-assets";

/** Drag data of the 글자 panel's card (value "text" or "subtitle"): the timeline puts one text segment where it drops. */
export const TEXT_DRAG_TYPE = "application/x-fishcut-text";

/** The asset kinds the media bin shows and the timeline takes: pictures, video, sound. A reference never goes in. */
export const BIN_KINDS: readonly string[] = ["video", "image", "audio"];

/** An asset the bin lists: a file kind that can sit on a track (video, picture, sound). */
export const inBin = (asset: { kind: string }): boolean =>
	BIN_KINDS.includes(asset.kind);

/** Segments of the timeline that use the asset ("사용 중 N"). */
export function usesOf(doc: VideoDocument, assetId: string): number {
	return segmentsUsingAsset(allTracks(doc), assetId).length;
}

/**
 * Bin assets as one batch of `segment.insert` (one history entry, in the order given). Without `trackId` core
 * picks the track (`to` unset: video and pictures on the main track, sound on an audio track) and the main track
 * edge nearest `at`; with `newOverlay` the pictures and video go on one new overlay track instead (a drop on the
 * room above or under the tracks). With `trackId` (a drop on a track) each asset goes on that track when its type fits, else
 * where core would put it. Video and pictures follow one another; so does sound, from `at`. `showId` is the
 * segment the 속성 shows afterwards: the first picture or video put in (CapCut shows the clip's transform), else
 * the last one (#1141).
 */
export function insertAssets(
	doc: VideoDocument,
	assetIds: readonly string[],
	at: number,
	options: {
		trackId?: string;
		newOverlay?: boolean;
		/** 효과음 묶기 for the sounds (the 효과음 category's +, glossary) */
		bind?: boolean;
	} = {},
): { commands: CommandJson[]; segmentIds: string[]; showId?: string } {
	const start = snapToFrame(doc, at);
	const onTrack = options.trackId
		? doc.tracks.find((t) => t.id === options.trackId)
		: undefined;
	let visual =
		options.newOverlay || onTrack ? start : mainInsertAt(doc, kinds, start);
	const overlay = newOverlayTarget();
	let sound = start;
	const commands: CommandJson[] = [];
	const segmentIds: string[] = [];
	let firstVisual: string | undefined;
	for (const assetId of assetIds) {
		const asset = doc.assets.find((a) => a.id === assetId);
		if (!asset || !inBin(asset)) continue;
		const duration = Math.max(
			1,
			Number(asset.props.duration_us ?? 0) || 3_000_000,
		);
		const audio = asset.kind === "audio";
		const id = newSegmentId();
		const fits = onTrack && (onTrack.type === "audio") === audio;
		const where: { [key: string]: Json } = fits
			? { to: onTrack?.id as string }
			: options.newOverlay && !audio
				? overlay()
				: {};
		commands.push(
			cmd("segment.insert", {
				id,
				asset_id: assetId,
				...where,
				...(audio && options.bind ? { bind: true } : {}),
				at_us: audio ? sound : visual,
				duration_us: duration,
			}),
		);
		segmentIds.push(id);
		if (!audio) firstVisual ??= id;
		if (audio) sound += duration;
		else visual += duration;
	}
	return { commands, segmentIds, showId: firstVisual ?? segmentIds.at(-1) };
}

/** Words a new text gets (the 글자 panel's card is named the same). */
export const TEXT_DEFAULT_CONTENT = "기본 글자";
/** Where the 도형 tool puts a new 도형 and where its 워터마크 go (glossary 도형 트랙, 워터마크). */
export const SHAPE_TRACK_NAME = "도형";
export const WATERMARK_TRACK_NAME = "워터마크";
export const SHAPE_DEFAULT_US = 3_000_000;

/**
 * One `segment.insert` for a text, 도형 or 워터마크: on `trackId` when given, else on the first free visual track named
 * `name`; with none, on a new overlay track (segment.insert `new_overlay`, id made here) that `track.set` then names.
 */
function insertOnNamedTrack(
	doc: VideoDocument,
	name: string,
	segment: {
		id: string;
		asset: Json;
		at_us: number;
		duration_us: number;
		props: { [key: string]: Json };
	},
	trackId?: string,
): CommandJson[] {
	const to =
		trackId ??
		freeTrack(
			doc,
			"visual",
			segment.at_us,
			segment.duration_us,
			(t: Track) => t.name === name,
		)?.id;
	if (to !== undefined) return [cmd("segment.insert", { to, ...segment })];
	const made = newTrackId();
	return [
		cmd("segment.insert", {
			to: "new_overlay",
			new_track_id: made,
			...segment,
		}),
		cmd("track.set", { track_id: made, name }),
	];
}

/**
 * A 워터마크 on a selected 도형 (glossary): a separate segment over the same time on a "워터마크" track, with the
 * 도형's id in `watermark_owner_id` so the planner draws it only inside the 도형 and deleting the 도형 takes it along.
 */
function watermarkOn(
	doc: VideoDocument,
	owner: Segment,
	asset: Json,
	props: { readonly [key: string]: Json },
): { commands: CommandJson[]; segmentId: string } | undefined {
	const ownerAsset = doc.assets.find((a) => a.id === owner.asset_id);
	if (owner.kind !== "solid" || ownerAsset?.kind !== "solid") return undefined;
	const id = newSegmentId();
	return {
		segmentId: id,
		commands: insertOnNamedTrack(doc, WATERMARK_TRACK_NAME, {
			id,
			asset,
			at_us: owner.at_us,
			duration_us: owner.duration_us,
			props: {
				watermark_owner_id: owner.id,
				x: typeof owner.props.x === "number" ? owner.props.x : 0,
				y: typeof owner.props.y === "number" ? owner.props.y : 0,
				...props,
			},
		}),
	};
}

/** A 글자 워터마크 with the existing watermark tool's defaults: "내 이미지", 56 px, weight 400, #D8FF5F, 48 %, repeated. */
export function addTextWatermark(doc: VideoDocument, owner: Segment) {
	return watermarkOn(
		doc,
		owner,
		{
			id: newAssetId(),
			kind: "text",
			name: "글자 워터마크",
			props: {
				text: "내 이미지",
				font_family: "Pretendard",
				font_weight: 400,
				font_size: 56,
				color: "#D8FF5F",
			},
		},
		{
			opacity: 0.48,
			repeat_mode: "grid",
			repeat_spacing: 96,
			repeat_angle: -32,
		},
	);
}

/** An imported picture as an 이미지 워터마크 with the base defaults: centred, 18 %, 55 % opacity, not repeated. */
export function addImageWatermark(
	doc: VideoDocument,
	media: ImportAnswer,
	owner: Segment,
) {
	if (media.kind !== "image") return undefined;
	return watermarkOn(
		doc,
		owner,
		{ ...media.asset, id: newAssetId() } as unknown as Json,
		{
			opacity: 0.55,
			scale_x: 0.18,
			scale_y: 0.18,
			repeat_mode: "none",
			repeat_spacing: 72,
			repeat_angle: 0,
		},
	);
}

/** A new 도형 (a white rectangle, translucent so a 워터마크 on it reads as a band) at `at` on the 도형 track. */
export function addShape(
	doc: VideoDocument,
	at: number,
): { commands: CommandJson[]; segmentId: string } {
	const id = newSegmentId();
	return {
		segmentId: id,
		commands: insertOnNamedTrack(doc, SHAPE_TRACK_NAME, {
			id,
			asset: {
				id: newAssetId(),
				kind: "solid",
				name: "사각형",
				props: {
					color: "#FFFFFF",
					width: doc.canvas.width,
					height: doc.canvas.height,
				},
			},
			at_us: snapToFrame(doc, at),
			duration_us: SHAPE_DEFAULT_US,
			props: { scale_x: 0.75, scale_y: 0.18, opacity: 0.28 },
		}),
	};
}

/**
 * A new text segment at `at` (the playhead, or where the 기본 글자 card was dropped): on the 글자 track (glossary 글자
 * 트랙), the first unlocked visual track named 글자 that is free there; with none, a new overlay track named 글자
 * (segment.insert `new_overlay`, so it sits where core puts a new overlay track: on top, or in a frame project under
 * the frame's upper tracks, #1094; then track.set names it). A subtitle stays on a subtitle track the same way.
 * `trackId` puts it on that track instead (a card dropped on a row): a busy one gets a new overlay track above it
 * (core segment.insert).
 */
export function addText(
	doc: VideoDocument,
	at: number,
	options: {
		text?: string;
		subtitle?: boolean;
		trackId?: string;
		/** A look to start with (a 글자 효과 or 내 프리셋 card) and the preset it came from. */
		look?: { readonly [field: string]: Json };
		presetId?: string;
	} = {},
): { commands: CommandJson[]; segmentId: string } {
	const subtitle = options.subtitle === true;
	const start = snapToFrame(doc, at);
	const name = subtitle ? SUBTITLE_TRACK_NAME : TEXT_TRACK_NAME;
	const preset = subtitle ? findPreset(SUBTITLE_PRESET_ID, doc) : undefined;
	const id = newSegmentId();
	return {
		segmentId: id,
		commands: insertOnNamedTrack(
			doc,
			name,
			{
				id,
				asset: {
					id: newAssetId(),
					kind: "text",
					name,
					props: {
						text: options.text ?? (subtitle ? "자막" : TEXT_DEFAULT_CONTENT),
						...(preset ? { ...preset.props, style_preset: preset.id } : {}),
						...options.look,
						...(options.presetId ? { style_preset: options.presetId } : {}),
					},
				},
				at_us: start,
				duration_us: subtitle ? SUBTITLE_DEFAULT_US : TEXT_DEFAULT_US,
				props: subtitle ? { y: SUBTITLE_Y } : {},
			},
			options.trackId,
		),
	};
}

/**
 * The segments a split at the playhead cuts: the selected one, or every one under the playhead when none is
 * selected (on tracks that are not locked). Empty means 현재 위치 분할 has nothing to do (the button is off, #1700).
 */
export function splitTargets(
	doc: VideoDocument,
	at: number,
	selected: string | null,
): Segment[] {
	const t = snapToFrame(doc, at);
	const inside = (s: Segment) => t > s.at_us && t < s.at_us + s.duration_us;
	const under = doc.tracks
		.filter((tr) => !tr.locked)
		.flatMap((tr) => tr.segments)
		.filter((s) => (selected ? s.id === selected : true) && inside(s));
	// a 도형's split cuts its 워터마크 too (#1252), so a watermark whose 도형 is cut here is not cut twice
	const cut = new Set(under.filter((s) => s.kind === "solid").map((s) => s.id));
	return under.filter((s) => {
		const owner = s.props.watermark_owner_id;
		return typeof owner !== "string" || !cut.has(owner);
	});
}

/** Split the selected segment at the playhead, or every segment under the playhead when none is selected. */
export function splitAt(
	doc: VideoDocument,
	at: number,
	selected: string | null,
): CommandJson[] {
	const t = snapToFrame(doc, at);
	return splitTargets(doc, at, selected).map((s) =>
		cmd("segment.split", {
			segment_id: s.id,
			at_us: t,
			new_id: newSegmentId(),
		}),
	);
}

export const deleteSegment = (id: string): CommandJson =>
	cmd("segment.delete", { segment_id: id });

export const addTrack = (type: "visual" | "audio"): CommandJson =>
	cmd("track.add", { id: newTrackId(), type });

/** The layer list's eye and lock (표시 / 잠금): one track flag. */
export const setTrackFlag = (
	trackId: string,
	flag: "hidden" | "locked" | "muted",
	value: boolean,
): CommandJson => cmd("track.set", { track_id: trackId, [flag]: value });

/** Move a visual track to its neighbour or to an index in the timeline (highest layer first). */
export function reorderLayers(
	doc: VideoDocument,
	trackId: string,
	target: number | "up" | "down",
): CommandJson[] {
	const visual =
		typeof target === "number"
			? doc.tracks
					.filter((t) => t.type === "visual")
					.sort((a, b) => (b.layer ?? 0) - (a.layer ?? 0))
			: visualTracksInDrawOrder(doc);
	const from = visual.findIndex((t) => t.id === trackId);
	const selected = visual[from];
	if (!selected) return [];
	const assign = (track: Track, slot: Track) =>
		cmd("track.set_layer", { track_id: track.id, layer: slot.layer ?? 0 });

	if (typeof target !== "number") {
		const other = visual[from + (target === "up" ? 1 : -1)];
		return other ? [assign(selected, other), assign(other, selected)] : [];
	}

	const to = Math.max(0, Math.min(visual.length - 1, Math.round(target)));
	if (from === to) return [];
	const order = [...visual];
	order.splice(from, 1);
	order.splice(to, 0, selected);
	return order.flatMap((track, i) => {
		const slot = visual[i];
		return slot && (track.layer ?? 0) !== (slot.layer ?? 0)
			? [assign(track, slot)]
			: [];
	});
}

/**
 * A preset from the 글자 서식 프리셋 grid: only its look (TEXT_LOOK_FIELDS: colour, outline, box, shadow, glow) goes
 * onto the text, so size, font and position stay (CapCut식). The look a preset leaves out is cleared first, so a boxed
 * text picked into an outlined preset loses its box. One batch, one history entry.
 */
export function applyLook(segmentId: string, presetId: string): CommandJson[] {
	const preset = findPreset(presetId);
	return preset ? applyLookProps(segmentId, preset.id, preset.props) : [];
}

/** The same with a look given as props: a 내 프리셋 (glossary), kept by the daemon and not in core's data. */
export function applyLookProps(
	segmentId: string,
	presetId: string,
	props: { readonly [field: string]: Json },
): CommandJson[] {
	const look: { [field: string]: Json } = {};
	const clear: { [field: string]: Json } = {};
	for (const f of TEXT_LOOK_FIELDS) {
		const v = props[f];
		if (v !== undefined) look[f] = v;
		else if (PLAIN_TEXT_LOOK[f] !== undefined) clear[f] = PLAIN_TEXT_LOOK[f];
	}
	return [
		cmd("text.set_style", {
			segment_id: segmentId,
			props: { ...clear, ...look },
		}),
		// records which preset the look came from (its props are already on the text)
		cmd("text.apply_style", {
			segment_id: segmentId,
			preset_id: presetId,
			props: {},
		}),
	];
}

/** A 글자 조합 (glossary) at a time: its texts on new 글자 tracks, one command, one history entry. */
export function insertCombo(
	doc: VideoDocument,
	comboId: string,
	at: number,
): CommandJson {
	const layers = findCombo(comboId)?.layers.length ?? 0;
	return cmd("text.insert_combo", {
		combo_id: comboId,
		at_us: snapToFrame(doc, at),
		// the page names the texts so it can select the first one after the edit
		segment_ids: Array.from({ length: layers }, () => newSegmentId()),
	});
}

/** The look of a text asset as a preset holds it: every field but the words, the preset record and the combo ties. */
export function lookOf(props: { readonly [field: string]: Json }): {
	[field: string]: Json;
} {
	const { text: _text, style_preset: _preset, ...rest } = props;
	const look: { [field: string]: Json } = { ...rest };
	for (const f of TEXT_COMBO_FIELDS) delete look[f];
	return look;
}

/** The grid's 없음: white words with no outline or box, and no preset recorded. */
export const plainLook = (segmentId: string): CommandJson =>
	cmd("text.set_style", { segment_id: segmentId, props: PLAIN_TEXT_LOOK });

/** Glyph fields set by hand (font, size, B/I/U, case, colour, spacing, alignment): one text.set_style. */
export const setTextStyle = (
	segmentId: string,
	props: { [field: string]: Json },
): CommandJson => cmd("text.set_style", { segment_id: segmentId, props });

export const setText = (segmentId: string, text: string): CommandJson =>
	cmd("text.set_content", { segment_id: segmentId, text });

export const TRANSFORM_FIELDS = [
	"x",
	"y",
	"scale_x",
	"scale_y",
	"rotation",
	"opacity",
] as const;
export const AUDIO_FIELDS = ["volume", "fade_in_us", "fade_out_us"] as const;
/** 마스크, 크로마 키 and 모션 블러 fields that can have keyframes (the kinds mark them animatable, #1169). */
export const LOOK_ANIMATABLE_FIELDS: readonly string[] = [
	MASK_FIELDS,
	CHROMA_FIELDS,
	MOTION_BLUR_FIELDS,
].flatMap((schema) =>
	Object.entries(schema)
		.filter(([, f]) => f.type === "number" && f.animatable)
		.map(([name]) => name),
);

/** 조정 (단어장): colour adjustments of a picture, -1..1, each keyframeable (`segment.set_adjust`). */
export const ADJUST_FIELDS: readonly string[] = ADJUST_PROPS;
export const ANIMATABLE = new Set<string>([
	...TRANSFORM_FIELDS,
	"volume",
	...ADJUST_FIELDS,
	...LOOK_ANIMATABLE_FIELDS,
]);

/** One `keyframe.set`: `prop` holds `value` at segment-local `at_us`; `curve` is a copied keyframe's interpolation. */
export const setKeyframe = (
	segmentId: string,
	prop: string,
	at_us: number,
	value: Json,
	curve: { [key: string]: Json } = {},
): CommandJson =>
	cmd("keyframe.set", { segment_id: segmentId, prop, at_us, value, ...curve });

/** One `keyframe.remove`: the keyframe of `prop` at segment-local `at_us`. */
export const removeKeyframe = (
	segmentId: string,
	prop: string,
	at_us: number,
): CommandJson =>
	cmd("keyframe.remove", { segment_id: segmentId, prop, at_us });

/** The playhead as a time inside the segment (keyframe times are segment-relative), or undefined outside it. */
export function localTime(
	doc: VideoDocument,
	segment: Segment,
	playheadUs: number,
): number | undefined {
	const t = snapToFrame(doc, playheadUs) - segment.at_us;
	return t >= 0 && t < segment.duration_us ? t : undefined;
}

/** The keyframe of `field` at local time `t` (same frame), if any. */
export function keyframeAt(
	doc: VideoDocument,
	segment: Segment,
	field: string,
	t: number | undefined,
) {
	if (t === undefined) return undefined;
	const fps = doc.canvas.fps;
	const k = frameAtUs(segment.at_us + t, fps);
	return segment.keyframes?.[field]?.find(
		(kf) => frameAtUs(segment.at_us + kf.at_us, fps) === k,
	);
}

/** A value as the inspector shows it at the playhead: the keyframe curve when the field has one. */
export function valueAt(
	segment: Segment,
	field: string,
	t: number | undefined,
	fallback: number,
): number {
	return propAt(segment, field, t ?? 0, fallback);
}

/**
 * Where a value of `field` set at the playhead goes: the local time of the keyframe to write when the field has
 * keyframes and the playhead is inside the segment (the CapCut way), else undefined (the plain prop).
 */
export function keyframeTarget(
	doc: VideoDocument,
	segment: Segment,
	field: string,
	playheadUs: number,
): number | undefined {
	const t = localTime(doc, segment, playheadUs);
	if (
		!ANIMATABLE.has(field) ||
		!segment.keyframes?.[field]?.length ||
		t === undefined
	)
		return undefined;
	return keyframeAt(doc, segment, field, t)?.at_us ?? t;
}

/**
 * Setting a value: a field with keyframes gets a keyframe at the playhead (the CapCut way); otherwise the plain
 * prop changes through segment.set_transform, segment.set_audio or segment.set_adjust.
 */
export function setValue(
	doc: VideoDocument,
	segment: Segment,
	field: string,
	value: number,
	playheadUs: number,
): CommandJson[] {
	const at = keyframeTarget(doc, segment, field, playheadUs);
	if (at !== undefined) return [setKeyframe(segment.id, field, at, value)];
	const type =
		field === "lut_intensity"
			? "segment.set_lut"
			: (AUDIO_FIELDS as readonly string[]).includes(field)
				? "segment.set_audio"
				: ADJUST_FIELDS.includes(field)
					? "segment.set_adjust"
					: "segment.set_transform";
	return [cmd(type, { segment_id: segment.id, props: { [field]: value } })];
}

export type TransformField = (typeof TRANSFORM_FIELDS)[number];
export type TransformValues = Partial<Record<TransformField, number>>;

/**
 * Several transform fields at once, as a drag on the preview sends them: the fields without keyframes in one
 * segment.set_transform, each keyframed field as a keyframe at the playhead (the inspector's rule).
 */
export function transformCommands(
	doc: VideoDocument,
	segment: Segment,
	values: TransformValues,
	playheadUs: number,
): CommandJson[] {
	const plain: { [field: string]: Json } = {};
	const keyed: CommandJson[] = [];
	for (const field of TRANSFORM_FIELDS) {
		const value = values[field];
		if (value === undefined) continue;
		const at = keyframeTarget(doc, segment, field, playheadUs);
		if (at === undefined) plain[field] = value;
		else keyed.push(setKeyframe(segment.id, field, at, value));
	}
	return [
		...(Object.keys(plain).length > 0
			? [cmd("segment.set_transform", { segment_id: segment.id, props: plain })]
			: []),
		...keyed,
	];
}

/** The keyframe toggle at the playhead: removes the keyframe there, or adds one holding the current value. */
export function toggleKeyframe(
	doc: VideoDocument,
	segment: Segment,
	field: string,
	playheadUs: number,
	fallback: number,
): CommandJson[] {
	const t = localTime(doc, segment, playheadUs);
	if (t === undefined) return [];
	const existing = keyframeAt(doc, segment, field, t);
	if (existing) return [removeKeyframe(segment.id, field, existing.at_us)];
	return [
		setKeyframe(segment.id, field, t, valueAt(segment, field, t, fallback)),
	];
}

/**
 * One keyframe toggle for fields that move together (the inspector's locked scale: scale_x and scale_y): when any
 * of them has a keyframe at the playhead, those keyframes go; otherwise each gets one holding its current value.
 */
export function toggleKeyframes(
	doc: VideoDocument,
	segment: Segment,
	fields: readonly string[],
	playheadUs: number,
	fallback: (field: string) => number,
): CommandJson[] {
	const t = localTime(doc, segment, playheadUs);
	if (t === undefined) return [];
	const on = fields.filter((f) => keyframeAt(doc, segment, f, t));
	return (on.length > 0 ? on : fields).flatMap((f) =>
		toggleKeyframe(doc, segment, f, playheadUs, fallback(f)),
	);
}

/** Move by a timeline offset (and maybe to another track): the command a drag sends on every update. */
export function moveCommand(
	doc: VideoDocument,
	segment: Segment,
	toUs: number,
	trackId?: string,
	newTrack?: { above: string; id: string },
): CommandJson {
	return cmd("segment.move", {
		segment_id: segment.id,
		at_us: snapToFrame(doc, toUs),
		...(newTrack
			? {
					to_new_track: true,
					track_id: newTrack.above,
					new_track_id: newTrack.id,
				}
			: trackId
				? { track_id: trackId }
				: {}),
	});
}

/** The timeline's 자석 button: the main track's magnet on or off (on closes its gaps, one history entry). */
export const setMagnet = (trackId: string, on: boolean): CommandJson =>
	cmd("track.set_main", { track_id: trackId, magnet: on });

/**
 * What the 자석 button and the P key do (#1720): the main track's magnet flipped, with the history label. Null when
 * there is nothing to flip, a document with no main track or one whose main track is locked: the button is off
 * then and the key does nothing.
 */
export function toggleMagnet(
	doc: VideoDocument,
): { command: CommandJson; label: string } | null {
	const main = doc.tracks.find((t) => t.main !== undefined);
	if (!main || main.locked) return null;
	const on = main.main?.magnet === true;
	return {
		command: setMagnet(main.id, !on),
		label: on ? "자석 끄기" : "자석 켜기",
	};
}

/** Trim one edge to a timeline time, kept at least one frame long. */
export function trimCommand(
	doc: VideoDocument,
	segment: Segment,
	edge: "start" | "end",
	toUs: number,
): CommandJson {
	const fps = doc.canvas.fps;
	const frame = frameStartUs(1, fps);
	const end = segment.at_us + segment.duration_us;
	const to =
		edge === "start"
			? Math.min(snapToFrame(doc, toUs), end - frame)
			: Math.max(snapToFrame(doc, toUs), segment.at_us + frame);
	return cmd("segment.trim", {
		segment_id: segment.id,
		edge,
		to_us: Math.max(0, to),
	});
}

/** CapCut식 왼쪽 지우기 (Q) and 오른쪽 지우기 (W): which side of the playhead the selected segment loses. */
export type DeleteSide = "left" | "right";

/**
 * 왼쪽 지우기 / 오른쪽 지우기 of the selected segment: one `segment.trim` of its start (left) or end (right) to the
 * playhead, snapped to a frame. On a main track with the magnet on, the trim keeps the segment's start and the ones
 * after it follow (core), so the part goes without a gap. A segment bound to script words does not follow: the gap
 * before it stays, the same as a split and a delete would leave, and the screen does not warn about it (the button
 * says where the cut goes; a dragged edge does warn, #1814). Nothing (null) when the playhead is not inside the
 * segment by at least a frame on each side, or its track is locked.
 */
export function deleteSideCommand(
	doc: VideoDocument,
	segmentId: string | null,
	side: DeleteSide,
	atUs: number,
): CommandJson | null {
	const found = segmentId ? findSegment(doc, segmentId) : undefined;
	if (!found || found.track.locked) return null;
	const { segment } = found;
	const t = snapToFrame(doc, atUs);
	const frame = frameStartUs(1, doc.canvas.fps);
	if (
		t < segment.at_us + frame ||
		t > segment.at_us + segment.duration_us - frame
	)
		return null;
	return cmd("segment.trim", {
		segment_id: segment.id,
		edge: side === "left" ? "start" : "end",
		to_us: t,
	});
}

// ---------- notes (glossary 노트, #680) ----------

export const newNoteId = () => `note_${rand()}`;

/**
 * A note at `atUs` that follows the selected segment, else the script line under the playhead, else nothing.
 * The daemon computes the anchor offset; one note = one batch = one history entry.
 */
export function addNote(
	doc: VideoDocument,
	text: string,
	atUs: number,
	anchor: { segmentId?: string | null; lineId?: string | null },
): { commands: CommandJson[]; noteId: string } {
	const noteId = newNoteId();
	const segmentExists =
		!!anchor.segmentId &&
		doc.tracks.some((t) => t.segments.some((s) => s.id === anchor.segmentId));
	return {
		noteId,
		commands: [
			cmd("note.add", {
				id: noteId,
				text,
				at_us: Math.max(0, Math.round(atUs)),
				...(segmentExists && anchor.segmentId
					? { segment_id: anchor.segmentId }
					: anchor.lineId
						? { line_id: anchor.lineId }
						: {}),
			}),
		],
	};
}

export const resolveNote = (noteId: string, text?: string): CommandJson =>
	cmd("note.resolve", { note_id: noteId, ...(text ? { text } : {}) });
export const reopenNote = (noteId: string): CommandJson =>
	cmd("note.reopen", { note_id: noteId });
export const deleteNote = (noteId: string): CommandJson =>
	cmd("note.delete", { note_id: noteId });

/** Put an imported video (`importMedia(..., "reference")`) into the project as a reference: one asset.add, no track. */
export function addReference(media: ImportAnswer): {
	commands: CommandJson[];
	referenceId: string;
} {
	const referenceId = newAssetId();
	return {
		referenceId,
		commands: [cmd("asset.add", { ...media.asset, id: referenceId })],
	};
}

/**
 * A note on a reference's own time (it has no anchor; nothing on the timeline moves it). With `endUs` it is a span
 * note (glossary 구간 노트) from `atUs` to `endUs`.
 */
export function addReferenceNote(
	referenceId: string,
	text: string,
	atUs: number,
	endUs?: number,
): { commands: CommandJson[]; noteId: string } {
	const noteId = newNoteId();
	return {
		noteId,
		commands: [
			cmd("note.add", {
				id: noteId,
				text,
				at_us: Math.max(0, Math.round(atUs)),
				...(endUs !== undefined ? { end_us: Math.round(endUs) } : {}),
				reference_id: referenceId,
			}),
		],
	};
}

/**
 * Change a note's text, time and span end in one note.set (one history entry). `endUs: null` makes a span note a
 * note at one time again; an absent field stays as it is.
 */
export function setNote(
	noteId: string,
	change: { text?: string; atUs?: number; endUs?: number | null },
): CommandJson {
	return cmd("note.set", {
		note_id: noteId,
		...(change.text !== undefined ? { text: change.text } : {}),
		...(change.atUs !== undefined
			? { at_us: Math.max(0, Math.round(change.atUs)) }
			: {}),
		...(change.endUs !== undefined
			? { end_us: change.endUs === null ? null : Math.round(change.endUs) }
			: {}),
	});
}
