// ReferenceSeparation: 소리 분리 of a reference (glossary): split its sound into 말소리 (speech and singing, the model's
// `vocals`) and 배경음 (everything else: music, effects, ambience). The request is a video file and its length; the
// result is two wav files in the provider's work folder and the model that made them. A provider never sees the video
// document: the daemon (apps/server/src/reference-jobs.ts) moves the files into the project, writes their paths on the
// reference asset and marks 효과음 후보 (sfx.ts) as notes. Tests use a fake provider through the same seam
// (test/fake-separation.ts).
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

export interface SeparationRequest {
	readonly model: ModelEntry;
	/** Absolute path of the reference video. */
	readonly video: string;
	/** Length of the video in µs (the probe's). */
	readonly duration_us: number;
}

export interface SeparationResult {
	/** Absolute path of the 말소리 wav, inside `ctx.workDir`. */
	readonly vocals: string;
	/** Absolute path of the 배경음 wav, inside `ctx.workDir`. */
	readonly background: string;
	/** Model and tool versions that made the two files, kept on the asset ("htdemucs, demucs 4.1.0, torch 2.15.0, cpu"). */
	readonly separated_with: string;
}

export interface ReferenceSeparation {
	separate(req: SeparationRequest, ctx: RunContext): Promise<SeparationResult>;
}
