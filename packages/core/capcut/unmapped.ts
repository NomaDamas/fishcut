// What the core does not read, draw or write yet because no CapCut draft seen so far shows the shape (goal
// capcut-render row 45, #1309). The classifier (resources.ts), the import (to-document.ts), the writer
// (from-document.ts) and `./fishcut capcut` use these reasons and this test, so they cannot disagree; docs/capcut/
// field-map.md ("표본 대기") says what sample would settle each one.

import { frameDurationCeilUs } from "../document/canvas.ts";
import { CompoundKind } from "../kinds/builtin.ts";
import { lookProps } from "./look.ts";
import {
	asInt,
	asObj,
	audioPanningOf,
	audioPropsOf,
	canvasOf,
	isMainTrack,
	isObj,
	type Obj,
	readAudioFields,
} from "./mapping.ts";
import { jsonEquals } from "./namespace.ts";
import { pictureProps } from "./picture.ts";

/** A speed curve (the core's `keyframes.speed`, `segment.set_speed_curve`) cannot be written. */
export const SPEED_CURVE_UNMAPPED =
	"the core speed curve does not match the two-ended CapCut 9.8 speed curve with its fixed interpolation";

/** A draft's speed curve: the classifier's reason, and the import's `undrawn` note (with `not-supported: `). */
export const SPEED_CURVE_NOT_READ =
	"unrecognized CapCut speed-curve points or timing: the 조각 plays at its mean speed";

/** The writer's refusal for a 조각 whose draft entry holds a speed curve. */
export const SPEED_CURVE_KEPT =
	"the 조각 has an unrecognized CapCut speed curve, so its range, length and curve cannot be changed";

/** A draft's reversed 조각 (`segment.reverse`, `videos.reverse_path`). */
export const REVERSE_NOT_DRAWN =
	"reverse needs the local reversed file of a silent video used only backwards";

/**
 * A compound 조각 (`materials.drafts`, `type: combination`) is read (#1368): the entry's `draft` becomes the inner
 * timeline of a core 복합 조각 and is drawn. The classifier's verdict for the entry; its inner resources are classified
 * on their own with the `drafts/` prefix.
 */
export const COMPOUND_DRAWN =
	"compound 조각: the inner draft is read into a nested timeline and drawn";

/** The classifier's verdict for a drawn compound 조각's picture entry (`videos`, empty path, `extra_type_option: 2`). */
export const COMPOUND_PICTURE =
	"the picture entry of a compound 조각 has no file: it is drawn from the inner draft";

/** The classifier's verdict for a drafts entry no 조각 uses (CapCut draws nothing for it either). */
export const COMPOUND_UNUSED =
	"no 조각 uses this compound entry: nothing to draw";

/** Why a compound 조각 stays kind capcut: its inner draft cannot become a nested timeline. */
export const COMPOUND_NOT_READ = "compound 조각's inner draft is not read";

/**
 * Why a compound 조각 stays kind capcut: it carries something the planner does not apply to a whole inner timeline
 * alike in picture and sound (a crop, colour, mask, background fill, 혼합 모드, fade, 음량 맞춤, a reversed play).
 */
export const COMPOUND_LOOK_NOT_DRAWN =
	"compound 조각 with a crop, colour, mask, background fill, fade or 음량 맞춤 is not drawn yet";

/** Compound 조각 inside compound 조각 are read this deep at most (planner/compound.ts draws as deep). */
export const COMPOUND_READ_DEPTH = 8;

const COMPOUND_FIELDS = new Set(Object.keys(new CompoundKind().segmentFields));

/** One 조각 of a draft as the compound verdict reads it: raw CapCut JSON, nothing converted yet. */
export interface CompoundSegment {
	/** The 조각 as in the draft. */
	readonly segment: Obj;
	/** The `materials` entry its `material_id` names, and that entry's list. */
	readonly material: { readonly list: string; readonly value: Obj } | undefined;
	/** The entries its `extra_material_refs` name, in order, with their lists. */
	readonly refs: readonly { readonly list: string; readonly value: Obj }[];
	/** On the main video track: its `canvases` entry is its background fill. */
	readonly main: boolean;
	readonly canvas: ReturnType<typeof canvasOf>;
	/** 1 for the draft's own compound 조각, 2 for one inside an inner draft ... */
	readonly depth: number;
	/** The ids the inner draft must not repeat (one id namespace in the core document). */
	readonly taken: ReadonlySet<string>;
}

