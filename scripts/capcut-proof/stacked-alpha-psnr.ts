// Colour error of the stacked-alpha path (#1347, #1350): an alpha clip (ProRes 4444 or VP9 alpha WebM) is derived to
// the stacked H.264 copy, drawn by the real export page over a flat background, and each sampled frame is compared
// with ffmpeg compositing the original clip over the same background. Prints PSNR over the whole frame and over the
// pixels whose alpha is not 0 or 255 (the edges, where an alpha error shows most). The clip is read only; nothing is
// written outside a temp folder.
//
//   bun scripts/capcut-proof/stacked-alpha-psnr.ts <alpha clip> [--frames 0,40,80] [--width 1920 --height 1080]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "../../packages/core/document/index.ts";
import { FFMPEG, FFPROBE } from "../../packages/core/ffmpeg/index.ts";
import { createDefaultKinds } from "../../packages/core/kinds/index.ts";
import { playable } from "../../apps/server/src/derived-media.ts";
import { renderFrames } from "../../apps/server/src/export/render.ts";

const args = process.argv.slice(2);
const clip = args.find((a) => !a.startsWith("--"));
if (!clip) throw new Error("usage: stacked-alpha-psnr.ts <alpha clip>");
const opt = (name: string, def: string) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? (args[i + 1] as string) : def;
};
const W = Number(opt("width", "1920"));
const H = Number(opt("height", "1080"));
const FPS = 30;
const frames = opt("frames", "0,40,80").split(",").map(Number);
const BG = "0x336699";

function sh(argv: string[]): Uint8Array {
	const r = Bun.spawnSync(argv);
	if (r.exitCode !== 0) throw new Error(`${argv.join(" ")}: ${r.stderr}`);
	return r.stdout;
}
const temp = mkdtempSync(join(tmpdir(), "stacked-psnr-"));
try {
	const probe = JSON.parse(
		new TextDecoder().decode(
			sh([
				FFPROBE,
				"-v",
				"error",
				"-show_entries",
				"format=duration",
				"-of",
				"json",
				clip,
			]),
		),
	);
	const durUs = Math.round(Number(probe.format.duration) * 1e6);
	const derived = await playable(clip, join(temp, "derived"));
	if (!derived.stacked) throw new Error("the clip has no alpha (not derived)");
	const bg = join(temp, "bg.mp4");
	sh([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		`color=c=${BG}:s=${W}x${H}:r=${FPS}:d=${Math.ceil(durUs / 1e6)}`,
		"-vf",
		"scale=out_color_matrix=bt709:out_range=tv,format=yuv444p",
		"-colorspace",
		"bt709",
		"-color_primaries",
		"bt709",
		"-color_trc",
		"bt709",
		"-c:v",
		"libx264",
		"-crf",
		"0",
		bg,
	]);
	const kinds = createDefaultKinds();
	const asset = (id: string) =>
		createAsset(kinds, {
			id,
			kind: "video",
			props: { width: W, height: H, duration_us: durUs, has_audio: false },
		});
	const seg = (id: string, a: string) =>
		createSegment(kinds, {
			id,
			kind: "video",
			asset_id: a,
			at_us: 0,
			duration_us: durUs,
		});
	const doc = {
		...createDocument({
			name: "t",
			canvas: { width: W, height: H, fps: { num: FPS, den: 1 } },
		}),
		assets: [asset("b"), asset("a")],
		tracks: [
			createTrack({ id: "lo", type: "visual", layer: 0, segments: [seg("s0", "b")] }),
			createTrack({ id: "hi", type: "visual", layer: 1, segments: [seg("s1", "a")] }),
		],
	};
	const out = join(temp, "out.mkv");
	await renderFrames({
		doc: doc as never,
		sources: {
			b: { file: bg, kind: "video", alpha: false },
			a: { file: derived.file, kind: "video", alpha: true, stacked: true },
		},
		fontDirs: [],
		mode: "export",
		kind: "lossless",
		out,
		workDir: join(temp, "work"),
		frames,
	});
	const rgb = (file: string, filter: string[]) =>
		sh([FFMPEG, "-v", "error", "-i", file, ...filter, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
	const got = rgb(out, []);
	const size = W * H * 3;
	const psnr = (a: Uint8Array, b: Uint8Array, mask?: Uint8Array) => {
		let s = 0;
		let n = 0;
		for (let i = 0; i < a.length; i += 3) {
			if (mask && !mask[i / 3]) continue;
			for (let c = 0; c < 3; c++) s += ((a[i + c] as number) - (b[i + c] as number)) ** 2;
			n += 3;
		}
		if (n === 0) return Number.NaN;
		const m = s / n;
		return m === 0 ? 99 : 10 * Math.log10(65025 / m);
	};
	for (const [i, f] of frames.entries()) {
		const t = (f / FPS).toFixed(6);
		const want = sh([
			FFMPEG, "-v", "error", "-ss", t, "-i", bg,
			"-ss", t, "-i", clip,
			"-filter_complex", "[0:v][1:v]overlay=format=auto:shortest=1,format=rgb24",
			"-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
		]);
		const alpha = sh([
			FFMPEG, "-v", "error", "-ss", t, "-i", clip,
			"-vf", "alphaextract,format=gray", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-",
		]);
		const edge = new Uint8Array(W * H);
		for (let p = 0; p < W * H; p++) edge[p] = (alpha[p] as number) > 0 && (alpha[p] as number) < 255 ? 1 : 0;
		const frame = got.subarray(i * size, (i + 1) * size);
		console.log(
			`frame ${f}: PSNR whole=${psnr(frame, want).toFixed(1)} dB, alpha edge pixels=${psnr(frame, want, edge).toFixed(1)} dB (${edge.reduce((a, b) => a + b, 0)} px)`,
		);
	}
} finally {
	rmSync(temp, { recursive: true, force: true });
}
