// The export's cover (커버, #1164): a JPEG named `<name>.cover.jpg` (core `coverFileOf`), at the video's
// size. A frame cover is the exported video's own frame (decoded from the finished file, so it is the picture the
// viewer sees, alpha flattened on black); an image cover is the image asset filled into the video's size (scaled to
// cover, centre crop). ffmpeg is a separate program (packages/core/ffmpeg/README.md).
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { runCapture } from "@fishcut/core/ffmpeg/audio";

export interface CoverJob {
	/** The finished video file (frame covers) — read only. */
	video: string;
	/** Output frame index of the cover frame, or null for an image cover. */
	frame: number | null;
	/** The image file of an image cover, or null. */
	image: string | null;
	width: number;
	height: number;
	out: string;
	ffmpeg?: string;
}

/** ffmpeg arguments that write the cover JPEG. */
export function coverArgs(job: CoverJob): string[] {
	const base = ["-hide_banner", "-v", "error", "-y"];
	const jpeg = [
		"-frames:v",
		"1",
		"-q:v",
		"2",
		"-update",
		"1",
		"-f",
		"image2",
		job.out,
	];
	if (job.image !== null)
		return [
			...base,
			"-i",
			job.image,
			"-vf",
			`scale=${job.width}:${job.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${job.width}:${job.height}`,
			...jpeg,
		];
	// select by output frame number: frame-exact, whatever the container's seek points are
	return [
		...base,
		"-i",
		job.video,
		"-vf",
		`select=eq(n\\,${job.frame ?? 0})`,
		"-fps_mode",
		"passthrough",
		...jpeg,
	];
}

export async function writeCover(job: CoverJob): Promise<void> {
	const { code, stderr } = await runCapture([
		job.ffmpeg ?? FFMPEG,
		...coverArgs(job),
	]);
	if (code !== 0)
		throw new Error(
			`ffmpeg could not write the cover (exit ${code}): ${stderr.trim().split("\n").slice(-2).join(" | ")}`,
		);
}
