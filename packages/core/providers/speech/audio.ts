// Audio steps around a speech provider, done with ffmpeg/ffprobe (no Python: nothing here is model-bound).
// Silence detection, the lead/tail trim (#43), joining with the gap and the tempo fit.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG, FFPROBE } from "../../ffmpeg/index.ts";
import { safeExternalTail } from "../error-text.ts";
import { startFailure } from "../external.ts";
import { ProviderError } from "../provider.ts";
import type { Span } from "./align-words.ts";
import { SPEECH_RULES } from "./estimate.ts";

/** Run ffmpeg or ffprobe; stdout + stderr on success, ProviderError otherwise. */
export async function runTool(argv: string[]): Promise<string> {
	let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
	try {
		proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
	} catch (error) {
		throw startFailure(error, argv[0] ?? "the tool");
	}
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0)
		throw new ProviderError(
			"audio_failed",
			`${argv[0]} exited ${code}: ${safeExternalTail(err)}`,
		);
	return `${out}${err}`;
}

export async function durationUs(path: string): Promise<number> {
	const out = await runTool([
		FFPROBE,
		"-v",
		"error",
		"-show_entries",
		"format=duration",
		"-of",
		"csv=p=0",
		path,
	]);
	const s = Number.parseFloat(out.trim());
	if (!Number.isFinite(s))
		throw new ProviderError("audio_failed", `no duration for ${path}`);
	return Math.round(s * 1e6);
}

export async function audioInfo(
	path: string,
): Promise<{ duration_us: number; sample_rate: number; channels: number }> {
	const out = await runTool([
		FFPROBE,
		"-v",
		"error",
		"-select_streams",
		"a:0",
		"-show_entries",
		"stream=sample_rate,channels:format=duration",
		"-of",
		"json",
		path,
	]);
	const j = JSON.parse(out) as {
		streams?: { sample_rate?: string; channels?: number }[];
		format?: { duration?: string };
	};
	const st = j.streams?.[0];
	return {
		duration_us: Math.round(Number(j.format?.duration ?? 0) * 1e6),
		sample_rate: Number(st?.sample_rate ?? 0),
		channels: Number(st?.channels ?? 1),
	};
}

export { sha256File } from "../../file-hash.ts";

/** Parse ffmpeg silencedetect output into spans; an open silence runs to `endUs`. */
export function parseSilences(log: string, endUs: number): Span[] {
	const spans: Span[] = [];
	let open: number | undefined;
	for (const line of log.split("\n")) {
		const s = line.match(/silence_start: (-?[0-9.e+-]+)/);
		if (s) open = Math.max(0, Math.round(Number(s[1]) * 1e6));
		const e = line.match(/silence_end: (-?[0-9.e+-]+)/);
		if (e && open !== undefined) {
			spans.push({ start_us: open, end_us: Math.round(Number(e[1]) * 1e6) });
			open = undefined;
		}
	}
	if (open !== undefined && open < endUs)
		spans.push({ start_us: open, end_us: endUs });
	return spans;
}

/**
 * Silences below `thresholdDb` lasting at least `minSilenceUs`. `muteFirstUs` treats the first part as
 * silent, so a short noise blip at the very start does not stop the lead trim (#43).
 */
export async function detectSilences(
	path: string,
	options: { thresholdDb: number; minSilenceUs: number; muteFirstUs?: number },
): Promise<Span[]> {
	const end = await durationUs(path);
	const mute = options.muteFirstUs
		? `volume=enable='lt(t,${options.muteFirstUs / 1e6})':volume=0,`
		: "";
	const log = await runTool([
		FFMPEG,
		"-nostdin",
		"-hide_banner",
		"-i",
		path,
		"-af",
		`${mute}silencedetect=noise=${options.thresholdDb}dB:d=${options.minSilenceUs / 1e6}`,
		"-f",
		"null",
		"-",
	]);
	return parseSilences(log, end);
}

/** The loudest sample in ffmpeg volumedetect output (`max_volume`, dBFS); undefined when there is none or it is -inf. */
export function parseMaxVolume(log: string): number | undefined {
	const m = log.match(/max_volume: (-?[0-9.]+) dB/);
	if (!m) return undefined;
	const db = Number(m[1]);
	return Number.isFinite(db) ? db : undefined;
}

/**
 * #1716: the pauses of recorded speech in a file (its first audio stream, the picture not decoded): silences below the
 * file's measured peak minus `below_peak_db`, at least `min_silence_us` long (rules.json `recorded_onset`). Empty when
 * ffmpeg reports no peak; throws (ProviderError) when ffmpeg cannot read the file or it has no audio stream.
 */
