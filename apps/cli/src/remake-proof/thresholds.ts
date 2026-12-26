import { existsSync, readFileSync } from "node:fs";

// The measured limits of the remake Proof (scripts/remake-proof/thresholds.json, written by `run.sh --calibrate`).
// The file is the one place the numbers live; the checks read it and calibrate writes it with its measurement log.

export interface Thresholds {
	/** BGM: lowest correlation of the draft's BGM stem against the reference's 배경음 stem. */
	readonly bgm_corr_min: number;
	/** BGM: widest lag (ms) of the best correlation. */
	readonly bgm_lag_ms_max: number;
	/** BGM: lag search window (ms). */
	readonly bgm_search_ms: number;
	/** SFX: nearest start (ms) of a placed sound to the analysed event. The goal fixes it at 50. */
	readonly sfx_tol_ms: number;
	/** Render: lowest correlation of the rendered sound against the placement of every audio 조각. */
	readonly render_corr_min: number;
	/** Render: lowest correlation of the low band (outside the sound effects) against the placement; scores the BGM. */
	readonly render_bgm_band_min: number;
	/** Text: frames of start and end. The goal fixes it at 1. */
	readonly text_frames: number;
	/** Text: distance of the 조각 from the box centre in core units (-1..1 of the picture). */
	readonly text_position: number;
	/** Text: RGB distance (0..441). */
	readonly text_colour: number;
}

/** Used only while calibrating (before a file exists) and by tests. */
export const PROVISIONAL: Thresholds = {
	bgm_corr_min: 0.5,
	bgm_lag_ms_max: 50,
	bgm_search_ms: 250,
	sfx_tol_ms: 50,
	render_corr_min: 0.8,
	render_bgm_band_min: 0.5,
	text_frames: 1,
	text_position: 0.05,
	text_colour: 12,
};

export function readThresholds(file: string): Thresholds | undefined {
	if (!existsSync(file)) return undefined;
	const parsed = JSON.parse(readFileSync(file, "utf8")) as {
		thresholds?: Thresholds;
	};
	return parsed.thresholds;
}
