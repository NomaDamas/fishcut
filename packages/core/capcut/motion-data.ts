// CapCut's baked motion on a picture 조각: smart motion (`smart_motion`), object lock (`object_locked`) and motion
// tracking (`video_trackings`), drawn as the core's keyframe columns (goal capcut-render row 38, issue #1353).
// Everything here is a HYPOTHESIS for AC-2 (no CapCut golden yet); the rules are docs/capcut/field-map.md
// "스마트 모션, 개체 고정, 모션 트래킹". In short:
//   - smart motion and object lock keep their move in the draft: `keyframes[]` of {time_offset, position, scale,
//     rotation}. `time_offset` is a source time (the same rule as `common_keyframes`, motion.ts). The values are a
//     change ON TOP of the 조각's own transform: position is added to `clip.transform` (same unit and the same y-up
//     direction), scale multiplies `clip.scale`, rotation (degrees) is added to `clip.rotation`. Outside the first and
//     last keyframe there is no motion. Between keyframes the move is linear. The 조각's own keyframes compose the same
//     way: the own value at each instant, then the motion on top.
//   - motion tracking keeps its boxes in `materials/videoTracking/<id>/data.json` (plain JSON): per frame the box of
//     the tracked object in the tracked video, normalised 0..1 from its top left, `pts` in the tracked video's source
//     time, and the `baseline` box the object was picked on. The follower (`src_segment_id`) keeps its offset from the
//     object as it was at the baseline: its position moves by the box centre's travel since the baseline, in half
//     canvas units through the tracked video's shown size. With `enable_scale` the follower also scales by the box's
//     width ratio to the baseline; a box `angle` (degrees) turns it by the change since the baseline.
// Pure: plain objects in and out, so the reader and the writer (which only checks that nothing changed) share it.
import type { Keyframe } from "../document/types.ts";
import { POSITION_LIMIT } from "../kinds/builtin.ts";
import { evaluateKeyframes } from "../planner/keyframes.ts";
import { draftPathParts } from "./draft/draft-path.ts";
import { textOfContent } from "./mapping.ts";
import { asObj, num, type Obj } from "./obj.ts";

/** The change a motion makes to a picture's placement at one instant (CapCut's y-up direction, scale as a factor). */
export interface MotionDelta {
	readonly dx: number;
	readonly dy: number;
	readonly sx: number;
	readonly sy: number;
	readonly rot: number;
}

/** A motion in a 조각's own time (µs from its start): where it begins and ends and what it does inside. */
export interface Motion {
	readonly from: number;
	readonly to: number;
	/** Key times inside [from, to], ascending. */
	readonly times: readonly number[];
	at(t: number): MotionDelta;
}

const lerp = (a: number, b: number, s: number) => a + (b - a) * s;

interface Sample extends MotionDelta {
	readonly t: number;
}

function motionOf(samples: readonly Sample[]): Motion | undefined {
	if (samples.length === 0) return undefined;
	const s = [...samples].sort((a, b) => a.t - b.t);
	const first = s[0] as Sample;
	const last = s[s.length - 1] as Sample;
	return {
		from: first.t,
		to: last.t,
		times: s.map((k) => k.t),
		at(t) {
			if (t < first.t || t > last.t)
				return { dx: 0, dy: 0, sx: 1, sy: 1, rot: 0 };
			let i = 0;
			while (i + 1 < s.length && (s[i + 1] as Sample).t <= t) i++;
			const a = s[i] as Sample;
			const b = s[i + 1];
			if (!b || b.t === a.t) return a;
			const u = (t - a.t) / (b.t - a.t);
			return {
				dx: lerp(a.dx, b.dx, u),
				dy: lerp(a.dy, b.dy, u),
				sx: lerp(a.sx, b.sx, u),
				sy: lerp(a.sy, b.sy, u),
				rot: lerp(a.rot, b.rot, u),
			};
		},
	};
}

/** Source time -> 조각 time (the rule of motion.ts `timeToCore`). */
export interface TimeFrame {
	readonly source?: { readonly start: number; readonly speed: number };
}
const toLocal = (t: number, f: TimeFrame) =>
	f.source ? (t - f.source.start) / f.source.speed : t;

/**
 * The baked motions of a video entry: smart motion when it is on (`motion_enable`), object lock when it is on
 * (`locked_enable`). Each gives its `keyframes[]` in the 조각's time.
 */
