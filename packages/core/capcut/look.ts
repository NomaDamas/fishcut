// CapCut colour adjustments and masks of a picture 조각 <-> the core's 조정 and 마스크 props (goal capcut-render row 13,
// render bundle 5). The rules and their evidence are docs/capcut/field-map.md "색 조정과 마스크"; in short:
//   - a colour adjustment is an own `materials.effects` entry of the 조각 whose `type` names it (`brightness`,
//     `contrast`, `saturation`, `highlight`, `shadow`, `black`, `sharpen`, `clear`, `temperature`); its `value` is the
//     UI slider as -1..1 (0..1 for sharpen), the core's 조정 use the same range and zero point;
//   - a mask is the 조각's own `materials.common_mask` entry; `config` holds its size (shares of the picture), centre
//     (shares of the picture from its centre, y up), rotation, feather, round corner and invert;
//   - the first filter or LUT entry is read (props.lut), and a `materials.chromas` entry maps to the core chroma key
//     fields while preserving CapCut-only shadow/spill values.
// Pure: plain objects only, so the reader and the writer share every formula.
import type { Props } from "../document/types.ts";
import type { Json } from "../kernel/index.ts";
import {
	type AdjustProp,
	BLEND_MODES,
	type BlendMode,
} from "../kinds/builtin.ts";
import {
	CHROMA_DEFAULTS,
	HSL_COLORS,
	LOG_RANGE_DEFAULT,
	LOG_WHEEL_PROPS,
	type MaskShape,
	PRIMARY_WHEEL_PROPS,
	parseCurvePoints,
} from "../kinds/picture-look.ts";
import { asObj, num, type Obj } from "./obj.ts";

export { LOG_WHEEL_PROPS, PRIMARY_WHEEL_PROPS } from "../kinds/picture-look.ts";

const clamp = (v: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, v));
const tiny = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v);

/** CapCut `materials.effects[].type` of a colour adjustment -> the core's 조정 prop. */
export const ADJUST_TYPES: { readonly [type: string]: AdjustProp } = {
	brightness: "brightness",
	contrast: "contrast",
	saturation: "saturation",
	highlight: "highlights",
	shadow: "shadows",
	black: "blacks",
	sharpen: "sharpen",
	clear: "clarity",
	temperature: "temperature",
};
const ADJUST_TYPE_OF = new Map<string, string>(
	Object.entries(ADJUST_TYPES).map(([t, p]) => [p, t]),
);

/** CapCut `common_mask.resource_type` -> the core's mask shape (CapCut's names). */
export const MASK_TYPES: { readonly [type: string]: MaskShape } = {
	rectangle: "rectangle",
	rect: "rectangle",
	circle: "circle",
	linear: "split",
	line: "split",
	mirror: "band",
	heart: "heart",
	star: "star",
};

