// Plainly fake CapCut draft folders for tests and the AC-1 proof (goal capcut-render row 5). Nothing here comes from a
// real draft: every id, path, name and value is made up. They carry what the codec must keep: float spellings (`1.0`),
// `-0`, a field CapCut may add later, shared and unreferenced materials, segment-owned entries, a sticker, text with
// styled `content`, music, a compound 조각 with its inner draft and subdraft files, and a fishcut namespace-free
// layout (compact JSON, like CapCut writes it).
//
//   bun packages/core/capcut/synthetic-drafts.ts <out dir>   writes fixtures/<name>/ for each draft
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Marker for a float that prints with `.0` (JSON.stringify would print `1`), and for a raw number spelling. */
export const F = (n: number) => ({
	__raw: Number.isInteger(n) ? `${n}.0` : String(n),
});
export const RAW = (s: string) => ({ __raw: s });

function print(v: unknown): string {
	const text = JSON.stringify(v, (_k, x) =>
		typeof x === "object" &&
		x !== null &&
		"__raw" in x &&
		Object.keys(x).length === 1
			? `@@${(x as { __raw: string }).__raw}@@`
			: x,
	);
	return text.replace(/"@@([^"@]+)@@"/g, "$1");
}

export const SYNTHETIC_MEDIA = "/synthetic-media";

function id(prefix: string, n: number): string {
	const hex = n.toString(16).toUpperCase().padStart(12, "0");
	return `${prefix}-0000-4000-8000-${hex}`;
}

const ids = {
	draft: id("5EED0001", 1),
	timeline: id("5EED0002", 1),
	project: id("5EED0003", 1),
};

function segment(
	n: number,
	material: string,
	extras: string[],
	start: number,
	duration: number,
	source: { start: number; duration: number } | null,
	over: Record<string, unknown> = {},
) {
	return {
		id: id("5EED0010", n),
		source_timerange: source,
		target_timerange: { start, duration },
		render_timerange: { start: 0, duration: 0 },
		desc: "",
		state: 0,
		speed: F(1),
		is_loop: false,
		reverse: false,
		volume: F(1),
		last_nonzero_volume: F(1),
		clip: {
			scale: { x: F(1), y: F(1) },
			rotation: F(0),
			transform: { x: F(0), y: RAW("-0.0") },
			flip: { vertical: false, horizontal: false },
			alpha: F(1),
		},
		material_id: material,
		extra_material_refs: extras,
		render_index: n,
		keyframe_refs: [],
		visible: true,
		group_id: "",
		hdr_settings: null,
		common_keyframes: [],
		fake_future_segment_field: {
			nested: [1, F(2), RAW("-0"), "é", null, true],
		},
		...over,
	};
}

const styled = (text: string) =>
	JSON.stringify({
		styles: [
			{
				fill: { content: { solid: { color: [1, 1, 1] } } },
				range: [0, [...text].length],
				size: 6,
			},
		],
		text,
	});

