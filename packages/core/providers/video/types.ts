import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

export interface VideoRequest {
	readonly model: ModelEntry;
	readonly prompt: string;
	readonly out: string;
}
export interface VideoResult {
	readonly path: string;
	readonly bytes: number;
}
export interface VideoGeneration {
	generate(req: VideoRequest, ctx: RunContext): Promise<VideoResult>;
}
