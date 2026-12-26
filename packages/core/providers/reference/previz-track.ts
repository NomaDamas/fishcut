// 프리비즈 시간 읽기: what moves in a reference cut, frame by frame. `python/previz_track.py` reads every frame of a cut
// (MediaPipe pose, hands and face) and every few frames its objects (RT-DETR + OWL-ViT boxes); the functions here turn
// that reading into tracks the scene builder (previz-motion.ts) can place in 3D: the real hands (a hand that does not
// connect to a person box is dropped: feet and hands printed on paper read as hands), each object along the cut with
// its box per frame, and the head's turn and the mouth. Pure: nothing here runs a model or reads a file other than the
// track the caller names. Numbers are in `previz-rules.json` (`track`).
import { readFileSync } from "node:fs";
import type { PrevizRules } from "./previz.ts";
import { area, inter, iou, type PrevizDetection } from "./previz-desk.ts";
import propsJson from "./previz-props.json" with { type: "json" };

export const PREVIZ_TRACK_SCHEMA = "fishcut.previz-track";

export type Pt = readonly number[];
export type Box = readonly [number, number, number, number];

export interface TrackHand {
	/** MediaPipe's handedness label (it assumes a mirrored picture; the scene decides sides from geometry). */
	readonly side: string;
	readonly score: number;
	/** 21 landmarks, [x, y, z] with x, y 0..1 of the picture. */
	readonly img: readonly Pt[];
	/** 21 landmarks in metres around the hand's centre. */
	readonly world: readonly Pt[];
}

export interface TrackRow {
	readonly pose: {
		readonly img: readonly Pt[];
		readonly world: readonly Pt[];
	} | null;
	readonly hands: readonly TrackHand[];
	readonly face: {
		readonly pts: Readonly<Record<string, Pt>>;
		readonly bs: Readonly<Record<string, number>>;
		/** 4x4 face transform (MediaPipe's canonical face to camera). */
		readonly mat: readonly (readonly number[])[];
	} | null;
}

export interface TrackSample {
	/** Frame of the cut the detectors read. */
	readonly f: number;
	readonly boxes: readonly (PrevizDetection & {
		readonly open_vocab?: boolean;
	})[];
	readonly surface_color?: string | null;
	readonly wall_color?: string | null;
	/** Share of saturated green pixels in the picture (foliage). */
	readonly green?: number;
	/** Share of sky-blue pixels in the top third. */
	readonly sky?: number;
}

export interface PrevizTrack {
	readonly schema: typeof PREVIZ_TRACK_SCHEMA;
	readonly id: string;
	readonly fps: number;
	readonly frames: number;
	readonly size: readonly [number, number];
	readonly rows: readonly TrackRow[];
	readonly samples: readonly TrackSample[];
}

export function readPrevizTrack(file: string): PrevizTrack {
	const raw = JSON.parse(readFileSync(file, "utf8")) as PrevizTrack;
	if (raw.schema !== PREVIZ_TRACK_SCHEMA)
		throw new Error(`${file}: not a ${PREVIZ_TRACK_SCHEMA} track`);
	return raw;
}

const clamp = (v: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, v));
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
export const boxCentre = (b: Box): readonly [number, number] => [
	(b[0] + b[2]) / 2,
	(b[1] + b[3]) / 2,
];
const grow = (b: Box, m: number): Box => [
	b[0] - m,
	b[1] - m,
	b[2] + m,
	b[3] + m,
];
const dist3 = (a: Pt, b: Pt) =>
	Math.hypot(
		(a[0] ?? 0) - (b[0] ?? 0),
		(a[1] ?? 0) - (b[1] ?? 0),
		(a[2] ?? 0) - (b[2] ?? 0),
	);

/** The detector sample nearest to frame `f`. */
export function nearestSample(
	track: PrevizTrack,
	f: number,
): TrackSample | undefined {
	let best: TrackSample | undefined;
	for (const s of track.samples)
		if (!best || Math.abs(s.f - f) < Math.abs(best.f - f)) best = s;
	return best;
}

// ---- hands ---------------------------------------------------------------------------------------------------------