/** Core props the CapCut look owns on every picture 조각 (adjustments and the mask). */
export const MASK_PROPS = [
	"mask",
	"mask_x",
	"mask_y",
	"mask_width",
	"mask_height",
	"mask_rotation",
	"mask_feather",
	"mask_round",
	"mask_invert",
] as const;
/** Core props of the colour lookup (a 필터 or LUT entry: where its table is, how strong). */
export const LUT_PROPS = ["lut", "lut_intensity"] as const;
/** Core props of the HSL band (the 조각's own `hsl` entry: one colour band, three sliders of -100..100). */
export const HSL_PROPS = [
	"hsl_color",
	"hsl_hue",
	"hsl_saturation",
	"hsl_lightness",
] as const;
/** Core props of CapCut's `materials.chromas` entry. */
export const CHROMA_PROPS = [
	"chroma_color",
	"chroma_strength",
	"chroma_edge",
] as const;
export const CURVE_PROPS = [
	"curve_y",
	"curve_r",
	"curve_g",
	"curve_b",
] as const;
export const WHEEL_PROPS = [
	...PRIMARY_WHEEL_PROPS,
	...LOG_WHEEL_PROPS,
	"log_range_down",
	"log_range_up",
] as const;
const CURVE_ENTRY_KEYS = {
	curve_y: "luma",
	curve_r: "red",
	curve_g: "green",
	curve_b: "blue",
} as const;
export const BLEND_PROPS = ["blend"] as const;
/** CapCut's local MixMode catalogue entries that have a Canvas2D equivalent in the core: mode, name, effect_id, resource_id. */
const BLEND_ENTRY_SPECS: readonly {
	readonly mode: Exclude<BlendMode, "normal">;
	readonly name: string;
	readonly effectId: string;
	readonly resourceId: string;
}[] = (
	[
		["screen", "color_filter", "871339", "6758325170760323597"],
		["darken", "dark_en", "871342", "6758324839670354445"],
		["lighten", "bright_en", "871341", "6758324919789949453"],
		["overlay", "over_lay", "871340", "6758324989931295240"],
		["hard-light", "glare_pc", "871338", "6758325264670790152"],
		["soft-light", "soft_light", "871337", "6758325439212556814"],
		["color-dodge", "color_dodge", "871334", "6758325800031752712"],
		["multiply", "multiply_blend_mode", "871333", "6758325895519277582"],
		["color-burn", "darken_color", "871335", "6758325724848853518"],
	] as const
).map(([mode, name, effectId, resourceId]) => ({
	mode,
	name,
	effectId,
	resourceId,
}));
const BLEND_BY_RESOURCE = new Map(
	BLEND_ENTRY_SPECS.map((spec) => [spec.resourceId, spec]),
);
const BLEND_BY_EFFECT = new Map(
	BLEND_ENTRY_SPECS.map((spec) => [spec.effectId, spec]),
);
const BLEND_BY_MODE = new Map(
	BLEND_ENTRY_SPECS.map((spec) => [spec.mode, spec]),
);
const isBlendMode = (value: unknown): value is Exclude<BlendMode, "normal"> =>
	typeof value === "string" && BLEND_MODES.includes(value as BlendMode);
export function isCapcutBlendMode(
	value: unknown,
): value is Exclude<BlendMode, "normal"> {
	return isBlendMode(value) && BLEND_BY_MODE.has(value);
}
export const LOOK_PROPS: readonly string[] = [
	...Object.values(ADJUST_TYPES),
	...HSL_PROPS,
	...CHROMA_PROPS,
	...CURVE_PROPS,
	...WHEEL_PROPS,
	...BLEND_PROPS,
	...MASK_PROPS,
	...LUT_PROPS,
];

/** CapCut `materials.effects[].type` values that are a colour lookup. */
export const LUT_ENTRY_TYPES = new Set(["lut", "filter"]);

/**
 * The path of a lookup entry relative to CapCut's "User Data" folder: a LUT entry's `path` is `<file>.cube;<bundle>`
 * (the first part), a filter's is its cache folder. Undefined when the path is not under a "User Data" folder (the
 * app's own default bundle), which the renderer cannot find on another user's Mac either.
 */
export function lutRelPath(entry: unknown): string | undefined {
	const raw = asObj(entry)?.path;
	if (typeof raw !== "string") return undefined;
	const first = (raw.split(";")[0] ?? "").trim();
	const at = first.lastIndexOf("/User Data/");
	if (at < 0) return undefined;
	const rel = first.slice(at + "/User Data/".length);
	return rel === "" || rel.split("/").includes("..") ? undefined : rel;
}

/** The lookup entry the core's single `lut` slot stands for: the first `lut` or `filter` entry. */
export function lutEntryOf(effects: readonly unknown[]): Obj | undefined {
	for (const raw of effects) {
		const e = asObj(raw);
		if (e && typeof e.type === "string" && LUT_ENTRY_TYPES.has(e.type))
			return e;
	}
	return undefined;
}

export interface LookInput {
	/** The 조각's own `materials.effects` entries. */
	readonly effects: readonly unknown[];
	/** The 조각's own `common_mask` entry, if any. */
	readonly mask: unknown;
	/** The 조각's own `chromas` entry, if any. */
	readonly chroma?: unknown;
	/** The 조각's own `hsl` entry, if any. */
	readonly hsl?: unknown;
	/** The 조각's own `color_curves` entry, if any. */
	readonly curves?: unknown;
	/** The 조각's own primary and log color-wheel entries, if any. */
	readonly primaryWheels?: unknown;
	readonly logWheels?: unknown;
	/** The 조각's `enable_hsl` (undefined = on). */
	readonly enableHsl?: unknown;
	/** The 조각's `enable_color_curves` (undefined = on). */
	readonly enableCurves?: unknown;
	/** The 조각's `enable_color_wheels` (undefined = on). */
	readonly enableWheels?: unknown;
	/** The 조각's `enable_adjust` (undefined = on, CapCut's default). */
	readonly enableAdjust?: unknown;
}