/** The draft_info.json body of the "basic" draft. */
function basicInfo(): unknown {
	const video = (
		n: number,
		path: string,
		w: number,
		h: number,
		dur: number,
	) => ({
		id: id("5EED0020", n),
		type: "video",
		duration: dur,
		path,
		has_audio: true,
		width: w,
		height: h,
		material_name: `fake-clip-${n}.mp4`,
		crop: {
			lower_left_x: F(0),
			lower_left_y: F(1),
			upper_right_x: F(1),
			upper_right_y: F(0),
		},
		check_flag: 62978047,
	});
	const speed = (n: number) => ({
		id: id("5EED0030", n),
		type: "speed",
		mode: 0,
		speed: F(1),
		curve_speed: null,
	});
	const canvas = (n: number) => ({
		id: id("5EED0040", n),
		type: "canvas_color",
		blur: F(0),
		color: "",
	});
	return {
		id: ids.timeline,
		version: 360000,
		new_version: "193.0.0",
		name: "",
		duration: 9000000,
		create_time: 0,
		update_time: 0,
		fps: F(30),
		is_drop_frame_timecode: false,
		config: { maintrack_adsorb: true, subtitle_sync: true, video_mute: false },
		canvas_config: {
			ratio: "original",
			width: 1920,
			height: 1080,
			background: null,
		},
		tracks: [
			{
				id: id("5EED0050", 1),
				type: "video",
				flag: 0,
				attribute: 0,
				name: "",
				is_default_name: true,
				segments: [
					segment(
						1,
						id("5EED0020", 1),
						[id("5EED0030", 1), id("5EED0040", 1), id("5EED0090", 1)],
						0,
						3000000,
						{ start: 1000000, duration: 3000000 },
						{
							keyframe_refs: [id("5EED0080", 1)],
							common_keyframes: [
								{
									id: id("5EED0080", 2),
									material_id: "",
									property_type: "KFTypePositionX",
									keyframe_list: [
										{
											id: id("5EED0080", 3),
											curveType: "Line",
											time_offset: 0,
											left_control: { x: F(0), y: F(0) },
											values: [F(-2.04)],
											graphID: "",
										},
										{
											id: id("5EED0080", 4),
											curveType: "Line",
											time_offset: 1500000,
											left_control: { x: F(0), y: F(0) },
											values: [F(1.5)],
											graphID: "",
										},
									],
								},
							],
						},
					),
					segment(
						2,
						id("5EED0020", 2),
						[id("5EED0030", 2), id("5EED0040", 2), id("5EED0060", 1)],
						3000000,
						2000000,
						{ start: 0, duration: 2000000 },
						{
							volume: F(0.5),
						},
					),
				],
			},
			{
				id: id("5EED0050", 2),
				type: "text",
				flag: 1,
				attribute: 0,
				name: "자막",
				is_default_name: false,
				segments: [
					segment(
						3,
						id("5EED0020", 3),
						[id("5EED0060", 2)],
						500000,
						2000000,
						null,
					),
				],
			},
			{
				id: id("5EED0050", 3),
				type: "sticker",
				flag: 0,
				attribute: 0,
				name: "",
				is_default_name: true,
				segments: [segment(4, id("5EED0020", 4), [], 1000000, 1500000, null)],
			},
			{
				id: id("5EED0050", 4),
				type: "audio",
				flag: 0,
				attribute: 0,
				name: "",
				is_default_name: true,
				segments: [
					segment(
						5,
						id("5EED0020", 5),
						[id("5EED0030", 3), id("5EED0061", 1), id("5EED0062", 1)],
						0,
						5000000,
						{ start: 0, duration: 5000000 },
						{ clip: null, volume: F(0.5011872336272722) },
					),
				],
			},
			{
				id: id("5EED0050", 5),
				type: "filter",
				flag: 0,
				attribute: 0,
				name: "",
				is_default_name: true,
				segments: [
					segment(6, id("5EED0070", 1), [], 0, 4000000, null, { clip: null }),
				],
			},
		],
		materials: {
			videos: [
				video(1, `${SYNTHETIC_MEDIA}/fake-clip-1.mp4`, 1080, 1920, 8000000),
				video(2, `${SYNTHETIC_MEDIA}/fake-clip-2.mp4`, 1920, 1080, 6000000),
			],
			audios: [
				{
					id: id("5EED0020", 5),
					type: "music",
					name: "fake-music",
					duration: 9000000,
					path: `${SYNTHETIC_MEDIA}/fake-music.mp3`,
					check_flag: 1,
				},
			],
			texts: [
				{
					id: id("5EED0020", 3),
					type: "subtitle",
					content: styled("가짜 자막"),
					base_content: "",
					words: { end_time: [], start_time: [], text: [] },
					font_size: F(6),
					text_color: "#FFFFFF",
				},
			],
			stickers: [
				{
					id: id("5EED0020", 4),
					type: "sticker",
					resource_id: "fake-resource-0001",
					path: "/fake-home/CapCut/Cache/fake-sticker",
				},
			],
			effects: [
				{
					id: id("5EED0070", 1),
					type: "filter",
					name: "fake filter",
					// a strength under 1 and a path outside User Data: the reader finds no table, and a write that moves the
					// strength to 1 (a lost value) shows as a change in the round trip
					value: 0.8,
					path: "/fake-home/CapCut/Cache/fake-filter",
				},
				{
					id: id("5EED0070", 2),
					type: "figure",
					name: "unreferenced fake effect",
				},
			],
			speeds: [speed(1), speed(2), speed(3)],
			canvases: [canvas(1), canvas(2)],
			material_animations: [
				{
					id: id("5EED0090", 1),
					type: "sticker_animation",
					animations: [
						{
							id: id("5EED0090", 2),
							name: "fake in",
							resource_id: "fake-resource-id",
							start: 0,
							duration: 500000,
						},
					],
				},
			],
			beats: [],
			// one entry two 조각 point at (shared) and one nobody points at
			common_mask: [
				{ id: id("5EED0060", 1), type: "mask", name: "shared fake mask" },
			],
			loudnesses: [
				{ id: id("5EED0060", 2), type: "loudness", integrated: F(-14) },
				// the music 조각's own 음량 맞춤: off, with the target CapCut keeps and a measured loudness
				{
					id: id("5EED0062", 1),
					enable: false,
					time_range: null,
					file_id: "fake-file-id",
					target_loudness: F(-23),
					loudness_param: { avg_loudness: F(-20.5), peak: F(-3) },
				},
			],
			audio_fades: [
				{
					id: id("5EED0061", 1),
					type: "audio_fade",
					fade_type: 0,
					fade_in_duration: 1000000,
					fade_out_duration: 0,
				},
			],
		},
		keyframes: {
			videos: [
				{
					id: id("5EED0080", 1),
					keyframe_list: [],
					fake_note: "draft-level keyframe entry",
				},
			],
			audios: [],
			texts: [],
			stickers: [],
			filters: [],
			adjusts: [],
			handwrites: [],
			effects: [],
		},
		keyframe_graph_list: [],
		platform: { os: "mac", app_version: "0.0.0-fake", app_source: "cc" },
		last_modified_platform: {
			os: "mac",
			app_version: "9.8.0",
			app_source: "cc",
		},
		relationships: [],
		fake_future_draft_field: { deep: { deeper: [{ k: "v" }] } },
	};
}