export function bakedMotions(video: unknown, f: TimeFrame): Motion[] {
	const v = asObj(video);
	const out: Motion[] = [];
	for (const [key, on] of [
		["smart_motion", "motion_enable"],
		["object_locked", "locked_enable"],
	] as const) {
		const m = asObj(v?.[key]);
		if (m?.[on] !== true || !Array.isArray(m.keyframes)) continue;
		const samples: Sample[] = [];
		for (const k of m.keyframes) {
			const o = asObj(k);
			const t = num(o?.time_offset);
			const p = asObj(o?.position);
			const sc = asObj(o?.scale);
			if (t === undefined || !p || !sc) continue;
			samples.push({
				t: toLocal(t, f),
				dx: num(p.x) ?? 0,
				dy: num(p.y) ?? 0,
				sx: num(sc.x) ?? 1,
				sy: num(sc.y) ?? 1,
				rot: num(o?.rotation) ?? 0,
			});
		}
		const motion = motionOf(samples);
		if (motion) out.push(motion);
	}
	return out;
}

/** What tracking needs to know of a draft, as plain data (the caller reads the files). */
export interface TrackingInput {
	/** The draft's timeline JSON (`materials`, `tracks`, `canvas_config`). */
	readonly info: unknown;
	/** The JSON of a file in the draft folder by its path relative to the folder, or undefined. */
	readonly readJson?: ((relative: string) => unknown) | undefined;
}

export const TRACKING_NOT_DRAWN =
	"motion tracking has no usable boxes for one or more followers";

/**
 * An entry whose `trackers` list is there and empty follows nothing. CapCut 9.9.0 (`new_version` 195.0.0) saves every
 * sticker an entry with `enable_video_tracking: true` and `trackers: []`, so there is nothing to draw and nothing to
 * report. 9.8.0 and older have no such entry: a sticker's entry has no `enable_video_tracking`, and a tracked one has
 * `trackers` (docs/capcut/field-map.md). An enabled entry with no `trackers` list at all is an unknown shape, and it
 * stays reported.
 */
export function isIdleTracking(
	entry: Readonly<Record<string, unknown>>,
): boolean {
	return Array.isArray(entry.trackers) && entry.trackers.length === 0;
}

interface TrackingResult {
	/** Usable trackers for each follower, in the follower's own time. */
	readonly followers: ReadonlyMap<string, readonly Motion[]>;
	/** An active entry is incomplete if any of its trackers cannot be used. */
	readonly incomplete: ReadonlySet<Obj>;
}

const PLACEHOLDER = /^##_draftpath_placeholder_[^#]*_##\//;

interface SegInfo {
	readonly at: number;
	readonly duration: number;
	readonly srcStart: number;
	readonly speed: number;
	readonly clip: Obj | undefined;
	readonly materialId: string;
}

/**
 * Resolve the same boxes for import and resource classification. A partially usable entry still moves its valid
 * followers, and it reports the unrendered part.
 */
export function resolveTracking(i: TrackingInput): TrackingResult {
	const followers = new Map<string, Motion[]>();
	const incomplete = new Set<Obj>();
	const result = { followers, incomplete };
	const info = asObj(i.info);
	const materials = asObj(info?.materials);
	const entries = materials?.video_trackings;
	if (!Array.isArray(entries) || entries.length === 0) return result;
	const active = entries
		.map(asObj)
		.filter(
			(e): e is Obj => e?.enable_video_tracking === true && !isIdleTracking(e),
		);
	if (active.length === 0) return result;
	const canvas = asObj(info?.canvas_config);
	const cw = num(canvas?.width) ?? 0;
	const ch = num(canvas?.height) ?? 0;
	if (!i.readJson || cw <= 0 || ch <= 0) {
		for (const entry of active) incomplete.add(entry);
		return result;
	}
	const segs = new Map<string, SegInfo>();
	for (const t of Array.isArray(info?.tracks) ? info.tracks : []) {
		const segments = asObj(t)?.segments;
		for (const s of Array.isArray(segments) ? segments : []) {
			const o = asObj(s);
			const id = typeof o?.id === "string" ? o.id : undefined;
			const tr = asObj(o?.target_timerange);
			const src = asObj(o?.source_timerange);
			if (!o || id === undefined || !tr) continue;
			const dur = num(tr.duration) ?? 0;
			const srcDur = num(src?.duration);
			segs.set(id, {
				at: num(tr.start) ?? 0,
				duration: dur,
				srcStart: num(src?.start) ?? 0,
				speed: srcDur !== undefined && dur > 0 ? srcDur / dur : 1,
				clip: asObj(o.clip),
				materialId: typeof o.material_id === "string" ? o.material_id : "",
			});
		}
	}
	const videos = new Map<string, Obj>();
	for (const v of Array.isArray(materials?.videos) ? materials.videos : []) {
		const o = asObj(v);
		if (o && typeof o.id === "string") videos.set(o.id, o);
	}
	const followerAssets = trackingAssets(materials, videos);
	for (const entry of active) {
		const trackers = Array.isArray(entry.trackers) ? entry.trackers : [];
		if (trackers.length === 0) incomplete.add(entry);
		for (const raw of trackers) {
			const t = asObj(raw);
			const followerId =
				typeof t?.src_segment_id === "string" ? t.src_segment_id : "";
			const targetId =
				typeof t?.target_segment_id === "string" ? t.target_segment_id : "";
			const follower = segs.get(followerId);
			const target = segs.get(targetId);
			const file = trackingDataFile(t?.data_path);
			const video = target && videos.get(target.materialId);
			const vw = num(video?.width) ?? 0;
			const vh = num(video?.height) ?? 0;
			if (
				!follower ||
				!target ||
				!followerAssets.has(follower.materialId) ||
				!file ||
				target.speed <= 0 ||
				target.duration <= 0 ||
				follower.duration <= 0 ||
				vw <= 0 ||
				vh <= 0
			) {
				incomplete.add(entry);
				continue;
			}
			const data = asObj(i.readJson(file));
			const motion =
				data &&
				trackMotion({
					data,
					target,
					follower,
					vw,
					vh,
					cw,
					ch,
					scale: entry.enable_scale === true,
				});
			if (motion && motionOverlaps(motion, follower.duration)) {
				const existing = followers.get(followerId);
				if (existing) existing.push(motion);
				else followers.set(followerId, [motion]);
			} else incomplete.add(entry);
		}
	}
	return result;
}

