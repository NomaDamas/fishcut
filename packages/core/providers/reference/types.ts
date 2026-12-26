// ReferenceAnalysis: measure a reference video (glossary 레퍼런스) for its 편집점 (the times one 컷 ends and the next
// begins) and its 전사 (what is said, with times). The request is plain data (a file and a few switches); the
// result is plain times and text. A provider never sees the video document: the daemon
// (apps/server/src/reference-jobs.ts) turns the result into notes on the reference's own time.

import type { Json } from "../../kernel/index.ts";
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

/** Transcription language: "auto" lets the transcriber detect it. */
export type ReferenceLanguage = "auto" | "ko" | "en";
export const REFERENCE_LANGUAGES: readonly ReferenceLanguage[] = [
	"auto",
	"ko",
	"en",
];

export interface ReferenceRequest {
	readonly model: ModelEntry;
	/** Absolute path of the reference video. */
	readonly video: string;
	/** Length of the video in µs (the probe's), so the provider does not probe again. */
	readonly duration_us: number;
	readonly language: ReferenceLanguage;
	/** Also transcribe the speech (slow, model-bound). false: 편집점 only. */
	readonly transcript: boolean;
	/** Optional project-owned artifact directory for rich provider output. */
	readonly artifact_dir?: string;
	readonly full_analysis?: boolean;
}

/** One transcribed stretch of speech on the reference's time. */
export interface TranscriptLine {
	readonly start_us: number;
	readonly end_us: number;
	readonly text: string;
}

export interface ReferenceResult {
	/** 편집점 times inside the video, ascending, without 0 and the end. */
	readonly cuts_us: readonly number[];
	/** Transcribed lines in time order; empty when not asked or nothing was said. */
	readonly lines: readonly TranscriptLine[];
	/** Where the transcript came from (tool, model, cache), or null when none was asked. */
	readonly transcript_source: string | null;
	/** Optional rich provider analysis; kept outside the note contract. */
	readonly analysis?: { readonly [key: string]: Json };
}

export interface ReferenceAnalysis {
	analyze(req: ReferenceRequest, ctx: RunContext): Promise<ReferenceResult>;
}