export interface HandFrame {
	/** Picture spots of the wrist, the middle knuckle, the index and thumb tips and the hand's centre. */
	readonly wrist: readonly [number, number];
	readonly knuckle: readonly [number, number];
	readonly index: readonly [number, number];
	readonly thumb: readonly [number, number];
	readonly center: readonly [number, number];
	readonly box: Box;
	/** 0 open, 1 fist: how far the four fingers curl (fingertip to wrist over knuckle to wrist, in metres). */
	readonly grip: number;
	/** 0..1: the index straight while the others curl. */
	readonly point: number;
	/** Metres per picture width at the hand's depth: the measured hand's real size over its size in the picture (the
	 * least foreshortened of its palm bones). */
	readonly m_per_width: number;
	/** The frame was filled between two measured frames. */
	readonly filled?: boolean;
}

export interface HandTrack {
	/** One entry per frame of the cut; null where the hand is not in the picture. */
	readonly frames: readonly (HandFrame | null)[];
	/** Share of the cut's frames with the hand measured (not filled). */
	readonly share: number;
	/** MediaPipe's label most often seen. */
	readonly label: string;
}

const curl = (world: readonly Pt[], tip: number, knuckle: number) => {
	const w = world[0] ?? [0, 0, 0];
	const k = dist3(world[knuckle] ?? w, w) || 1e-6;
	return dist3(world[tip] ?? w, w) / k;
};

function handFrame(h: TrackHand, aspect: number): HandFrame {
	const xy = (i: number): [number, number] => [
		r4(h.img[i]?.[0] ?? 0),
		r4(h.img[i]?.[1] ?? 0),
	];
	const xs = h.img.map((p) => p[0] ?? 0);
	const ys = h.img.map((p) => p[1] ?? 0);
	const box: Box = [
		Math.min(...xs),
		Math.min(...ys),
		Math.max(...xs),
		Math.max(...ys),
	];
	// a straight finger reaches about twice as far from the wrist as its knuckle; a curled one about as far
	const ratio = (tip: number, k: number) =>
		clamp((2.0 - curl(h.world, tip, k)) / 1.0, 0, 1);
	const others = (ratio(12, 9) + ratio(16, 13) + ratio(20, 17)) / 3;
	const index = ratio(8, 5);
	// metres per picture width: each palm bone's real length over its length in the picture; foreshortening only
	// shortens the picture length, so the smallest ratio is the truest
	const per = [
		[0, 5],
		[0, 17],
		[5, 17],
		[0, 9],
	]
		.map(([a, b]) => {
			const real = dist3(
				h.world[a as number] ?? [0, 0, 0],
				h.world[b as number] ?? [0, 0, 0],
			);
			const pa = h.img[a as number] ?? [0, 0];
			const pb = h.img[b as number] ?? [0, 0];
			const img = Math.hypot(
				(pa[0] ?? 0) - (pb[0] ?? 0),
				((pa[1] ?? 0) - (pb[1] ?? 0)) * aspect,
			);
			return img > 1e-3 ? real / img : Number.POSITIVE_INFINITY;
		})
		.filter(Number.isFinite);
	return {
		wrist: xy(0),
		knuckle: xy(9),
		index: xy(8),
		thumb: xy(4),
		center: [r4((box[0] + box[2]) / 2), r4((box[1] + box[3]) / 2)],
		box,
		grip: r4((others * 3 + index) / 4),
		point: r4(clamp(others - index, 0, 1)),
		m_per_width: r4(per.length ? Math.min(...per) : 0),
	};
}

export type TrackRules = PrevizRules["track"];

/**
 * The cut's real hands as at most two tracks. A measured hand is kept when its score is high enough and its box
 * touches a person box of the nearest detector sample (RT-DETR reads an arm coming in as a person; a foot or a hand
 * printed on a sheet is inside no such box, or inside one but far from the pose's wrists when a body is measured).
 * Hands are given to the track whose last wrist is nearest; short gaps are filled, a track seen in too few frames is
 * dropped.
 */
