// CapCut keyframes of a picture 조각 (video, photo) <-> the core's keyframe columns (goal capcut-render row 12,
// render bundle 4). The rules and their evidence are docs/capcut/field-map.md "키프레임"; in short:
//   - `common_keyframes[]` holds one entry per property (`property_type`) with a `keyframe_list`; a keyframe value
//     replaces the `clip` value of that property, in the same unit (picture.ts);
//   - a picture keyframe's `time_offset` is a time in the source media: the 조각 shows it at
//     (time_offset - source start) / speed. Keyframes outside the 조각 still shape the move into it;
//   - the move from one keyframe to the next is a cubic bezier in the (time, value) plane: the left keyframe's
//     `right_control` and the right one's `left_control` are handle offsets in µs and value units. A `Line` keyframe
//     has no handle. The core's bezier is the same curve over the span scaled to 0..1.
// Pure: plain objects in and out, so the reader and the writer share every formula.
import type { Keyframe, Segment } from "../document/types.ts";
import type { Json } from "../kernel/index.ts";
import { POSITION_LIMIT } from "../kinds/builtin.ts";
import {
	type Curve,
	type CurvePoint,
	clipColumn,
	curveKeyframes,
	onWholeUs,
} from "../planner/keyframes.ts";
import { derivedId } from "./ids.ts";
import { asObj, num, type Obj } from "./obj.ts";
import { cropEdgesOf, hasCrop } from "./picture.ts";

/** Core keyframe columns the CapCut mapping owns on a picture 조각. */
export const KEYFRAME_PROPS = [
	"x",
	"y",
	"scale_x",
	"scale_y",
	"rotation",
	"opacity",
] as const;
type KeyframeProp = (typeof KEYFRAME_PROPS)[number];

/** CapCut property_type -> the core column it fills. ScaleX alone is CapCut's locked-ratio scale and fills both. */
const PROPERTY: { readonly [type: string]: KeyframeProp } = {
	KFTypePositionX: "x",
	KFTypePositionY: "y",
	KFTypeScaleX: "scale_x",
	KFTypeScaleY: "scale_y",
	KFTypeRotation: "rotation",
	KFTypeAlpha: "opacity",
};
const TYPE_OF: { readonly [prop in KeyframeProp]: string } = {
	x: "KFTypePositionX",
	y: "KFTypePositionY",
	scale_x: "KFTypeScaleX",
	scale_y: "KFTypeScaleY",
	rotation: "KFTypeRotation",
	opacity: "KFTypeAlpha",
};

/** The value bounds the core accepts per column (kinds/builtin.ts VISUAL_FIELDS). */
function inBounds(prop: KeyframeProp, v: number): boolean {
	if (prop === "x" || prop === "y") return Math.abs(v) <= POSITION_LIMIT;
	if (prop === "scale_x" || prop === "scale_y") return v > 0 && v <= 100;
	if (prop === "rotation") return Math.abs(v) <= 36000;
	return v >= 0 && v <= 1;
}

export interface KeyframeFrame {
	/** The 조각's length (µs). */
	readonly duration: number;
	/** Source start (µs) and speed when keyframe times are source times (a picture with a source range). */
	readonly source?: { readonly start: number; readonly speed: number };
	/** The clip is flipped vertically: the core turns the picture 180 degrees more (picture.ts). */
	readonly verticalFlip: boolean;
	/** Why the core cannot hold this 조각's keyframes (a crop, a speed curve), or undefined. */
	readonly blocked?: string;
}

const neg = (v: number) => (v === 0 ? 0 : -v);

function toCore(prop: KeyframeProp, v: number, f: KeyframeFrame): number {
	if (prop === "y") return neg(v);
	if (prop === "rotation") return f.verticalFlip ? v + 180 : v;
	return v;
}
function toCapcut(prop: KeyframeProp, v: number, f: KeyframeFrame): number {
	if (prop === "y") return neg(v);
	if (prop === "rotation") return f.verticalFlip ? v - 180 : v;
	return v;
}

function timeToCore(offset: number, f: KeyframeFrame): number {
	return f.source ? (offset - f.source.start) / f.source.speed : offset;
}
function timeToCapcut(at: number, f: KeyframeFrame): number {
	return f.source ? Math.round(f.source.start + at * f.source.speed) : at;
}

interface RawKey {
	readonly t: number;
	readonly v: number;
	readonly line: boolean;
	readonly lc: { x: number; y: number };
	readonly rc: { x: number; y: number };
}

function controlOf(v: unknown): { x: number; y: number } {
	const o = asObj(v);
	return { x: num(o?.x) ?? 0, y: num(o?.y) ?? 0 };
}

