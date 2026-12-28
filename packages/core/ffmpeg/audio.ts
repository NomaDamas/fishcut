// Sound through the pinned ffmpeg (packages/core/ffmpeg/README.md): decode a file to PCM for the planner's mixer, and
// measure a sound with ebur128 (integrated loudness, loudness range, true peak, highest momentary loudness). The
// export (apps/server/src/export/audio.ts) and `capcut loudness` (apps/cli) both read this file, so the decode and the
// meter exist once. Node only, not part of the browser bundle.
import type { PcmBuffer } from "../planner/audio.ts";
import { FFMPEG, FFPROBE } from "./index.ts";

export const SAMPLE_RATE = 48_000;
export const CHANNELS = 2;

/** Runs a command to its end and keeps what it wrote to standard output and standard error (the pinned tools' way of answering). */
export async function runCapture(
	cmd: string[],
	stdin?: Uint8Array,
): Promise<{ code: number; stdout: Uint8Array; stderr: string }> {
	const proc = Bun.spawn(cmd, {
		stdin: stdin ?? "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).arrayBuffer(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout: new Uint8Array(out), stderr: err };
}

/** The last three lines of a tool's message, for an error. */
export function lastLines(text: string): string {
	return text.trim().split("\n").slice(-3).join(" | ");
}

export async function hasAudioStream(file: string): Promise<boolean> {
	const r = await runCapture([
		FFPROBE,
		"-v",
		"error",
		"-select_streams",
		"a",
		"-show_entries",
		"stream=index",
		"-of",
		"csv=p=0",
		file,
	]);
	if (r.code !== 0) throw new Error(`ffprobe ${file}: ${lastLines(r.stderr)}`);
	return new TextDecoder().decode(r.stdout).trim() !== "";
}

/** Planar float PCM of a file's first audio stream at `rate`, stereo. */
export async function decodePcm(
	file: string,
	rate = SAMPLE_RATE,
): Promise<PcmBuffer> {
	const r = await runCapture([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-i",
		file,
		"-map",
		"0:a:0",
		"-f",
		"f32le",
		"-acodec",
		"pcm_f32le",
		"-ac",
		String(CHANNELS),
		"-ar",
		String(rate),
		"-",
	]);
	if (r.code !== 0) throw new Error(`decode ${file}: ${lastLines(r.stderr)}`);
	const all = new Float32Array(
		r.stdout.buffer,
		r.stdout.byteOffset,
		Math.floor(r.stdout.byteLength / 4),
	);
	const n = Math.floor(all.length / CHANNELS);
	const channels = Array.from({ length: CHANNELS }, () => new Float32Array(n));
	for (let i = 0; i < n; i++)
		for (let c = 0; c < CHANNELS; c++)
			(channels[c] as Float32Array)[i] = all[i * CHANNELS + c] as number;
	return { sample_rate: rate, channels };
}

/**
 * Decode each exact file path once per run; distinct asset IDs may reference the same imported bytes.
 * This cache never survives a run, and PCM buffers are read-only inputs to the mixer.
 */
export async function decodeAudioSources(
	sources: Readonly<Record<string, string>>,
	check: () => void = () => {},
	read: (file: string) => Promise<PcmBuffer | undefined> = async (file) =>
		(await hasAudioStream(file)) ? decodePcm(file) : undefined,
): Promise<Map<string, PcmBuffer>> {
	const files = new Map<string, PcmBuffer | undefined>();
	const assets = new Map<string, PcmBuffer>();
	for (const [id, file] of Object.entries(sources)) {
		check();
		if (!files.has(file)) {
			files.set(file, await read(file));
			check();
		}
		const pcm = files.get(file);
		if (pcm) assets.set(id, pcm);
	}
	return assets;
}

// --- ebur128 ---------------------------------------------------------------------------------------------------

/** ffmpeg's reading for "no sound" (-inf) is printed as this floor in the frame lines. */
const FRAME_FLOOR_LUFS = -120;

/**
 * What one ebur128 run reads, as ffmpeg prints it. A value is null when ffmpeg prints none (-inf: digital silence, or
 * no momentary window with sound). Quiet sound is not null: ffmpeg's floor for "nothing above the gate" is -70.0
 * LUFS integrated and 0.0 LU range, and they are kept as read.
 */
export interface SoundMeasure {
	/** Gated integrated loudness, LUFS (-70.0: no 400 ms block above the absolute gate). */
	readonly integrated_lufs: number | null;
	/** Loudness range, LU. */
	readonly loudness_range_lu: number | null;
	/** True peak (4x oversampled), dBTP. */
	readonly true_peak_dbtp: number | null;
	/** Highest momentary (400 ms) loudness, LUFS. Null unless the run asked for it, or when no window had sound. */
	readonly momentary_max_lufs: number | null;
}

const NUMBER = String.raw`(-?inf|-?\d+(?:\.\d+)?)`;

function reading(m: RegExpExecArray | null): number | null {
	const v = m?.[1];
	if (v === undefined || v === "-inf" || v === "inf") return null;
	return Number(v);
}

/** Parse the integrated loudness line from ffmpeg's ebur128 summary. */
export function parseIntegratedLoudness(stderr: string): number | null {
	return reading(
		new RegExp(`^\\s*I:\\s*${NUMBER}\\s*LUFS\\s*$`, "m").exec(stderr),
	);
}

/** The summary and, with frame lines (`framelog` not quiet), the highest momentary loudness of an ebur128 run. */
export function parseEbur128(stderr: string): SoundMeasure {
	const truePeak = reading(
		new RegExp(`True peak:\\s*\\n\\s*Peak:\\s*${NUMBER}\\s*dBFS`).exec(stderr),
	);
	let momentary: number | null = null;
	for (const m of stderr.matchAll(
		/\[Parsed_ebur128[^\]]*\]\s+t:[^\n]*?\bM:\s*(-?\d+(?:\.\d+)?)\s+S:/g,
	)) {
		const v = Number(m[1]);
		if (v > FRAME_FLOOR_LUFS && (momentary === null || v > momentary))
			momentary = v;
	}
	return {
		integrated_lufs: parseIntegratedLoudness(stderr),
		loudness_range_lu: reading(
			new RegExp(`^\\s*LRA:\\s*${NUMBER}\\s*LU\\s*$`, "m").exec(stderr),
		),
		true_peak_dbtp: truePeak,
		momentary_max_lufs: momentary,
	};
}

interface MeasureOptions {
	readonly momentary?: boolean;
}

/** The ebur128 run over the sound that `input` names. */
const measureArgs = (input: readonly string[], options: MeasureOptions) => [
	FFMPEG,
	"-hide_banner",
	"-nostats",
	"-v",
	"info",
	...input,
	"-af",
	`ebur128=peak=true:framelog=${options.momentary === true ? "info" : "quiet"}`,
	"-f",
	"null",
	"-",
];

/** What a finished ebur128 run read. Throws with its last lines when it failed or printed no summary. */
function measured(what: string, code: number, stderr: string, also = "") {
	if (code !== 0 || !/True peak:\s*\n\s*Peak:/.test(stderr))
		throw new Error(`loudness ${what}: ${lastLines(stderr)}${also}`);
	return parseEbur128(stderr);
}

/** Measures a sound file (any audio the pinned ffmpeg reads; video is ignored). */
export async function measureFile(
	file: string,
	options: MeasureOptions = {},
): Promise<SoundMeasure> {
	const r = await runCapture(measureArgs(["-i", file, "-vn"], options));
	return measured(file, r.code, r.stderr);
}

/**
 * Measures planar float PCM that arrives block by block (a generator of mixed sound), so a long mix is never held in
 * memory whole: each block goes to ffmpeg's standard input as it is made.
 */
export async function measureBlocks(
	blocks: Iterable<readonly Float32Array[]>,
	rate = SAMPLE_RATE,
	options: MeasureOptions = {},
): Promise<SoundMeasure> {
	const pcm = ["-f", "f32le", "-ar", `${rate}`, "-ac", `${CHANNELS}`];
	const proc = Bun.spawn(measureArgs([...pcm, "-i", "-"], options), {
		stdin: "pipe",
		stdout: "ignore",
		stderr: "pipe",
	});
	const stderr = new Response(proc.stderr).text();
	let writeError: unknown;
	try {
		for (const block of blocks) {
			const n = block[0]?.length ?? 0;
			const inter = new Float32Array(n * CHANNELS);
			for (let c = 0; c < CHANNELS; c++) {
				const ch = (block[c] ?? block[0]) as Float32Array;
				for (let i = 0; i < n; i++) inter[i * CHANNELS + c] = ch[i] as number;
			}
			proc.stdin.write(new Uint8Array(inter.buffer));
			await proc.stdin.flush();
		}
	} catch (e) {
		// ffmpeg that stopped early closes the pipe: its own message says why
		writeError = e;
	}
	try {
		await proc.stdin.end();
	} catch {
		// the pipe is already closed
	}
	const [err, code] = await Promise.all([stderr, proc.exited]);
	return measured(
		"of a mix",
		code,
		err,
		writeError ? ` (${String(writeError)})` : "",
	);
}

/** True peak of a file's audio (dBTP) with ffmpeg ebur128, the same reading the AC-3 probe takes. */
export async function measureTruePeak(file: string): Promise<number> {
	const m = await measureFile(file);
	return m.true_peak_dbtp ?? Number.NEGATIVE_INFINITY;
}

/** Integrated loudness of a final encoded sound file, in LUFS. */
export async function measureIntegratedLoudness(
	file: string,
): Promise<number | null> {
	return (await measureFile(file)).integrated_lufs;
}