export function handTracks(track: PrevizTrack, rules: TrackRules): HandTrack[] {
	const r = rules.hand;
	const n = track.rows.length;
	const kept: HandFrame[][] = track.rows.map((row, f) => {
		const persons = (nearestSample(track, f)?.boxes ?? [])
			.filter((b) => b.label === "person" && b.conf >= r.person_min_conf)
			.map((b) => grow(b.box as Box, r.person_margin));
		const wrists =
			row.pose?.img
				.filter((_, i) => i === 15 || i === 16)
				.filter((p) => (p[3] ?? 0) >= r.pose_wrist_min_vis) ?? [];
		return row.hands
			.filter((h) => h.score >= r.min_score)
			.map((x) => handFrame(x, track.size[1] / track.size[0]))
			.filter((h) => {
				const touches = persons.some(
					(p) => inter(h.box, p) >= r.person_min_overlap * area(h.box),
				);
				if (!touches) return false;
				// a body the pose sees has its wrists near its real hands: a hand far from both is not one of them
				if (wrists.length === 2 && r.pose_wrist_max_dist > 0)
					return wrists.some(
						(w) =>
							Math.hypot((w[0] ?? 0) - h.wrist[0], (w[1] ?? 0) - h.wrist[1]) <=
							r.pose_wrist_max_dist,
					);
				return true;
			});
	});
	// assign to two slots by nearest last wrist
	const slots: (HandFrame | null)[][] = [
		new Array(n).fill(null),
		new Array(n).fill(null),
	];
	const labels: Record<string, number>[] = [{}, {}];
	const last: (readonly [number, number] | null)[] = [null, null];
	const d2 = (a: readonly [number, number], b: readonly [number, number]) =>
		Math.hypot(a[0] - b[0], a[1] - b[1]);
	for (let f = 0; f < n; f++) {
		const hs = (kept[f] ?? []).slice(0, 2);
		const row = track.rows[f];
		const labelOf = (h: HandFrame) =>
			row?.hands.find((x) => Math.abs((x.img[0]?.[0] ?? 0) - h.wrist[0]) < 1e-3)
				?.side ?? "?";
		const cost = (slot: number, h: HandFrame) => {
			const l = last[slot];
			return l ? d2(l, h.wrist) : 0.5;
		};
		let order: number[];
		if (hs.length === 2) {
			const a = cost(0, hs[0] as HandFrame) + cost(1, hs[1] as HandFrame);
			const b = cost(0, hs[1] as HandFrame) + cost(1, hs[0] as HandFrame);
			order = a <= b ? [0, 1] : [1, 0];
		} else if (hs.length === 1) {
			// one hand: the slot whose last wrist is nearest; a hand far from the only open slot starts the other one
			const h = hs[0] as HandFrame;
			if (last[0] && last[1]) order = [cost(0, h) <= cost(1, h) ? 0 : 1];
			else if (last[0]) order = [cost(0, h) <= r.new_track_dist ? 0 : 1];
			else if (last[1]) order = [cost(1, h) <= r.new_track_dist ? 1 : 0];
			else order = [0];
		} else order = [];
		hs.forEach((h, i) => {
			const slot = order[i] ?? i;
			const s = slots[slot] as (HandFrame | null)[];
			s[f] = h;
			last[slot] = h.wrist;
			const lab = labelOf(h);
			const tally = labels[slot] as Record<string, number>;
			tally[lab] = (tally[lab] ?? 0) + 1;
		});
	}
	const out: HandTrack[] = [];
	slots.forEach((s, i) => {
		const measured = s.filter(Boolean).length;
		if (measured === 0 || measured / Math.max(1, n) < r.min_share) return;
		const filled = fillGaps(s, r.max_gap);
		const tally = labels[i] ?? {};
		const label =
			Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "?";
		out.push({ frames: smoothHands(filled), share: r4(measured / n), label });
	});
	return out;
}

const lerp2 = (
	a: readonly [number, number],
	b: readonly [number, number],
	t: number,
): [number, number] => [
	r4(a[0] + (b[0] - a[0]) * t),
	r4(a[1] + (b[1] - a[1]) * t),
];

function fillGaps(
	s: readonly (HandFrame | null)[],
	maxGap: number,
): (HandFrame | null)[] {
	const out = [...s];
	let prev = -1;
	for (let f = 0; f < s.length; f++) {
		if (!s[f]) continue;
		if (prev >= 0 && f - prev > 1 && f - prev - 1 <= maxGap) {
			const a = s[prev] as HandFrame;
			const b = s[f] as HandFrame;
			for (let k = prev + 1; k < f; k++) {
				const t = (k - prev) / (f - prev);
				out[k] = {
					wrist: lerp2(a.wrist, b.wrist, t),
					knuckle: lerp2(a.knuckle, b.knuckle, t),
					index: lerp2(a.index, b.index, t),
					thumb: lerp2(a.thumb, b.thumb, t),
					center: lerp2(a.center, b.center, t),
					box: a.box.map(
						(v, j) => v + ((b.box[j] ?? v) - v) * t,
					) as unknown as Box,
					grip: r4(a.grip + (b.grip - a.grip) * t),
					m_per_width: r4(a.m_per_width + (b.m_per_width - a.m_per_width) * t),
					point: r4(a.point + (b.point - a.point) * t),
					filled: true,
				};
			}
		}
		prev = f;
	}
	return out;
}

