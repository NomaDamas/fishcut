import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Runner } from "../capcut-proof/types.ts";
import type { AudioFact } from "./draft-facts.ts";

// Audio for the BGM metric. The pinned ffmpeg (`FFMPEG` of @fishcut/core/ffmpeg) decodes to mono f32 at a low
// rate; the correlation needs the shape of the waveform, not its band.

export const RATE = 4000;

export interface AudioIo {
	readonly run: Runner;
	readonly env: Readonly<Record<string, string>>;
	readonly cwd: string;
}

async function toSamples(
	io: AudioIo,
	args: string[],
	out: string,
): Promise<Float32Array> {
	mkdirSync(dirname(out), { recursive: true });
	const r = await io.run(
		[
			// the pinned build, never a name looked up on PATH (packages/core/ffmpeg/README.md)
			FFMPEG,
			"-v",
			"error",
			"-y",
			...args,
			"-ac",
			"1",
			"-ar",
			String(RATE),
			"-f",
			"f32le",
			out,
		],
		{
			cwd: io.cwd,
			env: io.env,
			timeoutMs: 600_000,
		},
	);
	if (r.code !== 0)
		throw new Error(`ffmpeg failed: ${(r.stderr || r.stdout).slice(0, 300)}`);
	const buf = readFileSync(out);
	return new Float32Array(
		buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
	);
}

/** A whole audio file as mono samples, padded or cut to `seconds` when given. */
export function decodeFile(
	io: AudioIo,
	file: string,
	out: string,
	seconds?: number,
): Promise<Float32Array> {
	return toSamples(
		io,
		["-i", file, ...(seconds ? ["-af", "apad", "-t", String(seconds)] : [])],
		out,
	);
}

const HI = 48_000;

/** The playing speed of a part: its source length over its length on the timeline (1 when the source range is unknown). */
export function speedOf(p: AudioFact): number {
	if (p.source_out_us === undefined || p.duration_us <= 0) return 1;
	const speed = (p.source_out_us - p.source_in_us) / p.duration_us;
	return speed > 0 && Number.isFinite(speed) ? speed : 1;
}

/**
 * One part as the renderer plays it: the source range (`source_in_us`, speed times the length), the speed, the volume
 * and the fades, then the delay. The speed is a time map (resampling): the renderer keeps the pitch of a `keep_pitch`
 * part by playing grains along the same time map, and a stretch built by another tool (ffmpeg `atempo`) moves the
 * waveform out of phase with it, so a correlation of the waveforms would measure the stretcher instead of the draft.
 * The pitch shift of a resampled part is under 1 semitone at the speeds the remake uses.
 */
export function placementChain(p: AudioFact, i: number): string {
	const speed = speedOf(p);
	const s = p.source_in_us / 1e6;
	const d = p.duration_us / 1e6;
	// whole samples at the render rate, like the mixer's `sampleAtOrAfterUs`: a delay in whole ms (the old
	// `adelay=<ms>`) puts a start off by up to 0.5 ms, and identical long sounds that overlap (the dings of R2) then
	// sum with a different phase than the render's, so the correlation fell although the draft was right (#1531).
	const delay = Math.ceil((p.at_us * HI) / 1e6 - 1e-6);
	const steps = [
		`atrim=start=${s}:duration=${d * speed}`,
		"asetpts=PTS-STARTPTS",
	];
	if (Math.abs(speed - 1) > 1e-9)
		steps.push(`aresample=${HI}`, `asetrate=${HI * speed}`, `aresample=${HI}`);
	if (p.volume !== undefined && Math.abs(p.volume - 1) > 1e-9)
		steps.push(`volume=${p.volume}`);
	const fin = (p.fade_in_us ?? 0) / 1e6;
	const fout = (p.fade_out_us ?? 0) / 1e6;
	if (fin > 0) steps.push(`afade=t=in:st=0:d=${fin}`);
	if (fout > 0) steps.push(`afade=t=out:st=${Math.max(0, d - fout)}:d=${fout}`);
	// the sample count is at the rate of the stream the filter reads, so bring it to HI first (a 44.1 kHz source
	// would otherwise be delayed by 44100/48000 of the time)
	if (Math.abs(speed - 1) <= 1e-9) steps.push(`aresample=${HI}`);
	steps.push(`adelay=${delay}S|${delay}S`, `aresample=${RATE}`);
	return `[${i}:a]${steps.join(",")}[a${i}]`;
}

/**
 * The mix of the given audio 조각 as the draft places them: each one cut from its source at `source_in_us` for its length
 * and delayed to its timeline start. `seconds` is the length of the result.
 */
export function placementStem(
	io: AudioIo,
	parts: readonly AudioFact[],
	out: string,
	seconds: number,
): Promise<Float32Array> {
	const usable = parts.filter((p) => p.file !== undefined);
	if (usable.length === 0)
		return Promise.resolve(new Float32Array(Math.round(seconds * RATE)));
	const inputs = usable.flatMap((p) => ["-i", p.file as string]);
	const chains = usable.map((p, i) => placementChain(p, i));
	const mix = `${usable.map((_, i) => `[a${i}]`).join("")}amix=inputs=${usable.length}:normalize=0:duration=longest,apad[m]`;
	return toSamples(
		io,
		[
			...inputs,
			"-filter_complex",
			`${chains.join(";")};${mix}`,
			"-map",
			"[m]",
			"-t",
			String(seconds),
			"-frames:a",
			String(Math.round(seconds * RATE)),
		],
		out,
	);
}