export interface LookResult {
	readonly props: Props;
	/** What the entries hold that the render does not draw (`undrawn` of the import report). */
	readonly notes: readonly string[];
}

/** Effect types that are the CapCut 필터, LUT and video effect families (drawn elsewhere or not yet). */
const OTHER_EFFECTS = new Set([
	"filter",
	"lut",
	"figure",
	"makeup_root",
	"video_effect",
	"mix_mode",
]);

/** Resolve a CapCut `mix_mode` entry to the core's Canvas2D blend name. */
export function blendModeOf(
	entry: unknown,
): Exclude<BlendMode, "normal"> | undefined {
	const e = asObj(entry);
	if (e?.type !== "mix_mode") return undefined;
	const resource = typeof e.resource_id === "string" ? e.resource_id : "";
	const effect = typeof e.effect_id === "string" ? e.effect_id : "";
	return (
		BLEND_BY_RESOURCE.get(resource)?.mode ?? BLEND_BY_EFFECT.get(effect)?.mode
	);
}

function blendEntryOf(effects: readonly unknown[]): Obj | undefined {
	return effects.map(asObj).find((entry) => entry?.type === "mix_mode");
}

type CurvePoint = { readonly x: number; readonly y: number };

function curvePointOf(value: unknown): CurvePoint | undefined {
	const point = asObj(value);
	const x = num(point?.x, Number.NaN);
	const y = num(point?.y, Number.NaN);
	return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
}

function curveTextOf(value: unknown): string | undefined {
	if (!Array.isArray(value) || value.length < 2) return undefined;
	const points = value.map((raw) => asObj(raw));
	const out: number[] = [];
	for (let index = 0; index < points.length; index++) {
		const point = points[index];
		const anchor = curvePointOf(point?.anchor);
		if (!anchor) return undefined;
		if (index === 0) out.push(anchor.x, anchor.y);
		if (index < points.length - 1) {
			const right = curvePointOf(point?.right_control) ?? anchor;
			const next = points[index + 1];
			const left = curvePointOf(next?.left_control) ?? anchor;
			const nextAnchor = curvePointOf(next?.anchor);
			if (!nextAnchor) return undefined;
			out.push(right.x, right.y, left.x, left.y, nextAnchor.x, nextAnchor.y);
		}
	}
	const text = out
		.reduce<string[]>((pairs, value, index) => {
			if (index % 2 === 0) pairs.push(`${value},${out[index + 1]}`);
			return pairs;
		}, [])
		.join(" ");
	return parseCurvePoints(text) ? text : undefined;
}

/** Read the channels of a CapCut `materials.color_curves` entry into core curve strings. */
export function curvePropsOf(entry: unknown): {
	readonly props: Props;
	readonly notes: readonly string[];
} {
	const e = asObj(entry);
	const props: { [key: string]: Json } = {};
	const notes: string[] = [];
	if (!e) return { props, notes };
	for (const prop of CURVE_PROPS) {
		const key = CURVE_ENTRY_KEYS[prop];
		if (!(key in e)) continue;
		const value = curveTextOf(e[key]);
		if (value) props[prop] = value;
		else notes.push(`color curve channel ${key} has an invalid point list`);
	}
	return { props, notes };
}

function curvePointsFor(value: unknown): Obj[] | undefined {
	if (typeof value !== "string") return undefined;
	const flat = parseCurvePoints(value);
	if (!flat) return undefined;
	const point = (index: number): CurvePoint => ({
		x: flat[index * 2] as number,
		y: flat[index * 2 + 1] as number,
	});
	const anchors = Math.floor((flat.length / 2 - 1) / 3) + 1;
	return Array.from({ length: anchors }, (_, index) => {
		const at = index * 3;
		const anchor = point(at);
		return {
			anchor,
			left_control: index === 0 ? anchor : point(at - 1),
			right_control: index === anchors - 1 ? anchor : point(at + 1),
			sync_direction_control: false,
		};
	});
}

