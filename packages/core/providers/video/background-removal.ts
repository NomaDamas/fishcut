// Capability "background_removal" (자동 배경 제거, docs/glossary.md, #1169): one video file and a source range in, one
// video file with alpha out (WebM VP9 with alpha, the range's length, the source's sound). Plain fields; no document.
// The shipped provider is apple-vision (apple-vision.ts, macOS Vision's foreground segmentation, part of the OS). The
// daemon's `video.remove_background` job (apps/server/src/video-edit-jobs.ts) calls it.
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

export interface BackgroundRemovalRequest {
	readonly model: ModelEntry;
	/** Absolute path of the video. */
	readonly input: string;
	/** Source range to process, µs of the input (the segment's asset range). */
	readonly range: { readonly in_us: number; readonly out_us: number };
	/** Absolute path of the .webm to write (VP9 with alpha). */
	readonly out: string;
}

export interface BackgroundRemovalResult {
	readonly path: string;
	/** Frames written, and how many had no foreground (fully transparent). */
	readonly frames: number;
	readonly empty_frames: number;
}

export interface BackgroundRemoval {
	removeBackground(
		req: BackgroundRemovalRequest,
		ctx: RunContext,
	): Promise<BackgroundRemovalResult>;
}
