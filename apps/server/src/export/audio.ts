// Export audio (worker side): decode the sounding assets to PCM, run the planner's one mix point (AudioMixer:
// the same blocks and the same true-peak limiter as the preview), write the mix as raw float, then encode AAC
// under the -1 dBTP ceiling (#390).
//
// Why a post-encode pass: the limiter holds the PCM under -1.8 dBTP on the planner's meter (LIMITER_MARGIN_DB), but
// AAC is lossy and rebuilds the waveform with its own overshoot, so the decoded mp4 can read higher than the PCM.
// After encoding, the AAC is decoded and measured with ffmpeg ebur128 (peak=true, the AC-3 probe). When it reads
// above PEAK_TARGET_DBTP, the same PCM is encoded again with a gain that brings that reading to PEAK_AIM_DBTP; the
// gain only ever goes down, and the limiter's output is never re-limited (no second limiter, no AAC-on-AAC).
import { closeSync, openSync, writeSync } from "node:fs";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	CHANNELS,
	lastLines,
	measureTruePeak,
	runCapture,
	SAMPLE_RATE,
} from "@fishcut/core/ffmpeg/audio";
import {
	AudioMixer,
	type AudioPlanSource,
	type PcmLookup,
	truePeakDb,
} from "@fishcut/core/planner";

/** #390 ceiling. */
export const CEILING_DBTP = -1;
/** An encode that reads at or below this is accepted (0.1 dB under the ceiling for ffmpeg rounding). */
export const PEAK_TARGET_DBTP = -1.1;
/** Where a correction pass aims the reading. */
export const PEAK_AIM_DBTP = -1.3;
export const MAX_AUDIO_PASSES = 4;
export const AAC_BITRATE = "192k";

/**
 * Mixes timeline samples [0, samples) through the planner's AudioMixer into `file` (interleaved f32le).
 * Returns the planner meter's true peak of the mix (dBTP, -Infinity for silence).
 */
export function writeMix(
	plans: AudioPlanSource,
	pcm: PcmLookup,
	samples: number,
	file: string,
	onProgress?: (fraction: number) => void,
): number {
	const mixer = new AudioMixer(plans, pcm, {
		sample_rate: SAMPLE_RATE,
		channels: CHANNELS,
	});
	mixer.seek(0);
	const fd = openSync(file, "w");
	const chunk = SAMPLE_RATE; // 1 s
	let peak = Number.NEGATIVE_INFINITY;
	try {
		for (let at = 0; at < samples; at += chunk) {
			const n = Math.min(chunk, samples - at);
			const block = mixer.read(n);
			peak = Math.max(peak, truePeakDb(block));
			const inter = new Float32Array(n * CHANNELS);
			for (let i = 0; i < n; i++)
				for (let c = 0; c < CHANNELS; c++)
					inter[i * CHANNELS + c] = (block[c] as Float32Array)[i] as number;
			writeSync(fd, new Uint8Array(inter.buffer));
			onProgress?.(Math.min(1, (at + n) / samples));
		}
	} finally {
		closeSync(fd);
	}
	return peak;
}

/** Encodes the raw mix with a gain in dB; `output` is the codec, its options and the file. */
async function encodeMix(
	mixFile: string,
	gainDb: number,
	output: readonly string[],
	what: string,
): Promise<void> {
	const r = await runCapture([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"f32le",
		"-ar",
		String(SAMPLE_RATE),
		"-ac",
		String(CHANNELS),
		"-i",
		mixFile,
		...(gainDb !== 0 ? ["-af", `volume=${gainDb.toFixed(3)}dB`] : []),
		"-c:a",
		...output,
	]);
	if (r.code !== 0) throw new Error(`${what} encode: ${lastLines(r.stderr)}`);
}

/** Encodes the raw mix to AAC (m4a) with a gain in dB. */
export const encodeAac = (mixFile: string, out: string, gainDb: number) =>
	encodeMix(mixFile, gainDb, ["aac", "-b:a", AAC_BITRATE, out], "aac");

/** Writes the raw mix as a 16-bit PCM WAV with a gain in dB (the export's sound file, 오디오 절 WAV). */
export const encodeWav = (mixFile: string, out: string, gainDb: number) =>
	encodeMix(mixFile, gainDb, ["pcm_s16le", "-f", "wav", out], "wav");

/** How far the exported file may be from the style's loudness (LU) before the report warns (#1391). */
export const LOUDNESS_TOLERANCE_LU = 1;

/** The warning for a file off the target by more than the tolerance; undefined within it or without a reading. */
export function loudnessWarning(
	measured: number | null,
	target: number | null,
): string | undefined {
	if (measured === null || target === null) return undefined;
	const diff = Math.round((measured - target) * 10) / 10;
	if (Math.abs(diff) <= LOUDNESS_TOLERANCE_LU) return undefined;
	return `the exported sound reads ${measured.toFixed(1)} LUFS, ${Math.abs(diff)} LU ${diff > 0 ? "above" : "below"} the style's ${target} LUFS (the limit is ${LOUDNESS_TOLERANCE_LU} LU)`;
}

export interface AudioPass {
	gain_db: number;
	true_peak_dbtp: number | null;
}

/** Gain for the next pass, or null when `peak` is already accepted. */
export function correction(gainDb: number, peak: number): number | null {
	if (!(peak > PEAK_TARGET_DBTP)) return null;
	return gainDb + (PEAK_AIM_DBTP - peak);
}

/**
 * Encodes the mix until the decoded AAC reads at or below PEAK_TARGET_DBTP. Returns the passes (gain, reading).
 * Throws when MAX_AUDIO_PASSES did not get there. `onPass` sees each encode (the pass and its file) before the next
 * pass overwrites that file: the audio forecast reads where the first encode overshot (audio-forecast.ts).
 */
export async function encodeUnderCeiling(
	mixFile: string,
	out: string,
	startGainDb = 0,
	onPass?: (pass: AudioPass, file: string) => Promise<void> | void,
): Promise<AudioPass[]> {
	const passes: AudioPass[] = [];
	let gain = startGainDb;
	for (let i = 0; i < MAX_AUDIO_PASSES; i++) {
		await encodeAac(mixFile, out, gain);
		const peak = await measureTruePeak(out);
		const pass: AudioPass = {
			gain_db: Math.round(gain * 1000) / 1000,
			true_peak_dbtp: Number.isFinite(peak) ? peak : null,
		};
		passes.push(pass);
		await onPass?.(pass, out);
		const next = correction(gain, peak);
		if (next === null) return passes;
		gain = next;
	}
	throw new Error(
		`audio stays above ${PEAK_TARGET_DBTP} dBTP after ${MAX_AUDIO_PASSES} passes: ${JSON.stringify(passes)}`,
	);
}
