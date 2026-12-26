// ffprobe summary of a media file: size, durations, frame rate, whether an audio stream is present.
// Library: probeMedia(path). CLI: bun probe.ts <file> [--size 1080x1920] [--audio] [--duration SEC]
// [--within-frames N] [--duration-of container|video]. The CLI prints the summary as JSON and exits 1 when
// an expectation fails (one reason per line on stderr), 2 on a tool error.
import { parseArgs } from "node:util";
import { FFPROBE } from "../../../packages/core/ffmpeg/index.ts";
import { lastLines, run, ToolError } from "./exec.ts";

/** The 9:16 canvas every Proof export is expected to have (the one copy of the string). */
export const SHORTS_SIZE = "1080x1920";

export interface MediaSummary {
	path: string;
	hasVideo: boolean;
	hasAudio: boolean;
	width: number | null;
	height: number | null;
	fps: number | null;
	frameCount: number | null;
	/** Container duration; null for a still image. */
	durationSec: number | null;
	videoDurationSec: number | null;
	audioDurationSec: number | null;
	audioCodec: string | null;
	sampleRate: number | null;
	channels: number | null;
}

interface FfprobeStream {
	codec_type?: string;
	codec_name?: string;
	width?: number;
	height?: number;
	avg_frame_rate?: string;
	r_frame_rate?: string;
	nb_frames?: string;
	duration?: string;
	sample_rate?: string;
	channels?: number;
}

function num(value: string | undefined): number | null {
	if (value === undefined) return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

function rational(value: string | undefined): number | null {
	if (!value) return null;
	const [a, b] = value.split("/").map(Number);
	if (a === undefined || b === undefined || !b || !Number.isFinite(a / b))
		return null;
	return a / b;
}

export async function probeMedia(path: string): Promise<MediaSummary> {
	const r = await run([
		FFPROBE,
		"-v",
		"error",
		"-print_format",
		"json",
		"-show_format",
		"-show_streams",
		path,
	]);
	if (r.code !== 0)
		throw new ToolError(`ffprobe failed for ${path}: ${lastLines(r.stderr)}`);
	const json = JSON.parse(new TextDecoder().decode(r.stdout)) as {
		streams?: FfprobeStream[];
		format?: { duration?: string };
	};
	const streams = json.streams ?? [];
	const video = streams.find((s) => s.codec_type === "video");
	const audio = streams.find((s) => s.codec_type === "audio");
	const durationSec = num(json.format?.duration);
	if (durationSec === null && !video) {
		throw new ToolError(
			`ffprobe found no video stream and no duration in ${path}`,
		);
	}
	return {
		path,
		hasVideo: video !== undefined,
		hasAudio: audio !== undefined,
		width: video?.width ?? null,
		height: video?.height ?? null,
		fps: rational(video?.avg_frame_rate) ?? rational(video?.r_frame_rate),
		frameCount: num(video?.nb_frames),
		durationSec,
		videoDurationSec: num(video?.duration),
		audioDurationSec: num(audio?.duration),
		audioCodec: audio?.codec_name ?? null,
		sampleRate: num(audio?.sample_rate),
		channels: audio?.channels ?? null,
	};
}

export interface Expectations {
	size?: string;
	audio?: boolean;
	durationSec?: number;
	withinFrames?: number;
	durationOf?: "container" | "video";
}

/** Reasons the summary misses the expectations; an empty list means it meets them. */
export function checkExpectations(s: MediaSummary, e: Expectations): string[] {
	const problems: string[] = [];
	if (e.size !== undefined) {
		const actual =
			s.width === null ? "no video stream" : `${s.width}x${s.height}`;
		if (actual !== e.size)
			problems.push(`size is ${actual}, expected ${e.size}`);
	}
	if (e.audio && !s.hasAudio) problems.push("no audio stream");
	if (e.durationSec !== undefined) {
		const of = e.durationOf ?? "container";
		const actual = of === "video" ? s.videoDurationSec : s.durationSec;
		const frames = e.withinFrames ?? 1;
		if (actual === null) {
			problems.push(`no ${of} duration to compare`);
		} else if (s.fps === null) {
			problems.push(
				"no frame rate to measure the duration tolerance in frames",
			);
		} else {
			const allowed = frames / s.fps;
			const diff = Math.abs(actual - e.durationSec);
			if (diff > allowed + 1e-9) {
				problems.push(
					`${of} duration ${actual.toFixed(4)}s differs from ${e.durationSec}s by ${diff.toFixed(4)}s, more than ${frames} frame(s) (${allowed.toFixed(4)}s at ${s.fps.toFixed(3)} fps)`,
				);
			}
		}
	}
	return problems;
}

if (import.meta.main) {
	try {
		const { values, positionals } = parseArgs({
			args: Bun.argv.slice(2),
			allowPositionals: true,
			options: {
				size: { type: "string" },
				audio: { type: "boolean" },
				duration: { type: "string" },
				"within-frames": { type: "string" },
				"duration-of": { type: "string" },
			},
		});
		const file = positionals[0];
		if (!file)
			throw new ToolError(
				"usage: probe.ts <file> [--size WxH] [--audio] [--duration SEC] [--within-frames N]",
			);
		const summary = await probeMedia(file);
		const problems = checkExpectations(summary, {
			size: values.size,
			audio: values.audio,
			durationSec:
				values.duration === undefined ? undefined : Number(values.duration),
			withinFrames:
				values["within-frames"] === undefined
					? undefined
					: Number(values["within-frames"]),
			durationOf: values["duration-of"] === "video" ? "video" : "container",
		});
		console.log(JSON.stringify(summary));
		for (const p of problems) console.error(p);
		process.exit(problems.length === 0 ? 0 : 1);
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exit(2);
	}
}
