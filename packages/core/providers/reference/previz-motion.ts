// 프리비즈 장면 (scene schema `fishcut.previz-scene`): one reference cut, read frame by frame (previz-track.ts), as a
// CozyClay scene that moves for the cut's whole length. Pure: the same shot, track and rules always give the same scene;
// nothing here runs the studio (stage3d/cozyclay/previz_job.py carries the scene out) and no reference pixel is used.
//
// What the scene holds:
// - a pinhole camera like a phone's (rules `scene.camera`), pitched down at the desk by the pitch table, placed so the
//   props are their real size in the picture; it drifts smoothly when rea-video calls the cut handheld, and for a selfie
//   it keeps the face where the reference has it (a `solve: "face"` directive the program side resolves on the rig);
// - props from the prop library (previz-props.json) at their measured spots on the desk, keyed along their tracks, a
//   held one riding its hand;
// - a person (CozyClay's current X Bot rig) seated where the reference's person sits, or, for a cut with hands but no person,
//   behind the camera (the person filming their own hands), with wrists keyed to the measured hands, fingers from the
//   measured curl, head turns from the face or the pose;
// - a room or an outdoor background from cues (wall colour, a window, sky, foliage).
// The kinds of cut: `selfie` (a face fills the picture), `person` (a person in the picture at a desk), `hands` (hands but
// no person), `objects` (neither). Every number is in previz-rules.json (`motion`, `desk`, `track`, `scene`) and the prop library
// previz-props.json.
import type { RecordShot } from "./analysis-record.ts";
import {
	PREVIZ_RULES,
	type PrevizRules,
	type PrevizStage,
	previzFrames,
	previzMotion,
	type Vec3,
} from "./previz.ts";
import { add, dot, PinholeCamera, scale, sub, unit } from "./previz-camera.ts";
import { readPrevizScan } from "./previz-desk.ts";
import {
	type Box,
	boxCentre,
	type HandFrame,
	type HandTrack,
	handTracks,
	headFrames,
	nearestSample,
	type ObjectTrack,
	objectTracks,
	PREVIZ_PROPS,
	type PrevizTrack,
	type PropKind,
	type TrackMotion,
	trackMotion,
} from "./previz-track.ts";

export const PREVIZ_SCENE_SCHEMA = "fishcut.previz-scene";

export type PrevizCutKind = "selfie" | "person" | "hands" | "objects";

type Part = { readonly [k: string]: unknown };
export interface MotionKey {
	readonly f: number;
	readonly set: { readonly [channel: string]: unknown };
	readonly step?: readonly string[];
}

export interface PrevizMotionScene {
	readonly schema: typeof PREVIZ_SCENE_SCHEMA;
	readonly shot_id: string;
	readonly frames: number;
	readonly fps: number;
	readonly w: number;
	readonly h: number;
	readonly aspect: string;
	readonly stage: {
		readonly preset: string;
		readonly set: { readonly [k: string]: unknown };
	};
	readonly blocks: readonly {
		readonly name: string;
		readonly position: Vec3;
		readonly scale: Vec3;
		readonly rot_deg?: Vec3;
		readonly color: string;
		readonly material?: string;
		readonly glow?: number;
	}[];
	readonly props: readonly {
		readonly name: string;
		readonly kind: PropKind;
		readonly recipe: readonly Part[];
		/** Where the recipe's bounds stand (x/z centre, bottom) at frame 0. */
		readonly position: Vec3;
		readonly yaw_deg: number;
		readonly scale?: Vec3;
		readonly attach?: {
			readonly character: string;
			readonly bone: string;
			readonly local: Vec3;
			readonly local_rot: Vec3;
		};
	}[];
	readonly characters: readonly {
		readonly id: string;
		readonly model: string;
		readonly position: Vec3;
		readonly yaw_deg: number;
		readonly tint: string;
		readonly hidden?: boolean;
		readonly seat?: {
			readonly position: Vec3;
			readonly size: Vec3;
			readonly yaw_deg: number;
			readonly color: string;
		};
		readonly dress: readonly {
			readonly name: string;
			readonly recipe: readonly Part[];
			readonly bone: string;
			readonly local: Vec3;
		}[];
		readonly motion: {
			readonly keys: readonly MotionKey[];
			readonly channels?: readonly string[];
			readonly visible?: { readonly [name: string]: string };
			/** Keys of props this character's take moves: {prop name: [{f, pos}]}. */
			readonly object_keys?: {
				readonly [name: string]: readonly {
					readonly f: number;
					readonly pos: Vec3;
				}[];
			};
		};
	}[];
	readonly camera: {
		readonly fov_deg: number;
		readonly keys: readonly {
			readonly frame: number;
			readonly position: Vec3;
			readonly look: Vec3;
		}[];
		readonly solve?: {
			readonly kind: "face";
			readonly character: string;
			readonly pitch_deg: number;
			readonly yaw_deg: number;
			readonly eye_up: number;
			readonly eye_fwd: number;
			readonly smooth: number;
			readonly targets: readonly {
				readonly frame: number;
				readonly u: number;
				readonly v: number;
				readonly depth: number;
				readonly head_yaw_deg: number;
			}[];
		};
	};
	/** Where the rig's bones must land in the picture (the reference's measured spots), for the program's report. */
	readonly checks: readonly {
		readonly character: string;
		readonly bone: string;
		readonly frame: number;
		readonly u: number;
		readonly v: number;
	}[];
	readonly plan: {
		readonly kind: PrevizCutKind;
		readonly hands: number;
		readonly objects: readonly {
			readonly kind: string;
			readonly label: string;
			readonly held: boolean;
			readonly moves: boolean;
			readonly action?: PrevizInteractionKind;
			readonly hand?: "l" | "r";
			readonly confidence?: number;
			readonly evidence?: string;
		}[];
		readonly motion: TrackMotion;
		readonly camera: {
			readonly pitch_deg: number;
			readonly frame_width_m: number;
			readonly handheld: boolean;
		};
		readonly background: "room" | "window" | "outdoor";
	};
}

export interface PrevizMotionOptions {
	readonly fps: number;
	readonly frames: number;
	readonly rules?: PrevizRules;
	/** Seconds of the cut's beats (strumming when a guitar is held out of the picture); empty: a steady rate. */
	readonly beats_s?: readonly number[];
}

export type PrevizInteractionKind = "pour" | "insert" | "move";

export interface PrevizInteraction {
	readonly action: PrevizInteractionKind;
	readonly hand: "l" | "r";
	readonly confidence: number;
	readonly evidence: string;
}

const overlapArea = (a: Box, b: Box, grow: number) =>
	Math.max(0, Math.min(a[2], b[2] + grow) - Math.max(a[0], b[0] - grow)) *
	Math.max(0, Math.min(a[3], b[3] + grow) - Math.max(a[1], b[1] - grow));

const rectArea = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);

const boxArea = (box: Box) => Math.max(1e-6, rectArea(box));

/** The detection with the largest box. */
const largestBox = <T extends { readonly box: Box }>(xs: readonly T[]) =>
	[...xs].sort((a, b) => rectArea(b.box) - rectArea(a.box))[0];

