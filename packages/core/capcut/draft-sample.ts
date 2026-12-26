// A small synthetic CapCut draft_info.json body for tests outside this folder. The CapCut JSON keys (`materials` and
// its lists) stay here, where the glossary allows them (docs/glossary.md, the `materials` row, path packages/core/capcut/**).
// Not CapCut data: every value is made up.
export function sampleDraftInfo(
	missingVideoPath: string,
	cachedEffectPath: string,
): unknown {
	return {
		materials: {
			videos: [{ id: "v1", type: "video", path: missingVideoPath }],
			speeds: [{ id: "s1", type: "speed", mode: 0, speed: 1 }],
			effects: [{ id: "e1", type: "figure", path: cachedEffectPath }],
			future_kind: [{ id: "f1" }],
		},
		tracks: [],
	};
}

type Entry = { [key: string]: unknown };
interface SampleInfo {
	tracks: {
		segments: { id: string; extra_material_refs: string[] }[];
	}[];
	materials: { [list: string]: Entry[] };
}

/** ids of the look entries `withLookEntries` adds. */
export const LOOK_IDS = {
	brightness: "5EEDAA00-0000-4000-8000-000000000002",
	mask: "5EEDAA00-0000-4000-8000-000000000001",
} as const;

/**
 * A parsed draft_info.json with a brightness entry (value 0.3) and a rectangle mask entry owned by one 조각 (all values
 * made up). Tests of the colour adjustment and mask mapping use it so the CapCut list names stay in this folder.
 */
export function withLookEntries(info: unknown, segmentId: string): unknown {
	const j = structuredClone(info) as SampleInfo;
	for (const t of j.tracks)
		for (const s of t.segments)
			if (s.id === segmentId)
				s.extra_material_refs.push(LOOK_IDS.brightness, LOOK_IDS.mask);
	j.materials.effects = [
		...(j.materials.effects ?? []),
		{
			id: LOOK_IDS.brightness,
			type: "brightness",
			value: 0.3,
			effect_id: "fake",
		},
	];
	j.materials.common_mask = [
		{
			id: LOOK_IDS.mask,
			type: "mask",
			resource_type: "rectangle",
			config: {
				width: 0.5,
				height: 0.28,
				centerX: 0,
				centerY: 0,
				rotation: 0,
				feather: 0,
				roundCorner: 0,
				invert: false,
			},
		},
	];
	return j;
}

/** The effect entries, the mask entries and the entry ids one 조각 names, of a parsed draft_info.json. */
export function lookOf(
	info: unknown,
	segmentId: string,
): { effects: Entry[]; masks: Entry[]; refs: string[] } {
	const j = info as SampleInfo;
	return {
		effects: j.materials.effects ?? [],
		masks: j.materials.common_mask ?? [],
		refs:
			j.tracks.flatMap((t) => t.segments).find((s) => s.id === segmentId)
				?.extra_material_refs ?? [],
	};
}

/** id of the colour lookup entry `withLookupEntry` adds. */
export const LOOKUP_ID = "5EEDAA00-0000-4000-8000-000000000009";

/**
 * A parsed draft_info.json with a made-up `lut` or `filter` entry owned by one 조각, its path under a made-up
 * "User Data" folder (nothing from CapCut's real files).
 */
export function withLookupEntry(
	info: unknown,
	segmentId: string,
	type: "lut" | "filter",
	value: number,
): unknown {
	const j = structuredClone(info) as SampleInfo;
	for (const t of j.tracks)
		for (const s of t.segments)
			if (s.id === segmentId) s.extra_material_refs.push(LOOKUP_ID);
	j.materials.effects = [
		...(j.materials.effects ?? []),
		{
			id: LOOKUP_ID,
			type,
			name: type === "lut" ? "fake.cube" : "fake filter",
			value,
			path:
				type === "lut"
					? "/fake/User Data/Resources/Lut/fake/fake.cube;/fake/App/DefaultAdjustBundle/merge_all_adjust_color"
					: "/fake/User Data/Cache/effect/123/abc",
		},
	];
	return j;
}

/** What an asset-add test reads back from a written draft_info.json (CapCut's list names stay in this folder). */
export interface AddedEntries {
	/** Entries of the video list (types video and photo) and the audio list, in file order. */
	readonly videos: readonly Entry[];
	readonly audios: readonly Entry[];
	/** Number of `beats` entries and the `enable_ai_beats` of each. */
	readonly beats: readonly boolean[];
	readonly tracks: readonly { type: string; segments: number }[];
	/** For each audio 조각: its clip field (null for audio) and the lists its refs point into. */
	readonly audioSegments: readonly { clip: unknown; refLists: string[] }[];
}

export function addedEntries(draftInfoText: string): AddedEntries {
	const j = JSON.parse(draftInfoText) as {
		tracks: { type: string; segments: Entry[] }[];
		materials: { [list: string]: Entry[] };
	};
	const listOfId = new Map<string, string>();
	for (const [list, entries] of Object.entries(j.materials))
		if (Array.isArray(entries))
			for (const e of entries)
				if (typeof e?.id === "string") listOfId.set(e.id, list);
	return {
		// `material_name` of a video entry is read as `name`, like the audio entries' own `name`
		videos: (j.materials.videos ?? []).map((v) => ({
			...v,
			name: v.material_name,
		})),
		audios: j.materials.audios ?? [],
		beats: (j.materials.beats ?? []).map((b) => b.enable_ai_beats === true),
		tracks: j.tracks.map((t) => ({
			type: t.type,
			segments: t.segments.length,
		})),
		audioSegments: j.tracks
			.filter((t) => t.type === "audio")
			.flatMap((t) => t.segments)
			.map((s) => ({
				clip: s.clip,
				refLists: ((s.extra_material_refs as string[]) ?? []).map(
					(r) => listOfId.get(r) ?? "?",
				),
			})),
	};
}

