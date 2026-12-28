// 프리비즈 장면 짓기 (glossary 프리비즈): what is IN a cut that has no face to frame. `readPrevizScan` turns the detections
// of the cut's first frame (python/scene_detect.py: COCO boxes with a sampled colour, surface and wall colours) into a
// scene spec: which surface, which objects with 2D boxes, which hands, which person (previz-motion.ts reads the person,
// remake/evidence.ts the live-action evidence). Pure: nothing here runs a detector or a studio. Every number is in
// `previz-rules.json` (`desk`).
import type { PrevizRules } from "./previz.ts";
import type { Box } from "./previz-track.ts";

export interface PrevizDetection {
	readonly label: string;
	readonly conf: number;
	/** [x0, y0, x1, y1], 0..1 of the picture, y down. */
	readonly box: readonly [number, number, number, number];
	/** Median colour of the box centre (`#rrggbb`). */
	readonly color?: string | null;
}

/** Detections of one frame of a cut. */
export interface PrevizFrameScan {
	readonly boxes: readonly PrevizDetection[];
	readonly surface_color?: string | null;
	readonly wall_color?: string | null;
	/** Which detector read the frame (`PekingU/rtdetr_r50vd`). */
	readonly model?: string;
}

export interface PrevizSceneObject {
	readonly kind: string;
	readonly label: string;
	readonly conf: number;
	readonly box: readonly [number, number, number, number];
	/** Colour sampled from the picture (`#rrggbb`), null when the detector gave none. */
	readonly color: string | null;
}

export interface PrevizSceneSpec {
	readonly surface: "desk" | "none";
	readonly objects: readonly PrevizSceneObject[];
	readonly hands: readonly {
		readonly box: readonly [number, number, number, number];
		readonly conf: number;
	}[];
	/** `closeup`: a person fills the picture (a mannequin to frame); `behind`: a person sits behind the surface, cropped by
	 * the frame; `full`: the whole person is in the picture (a mannequin scaled to the box height at the box centre). */
	readonly person: "closeup" | "behind" | "full" | "none";
	readonly person_box: readonly [number, number, number, number] | null;
	readonly surface_color: string | null;
	readonly wall_color: string | null;
}

export const area = (b: Box) =>
	Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
export const inter = (a: Box, b: Box) =>
	Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
	Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
export const iou = (a: Box, b: Box) => {
	const i = inter(a, b);
	return i / (area(a) + area(b) - i || 1);
};
const contained = (a: Box, b: Box) => inter(a, b) / (area(a) || 1);

/** The first-frame detections as a scene spec: surface, objects, hands, person. The rules decide every label and limit. */
export function readPrevizScan(
	scan: PrevizFrameScan,
	rules: PrevizRules,
	aspect: number,
	faceEvidence = false,
): PrevizSceneSpec {
	const d = rules.desk;
	const aliases = d.aliases as Record<string, string>;
	const generic = new Set<string>(d.generic_labels);
	const surfaces = new Set<string>(d.surface_labels);
	const priority = new Set<string>(d.priority_labels);
	// open-vocabulary props (lamp, pen holder, tablet ...) carry their own score scale, already cut by `open_vocab`:
	// `min_conf` is for COCO labels
	const openVocab = new Set<string>(d.open_vocab.queries.map((q) => q.label));
	const sorted = [...scan.boxes]
		.filter((b) => b.conf >= (openVocab.has(b.label) ? 0 : d.min_conf))
		.sort(
			(a, b) =>
				Number(priority.has(b.label)) - Number(priority.has(a.label)) ||
				b.conf - a.conf,
		);
	const people: PrevizDetection[] = [];
	const objects: PrevizSceneObject[] = [];
	const keptBoxes: { box: Box; kind: string }[] = [];
	// kinds whose box holds other things in it (a desk lamp's long arm): what lies inside is not a duplicate of it
	const holders = new Set<string>(d.holds_others);
	let surface = false;
	for (const b of sorted) {
		if (b.label === "person") {
			people.push(b);
			continue;
		}
		if (surfaces.has(b.label)) {
			surface = true;
			continue;
		}
		let kind = aliases[b.label] ?? (generic.has(b.label) ? "generic" : null);
		if (!kind) continue;
		if (kind === "phone" && b.box[2] - b.box[0] >= d.tablet_min_width_frac)
			kind = "tablet";
		if (
			keptBoxes.some(
				(k) =>
					iou(k.box, b.box) > d.dup_iou ||
					(!holders.has(k.kind) && contained(b.box, k.box) >= d.dup_contain),
			)
		)
			continue;
		keptBoxes.push({ box: b.box, kind });
		objects.push({
			kind,
			label: b.label,
			conf: b.conf,
			box: b.box,
			color: b.color ?? null,
		});
		if (objects.length >= d.max_objects) break;
	}
	// a tall person is a person; anything smaller and cropped by the frame is an arm and a hand on the desk
	const p = d.person;
	let tall: PrevizDetection | undefined = people
		.filter(
			(b) =>
				b.box[3] - b.box[1] >= p.tall_min_height &&
				(b.box[3] - b.box[1]) / Math.max(1e-6, b.box[2] - b.box[0]) / aspect >=
					p.tall_min_aspect,
		)
		.sort((a, b) => area(b.box) - area(a.box))[0];
	// a person box the frame crops on several sides, with no face seen, is an arm or a hand coming in, never a body to stand
	if (tall && !faceEvidence) {
		const m = p.partial_edge_margin;
		const b = tall.box;
		const edges =
			(b[0] < m ? 1 : 0) +
			(b[1] < m ? 1 : 0) +
			(b[2] > 1 - m ? 1 : 0) +
			(b[3] > 1 - m ? 1 : 0);
		if (edges >= p.partial_min_edges) tall = undefined;
	}
	const handBoxes: { box: Box; conf: number }[] = [];
	for (const b of people) {
		if (b === tall) continue;
		if (
			handBoxes.some(
				(h) => contained(b.box, h.box) >= 0.6 || iou(h.box, b.box) > 0.3,
			)
		)
			continue;
		handBoxes.push({ box: b.box, conf: b.conf });
		if (handBoxes.length >= d.max_hands) break;
	}
	const person: PrevizSceneSpec["person"] = !tall
		? "none"
		: area(tall.box) >= p.closeup_min_area
			? "closeup"
			: tall.box[1] >= p.full_min_top &&
					tall.box[3] - tall.box[1] >= p.full_min_height
				? "full"
				: "behind";
	const hasSurface =
		surface ||
		objects.length > 0 ||
		handBoxes.length > 0 ||
		person === "behind" ||
		person === "full";
	return {
		surface: hasSurface ? "desk" : "none",
		objects,
		hands: handBoxes,
		person,
		person_box: tall?.box ?? null,
		surface_color: scan.surface_color ?? null,
		wall_color: scan.wall_color ?? null,
	};
}
