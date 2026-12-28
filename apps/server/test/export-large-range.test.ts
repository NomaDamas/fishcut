// #1341, #1305: a video file is decoded by WebCodecs from samples read by byte range, whatever its size, in the real
// export page (Electron): H.264, and HEVC with B-frames in a fragmented file (the layouts the old whole-file path
// sent to the <video> element or failed on).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { renderFrames } from "../src/export/render.ts";

const temp = mkdtempSync(join(tmpdir(), "export-large-range-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const W = 128;
const H = 96;
const N = 90;
function sh(args: string[]): Uint8Array {
	const r = Bun.spawnSync(args);
	if (r.exitCode !== 0) throw new Error(`${args.join(" ")}: ${r.stderr}`);
	return r.stdout;
}
/** 90 flat gray frames whose brightness says the frame number: 40 + 2.2 N. */
const SRC = [
	"-f",
	"lavfi",
	"-i",
	"nullsrc=s=128x96:r=30:d=3,geq=lum='40+N*2.2':cb=128:cr=128",
	"-pix_fmt",
	"yuv420p",
];
const avc = join(temp, "avc.mp4");
const hevc = join(temp, "hevc-fragmented.mp4");
sh([
	FFMPEG,
	"-v",
	"error",
	"-y",
	...SRC,
	"-c:v",
	"libx264",
	"-bf",
	"0",
	"-g",
	"15",
	"-movflags",
	"+faststart",
	avc,
]);
sh([
	FFMPEG,
	"-v",
	"error",
	"-y",
	...SRC,
	"-c:v",
	"libx265",
	"-tag:v",
	"hvc1",
	"-x265-params",
	"bframes=4:keyint=15:log-level=error",
	"-movflags",
	"frag_keyframe+empty_moov+default_base_moof",
	hevc,
]);

const avcFrag = join(temp, "avc-fragmented.mp4");
sh([
	FFMPEG,
	"-v",
	"error",
	"-y",
	...SRC,
	"-c:v",
	"libx264",
	"-bf",
	"0",
	"-g",
	"15",
	"-movflags",
	"frag_keyframe+empty_moov",
	avcFrag,
]);

function frames(file: string): Uint8Array[] {
	const out = sh([
		FFMPEG,
		"-v",
		"error",
		"-i",
		file,
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgb24",
		"-",
	]);
	const size = W * H * 3;
	const list: Uint8Array[] = [];
	for (let i = 0; i + size <= out.length; i += size)
		list.push(out.subarray(i, i + size));
	return list;
}
const mean = (f: Uint8Array) => f.reduce((a, b) => a + b, 0) / f.length;

async function render(name: string, file: string) {
	const kinds = createDefaultKinds();
	const asset = createAsset(kinds, {
		id: "a",
		kind: "video",
		props: { width: W, height: H, duration_us: 3_000_000, has_audio: false },
	});
	const seg = createSegment(kinds, {
		id: "s",
		kind: "video",
		asset_id: "a",
		at_us: 0,
		duration_us: 3_000_000,
	});
	const doc = {
		...createDocument({
			name: "t",
			canvas: { width: W, height: H, fps: { num: 30, den: 1 } },
		}),
		assets: [asset],
		tracks: [
			createTrack({ id: "t", type: "visual", layer: 0, segments: [seg] }),
		],
	};
	const out = join(temp, `${name}.mkv`);
	const res = await renderFrames({
		doc: doc as never,
		sources: {
			a: { file, kind: "video", alpha: false },
		},
		fontDirs: [],
		mode: "export",
		kind: "lossless",
		out,
		workDir: join(temp, `work-${name}`),
		frames: Array.from({ length: N }, (_, i) => i),
	});
	// 72e161d85: all export paths report finite nonnegative stage times for the frames actually drawn.
	for (const key of ["decode", "draw", "readback", "encode"] as const) {
		expect(Number.isFinite(res.stages[key]), `${name}: ${key}`).toBe(true);
		expect(res.stages[key]).toBeGreaterThanOrEqual(0);
	}
	expect(
		res.stages.decode +
			res.stages.draw +
			res.stages.readback +
			res.stages.encode,
	).toBeGreaterThan(0);
	return { decoder: res.decoders.a, stages: res.stages, frames: frames(out) };
}

const brightness = (n: number) => 40 + 2.2 * n;
// rgb of a flat gray frame: limited-range luma 40 + 2.2 n maps to (y - 16) * 255 / 219
const rgb = (n: number) => ((brightness(n) - 16) * 255) / 219;

describe("the export page reads a video by byte range", () => {
	test("H.264: WebCodecs, frame k shows content frame k", async () => {
		const ranged = await render("avc", avc);
		expect(ranged.decoder).toBe("webcodecs");
		expect(ranged.frames).toHaveLength(N);
		// 848bfe505 (#1305): the increasing source ramp never jumps backwards or repeats a frame across range boundaries.
		for (let k = 1; k < N; k++)
			expect(
				mean(ranged.frames[k] as Uint8Array),
				`frame ${k}`,
			).toBeGreaterThan(mean(ranged.frames[k - 1] as Uint8Array));
		for (const k of [0, 1, 14, 15, 16, 44, 45, 60, 89])
			expect(
				Math.abs(mean(ranged.frames[k] as Uint8Array) - rgb(k)),
			).toBeLessThan(1.2);
	}, 120_000);

	test("fragmented H.264 under the old whole-file limit: WebCodecs, not a failed render (#1305)", async () => {
		const ranged = await render("avc-frag", avcFrag);
		expect(ranged.decoder).toBe("webcodecs");
		expect(ranged.frames).toHaveLength(N);
		for (const k of [0, 14, 15, 45, 89])
			expect(
				Math.abs(mean(ranged.frames[k] as Uint8Array) - rgb(k)),
			).toBeLessThan(1.2);
	}, 120_000);

	test("fragmented HEVC with B-frames: WebCodecs from ranges, frame k at its presentation time", async () => {
		const ranged = await render("hevc-ranged", hevc);
		expect(ranged.decoder).toBe("webcodecs");
		expect(ranged.frames).toHaveLength(N);
		// the x265 file starts its presentation two frames in (B-frame delay): output frame k shows content frame k - 2
		for (const k of [3, 7, 14, 15, 16, 30, 44, 45, 59, 60, 74, 88, 89]) {
			const want = rgb(k - 2);
			expect(
				Math.abs(mean(ranged.frames[k] as Uint8Array) - want),
			).toBeLessThan(1.2);
		}
	}, 120_000);
});