export type CompoundVerdict =
	| {
			readonly drawn: true;
			readonly entry: Obj;
			/** Every id of the inner draft, nested inner drafts too. */
			readonly ids: readonly string[];
			/** The ids around the inner draft, which its own compound 조각 must not repeat (`compoundVerdicts`). */
			readonly outer: ReadonlySet<string>;
	  }
	| { readonly drawn: false; readonly entry: Obj; readonly reason: string };

/**
 * The one decision whether a compound 조각 becomes a drawn 복합 조각 or stays kind capcut, and why. The classifier
 * (resources.ts), the import (to-document.ts) and the writer (from-document.ts) all ask this function, through
 * `compoundVerdicts`, so their verdicts cannot differ. Undefined when the 조각 is no compound 조각 (no `drafts` entry
 * among its refs, or its material is not a `videos` entry).
 */
export function compoundVerdict(
	c: CompoundSegment,
): CompoundVerdict | undefined {
	const entry = c.refs.find((r) => r.list === "drafts")?.value;
	if (!entry || c.material?.list !== "videos") return undefined;
	const no = (why: string): CompoundVerdict => ({
		drawn: false,
		entry,
		reason: `${COMPOUND_NOT_READ}: ${why}`,
	});
	if (entry.type !== "combination" || !isObj(entry.draft))
		return no("the drafts entry is not a combination that holds a draft");
	if (!c.canvas) return no("draft has no usable canvas_config or fps");
	const picture = c.material.value;
	const w = asInt(picture.width);
	const h = asInt(picture.height);
	const dur = asInt(picture.duration);
	if (w === undefined || h === undefined || dur === undefined)
		return no("the picture entry has no width, height or duration");
	if (w < 1 || h < 1 || dur < 1)
		return no("the picture entry's size or duration is not positive");
	const source = asObj(c.segment.source_timerange);
	const start = asInt(source?.start);
	const duration = asInt(source?.duration);
	if (
		start === undefined ||
		start < 0 ||
		duration === undefined ||
		duration < 1 ||
		!Number.isSafeInteger(start + duration)
	)
		return no("the 조각 has no usable source_timerange");
	if (start + duration > dur + frameDurationCeilUs(c.canvas.fps))
		return no(
			"the source_timerange ends more than one frame past the inner draft",
		);
	if (c.depth > COMPOUND_READ_DEPTH)
		return no(`compound 조각 nested deeper than ${COMPOUND_READ_DEPTH}`);
	const shape = draftShapeProblem(entry.draft);
	if (shape) return no(shape);
	const ids = draftIds(entry.draft, true);
	const clash = ids.find((x) => c.taken.has(x));
	if (clash !== undefined) return no(`the inner draft repeats the id ${clash}`);
	// what the import would put on the 조각 besides its placement and volume (to-document.ts reads the same entries)
	const s = c.segment;
	const all = (list: string) =>
		c.refs.filter((r) => r.list === list).map((r) => r.value);
	const look = (why: string): CompoundVerdict => ({
		drawn: false,
		entry,
		reason: `${COMPOUND_LOOK_NOT_DRAWN} (${why})`,
	});
	if (s.reverse === true) return look("reverse");
	const pic = pictureProps({
		clip: s.clip,
		crop: picture.crop,
		fill: c.main ? all("canvases")[0] : undefined,
		width: w,
		height: h,
		canvasWidth: c.canvas.width,
		canvasHeight: c.canvas.height,
	});
	if ("refused" in pic) return look(pic.refused);
	const colour = lookProps({
		effects: all("effects"),
		mask: all("common_mask")[0],
		hsl: all("hsl")[0],
		enableHsl: s.enable_hsl,
		enableAdjust: s.enable_adjust,
	});
	const sound = audioPropsOf(
		readAudioFields(
			all("audio_fades")[0],
			all("loudnesses")[0],
			s,
			all("audio_pannings")[0],
		),
	);
	const extra = Object.keys({ ...pic.props, ...colour.props, ...sound }).filter(
		(k) => !COMPOUND_FIELDS.has(k),
	);
	if (extra.length > 0) return look(extra.sort().join(", "));
	return { drawn: true, entry, ids, outer: new Set(c.taken) };
}

