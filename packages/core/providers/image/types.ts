// Capability "image_generation": a text prompt in, one image file out. Plain fields; no document anywhere.
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

export interface ImageRequest {
	readonly model: ModelEntry;
	readonly prompt: string;
	/** Absolute path of the file to write (the extension says the file type the provider returns). */
	readonly out: string;
}

export interface ImageResult {
	readonly path: string;
	/** Image bytes written. */
	readonly bytes: number;
	/** The id of the agent session that drew it, when the provider is an agent (Codex), for the 출처 기록. */
	readonly session?: string;
}

export interface ImageGeneration {
	/** A provider that takes a shorter prompt than the shared limit (a local agent: Codex) says how long. */
	readonly maxPrompt?: number;
	generate(req: ImageRequest, ctx: RunContext): Promise<ImageResult>;
}
