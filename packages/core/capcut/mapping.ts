// Field mappings shared by the import and the writer (docs/capcut/field-map.md is the table).

import type { Props } from "../document/types.ts";
import { defined, type Json } from "../kernel/index.ts";
import { ANIMATION_PROPS } from "./animation.ts";
import { LOOK_PROPS, LUT_PROPS } from "./look.ts";
import { asInt, asObj, isObj, num, type Obj } from "./obj.ts";
import { BACKDROP_PROPS, PICTURE_PROPS } from "./picture.ts";
import { TEXT_OWNED_PROPS } from "./text.ts";

export { asInt, asObj, isObj, type Obj };

export const NTSC: readonly [number, number, number][] = [
	[23.976, 24000, 1001],
	[29.97, 30000, 1001],
	[59.94, 60000, 1001],
];

/** CapCut `fps` (a float such as 30.0) -> the document's fraction. */
export function fpsToFraction(
	fps: unknown,
): { num: number; den: number } | undefined {
	if (typeof fps !== "number" || !Number.isFinite(fps) || fps <= 0)
		return undefined;
	if (Number.isInteger(fps)) return { num: fps, den: 1 };
	for (const [f, num, den] of NTSC)
		if (Math.abs(fps - f) < 0.005) return { num, den };
	return { num: Math.round(fps * 1000), den: 1000 };
}

export function fractionToFps(f: { num: number; den: number }): number {
	return f.num / f.den;
}

/** CapCut `canvas_config` + `fps` -> the document canvas, or undefined when a value is missing or unusable. */
export function canvasOf(canvasConfig: unknown, fps: unknown) {
	const c = asObj(canvasConfig);
	const w = asInt(c?.width);
	const h = asInt(c?.height);
	const f = fpsToFraction(fps);
	if (w === undefined || h === undefined || w < 1 || h < 1 || f === undefined)
		return undefined;
	return { width: w, height: h, fps: f };
}

/** The `text` of a CapCut text material's `content` (a JSON document inside a string), or undefined. */
export function textOfContent(content: unknown): string | undefined {
	if (typeof content !== "string") return undefined;
	try {
		const v = JSON.parse(content) as unknown;
		return isObj(v) && typeof v.text === "string" ? v.text : undefined;
	} catch {
		return undefined;
	}
}

export function codePoints(s: string): number {
	let n = 0;
	for (const _ of s) n++;
	return n;
}

/** Props of a kind without the CapCut-mapped ones, the part that is Fishcut-only. */
export function without(props: Props, keys: readonly string[]): Props {
	return Object.fromEntries(
		Object.entries(props).filter(([k]) => !keys.includes(k)),
	);
}

/** CapCut track `type` -> document track type. */
export function trackTypeOf(capcutType: unknown): "visual" | "audio" {
	return capcutType === "audio" ? "audio" : "visual";
}

/** Prop keys the CapCut mapping owns, by asset kind. */
export const MAPPED_ASSET_PROPS: {
	readonly [kind: string]: readonly string[];
} = {
	video: ["duration_us", "width", "height", "has_audio", "has_alpha"],
	image: ["width", "height"],
	audio: ["duration_us"],
	text: [...TEXT_OWNED_PROPS, "font_file"],
	compound: ["duration_us", "width", "height", "has_audio"],
	capcut: [],
};

const AUDIO_PROPS = [
	"volume",
	"fade_in_us",
	"fade_out_us",
	"fade_curve",
	"keep_pitch",
	"pan",
	"loudness_target_lufs",
	"loudness_source_lufs",
] as const;

/** The audio fields of one 조각 as CapCut keeps them (docs/capcut/field-map.md, Audio). */
export interface AudioFields {
	readonly fade_in_us: number;
	readonly fade_out_us: number;
	readonly fade_curve?: "sine";
	/** 음높이 유지: CapCut `is_tone_modify` is the inverse (true = the pitch follows the speed). */
	readonly keep_pitch: boolean;
	/** Left-right balance from CapCut `audio_pannings`; absent or zero is centre. */
	readonly pan?: number;
	/** `loudnesses` with `enable: true`: the LUFS target. */
	readonly target?: number;
	/** `loudnesses.loudness_param.avg_loudness`: the measured loudness CapCut stored. */
	readonly source?: number;
}

export interface AudioPanning {
	readonly enabled: boolean;
	readonly value: number;
}

/** The CapCut `audio_panning` contract, or undefined for a malformed entry. */
export function audioPanningOf(
	entry: Obj | undefined,
): AudioPanning | undefined {
	const value = num(entry?.panning_value);
	if (entry?.enable_panning === false && (value === undefined || value === 0))
		return { enabled: false, value: 0 };
	if (
		entry?.enable_panning === true &&
		value !== undefined &&
		value >= -1 &&
		value <= 1
	)
		return { enabled: true, value };
	return undefined;
}

/** The fields to patch or create for a core pan value. */
export function audioPanningFieldsOf(pan: number | undefined): Obj {
	return {
		enable_panning: pan !== undefined && pan !== 0,
		panning_value: pan ?? 0,
	};
}

/** The audio fade curve rule measured from a CapCut 9.8 export (#1439): a type-0 audio fade is the sine curve. */
export function capcutFadeCurve(entry: unknown): "sine" | undefined {
	const fade = asObj(entry);
	return fade?.type === "audio_fade" && fade.fade_type === 0
		? "sine"
		: undefined;
}