export async function recordedPauses(
	path: string,
	rules: Pick<
		typeof SPEECH_RULES.recorded_onset,
		"below_peak_db" | "min_silence_us"
	> = SPEECH_RULES.recorded_onset,
): Promise<Span[]> {
	const audio = [
		"-nostdin",
		"-hide_banner",
		"-i",
		path,
		"-vn",
		"-map",
		"0:a:0",
	];
	const peak = parseMaxVolume(
		await runTool([FFMPEG, ...audio, "-af", "volumedetect", "-f", "null", "-"]),
	);
	if (peak === undefined) return [];
	const end = await durationUs(path);
	const log = await runTool([
		FFMPEG,
		...audio,
		"-af",
		`silencedetect=noise=${peak - rules.below_peak_db}dB:d=${rules.min_silence_us / 1e6}`,
		"-f",
		"null",
		"-",
	]);
	return parseSilences(log, end);
}

export interface TrimWindow {
	readonly from_us: number;
	readonly to_us: number;
	/** First sound, inside the window. */
	readonly onset_us: number;
}

/**
 * Keep window of one clip (#43): the lead silence is the silence that starts at 0 (measured at the low
 * threshold with the first blip muted); the window starts `keep` before the onset so a weak first sound is
 * kept. The tail is the silence that runs to the end, measured at the tail threshold, plus its keep.
 */
export function trimWindow(
	lead: readonly Span[],
	tail: readonly Span[],
	durationUs: number,
	rules = SPEECH_RULES,
): TrimWindow {
	const first = lead.find((s) => s.start_us <= 1_000);
	const onset = first ? Math.min(first.end_us, durationUs) : 0;
	const last = tail.find(
		(s) => s.end_us >= durationUs - 1_000 && s.start_us > onset,
	);
	const soundEnd = last ? last.start_us : durationUs;
	const from = Math.max(0, onset - rules.lead_trim.keep_us);
	const to = Math.min(durationUs, soundEnd + rules.tail_trim.keep_us);
	if (to <= from) return { from_us: 0, to_us: durationUs, onset_us: 0 };
	return { from_us: from, to_us: to, onset_us: onset };
}

/** Trim one raw clip into `dst` (48 kHz mono). Returns the kept length and the onset inside it. */
export async function trimClip(
	src: string,
	dst: string,
): Promise<{ duration_us: number; onset_us: number; window: TrimWindow }> {
	const total = await durationUs(src);
	const r = SPEECH_RULES;
	const [lead, tail] = await Promise.all([
		detectSilences(src, {
			thresholdDb: r.lead_trim.threshold_db,
			minSilenceUs: r.lead_trim.min_silence_us,
			muteFirstUs: r.lead_trim.ignore_first_us,
		}),
		detectSilences(src, {
			thresholdDb: r.tail_trim.threshold_db,
			minSilenceUs: r.tail_trim.min_silence_us,
		}),
	]);
	const w = trimWindow(lead, tail, total);
	await runTool([
		FFMPEG,
		"-nostdin",
		"-y",
		"-v",
		"error",
		"-i",
		src,
		"-af",
		`atrim=start=${w.from_us / 1e6}:end=${w.to_us / 1e6},asetpts=PTS-STARTPTS`,
		"-ar",
		"48000",
		"-ac",
		"1",
		"-c:a",
		"pcm_s16le",
		dst,
	]);
	return {
		duration_us: await durationUs(dst),
		onset_us: w.onset_us - w.from_us,
		window: w,
	};
}

export function atempoChain(tempo: number): string {
	const parts: string[] = [];
	let t = tempo;
	while (t > 2) {
		parts.push("atempo=2.0");
		t /= 2;
	}
	while (t < 0.5) {
		parts.push("atempo=0.5");
		t /= 0.5;
	}
	parts.push(`atempo=${t.toFixed(4)}`);
	return parts.join(",");
}

/** Join trimmed clips with `gapUs` of silence and play the whole at `tempo` into `out` (48 kHz mono wav). */
export async function joinAndFit(
	clips: readonly string[],
	tempo: number,
	gapUs: number,
	out: string,
	workDir: string,
): Promise<void> {
	const gap = join(workDir, "gap.wav");
	await runTool([
		FFMPEG,
		"-nostdin",
		"-y",
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"anullsrc=r=48000:cl=mono",
		"-t",
		String(gapUs / 1e6),
		"-c:a",
		"pcm_s16le",
		gap,
	]);
	const list = join(workDir, "join.txt");
	writeFileSync(
		list,
		clips
			.map(
				(c, i) =>
					`file '${c.replaceAll("'", "'\\''")}'\n${i < clips.length - 1 ? `file '${gap}'\n` : ""}`,
			)
			.join(""),
	);
	await runTool([
		FFMPEG,
		"-nostdin",
		"-y",
		"-v",
		"error",
		"-f",
		"concat",
		"-safe",
		"0",
		"-i",
		list,
		"-af",
		atempoChain(tempo),
		"-ar",
		"48000",
		"-ac",
		"1",
		"-c:a",
		"pcm_s16le",
		out,
	]);
}