/** 1-2-1 smoothing of the hand spots (the landmarks jitter by a few pixels from frame to frame). */
function smoothHands(s: readonly (HandFrame | null)[]): (HandFrame | null)[] {
	return s.map((h, f) => {
		const a = s[f - 1];
		const b = s[f + 1];
		if (!h || !a || !b) return h;
		const m = (
			k: "wrist" | "knuckle" | "index" | "thumb" | "center",
		): [number, number] => [
			r4((a[k][0] + 2 * h[k][0] + b[k][0]) / 4),
			r4((a[k][1] + 2 * h[k][1] + b[k][1]) / 4),
		];
		return {
			...h,
			wrist: m("wrist"),
			knuckle: m("knuckle"),
			index: m("index"),
			thumb: m("thumb"),
			center: m("center"),
		};
	});
}

// ---- objects -------------------------------------------------------------------------------------------------------

export type PropKind = keyof typeof propsJson.props;
export const PREVIZ_PROPS = propsJson;

/** The prop library kind a detector label becomes (previz-props.json `labels`), or null for a label no prop takes. */
export function propKindOf(label: string): PropKind | null {
	for (const [kind, p] of Object.entries(propsJson.props))
		if ((p.labels as readonly string[]).includes(label))
			return kind as PropKind;
	return null;
}

export interface ObjectTrack {
	readonly kind: PropKind;
	readonly label: string;
	readonly conf: number;
	readonly color: string | null;
	/** Box per frame of the cut (between samples linear, before the first and after the last held). */
	readonly boxes: readonly Box[];
	/** Samples the object was seen in, over the samples of the cut. */
	readonly share: number;
	/** How far the box centre travels over the cut, in picture widths. */
	readonly travel: number;
}

/**
 * The cut's objects as tracks over its frames: each detector sample's boxes become props (prop library labels; a box
 * inside a larger box of the same kind is a duplicate), linked from sample to sample by kind and overlap or nearness.
 */
