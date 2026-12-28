// AC-9 audio guard: the pair's narration must be in the current export wherever it speaks. Both files are decoded to mono
// 16 kHz. One lag (within `max_lag_ms`) lines them up, found on the narration's first seconds. Then both are cut into
// fixed windows. A window where the narration is speech (RMS at or above `speech_floor_db`) is heard in current when the
// squared correlation of the two waveforms there (r^2, the part of current's energy the narration explains at any gain) is
// at least `min_r2`. Measure elapsed time from the first to the last missed speech window, including pauses between them.
// A run longer than `max_quiet_run_s` fails the pair: a narration cut short, missing, or placed elsewhere. Windows past the
// end of current are not heard.
// Loudness alone cannot tell: in fact-narration--letterbox the BGM bed sits 3 to 8 dB under the narration, so an
// export that had dropped the narration after 1 s was within 12 dB of it all the way. The waveform correlation is
// about 0.8 where the narration plays and about 0 where it does not.
// The limits live beside the frame limits in fixtures/template-tolerance.json (`audio`).
// Found by goal current-finish row 54: a filled placeholder kept its 1 s segment, so the export had 1 s of narration, and
// the ffprobe audio-duration check passed on the BGM that ran to the end.

import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import { lastLines, round, ToolError } from "./exec.ts";

export interface AudioLimits {
	/** Window length in seconds. */
	window_s: number;
	/** A narration window at or above this RMS (dBFS) is speech. */
	speech_floor_db: number;
	/** A speech window is heard in current when the waveforms' squared correlation there is at least this. */
	min_r2: number;
	/** The longest allowed run of speech windows that are not heard, in seconds. */
	max_quiet_run_s: number;
	/** The lag search between the two files, +- milliseconds. */
	max_lag_ms: number;
}

export const PCM_RATE = 16_000;
/** Seconds of the narration the lag is found on. */
const LAG_SPAN_S = 10;

/** The file as mono 16 kHz float samples. */
export async function decodePcm(file: string): Promise<Float32Array> {
	const proc = Bun.spawn(
		[
			FFMPEG,
			"-hide_banner",
			"-v",
			"error",
			"-i",
			file,
			"-vn",
			"-ac",
			"1",
			"-ar",
			String(PCM_RATE),
			"-f",
			"f32le",
			"-",
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	const [bytes, err, code] = await Promise.all([
		new Response(proc.stdout).arrayBuffer(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0)
		throw new ToolError(`ffmpeg cannot decode ${file}: ${lastLines(err)}`);
	return new Float32Array(bytes);
}

/** The lag (samples, current index = narration index + lag) within +-maxLag that best lines current up with the narration. */
export function bestLag(
	narration: Float32Array,
	current: Float32Array,
	maxLag: number,
	span = narration.length,
): number {
	const n = Math.min(span, narration.length);
	let best = Number.NEGATIVE_INFINITY;
	let lag = 0;
	for (let d = -maxLag; d <= maxLag; d++) {
		let s = 0;
		for (let i = Math.max(0, -d); i < n && i + d < current.length; i++)
			s += (narration[i] as number) * (current[i + d] as number);
		if (s > best) {
			best = s;
			lag = d;
		}
	}
	return lag;
}

export interface SpeechWindow {
	/** Narration RMS, dBFS (-120 for silence). */
	narration_db: number;
	/** Squared correlation of the narration and current waveforms in this window (0 when current is silent or ended). */
	r2: number;
}

/** Per window of `size` samples: the narration's RMS and the waveforms' squared correlation at `lag`. */
export function speechWindows(
	narration: Float32Array,
	current: Float32Array,
	size: number,
	lag: number,
): SpeechWindow[] {
	const out: SpeechWindow[] = [];
	for (let i = 0; i < narration.length; i += size) {
		const end = Math.min(narration.length, i + size);
		let nn = 0;
		let vv = 0;
		let nv = 0;
		for (let k = i; k < end; k++) {
			const x = narration[k] as number;
			const y = current[k + lag] ?? 0;
			nn += x * x;
			vv += y * y;
			nv += x * y;
		}
		const rms = Math.sqrt(nn / Math.max(1, end - i));
		out.push({
			narration_db: rms > 1e-6 ? Math.max(-120, 20 * Math.log10(rms)) : -120,
			r2: nn > 0 && vv > 0 ? (nv * nv) / (nn * vv) : 0,
		});
	}
	return out;
}

export interface QuietRun {
	/** Longest run of speech windows not heard in current, seconds (0 when none). */
	longestS: number;
	/** Where that run starts, seconds. */
	atS: number;
	/** Narration windows that are speech, and how many of them are not heard in current. */
	speechWindows: number;
	quietWindows: number;
	/** The lowest r^2 over speech windows (1 when there are none). */
	minR2: number;
}

/** The longest run of narration speech windows that current does not carry (see the file comment). */
export function quietRuns(windows: SpeechWindow[], l: AudioLimits): QuietRun {
	let longest = 0;
	let at = 0;
	let start = -1;
	let last = -1;
	let speech = 0;
	let quiet = 0;
	let minR2 = 1;
	const close = () => {
		if (start < 0) return;
		const len = last - start + 1;
		if (len > longest) {
			longest = len;
			at = start;
		}
		start = -1;
	};
	windows.forEach((w, i) => {
		if (w.narration_db < l.speech_floor_db) return;
		speech++;
		minR2 = Math.min(minR2, w.r2);
		if (w.r2 < l.min_r2) {
			quiet++;
			if (start < 0) start = i;
			last = i;
		} else close();
	});
	close();
	return {
		longestS: round(longest * l.window_s, 3),
		atS: round(at * l.window_s, 3),
		speechWindows: speech,
		quietWindows: quiet,
		minR2: round(minR2, 3),
	};
}

export interface AudibleSpanResult {
	ok: boolean;
	run: QuietRun;
	/** current index = narration index + lag, in milliseconds. */
	lagMs: number;
	line: string;
}

/** The current export against the pair's narration file. */
export async function checkAudibleSpan(
	currentFile: string,
	narrationFile: string,
	l: AudioLimits,
): Promise<AudibleSpanResult> {
	const [narration, current] = await Promise.all([
		decodePcm(narrationFile),
		decodePcm(currentFile),
	]);
	const lag = bestLag(
		narration,
		current,
		Math.round((l.max_lag_ms / 1000) * PCM_RATE),
		LAG_SPAN_S * PCM_RATE,
	);
	const run = quietRuns(
		speechWindows(narration, current, Math.round(l.window_s * PCM_RATE), lag),
		l,
	);
	const lagMs = round((lag / PCM_RATE) * 1000, 1);
	const ok = run.speechWindows > 0 && run.longestS <= l.max_quiet_run_s;
	const line =
		run.speechWindows === 0
			? `the narration has no speech window (>= ${l.speech_floor_db} dBFS)`
			: `narration heard: ${run.quietWindows}/${run.speechWindows} speech windows below r2 ${l.min_r2} (min ${run.minR2}), longest run ${run.longestS}s${run.longestS > 0 ? ` at ${run.atS}s` : ""} (limit ${l.max_quiet_run_s}s), lag ${lagMs} ms`;
	return { ok, run, lagMs, line };
}
