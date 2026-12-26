// 효과음 후보 (glossary): times in a reference's 배경음 where a short sound jumps out of the bed it sits on (a whoosh,
// a pop, a ding, an impact). Measured here in TypeScript on the 배경음 file a 소리 분리 wrote (nothing model-bound,
// so no Python): ffmpeg decodes it to mono samples, the loudness of each 10 ms step is compared with the median of
// the half second before it, and a step that rises far above that bed (and above the file's usual level) starts a
// candidate. A candidate is only a place to look: a person decides what it is. The numbers are SFX_RULES, here only.

import { FFMPEG } from "../../ffmpeg/index.ts";
import { safeExternalTail } from "../error-text.ts";
import { startFailure } from "../external.ts";
import { ProviderError } from "../provider.ts";

export const SFX_RULES = {
	/** Decode rate (Hz), mono. */
	rate: 16000,
	/** Step between loudness readings (ms). */
	hop_ms: 10,
	/** Length of one loudness reading (ms). */
	window_ms: 20,
	/** The bed: median loudness of this much sound before the step (ms). */
	bed_ms: 500,
	/** At least this much sound must come before a step for it to start a candidate (ms). */
	min_history_ms: 100,
	/** A step starts a candidate when it is this much louder than its bed (dB). */
	rise_db: 10,
	/** ... and at least this loud (dBFS): quiet rustles are not candidates. */
	floor_db: -45,
	/** ... and this much louder than the median of the whole file (dB): a sound no louder than the file usually is (a dense music bed) is not a candidate. */
	above_file_db: 6,
	/** Two candidates are at least this far apart (ms); the louder rise of a burst counts once. */
	min_gap_ms: 300,
	/** How far after the start to look for the peak of the sound (ms). */
	peak_ms: 100,
	/** At most this many candidates per reference (the strongest are kept). */
	max_candidates: 200,
} as const;

export interface SfxCandidate {
	/** Where the sound starts, µs on the reference. */
	readonly at_us: number;
	/** How far its peak rises above the bed before it (dB, rounded). */
	readonly rise_db: number;
}

const SILENT_DB = -100;

function db(sumSquares: number, n: number): number {
	const rms = Math.sqrt(sumSquares / Math.max(1, n));
	return rms > 0 ? Math.max(SILENT_DB, 20 * Math.log10(rms)) : SILENT_DB;
}

function median(values: number[]): number {
	const s = values.slice().sort((a, b) => a - b);
	const mid = s.length >> 1;
	return s.length % 2
		? (s[mid] ?? SILENT_DB)
		: ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

/** Loudness (dBFS) of every hop of mono samples. */
export function loudness(samples: Float32Array, rate: number): number[] {
	const hop = Math.round((rate * SFX_RULES.hop_ms) / 1000);
	const win = Math.round((rate * SFX_RULES.window_ms) / 1000);
	const out: number[] = [];
	for (let start = 0; start + win <= samples.length; start += hop) {
		let sum = 0;
		for (let i = start; i < start + win; i++) {
			const v = samples[i] ?? 0;
			sum += v * v;
		}
		out.push(db(sum, win));
	}
	return out;
}

/** 효과음 후보 in mono samples (pure; sfxCandidatesInFile decodes a file first). */
export function sfxCandidates(
	samples: Float32Array,
	rate: number = SFX_RULES.rate,
): SfxCandidate[] {
	const r = SFX_RULES;
	const levels = loudness(samples, rate);
	if (levels.length === 0) return [];
	const fileMedian = median(levels);
	const bedSteps = Math.round(r.bed_ms / r.hop_ms);
	const minHistory = Math.round(r.min_history_ms / r.hop_ms);
	const gapSteps = Math.round(r.min_gap_ms / r.hop_ms);
	const peakSteps = Math.round(r.peak_ms / r.hop_ms);
	const found: SfxCandidate[] = [];
	let lastStep = Number.NEGATIVE_INFINITY;
	for (let i = minHistory; i < levels.length; i++) {
		if (i - lastStep < gapSteps) continue;
		const level = levels[i] ?? SILENT_DB;
		if (level < r.floor_db || level < fileMedian + r.above_file_db) continue;
		const bed = median(levels.slice(Math.max(0, i - bedSteps), i));
		if (level - bed < r.rise_db) continue;
		let peak = level;
		for (let j = i + 1; j <= i + peakSteps && j < levels.length; j++)
			peak = Math.max(peak, levels[j] ?? SILENT_DB);
		found.push({
			// the middle of the first loud reading: where the sound starts, to half a reading
			at_us: Math.round((i * r.hop_ms + r.window_ms / 2) * 1000),
			rise_db: Math.round(peak - bed),
		});
		lastStep = i;
	}
	if (found.length <= r.max_candidates) return found;
	return found
		.slice()
		.sort((a, b) => b.rise_db - a.rise_db || a.at_us - b.at_us)
		.slice(0, r.max_candidates)
		.sort((a, b) => a.at_us - b.at_us);
}

/** Decode a sound file to mono float samples at SFX_RULES.rate with ffmpeg. */
export async function decodeMono(file: string): Promise<Float32Array> {
	let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
	try {
		proc = Bun.spawn(
			[
				FFMPEG,
				"-nostdin",
				"-v",
				"error",
				"-i",
				file,
				"-vn",
				"-ac",
				"1",
				"-ar",
				String(SFX_RULES.rate),
				"-f",
				"f32le",
				"-",
			],
			{ stdin: "ignore", stdout: "pipe", stderr: "pipe" },
		);
	} catch (error) {
		throw startFailure(error, "ffmpeg");
	}
	const [buf, err, code] = await Promise.all([
		new Response(proc.stdout).arrayBuffer(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0)
		throw new ProviderError(
			"audio_failed",
			`ffmpeg could not read ${file}: ${safeExternalTail(err, 2)}`,
		);
	return new Float32Array(buf, 0, Math.floor(buf.byteLength / 4));
}

/** 효과음 후보 of a sound file (the 배경음 of a 소리 분리), ending before `duration_us`. */
export async function sfxCandidatesInFile(
	file: string,
	duration_us?: number,
): Promise<SfxCandidate[]> {
	const found = sfxCandidates(await decodeMono(file), SFX_RULES.rate);
	return duration_us === undefined
		? found
		: found.filter((c) => c.at_us < duration_us);
}