/**
 * One CapCut keyframe list -> a core column in 조각 time (not yet cut to the 조각), or why it cannot be read.
 * Each move is the curve its handles draw (curveKeyframes: one core keyframe, or a few when a handle reaches past
 * the next keyframe in time); a move without handles is linear.
 */
function columnOf(
	list: unknown,
	prop: KeyframeProp,
	f: KeyframeFrame,
): Keyframe[] | string {
	if (!Array.isArray(list)) return "keyframe_list is not a list";
	const raw: RawKey[] = [];
	for (const k of list) {
		const o = asObj(k);
		const t = num(o?.time_offset);
		const vs = o?.values;
		const v = Array.isArray(vs) ? num(vs[0]) : undefined;
		if (t === undefined || v === undefined)
			return "a keyframe without time_offset or value";
		raw.push({
			t,
			v,
			line: o?.curveType === "Line" || o?.curveType === undefined,
			lc: controlOf(o?.left_control),
			rc: controlOf(o?.right_control),
		});
	}
	raw.sort((a, b) => a.t - b.t);
	if (raw.some((k, i) => i > 0 && k.t === (raw[i - 1] as RawKey).t))
		return "two keyframes at one time";
	// the curve in the core's time and value: a time maps by an affine rule, a value by an affine one per prop
	const pt = (t: number, v: number): CurvePoint => [
		timeToCore(t, f),
		toCore(prop, v, f),
	];
	const out: Keyframe[] = [];
	for (let i = 0; i < raw.length; i++) {
		const a = raw[i] as RawKey;
		const b = raw[i + 1];
		if (!b) {
			out.push({
				at_us: timeToCore(a.t, f),
				value: toCore(prop, a.v, f),
				interp: "linear",
			});
			break;
		}
		const rc = a.line ? { x: 0, y: 0 } : a.rc;
		const lc = b.line ? { x: 0, y: 0 } : b.lc;
		const curve: Curve = [
			pt(a.t, a.v),
			pt(a.t + rc.x, a.v + rc.y),
			pt(b.t + lc.x, b.v + lc.y),
			pt(b.t, b.v),
		];
		out.push(
			...(rc.x === 0 && rc.y === 0 && lc.x === 0 && lc.y === 0
				? [
						{
							at_us: curve[0][0],
							value: curve[0][1],
							interp: "linear" as const,
						},
					]
				: curveKeyframes(curve)),
		);
	}
	return out;
}

/** The column on whole µs inside the 조각: cut to [0, duration] when it reaches outside. */
function onGrid(column: readonly Keyframe[], duration: number): Keyframe[] {
	const inside = column.every((k) => k.at_us >= 0 && k.at_us <= duration);
	return inside ? onWholeUs(column) : clipColumn(column, 0, duration);
}

export interface KeyframesRead {
	/** Core columns by prop (empty when the 조각 has none the core holds). */
	readonly columns: { [prop: string]: Keyframe[] };
	/** CapCut keyframes the core does not draw (kept in the 조각's fields). */
	readonly notes: string[];
}

/** A 조각's `common_keyframes` -> core columns cut to the 조각, and notes for what stays undrawn. */
export function keyframesOf(raw: unknown, f: KeyframeFrame): KeyframesRead {
	const entries = Array.isArray(raw) ? raw : [];
	const columns: { [prop: string]: Keyframe[] } = {};
	const notes: string[] = [];
	const types = new Set(
		entries.map((e) => asObj(e)?.property_type).filter((t) => t !== undefined),
	);
	for (const e of entries) {
		const o = asObj(e);
		const type = typeof o?.property_type === "string" ? o.property_type : "";
		const list = o?.keyframe_list;
		if (Array.isArray(list) && list.length === 0) continue;
		const prop = PROPERTY[type];
		if (!prop) {
			notes.push(
				`keyframes of ${type || "an unnamed property"} are not drawn yet`,
			);
			continue;
		}
		if (f.blocked) {
			notes.push(`keyframes of ${type} are not drawn (${f.blocked})`);
			continue;
		}
		const col = columnOf(list, prop, f);
		if (typeof col === "string") {
			notes.push(`keyframes of ${type} are not drawn (${col})`);
			continue;
		}
		const cut = onGrid(col, f.duration);
		if (!cut.every((k) => inBounds(prop, k.value))) {
			notes.push(`keyframes of ${type} are not drawn (a value out of range)`);
			continue;
		}
		if (
			cut.some((k, i) => i > 0 && k.at_us <= (cut[i - 1] as Keyframe).at_us)
		) {
			notes.push(
				`keyframes of ${type} are not drawn (two keyframes on one µs)`,
			);
			continue;
		}
		columns[prop] = cut;
		if (prop === "scale_x" && !types.has("KFTypeScaleY")) columns.scale_y = cut;
	}
	return { columns, notes };
}