/**
 * The shared mask is pointed at by two 조각 (the second video 조각 and ...): make it truly shared by adding it to the
 * text 조각 too, so the draft has one shared entry besides the unreferenced effect.
 */
function basicInfoShared(): unknown {
	const info = basicInfo() as {
		tracks: { segments: { extra_material_refs: string[] }[] }[];
	};
	info.tracks[1]?.segments[0]?.extra_material_refs.push(id("5EED0060", 1));
	return info;
}

/**
 * A compound 조각 in the shape of the compound samples (docs/capcut/field-map.md "복합 조각"; the values are made up):
 * the outer main-track 조각 points at a `videos` entry with an empty path and `extra_type_option: 2`, its first
 * `extra_material_refs` entry is the `drafts` entry (`type: combination`) whose `draft` is the whole inner draft, and
 * `subdraft/<inner id>/` holds the side files. The inner draft has two video 조각, one text 조각 and one music 조각 with
 * a fade in and out; the outer 조각 plays inner 0.5 s .. 3.5 s at speed 2, at half size, moved right.
 */
export const COMPOUND_IDS = {
	outer: id("5EED0010", 0x101),
	picture: id("5EED0020", 0x101),
	entry: id("5EED00C0", 0x101),
	inner: id("5EED00C3", 0x101),
	innerA: id("5EED0010", 0x201),
	innerB: id("5EED0010", 0x202),
	innerText: id("5EED0010", 0x203),
	innerSound: id("5EED0010", 0x204),
} as const;