/** Infer an interaction only when the measured hand and object tracks support it. */
export function inferInteraction(
	objects: readonly ObjectTrack[],
	hands: readonly HandTrack[],
	minTravel = PREVIZ_RULES.scene.held.min_travel,
): readonly (PrevizInteraction | null)[] {
	return objects.map((object) => {
		let best: { side: "l" | "r"; share: number } | null = null;
		for (const hand of hands) {
			let both = 0;
			let inside = 0;
			for (let f = 0; f < object.boxes.length; f++) {
				const handFrame = hand.frames[f];
				const objectBox = object.boxes[f];
				if (!handFrame || !objectBox) continue;
				both++;
				if (
					overlapArea(handFrame.box, objectBox, PREVIZ_RULES.scene.held.grow) /
						boxArea(objectBox) >=
					0.2
				)
					inside++;
			}
			const share = both ? inside / both : 0;
			if (!best || share > best.share) {
				const wristX = handFrames(hand).map((frame) => frame.wrist[0]);
				const medianX = wristX.length
					? (wristX.sort((a, b) => a - b)[Math.floor(wristX.length / 2)] ?? 0.5)
					: 0.5;
				best = { side: medianX >= 0.5 ? "r" : "l", share };
			}
		}
		if (!best || best.share < PREVIZ_RULES.scene.held.min_share) return null;
		const ys = object.boxes.map((box) => boxCentre(box)[1]);
		const vertical = Math.max(...ys) - Math.min(...ys);
		const first = ys[0] ?? 0;
		const last = ys[ys.length - 1] ?? first;
		const confidence = r4(
			clamp(0.5 * best.share + 0.5 * Math.min(1, vertical / 0.12), 0, 1),
		);
		const evidence = `hand_overlap=${r4(best.share)},vertical_range=${r4(vertical)},travel=${r4(object.travel)}`;
		if (
			["jar", "bottle", "tumbler", "cup", "mug"].includes(object.kind) &&
			vertical >= 0.08
		)
			return { action: "pour", hand: best.side, confidence, evidence };
		if (object.kind === "pencil" && last - first >= 0.08)
			return { action: "insert", hand: best.side, confidence, evidence };
		if (object.travel >= minTravel)
			return { action: "move", hand: best.side, confidence, evidence };
		return null;
	});
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const v3 = (p: Vec3): Vec3 => [r4(p[0]), r4(p[1]), r4(p[2])];
const clamp = (v: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, v));
const deg = (rad: number) => (rad * 180) / Math.PI;
const rad = (d: number) => (d * Math.PI) / 180;
const median = (xs: readonly number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	if (s.length === 0) return 0;
	const m = Math.floor((s.length - 1) / 2);
	return ((s[m] ?? 0) + (s[Math.ceil((s.length - 1) / 2)] ?? 0)) / 2;
};
const handFrames = (h: HandTrack) =>
	h.frames.filter((x): x is HandFrame => !!x);
/** The median wrist spot across the picture (0 left .. 1 right). */
const wristU = (h: HandTrack) => median(handFrames(h).map((x) => x.wrist[0]));
/** The direction a body at `yaw` faces, and the one to its right. */
const facingAt = (yaw: number): Vec3 => [
	Math.sin(rad(yaw)),
	0,
	Math.cos(rad(yaw)),
];
const rightAt = (yaw: number): Vec3 => [
	-Math.cos(rad(yaw)),
	0,
	Math.sin(rad(yaw)),
];
const HEX = /^#[0-9a-f]{6}$/i;
const lit = (c: string | null | undefined, fallback: string, gain: number) => {
	const base = c && HEX.test(c) ? c : fallback;
	return `#${[1, 3, 5]
		.map((i) =>
			Math.min(
				255,
				Math.round(Number.parseInt(base.slice(i, i + 2), 16) * gain),
			)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
};
const saturated = (c: string | null) => {
	if (!c || !HEX.test(c)) return false;
	const v = [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16) / 255);
	const mx = Math.max(...v);
	const mn = Math.min(...v);
	return mx > 0.15 && (mx - mn) / mx > 0.25;
};

/** Keep the measured camera distance within a useful person scale for a vertical shot.
 *
 * A small shoulder span is common in a wide reference shot. Using it without a cap
 * moves the camera so far away that the X Bot becomes a toy on the desk. The cap is
 * deliberately expressed in the same frame-width metres as `scene.person.frame_w_m`.
 */
export function personFrameWidth(input: {
	readonly shoulder_span: number;
	readonly person_box_width?: number;
	readonly shot_size?: string | null;
	readonly shoulder_width_m: number;
	readonly yaw_deg: number;
	readonly fallback_m: number;
	readonly range_m: readonly [number, number];
}): number {
	const span = Math.max(
		0.12,
		input.shoulder_span,
		(input.person_box_width ?? 0) * 0.28,
	);
	const observed =
		(input.shoulder_width_m * Math.max(0.4, Math.cos(rad(input.yaw_deg)))) /
		span;
	const size = (input.shot_size ?? "").toLowerCase();
	const cap =
		size.includes("wide") || size.includes("full")
			? 1.55
			: size.includes("medium") || size.includes("waist")
				? 1.25
				: 1.05;
	const measured = Number.isFinite(observed) ? observed : input.fallback_m;
	return clamp(
		Math.min(measured, cap),
		input.range_m[0] as number,
		Math.min(input.range_m[1] as number, cap),
	);
}

/** Avoid a detector outlier changing a known prop's silhouette between cuts. */
export function canonicalPropScale(scale: Vec3): Vec3 {
	return scale.map((v) =>
		r4(clamp(Number.isFinite(v) ? v : 1, 0.9, 1.1)),
	) as unknown as Vec3;
}

/** Quantise detector colours so the same prop keeps one stable material colour. */
export function canonicalPropColor(color: string | null): string | null {
	if (!color || !HEX.test(color)) return null;
	const channel = (i: number) =>
		Math.min(
			255,
			Math.round(Number.parseInt(color.slice(i, i + 2), 16) / 32) * 32,
		)
			.toString(16)
			.padStart(2, "0");
	return `#${[1, 3, 5].map(channel).join("")}`;
}

/** A prop recipe with the reference colour put in its `$` parts and its optional fill dropped when the colour is plain. */
export function propRecipe(kind: PropKind, color: string | null): Part[] {
	const p = PREVIZ_PROPS.props[kind];
	const fill = saturated(color);
	return (p.recipe as readonly Part[])
		.filter((part) => !(part.optional === "fill" && !fill))
		.map((part) => {
			const { optional: _o, ...rest } = part as { optional?: unknown } & Part;
			return rest.color === "$"
				? { ...rest, color: color && HEX.test(color) ? color : "#c9c3b8" }
				: rest;
		});
}

const dressRecipe = (name: string): Part[] =>
	((PREVIZ_PROPS.dress as Record<string, readonly Part[]>)[name] ?? []).map(
		(p) => ({ ...p }),
	);

/** The pieces a character wears, from the rules' dress list. */
const dressOf = (
	list: readonly {
		readonly recipe: string;
		readonly bone: string;
		readonly local: readonly number[];
	}[],
) =>
	list.map((d, i) => ({
		name: `${d.recipe}-${i}`,
		recipe: dressRecipe(d.recipe),
		bone: d.bone,
		local: d.local as unknown as Vec3,
	}));

/** Which kind of cut the track shows. */
export function previzCutKind(
	track: PrevizTrack,
	hands: readonly HandTrack[],
	rules: PrevizRules = PREVIZ_RULES,
): PrevizCutKind {
	const faces = track.rows.filter((r) => r.face).length;
	const first = track.samples[0];
	const spec = first
		? readPrevizScan(
				{ boxes: first.boxes },
				rules,
				track.size[0] / track.size[1],
				faces > 0,
			)
		: null;
	const faceShare = faces / Math.max(1, track.rows.length);
	// a face that fills a good part of the picture is a selfie or a portrait: the camera keeps it where it is
	const bigFace = track.rows.some((r) => {
		const e = r.face?.pts;
		if (!e?.cheek_l || !e.cheek_r) return false;
		return (
			Math.abs((e.cheek_l[0] ?? 0) - (e.cheek_r[0] ?? 0)) >=
			rules.scene.person.min_area_closeup
		);
	});
	if (faceShare >= 0.5 && bigFace) return "selfie";
	if (
		spec &&
		(spec.person === "behind" ||
			spec.person === "full" ||
			spec.person === "closeup")
	)
		return "person";
	// a seated or standing body the pose sees whole (nose over the shoulders over the hips, inside a person box) in
	// most frames is a person in the picture, however small the detector's box reads (a wide shot of a desk)
	const P = rules.scene.person;
	const upright = track.rows.filter((r, f) => {
		const p = r.pose?.img;
		if (!p) return false;
		const vis = [0, 11, 12, 23, 24].every(
			(i) => (p[i]?.[3] ?? 0) >= P.pose_min_vis,
		);
		if (!vis) return false;
		const v = (i: number) => p[i]?.[1] ?? 0;
		const u = (i: number) => p[i]?.[0] ?? 0;
		const sh = (v(11) + v(12)) / 2;
		const hip = (v(23) + v(24)) / 2;
		const shoulderW = Math.abs(u(11) - u(12));
		if (!(v(0) < Math.min(v(11), v(12)) && sh + P.pose_min_torso < hip))
			return false;
		// a body's torso is longer than its shoulders are wide; a pose made up over arms on a desk is squat
		if (
			shoulderW < P.pose_min_shoulder_w ||
			hip - sh < P.pose_min_torso_ratio * shoulderW
		)
			return false;
		return (nearestSample(track, f)?.boxes ?? []).some(
			(b) =>
				b.label === "person" &&
				u(0) >= b.box[0] &&
				u(0) <= b.box[2] &&
				v(0) >= b.box[1] &&
				v(0) <= b.box[3],
		);
	}).length;
	if (upright / Math.max(1, track.rows.length) >= P.pose_min_share)
		return "person";
	if (hands.length > 0) return "hands";
	return "objects";
}