/** Track list of a written draft_info.json with the draw-order fields of its 조각 (overlay-order tests). */
export function drawOrderOf(draftInfoText: string): {
	id: string;
	type: string;
	renderIndex: number[];
	trackRenderIndex: number[];
}[] {
	const j = JSON.parse(draftInfoText) as {
		tracks: { id: string; type: string; segments: Entry[] }[];
	};
	return j.tracks.map((t) => ({
		id: t.id,
		type: t.type,
		renderIndex: t.segments.map((s) => s.render_index as number),
		trackRenderIndex: t.segments.map((s) => s.track_render_index as number),
	}));
}

/** The freeze objects (CapCut's 정지 프레임) of the picture entries of a written draft_info.json, with plain names. */
export function freezeObjects(draftInfoText: string): {
	type: unknown;
	path: unknown;
	freeze: { sourceFile: unknown; reverseFile: unknown; timestamp: unknown };
}[] {
	const j = JSON.parse(draftInfoText) as {
		materials: { videos?: Entry[] };
	};
	return (j.materials.videos ?? [])
		.filter((v) => v.freeze)
		.map((v) => {
			const f = v.freeze as Entry;
			return {
				type: v.type,
				path: v.path,
				freeze: {
					sourceFile: f.source_material_path,
					reverseFile: f.reverse_material_path,
					timestamp: f.timestamp,
				},
			};
		});
}

/** The lists CapCut keeps for each freeze picture entry's 조각 (by the 조각's refs, in order), and the track's 조각 starts. */
export function freezeSegmentShape(
	draftInfoText: string,
	entryName: string,
):
	| { refLists: string[]; trackStarts: number[]; trackDurations: number[] }
	| undefined {
	const j = JSON.parse(draftInfoText) as {
		tracks: { segments: Entry[] }[];
		materials: { [list: string]: Entry[] };
	};
	const listOfId = new Map<string, string>();
	for (const [list, entries] of Object.entries(j.materials))
		if (Array.isArray(entries))
			for (const e of entries)
				if (typeof e?.id === "string") listOfId.set(e.id, list);
	const entry = (j.materials.videos ?? []).find(
		(v) => v.freeze && v.material_name === entryName,
	);
	for (const t of j.tracks)
		for (const s of t.segments)
			if (entry && s.material_id === entry.id) {
				const range = (x: Entry) =>
					x.target_timerange as { start: number; duration: number };
				return {
					refLists: ((s.extra_material_refs as string[]) ?? []).map(
						(r) => listOfId.get(r) ?? "?",
					),
					trackStarts: t.segments.map((x) => range(x).start),
					trackDurations: t.segments.map((x) => range(x).duration),
				};
			}
	return undefined;
}

/** The lists of the nine entries CapCut writes for a freeze 조각, in the order of its refs. */
export const FREEZE_ENTRY_LISTS = [
	"time_marks",
	"speeds",
	"placeholder_infos",
	"canvases",
	"material_animations",
	"sound_channel_mappings",
	"material_colors",
	"loudnesses",
	"vocal_separations",
];

/** id of the HSL entry `withHslEntry` adds. */
export const HSL_ID = "5EEDAA00-0000-4000-8000-00000000000A";

/**
 * A parsed draft_info.json with a made-up `hsl` entry owned by one 조각: the colour band type (1 red .. 8 magenta) and
 * the three sliders, -100 to 100, in the entry's shape (the cache paths are made up).
 */
export function withHslEntry(
	info: unknown,
	segmentId: string,
	entry: { type: number; hue: number; saturation: number; lightness: number },
): unknown {
	const j = structuredClone(info) as SampleInfo;
	for (const t of j.tracks)
		for (const s of t.segments)
			if (s.id === segmentId) {
				s.extra_material_refs.push(HSL_ID);
				(s as { enable_hsl?: boolean }).enable_hsl = true;
			}
	j.materials.hsl = [
		...(j.materials.hsl ?? []),
		{
			id: HSL_ID,
			constant_material_id: "5EEDAA00-0000-4000-8000-00000000000B",
			hsl_color_type: entry.type,
			hue: entry.hue,
			saturation: entry.saturation,
			lightness: entry.lightness,
			interacting: true,
			version: "1",
			path: "/fake/User Data/Cache/effect/1/2",
			type: "hsl",
			lumi_hub_path: "/fake/User Data/Cache/effect/1/2/lumi_hub_path",
			custom_color: "#FFE64444",
			resource_id: "",
			source_platform: 0,
		},
	];
	return j;
}

/** The `hsl` entry of a parsed draft_info.json, by `HSL_ID`. */
export function hslEntryOf(info: unknown): Entry | undefined {
	return ((info as SampleInfo).materials.hsl ?? []).find(
		(e) => e.id === HSL_ID,
	);
}
