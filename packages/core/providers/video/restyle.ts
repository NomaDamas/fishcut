// Capability "video_restyle" (AI 화풍, docs/glossary.md): one video file and a description of the look in, one
// video file of the same length out. Plain fields; no document anywhere. No provider is registered yet: a provider
// module (FISHCUT_PROVIDER_MODULES, setup.ts) adds one and its models, and the daemon's `video.restyle` job
// (apps/server/src/restyle-jobs.ts) starts working without other changes.
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

export interface RestyleRequest {
	readonly model: ModelEntry;
	/** Absolute path of the video to redraw. */
	readonly input: string;
	/** Source range to redraw, µs of the input (the segment's asset range). */
	readonly range: { readonly in_us: number; readonly out_us: number };
	/** The look, in words ("watercolour", "anime cel shading"). */
	readonly prompt: string;
	/** Absolute path of the video file to write (mp4). Its length is the range's. */
	readonly out: string;
}

export interface RestyleResult {
	readonly path: string;
	readonly bytes: number;
}

export interface VideoRestyle {
	restyle(req: RestyleRequest, ctx: RunContext): Promise<RestyleResult>;
}