/**
 * Hands read from the detector's cropped person boxes (readPrevizScan's `hands`: an arm the frame cuts off) when
 * MediaPipe measured none: per sample, the box's end away from the edges it touches is the fingertips, the wrist a
 * little toward those edges; frames between samples are interpolated. No metric size (`m_per_width` 0): the hand lies
 * on the desk.
 */
export function boxHandTracks(
	track: PrevizTrack,
	rules: PrevizRules = PREVIZ_RULES,
): HandTrack[] {
	const n = track.rows.length;
	const aspect = track.size[0] / track.size[1];
	const B = rules.track.box_hand;
	const spots: {
		f: number;
		tip: [number, number];
		d: [number, number];
		box: Box;
	}[] = [];
	for (const smp of track.samples) {
		const spec = readPrevizScan({ boxes: smp.boxes }, rules, aspect, false);
		const h = largestBox(spec.hands);
		if (!h) continue;
		const b = h.box;
		const m = B.edge_margin;
		// inward: away from every edge the box touches
		const dx = (b[0] < m ? 1 : 0) - (b[2] > 1 - m ? 1 : 0);
		const dy = (b[1] < m ? 1 : 0) - (b[3] > 1 - m ? 1 : 0);
		if (dx === 0 && dy === 0) continue;
		const tip: [number, number] = [
			dx > 0 ? b[2] - B.inset : dx < 0 ? b[0] + B.inset : (b[0] + b[2]) / 2,
			dy > 0 ? b[3] - B.inset : dy < 0 ? b[1] + B.inset : (b[1] + b[3]) / 2,
		];
		const l = Math.hypot(dx, dy);
		spots.push({ f: smp.f, tip, d: [dx / l, dy / l], box: b as Box });
	}
	if (spots.length / Math.max(1, track.samples.length) < B.min_share) return [];
	const frames: (HandFrame | null)[] = [];
	for (let f = 0; f < n; f++) {
		const i = spots.findIndex((s) => s.f >= f);
		const a = spots[i <= 0 ? 0 : i - 1] as (typeof spots)[number];
		const c = spots[i < 0 ? spots.length - 1 : i] as (typeof spots)[number];
		const k = c.f === a.f ? 0 : clamp((f - a.f) / (c.f - a.f), 0, 1);
		const tip: [number, number] = [
			a.tip[0] + (c.tip[0] - a.tip[0]) * k,
			a.tip[1] + (c.tip[1] - a.tip[1]) * k,
		];
		const d = a.d;
		const at = (s: number): [number, number] => [
			r4(tip[0] + d[0] * s),
			r4(tip[1] + d[1] * s * aspect),
		];
		frames.push({
			wrist: at(B.wrist_back),
			knuckle: at(B.knuckle_back),
			index: at(0),
			thumb: at(B.knuckle_back),
			center: at(B.knuckle_back),
			box: a.box,
			grip: 0.5,
			point: 0,
			m_per_width: 0,
		});
	}
	return [
		{ frames, share: r4(spots.length / track.samples.length), label: "box" },
	];
}

