import type { Json } from "../../kernel/index.ts";
import type { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

export type AudioGenerationCapability =
	| typeof CAPABILITIES.musicGeneration
	| typeof CAPABILITIES.soundEffectGeneration;

/** Music and sound effects use distinct capabilities and the same file-only contract. */
export interface AudioRequest {
	readonly model: ModelEntry;
	readonly prompt: string;
	/** Write encoded audio to this exact absolute path; the worker probes the encoded container. */
	readonly out: string;
}
export interface AudioResult {
	readonly path: string;
	readonly bytes: number;
	/** Effective provider settings, including defaults, for reproducible asset provenance. No secrets. */
	readonly generation_params?: { readonly [key: string]: Json };
}
export interface AudioGeneration {
	generate(req: AudioRequest, ctx: RunContext): Promise<AudioResult>;
}