const close = (a: number, b: number) =>
	Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

function sameColumn(
	a: readonly Keyframe[],
	b: readonly Keyframe[],
	slack = 0,
): boolean {
	return (
		a.length === b.length &&
		a.every((k, i) => {
			const o = b[i] as Keyframe;
			if (
				Math.abs(k.at_us - o.at_us) > slack ||
				!close(k.value, o.value) ||
				k.interp !== o.interp
			)
				return false;
			if (!k.bezier || !o.bezier) return k.bezier === o.bezier;
			return k.bezier.every((v, j) => close(v, o.bezier?.[j] as number));
		})
	);
}

/** Whether two sets of columns draw the same (values up to rounding). */
export function sameColumns(
	a: { readonly [prop: string]: readonly Keyframe[] },
	b: { readonly [prop: string]: readonly Keyframe[] },
	slack = 0,
): boolean {
	const ka = Object.keys(a).sort();
	const kb = Object.keys(b).sort();
	return (
		ka.length === kb.length &&
		ka.every((k, i) => k === kb[i] && sameColumn(a[k] ?? [], b[k] ?? [], slack))
	);
}

/** The keyframe columns of KEYFRAME_PROPS a core 조각 has. */
export function mappedColumns(keyframes: unknown): {
	[prop: string]: Keyframe[];
} {
	const k = asObj(keyframes) ?? {};
	const out: { [prop: string]: Keyframe[] } = {};
	for (const p of KEYFRAME_PROPS)
		if (Array.isArray(k[p]) && (k[p] as Json[]).length > 0)
			out[p] = k[p] as unknown as Keyframe[];
	return out;
}

/** A keyframe as CapCut writes one (id, time and value filled in per keyframe). */
const NEW_KEYFRAME: Obj = {
	id: "",
	curveType: "Line",
	time_offset: 0,
	left_control: { x: 0, y: 0 },
	right_control: { x: 0, y: 0 },
	values: [],
	string_value: "",
	graphID: "",
};

/**
 * Core columns -> the 조각's `common_keyframes`, built on the base list: entries of properties the core does not
 * map stay as they were, keyframe ids stay where a keyframe keeps its time. Returns why it cannot be written
 * instead (a hold curve, a 조각 whose keyframes the core does not hold).
 */