/** The moving 프리비즈 scene of one cut. */
export function previzMotionScene(
	shot: RecordShot,
	track: PrevizTrack,
	opts: PrevizMotionOptions,
): PrevizMotionScene {
	const rules = opts.rules ?? PREVIZ_RULES;
	const M = rules.scene;
	const R = M.rig;
	const n = opts.frames;
	const aspect = rules.output.w / rules.output.h;
	const at = <T>(xs: readonly T[], f: number): T | undefined =>
		xs.length === 0
			? undefined
			: xs[Math.min(xs.length - 1, Math.round((f * xs.length) / n))];
	const measured = handTracks(track, rules.track);
	// MediaPipe now and then finds no hand at all (a hand holding a pencil, a hand half out of the picture) while the
	// detector reads the arm coming in as a cropped person box: that box's inner end stands in for the hand
	const hands0 = measured.length ? measured : boxHandTracks(track, rules);
	const objects = objectTracks(track, rules.track);
	const heads = headFrames(track);
	const kind = previzCutKind(track, hands0, rules);
	const hands = kind === "selfie" ? [] : hands0;
	const motion = trackMotion(track, hands, objects, heads);
	const sample0 = track.samples[0];

	// ---- background cues
	const sky = Math.max(...track.samples.map((s) => s.sky ?? 0), 0);
	const green = median(track.samples.map((s) => s.green ?? 0));
	const windowBox = track.samples
		.flatMap((s) => s.boxes)
		.find((b) => b.label === "window" || b.label === "blinds");
	const outdoor = green >= M.background.outdoor_green && kind === "selfie";
	const background: "room" | "window" | "outdoor" = outdoor
		? "outdoor"
		: sky >= M.background.window_sky || windowBox
			? "window"
			: "room";

	// ---- camera: pitch from the desk pitch table, frame width from the props' real sizes
	const pa = rules.desk.pitch_deg;
	const person = kind === "person";
	const tall = objects.some(
		(o) => (PREVIZ_PROPS.props[o.kind] as { tall?: boolean }).tall,
	);
	// one upright thing filling the picture (a jar close-up) is seen from its side, not from above
	const closeUpright = objects.some((o) => {
		const b = o.boxes[0];
		const p = PREVIZ_PROPS.props[o.kind] as { flat: boolean };
		return (
			!!b &&
			!p.flat &&
			(b[2] - b[0]) * (b[3] - b[1]) >= M.camera.close_object_area
		);
	});
	const angle = (shot.framing.camera_angle ?? "").trim().toLowerCase();
	const angles = pa.angles as Record<string, number>;
	const pitch =
		kind === "selfie"
			? -M.face.pitch_deg
			: person
				? pa.person_behind
				: angle in angles && angle !== "eye level"
					? (angles[angle] ?? pa.default)
					: tall || (closeUpright && hands.length === 0)
						? pa.tall_props
						: hands.length > 0
							? pa.hands
							: pa.default;
	const top = M.camera.desk_top_m;
	const fov = M.camera.fov_deg;
	const t = Math.tan(rad(fov / 2));
	const sp = Math.sin(rad(pitch));
	const votes: number[] = [];
	for (const o of objects) {
		const b = o.boxes[0];
		if (!b) continue;
		const p = PREVIZ_PROPS.props[o.kind] as {
			size_m: number[];
			flat: boolean;
			tall?: boolean;
		};
		if (o.kind === "generic" || p.tall) continue;
		const wf = b[2] - b[0];
		const hf = b[3] - b[1];
		if (wf < 0.04 || hf < 0.03 || b[0] < 0.01 || b[2] > 0.99) continue;
		const [w, d] = p.size_m as [number, number, number];
		votes.push(
			p.flat
				? Math.sqrt((w * d * aspect * Math.max(0.2, sp)) / (wf * hf))
				: w / wf,
		);
	}
	// the frame width at the desk: the props' real sizes vote; with too few props, the measured hands are the ruler
	// (MediaPipe's hand landmarks are metric) and the hands lie on the desk. With the desk measured by the props, each
	// hand is put at the depth its own measured size gives (a hand held up near the lens is bigger than one on the desk)
	const scaleOf = (h: HandTrack) =>
		median(
			h.frames
				.filter((x): x is HandFrame => !!x && !x.filled && x.m_per_width > 0)
				.map((x) => x.m_per_width),
		);
	const handScale = hands.map(scaleOf).filter((v) => v > 0);
	const byProps = votes.length >= M.camera.min_prop_votes || kind === "person";
	const frameW = clamp(
		byProps
			? votes.length
				? median(votes)
				: M.camera.frame_width_m.default
			: handScale.length
				? median(handScale)
				: M.camera.frame_width_m.default,
		M.camera.frame_width_m.min,
		M.camera.frame_width_m.max,
	);
	const dist = Math.max(M.camera.min_distance_m, frameW / (2 * t * aspect));
	const T: Vec3 = [0, top, 0];
	let camPos: Vec3 = [0, top + sp * dist, Math.cos(rad(pitch)) * dist];
	let cam = PinholeCamera.lookAt(camPos, T, fov, aspect);
	// a person in the picture: the person sits at the origin and the camera is solved so that the head is where the
	// reference shows it, at the size the shoulders give, the body turned to the camera as the pose says
	let personYaw = 0;
	let personFrameW = frameW;
	if (person) {
		const P = M.person;
		const phis: number[] = [];
		const spans: number[] = [];
		const noses: [number, number][] = [];
		for (const row of track.rows) {
			const w = row.pose?.world;
			const im = row.pose?.img;
			if (!w || !im) continue;
			const l = im[11];
			const r = im[12];
			if ((l?.[3] ?? 0) > 0.5 && (r?.[3] ?? 0) > 0.5) {
				const sx = (w[11]?.[0] ?? 0) - (w[12]?.[0] ?? 0);
				const sz = (w[11]?.[2] ?? 0) - (w[12]?.[2] ?? 0);
				phis.push(deg(Math.atan2(sz, sx)));
				spans.push(
					Math.hypot(
						(l?.[0] ?? 0) - (r?.[0] ?? 0),
						((l?.[1] ?? 0) - (r?.[1] ?? 0)) / aspect,
					),
				);
			}
			if ((im[0]?.[3] ?? 0) > 0.5)
				noses.push([im[0]?.[0] ?? 0.5, im[0]?.[1] ?? 0.3]);
		}
		const box = largestBox(
			(sample0?.boxes ?? []).filter((b) => b.label === "person"),
		);
		personYaw = clamp(
			phis.length ? median(phis) : 0,
			-P.max_turn_deg,
			P.max_turn_deg,
		);
		const span = spans.length ? median(spans) : 0;
		personFrameW = personFrameWidth({
			shoulder_span: span,
			person_box_width: box ? box.box[2] - box.box[0] : undefined,
			shot_size: shot.framing.shot_size,
			shoulder_width_m: P.shoulder_w_m,
			yaw_deg: personYaw,
			fallback_m: P.default_frame_w_m,
			range_m: P.frame_w_m as unknown as readonly [number, number],
		});
		const hu = noses.length
			? median(noses.map((x) => x[0]))
			: box
				? (box.box[0] + box.box[2]) / 2
				: 0.5;
		const hv = noses.length
			? median(noses.map((x) => x[1]))
			: box
				? box.box[1] + 0.1 * (box.box[3] - box.box[1])
				: 0.3;
		const head: Vec3 = add(
			[0, R.seat_h + R.head_above_seat - P.lean_drop_m, 0],
			scale(facingAt(personYaw), P.lean_forward_m),
		);
		const c0 = new PinholeCamera([0, 0, 0], 0, rad(-P.pitch_deg), fov, aspect);
		const d = c0.ray(hu, hv);
		const depth = personFrameW / (2 * t * aspect);
		camPos = sub(
			head,
			scale(
				d,
				depth / (d[0] * c0.fwd[0] + d[1] * c0.fwd[1] + d[2] * c0.fwd[2]),
			),
		);
		cam = new PinholeCamera(camPos, 0, rad(-P.pitch_deg), fov, aspect);
	}
	const deskHit = (u: number, v: number, h = 0): Vec3 => {
		const p = cam.onPlaneY(u, v, top + h);
		if (p && p[2] > -6 && sub(p, camPos)[1] < 0) return p;
		// at or above the horizon: the far end of the desk
		for (let vv = v; vv <= 1.0; vv += 0.02) {
			const q = cam.onPlaneY(u, vv, top + h);
			if (q && q[2] > -6) return q;
		}
		return [camPos[0], top + h, camPos[2] - 2];
	};

	// ---- props
	const props: PrevizMotionScene["props"][number][] = [];
	const objectKeys: Record<string, { f: number; pos: Vec3; aim?: Vec3 }[]> = {};
	const planObjects: PrevizMotionScene["plan"]["objects"][number][] = [];
	const interactions = inferInteraction(objects, hands);
	let minZ = Number.POSITIVE_INFINITY;
	const placeOf = (o: ObjectTrack, b: Box) => {
		const p = PREVIZ_PROPS.props[o.kind] as { size_m: number[]; flat: boolean };
		const uc = (b[0] + b[2]) / 2;
		const vc = (b[1] + b[3]) / 2;
		const [rw, rd, rh] = p.size_m as [number, number, number];
		if (p.flat) {
			const c = deskHit(uc, vc);
			const l = deskHit(b[0], vc);
			const r = deskHit(b[2], vc);
			const tp = deskHit(uc, b[1]);
			const bt = deskHit(uc, b[3]);
			const sx = clamp(Math.abs(r[0] - l[0]) / rw, 0.6, 1.6);
			const sz = clamp(Math.abs(bt[2] - tp[2]) / rd, 0.6, 1.6);
			return {
				pos: c,
				scale: [r4(sx), r4(clamp((sx + sz) / 2, 0.6, 1.6)), r4(sz)] as Vec3,
			};
		}
		const base = deskHit(uc, b[3]);
		const depth = cam.depthOf(base);
		const wm = cam.widthAt(depth) * (b[2] - b[0]);
		const s = clamp(wm / rw, 0.6, 1.6);
		return {
			pos: add(base, [0, 0, -(rd * s) / 2]),
			scale: [r4(s), r4(s), r4(s)] as Vec3,
			h: rh * s,
		};
	};
	objects.forEach((o, i) => {
		const name = `${o.kind}-${i + 1}`;
		const first = placeOf(o, o.boxes[0] as Box);
		const interaction = interactions[i];
		const moves = o.travel * frameW >= 0.02 || interaction !== null;
		props.push({
			name,
			kind: o.kind,
			recipe: propRecipe(o.kind, canonicalPropColor(o.color)),
			position: v3(first.pos),
			yaw_deg: r4(deg(cam.yaw)),
			scale: canonicalPropScale(first.scale),
		});
		minZ = Math.min(minZ, first.pos[2]);
		if (moves) {
			const keys: { f: number; pos: Vec3; aim?: Vec3 }[] = [];
			for (let f = 0; f < n; f += M.keys_every) {
				const b = at(o.boxes, f);
				if (b) {
					const progress = n > 1 ? f / (n - 1) : 0;
					const pourTilt =
						interaction?.action === "pour" && progress > 0.2 && progress < 0.8
							? ([0.42, 0.91, 0] as Vec3)
							: ([0, 1, 0] as Vec3);
					keys.push({
						f,
						pos: v3(placeOf(o, b).pos),
						...(interaction?.action === "pour" ? { aim: pourTilt } : {}),
					});
				}
			}
			const lastBox = at(o.boxes, n - 1);
			if (lastBox && keys[keys.length - 1]?.f !== n - 1)
				keys.push({
					f: n - 1,
					pos: v3(placeOf(o, lastBox).pos),
					...(interaction?.action === "pour" ? { aim: [0, 1, 0] as Vec3 } : {}),
				});
			objectKeys[name] = keys;
		}
		planObjects.push({
			kind: o.kind,
			label: o.label,
			held: false,
			moves,
			...(interaction
				? {
						action: interaction.action,
						hand: interaction.hand,
						confidence: interaction.confidence,
						evidence: interaction.evidence,
					}
				: {}),
		});
	});

	// ---- the person
	const chars: PrevizMotionScene["characters"][number][] = [];
	const checks: PrevizMotionScene["checks"][number][] = [];
	const keys: MotionKey[] = [];
	const cid = "c1";
	let charPos: Vec3 = [0, 0, 0];
	let yaw = 0;
	let seat: PrevizMotionScene["characters"][number]["seat"];
	let hidden = false;
	let dress: PrevizMotionScene["characters"][number]["dress"] = [];
	let channels: string[] | undefined;
	let visible: Record<string, string> | undefined;
	let camKeys: PrevizMotionScene["camera"]["keys"][number][] = [];
	let solve: PrevizMotionScene["camera"]["solve"];

	// hands in the world: on the camera ray of the measured wrist, at the depth the hand's size gives when the props
	// measure the desk, never below the desk top; on the desk otherwise
	const handDepth = new Map<HandFrame, number>();
	if (byProps && kind !== "person")
		for (const h of hands) {
			const m = scaleOf(h);
			if (m > 0)
				for (const fr of h.frames)
					if (fr)
						handDepth.set(
							fr,
							Math.max(M.camera.min_distance_m, m / (2 * t * aspect)),
						);
		}
	const handWorld = (h: HandFrame): Vec3 => {
		const onDesk = deskHit(h.wrist[0], h.wrist[1], M.hands.hand_h);
		const d = handDepth.get(h);
		if (d === undefined) return onDesk;
		const p = cam.atDepth(h.wrist[0], h.wrist[1], d);
		return p[1] < top + M.hands.hand_h || cam.depthOf(onDesk) < d ? onDesk : p;
	};
	const handCentroid = (): Vec3 | null => {
		const pts: Vec3[] = [];
		for (const h of hands)
			for (const fr of h.frames) if (fr) pts.push(handWorld(fr));
		if (pts.length === 0) return null;
		return scale(
			pts.reduce((a, b) => add(a, b), [0, 0, 0] as Vec3),
			1 / pts.length,
		);
	};

	const seatAt = (p: Vec3, y: number) => {
		seat = {
			position: v3([p[0], 0, p[2]]),
			size: R.seat_size as unknown as Vec3,
			yaw_deg: r4(y),
			color: R.seat_color,
		};
	};

	if (kind === "selfie") {
		// the singer faces the camera (+z), seated; the camera keeps her eyes where the reference has them
		charPos = [0, 0, 0];
		yaw = 0;
		seatAt(charPos, 0);
		dress = dressOf(M.dress.selfie);
		const vis: Record<string, string> = {};
		M.dress.selfie.forEach((d, i) => {
			const v = (d as { visible?: string }).visible;
			if (v) vis[`${d.recipe}-${i}`] = v;
		});
		visible = vis;
		channels = [...new Set(Object.values(vis))];
		const seen = heads.filter((x) => x.from === "face");
		const my = median(seen.map((x) => x.yaw));
		const mp = median(seen.map((x) => x.pitch));
		const mr = median(seen.map((x) => x.roll));
		keys.push({
			f: 0,
			set: {
				yaw: 0,
				spine_pitch: 4,
				armw_l: 1,
				armw_r: 1,
				mopen_vis: 0,
				mclosed_vis: 1,
			},
		});
		// a guitar the detector sees: held across the body, the strumming hand moves on the beats
		const guitar = objects.find((o) => o.kind === "guitar");
		const hipsY = R.seat_h + R.hips_above_seat;
		if (guitar) {
			props.length = 0;
			props.push({
				name: "guitar",
				kind: "guitar",
				recipe: propRecipe("guitar", null),
				position: v3([-0.02, hipsY - 0.3, 0.27]),
				yaw_deg: 0,
			});
		}
		const strumC: Vec3 = [0.17, hipsY + 0.2, 0.3];
		const fret: Vec3 = [-0.36, hipsY + 0.14, 0.26];
		const beats = opts.beats_s && opts.beats_s.length > 1 ? opts.beats_s : null;
		const strum = (f: number) => {
			const ts = f / opts.fps;
			if (!beats) return Math.cos(Math.PI * 2 * 2 * ts);
			let j = 0;
			while (j + 1 < beats.length && (beats[j + 1] ?? 0) <= ts) j++;
			const a = beats[j] ?? 0;
			const b = beats[j + 1] ?? a + 0.5;
			return Math.cos(
				Math.PI * clamp(((ts - a) / Math.max(0.12, b - a)) * 2, 0, 2),
			);
		};
		let mouth = false;
		let held = 0;
		for (let f = 0; f < n; f++) {
			const hd = at(heads, f);
			const set: Record<string, unknown> = {};
			if (f % M.head_every === 0 || f === n - 1) {
				const y = hd && hd.from === "face" ? hd.yaw - my : 0;
				const p = hd && hd.from === "face" ? hd.pitch - mp : 0;
				const r = hd && hd.from === "face" ? hd.roll - mr : 0;
				set.head_yaw = r4(clamp(y, -35, 35));
				set.head_pitch = r4(clamp(p + 2, -25, 30));
				set.head_roll = r4(clamp(r, -25, 25));
				set.spine_yaw = r4(
					clamp(y * 0.15 + (guitar ? strum(f) * 1.2 : 0), -6, 6),
				);
				if (guitar) {
					const s = strum(f);
					set.hand_l = v3([
						strumC[0],
						strumC[1] + 0.06 * s,
						strumC[2] + 0.01 * s,
					]);
					set.hand_r = v3([
						fret[0] + 0.015 * Math.sin(f / 37),
						fret[1],
						fret[2],
					]);
				}
			}
			// mouth: open over jaw_open, each state held at least jaw_hold frames
			const want = (hd?.jaw ?? 0) > M.face.jaw_open;
			held++;
			if (want !== mouth && (held >= M.face.jaw_hold || f === 0)) {
				mouth = want;
				held = 0;
				keys.push({
					f,
					set: { ...set, mopen_vis: mouth ? 1 : 0, mclosed_vis: mouth ? 0 : 1 },
					step: ["mopen_vis", "mclosed_vis"],
				});
			} else if (Object.keys(set).length) keys.push({ f, set });
		}
		if (guitar) {
			const k0 = keys[0] as MotionKey;
			keys[0] = {
				...k0,
				set: {
					...k0.set,
					elbow_r: [-0.5, -0.8, -0.2],
					elbow_l: [0.6, -0.8, -0.1],
					fingers_r: { grip: 0.7 },
					fingers_l: { point: 0.3, relaxed: 0.7 },
				},
			};
		}
		// camera: eyes where the reference's eyes are, at the size it shows them
		const targets: NonNullable<
			PrevizMotionScene["camera"]["solve"]
		>["targets"][number][] = [];
		let lastEyes: readonly [number, number, number] | null = null;
		for (let f = 0; f < n; f += M.face.key_every) {
			const hd = at(heads, f);
			const e: readonly [number, number, number] | null = hd?.eyes ?? lastEyes;
			if (!e) continue;
			lastEyes = e;
			const yawNow = hd && hd.from === "face" ? clamp(hd.yaw - my, -35, 35) : 0;
			const depth = clamp(
				(M.face.eye_w_m * Math.cos(rad(yawNow))) /
					(2 * t * aspect * Math.max(1e-3, e[2])),
				M.face.depth_min_m,
				M.face.depth_max_m,
			);
			targets.push({
				frame: f,
				u: e[0],
				v: e[1],
				depth: r4(depth),
				head_yaw_deg: r4(yawNow * 1.15),
			});
		}
		if (targets.length && targets[targets.length - 1]?.frame !== n - 1) {
			const lt = targets[targets.length - 1];
			if (lt) targets.push({ ...lt, frame: n - 1 });
		}
		solve = {
			kind: "face",
			character: cid,
			pitch_deg: M.face.pitch_deg,
			yaw_deg: 0,
			eye_up: M.face.eye_up,
			eye_fwd: M.face.eye_fwd,
			smooth: 3,
			targets,
		};
		const cz = 0.6;
		camKeys = [{ frame: 0, position: [0, 1.3, cz], look: [0, 1.3, 0] }];
	} else {
		// a desk scene: camera from the pitch table, a person seated in the picture or behind the camera
		const hc = handCentroid();
		if (person) {
			// the seated person at the origin, turned as the pose says (the camera was solved around them)
			yaw = personYaw;
			charPos = [0, 0, 0];
			seatAt(charPos, yaw);
			dress = dressOf(M.dress.person);
		} else if (hands.length > 0 && hc) {
			// the person filming their own hands sits outside the picture, on the side the forearms come in from: each
			// hand's forearm line (knuckle -> wrist, carried on past the wrist) leaves the picture at an edge, and that
			// hand's shoulder sits beyond it, an arm's length from the hand; the body is pushed further out until the
			// head and the chest are out of the picture
			const up = R.shoulder_above_seat;
			const shoulderY = R.seat_h + up;
			const fwdOff = R.shoulder_fwd_m;
			const seen = (p: Vec3) => {
				if (cam.depthOf(p) < M.pov.behind_camera_m) return false;
				const q = cam.project(p);
				return (
					!!q && q[0] > -0.02 && q[0] < 1.02 && q[1] > -0.02 && q[1] < 1.02
				);
			};
			const outward: Vec3[] = hands.map((h) => {
				const fr = handFrames(h);
				const w: [number, number] = [
					median(fr.map((x) => x.wrist[0])),
					median(fr.map((x) => x.wrist[1])),
				];
				const k: [number, number] = [
					median(fr.map((x) => x.knuckle[0])),
					median(fr.map((x) => x.knuckle[1])),
				];
				let du = w[0] - k[0];
				let dv = w[1] - k[1];
				const l = Math.hypot(du, dv) || 1;
				du /= l;
				dv /= l;
				// the point a forearm's length past the picture edge along that line
				let sEdge = 4;
				if (du > 1e-3) sEdge = Math.min(sEdge, (1 - w[0]) / du);
				if (du < -1e-3) sEdge = Math.min(sEdge, -w[0] / du);
				if (dv > 1e-3) sEdge = Math.min(sEdge, (1 - w[1]) / dv);
				if (dv < -1e-3) sEdge = Math.min(sEdge, -w[1] / dv);
				const e: [number, number] = [
					w[0] + du * (sEdge + 0.25),
					w[1] + dv * (sEdge + 0.25),
				];
				const hand = handWorld(fr[Math.floor(fr.length / 2)] as HandFrame);
				const far =
					cam.onPlaneY(e[0], e[1], hand[1]) ??
					add(hand, scale(sub(camPos, hand), 1));
				const dir = unit([far[0] - hand[0], 0, far[2] - hand[2]]);
				return dir;
			});
			const dirAvg = unit(
				outward.reduce((a, b) => add(a, b), [0, 0, 0] as Vec3),
			);
			let tBack = M.pov.reach;
			let sh: Vec3 = hc;
			for (; tBack < M.pov.reach + M.pov.max_push_m; tBack += 0.02) {
				sh = add(hc, scale(dirAvg, tBack));
				const shoulder: Vec3 = [sh[0], shoulderY, sh[2]];
				const head = add(add(shoulder, scale(dirAvg, -0.08)), [0, 0.22, 0]);
				const chest = add(shoulder, [0, -0.25, 0]);
				if (!seen(head) && !seen(chest) && !seen(add(shoulder, [0, 0.05, 0])))
					break;
			}
			// facing the hands
			yaw = deg(Math.atan2(-dirAvg[0], -dirAvg[2]));
			const rightV = rightAt(yaw);
			// one hand: that side's shoulder sits on the line, the body beside it
			const shift =
				hands.length === 1
					? wristU(hands[0] as HandTrack) >= 0.5
						? -R.shoulder_half_w
						: R.shoulder_half_w
					: 0;
			sh = add([sh[0], 0, sh[2]], scale(rightV, shift));
			// the hips sit behind the leaning shoulders
			charPos = v3([sh[0] + dirAvg[0] * fwdOff, 0, sh[2] + dirAvg[2] * fwdOff]);
			// the other way in: the filmer's own view (the camera at their eyes, the body just behind it, facing where it
			// looks). Whichever of the two leaves the wrists the least out of reach, with the head and chest out of the
			// picture, is the one used.
			const camFwd = unit([-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw)]);
			const fpYaw = deg(Math.atan2(camFwd[0], camFwd[2]));
			const uMed = hands.map(wristU);
			const uSides = uMed.map((u, i) =>
				hands.length === 2
					? u >= (uMed[1 - i] ?? 0.5)
						? "r"
						: "l"
					: u >= 0.5
						? "r"
						: "l",
			);
			const cost = (cp: Vec3, yw: number) => {
				const fv = facingAt(yw);
				const rv = rightAt(yw);
				const shoulderC = add(add(cp, [0, shoulderY, 0]), scale(fv, fwdOff));
				const head = add(add(shoulderC, scale(fv, 0.08)), [0, 0.22, 0]);
				const chest = add(shoulderC, [0, -0.25, 0]);
				let c = 0;
				for (const q of [head, chest, add(shoulderC, [0, 0.05, 0])])
					if (seen(q)) c += M.pov.seen_penalty;
				hands.forEach((h, i) => {
					const S = add(
						shoulderC,
						scale(
							rv,
							uSides[i] === "r" ? R.shoulder_half_w : -R.shoulder_half_w,
						),
					);
					const fr = handFrames(h);
					const step = Math.max(1, Math.floor(fr.length / 12));
					for (let k = 0; k < fr.length; k += step) {
						// the nearest a point on the wrist's camera ray (not past the wrist) comes to the shoulder
						const p = handWorld(fr[k] as HandFrame);
						const d = unit(sub(p, camPos));
						const along = Math.hypot(...sub(p, camPos));
						const t = Math.min(along, Math.max(0.05, dot(sub(S, camPos), d)));
						const gap = Math.hypot(...sub(add(camPos, scale(d, t)), S));
						c += (Math.max(0, gap - R.arm_reach) * step) / fr.length;
					}
				});
				return c;
			};
			let best = { cp: charPos, yw: yaw, c: cost(charPos, yaw) };
			for (let b = 0.04; b <= 0.5; b += 0.04) {
				const shG = sub([camPos[0], 0, camPos[2]], scale(camFwd, b));
				const cp = v3(sub(shG, scale(camFwd, fwdOff)));
				const c = cost(cp, fpYaw);
				if (c < best.c - 1e-3) best = { cp, yw: fpYaw, c };
			}
			charPos = best.cp;
			yaw = best.yw;
			seatAt(charPos, yaw);
		} else {
			// nothing to act: a hidden stand-in carries the props' keys
			hidden = true;
			charPos = [camPos[0], 0, camPos[2] + 1.5];
		}
		// hands: wrist targets on the desk; each track to the side of the body it is on
		const right = rightAt(yaw);
		const facing = facingAt(yaw);
		// how far to the body's right the hand lies, on average
		const lateral = (h: HandTrack) => {
			const pts = handFrames(h).map(handWorld);
			return (
				pts.reduce(
					(s, p) =>
						s + (p[0] - charPos[0]) * right[0] + (p[2] - charPos[2]) * right[2],
					0,
				) / Math.max(1, pts.length)
			);
		};
		const sideOf = (h: HandTrack) => (lateral(h) >= 0 ? "r" : "l");
		// the person behind the camera faces where the camera looks: the hand on the picture's right is the right hand
		const pov = !person && !hidden;
		const sides = pov
			? hands.length === 2
				? wristU(hands[0] as HandTrack) >= wristU(hands[1] as HandTrack)
					? ["r", "l"]
					: ["l", "r"]
				: hands.map((h) => (wristU(h) >= 0.5 ? "r" : "l"))
			: hands.map(sideOf);
		if (!pov && sides.length === 2 && sides[0] === sides[1]) {
			sides[0] =
				lateral(hands[0] as HandTrack) >= lateral(hands[1] as HandTrack)
					? "r"
					: "l";
			sides[1] = sides[0] === "r" ? "l" : "r";
		}
		const k0: Record<string, unknown> = {
			yaw: r4(yaw),
			spine_pitch: hidden ? 0 : M.hands.spine_pitch,
			head_pitch: hidden ? 0 : M.hands.head_pitch,
		};
		if (!hidden) {
			// Start every arm from its measured presence. The previous default enabled
			// both arms and only disabled the missing side in the POV branch, which
			// left an extra arm in hands-only cuts where the body is off camera.
			k0.armw_l = sides.includes("l") ? 1 : 0;
			k0.armw_r = sides.includes("r") ? 1 : 0;
			k0.elbow_r = M.hands.elbow_r;
			k0.elbow_l = M.hands.elbow_l;
			// a free hand rests on the desk near the body; the filmer's free hand hangs down out of the picture
			for (const s of ["l", "r"] as const)
				if (!sides.includes(s) && !pov) {
					const p = add(
						add(charPos, scale(right, s === "r" ? 0.2 : -0.2)),
						scale(facing, 0.3),
					);
					k0[`hand_${s}`] = v3([p[0], top + M.hands.hand_h, p[2]]);
				}
		}
		keys.push({ f: 0, set: k0 });
		// a wrist the arm cannot reach slides along its camera ray toward the camera until it can: it stays where the
		// picture has it and looks a little bigger, instead of stopping short somewhere else in the picture
		const shoulderOf = (s: "l" | "r"): Vec3 =>
			add(
				add(charPos, [0, R.seat_h + R.shoulder_above_seat, 0]),
				add(
					scale(facing, R.shoulder_fwd_m),
					scale(right, s === "r" ? R.shoulder_half_w : -R.shoulder_half_w),
				),
			);
		function reachable(p: Vec3, s: "l" | "r"): Vec3 {
			const S = shoulderOf(s);
			const reach = R.arm_reach;
			const off = sub(p, S);
			if (Math.hypot(off[0], off[1], off[2]) <= reach) return p;
			const d = unit(sub(p, camPos));
			const oc = sub(camPos, S);
			const b = d[0] * oc[0] + d[1] * oc[1] + d[2] * oc[2];
			const c = oc[0] * oc[0] + oc[1] * oc[1] + oc[2] * oc[2] - reach * reach;
			const disc = b * b - c;
			const along = Math.hypot(...sub(p, camPos));
			const tt =
				disc >= 0 ? Math.min(along, -b + Math.sqrt(disc)) : Math.max(0.05, -b);
			return add(camPos, scale(d, tt));
		}
		const seenHeads = heads.filter((x) => x.from !== "none");
		const my = median(seenHeads.map((x) => x.yaw));
		const mp = median(seenHeads.map((x) => x.pitch));
		for (let f = 0; f < n; f += M.keys_every) {
			const set: Record<string, unknown> = {};
			hands.forEach((h, i) => {
				const s = sides[i] as "l" | "r";
				let fr = at(h.frames, f);
				if (!fr) {
					// before the hand comes in and after it leaves: the nearest frame it was seen in
					const idx = Math.round((f * h.frames.length) / n);
					for (let d = 1; d < h.frames.length && !fr; d++)
						fr = h.frames[idx - d] ?? h.frames[idx + d] ?? undefined;
				}
				if (!fr) return;
				set[`hand_${s}`] = v3(reachable(handWorld(fr), s));
				set[`fingers_${s}`] = {
					grip: r4(fr.grip * (1 - fr.point)),
					point: r4(fr.point),
				};
				if (f % 4 === 0 && !fr.filled)
					checks.push({
						character: cid,
						bone: s === "r" ? "RightHand" : "LeftHand",
						frame: f,
						u: fr.wrist[0],
						v: fr.wrist[1],
					});
			});
			if (person && f % M.head_every === 0) {
				const hd = at(heads, f);
				if (hd && hd.from !== "none") {
					set.head_yaw = r4(clamp(hd.yaw - my, -30, 30));
					set.head_pitch = r4(
						clamp(M.hands.head_pitch + (hd.pitch - mp), -10, 50),
					);
				}
			}
			if (Object.keys(set).length) keys.push({ f, set });
		}
		if (n > 1 && !keys.some((k) => k.f === n - 1)) {
			const last = keys[keys.length - 1] as MotionKey;
			keys.push({
				f: n - 1,
				set: Object.fromEntries(
					Object.entries(last.set).filter(([k]) => k.startsWith("hand_")),
				),
			});
		}
		// held props ride the hand they sit in
		const g = M.held;
		objects.forEach((o, i) => {
			const pr = props[i];
			if (!pr) return;
			let best = -1;
			let bestShare = 0;
			hands.forEach((h, hi) => {
				let both = 0;
				let inside = 0;
				for (let f = 0; f < n; f++) {
					const hf = at(h.frames, f);
					const ob = at(o.boxes, f);
					if (!hf || !ob) continue;
					both++;
					const c = boxCentre(ob);
					const hb = hf.box;
					const near =
						c[0] >= hb[0] - g.grow &&
						c[0] <= hb[2] + g.grow &&
						c[1] >= hb[1] - g.grow &&
						c[1] <= hb[3] + g.grow;
					if (near) inside++;
				}
				const share = both ? inside / both : 0;
				if (share > bestShare) {
					bestShare = share;
					best = hi;
				}
			});
			const holdable = (PREVIZ_PROPS.props[o.kind] as { holdable: boolean })
				.holdable;
			const always = (g.always as readonly string[]).includes(o.kind);
			if (
				holdable &&
				best >= 0 &&
				bestShare >= g.min_share &&
				(always || o.travel >= g.min_travel)
			) {
				const s = sides[best] as "l" | "r";
				const loc =
					(g.local as Record<string, number[]>)[o.kind] ?? g.local.default;
				const rot =
					(g.local_rot as Record<string, number[]>)[o.kind] ??
					g.local_rot.default;
				props[i] = {
					...pr,
					attach: {
						character: cid,
						bone: s === "r" ? "rightHand" : "leftHand",
						local: loc as unknown as Vec3,
						local_rot: rot as unknown as Vec3,
					},
				};
				const interaction = interactions[i];
				if (!interaction || interaction.action === "move")
					delete objectKeys[pr.name];
				const po = planObjects[i];
				if (po) planObjects[i] = { ...po, held: true };
			}
		});
		// camera: still, or drifting smoothly for a handheld cut, with rea-video's pan or push on top
		const mv = previzMotion(shot.camera, n / opts.fps, rules);
		const hh = M.handheld;
		const subjectMotion =
			motion.hands + motion.objects + motion.body + motion.head_deg / 100;
		const measuredDrift =
			!mv.handheld && mv.kind === "static" && subjectMotion >= 0.03
				? hh.amp_m / 2
				: 0;
		const amp = mv.handheld
			? hh.amp_m + hh.shake_m * clamp(shot.camera.shake ?? 0, 0, 1)
			: measuredDrift;
		const step = mv.handheld || mv.kind !== "static" ? hh.key_every : n;
		const fwd = cam.fwd;
		for (let f = 0; f < n; f += step) camKeys.push(camAt(f));
		if (camKeys[camKeys.length - 1]?.frame !== n - 1 && n > 1)
			camKeys.push(camAt(n - 1));
		function camAt(f: number) {
			const tt = n > 1 ? f / (n - 1) : 0;
			let pos = camPos;
			// along the camera's own axis: a person cut's camera was solved around the person, not aimed at the desk centre
			let look = cam.ahead(Math.max(0.3, Math.hypot(...sub(T, camPos))));
			if (mv.kind === "pan" && mv.dir && mv.amount !== null) {
				const d = mv.amount * frameW * tt;
				const off = add(
					scale(cam.right, mv.dir[0] * d),
					scale(cam.up, mv.dir[1] * d),
				);
				pos = add(pos, off);
				look = add(look, off);
			} else if (
				(mv.kind === "push-in" || mv.kind === "pull-out") &&
				mv.amount !== null
			) {
				const d = (mv.kind === "push-in" ? 1 : -1) * mv.amount * dist * tt;
				pos = add(pos, scale(fwd, d));
			}
			if (amp > 0) {
				const [p1, p2, p3] = hh.periods as [number, number, number];
				const off = add(
					scale(cam.right, amp * Math.sin((2 * Math.PI * f) / p1 + 0.7)),
					scale(cam.up, amp * Math.sin((2 * Math.PI * f) / p2 + 1.9)),
				);
				pos = add(pos, off);
				look = add(
					look,
					scale(off, 0.5 + 0.5 * Math.sin((2 * Math.PI * f) / p3)),
				);
			}
			return { frame: f, position: v3(pos), look: v3(look) };
		}
	}

	// ---- the room
	const B = M.background;
	const gain = B.color_gain;
	const blocks: PrevizMotionScene["blocks"][number][] = [];
	const wallColor = lit(sample0?.wall_color, B.wall_color, gain);
	if (kind === "selfie") {
		blocks.push({
			name: "ground",
			position: [0, 0, 0],
			scale: [20, 0.01, 20],
			color: outdoor
				? "#5f8f33"
				: lit(sample0?.surface_color, B.floor_color, gain),
		});
		if (!outdoor)
			blocks.push({
				name: "wall",
				position: [0, 0, -1.6],
				scale: [8, 4, 0.1],
				color: wallColor,
			});
	} else {
		const wallZ =
			person && Math.cos(rad(yaw)) >= 0
				? charPos[2] - 0.9
				: Math.min(
						Number.isFinite(minZ) ? minZ : 0,
						deskHit(0.5, 0)[2],
						charPos[2],
					) - B.wall_back_m;
		const nearZ = Math.max(camPos[2], charPos[2]) + 0.6;
		blocks.push({
			name: "floor",
			position: [0, 0, 0],
			scale: [12, 0.01, 12],
			color: lit(null, B.floor_color, 1),
		});
		// the desk lies in front of the person: turned with a seated person in the picture, or between the wall and the
		// person behind the camera
		const deskColor = lit(sample0?.surface_color, B.desk_color, gain);
		if (person) {
			const c = scale(facingAt(yaw), 0.22 + 0.55);
			blocks.push({
				name: "desk",
				position: v3([c[0], 0, c[2]]),
				scale: [2.4, top, 1.1],
				rot_deg: [0, r4(yaw), 0],
				color: deskColor,
			});
		} else {
			const deskBack = wallZ + 0.05;
			const deskNear = hidden ? nearZ : Math.min(nearZ, charPos[2] - 0.28);
			blocks.push({
				name: "desk",
				position: [0, 0, r4((deskNear + deskBack) / 2)],
				scale: [3.2, top, r4(Math.max(0.4, deskNear - deskBack))],
				color: deskColor,
			});
		}
		blocks.push({
			name: "wall",
			position: [0, 0, r4(wallZ)],
			scale: [8, 3.2, 0.1],
			color: wallColor,
		});
		if (background === "window") {
			// a bright window in the wall where the picture shows sky or a window
			const wb = windowBox?.box ?? [0.3, 0, 1, 0.45];
			const rayZ = (u: number, v: number) => {
				const d = cam.ray(u, v);
				const s = (wallZ + 0.06 - camPos[2]) / (d[2] || -1e-6);
				return add(camPos, scale(d, Math.max(0.1, s)));
			};
			const a = rayZ(wb[0], wb[1]);
			const b = rayZ(wb[2], wb[3]);
			const x0 = Math.min(a[0], b[0]);
			const x1 = Math.max(a[0], b[0]);
			const y0 = Math.max(0.05, Math.min(a[1], b[1]));
			const y1 = Math.min(3.0, Math.max(a[1], b[1], y0 + 0.5));
			blocks.push({
				name: "window",
				position: [r4((x0 + x1) / 2), r4(y0), r4(wallZ + 0.07)],
				scale: [r4(Math.max(0.4, x1 - x0)), r4(y1 - y0), 0.02],
				color: "#f4f8fc",
				glow: 1.6,
			});
			if (
				windowBox?.label === "blinds" ||
				track.samples.some((s) => s.boxes.some((x) => x.label === "blinds"))
			)
				for (let i = 0; i * 0.06 < y1 - y0; i++)
					blocks.push({
						name: `slat${i}`,
						position: [r4((x0 + x1) / 2), r4(y0 + i * 0.06), r4(wallZ + 0.1)],
						scale: [r4(Math.max(0.4, x1 - x0)), 0.004, 0.025],
						rot_deg: [20, 0, 0],
						color: "#fdfdfd",
					});
		}
	}

	const stage = {
		preset: outdoor ? "golden" : background === "window" ? "day" : "overcast",
		set: {
			lighting: outdoor
				? {
						exposure: 1.35,
						sky: "#d4e7f5",
						skyTop: "#6fa6db",
						fog: 0,
						ambient: 0.85,
					}
				: {
						exposure: 1.5,
						sky: "#eef0f2",
						skyTop: "#e4e8ec",
						ambient: 1.15,
						fog: 0,
					},
			keyLight: outdoor
				? { x: -2.5, y: 2.2, z: 3.5, intensity: 2.6, warmth: 0.6 }
				: { x: 1.5, y: 2.6, z: 1.0, intensity: 1.4, warmth: 0.1 },
		},
	};
	if (outdoor)
		for (const [i, [x, z]] of [
			[-1.9, -1.5],
			[0.3, -1.6],
			[2.5, -1.5],
			[-1.0, -3.2],
			[2.4, -3.4],
		].entries())
			props.push({
				name: `hedge-${i}`,
				kind: "generic",
				recipe: (PREVIZ_PROPS.scenery.hedge as Part[]).map((p) => ({
					...p,
					...(p.detail
						? {
								detail: {
									...(p.detail as object),
									seed: ((p.detail as { seed: number }).seed ?? 0) + i,
								},
							}
						: {}),
				})),
				position: [x as number, 0, z as number],
				yaw_deg: 0,
			});

	chars.push({
		id: cid,
		model: R.model,
		position: v3(charPos),
		yaw_deg: r4(yaw),
		tint: R.tint,
		...(hidden ? { hidden: true } : {}),
		...(seat && !hidden ? { seat } : {}),
		dress,
		motion: {
			keys,
			...(channels ? { channels } : {}),
			...(visible ? { visible } : {}),
			...(Object.keys(objectKeys).length ? { object_keys: objectKeys } : {}),
		},
	});

	return {
		schema: PREVIZ_SCENE_SCHEMA,
		shot_id: shot.id,
		frames: n,
		fps: opts.fps,
		w: rules.output.w,
		h: rules.output.h,
		aspect: rules.output.aspect,
		stage,
		blocks,
		props,
		characters: chars,
		camera: { fov_deg: fov, keys: camKeys, ...(solve ? { solve } : {}) },
		checks,
		plan: {
			kind,
			hands: hands.length,
			objects: planObjects,
			motion,
			camera: {
				pitch_deg: r4(pitch),
				frame_width_m: r4(frameW),
				handheld: previzMotion(shot.camera, n / opts.fps, rules).handheld,
			},
			background,
		},
	};
}