/** Patch the channels of a CapCut curve entry while preserving its other metadata. */
export function patchCurveEntry(
	entry: Obj,
	props: { readonly [k: string]: unknown },
): Obj {
	const out: Obj = { ...entry };
	for (const prop of CURVE_PROPS) {
		const points = curvePointsFor(props[prop]);
		if (points) out[CURVE_ENTRY_KEYS[prop]] = points;
	}
	return out;
}

/** A new `materials.color_curves` entry in the public CapCut draft shape. */
export function newCurveEntry(props: { readonly [k: string]: unknown }): Obj {
	return patchCurveEntry(
		{
			type: "color_curves",
			panel: "adjust_collection",
			select_channel: 0,
			source_platform: 0,
		},
		props,
	);
}

const wheelChannelOf: { readonly [channel: string]: string } = {
	y: "luma",
	r: "red",
	g: "green",
	b: "blue",
	s: "saturation",
};

function wheelParts(prop: string):
	| {
			readonly family: "primary" | "log";
			readonly group: string;
			readonly channel: string;
	  }
	| undefined {
	const prefix = prop.startsWith("wheel_") ? "wheel_" : "log_";
	const family = prefix === "wheel_" ? "primary" : "log";
	if (!prop.startsWith(prefix)) return undefined;
	const parts = prop.slice(prefix.length).split("_");
	const channel = parts.pop();
	const group = parts.join("_");
	const key = channel === undefined ? undefined : wheelChannelOf[channel];
	return key && group ? { family, group, channel: key } : undefined;
}

function wheelValueOf(entry: Obj | undefined, group: string, channel: string) {
	return num(asObj(entry?.[group])?.[channel], Number.NaN);
}

/** Read CapCut primary/log wheel entries into the core's slider props. */
export function wheelPropsOf(
	primary: unknown,
	log: unknown,
): { readonly props: Props; readonly notes: readonly string[] } {
	const primaryObj = asObj(primary);
	const logObj = asObj(log);
	const props: { [key: string]: Json } = {};
	const notes: string[] = [];
	for (const prop of [...PRIMARY_WHEEL_PROPS, ...LOG_WHEEL_PROPS]) {
		const parts = wheelParts(prop);
		if (!parts) continue;
		const entry = parts.family === "primary" ? primaryObj : logObj;
		if (!entry || !(parts.group in entry)) continue;
		const value = wheelValueOf(entry, parts.group, parts.channel);
		if (Number.isFinite(value)) {
			const normalized = tiny(clamp(value, -1, 1));
			if (normalized !== 0) props[prop] = normalized;
		} else notes.push(`color wheel value ${prop} is not a number`);
	}
	const down = num(logObj?.log_range_down, Number.NaN);
	const up = num(logObj?.log_range_up, Number.NaN);
	if (Number.isFinite(down) && down !== LOG_RANGE_DEFAULT.down)
		props.log_range_down = clamp(down, 0, 1);
	if (Number.isFinite(up) && up !== LOG_RANGE_DEFAULT.up)
		props.log_range_up = clamp(up, 0, 1);
	return { props, notes };
}

export function patchWheelEntry(
	entry: Obj,
	props: { readonly [k: string]: unknown },
	family: "primary" | "log",
): Obj {
	const out: Obj = { ...entry };
	const groups = new Map<string, Obj>();
	for (const prop of family === "primary"
		? PRIMARY_WHEEL_PROPS
		: LOG_WHEEL_PROPS) {
		const parts = wheelParts(prop);
		if (!parts || parts.family !== family || typeof props[prop] !== "number")
			continue;
		const group = groups.get(parts.group) ?? { ...asObj(out[parts.group]) };
		group[parts.channel] = props[prop] as Json;
		groups.set(parts.group, group);
	}
	for (const [group, value] of groups) out[group] = value;
	if (family === "log") {
		if (typeof props.log_range_down === "number")
			out.log_range_down = props.log_range_down;
		if (typeof props.log_range_up === "number")
			out.log_range_up = props.log_range_up;
	}
	return out;
}