/** The compound verdicts of one draft (`info`), keyed by 조각 id, picture entry id and drafts entry id. */
export interface CompoundVerdicts {
	readonly bySegment: ReadonlyMap<string, CompoundVerdict>;
	readonly byPicture: ReadonlyMap<string, CompoundVerdict>;
	readonly byEntry: ReadonlyMap<string, CompoundVerdict>;
}

/**
 * Every compound 조각 of a draft in track and 조각 order, each judged by `compoundVerdict`: a drawn one's inner ids are
 * taken for the next (two compound 조각 cannot share inner ids). `depth` is the depth of this draft's own compound 조각
 * (1 for a draft, one more inside an inner draft); `taken` the ids of the drafts around this one. An inner draft's
 * own verdicts take the drawn verdict's `outer`.
 */
export function compoundVerdicts(
	info: unknown,
	depth = 1,
	taken: ReadonlySet<string> = new Set(),
): CompoundVerdicts {
	const bySegment = new Map<string, CompoundVerdict>();
	const byPicture = new Map<string, CompoundVerdict>();
	const byEntry = new Map<string, CompoundVerdict>();
	const used = new Set<string>([...taken, ...draftIds(info, false)]);
	const d = asObj(info);
	const canvas = canvasOf(d?.canvas_config, d?.fps);
	const byId = new Map<string, { list: string; value: Obj }>();
	for (const [list, items] of Object.entries(asObj(d?.materials) ?? {}))
		if (Array.isArray(items))
			for (const it of items) {
				const o = asObj(it);
				if (o && typeof o.id === "string" && !byId.has(o.id))
					byId.set(o.id, { list, value: o });
			}
	const tracks = Array.isArray(d?.tracks) ? d.tracks : [];
	for (const [ti, t] of tracks.entries()) {
		const to = asObj(t);
		const segs = Array.isArray(to?.segments) ? to.segments : [];
		for (const raw of segs) {
			const s = asObj(raw);
			if (!s || typeof s.id !== "string") continue;
			const refs = (
				Array.isArray(s.extra_material_refs) ? s.extra_material_refs : []
			)
				.map((r) => (typeof r === "string" ? byId.get(r) : undefined))
				.filter((r) => r !== undefined);
			const material =
				typeof s.material_id === "string" ? byId.get(s.material_id) : undefined;
			const v = compoundVerdict({
				segment: s,
				material,
				refs,
				main: isMainTrack(ti, to),
				canvas,
				depth,
				taken: used,
			});
			if (!v) continue;
			bySegment.set(s.id, v);
			const pid = material?.value.id;
			if (typeof pid === "string" && !byPicture.has(pid)) byPicture.set(pid, v);
			const eid = v.entry.id;
			if (typeof eid === "string" && !byEntry.has(eid)) byEntry.set(eid, v);
			if (v.drawn) for (const x of v.ids) used.add(x);
		}
	}
	return { bySegment, byPicture, byEntry };
}

/**
 * Why a material entry repeating an earlier id cannot be read, or undefined when it can: CapCut itself writes the same
 * entry more than once into one list (same id, equal content), and the import reads those as one entry kept at every
 * position. An id repeated with other content, or in another list, is refused.
 */
export function repeatedMaterialProblem(
	id: string,
	first: { list: string; value: Obj },
	repeat: { list: string; value: Obj },
): string | undefined {
	if (first.list !== repeat.list)
		return `material id ${id} appears twice, in materials.${first.list} and materials.${repeat.list}`;
	if (!jsonEquals(first.value, repeat.value))
		return `material id ${id} appears twice in materials.${first.list} with different content`;
	return undefined;
}

/**
 * What would stop the import from reading a draft (to-document.ts throws a DraftImportError for each): no id, no
 * canvas or fps, no materials object, an entry without an id or one repeated with other content or in another list, no tracks list, a track or 조각 without its
 * id or times. Undefined when none.
 */
