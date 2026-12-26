// The local 자동 배경 제거 provider: macOS Vision's foreground segmentation (VNGenerateForegroundInstanceMaskRequest,
// macOS 14+). The model is part of the OS, so nothing is downloaded. Three programs in one pipe, frames never
// touch the disk: ffmpeg decodes the range to raw RGBA, apple-vision/remove-background.swift sets each frame's alpha
// to the mask of every foreground instance, and ffmpeg encodes WebM VP9 with alpha plus the range's sound (Opus).
// ffmpeg is a separate program (never linked).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG, FFPROBE, ffmpegMissing } from "../../ffmpeg/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { eachLine } from "../external.ts";
import { onPath } from "../local.ts";
import { Provider, ProviderError, type RunContext } from "../provider.ts";
import { runTool } from "../speech/audio.ts";
import type {
	BackgroundRemoval,
	BackgroundRemovalRequest,
	BackgroundRemovalResult,
} from "./background-removal.ts";

export const REMOVE_BACKGROUND_SCRIPT = join(
	import.meta.dir,
	"apple-vision",
	"remove-background.swift",
);

/** The first macOS with VNGenerateForegroundInstanceMaskRequest. */
const MIN_MACOS = 14;

interface VideoFacts {
	width: number;
	height: number;
	fps: string;
	hasAudio: boolean;
}

async function facts(file: string): Promise<VideoFacts> {
	const out = await runTool([
		FFPROBE,
		"-v",
		"error",
		"-show_entries",
		"stream=codec_type,width,height,r_frame_rate:stream_side_data=rotation",
		"-of",
		"json",
		file,
	]);
	const streams = (
		JSON.parse(out) as {
			streams?: {
				codec_type?: string;
				width?: number;
				height?: number;
				r_frame_rate?: string;
			}[];
		}
	).streams;
	const v = streams?.find((s) => s.codec_type === "video");
	if (!v?.width || !v.height)
		throw new ProviderError("bad_input", `${file} has no video stream`);
	return {
		width: v.width,
		height: v.height,
		fps: v.r_frame_rate ?? "30/1",
		hasAudio: streams?.some((s) => s.codec_type === "audio") ?? false,
	};
}

const seconds = (us: number) => (us / 1e6).toFixed(6);

export class AppleVisionProvider extends Provider implements BackgroundRemoval {
	readonly id = "apple-vision";
	readonly label = "macOS Vision 전경 분리 (이 기기, macOS 기본)";
	readonly capabilities = [CAPABILITIES.backgroundRemoval];
	readonly runs = "local" as const;

	override async available(): Promise<{ ok: boolean; reason?: string }> {
		if (process.platform !== "darwin")
			return { ok: false, reason: "macOS Vision runs on macOS only" };
		const major = Number(
			Bun.spawnSync(["sw_vers", "-productVersion"])
				.stdout.toString()
				.split(".")[0],
		);
		if (!(major >= MIN_MACOS))
			return { ok: false, reason: `needs macOS ${MIN_MACOS} or newer` };
		if (!onPath("swift")) return { ok: false, reason: "swift is not on PATH" };
		const ffmpeg = ffmpegMissing();
		if (ffmpeg) return { ok: false, reason: ffmpeg };
		return { ok: true };
	}

	async removeBackground(
		req: BackgroundRemovalRequest,
		ctx: RunContext,
	): Promise<BackgroundRemovalResult> {
		const ready = await this.available();
		if (!ready.ok)
			throw new ProviderError("unavailable", ready.reason ?? "unavailable");
		const f = await facts(req.input);
		const span = req.range.out_us - req.range.in_us;
		if (span <= 0) throw new ProviderError("bad_input", "the range is empty");
		const [num, den] = f.fps.split("/").map(Number);
		const fps = num && den ? num / den : 30;
		const expected = Math.max(1, Math.round((span / 1e6) * fps));
		ctx.progress?.(0.02, "배경 찾는 중");
		const decode = Bun.spawn(
			[
				FFMPEG,
				"-nostdin",
				"-v",
				"error",
				"-ss",
				seconds(req.range.in_us),
				"-t",
				seconds(span),
				"-i",
				req.input,
				"-map",
				"0:v:0",
				"-f",
				"rawvideo",
				"-pix_fmt",
				"rgba",
				"-",
			],
			{ stdin: "ignore", stdout: "pipe", stderr: "pipe" },
		);
		const vision = Bun.spawn(
			["swift", REMOVE_BACKGROUND_SCRIPT, String(f.width), String(f.height)],
			{ stdin: decode.stdout, stdout: "pipe", stderr: "pipe" },
		);
		const encode = Bun.spawn(
			[
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-f",
				"rawvideo",
				"-pix_fmt",
				"rgba",
				"-s",
				`${f.width}x${f.height}`,
				"-r",
				f.fps,
				"-i",
				"-",
				...(f.hasAudio
					? [
							"-ss",
							seconds(req.range.in_us),
							"-t",
							seconds(span),
							"-i",
							req.input,
						]
					: []),
				"-map",
				"0:v",
				...(f.hasAudio
					? ["-map", "1:a:0", "-c:a", "libopus", "-b:a", "160k"]
					: []),
				"-c:v",
				"libvpx-vp9",
				"-pix_fmt",
				"yuva420p",
				"-auto-alt-ref",
				"0",
				"-b:v",
				"0",
				"-crf",
				"24",
				"-row-mt",
				"1",
				"-deadline",
				"good",
				"-cpu-used",
				"4",
				req.out,
			],
			{ stdin: vision.stdout, stdout: "ignore", stderr: "pipe" },
		);
		const stopAll = () => {
			for (const p of [decode, vision, encode]) p.kill();
		};
		ctx.signal?.addEventListener("abort", stopAll, { once: true });
		let frames = 0;
		let empty = 0;
		const lines = eachLine(vision.stderr, (line) => {
			try {
				const j = JSON.parse(line) as { frame?: number; instances?: number };
				if (typeof j.frame === "number") {
					frames = j.frame + 1;
					if (j.instances === 0) empty++;
					ctx.progress?.(
						0.05 + 0.9 * Math.min(1, frames / expected),
						`${frames}/${expected} 프레임`,
					);
				}
			} catch {
				if (line.trim()) ctx.notice?.(`vision: ${line.trim()}`);
			}
		});
		const [dc, vc, ec] = await Promise.all([
			decode.exited,
			vision.exited,
			encode.exited,
			lines,
		]);
		ctx.signal?.removeEventListener("abort", stopAll);
		if (ctx.signal?.aborted)
			throw new ProviderError("cancelled", "자동 배경 제거 was stopped");
		const err = async (p: { stderr: ReadableStream<Uint8Array> }) =>
			(await new Response(p.stderr).text())
				.trim()
				.split("\n")
				.slice(-3)
				.join(" | ");
		if (dc !== 0)
			throw new ProviderError(
				"decode_failed",
				`ffmpeg decode exited ${dc}: ${await err(decode)}`,
			);
		if (vc !== 0)
			throw new ProviderError(
				"vision_failed",
				`remove-background.swift exited ${vc}`,
			);
		if (ec !== 0 || !existsSync(req.out))
			throw new ProviderError(
				"encode_failed",
				`ffmpeg encode exited ${ec}: ${await err(encode)}`,
			);
		ctx.progress?.(1, "배경 제거 끝");
		return { path: req.out, frames, empty_frames: empty };
	}
}