/** A new CapCut primary or log color-wheel entry. */
export function newWheelEntry(
	props: { readonly [k: string]: unknown },
	family: "primary" | "log",
): Obj {
	return patchWheelEntry(
		{
			type: family === "primary" ? "primary_color_wheels" : "log_color_wheels",
			panel: "adjust_collection",
			intensity: 1,
			source_platform: 0,
		},
		props,
		family,
	);
}

/** The core props of a 조각's adjustment and mask entries. Props at their zero are left out. */
export function lookProps(input: LookInput): LookResult {
	const props: { [k: string]: Json } = {};
	const notes: string[] = [];
	if (input.enableAdjust !== false) {
		for (const raw of input.effects) {
			const e = asObj(raw);
			const type = typeof e?.type === "string" ? e.type : undefined;
			if (!e || type === undefined) continue;
			const prop = ADJUST_TYPES[type];
			if (prop === undefined) {
				if (!OTHER_EFFECTS.has(type) && num(e.value, 0) !== 0)
					notes.push(`effect type ${type} is not drawn`);
				continue;
			}
			const lo = prop === "sharpen" ? 0 : -1;
			const v = tiny(clamp(num(e.value, 0), lo, 1));
			if (v !== 0) props[prop] = v;
		}
	}
	const blendEntry = blendEntryOf(input.effects);
	if (blendEntry) {
		const mode = blendModeOf(blendEntry);
		if (mode) props.blend = mode;
		else
			notes.push(
				`mix mode resource ${String(blendEntry.resource_id ?? blendEntry.effect_id ?? "")} is not drawn`,
			);
	}
	const curves = asObj(input.curves);
	if (curves && input.enableCurves !== false) {
		const read = curvePropsOf(curves);
		Object.assign(props, read.props);
		notes.push(...read.notes);
	}
	if (input.enableWheels !== false) {
		const wheels = wheelPropsOf(input.primaryWheels, input.logWheels);
		Object.assign(props, wheels.props);
		notes.push(...wheels.notes);
	}
	const hsl = asObj(input.hsl);
	if (hsl && input.enableHsl !== false) {
		const band = num(hsl.hsl_color_type, 1);
		const color = HSL_COLORS[band - 1];
		const hue = tiny(clamp(num(hsl.hue, 0) / 100, -1, 1));
		const sat = tiny(clamp(num(hsl.saturation, 0) / 100, -1, 1));
		const light = tiny(clamp(num(hsl.lightness, 0) / 100, -1, 1));
		if (hue !== 0 || sat !== 0 || light !== 0) {
			if (color === undefined)
				notes.push(`hsl colour type ${band} is not one of the eight bands`);
			else {
				props.hsl_color = color;
				if (hue !== 0) props.hsl_hue = hue;
				if (sat !== 0) props.hsl_saturation = sat;
				if (light !== 0) props.hsl_lightness = light;
			}
		}
	}
	const lutEntry = lutEntryOf(input.effects);
	if (lutEntry) {
		const rel = lutRelPath(lutEntry);
		if (rel === undefined)
			notes.push(
				`${lutEntry.type} ${String(lutEntry.name ?? "")} is outside CapCut's User Data folder`,
			);
		else {
			props.lut = rel;
			const k = tiny(clamp(num(lutEntry.value, 1), 0, 1));
			if (k !== 1) props.lut_intensity = k;
		}
		const more = input.effects.filter((e) => {
			const o = asObj(e);
			return (
				o !== lutEntry &&
				typeof o?.type === "string" &&
				LUT_ENTRY_TYPES.has(o.type)
			);
		}).length;
		if (more > 0)
			notes.push(`${more} more colour lookup entries are not drawn`);
	}
	const m = asObj(input.mask);
	if (m) {
		const type = typeof m.resource_type === "string" ? m.resource_type : "";
		const shape = MASK_TYPES[type];
		const c = asObj(m.config) ?? {};
		if (shape === undefined)
			notes.push(`mask shape ${type || "?"} is not drawn`);
		else {
			props.mask = shape;
			props.mask_x = tiny(clamp(num(c.centerX, 0) * 2, -1, 1));
			props.mask_y = tiny(clamp(-num(c.centerY, 0) * 2, -1, 1));
			props.mask_width = clamp(num(c.width, 0.5), 0.0001, 4);
			props.mask_height = clamp(num(c.height, 0.5), 0.0001, 4);
			props.mask_rotation = tiny(num(c.rotation, 0));
			props.mask_feather = tiny(clamp(num(c.feather, 0), 0, 1));
			props.mask_round = tiny(clamp(num(c.roundCorner, 0), 0, 1));
			props.mask_invert = c.invert === true;
			if (num(c.expansion, 0) !== 0) notes.push("mask expansion is not drawn");
		}
	}
	const chroma = asObj(input.chroma);
	if (chroma) {
		const rawColor = chroma.color;
		if (
			typeof rawColor === "string" &&
			/^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$/.test(rawColor)
		) {
			props.chroma_color = rawColor.slice(0, 7).toUpperCase();
			props.chroma_strength = tiny(
				clamp(num(chroma.intensity_value, CHROMA_DEFAULTS.strength), 0, 1),
			);
			props.chroma_edge = tiny(
				clamp(num(chroma.edge_smooth_value, CHROMA_DEFAULTS.edge), 0, 1),
			);
		} else {
			notes.push("chroma key has no usable colour");
		}
	}
	return { props, notes };
}