/**
 * The stage of the chosen shots, in shot order: one moving scene per shot from its track. A shot without a track is
 * an error, never a still scene. `beats_us` (the record's music beats) time a held guitar's strum.
 */
export function previzMotionStage(
	shots: readonly RecordShot[],
	tracks: ReadonlyMap<string, PrevizTrack>,
	opts: {
		readonly fps: number;
		readonly beats_us?: readonly number[];
		readonly rules?: PrevizRules;
	},
): PrevizStage<PrevizMotionScene> {
	const rules = opts.rules ?? PREVIZ_RULES;
	const cuts = shots.map((shot) => {
		const track = tracks.get(shot.id);
		if (!track) throw new Error(`no track of ${shot.id}`);
		const frames = previzFrames(shot.start_us, shot.end_us, opts.fps);
		if (track.rows.length !== frames)
			throw new Error(
				`${shot.id}: the track has ${track.rows.length} frames, the cut ${frames}`,
			);
		const beats_s = (opts.beats_us ?? [])
			.filter((b) => b >= shot.start_us && b < shot.end_us)
			.map((b) => (b - shot.start_us) / 1e6);
		return {
			id: shot.id,
			...previzMotionScene(shot, track, {
				fps: opts.fps,
				frames,
				rules,
				...(beats_s.length > 1 ? { beats_s } : {}),
			}),
		};
	});
	return { w: rules.output.w, h: rules.output.h, fps: opts.fps, cuts };
}