export function objectTracks(
	track: PrevizTrack,
	rules: TrackRules,
): ObjectTrack[] {
	const o = rules.object;
	const skip = new Set<string>(o.skip_labels);
	type Hit = {
		f: number;
		box: Box;
		conf: number;
		color: string | null;
		label: string;
	};
	const open: { kind: PropKind; hits: Hit[] }[] = [];
	for (const s of track.samples) {
		// a big flat thing RT-DETR calls a laptop or a book while OWL-ViT sees a tablet or notebook there is a tablet
		const relabeled = s.boxes.map((b) => {
			for (const rl of o.relabel)
				if (
					(rl.from as readonly string[]).includes(b.label) &&
					b.box[2] - b.box[0] >= rl.min_width &&
					s.boxes.some(
						(x) =>
							x.open_vocab &&
							(rl.with as readonly string[]).includes(x.label) &&
							iou(x.box as Box, b.box as Box) >= rl.min_iou,
					)
				)
					return { ...b, label: rl.to };
			return b;
		});
		const cands = relabeled
			.filter(
				(b) =>
					!skip.has(b.label) &&
					b.conf >= (b.open_vocab ? 0 : o.min_conf) &&
					propKindOf(b.label) !== null,
			)
			.sort((a, b) => b.conf - a.conf);
		const taken: { kind: PropKind; box: Box }[] = [];
		for (const b of cands) {
			const kind = propKindOf(b.label) as PropKind;
			const box = b.box as Box;
			if (
				taken.some(
					(t) =>
						iou(t.box, box) > o.dup_iou ||
						(t.kind === kind && inter(t.box, box) >= o.dup_contain * area(box)),
				)
			)
				continue;
			taken.push({ kind, box });
			const hit: Hit = {
				f: s.f,
				box,
				conf: b.conf,
				color: b.color ?? null,
				label: b.label,
			};
			// the open track of the same kind this box continues
			let best: (typeof open)[number] | null = null;
			let bestScore = 0;
			for (const t of open) {
				if (t.kind !== kind) continue;
				const prev = t.hits[t.hits.length - 1] as Hit;
				if (prev.f === s.f) continue;
				const [ax, ay] = boxCentre(prev.box);
				const [bx, by] = boxCentre(box);
				const near = Math.hypot(ax - bx, ay - by);
				const score = Math.max(
					iou(prev.box, box),
					near <= o.link_dist ? 1 - near / o.link_dist : 0,
				);
				if (
					score > bestScore &&
					(iou(prev.box, box) >= o.link_iou || near <= o.link_dist)
				) {
					best = t;
					bestScore = score;
				}
			}
			if (best) best.hits.push(hit);
			else open.push({ kind, hits: [hit] });
		}
	}
	const samples = Math.max(1, track.samples.length);
	const n = track.rows.length;
	const out: ObjectTrack[] = [];
	for (const t of open) {
		const share = t.hits.length / samples;
		if (share < o.min_share && samples > 2) continue;
		const boxes: Box[] = [];
		for (let f = 0; f < n; f++) {
			const after = t.hits.findIndex((h) => h.f >= f);
			const a = after <= 0 ? t.hits[Math.max(0, after)] : t.hits[after - 1];
			const b = after < 0 ? t.hits[t.hits.length - 1] : t.hits[after];
			if (!a || !b) continue;
			const tt = b.f === a.f ? 0 : clamp((f - a.f) / (b.f - a.f), 0, 1);
			boxes.push(
				a.box.map((v, j) =>
					r4(v + ((b.box[j] ?? v) - v) * tt),
				) as unknown as Box,
			);
		}
		let travel = 0;
		for (let f = 1; f < boxes.length; f++) {
			const [ax, ay] = boxCentre(boxes[f - 1] as Box);
			const [bx, by] = boxCentre(boxes[f] as Box);
			travel += Math.hypot(bx - ax, by - ay);
		}
		const colors = t.hits.map((h) => h.color).filter((c): c is string => !!c);
		const best = [...t.hits].sort((a, b) => b.conf - a.conf)[0] as Hit;
		out.push({
			kind: t.kind,
			label: best.label,
			conf: best.conf,
			color: colors[Math.floor(colors.length / 2)] ?? null,
			boxes,
			share: r4(share),
			travel: r4(travel),
		});
	}
	// two tracks of one kind on the same spot are one thing seen twice (a box and a box inside it)
	const mean = (t: ObjectTrack): Box => {
		const k = t.boxes.length || 1;
		return [0, 1, 2, 3].map(
			(j) => t.boxes.reduce((sum, b) => sum + (b[j] ?? 0), 0) / k,
		) as unknown as Box;
	};
	const ranked = out.sort((a, b) => b.share * b.conf - a.share * a.conf);
	const kept: ObjectTrack[] = [];
	for (const t of ranked) {
		const m = mean(t);
		if (
			kept.some(
				(k) =>
					k.kind === t.kind &&
					(iou(mean(k), m) > o.dup_iou ||
						inter(mean(k), m) >= o.dup_contain * area(m)),
			)
		)
			continue;
		kept.push(t);
	}
	return kept.slice(0, o.max);
}

// ---- head ----------------------------------------------------------------------------------------------------------

export interface HeadFrame {
	/** Degrees: yaw + turns to the person's left (as seen by the camera), pitch + looks down, roll + leans right. */
	readonly yaw: number;
	readonly pitch: number;
	readonly roll: number;
	/** 0..1 mouth opening (Face Landmarker `jawOpen`), null without a face. */
	readonly jaw: number | null;
	/** Mid-point of the eyes and the eye-corner span (picture widths), null without a face. */
	readonly eyes: readonly [number, number, number] | null;
	readonly from: "face" | "pose" | "none";
}