function compoundInnerInfo(): Record<string, unknown> {
	const base = basicInfo() as Record<string, unknown>;
	const video = (n: number, file: string) => ({
		id: id("5EED0020", 0x200 + n),
		type: "video",
		duration: 6000000,
		path: `${SYNTHETIC_MEDIA}/${file}`,
		has_audio: true,
		width: 640,
		height: 360,
		material_name: file,
		crop: {
			lower_left_x: F(0),
			lower_left_y: F(1),
			upper_right_x: F(1),
			upper_right_y: F(0),
		},
		extra_type_option: 0,
	});
	const speed = (n: number) => ({
		id: id("5EED0030", 0x200 + n),
		type: "speed",
		mode: 0,
		speed: F(1),
		curve_speed: null,
	});
	const seg = (
		sid: string,
		n: number,
		material: string,
		start: number,
		duration: number,
		source: { start: number; duration: number } | null,
		extras: string[],
	) => ({ ...segment(n, material, extras, start, duration, source), id: sid });
	return {
		...base,
		id: COMPOUND_IDS.inner,
		duration: 4000000,
		canvas_config: {
			ratio: "original",
			width: 640,
			height: 360,
			background: null,
		},
		tracks: [
			{
				id: id("5EED0050", 0x201),
				type: "video",
				flag: 0,
				attribute: 0,
				name: "",
				is_default_name: true,
				segments: [
					seg(
						COMPOUND_IDS.innerA,
						0x201,
						id("5EED0020", 0x201),
						0,
						2000000,
						{ start: 0, duration: 2000000 },
						[id("5EED0030", 0x201)],
					),
					seg(
						COMPOUND_IDS.innerB,
						0x202,
						id("5EED0020", 0x202),
						2000000,
						2000000,
						{ start: 1000000, duration: 2000000 },
						[id("5EED0030", 0x202)],
					),
				],
			},
			{
				id: id("5EED0050", 0x202),
				type: "text",
				flag: 1,
				attribute: 0,
				name: "",
				is_default_name: true,
				segments: [
					seg(
						COMPOUND_IDS.innerText,
						0x203,
						id("5EED0020", 0x203),
						1000000,
						2000000,
						null,
						[],
					),
				],
			},
			{
				id: id("5EED0050", 0x203),
				type: "audio",
				flag: 0,
				attribute: 0,
				name: "",
				is_default_name: true,
				segments: [
					{
						...seg(
							COMPOUND_IDS.innerSound,
							0x204,
							id("5EED0020", 0x204),
							0,
							4000000,
							{ start: 0, duration: 4000000 },
							[id("5EED0030", 0x203), id("5EED0061", 0x201)],
						),
						clip: null,
					},
				],
			},
		],
		materials: {
			videos: [video(1, "fake-inner-1.mp4"), video(2, "fake-inner-2.mp4")],
			texts: [
				{
					id: id("5EED0020", 0x203),
					type: "text",
					content: styled("가짜 안쪽 글자"),
					base_content: "",
					words: { end_time: [], start_time: [], text: [] },
					font_size: F(6),
					text_color: "#FFFFFF",
				},
			],
			audios: [
				{
					id: id("5EED0020", 0x204),
					type: "music",
					name: "fake-inner-music",
					duration: 6000000,
					path: `${SYNTHETIC_MEDIA}/fake-inner-music.mp3`,
					check_flag: 1,
				},
			],
			audio_fades: [
				{
					id: id("5EED0061", 0x201),
					type: "audio_fade",
					fade_type: 0,
					fade_in_duration: 1000000,
					fade_out_duration: 500000,
				},
			],
			speeds: [speed(1), speed(2), speed(3)],
			drafts: [],
		},
		keyframes: {
			videos: [],
			audios: [],
			texts: [],
			stickers: [],
			filters: [],
			adjusts: [],
			handwrites: [],
			effects: [],
		},
		platform: { os: "mac", app_version: "0.0.0-fake", app_source: "cc" },
		last_modified_platform: { os: "mac", app_version: "", app_source: "" },
	};
}

/** The drafts entry of the compound 조각: the inner draft and where its side files are. */
function compoundEntry(base: string): Record<string, unknown> {
	return {
		id: COMPOUND_IDS.entry,
		type: "combination",
		name: "",
		category_id: "",
		category_name: "",
		formula_id: "",
		combination_id: id("5EED00C4", 0x101),
		combination_type: "none",
		aimusic_mv_template_info: null,
		precompile_combination: false,
		draft: compoundInnerInfo(),
		draft_file_path: `${base}/draft_content.json`,
		draft_cover_path: `${base}/draft_cover.jpg`,
		draft_config_path: `${base}/sub_draft_config.json`,
	};
}

