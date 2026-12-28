// Live-action evidence of one 컷 (goal reference-remake row 17, #1461): what the free local detector (RT-DETR, COCO:
// providers/reference/previz-detect.ts) sees in the cut's first frame, read the way 프리비즈 reads it (`readPrevizScan`: a
// person, hands, objects on a surface), so "evidence of footage" and "something previz can build" are the same reading.
// Pure: a scan goes in, plain numbers come out. `decideMethod` (plan.ts) holds the rule that uses them.

import { PREVIZ_RULES } from "../providers/reference/previz.ts";
import type { PrevizFrameScan } from "../providers/reference/previz-desk.ts";
import { readPrevizScan } from "../providers/reference/previz-desk.ts";

export interface ShotEvidence {
	/** `closeup` fills the picture, `behind` sits behind a surface cropped by the frame, `full` stands whole in the picture, `none`: no tall person (an arm is a hand). */
	readonly person: "closeup" | "behind" | "full" | "none";
	/** Detector confidence of the person (0..1), null when none. */
	readonly person_conf: number | null;
	readonly hands: number;
	readonly hand_conf: number | null;
	readonly objects: number;
	/** Highest confidence among the objects kept (0..1), null when none. */
	readonly object_conf: number | null;
	/** Kinds of the objects kept (`laptop`, `keyboard` ...), most confident first, at most 6. */
	readonly kinds: readonly string[];
	/** Which detector read the frame. */
	readonly detector: string;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** The evidence of one cut from its first-frame scan (`aspect` = picture width / height). */
export function shotEvidence(
	scan: PrevizFrameScan,
	aspect: number,
): ShotEvidence {
	const spec = readPrevizScan(scan, PREVIZ_RULES, aspect);
	const personConf =
		spec.person === "none" || !spec.person_box
			? null
			: (scan.boxes
					.filter(
						(b) =>
							b.label === "person" &&
							b.box.every((v, i) => v === spec.person_box?.[i]),
					)
					.map((b) => b.conf)[0] ?? null);
	return {
		person: spec.person,
		person_conf: personConf === null ? null : r2(personConf),
		hands: spec.hands.length,
		hand_conf: spec.hands.length
			? r2(Math.max(...spec.hands.map((h) => h.conf)))
			: null,
		objects: spec.objects.length,
		object_conf: spec.objects.length
			? r2(Math.max(...spec.objects.map((o) => o.conf)))
			: null,
		kinds: [...spec.objects]
			.sort((a, b) => b.conf - a.conf)
			.slice(0, 6)
			.map((o) => o.label),
		detector: scan.model ?? "detector",
	};
}

/** The numbers of an evidence record for a reason line. */
export function evidenceText(e: ShotEvidence): string {
	const parts = [
		`person ${e.person}${e.person_conf !== null ? ` conf ${e.person_conf}` : ""}`,
		`hands ${e.hands}${e.hand_conf !== null ? ` conf ${e.hand_conf}` : ""}`,
		`objects ${e.objects}${e.object_conf !== null ? ` (top conf ${e.object_conf}: ${e.kinds.join(", ")})` : ""}`,
	];
	return `${e.detector}: ${parts.join("; ")}`;
}