/** Head turn per frame: the Face Landmarker transform when a face is seen, else the nose against the ears of the pose. */
export function headFrames(track: PrevizTrack): HeadFrame[] {
	const [w, h] = track.size;
	const aspect = h / w;
	return track.rows.map((row) => {
		const f = row.face;
		if (f) {
			const m = f.mat;
			const m00 = m[0]?.[2] ?? 0;
			const m22 = m[2]?.[2] ?? 1;
			const m12 = m[1]?.[2] ?? 0;
			const m10 = m[1]?.[0] ?? 0;
			const m11 = m[1]?.[1] ?? 1;
			const el = f.pts.eye_l ?? [0, 0];
			const er = f.pts.eye_r ?? [0, 0];
			return {
				yaw: r4((Math.atan2(m00, m22) * 180) / Math.PI),
				pitch: r4((Math.asin(clamp(-m12, -1, 1)) * 180) / Math.PI),
				roll: r4((Math.atan2(m10, m11) * 180) / Math.PI),
				jaw: r4(f.bs.jawOpen ?? 0),
				eyes: [
					r4(((el[0] ?? 0) + (er[0] ?? 0)) / 2),
					r4(((el[1] ?? 0) + (er[1] ?? 0)) / 2),
					r4(
						Math.hypot(
							(el[0] ?? 0) - (er[0] ?? 0),
							((el[1] ?? 0) - (er[1] ?? 0)) * aspect,
						),
					),
				],
				from: "face",
			};
		}
		const p = row.pose?.img;
		if (p && (p[0]?.[3] ?? 0) > 0.5) {
			const nose = p[0] as Pt;
			const le = p[7] as Pt;
			const re = p[8] as Pt;
			const mid = ((le[0] ?? 0) + (re[0] ?? 0)) / 2;
			const span = Math.abs((le[0] ?? 0) - (re[0] ?? 0)) || 1e-3;
			const earsY = ((le[1] ?? 0) + (re[1] ?? 0)) / 2;
			return {
				yaw: r4(clamp(((nose[0] ?? 0) - mid) / span, -1, 1) * 60),
				pitch: r4(clamp(((nose[1] ?? 0) - earsY) / span, -1, 1) * 45),
				roll: r4(
					(Math.atan2(
						((le[1] ?? 0) - (re[1] ?? 0)) * aspect,
						(le[0] ?? 0) - (re[0] ?? 0),
					) *
						180) /
						Math.PI,
				),
				jaw: null,
				eyes: null,
				from: "pose",
			};
		}
		return { yaw: 0, pitch: 0, roll: 0, jaw: null, eyes: null, from: "none" };
	});
}

// ---- what moves ----------------------------------------------------------------------------------------------------

export interface TrackMotion {
	/** Summed travel of the hands' wrists over the cut, in picture widths. */
	readonly hands: number;
	/** Summed travel of the objects' box centres. */
	readonly objects: number;
	/** Range of the head's yaw and pitch over the cut (degrees). */
	readonly head_deg: number;
	/** Summed travel of the pose's shoulders' midpoint. */
	readonly body: number;
}

export function trackMotion(
	track: PrevizTrack,
	hands: readonly HandTrack[],
	objects: readonly ObjectTrack[],
	heads: readonly HeadFrame[],
): TrackMotion {
	let hm = 0;
	for (const h of hands)
		for (let f = 1; f < h.frames.length; f++) {
			const a = h.frames[f - 1];
			const b = h.frames[f];
			if (a && b)
				hm += Math.hypot(b.wrist[0] - a.wrist[0], b.wrist[1] - a.wrist[1]);
		}
	const seen = heads.filter((x) => x.from !== "none");
	const range = (k: "yaw" | "pitch") =>
		seen.length
			? Math.max(...seen.map((x) => x[k])) - Math.min(...seen.map((x) => x[k]))
			: 0;
	let body = 0;
	let prev: [number, number] | null = null;
	for (const row of track.rows) {
		const p = row.pose?.img;
		const cur: [number, number] | null =
			p && (p[11]?.[3] ?? 0) > 0.6 && (p[12]?.[3] ?? 0) > 0.6
				? [
						((p[11]?.[0] ?? 0) + (p[12]?.[0] ?? 0)) / 2,
						((p[11]?.[1] ?? 0) + (p[12]?.[1] ?? 0)) / 2,
					]
				: null;
		if (cur && prev) body += Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
		prev = cur;
	}
	return {
		hands: r4(hm),
		objects: r4(objects.reduce((s, o) => s + o.travel, 0)),
		head_deg: r4(Math.max(range("yaw"), range("pitch"))),
		body: r4(body),
	};
}
