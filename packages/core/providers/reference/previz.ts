// 프리비즈 (glossary): a CozyClay scene that stands in for a live-action or AI-video cut and moves for the cut's whole
// length. The scene of one cut is previz-motion.ts (`previzMotionScene`, schema fishcut.previz-scene) from the cut's
// per-frame track (previz-track.ts, python/previz_track.py); this file holds what every cut shares: the frame count of a
// shot, the camera move rea-video reads, the shot selection and the stage the CozyClay provider (visual/cozyclay.ts)
// draws. Every number comes from `previz-rules.json`, the single table of the mapping.
//
// Camera facts taken from the sources, not guessed:
// - rea-video measures `pan_px_per_s` on a 480 px wide analysis picture and `pan_dir_deg` as the direction the PICTURE
//   drifts (cos = right, sin = down, rea_video/features.py, plan.py), so the camera moves the other way.
// - `zoom_per_s` above zero is a push-in, below zero a pull-out (rea_video/plan.py).
// - A shot of half a second moves a few pixels at most, so the move LABEL (`move`, `motion`) picks the kind and the
//   measured size only grows it from a floor (rules `motion.*.floor_*`) to a ceiling.
import type { RecordShot } from "./analysis-record.ts";
import rulesJson from "./previz-rules.json" with { type: "json" };

export type { PrevizDetection, PrevizFrameScan } from "./previz-desk.ts";

export type PrevizRules = typeof rulesJson;
export const PREVIZ_RULES: PrevizRules = rulesJson;

export type Vec3 = readonly [number, number, number];
export type PrevizMotionKind = "static" | "pan" | "push-in" | "pull-out";

const clamp = (v: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, v));
const round = (v: number, digits = 4) => {
	const m = 10 ** digits;
	return Math.round(v * m) / m;
};

/** Frames of a shot at `fps`: edges are rounded, not the length, so neighbours share their boundary frame. */
export function previzFrames(
	start_us: number,
	end_us: number,
	fps: number,
): number {
	const f = (us: number) => Math.round((us * fps) / 1_000_000);
	return Math.max(1, f(end_us) - f(start_us));
}

export interface PrevizMotion {
	readonly kind: PrevizMotionKind;
	readonly handheld: boolean;
	/** Camera Δ as a share of the frame width (pan) or of the distance (push/pull); null for static. */
	readonly amount: number | null;
	/** Camera direction in the frame plane for a pan: [x right, y up], unit length. */
	readonly dir: readonly [number, number] | null;
}

/** What the camera does over `duration_s`, from the labels first and the measured numbers second. */
export function previzMotion(
	camera: RecordShot["camera"],
	duration_s: number,
	rules: PrevizRules = PREVIZ_RULES,
): PrevizMotion {
	const m = rules.motion;
	const labels = m.labels as Record<string, PrevizMotionKind>;
	const text = `${camera.move ?? ""}`.toLowerCase();
	let kind: PrevizMotionKind | null = null;
	for (const [word, k] of Object.entries(labels))
		if (text.includes(word)) {
			kind = k;
			break;
		}
	const motion = (camera.motion ?? "").toLowerCase();
	const handheld =
		(camera.support ?? "").toLowerCase() === "handheld" ||
		motion.includes("handheld");
	const zoomChange = Math.abs(camera.zoom_per_s ?? 0) * duration_s;
	const px = camera.pan_px_per_s ?? 0;
	if (kind === null) {
		const still = (m.static_motions as string[]).includes(motion);
		if (!still && zoomChange >= m.zoom_min_change)
			kind = (camera.zoom_per_s ?? 0) > 0 ? "push-in" : "pull-out";
		else if (!still && (motion === "smooth_move" || motion === "")) {
			kind =
				px >= m.pan_min_px_per_s || motion === "smooth_move"
					? (m.smooth_move_default as PrevizMotionKind)
					: null;
		} else if (handheld && px >= m.pan_min_px_per_s) kind = "pan";
	}
	if (kind === null)
		return { kind: "static", handheld, amount: null, dir: null };
	if (kind === "pan") {
		const share = clamp(
			Math.max((px / m.source_width_px) * duration_s, m.pan.floor_frame_share),
			m.pan.floor_frame_share,
			m.pan.ceil_frame_share,
		);
		const deg = ((camera.pan_dir_deg ?? 0) * Math.PI) / 180;
		// the picture drifts (cos, sin) with y down; the camera goes the other way, with y up in the world
		return {
			kind,
			handheld,
			amount: round(share),
			dir: [round(-Math.cos(deg)), round(Math.sin(deg))],
		};
	}
	const change = clamp(
		Math.max(zoomChange, m.push.floor_change),
		m.push.floor_change,
		m.push.ceil_change,
	);
	return { kind, handheld, amount: round(change), dir: null };
}

/**
 * Selects shots of a record by id (`shot_005`), by 1-based index (`5`) or by index range (`8-10`). Throws for a name
 * that matches no shot. An empty selection means no shot: the caller picks (row 6 decides which cuts get a 프리비즈).
 */
export function selectPrevizShots(
	shots: readonly RecordShot[],
	selection: readonly (string | number)[],
): RecordShot[] {
	const byIndex = new Map(shots.map((s) => [s.index, s] as const));
	const byId = new Map(shots.map((s) => [s.id, s] as const));
	const maxIndex = shots.reduce((m, s) => Math.max(m, s.index), 0);
	const picked = new Set<string>();
	const pick = (name: string, hit: RecordShot | undefined) => {
		if (!hit) throw new Error(`no shot "${name}" in the 분석 기록`);
		picked.add(hit.id);
	};
	for (const item of selection) {
		const s = String(item).trim();
		const range = /^(\d{1,9})-(\d{1,9})$/.exec(s);
		if (range) {
			const lo = Math.min(Number(range[1]), Number(range[2]));
			const hi = Math.max(Number(range[1]), Number(range[2]));
			// checked before any loop: a range is never wider than the record
			if (lo < 1 || hi > maxIndex)
				throw new Error(
					`shot range "${s}" is outside the 분석 기록 (shots 1-${maxIndex})`,
				);
			for (let i = lo; i <= hi; i++) pick(String(i), byIndex.get(i));
		} else if (/^\d{1,9}$/.test(s)) pick(s, byIndex.get(Number(s)));
		else pick(s, byId.get(s));
	}
	return shots.filter((s) => picked.has(s.id));
}

/** The 3D stage the CozyClay provider reads: the kit-shaped outline (`w`, `h`, `fps`, cuts with `id` and `frames`) plus a scene per cut. */
export interface PrevizStage<Scene extends { readonly frames: number }> {
	readonly w: number;
	readonly h: number;
	readonly fps: number;
	readonly cuts: readonly (Scene & { readonly id: string })[];
}

/** Output frame rate of a 프리비즈 run: the asked one, else the source's, else the rules' default. */
export function previzFps(
	fps: number | undefined,
	source_fps: number | null | undefined,
	rules: PrevizRules = PREVIZ_RULES,
): number {
	return fps ?? source_fps ?? rules.output.default_fps;
}