/** Asset shapes that import can place and give motion columns. Asset availability is reported separately. */
function trackingAssets(
	materials: Obj | undefined,
	videos: ReadonlyMap<string, Obj>,
) {
	const ids = new Set<string>();
	for (const [id, video] of videos)
		if (video.type === "video" || video.type === "photo") ids.add(id);
	for (const raw of Array.isArray(materials?.texts) ? materials.texts : []) {
		const text = asObj(raw);
		const content = textOfContent(text?.content);
		if (
			typeof text?.id === "string" &&
			content !== undefined &&
			content.length <= 10_000
		)
			ids.add(text.id);
	}
	for (const raw of Array.isArray(materials?.stickers)
		? materials.stickers
		: []) {
		const sticker = asObj(raw);
		if (
			typeof sticker?.id === "string" &&
			((typeof sticker.unicode === "string" && sticker.unicode !== "") ||
				(typeof sticker.path === "string" &&
					sticker.path !== "" &&
					sticker.sequence_type !== true))
		)
			ids.add(sticker.id);
	}
	return ids;
}

/** A tracker names a directory within the draft, even when the timeline JSON is in Timelines/. */
function trackingDataFile(path: unknown): string | undefined {
	if (typeof path !== "string") return undefined;
	const relative = path.replace(PLACEHOLDER, "");
	return draftPathParts(relative) ? `${relative}/data.json` : undefined;
}

function motionOverlaps(motion: Motion, duration: number): boolean {
	return motion.to >= 0 && motion.from < duration;
}

interface Box {
	readonly pts: number;
	readonly cx: number;
	readonly cy: number;
	readonly w: number;
	readonly angle: number;
}

function boxOf(v: unknown): Box | undefined {
	const o = asObj(v);
	const l = num(o?.left);
	const r = num(o?.right);
	const t = num(o?.top);
	const b = num(o?.bottom);
	const pts = num(o?.pts);
	if (
		l === undefined ||
		r === undefined ||
		t === undefined ||
		b === undefined ||
		pts === undefined ||
		r <= l ||
		b <= t
	)
		return undefined;
	const width = r - l;
	if (!Number.isFinite(width) || !Number.isFinite(b - t)) return undefined;
	return {
		pts,
		cx: l + width / 2,
		cy: t + (b - t) / 2,
		w: width,
		angle: num(o?.angle) ?? 0,
	};
}

