// AC-4's 프리비즈 clip checks (#1588): a 프리비즈 clip must move for its whole cut. Three failures: it holds one frame
// while the reference moves (a frozen tail, a clip drawn once and held), it stays still although the cut's track says
// the person moves, or only the camera moves while the drawn hands stay put (their travel against the measured one). `clipChanges` reads the frames with the pinned ffmpeg; `previzClipVerdict` is pure, so the
// tests run broken controls (a held frame, a still scene) through the same rule. Numbers: previz-clip.json.
import { FFMPEG } from "@fishcut/core/ffmpeg";
import rulesJson from "./previz-clip.json" with { type: "json" };

export type PrevizClipRules = typeof rulesJson;
export const PREVIZ_CLIP_RULES: PrevizClipRules = rulesJson;

/** The track motion `reference.previz` reports per cut (previz.json `plan.motion`). */
export interface TrackMotionFacts {
	readonly hands: number;
	readonly objects: number;
	readonly head_deg: number;
	readonly body: number;
}

/**
 * Change between neighbouring frames (mean absolute grey difference, 0..255): `frames - 1` values for `frames` frames
 * of `file` from `start_s`, read at `fps`. Null when ffmpeg could not read them.
 */
export function clipChanges(
	file: string,
	opts: {
		readonly start_s?: number;
		readonly frames: number;
		readonly fps: number;
		readonly rules?: PrevizClipRules;
	},
): number[] | null {
	const [w, h] = (opts.rules ?? PREVIZ_CLIP_RULES).size as [number, number];
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		...(opts.start_s ? ["-ss", opts.start_s.toFixed(4)] : []),
		"-i",
		file,
		"-vf",
		`fps=${opts.fps},scale=${w}:${h}:flags=area,format=gray`,
		"-frames:v",
		String(opts.frames),
		"-f",
		"rawvideo",
		"-",
	]);
	if (r.exitCode !== 0) return null;
	const px = w * h;
	const bytes = r.stdout;
	const n = Math.floor(bytes.length / px);
	if (n !== opts.frames || n < 2) return null;
	const out: number[] = [];
	for (let f = 1; f < n; f++) {
		let s = 0;
		for (let i = 0; i < px; i++)
			s += Math.abs((bytes[f * px + i] ?? 0) - (bytes[(f - 1) * px + i] ?? 0));
		out.push(s / px);
	}
	return out;
}

export interface PrevizClipVerdict {
	readonly pass: boolean;
	readonly problems: readonly string[];
	/** Longest run of still pairs in the clip, where it starts and the reference's mean change over it. */
	readonly hold: {
		readonly frames: number;
		readonly at: number;
		readonly reference: number;
	};
	readonly clip_mean: number;
	readonly ref_mean: number;
	readonly track_moves: boolean;
}

const mean = (xs: readonly number[]) =>
	xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;

export function previzClipVerdict(input: {
	readonly clip: readonly number[];
	readonly reference: readonly number[];
	readonly track: TrackMotionFacts | null;
	/** Measured and drawn wrist travel over the checked frames (previz.json `wrist_travel`). */
	readonly wrists?: { readonly track: number; readonly drawn: number } | null;
	readonly seconds: number;
	readonly rules?: PrevizClipRules;
}): PrevizClipVerdict {
	const R = input.rules ?? PREVIZ_CLIP_RULES;
	const n = Math.min(input.clip.length, input.reference.length);
	// the longest run of still pairs in the clip, and how much the reference moves over the same pairs
	let best = { frames: 0, at: -1 };
	let run = 0;
	for (let i = 0; i < n; i++) {
		run = (input.clip[i] ?? 0) < R.still ? run + 1 : 0;
		if (run > best.frames) best = { frames: run, at: i - run + 1 };
	}
	const refOverHold =
		best.frames > 0
			? mean(input.reference.slice(best.at, best.at + best.frames))
			: 0;
	const clipMean = mean(input.clip);
	const refMean = mean(input.reference);
	const t = input.track;
	const perS = t ? (t.hands + t.body) / Math.max(input.seconds, 1e-3) : 0;
	const trackMoves =
		!!t && (perS >= R.track_moving_per_s || t.head_deg >= R.track_head_deg);
	const problems: string[] = [];
	if (best.frames + 1 >= R.hold_frames && refOverHold >= R.ref_moving)
		problems.push(
			`holds one frame for ${best.frames + 1} frames from frame ${best.at} while the reference moves`,
		);
	if (
		trackMoves &&
		(clipMean < R.static_min || clipMean < R.static_ratio * refMean)
	)
		problems.push(
			`static (mean change ${clipMean.toFixed(3)}, reference ${refMean.toFixed(3)}) while the track moves`,
		);
	const w = input.wrists;
	if (
		w &&
		w.track >= R.wrist_travel_min &&
		w.drawn < R.wrist_drawn_ratio * w.track
	)
		problems.push(
			`the drawn hands travel ${w.drawn.toFixed(3)} of the measured ${w.track.toFixed(3)} picture widths (a still person under a moving camera)`,
		);
	const r3 = (v: number) => Math.round(v * 1000) / 1000;
	return {
		pass: problems.length === 0,
		problems,
		hold: { ...best, reference: r3(refOverHold) },
		clip_mean: r3(clipMean),
		ref_mean: r3(refMean),
		track_moves: trackMoves,
	};
}