/** Reads the audio fields from a 조각's owned `audio_fades` and `loudnesses` entries and its `is_tone_modify`. */
export function readAudioFields(
	fades: Obj | undefined,
	loudness: Obj | undefined,
	segment: Obj,
	panning?: Obj,
): AudioFields {
	const fi = num(fades?.fade_in_duration) ?? 0;
	const fo = num(fades?.fade_out_duration) ?? 0;
	const curve = capcutFadeCurve(fades);
	const pan = audioPanningOf(panning)?.value;
	const target =
		loudness?.enable === true ? num(loudness.target_loudness) : undefined;
	const source = num(asObj(loudness?.loudness_param)?.avg_loudness);
	return {
		fade_in_us: Math.max(0, Math.round(fi)),
		fade_out_us: Math.max(0, Math.round(fo)),
		...(curve ? { fade_curve: curve } : {}),
		keep_pitch: segment.is_tone_modify !== true,
		...defined({ pan, target, source }),
	};
}

/** The core props of audio fields: only non-default values appear. */
export function audioPropsOf(a: AudioFields): { [k: string]: Json } {
	return {
		...(a.fade_in_us > 0 ? { fade_in_us: a.fade_in_us } : {}),
		...(a.fade_out_us > 0 ? { fade_out_us: a.fade_out_us } : {}),
		...(a.keep_pitch ? {} : { keep_pitch: false }),
		...defined({
			pan: a.pan,
			loudness_target_lufs: a.target,
			loudness_source_lufs: a.source,
		}),
	};
}

/** The audio fields of core props. */
export function audioFieldsOf(props: Props): AudioFields {
	const p = num(props.pan);
	const t = num(props.loudness_target_lufs);
	const s = num(props.loudness_source_lufs);
	return {
		fade_in_us: Math.max(0, Math.round(num(props.fade_in_us) ?? 0)),
		fade_out_us: Math.max(0, Math.round(num(props.fade_out_us) ?? 0)),
		keep_pitch: props.keep_pitch !== false,
		...defined({ pan: p, target: t, source: s }),
	};
}

/** Prop keys the CapCut mapping owns, by segment kind (picture.ts has the placement rules, animation.ts the animations). */
export const MAPPED_SEGMENT_PROPS: {
	readonly [kind: string]: readonly string[];
} = {
	video: [...AUDIO_PROPS, ...PICTURE_PROPS, ...LOOK_PROPS, ...ANIMATION_PROPS],
	audio: [...AUDIO_PROPS, "ai_beats"],
	image: [...PICTURE_PROPS, ...LOOK_PROPS, ...ANIMATION_PROPS],
	text: [...PICTURE_PROPS, ...ANIMATION_PROPS],
	adjustment: LUT_PROPS,
	// a compound 조각 is written as a video 조각; it has no colour, crop or mask props (to-document.ts refuses them)
	compound: [...AUDIO_PROPS, ...PICTURE_PROPS, ...ANIMATION_PROPS],
	capcut: [],
};

/** The mapped prop keys of one 조각: a picture on the main track also maps its background fill. */
export function mappedSegmentProps(
	kind: string,
	main: boolean,
): readonly string[] {
	const base = MAPPED_SEGMENT_PROPS[kind] ?? [];
	return main && (kind === "video" || kind === "image")
		? [...base, ...BACKDROP_PROPS]
		: base;
}

/** CapCut's main-track rule: the first track, a video track with flag 0. */
export function isMainTrack(index: number, track: unknown): boolean {
	const t = asObj(track);
	return index === 0 && t?.type === "video" && t.flag === 0;
}

export const WRITABLE_KINDS = new Set([
	"video",
	"image",
	"audio",
	"text",
	"adjustment",
	"capcut",
	"compound",
]);

/** The entry `id` of the draft's list `list` (`videos`, `canvases`, ...) in a parsed draft_info.json, or undefined. */
export function draftEntry(
	info: unknown,
	list: string,
	id: string,
): Obj | undefined {
	const items = asObj(asObj(info)?.materials)?.[list];
	return Array.isArray(items)
		? items.map((x) => asObj(x)).find((x) => x?.id === id)
		: undefined;
}

/** The entries of the draft's list `list` a 조각 refers to (its `extra_material_refs`), in a parsed draft_info.json. */
export function segmentEntries(
	info: unknown,
	segmentId: string,
	list: string,
): Obj[] {
	for (const t of (asObj(info)?.tracks as Json[] | undefined) ?? [])
		for (const s of (asObj(t)?.segments as Json[] | undefined) ?? []) {
			const o = asObj(s);
			if (o?.id !== segmentId) continue;
			const refs = Array.isArray(o.extra_material_refs)
				? o.extra_material_refs
				: [];
			return refs
				.map((r) =>
					typeof r === "string" ? draftEntry(info, list, r) : undefined,
				)
				.filter((e): e is Obj => e !== undefined);
		}
	return [];
}

/** The core `font_file` of a CapCut text entry: its `font_path` when that is a file path (props of a text asset). */
export function fontFileProps(material: Obj): { font_file?: string } {
	const p = material.font_path;
	return typeof p === "string" && p.startsWith("/") ? { font_file: p } : {};
}