function trackMotion(i: {
	data: Obj;
	target: SegInfo;
	follower: SegInfo;
	vw: number;
	vh: number;
	cw: number;
	ch: number;
	scale: boolean;
}): Motion | undefined {
	const boxes = (Array.isArray(i.data.data) ? i.data.data : [])
		.map(boxOf)
		.filter((b): b is Box => b !== undefined)
		.sort((a, b) => a.pts - b.pts);
	if (boxes.length === 0) return undefined;
	const baseline = boxOf(
		Array.isArray(i.data.baseline) ? i.data.baseline[0] : undefined,
	);
	// the reference: the tracked box nearest the baseline's time (the first box when there is no baseline)
	const ref =
		baseline === undefined
			? (boxes[0] as Box)
			: boxes.reduce((a, b) =>
					Math.abs(b.pts - baseline.pts) < Math.abs(a.pts - baseline.pts)
						? b
						: a,
				);
	// the tracked video's shown size in half canvases: contain-fit, then the segment's own scale
	const fit = Math.min(i.cw / i.vw, i.ch / i.vh);
	const sc = asObj(i.target.clip?.scale);
	const shownW = (i.vw * fit * (num(sc?.x) ?? 1)) / i.cw;
	const shownH = (i.vh * fit * (num(sc?.y) ?? 1)) / i.ch;
	const samples = boxes.map((b) => ({
		// source time of the tracked video -> the follower's own time
		t:
			i.target.at +
			(b.pts - i.target.srcStart) / i.target.speed -
			i.follower.at,
		dx: 2 * (b.cx - ref.cx) * shownW,
		dy: -2 * (b.cy - ref.cy) * shownH,
		sx: i.scale ? b.w / ref.w : 1,
		sy: i.scale ? b.w / ref.w : 1,
		rot: b.angle - ref.angle,
	}));
	if (samples.some((sample) => !Object.values(sample).every(Number.isFinite)))
		return undefined;
	return motionOf(samples);
}

/** The placement values a column starts from: the 조각's core props (x, y down-positive; scale; rotation). */
export interface Placed {
	readonly x: number;
	readonly y: number;
	readonly scale_x: number;
	readonly scale_y: number;
	readonly rotation: number;
}

export const MOTION_PROPS = [
	"x",
	"y",
	"scale_x",
	"scale_y",
	"rotation",
] as const;

/**
 * The core columns of a picture 조각 once motions are laid over its own placement and keyframes: at each key time of
 * any motion (and each own keyframe time) the own value, then every motion on top (position added, scale multiplied,
 * rotation added). Each motion's ends get a keyframe one µs outside, at the value without that motion, so nothing
 * moves outside its range. The core's y points down, CapCut's up, so a motion's `dy` is subtracted.
 */
export function composeMotions(
	own: { readonly [prop: string]: readonly Keyframe[] },
	placed: Placed,
	duration: number,
	motions: readonly Motion[],
): { [prop: string]: Keyframe[] } | string {
	const live = motions.filter((m) => motionOverlaps(m, duration));
	if (live.length === 0) return { ...own } as { [prop: string]: Keyframe[] };
	const times = new Set<number>([0, duration]);
	for (const col of Object.values(own)) for (const k of col) times.add(k.at_us);
	for (const m of live) {
		for (const t of m.times) times.add(Math.round(t));
		times.add(Math.round(m.from) - 1);
		times.add(Math.round(m.to) + 1);
	}
	const sorted = [...times]
		.filter((t) => t >= 0 && t <= duration)
		.sort((a, b) => a - b);
	const ownAt = (prop: (typeof MOTION_PROPS)[number], t: number) => {
		const col = own[prop];
		return col && col.length > 0 ? evaluateKeyframes(col, t) : placed[prop];
	};
	const out: { [prop: string]: Keyframe[] } = {};
	for (const p of MOTION_PROPS) out[p] = [];
	for (const t of sorted) {
		let x = ownAt("x", t);
		let y = ownAt("y", t);
		let sx = ownAt("scale_x", t);
		let sy = ownAt("scale_y", t);
		let rot = ownAt("rotation", t);
		for (const m of live) {
			const d = m.at(t);
			x += d.dx;
			y -= d.dy;
			sx *= d.sx;
			sy *= d.sy;
			rot += d.rot;
		}
		const at = { x, y, scale_x: sx, scale_y: sy, rotation: rot };
		if (
			Math.abs(x) > POSITION_LIMIT ||
			Math.abs(y) > POSITION_LIMIT ||
			!(sx > 0 && sx <= 100 && sy > 0 && sy <= 100) ||
			Math.abs(rot) > 36000
		)
			return "a value out of range";
		for (const p of MOTION_PROPS)
			(out[p] as Keyframe[]).push({ at_us: t, value: at[p], interp: "linear" });
	}
	return out;
}

/** The placement a picture 조각's core props hold (rest values where a prop is missing). */
export function placementOf(props: { readonly [k: string]: unknown }): Placed {
	const n = (k: string, rest: number) => num(props[k]) ?? rest;
	return {
		x: n("x", 0),
		y: n("y", 0),
		scale_x: n("scale_x", 1),
		scale_y: n("scale_y", 1),
		rotation: n("rotation", 0),
	};
}