/** The CapCut effect `type` of a core 조정 prop. */
export function adjustTypeOf(prop: string): string | undefined {
	return ADJUST_TYPE_OF.get(prop);
}

/**
 * The mask `config` the core props ask for, written over the entry's own config (keeps `aspectRatio` and the rest).
 * With `only` (the core props that changed) the other config fields keep the entry's own values, which a clamp of the
 * import may have moved in the core (a centre of 0.7 is read as 1).
 */
export function maskConfig(
	props: Props,
	base: unknown,
	only?: ReadonlySet<string>,
): Obj {
	const b = asObj(base) ?? {};
	const want: [string, string, number | boolean][] = [
		["mask_width", "width", num(props.mask_width, 0.5)],
		["mask_height", "height", num(props.mask_height, 0.5)],
		["mask_x", "centerX", tiny(num(props.mask_x, 0) / 2)],
		["mask_y", "centerY", tiny(-num(props.mask_y, 0) / 2)],
		["mask_rotation", "rotation", num(props.mask_rotation, 0)],
		["mask_feather", "feather", num(props.mask_feather, 0)],
		["mask_round", "roundCorner", num(props.mask_round, 0)],
		["mask_invert", "invert", props.mask_invert === true],
	];
	const out: Obj = { ...b };
	for (const [prop, key, value] of want)
		if (only === undefined || only.has(prop)) out[key] = value;
	return out;
}

/** The CapCut shape name of a core mask shape for an existing entry: the entry's own when it already is that shape. */
export function maskShapeSame(entry: unknown, shape: unknown): boolean {
	const type = asObj(entry)?.resource_type;
	return typeof type === "string" && MASK_TYPES[type] === shape;
}

/** The `version` CapCut 9.8 writes on each adjustment entry ("" where drafts show none). */
const ADJUST_VERSION: { readonly [type: string]: string } = {
	brightness: "v2",
	contrast: "v3",
	saturation: "v1",
	highlight: "v3",
	shadow: "v3",
	sharpen: "v1",
	temperature: "v3",
};

/**
 * A new adjustment entry in the field set CapCut 9.8 writes (the shared adjustment engine's `effect_id`, no cached
 * resource path: CapCut finds the engine by `effect_id`).
 * The caller adds `id`.
 */
export function newAdjustEntry(type: string, value: number): Obj {
	return {
		effect_id: "7501974767453474064",
		resource_id: "7501974767453474064",
		third_resource_id: "",
		name: "",
		report_name: "",
		type,
		sub_type: "none",
		path: "",
		value,
		visible: true,
		item_effect_type: 0,
		category_id: "",
		category_name: "",
		category_key: "",
		sub_category_id: "",
		sub_category_name: "",
		platform: "all",
		apply_target_type: 0,
		source_platform: 1,
		version: ADJUST_VERSION[type] ?? "",
		adjust_params: [],
		time_range: null,
		formula_id: "",
		enable_skin_tone_correction: false,
		algorithm_artifact_path: "",
		intensity_key: "",
		face_adjust_params: [],
		exclusion_group: [],
		panel_id: "",
		bloom_params: null,
		request_id: "",
		color_match_info: {
			target_feature_path: "",
			source_feature_path: "",
			target_image_path: "",
			reference_id: "",
			reference_name: "",
			custom_reference_id: "",
			custom_target_image_path: "",
			custom_target_feature_path: "",
		},
		multi_language_current: "",
		lumi_hub_path: "",
		covering_relation_change: 0,
		beauty_face_auto_preset_id: "",
		beauty_body_auto_preset_id: "",
		beauty_face_auto_retouch_info: {
			face_id: [],
			beauty_face_auto_retouch_id: "",
		},
		smart_color_mode: 0,
		is_from_intelligent_quality: false,
		transparent_params: "",
		is_aigc_filter: false,
		aigc_current_artifact_path: "",
	};
}

