// AudioEmbedding (capability "audio_embedding"): 소리 묘사 (glossary), a sound file (or one stretch of it) described by an
// embedding vector in a space shared with sentences, plus a few plain numbers. 효과음 맞춤 (reference/sfx-match.ts) is
// the caller. The request is files and sentences; nothing here knows the video document. A provider is a class (CLAP
// today), the model is data (models.json: repo, revision, device), so another embedding model is a registration.
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

export interface SoundFeatures {
	/** Seconds the sound is within 35 dB of its peak. */
	readonly duration_s: number;
	readonly peak_db: number;
	readonly attack_ms: number;
	readonly decay_ms: number;
	readonly centroid_hz: number;
	/** Share of the energy above 4 kHz, 0..1. */
	readonly hf_ratio: number;
}

/** One stretch of a file to describe. */
export interface ClipRequest {
	readonly id: string;
	readonly path: string;
	readonly start_s?: number;
	readonly end_s?: number | null;
}

export interface ClipDescription {
	readonly id: string;
	/** Unit vector; null when the clip could not be read (see `error`). */
	readonly embedding: readonly number[] | null;
	readonly features: SoundFeatures | null;
	/** Length of the decoded clip in seconds. */
	readonly total_s: number | null;
	readonly error: string | null;
}

export interface Description {
	/** Model name and revision that made the numbers, kept in the report. */
	readonly model: string;
	readonly clips: readonly ClipDescription[];
	/** Text embeddings in the same space, by the sentence. */
	readonly texts: ReadonlyMap<string, readonly number[]>;
}

export interface AudioEmbeddingRequest {
	readonly model: ModelEntry;
	readonly clips: readonly ClipRequest[];
	readonly texts: readonly string[];
}

export interface AudioEmbedding {
	embed(req: AudioEmbeddingRequest, ctx: RunContext): Promise<Description>;
}

/** What 효과음 맞춤 is written against: a described-sound function with the model already chosen. */
export interface SfxEmbedder {
	embed(
		clips: readonly ClipRequest[],
		texts: readonly string[],
		ctx: RunContext,
	): Promise<Description>;
}

/** The model a bound embedder runs: `<id>@<revision or ->`, part of every cache key. */
export function embeddingModelKey(model: ModelEntry): string {
	const p = model.params;
	const rev = typeof p.revision === "string" ? p.revision : "-";
	const repo = typeof p.repo === "string" ? p.repo : "-";
	return `${model.id}|${repo}|${rev}`;
}

/** An `AudioEmbedding` provider bound to one model. */
export function bindEmbedder(
	provider: AudioEmbedding,
	model: ModelEntry,
): SfxEmbedder {
	return {
		embed: (clips, texts, ctx) => provider.embed({ model, clips, texts }, ctx),
	};
}
