// The shazamio provider: the unofficial Shazam client behind the file contract. python/shazam_job.py cuts each
// window with ffmpeg and sends it to Shazam through shazamio. shazamio is not vendored; `uv run --with` fetches
// the pinned version when the program starts. Temporary: Apple's ShazamKit replaces it as another provider
// class (docs/decisions.md, 2026-11-10); callers pick a provider by model, so they do not change.
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import { UvScriptProvider } from "../local.ts";
import type { RunContext } from "../provider.ts";
import {
	checkMusicRequest,
	type MusicRecognition,
	type MusicRecognitionRequest,
	type MusicRecognitionResult,
	readMusicResult,
} from "./types.ts";

export const SHAZAMIO_SPEC = "shazamio==0.9.0";
export const SHAZAM_JOB = join(import.meta.dir, "python", "shazam_job.py");

export class ShazamioProvider
	extends UvScriptProvider
	implements MusicRecognition
{
	readonly id = "shazamio";
	readonly label = "Shazam";
	readonly description =
		"Shazam에 비공식 방법으로 물어 곡을 알아냅니다. 인터넷이 필요합니다.";
	readonly capabilities = [CAPABILITIES.musicRecognition];

	protected readonly script = SHAZAM_JOB;
	protected override readonly uvWith = SHAZAMIO_SPEC;

	async recognize(
		req: MusicRecognitionRequest,
		ctx: RunContext,
	): Promise<MusicRecognitionResult> {
		checkMusicRequest(req);
		const raw = await this.exchange<unknown>(
			"music",
			{ file: req.file, segments: req.segments },
			ctx,
		);
		return readMusicResult(raw, req.segments, this.id);
	}
}
