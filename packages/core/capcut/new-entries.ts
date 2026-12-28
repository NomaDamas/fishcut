// CapCut entries for nodes the core made (goal capcut-render, #1370). A 조각 a core command put into a document
// imported from a draft (segment.insert, segment.freeze) has no CapCut fields yet; the writer (from-document.ts) asks
// this module for them before it writes, so every new 조각 reaches the draft the same way: core command -> document
// -> writer. This module only makes the starting copy (the "base") of each new node; the writer then maps the core
// values over it like over any imported node (timing, speed, volume, placement, text look).
//
// The shapes are the ones CapCut 9.8.0 saved (new_version 187.0.0 / 193.0.0): a plain video 조각 on an
// overlay track, a photo, a 정지 프레임 photo, a local audio file of each audio type, a text, a caption, a still sticker
// and a filter track. Same keys in the same order, CapCut's default values, every id derived from the node's id. The
// templates are JSON text so the writer spells the new node exactly as CapCut does (`1.0`, not `1`).
//
// What the core does not model but CapCut needs (the audio entry type, the file path as the draft stores it, the
// caption look, the filter resource) comes with the command as the asset's CapCut fields: a seed
// `{list, new_entry: {...}}` (`seedFields`). Commands pass CapCut fields through untouched (commands/README.md). An
// asset that arrives without them gets the seed `seedFromAsset` makes from the document (#1482).
// Node only (derived ids use node:crypto).
import { createHash } from "node:crypto";
import type {
	Asset,
	CapcutFields,
	Props,
	Segment,
	Track,
	VideoDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { SUBTITLE_PRESET_ID } from "../templates/captions.ts";
import { CAPCUT_ID, derivedId } from "./ids.ts";
import {
	encodeString,
	type JsonNode,
	parseJson,
	toJs,
} from "./json-lossless.ts";
import { lookProps } from "./look.ts";
import {
	asInt,
	asObj,
	codePoints,
	fontFileProps,
	type Obj,
} from "./mapping.ts";
import { jsonEquals } from "./namespace.ts";
import { pictureProps } from "./picture.ts";
import { draftPath, mediaCopyRel } from "./readable-media.ts";
import { type FontLookup, readText, rgbOfHex } from "./text.ts";

/** `new_version` of the drafts the shapes were taken from. */
export const TEMPLATE_NEW_VERSION = "193.0.0";

/** `duration` CapCut writes for a picture: three hours, microseconds. A photo 조각 can play any part of it. */
export const PHOTO_DURATION_US = 10_800_000_000;

/** The CapCut font of a new text when none is given. */
export const DEFAULT_TEXT_FONT =
	"/Applications/CapCut.app/Contents/Resources/Font/SystemFont/en.ttf";

/** The `type` of an `audios` entry CapCut writes for sound that does not come from its online library. */
export type AudioEntryType =
	| "extract_music"
	| "record"
	| "text_to_audio"
	| "music"
	| "sound";

/** A video or a photo file (`videos`). `freeze`: the photo is one frame of a video (CapCut's 정지 프레임). */
export interface PictureSeed {
	readonly entry: "video" | "photo";
	/** As the draft stores it: an absolute path, or `##_draftpath_placeholder_<id>_##/<path inside the draft>`. */
	readonly path: string;
	readonly name: string;
	readonly width: number;
	readonly height: number;
	/** Length of the file (a photo: ignored, CapCut writes PHOTO_DURATION_US). */
	readonly duration_us: number;
	readonly has_audio: boolean;
	readonly freeze?: {
		/** The draft id of the entry the frame is from (CapCut's `source_material_id`). */
		readonly source_entry_id: string;
		/** Its file (CapCut's `source_material_path`). */
		readonly source_path: string;
		/** Source time of the frame, microseconds. */
		readonly timestamp_us: number;
	};
}

/** A local audio file (`audios`) of one CapCut audio type. */
export interface AudioSeed {
	readonly entry: "audio";
	readonly type: AudioEntryType;
	readonly path: string;
	readonly name: string;
	readonly duration_us: number;
}

/** A text (`texts`, type `text`) or a caption (type `subtitle`: a box behind the words). */
export interface TextSeed {
	readonly entry: "text" | "subtitle";
	readonly text: string;
	/** CapCut size units (`font_size`). */
	readonly size: number;
	/** `#RRGGBB` */
	readonly color: string;
	readonly font_path: string;
	/** `group_id` of the entry (CapCut groups a caption's lines). */
	readonly group_id: string;
	/** `track_render_index` of a 조각 on a new track, fixed when it is made (`nextTrackRenderIndex`). */
	readonly track_render_index?: number;
}

/** A still sticker (`stickers`) whose image is a file. */
export interface StickerSeed {
	readonly entry: "sticker";
	readonly path: string;
	readonly name: string;
	readonly resource_id: string;
	/** As for a text. */
	readonly track_render_index?: number;
}

/** A filter track's colour lookup (`effects`, type `filter`): CapCut's adjustment layer. */
export interface FilterSeed {
	readonly entry: "filter";
	readonly resource_id: string;
	readonly name: string;
	/** The filter's cache folder as CapCut writes it, an absolute path under "User Data". */
	readonly path: string;
	/** 0..1, the `value` of the entry. */
	readonly intensity: number;
}

/** The default settings of the standalone 9.8 video effect, separate from each use's identity and bundle. */
export const VIDEO_EFFECT_DEFAULTS = {
	type: "video_effect",
	sub_type: 0,
	bind_segment_id: "",
	transparent_params: "",
	value: 1,
	platform: "all",
	apply_target_type: 2,
	source_platform: 1,
	version: "",
	item_effect_type: 0,
	time_range: null,
	formula_id: "",
	apply_time_range: null,
	render_index: 0,
	track_render_index: 0,
	common_keyframes: [],
	algorithm_artifact_path: "",
	disable_effect_faces: [],
	covering_relation_change: 0,
	enable_mask: true,
	effect_mask: [],
	enable_video_mask_stroke: true,
	enable_video_mask_shadow: true,
	aigc_current_artifact_path: "",
	aigc_current_artifact_cnt: 0,
	aigc_current_artifact_freeze_time: -1,
	aigc_current_artifact_freeze_progress: 0,
	sdk_extra: "",
} as const;

export interface VideoEffectParameter {
	readonly name: string;
	readonly default_value: number;
	readonly value: number;
}

/** Only the identity and defaults of the verified local bundle go into the new entry. */
export interface VideoEffectSeed {
	readonly entry: "video_effect";
	readonly resource: string;
	readonly path: string;
	readonly name: string;
	readonly categoryId: string;
	readonly categoryName: string;
	readonly params: readonly VideoEffectParameter[];
}

export type NewEntrySeed =
	| PictureSeed
	| AudioSeed
	| TextSeed
	| StickerSeed
	| FilterSeed
	| VideoEffectSeed;

/** The CapCut material list of a seed. */
export function listOfSeed(seed: NewEntrySeed): string {
	switch (seed.entry) {
		case "video":
		case "photo":
			return "videos";
		case "audio":
			return "audios";
		case "text":
		case "subtitle":
			return "texts";
		case "sticker":
			return "stickers";
		case "filter":
			return "effects";
		case "video_effect":
			return "video_effects";
	}
}

/** The CapCut fields a command gives a new asset: the list and the seed the writer makes the entry from. */
export function seedFields(seed: NewEntrySeed): CapcutFields {
	return {
		list: listOfSeed(seed),
		new_entry: seed as unknown as Json,
	};
}

/**
 * The `track_render_index` a new text or sticker 조각 takes: one above every 조각 the document has (CapCut's own
 * fields and the values fixed in seeds). It is fixed in the seed when the 조각 is made, so later writes do not move it
 * and two new 조각 do not share one.
 */
export function nextTrackRenderIndex(doc: VideoDocument): number {
	const seedsById = new Map(doc.assets.map((a) => [a.id, seedOf(a)]));
	let top = -1;
	for (const t of doc.tracks)
		for (const s of t.segments) {
			const own = asInt(asObj(s.capcut)?.track_render_index);
			const seed = seedsById.get(s.asset_id);
			const fixed =
				seed && "track_render_index" in seed
					? seed.track_render_index
					: undefined;
			top = Math.max(top, own ?? fixed ?? -1);
		}
	return top + 1;
}

/** The file of an asset as the draft stores it: its CapCut entry's `path`, or its seed's for a new one. */
export function entryPathOf(asset: Asset): string | undefined {
	const p = asObj(asset.capcut)?.path;
	if (typeof p === "string") return p;
	const seed = seedOf(asset);
	return seed && "path" in seed ? seed.path : undefined;
}

/**
 * CapCut's `type` of a track (video, audio, text, sticker, filter): its own field, or for a track the core made, the
 * list of its first 조각's entry (a seed or an imported one). Undefined when neither says.
 */
export function draftTrackType(
	doc: VideoDocument,
	track: Track,
): string | undefined {
	const c = asObj(track.capcut)?.type;
	if (typeof c === "string") return c;
	if (track.type === "audio") return "audio";
	const first = track.segments[0];
	const asset = first && doc.assets.find((a) => a.id === first.asset_id);
	const l = asObj(asset?.capcut)?.list;
	return typeof l === "string" ? TRACK_TYPE_OF_LIST[l] : undefined;
}

/** The seed of an asset's CapCut fields, or undefined when the asset came from a draft. */
export function seedOf(asset: Asset): NewEntrySeed | undefined {
	const s = asObj(asObj(asset.capcut)?.new_entry);
	return s && typeof s.entry === "string"
		? (s as unknown as NewEntrySeed)
		: undefined;
}

// ---- the shapes (JSON text) ---------------------------------------------------------------------------------------

const J = (s: string): string => encodeString(s);
/** A number the way CapCut spells a float: `1.0`, `0.25`. */
const F = (n: number): string =>
	Number.isInteger(n) ? n.toFixed(1) : String(n);

function videoEntry(id: string, uniqueId: string, s: PictureSeed): string {
	const photo = s.entry === "photo";
	const freeze = s.freeze;
	const duration = photo ? PHOTO_DURATION_US : s.duration_us;
	const hasAudio = photo ? false : s.has_audio;
	return `{"id":${J(id)},"unique_id":${J(freeze ? "" : uniqueId)},"type":${photo ? '"photo"' : '"video"'},"duration":${duration},"path":${J(s.path)},"media_path":"","local_id":"","has_audio":${hasAudio},"reverse_path":"","intensifies_path":"","reverse_intensifies_path":"","intensifies_audio_path":"","cartoon_path":"","width":${s.width},"height":${s.height},"category_id":"","category_name":${photo && !freeze ? '"local"' : '""'},"material_id":"","material_name":${J(s.name)},"material_url":"","crop":{"upper_left_x":0.0,"upper_left_y":0.0,"upper_right_x":1.0,"upper_right_y":0.0,"lower_left_x":0.0,"lower_left_y":1.0,"lower_right_x":1.0,"lower_right_y":1.0},"crop_ratio":"free","audio_fade":null,"crop_scale":1.0,"extra_type_option":0,"stable":{"stable_level":0,"matrix_path":"","time_range":{"start":0,"duration":0}},"matting":{"flag":0,"path":"","interactiveTime":[],"has_use_quick_brush":false,"strokes":[],"has_use_quick_eraser":false,"expansion":0,"feather":0,"reverse":false,"custom_matting_id":"","enable_matting_stroke":false,"is_clould":false,"mask_video_path":"","cloud_product_fps":0.0,"usage":""},"source":0,"source_platform":0,"formula_id":"","check_flag":62978047,"video_algorithm":{"algorithms":[],"time_range":null,"path":"","gameplay_configs":[],"ai_in_painting_config":[],"complement_frame_config":null,"motion_blur_config":null,"deflicker":null,"noise_reduction":null,"quality_enhance":null,"super_resolution":null,"ai_background_configs":[],"smart_complement_frame":null,"aigc_generate":null,"aigc_generate_list":[],"mouth_shape_driver":null,"ai_expression_driven":null,"ai_motion_driven":null,"image_interpretation":null,"story_video_modify_video_config":{"task_id":"","is_overwrite_last_video":false,"tracker_task_id":"","generate_id":"","generate_card_id":""},"skip_algorithm_index":[]},"is_unified_beauty_mode":false,"is_set_beauty_mode":false,"object_locked":null,"smart_motion":null,"multi_camera_info":null,"freeze":${freeze ? `{"source_material_id":${J(freeze.source_entry_id)},"source_material_path":${J(freeze.source_path)},"reverse_material_path":"","timestamp":${freeze.timestamp_us}}` : "null"},"picture_from":"none","picture_set_category_id":"","picture_set_category_name":"","team_id":"","local_material_id":"","origin_material_id":"","request_id":"","has_sound_separated":false,"is_text_edit_overdub":false,"is_ai_generate_content":false,"is_video_copilot_aigc_content":false,"aigc_type":"none","is_copyright":${photo ? "false" : "true"},"aigc_history_id":"","aigc_item_id":"","local_material_from":"","smart_match_info":null,"beauty_face_preset_infos":[],"beauty_body_preset_id":"","beauty_face_auto_preset":{"preset_id":"","name":"","rate_map":"","scene":""},"beauty_face_auto_preset_infos":[],"beauty_body_auto_preset":null,"live_photo_timestamp":-1,"live_photo_cover_path":"","content_feature_info":null,"corner_pin":null,"surface_trackings":[],"video_mask_stroke":{"resource_id":"","path":"","type":"","color":"","size":0.0,"alpha":0.0,"distance":0.0,"texture":0.0,"horizontal_shift":0.0,"vertical_shift":0.0},"video_mask_shadow":{"resource_id":"","path":"","color":"","alpha":0.0,"blur":0.0,"distance":0.0,"angle":0.0},"pre_applied_vip_materials":[],"workflow_node_id":""}`;
}

const SPEED = (id: string, speed = 1) =>
	`{"id":${J(id)},"type":"speed","mode":0,"speed":${F(speed)},"curve_speed":null}`;
const PLACEHOLDER = (id: string) =>
	`{"id":${J(id)},"type":"placeholder_info","meta_type":"none","res_path":"","res_text":"","error_path":"","error_text":""}`;
const CHANNEL = (id: string) =>
	`{"id":${J(id)},"type":"none","audio_channel_mapping":0,"is_config_open":false}`;
const VOCAL = (id: string) =>
	`{"id":${J(id)},"type":"vocal_separation","choice":0,"removed_sounds":[],"time_range":null,"production_path":"","final_algorithm":"","enter_from":""}`;
const ANIMATION = (id: string) =>
	`{"id":${J(id)},"type":"sticker_animation","animations":[],"multi_language_current":"none"}`;

/** The entries a plain video or photo 조각 owns (a 정지 프레임 owns nine), as [list, JSON text], in CapCut's ref order. */
function pictureOwned(
	ref: (role: string) => string,
	freeze: boolean,
	speed: number,
): (readonly [string, string])[] {
	const out: (readonly [string, string])[] = [];
	if (freeze)
		out.push(["time_marks", `{"id":${J(ref("timemarks"))},"mark_items":[]}`]);
	out.push(["speeds", SPEED(ref("speed"), speed)]);
	out.push(["placeholder_infos", PLACEHOLDER(ref("placeholder"))]);
	out.push([
		"canvases",
		`{"id":${J(ref("canvas"))},"type":"canvas_color","color":"","blur":0.0,"image":"","album_image":"","image_id":"","image_name":"","source_platform":0,"team_id":""}`,
	]);
	// a freeze 조각 has a sticker animation entry after the canvas
	if (freeze) out.push(["material_animations", ANIMATION(ref("animation"))]);
	out.push(["sound_channel_mappings", CHANNEL(ref("channel"))]);
	out.push([
		"material_colors",
		`{"id":${J(ref("color"))},"is_color_clip":false,"is_gradient":false,"solid_color":"","gradient_colors":[],"gradient_percents":[],"gradient_angle":90.0,"width":0.0,"height":0.0}`,
	]);
	out.push([
		"loudnesses",
		`{"id":${J(ref("loudness"))},"enable":false,"time_range":null,"file_id":"","target_loudness":0.0,"loudness_param":null}`,
	]);
	out.push(["vocal_separations", VOCAL(ref("vocal"))]);
	return out;
}

function audioEntry(id: string, uniqueId: string, s: AudioSeed): string {
	const local = s.type === "extract_music";
	const localId = derivedId("new-local", id).toLowerCase();
	return `{"id":${J(id)},"unique_id":${J(uniqueId)},"type":${J(s.type)},"name":${J(s.name)},"duration":${s.duration_us},"path":${J(s.path)},"category_name":${local ? '"local"' : '""'},"wave_points":[],"music_id":${local ? J(localId) : '""'},"app_id":0,"text_id":"","tone_type":"","source_platform":0,"video_id":"","effect_id":"","resource_id":"","third_resource_id":"","category_id":"","intensifies_path":"","formula_id":"","check_flag":1,"team_id":"","local_material_id":${local ? J(localId) : '""'},"tone_speaker":"","mock_tone_speaker":"","tone_effect_id":"","tone_effect_name":"","tone_platform":"","cloned_model_type":"","tone_category_id":"","tone_category_name":"","tone_second_category_id":"","tone_second_category_name":"","tone_emotion_name_key":"","tone_emotion_style":"","tone_emotion_role":"","tone_emotion_selection":"","tone_emotion_scale":0.0,"moyin_emotion":"","request_id":"","query":"","search_id":"","sound_separate_type":"","is_text_edit_overdub":false,"is_ugc":false,"is_ai_clone_tone":false,"is_ai_clone_tone_post":false,"source_from":"","copyright_limit_type":"none","aigc_history_id":"","aigc_item_id":"","music_source":"","pgc_id":"","pgc_name":"","similiar_music_info":{"original_song_id":"","original_song_name":""},"ai_music_type":0,"ai_music_enter_from":"","lyric_type":0,"tts_task_id":"","tts_generate_scene":${s.type === "text_to_audio" ? '"audio_panel"' : '""'},"ai_music_generate_scene":0,"tts_benefit_info":{"benefit_type":"none","benefit_log_id":"","benefit_log_extra":"","benefit_amount":-1},"tts_language_info":null,"is_ai_generate_content":false,"aigc_audio_type":"none","aigc_audio_generate_info":null}`;
}

/** The five entries an audio 조각 owns, in the order CapCut lists them in `extra_material_refs`. */
function audioOwned(
	ref: (role: string) => string,
	speed: number,
): (readonly [string, string])[] {
	return [
		["speeds", SPEED(ref("speed"), speed)],
		["placeholder_infos", PLACEHOLDER(ref("placeholder"))],
		[
			"beats",
			`{"id":${J(ref("beats"))},"type":"beats","enable_ai_beats":false,"gear":404,"gear_count":0,"mode":404,"user_beats":[],"user_delete_ai_beats":null,"ai_beats":{"melody_url":"","melody_path":"","beats_url":"","beats_path":"","melody_percents":[0.0],"beat_speed_infos":[]}}`,
		],
		["sound_channel_mappings", CHANNEL(ref("channel"))],
		["vocal_separations", VOCAL(ref("vocal"))],
	];
}

interface SegmentPlace {
	readonly id: string;
	readonly materialId: string;
	readonly refs: readonly string[];
	readonly sourceStart: number;
	readonly sourceDuration: number;
	/** CapCut's own speed fields (`speed` of the 조각 and of its `speeds` entry): the source range over the length. */
	readonly speed: number;
	readonly start: number;
	readonly duration: number;
	readonly renderIndex: number;
	readonly trackRenderIndex: number;
	readonly trackAttribute: number;
}

/** A video or photo 조각 on a video track; `audio` makes the shape of an audio 조각 (no picture fields). */
function mediaSegment(a: SegmentPlace, audio: boolean): string {
	const text = `{"id":${J(a.id)},"source_timerange":{"start":${a.sourceStart},"duration":${a.sourceDuration}},"target_timerange":{"start":${a.start},"duration":${a.duration}},"render_timerange":{"start":0,"duration":0},"desc":"","state":0,"speed":${F(a.speed)},"is_loop":false,"is_tone_modify":false,"reverse":false,"intensifies_audio":false,"cartoon":false,"volume":1.0,"last_nonzero_volume":1.0,"clip":{"scale":{"x":1.0,"y":1.0},"rotation":0.0,"rotation3d":[],"transform":{"x":0.0,"y":0.0},"flip":{"vertical":false,"horizontal":false},"alpha":1.0},"uniform_scale":{"on":true,"value":1.0},"material_id":${J(a.materialId)},"extra_material_refs":[${a.refs.map(J).join(",")}],"render_index":${a.renderIndex},"keyframe_refs":[],"enable_lut":true,"enable_adjust":true,"enable_hsl":false,"visible":true,"group_id":"","enable_color_curves":true,"enable_hsl_curves":true,"track_render_index":${a.trackRenderIndex},"hdr_settings":{"mode":1,"intensity":1.0,"nits":1000},"hdr_vivid_settings":null,"enable_color_wheels":true,"track_attribute":${a.trackAttribute},"is_placeholder":false,"template_id":"","enable_smart_color_adjust":false,"template_scene":"default","common_keyframes":[],"caption_info":null,"responsive_layout":{"enable":false,"target_follow":"","size_layout":0,"horizontal_pos_layout":0,"vertical_pos_layout":0},"enable_color_match_adjust":false,"enable_color_correct_adjust":false,"enable_adjust_mask":false,"raw_segment_id":"","lyric_keyframes":null,"enable_video_mask":true,"digital_human_template_group_id":"","color_correct_alg_result":"","source":"segmentsourcenormal","enable_mask_stroke":false,"enable_mask_shadow":false,"enable_color_adjust_pro":false,"segment_color_tag":"","lumi_occlusion":null}`;
	if (!audio) return text;
	return text
		.replace(/"clip":\{"scale".*?"alpha":1\.0\}/, '"clip":null')
		.replace('"uniform_scale":{"on":true,"value":1.0}', '"uniform_scale":null')
		.replace(
			'"enable_lut":true,"enable_adjust":true',
			'"enable_lut":false,"enable_adjust":false',
		)
		.replace(
			'"hdr_settings":{"mode":1,"intensity":1.0,"nits":1000}',
			'"hdr_settings":null',
		);
}

/** A text or sticker 조각: no source range, one owned entry, placed at x, y (half canvas sizes, up positive). */
function overlaySegment(a: SegmentPlace, x: number, y: number): string {
	return `{"id":${J(a.id)},"source_timerange":null,"target_timerange":{"start":${a.start},"duration":${a.duration}},"render_timerange":{"start":0,"duration":0},"desc":"","state":0,"speed":1.0,"is_loop":false,"is_tone_modify":false,"reverse":false,"intensifies_audio":false,"cartoon":false,"volume":1.0,"last_nonzero_volume":1.0,"clip":{"scale":{"x":1.0,"y":1.0},"rotation":0.0,"rotation3d":[],"transform":{"x":${F(x)},"y":${F(y)}},"flip":{"vertical":false,"horizontal":false},"alpha":1.0},"uniform_scale":{"on":true,"value":1.0},"material_id":${J(a.materialId)},"extra_material_refs":[${a.refs.map(J).join(",")}],"render_index":${a.renderIndex},"keyframe_refs":[],"enable_lut":false,"enable_adjust":false,"enable_hsl":false,"visible":true,"group_id":"","enable_color_curves":true,"enable_hsl_curves":true,"track_render_index":${a.trackRenderIndex},"hdr_settings":null,"hdr_vivid_settings":null,"enable_color_wheels":true,"track_attribute":${a.trackAttribute},"is_placeholder":false,"template_id":"","enable_smart_color_adjust":false,"template_scene":"default","common_keyframes":[],"caption_info":null,"responsive_layout":{"enable":false,"target_follow":"","size_layout":0,"horizontal_pos_layout":0,"vertical_pos_layout":0},"enable_color_match_adjust":false,"enable_color_correct_adjust":false,"enable_adjust_mask":false,"raw_segment_id":"","lyric_keyframes":null,"enable_video_mask":true,"digital_human_template_group_id":"","color_correct_alg_result":"","source":"segmentsourcenormal","enable_mask_stroke":false,"enable_mask_shadow":false,"enable_color_adjust_pro":false,"segment_color_tag":"","lumi_occlusion":null}`;
}

/** The 조각 of a filter track: no source range, no picture fields, no owned entries. */
function filterSegment(a: SegmentPlace, videoEffect = false): string {
	return `{"id":${J(a.id)},"source_timerange":null,"target_timerange":{"start":${a.start},"duration":${a.duration}},"render_timerange":{"start":0,"duration":0},"desc":"","state":0,"speed":1.0,"is_loop":false,"is_tone_modify":false,"reverse":false,"intensifies_audio":false,"cartoon":false,"volume":1.0,"last_nonzero_volume":1.0,"clip":null,"uniform_scale":null,"material_id":${J(a.materialId)},"extra_material_refs":[],"render_index":${a.renderIndex},"keyframe_refs":[],"enable_lut":false,"enable_adjust":false,"enable_hsl":false,"visible":true,"group_id":"","enable_color_curves":true,"enable_hsl_curves":true,"track_render_index":${a.trackRenderIndex},"hdr_settings":null,"hdr_vivid_settings":null,"enable_color_wheels":true,"track_attribute":${videoEffect ? a.trackAttribute : 0},"is_placeholder":false,"template_id":"","enable_smart_color_adjust":false,"template_scene":"default","common_keyframes":[],"caption_info":null,"responsive_layout":{"enable":false,"target_follow":"","size_layout":0,"horizontal_pos_layout":0,"vertical_pos_layout":0},"enable_color_match_adjust":false,"enable_color_correct_adjust":false,"enable_adjust_mask":false,"raw_segment_id":"","lyric_keyframes":null,"enable_video_mask":true,"digital_human_template_group_id":"","color_correct_alg_result":"","source":"segmentsourcenormal","enable_mask_stroke":false,"enable_mask_shadow":false,"enable_color_adjust_pro":false,"segment_color_tag":""${videoEffect ? ',"lumi_occlusion":null' : ""}}`;
}

/** The segment settings of the observed standalone effect. Timing, ids and comments belong to the particular use. */
export function videoEffectSegmentHasDefaults(segment: Obj): boolean {
	const template = JSON.parse(
		filterSegment(
			{
				id: "",
				materialId: "",
				refs: [],
				sourceStart: 0,
				sourceDuration: 0,
				speed: 1,
				start: 0,
				duration: 0,
				trackAttribute: 0,
				renderIndex: 0,
				trackRenderIndex: 0,
			},
			true,
		),
	) as Obj;
	const varies = new Set([
		"id",
		"material_id",
		"target_timerange",
		"render_index",
		"track_render_index",
		"desc",
		"segment_color_tag",
	]);
	return Object.entries(template).every(
		([key, expected]) =>
			varies.has(key) ||
			!Object.hasOwn(segment, key) ||
			jsonEquals(segment[key], expected),
	);
}

/** The text CapCut would save in `content`: python-style separators, the style range ends at the text length. */
export function contentJson(
	text: string,
	size: number,
	color: string,
	fontPath: string,
): string {
	const rgb = rgbOfHex(color) ?? [1, 1, 1];
	const c = (n: number) => String(Math.round(n * 1e6) / 1e6);
	return `{"styles": [{"fill": {"content": {"solid": {"color": [${rgb.map(c).join(", ")}]}, "render_type": "solid"}}, "range": [0, ${codePoints(text)}], "useLetterColor": true, "size": ${F(size)}, "font": {"path": ${J(fontPath)}, "id": ""}}], "text": ${J(text)}}`;
}

function textEntry(id: string, s: TextSeed): string {
	const caption = s.entry === "subtitle";
	const content = contentJson(s.text, s.size, s.color, s.font_path);
	return `{"recognize_task_id":"","id":${J(id)},"name":"","recognize_text":"","recognize_model":"","punc_model":"","type":${J(s.entry)},"content":${J(content)},"base_content":"","words":{"start_time":[],"end_time":[],"text":[]},"current_words":{"start_time":[],"end_time":[],"text":[]},"global_alpha":1.0,"combo_info":{"text_templates":[]},"caption_template_info":{"resource_id":"","third_resource_id":"","resource_name":"","category_id":"","category_name":"","effect_id":"","request_id":"","path":"","is_new":false,"source_platform":0},"layer_weight":1,"letter_spacing":0.0,"text_curve":null,"text_loop_on_path":false,"offset_on_path":0.0,"enable_path_typesetting":false,"text_exceeds_path_process_type":0,"text_typesetting_paths":null,"text_typesetting_paths_file":"","text_typesetting_path_index":0,"line_spacing":0.02,"has_shadow":false,"shadow_color":"","shadow_alpha":0.9,"shadow_smoothing":0.45,"shadow_distance":5.0,"shadow_point":{"x":0.6363961030678928,"y":-0.6363961030678927},"shadow_angle":-45.0,"shadow_thickness_projection_enable":false,"shadow_thickness_projection_angle":0.0,"shadow_thickness_projection_distance":0.0,"border_alpha":1.0,"border_color":"","border_width":0.08,"border_mode":0,"style_name":"","text_color":${J(s.color.toLowerCase())},"text_alpha":1.0,"font_name":"","font_title":"none","font_size":${F(s.size)},"font_path":${J(s.font_path)},"font_id":"","font_resource_id":"","initial_scale":1.0,"font_url":"","typesetting":0,"alignment":1,"line_feed":1,"use_effect_default_color":${caption},"is_rich_text":false,"shape_clip_x":false,"shape_clip_y":false,"ktv_color":"","text_to_audio_ids":[],"bold_width":0.0,"italic_degree":0,"underline":false,"underline_width":0.05,"underline_offset":0.22,"sub_type":0,"check_flag":${caption ? 23 : 7},"text_size":30,"font_category_name":"","font_source_platform":0,"font_third_resource_id":"","font_category_id":"","add_type":${caption ? 1 : 0},"operation_type":0,"recognize_type":0,"fonts":[],"background_color":${caption ? '"#000000"' : '""'},"background_alpha":1.0,"background_style":${caption ? 1 : 0},"background_round_radius":0.0,"background_width":0.14,"background_height":0.14,"background_vertical_offset":0.0,"background_horizontal_offset":0.0,"background_fill":"","single_char_bg_enable":false,"single_char_bg_color":"","single_char_bg_alpha":1.0,"single_char_bg_round_radius":0.3,"single_char_bg_width":0.0,"single_char_bg_height":0.0,"single_char_bg_vertical_offset":0.0,"single_char_bg_horizontal_offset":0.0,"font_team_id":"","tts_auto_update":false,"text_preset_resource_id":"","group_id":${J(s.group_id)},"preset_id":"","preset_name":"","preset_category":"","preset_category_id":"","preset_index":0,"preset_has_set_alignment":false,"force_apply_line_max_width":false,"language":"","relevance_segment":[],"original_size":[],"fixed_width":-1.0,"fixed_height":-1.0,"line_max_width":0.82,"oneline_cutoff":false,"cutoff_postfix":"","subtitle_template_original_fontsize":0.0,"subtitle_keywords":${caption ? '{"range":[]}' : "null"},"inner_padding":-1.0,"multi_language_current":"none","source_from":"","is_lyric_effect":false,"lyric_group_id":"","lyrics_template":{"resource_id":"","resource_name":"","panel":"","effect_id":"","path":"","category_id":"","category_name":"","request_id":""},"is_batch_replace":false,"is_words_linear":false,"ssml_content":"","subtitle_keywords_config":null,"sub_template_id":-1,"translate_original_text":""}`;
}

function stickerEntry(id: string, s: StickerSeed): string {
	return `{"id":${J(id)},"unique_id":"","type":"sticker","path":${J(s.path)},"sticker_id":${J(s.resource_id)},"resource_id":${J(s.resource_id)},"name":${J(s.name)},"category_id":"","category_name":"","platform":"all","unicode":"","source_platform":0,"formula_id":"","check_flag":1,"team_id":"","request_id":"","combo_info":{"text_templates":[]},"sub_type":0,"radius":{"top_left":0.0,"top_right":0.0,"bottom_left":0.0,"bottom_right":0.0},"global_alpha":1.0,"background_color":"","background_alpha":1.0,"border_line_style":0,"border_width":0.0,"border_color":"","has_shadow":false,"shadow_color":"","shadow_alpha":0.8,"shadow_smoothing":0.0,"shadow_distance":0.0,"shadow_point":{"x":0.0,"y":0.0},"shadow_angle":0.0,"shape_param":{"shape_type":0,"roundness":[],"custom_points":[],"shape_size":[]},"original_size":[],"update_params":"","aigc_type":"none","sequence_type":false,"cycle_setting":true,"shape_fill_render_style":{"color":{"solid":{"color":"#FFFFFF","alpha":1.0},"gradient":{"color":[],"alpha":[],"percent":[],"angle":90.0,"mode":"all","style":"linear"},"texture":{"path":"","flip":[],"scale":1.0,"alpha":1.0,"angle":90.0,"blend":"no","range":4,"fill":"tile","resource_id":"","effect_id":"","play_speed":1.0},"render_type":"solid"},"alpha":1.0},"shape_fill_use_flower_color":false,"multi_language_current":"none","corner_pin":null}`;
}

const TRACKING = (id: string) =>
	`{"id":${J(id)},"type":"video_tracking","result_path":"","map_path":"","config":{"width":0.1,"height":0.1,"center_x":0.0,"center_y":0.0,"rotation":0.0},"version":"v3","tracker_type":1,"enable_scale":false,"enable_rotation":false}`;

function filterEntry(id: string, s: FilterSeed): string {
	return `{"id":${J(id)},"effect_id":${J(s.resource_id)},"resource_id":${J(s.resource_id)},"third_resource_id":"0","name":${J(s.name)},"report_name":"","type":"filter","sub_type":"manual_stretch","path":${J(s.path)},"value":${F(s.intensity)},"visible":true,"item_effect_type":0,"category_id":"","category_name":"","category_key":"","sub_category_id":"","sub_category_name":"","platform":"all","apply_target_type":0,"source_platform":1,"version":"","adjust_params":[],"time_range":null,"formula_id":"","enable_skin_tone_correction":false,"algorithm_artifact_path":"","intensity_key":"","face_adjust_params":[],"exclusion_group":[],"panel_id":"","bloom_params":null,"request_id":"","color_match_info":{"target_feature_path":"","source_feature_path":"","target_image_path":"","reference_id":"","reference_name":"","custom_reference_id":"","custom_target_image_path":"","custom_target_feature_path":""},"multi_language_current":"","lumi_hub_path":"","covering_relation_change":0,"beauty_face_auto_preset_id":"","beauty_body_auto_preset_id":"","beauty_face_auto_retouch_info":{"face_id":[],"beauty_face_auto_retouch_id":""},"smart_color_mode":0,"is_from_intelligent_quality":false,"transparent_params":"","is_aigc_filter":false,"aigc_current_artifact_path":""}`;
}

/** The entry text of a seed, with `id`. */
export function entryText(id: string, seed: NewEntrySeed): string {
	const unique = createHash("md5")
		.update(`${id}|${"path" in seed ? seed.path : ""}`)
		.digest("hex");
	switch (seed.entry) {
		case "video":
		case "photo":
			return videoEntry(id, unique, seed);
		case "audio":
			return audioEntry(id, unique, seed);
		case "text":
		case "subtitle":
			return textEntry(id, seed);
		case "sticker":
			return stickerEntry(id, seed);
		case "filter":
			return filterEntry(id, seed);
		case "video_effect":
			return JSON.stringify({
				id,
				...VIDEO_EFFECT_DEFAULTS,
				path: seed.path,
				name: seed.name,
				resource_id: seed.resource,
				effect_id: seed.resource,
				category_id: seed.categoryId,
				category_name: seed.categoryName,
				request_id: "",
				adjust_params: seed.params.map(({ name, default_value, value }) => ({
					name,
					default_value,
					value,
				})),
			});
	}
}

/** The entry a seed makes, as plain values (what an import of it would hold), without `id`. */
export function entryOf(seed: NewEntrySeed): Obj {
	const { id: _id, ...rest } = asObj(
		toJs(
			parseJson(entryText("00000000-0000-5000-8000-000000000000", seed)).root,
		),
	) as Obj;
	return rest;
}

/** Default text seed: a CapCut text (or caption) with CapCut's default size and white letters. */
export function textSeed(
	entry: "text" | "subtitle",
	text: string,
	o: { size?: number; color?: string; font_path?: string; group?: string } = {},
): TextSeed {
	return {
		entry,
		text,
		size: o.size ?? (entry === "subtitle" ? 6 : 15),
		color: o.color ?? "#FFFFFF",
		font_path: o.font_path ?? DEFAULT_TEXT_FONT,
		group_id:
			entry === "subtitle"
				? `fishcut_${createHash("md5")
						.update(o.group ?? text)
						.digest("hex")
						.slice(0, 12)}`
				: "",
	};
}

/** Why a new asset gets no seed: the document does not hold what CapCut's entry needs. */
export interface NoSeed {
	readonly refused: string;
}

/**
 * What only the caller knows about a new entry (the CLI's flags), handed to the one builder of its shape. Without
 * them the seed is what the screen's commands get.
 */
export interface SeedOptions {
	/**
	 * The file as the draft names it, when the caller places it itself: where it lies when CapCut reads it there, or a
	 * copy the caller makes (the CLI's recordings and speech go to CapCut's own folders). Without it, the copy in
	 * MEDIA_DIR that the commit guard makes from the asset's file (`mediaCopyRel`).
	 */
	readonly path?: string;
	/** The audio entry's CapCut type (`extract_music` when not given). */
	readonly audioType?: AudioEntryType;
	/** A text's entry type and CapCut look (`textSeed` options); the caption preset makes a caption when not given. */
	readonly text?: {
		readonly entry?: "text" | "subtitle";
		readonly size?: number;
		readonly color?: string;
		readonly font_path?: string;
		readonly group?: string;
	};
}

export function seedFromAsset(
	asset: Asset,
	options: SeedOptions = {},
): NewEntrySeed | NoSeed | undefined {
	if (asset.capcut !== undefined) return undefined;
	const p = asset.props;
	const num = (k: string) => (typeof p[k] === "number" ? p[k] : undefined);
	const no = (why: string): NoSeed => ({
		refused: `asset ${asset.id}: ${why}`,
	});
	switch (asset.kind) {
		case "video":
		case "image":
		case "audio": {
			const src = asset.source;
			if (!src && options.path === undefined)
				return no(
					`a ${asset.kind} without its file cannot become a CapCut entry`,
				);
			const named = src?.path ?? (options.path as string);
			const file = named.split("/").pop() ?? named;
			const path =
				options.path ?? draftPath(mediaCopyRel(file, src?.sha256 ?? ""));
			const name = asset.name ?? file;
			const duration = num("duration_us");
			if (asset.kind === "audio")
				return duration === undefined
					? no(
							"an audio file without its measured length cannot become a CapCut entry",
						)
					: {
							entry: "audio",
							type: options.audioType ?? "extract_music",
							path,
							name,
							duration_us: duration,
						};
			const width = num("width");
			const height = num("height");
			if (width === undefined || height === undefined)
				return no(
					`a ${asset.kind} without its measured size cannot become a CapCut entry`,
				);
			if (asset.kind === "image")
				return {
					entry: "photo",
					path,
					name,
					width,
					height,
					duration_us: PHOTO_DURATION_US,
					has_audio: false,
				};
			if (duration === undefined)
				return no(
					"a video without its measured length cannot become a CapCut entry",
				);
			return {
				entry: "video",
				path,
				name,
				width,
				height,
				duration_us: duration,
				has_audio: p.has_audio === true,
			};
		}
		case "text": {
			if (typeof p.text !== "string")
				return no("a text without its words cannot become a CapCut entry");
			const { entry: given, ...look } = options.text ?? {};
			const entry =
				given ?? (p.style_preset === SUBTITLE_PRESET_ID ? "subtitle" : "text");
			return textSeed(entry, p.text, { group: asset.id, ...look });
		}
		default:
			return no(
				`kind ${asset.kind} has no CapCut entry Fishcut can make (new video, image, audio and text are made)`,
			);
	}
}

/** Default position of a new text (CapCut units: half canvas heights, up positive): a caption sits low. */
export function textPosition(entry: "text" | "subtitle"): {
	x: number;
	y: number;
} {
	return { x: 0, y: entry === "subtitle" ? -0.73 : 0.5 };
}

/**
 * The `clip` CapCut writes for a new text or sticker 조각 at (x, y): the importer reads the core placement from it
 * (picture.ts), so a command gives the core the same values the writer will write.
 */
export function overlayClip(x: number, y: number): Obj {
	return asObj(
		toJs(
			parseJson(
				`{"scale":{"x":1.0,"y":1.0},"rotation":0.0,"rotation3d":[],"transform":{"x":${F(x)},"y":${F(y)}},"flip":{"vertical":false,"horizontal":false},"alpha":1.0}`,
			).root,
		),
	) as Obj;
}

// ---- the writer's pre-pass ----------------------------------------------------------------------------------------

/** The nodes this pass made, by output id: the writer spells each like its template (spell.ts donor hints). */
export interface NewEntries {
	/** The document with CapCut fields on every new node it could make them for (only for writing). */
	readonly doc: VideoDocument;
	/** Track and 조각 templates by id. */
	readonly nodes: ReadonlyMap<string, JsonNode>;
	/** Material and owned entry templates by id. */
	readonly entries: ReadonlyMap<string, JsonNode>;
	readonly warnings: readonly string[];
}

const TRACK_TYPE_OF_LIST: { readonly [list: string]: string } = {
	videos: "video",
	audios: "audio",
	texts: "text",
	stickers: "sticker",
	effects: "filter",
	video_effects: "effect",
};

/**
 * Gives every node the core made without CapCut fields the fields of its CapCut shape, so the writer treats it like an
 * imported node. A new track goes where CapCut puts one (a video track after the last video track, a text or sticker
 * track after the last picture track, an audio or filter track at the end). Nodes it cannot make (a video file whose
 * path in the draft is not known, a kind CapCut has no entry for) are left as they are; the writer names them.
 */
export function withNewEntries(doc: VideoDocument, info: Obj): NewEntries {
	const nodes = new Map<string, JsonNode>();
	const entries = new Map<string, JsonNode>();
	const warnings: string[] = [];
	const draftId = typeof info.id === "string" ? info.id : "";
	const outId = (id: string, purpose: "seg" | "track") =>
		CAPCUT_ID.test(id) ? id : derivedId(purpose, draftId, id);

	// assets: a seed becomes the entry; a text the screen made gets CapCut's default text
	const assets = new Map<string, Asset>();
	const seeds = new Map<string, NewEntrySeed>();
	let changed = false;
	const assetsOut = doc.assets.map((a) => {
		let seed = seedOf(a);
		if (!seed && !a.capcut && a.kind === "text")
			seed = textSeed(
				"text",
				typeof a.props.text === "string" ? a.props.text : "",
			);
		if (!seed) {
			assets.set(a.id, a);
			return a;
		}
		seeds.set(a.id, seed);
		const node = parseJson(entryText(a.id, seed)).root;
		entries.set(a.id, node);
		const { id: _id, ...rest } = asObj(toJs(node)) as Obj;
		const made: Asset = { ...a, capcut: { list: listOfSeed(seed), ...rest } };
		assets.set(a.id, made);
		changed = true;
		return made;
	});
	const listOf = (s: Segment): string | undefined => {
		const l = asObj(assets.get(s.asset_id)?.capcut)?.list;
		return typeof l === "string" ? l : undefined;
	};
	const seedFor = (s: Segment) => seeds.get(s.asset_id);
	const isNewSeg = (s: Segment) => !s.capcut && listOf(s) !== undefined;
	if (
		!changed &&
		!doc.tracks.some((t) => !t.capcut || t.segments.some(isNewSeg))
	)
		return { doc, nodes, entries, warnings };

	// tracks: a new track gets CapCut's track fields and CapCut's place in the list
	const typeOf = (t: Track): string | undefined => {
		const c = asObj(t.capcut)?.type;
		if (typeof c === "string") return c;
		if (t.type === "audio") return "audio";
		const first = t.segments[0];
		const l = first ? listOf(first) : undefined;
		return l === undefined ? undefined : TRACK_TYPE_OF_LIST[l];
	};
	let tracks: Track[] = [];
	const added: Track[] = [];
	for (const t of doc.tracks) (t.capcut ? tracks : added).push(t);
	for (const t of added) {
		const type = typeOf(t);
		if (type === undefined) {
			tracks.push(t); // the writer names what it cannot write
			continue;
		}
		const videos = tracks.filter((x) => typeOf(x) === "video");
		const flag = type === "video" && videos.length > 0 ? 2 : 0;
		const id = outId(t.id, "track");
		nodes.set(
			id,
			parseJson(
				`{"id":${J(id)},"type":${J(type)},"flag":${flag},"attribute":0,"name":"","is_default_name":true,"segments":[]}`,
			).root,
		);
		// CapCut leaves a new track unnamed (is_default_name); the core's default name is its type
		const made: Track = {
			...t,
			name: t.name === t.type ? "" : t.name,
			capcut: { type, flag, attribute: 0, name: "", is_default_name: true },
		};
		let at = tracks.length;
		if (type === "video") {
			const last = tracks.findLastIndex((x) => typeOf(x) === "video");
			at = last + 1;
		} else if (type === "text" || type === "sticker") {
			const last = tracks.findLastIndex((x) => typeOf(x) !== "audio");
			at = last + 1;
		}
		tracks = [...tracks.slice(0, at), made, ...tracks.slice(at)];
	}

	// 조각: the shape of their entry list, numbered like CapCut numbers a 조각 of that track
	// a text or sticker 조각 on a new track: the value fixed in its seed (nextTrackRenderIndex), the same for every
	// 조각 of that track (the first one's); a seed without one (a text the screen made) takes the next free value
	const fixedOf = (s: Segment): number | undefined => {
		const seed = seedFor(s);
		return seed && "track_render_index" in seed
			? seed.track_render_index
			: undefined;
	};
	const docTop = nextTrackRenderIndex(doc);
	// Stored segments of the same effect resource share its render index across appearances.
	const effectIndices = new Map<string, number>();
	let effectRenderIndex = 11000;
	for (const track of tracks) {
		if (typeOf(track) !== "effect") continue;
		for (const segment of track.segments) {
			const index = asInt(segment.capcut?.render_index);
			const resource = assets.get(segment.asset_id)?.capcut?.resource_id;
			if (index === undefined || typeof resource !== "string") continue;
			effectRenderIndex = Math.max(effectRenderIndex, index);
			effectIndices.set(resource, index);
		}
	}
	const out: Track[] = tracks.map((t, ti) => {
		if (!t.segments.some(isNewSeg)) return t;
		const type = typeOf(t);
		const videoRank = tracks
			.slice(0, ti)
			.filter((x) => typeOf(x) === "video").length;
		const filterRank = tracks
			.slice(0, ti)
			.filter((x) => typeOf(x) === "filter").length;
		const attribute = asInt(asObj(t.capcut)?.attribute) ?? 0;
		const newTop = (track: Track): number | undefined => {
			const fixed = track.segments
				.map(fixedOf)
				.filter((x): x is number => x !== undefined);
			return fixed.length > 0 ? Math.min(...fixed) : undefined;
		};
		const ownTop = Math.max(
			-1,
			...t.segments.map(
				(s) => asInt(asObj(s.capcut)?.track_render_index) ?? -1,
			),
		);
		return {
			...t,
			segments: t.segments.map((s) => {
				if (!isNewSeg(s)) return s;
				const list = listOf(s) as string;
				const sid = outId(s.id, "seg");
				const ref = (role: string) => derivedId(`new-${role}`, sid);
				const seed = seedFor(s);
				const place = {
					id: sid,
					materialId: s.asset_id,
					sourceStart: s.source?.in_us ?? 0,
					sourceDuration: s.source
						? s.source.out_us - s.source.in_us
						: s.duration_us,
					// a photo has no source range to be played faster
					speed:
						s.source && s.duration_us > 0 && seed?.entry !== "photo"
							? (s.source.out_us - s.source.in_us) / s.duration_us
							: 1,
					start: s.at_us,
					duration: s.duration_us,
					trackAttribute: attribute,
				};
				let owned: (readonly [string, string])[] = [];
				let text: string | undefined;
				if (list === "videos" && type === "video") {
					const freeze = seed?.entry === "photo" && seed.freeze !== undefined;
					owned = pictureOwned(ref, freeze, place.speed);
					text = mediaSegment(
						{
							...place,
							refs: owned.map(([, e]) => idOfText(e)),
							renderIndex: videoRank,
							trackRenderIndex: videoRank,
						},
						false,
					);
				} else if (list === "audios" && type === "audio") {
					owned = audioOwned(ref, place.speed);
					text = mediaSegment(
						{
							...place,
							refs: owned.map(([, e]) => idOfText(e)),
							renderIndex: 0,
							trackRenderIndex: ti,
						},
						true,
					);
				} else if (
					(list === "texts" && type === "text") ||
					(list === "stickers" && type === "sticker")
				) {
					owned = [
						list === "texts"
							? ["material_animations", ANIMATION(ref("animation"))]
							: ["video_trackings", TRACKING(ref("tracking"))],
					];
					text = overlaySegment(
						{
							...place,
							refs: owned.map(([, e]) => idOfText(e)),
							renderIndex: 14000,
							trackRenderIndex:
								t.capcut && ownTop >= 0 ? ownTop : (newTop(t) ?? docTop),
						},
						0,
						0,
					);
				} else if (list === "effects" && type === "filter") {
					text = filterSegment({
						...place,
						refs: [],
						renderIndex: 10001 + filterRank,
						trackRenderIndex: ti,
					});
				} else if (seed?.entry === "video_effect" && type === "effect") {
					const index = effectIndices.get(seed.resource) ?? ++effectRenderIndex;
					effectIndices.set(seed.resource, index);
					text = filterSegment(
						{
							...place,
							refs: [],
							renderIndex: index,
							trackRenderIndex: ownTop >= 0 ? ownTop : ti,
						},
						true,
					);
				}
				if (text === undefined) return s; // a 조각 on a track of another kind: the writer names it
				const node = parseJson(text).root;
				nodes.set(sid, node);
				const ownedEntries: Json[] = owned.map(([l, e]) => {
					const n = parseJson(e).root;
					entries.set(idOfText(e), n);
					return { list: l, value: toJs(n) as Json };
				});
				const {
					id: _id,
					material_id: _m,
					extra_material_refs: _r,
					...fields
				} = asObj(toJs(node)) as Obj;
				return { ...s, capcut: { ...fields, owned_entries: ownedEntries } };
			}),
		};
	});
	return {
		doc: { ...doc, assets: assetsOut, tracks: out },
		nodes,
		entries,
		warnings,
	};
}

function idOfText(entry: string): string {
	return (asObj(toJs(parseJson(entry).root)) as Obj).id as string;
}

// ---- what the core holds for a new entry ----------------------------------------------------------------------------

export interface NewEntryProps {
	/** Core asset props the import of the entry would hold (the CapCut-owned ones). */
	readonly asset: Props;
	/** Core 조각 props the import of a 조각 of it would hold (placement, colour lookup). */
	readonly segment: Props;
}

/**
 * The core values of a new entry, read from its CapCut shape with the importer's own mapping (picture.ts, text.ts,
 * look.ts). A command that sends these with the seed makes a document whose writer output is exactly the shape: the
 * core and the draft agree from the first write on. `at` is the position of a text or sticker (CapCut units). `fonts`
 * is the font finder the writer is given (`capcut write` reads the font file's family, weight and line height); a text
 * read without it holds the core's default font, which that writer then sees as a font change it cannot write.
 */
export function newEntryProps(
	seed: NewEntrySeed,
	canvas: { readonly width: number; readonly height: number },
	at: { readonly x: number; readonly y: number } = { x: 0, y: 0 },
	image?: { readonly width: number; readonly height: number },
	fonts?: FontLookup,
): NewEntryProps {
	const entry = entryOf(seed);
	const place = (clip: unknown, width: number, height: number): Props => {
		const r = pictureProps({
			clip,
			crop: entry.crop,
			fill: undefined,
			width,
			height,
			canvasWidth: canvas.width,
			canvasHeight: canvas.height,
		});
		return "refused" in r ? {} : r.props;
	};
	switch (seed.entry) {
		case "video":
		case "photo":
			return {
				asset: {
					width: seed.width,
					height: seed.height,
					...(seed.entry === "video"
						? { duration_us: seed.duration_us, has_audio: seed.has_audio }
						: {}),
				},
				segment: {
					...place(undefined, seed.width, seed.height),
					...(seed.entry === "video" ? { fade_curve: "sine" } : {}),
				},
			};
		case "audio":
			return {
				asset: { duration_us: seed.duration_us },
				segment: { fade_curve: "sine" },
			};
		case "text":
		case "subtitle": {
			const read = readText(entry, {
				canvasWidth: canvas.width,
				font: fonts?.(entry),
			});
			return {
				asset: {
					...("refused" in read ? { text: seed.text } : read.props),
					...fontFileProps(entry),
				},
				segment: place(overlayClip(at.x, at.y), 1, 1),
			};
		}
		case "sticker":
			return {
				asset: image ? { width: image.width, height: image.height } : {},
				segment: place(
					overlayClip(at.x, at.y),
					image?.width ?? 1,
					image?.height ?? 1,
				),
			};
		case "filter":
			return {
				asset: {},
				segment: lookProps({ effects: [entry], mask: undefined }).props,
			};
		case "video_effect":
			return { asset: {}, segment: {} };
	}
}