/** The outer draft: one main-track compound 조각 (inner 0.5 s .. 3.5 s at speed 2, half size, moved right). */
function compoundInfo(entryBase: string, canvas = { w: 640, h: 360 }): unknown {
	const base = basicInfo() as Record<string, unknown>;
	const picture = {
		id: COMPOUND_IDS.picture,
		type: "video",
		duration: 4000000,
		path: "",
		has_audio: true,
		width: 640,
		height: 360,
		material_name: "fake-compound",
		crop: {
			lower_left_x: F(0),
			lower_left_y: F(1),
			upper_right_x: F(1),
			upper_right_y: F(0),
		},
		extra_type_option: 2,
	};
	return {
		...base,
		duration: 1500000,
		canvas_config: {
			ratio: "original",
			width: canvas.w,
			height: canvas.h,
			background: null,
		},
		tracks: [
			{
				id: id("5EED0050", 0x101),
				type: "video",
				flag: 0,
				attribute: 0,
				name: "",
				is_default_name: true,
				segments: [
					{
						...segment(
							0x101,
							COMPOUND_IDS.picture,
							[
								COMPOUND_IDS.entry,
								id("5EED0030", 0x101),
								id("5EED0040", 0x101),
							],
							0,
							1500000,
							{ start: 500000, duration: 3000000 },
							{
								speed: F(2),
								clip: {
									scale: { x: F(0.5), y: F(0.5) },
									rotation: F(0),
									transform: { x: F(0.5), y: F(0) },
									flip: { vertical: false, horizontal: false },
									alpha: F(1),
								},
							},
						),
						id: COMPOUND_IDS.outer,
					},
				],
			},
		],
		materials: {
			videos: [picture],
			drafts: [compoundEntry(entryBase)],
			speeds: [
				{
					id: id("5EED0030", 0x101),
					type: "speed",
					mode: 0,
					speed: F(2),
					curve_speed: null,
				},
			],
			canvases: [
				{
					id: id("5EED0040", 0x101),
					type: "canvas_color",
					blur: F(0),
					color: "",
				},
			],
		},
		keyframes: {
			videos: [],
			audios: [],
			texts: [],
			stickers: [],
			filters: [],
			adjusts: [],
			handwrites: [],
			effects: [],
		},
	};
}

/** `subdraft/<inner id>/`: CapCut's wrapper draft of the compound (canvas 0 x 0, the one 조각) and its config. */
function compoundSubdraft(): Record<string, string> {
	const dir = `subdraft/${COMPOUND_IDS.inner}`;
	const wrapper = compoundInfo(
		`##_subdraft_placeholder_${id("5EED00C5", 0x101)}_##`,
		{ w: 0, h: 0 },
	) as Record<string, unknown>;
	return {
		[`${dir}/draft_content.json`]: print({
			...wrapper,
			id: id("5EED00C6", 0x101),
		}),
		[`${dir}/sub_draft_config.json`]: print({
			cover_height: 360,
			cover_path: "",
			cover_width: 640,
			create_time: 1,
			draft_json_file: "draft_content.json",
			id: COMPOUND_IDS.inner,
			import_time_ms: 1,
			is_from_multi_timeline: false,
			is_from_sub_draft: true,
			name: "fake-compound",
			project_id: ids.project,
			rough_cut_duration: 0,
			rough_cut_start: 0,
			source: "fake",
			type: "video",
		}),
	};
}