export function commonKeyframesOf(
	columns: { readonly [prop: string]: readonly Keyframe[] },
	base: unknown,
	f: KeyframeFrame,
	segmentId: string,
): Json[] | string {
	if (f.blocked) return `keyframes cannot be written (${f.blocked})`;
	const entries = (Array.isArray(base) ? base : []).map((e) => asObj(e) ?? {});
	const baseOf = new Map<string, Obj>();
	for (const e of entries)
		if (typeof e.property_type === "string") baseOf.set(e.property_type, e);
	// locked ratio: one ScaleX column when both scales move together and the base had no ScaleY
	const sx = columns.scale_x;
	const sy = columns.scale_y;
	const uniform =
		sx !== undefined &&
		sy !== undefined &&
		sameColumn(sx, sy) &&
		!baseOf.has("KFTypeScaleY");
	if ((sx === undefined) !== (sy === undefined))
		return "scale keyframes need both scale_x and scale_y columns (CapCut's ScaleX alone scales both)";
	const written = new Map<string, Obj>();
	for (const prop of KEYFRAME_PROPS) {
		const col = columns[prop];
		if (!col || col.length === 0) continue;
		if (prop === "scale_y" && uniform) continue;
		if (col.some((k) => k.interp === "hold"))
			return `${prop}: a hold keyframe has no CapCut curve`;
		const type = TYPE_OF[prop];
		const be = baseOf.get(type);
		const oldKeys = new Map<number, Obj>();
		for (const k of Array.isArray(be?.keyframe_list) ? be.keyframe_list : []) {
			const o = asObj(k);
			const t = num(o?.time_offset);
			if (o && t !== undefined) oldKeys.set(t, o);
		}
		// a source time on the µs grid moves by up to 1 / speed µs: an old keyframe within that is the same keyframe and
		// keeps its time (and so its id and its keys)
		const slack = f.source ? Math.ceil(1 / f.source.speed) : 0;
		const olds = [...oldKeys.keys()];
		const times = col.map((k) => {
			const t = timeToCapcut(k.at_us, f);
			if (oldKeys.has(t) || slack === 0) return t;
			let best: number | undefined;
			for (const o of olds)
				if (
					Math.abs(o - t) <= slack &&
					(best === undefined || Math.abs(o - t) < Math.abs(best - t))
				)
					best = o;
			return best ?? t;
		});
		const values = col.map((k) => toCapcut(prop, k.value, f));
		const list: Obj[] = times.map((t, i) => {
			// an old keyframe keeps its keys (and their spelling); a new one takes CapCut's full shape
			const shape = oldKeys.get(t) ?? NEW_KEYFRAME;
			const k: Obj = {
				...shape,
				id:
					typeof shape.id === "string" && shape !== NEW_KEYFRAME
						? shape.id
						: derivedId("keyframe", segmentId, type, String(t)),
				curveType: "Line",
				time_offset: t,
				values: [values[i] as number],
			};
			if ("left_control" in shape) k.left_control = { x: 0, y: 0 };
			if ("right_control" in shape) k.right_control = { x: 0, y: 0 };
			return k;
		});
		for (let i = 0; i + 1 < col.length; i++) {
			const k = col[i] as Keyframe;
			if (k.interp !== "bezier" || !k.bezier) continue;
			const dt = (times[i + 1] as number) - (times[i] as number);
			const dv = (values[i + 1] as number) - (values[i] as number);
			const [x1, y1, x2, y2] = k.bezier;
			const a = list[i] as Obj;
			const b = list[i + 1] as Obj;
			a.right_control = { x: x1 * dt, y: y1 * dv };
			b.left_control = { x: (x2 - 1) * dt, y: (y2 - 1) * dv };
			a.curveType = "FreeCurveInOut";
			b.curveType = "FreeCurveInOut";
		}
		written.set(type, {
			...(be ?? {}),
			id:
				typeof be?.id === "string"
					? be.id
					: derivedId("keyframes", segmentId, type),
			material_id: typeof be?.material_id === "string" ? be.material_id : "",
			property_type: type,
			keyframe_list: list,
		});
	}
	// a mapped property the reader did not take from the base (a value out of range, two keyframes on one µs ...) is not
	// the core's to delete: its entry stays unless the core now writes that property
	const readFromBase = keyframesOf(base, f).columns;
	const out: Json[] = [];
	for (const e of entries) {
		const type = typeof e.property_type === "string" ? e.property_type : "";
		const prop = PROPERTY[type];
		if (!prop) out.push(e);
		else if (written.has(type)) {
			out.push(written.get(type) as Obj);
			written.delete(type);
		} else if (!(prop in readFromBase)) out.push(e);
	}
	for (const e of written.values()) out.push(e);
	// what the reader makes of it must be what the core holds
	const back = keyframesOf(out, f);
	const want: { [prop: string]: readonly Keyframe[] } = {};
	for (const p of KEYFRAME_PROPS)
		if (columns[p]?.length) want[p] = columns[p] as Keyframe[];
	// a source time on the µs grid can move the 조각 time by up to 1 / speed µs
	const slack = f.source ? Math.ceil(1 / f.source.speed) : 0;
	if (!sameColumns(back.columns, want, slack))
		return "the keyframes do not survive CapCut's spelling (a time between µs at this speed, or a flat curve with a shape)";
	return out;
}

/** The frame a picture 조각's keyframes are read and written in: its length, source range, flip and crop. */
export function keyframeFrame(i: {
	readonly clip: unknown;
	readonly crop: unknown;
	readonly duration: number;
	/** Source range (µs) of a 조각 that plays media, undefined for one without. */
	readonly source?: { readonly start: number; readonly duration: number };
}): KeyframeFrame {
	const flip = asObj(asObj(i.clip)?.flip);
	const crop = cropEdgesOf(i.crop);
	const blocked =
		typeof crop === "string" || hasCrop(crop) ? "a cropped picture" : undefined;
	return {
		duration: i.duration,
		...(i.source && i.duration > 0
			? {
					source: {
						start: i.source.start,
						speed: i.source.duration / i.duration,
					},
				}
			: {}),
		verticalFlip: flip?.vertical === true,
		...(blocked ? { blocked } : {}),
	};
}

/** The 조각 with the mapped keyframe columns replaced by `columns`; its other columns stay. */
export function withColumns(
	segment: Segment,
	columns: { readonly [prop: string]: readonly Keyframe[] },
): Segment {
	const rest: { [prop: string]: readonly Keyframe[] } = {};
	for (const [p, c] of Object.entries(segment.keyframes ?? {}))
		if (!(KEYFRAME_PROPS as readonly string[]).includes(p)) rest[p] = c;
	const all = { ...rest, ...columns };
	const { keyframes: _k, ...base } = segment;
	return Object.keys(all).length > 0 ? { ...base, keyframes: all } : base;
}