/** The `hsl` entry with the core's HSL props written into it (the band's colour type and the three sliders). */
export function patchHslEntry(
	entry: Obj,
	props: { readonly [k: string]: unknown },
): Obj {
	const color =
		typeof props.hsl_color === "string" ? props.hsl_color : undefined;
	const index = color === undefined ? -1 : HSL_COLORS.indexOf(color as never);
	const slider = (v: unknown) =>
		typeof v === "number" ? Math.round(v * 100 * 1000) / 1000 : 0;
	return {
		...entry,
		hsl_color_type: index < 0 ? num(entry.hsl_color_type, 1) : index + 1,
		hue: slider(props.hsl_hue),
		saturation: slider(props.hsl_saturation),
		lightness: slider(props.hsl_lightness),
	};
}

/** The CapCut spelling of a core chroma colour. CapCut accepts an opaque RGBA colour. */
function chromaColorOf(value: unknown, base: unknown): string | undefined {
	if (typeof value !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(value))
		return undefined;
	const alpha =
		typeof base === "string" && /^#[0-9A-Fa-f]{8}$/.test(base)
			? base.slice(7)
			: "FF";
	return `${value.toUpperCase()}${alpha.toUpperCase()}`;
}

/** Write the mapped core chroma values while preserving CapCut-only shadow/spill fields. */
export function patchChromaEntry(
	entry: Obj,
	props: { readonly [k: string]: unknown },
): Obj {
	const color = chromaColorOf(props.chroma_color, entry.color);
	return {
		...entry,
		...(color ? { color } : {}),
		...(typeof props.chroma_strength === "number"
			? { intensity_value: props.chroma_strength }
			: {}),
		...(typeof props.chroma_edge === "number"
			? { edge_smooth_value: props.chroma_edge }
			: {}),
	};
}

/** Patch a CapCut mix-mode entry while keeping its version-specific fields. */
export function patchBlendEntry(
	entry: Obj,
	mode: Exclude<BlendMode, "normal">,
): Obj {
	const spec = BLEND_BY_MODE.get(mode);
	if (!spec) return entry;
	return {
		...entry,
		name: spec.name,
		effect_id: spec.effectId,
		resource_id: spec.resourceId,
	};
}

/** A new CapCut `effects[type=mix_mode]` entry. */
export function newBlendEntry(mode: Exclude<BlendMode, "normal">): Obj {
	const spec = BLEND_BY_MODE.get(mode);
	if (!spec) throw new Error(`unsupported CapCut blend mode ${mode}`);
	return {
		type: "mix_mode",
		name: spec.name,
		effect_id: spec.effectId,
		resource_id: spec.resourceId,
		value: 1,
		apply_target_type: 0,
		platform: "all",
		source_platform: 0,
		category_id: "",
		category_name: "",
		sub_type: "none",
		time_range: null,
	};
}

/** A new `materials.chromas` entry in CapCut's plain-draft shape. */
export function newChromaEntry(props: { readonly [k: string]: unknown }): Obj {
	const color = chromaColorOf(props.chroma_color, undefined) as string;
	return {
		color,
		edge_smooth_value:
			typeof props.chroma_edge === "number"
				? props.chroma_edge
				: CHROMA_DEFAULTS.edge,
		intensity_value:
			typeof props.chroma_strength === "number"
				? props.chroma_strength
				: CHROMA_DEFAULTS.strength,
		shadow_value: 0,
		should_transfer_color: true,
		spill_value: 0,
		type: "chroma",
		version: "v2",
	};
}