function folder(
	name: string,
	info: unknown,
	files: Record<string, string>,
): Record<string, string> {
	const body = print(info);
	const tl = `Timelines/${ids.timeline}`;
	return {
		[`${name}/draft_info.json`]: body,
		[`${name}/${tl}/draft_info.json`]: body,
		[`${name}/Timelines/project.json`]: print({
			config: { color_space: -1, use_float_render: false },
			create_time: 1,
			id: ids.project,
			main_timeline_id: ids.timeline,
			timelines: [
				{
					create_time: 1,
					id: ids.timeline,
					is_marked_delete: false,
					name: "timeline 01",
					update_time: 1,
				},
			],
			update_time: 1,
			version: 0,
		}),
		[`${name}/draft_meta_info.json`]: print({
			draft_fold_path: `/fake-home/CapCut/Drafts/${name}`,
			draft_id: ids.draft,
			draft_name: name,
			draft_root_path: "/fake-home/CapCut/Drafts",
			tm_draft_modified: 2,
			tm_duration: 9000000,
		}),
		[`${name}/draft_virtual_store.json`]: print({
			draft_materials: [{ type: 0, value: [] }],
			draft_virtual_store: [{ type: 1, value: [] }],
		}),
		[`${name}/key_value.json`]: print({ fake_key: { filter_category: "" } }),
		[`${name}/timeline_layout.json`]: print({
			dockItems: [{ dockIndex: 0, ratio: F(1), timelineIds: [ids.timeline] }],
			layoutOrientation: 1,
		}),
		[`${name}/draft_settings`]: "[General]\nfake=1\n",
		...Object.fromEntries(
			Object.entries(files).map(([k, v]) => [`${name}/${k}`, v]),
		),
	};
}

/** Every synthetic draft: folder-relative file path -> text. */
export function syntheticDrafts(): Record<string, string> {
	return {
		...folder("synthetic-basic", basicInfoShared(), {}),
		...folder(
			"synthetic-compound",
			compoundInfo(
				`##_draftpath_placeholder_${ids.draft}_##/subdraft/${COMPOUND_IDS.inner}`,
			),
			compoundSubdraft(),
		),
		// a draft with nothing on the timeline and a newer-looking pretty-printed side file
		...folder(
			"synthetic-empty",
			{
				...(basicInfo() as object),
				tracks: [],
				materials: { videos: [], audios: [], texts: [] },
				duration: 0,
			},
			{
				"draft_biz_config.json": '{\n    "fake": {\n        "a": 1\n    }\n}\n',
			},
		),
	};
}

/** One sound 조각 of `syntheticSoundDraft`. */
export interface SyntheticSound {
	/** The sound file (an absolute path on this machine). */
	readonly file: string;
	/** 0 is the first audio track; a larger number is another audio track. */
	readonly track: number;
	readonly at_us: number;
	/** Length on the timeline. */
	readonly duration_us: number;
	/** Where the 조각 starts in the file. */
	readonly in_us?: number;
	/** Source length over timeline length (default 1). */
	readonly speed?: number;
	/** Linear volume (default 1). */
	readonly volume?: number;
}

/** A sticker 조각 of `syntheticSoundDraft`: picture only, whatever its path is (a folder, as CapCut's animated stickers are). */
export interface SyntheticSticker {
	readonly path: string;
	readonly at_us: number;
	readonly duration_us: number;
}

/**
 * A draft folder (folder-relative file path -> text) whose only 조각 are the sound 조각 given: the files are real, the
 * rest is as fake as every draft here. For tests that read what the draft sounds like (`capcut loudness`).
 */