function draftShapeProblem(draft: unknown): string | undefined {
	const d = asObj(draft);
	if (!d) return "draft_info.json is not an object";
	if (typeof d.id !== "string") return "draft has no id";
	if (!canvasOf(d.canvas_config, d.fps))
		return "draft has no usable canvas_config or fps";
	const materials = asObj(d.materials);
	if (!materials) return "draft has no materials object";
	const seen = new Set<string>();
	const firsts = new Map<string, { list: string; value: Obj }>();
	for (const [list, items] of Object.entries(materials)) {
		if (!Array.isArray(items)) continue;
		for (const it of items) {
			const o = asObj(it);
			const id = o?.id;
			if (!o || typeof id !== "string")
				return `materials.${list} holds an entry without an id`;
			const first = firsts.get(id);
			if (first) {
				const why = repeatedMaterialProblem(id, first, { list, value: o });
				if (why) return why;
				continue;
			}
			firsts.set(id, { list, value: o });
			seen.add(id);
		}
	}
	if (!Array.isArray(d.tracks)) return "draft has no tracks list";
	for (const [ti, t] of d.tracks.entries()) {
		const to = asObj(t);
		if (!to || typeof to.id !== "string" || !Array.isArray(to.segments))
			return `tracks[${ti}] is not a track`;
		if (seen.has(to.id)) return `the inner draft repeats the id ${to.id}`;
		seen.add(to.id);
		for (const sraw of to.segments) {
			const so = asObj(sraw);
			const tr = asObj(so?.target_timerange);
			if (
				typeof so?.id !== "string" ||
				asInt(tr?.start) === undefined ||
				asInt(tr?.duration) === undefined
			)
				return `tracks[${ti}] holds a 조각 without id or target_timerange`;
			if (seen.has(so.id)) return `the inner draft repeats the id ${so.id}`;
			seen.add(so.id);
			if (
				so.extra_material_refs !== undefined &&
				so.extra_material_refs !== null &&
				!Array.isArray(so.extra_material_refs)
			)
				return `tracks[${ti}] holds a 조각 whose extra_material_refs is not a list`;
		}
	}
	return undefined;
}

/** The ids of a draft: tracks, 조각 and `materials` entries; with `deep`, the inner drafts' too. */
function draftIds(draft: unknown, deep: boolean): string[] {
	const out: string[] = [];
	const walk = (x: unknown) => {
		const d = asObj(x);
		if (!d) return;
		for (const t of Array.isArray(d.tracks) ? d.tracks : []) {
			const to = asObj(t);
			if (typeof to?.id === "string") out.push(to.id);
			for (const s of Array.isArray(to?.segments) ? to.segments : []) {
				const id = asObj(s)?.id;
				if (typeof id === "string") out.push(id);
			}
		}
		for (const [list, items] of Object.entries(asObj(d.materials) ?? {}))
			for (const it of Array.isArray(items) ? items : []) {
				const o = asObj(it);
				if (typeof o?.id === "string") out.push(o.id);
				if (deep && list === "drafts") walk(o?.draft);
			}
	};
	walk(draft);
	return out;
}

/**
 * A compound cannot be made or newly written: the samples are from older CapCut versions (new_version 169, and a
 * subdraft of 191) than the writer's 9.8.0 shapes. Reading and editing an imported compound 조각 work.
 */
export const COMPOUND_UNMAPPED =
	"the CapCut samples of a compound 조각 are older (new_version 169 and 191) than the 9.8.0 shapes the writer uses, so a new compound 조각 (compound make, a split or a copy) cannot be written yet; a 9.8.0 sample comes first";

/** A draft's unsupported left-right balance or channel choice. */
export const AUDIO_PAN_NOT_READ =
	"this audio balance or channel mapping is not read yet: the sound plays as recorded";

/** A `speeds` entry that is not a constant speed: a `mode` other than 0, or a `curve_speed` with content. */
export function isSpeedCurve(entry: unknown): boolean {
	if (!isObj(entry)) return false;
	const mode = entry.mode;
	if (typeof mode === "number" && mode !== 0) return true;
	const c = entry.curve_speed;
	return Array.isArray(c)
		? c.length > 0
		: isObj(c)
			? Object.keys(c).length > 0
			: false;
}

/** Whether an `audio_pannings` entry has the JSON shape the core maps to `props.pan`. */
function isMappedPanning(entry: unknown): boolean {
	return audioPanningOf(asObj(entry)) !== undefined;
}

/** An unsupported audio balance or channel choice. Default panning is mapped and is not reported. */
export function isPanSet(list: string, entry: unknown): boolean {
	if (list === "audio_pannings") return !isMappedPanning(entry);
	if (list === "audio_balances") return true;
	if (list !== "sound_channel_mappings" || !isObj(entry)) return false;
	const m = entry.audio_channel_mapping;
	return m !== undefined && m !== 0;
}