export function syntheticSoundDraft(
	name: string,
	sounds: readonly SyntheticSound[],
	extras: { readonly stickers?: readonly SyntheticSticker[] } = {},
): Record<string, string> {
	const files = [...new Set(sounds.map((s) => s.file))];
	const stickers = extras.stickers ?? [];
	const tracks = Math.max(0, ...sounds.map((s) => s.track + 1));
	const end = Math.max(
		0,
		...sounds.map((s) => s.at_us + s.duration_us),
		...stickers.map((k) => k.at_us + k.duration_us),
	);
	const stickerTracks =
		stickers.length === 0
			? []
			: [
					{
						id: id("5EED0050", 200),
						type: "sticker",
						flag: 0,
						attribute: 0,
						name: "",
						is_default_name: true,
						segments: stickers.map((k, n) =>
							segment(
								200 + n,
								id("5EED0020", 200 + n),
								[],
								k.at_us,
								k.duration_us,
								null,
							),
						),
					},
				];
	const info = {
		...(basicInfo() as object),
		duration: end,
		tracks: [
			...Array.from({ length: tracks }, (_, t) => ({
				id: id("5EED0050", 100 + t),
				type: "audio",
				flag: 0,
				attribute: 0,
				name: "",
				is_default_name: true,
				segments: sounds
					.map((s, n) => ({ s, n }))
					.filter(({ s }) => s.track === t)
					.map(({ s, n }) => {
						const speed = s.speed ?? 1;
						return segment(
							100 + n,
							id("5EED0020", 100 + files.indexOf(s.file)),
							[id("5EED0030", 100 + n)],
							s.at_us,
							s.duration_us,
							{
								start: s.in_us ?? 0,
								duration: Math.round(s.duration_us * speed),
							},
							{ clip: null, volume: F(s.volume ?? 1), speed: F(speed) },
						);
					}),
			})),
			...stickerTracks,
		],
		materials: {
			videos: [],
			texts: [],
			stickers: stickers.map((k, n) => ({
				id: id("5EED0020", 200 + n),
				type: "sticker",
				resource_id: "fake-resource",
				path: k.path,
			})),
			speeds: sounds.map((s, n) => ({
				id: id("5EED0030", 100 + n),
				type: "speed",
				mode: 0,
				speed: F(s.speed ?? 1),
				curve_speed: null,
			})),
			audios: files.map((file, i) => ({
				id: id("5EED0020", 100 + i),
				type: "music",
				name: `sound-${i}`,
				duration: 60_000_000,
				path: file,
				check_flag: 1,
			})),
		},
	};
	return folder(name, info, {});
}

/**
 * What CapCut 9.9.0 (`new_version` 195.0.0) writes that the other synthetic drafts do not have (#1881), all plainly
 * fake: the entry it saves for every sticker (the 13 keys in the order it saves them, enabled, no trackers), and a
 * field of a later CapCut the codec has to carry.
 */
export const SAVED_BY_990 = {
	trackingId: "5EED00F0-0000-4000-8000-000000000001",
	tracking:
		'{"id":"5EED00F0-0000-4000-8000-000000000001","type":"video_tracking","result_path":"","map_path":"","config":{"width":0.1,"height":0.1,"center_x":0.0,"center_y":0.0,"rotation":0.0},"version":"v3","tracker_type":1,"enable_scale":false,"enable_relative_distance":false,"tracking_time_range":0,"trackers":[],"enable_video_tracking":true,"track_covert_keyframe":false}',
	unknown: '"x_later_capcut":{"keep":[1,2.0,-0],"deeper":{"k":"v"}}',
} as const;

/**
 * The text of a synthetic `draft_info.json` (compact, as `syntheticDrafts` writes it) as 9.9.0 would have saved it:
 * `new_version` 195.0.0, the later CapCut's field, and the sticker 조각 `stickerId` pointing at the 9.9.0 entry.
 */
export function savedBy990(info: string, stickerId: string): string {
	const swap = (text: string, from: string, to: string) => {
		if (!text.includes(from)) throw new Error(`no ${from} in the draft`);
		return text.replace(from, to);
	};
	let text = swap(info, '"new_version":"193.0.0"', '"new_version":"195.0.0"');
	text = swap(
		text,
		'"version":360000,',
		`"version":360000,${SAVED_BY_990.unknown},`,
	);
	text = swap(
		text,
		'"materials":{',
		`"materials":{"video_trackings":[${SAVED_BY_990.tracking}],`,
	);
	const at = text.indexOf(`"id":"${stickerId}"`);
	const none = '"extra_material_refs":[]';
	const refs = at < 0 ? -1 : text.indexOf(none, at);
	if (refs < 0) throw new Error(`no sticker ${stickerId} without refs`);
	return `${text.slice(0, refs)}"extra_material_refs":["${SAVED_BY_990.trackingId}"]${text.slice(refs + none.length)}`;
}

export function writeSyntheticDrafts(outDir: string): void {
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(outDir, rel);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text, "utf8");
	}
}

if (import.meta.main) {
	const out = process.argv[2];
	if (!out) throw new Error("usage: bun synthetic-drafts.ts <out dir>");
	writeSyntheticDrafts(out);
}
