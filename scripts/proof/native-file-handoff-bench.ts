import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { RustRenderWorker } from "../../apps/server/src/render-engine.ts";
import { FFMPEG } from "../../packages/core/ffmpeg/index.ts";

const workerPath =
	process.env.FISHCUT_RENDER_WORKER ??
	join(
		import.meta.dir,
		"../../native/render-engine/target/debug/fishcut-render-worker",
	);
const ffmpeg = process.env.FISHCUT_FFMPEG ?? FFMPEG;
const root = mkdtempSync(join(tmpdir(), "fishcut-file-handoff-bench-"));
const worker = new RustRenderWorker([workerPath]);

try {
	const results = [];
	for (const [width, height] of [
		[1920, 1080],
		[3840, 2160],
	] as const) {
		const media = join(root, `fixture-${width}x${height}.mp4`);
		const generated = Bun.spawnSync([
			ffmpeg,
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			`testsrc2=size=${width}x${height}:rate=30`,
			"-t",
			"0.1",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			"-y",
			media,
		]);
		if (generated.exitCode !== 0) throw new Error("fixture generation failed");
		const output = join(root, `frame-${width}x${height}.rgba`);
		const plan = {
			width,
			height,
			background: [0, 0, 0, 255] as [number, number, number, number],
			ops: [
				{
					kind: "video" as const,
					path: media,
					timestamp_us: 0,
					width,
					height,
					rect: { x: 0, y: 0, width, height },
					matrix: [1, 0, 0, 1, 0, 0] as [
						number,
						number,
						number,
						number,
						number,
						number,
					],
					opacity: 1,
				},
			],
		};
		const start = performance.now();
		const response = await worker.renderSolidFile(plan, output);
		const elapsed_ms = performance.now() - start;
		const expected_bytes = width * height * 4;
		const actual_bytes = statSync(output).size;
		if (response.status !== "rendered")
			throw new Error(
				`file handoff fallback ${width}x${height}: ${response.error ?? response.status}`,
			);
		if (
			(response.payload?.byteLength ?? 0) > 0 ||
			response.payload_path !== output
		)
			throw new Error(
				`file handoff returned an inline payload at ${width}x${height}`,
			);
		if (actual_bytes !== expected_bytes)
			throw new Error(
				`file handoff bytes ${actual_bytes} != ${expected_bytes}`,
			);
		results.push({
			width,
			height,
			elapsed_ms,
			expected_bytes,
			actual_bytes,
			inline_payload_bytes: 0,
		});
	}
	console.log(
		JSON.stringify({ schema: "fishcut.native-file-handoff.v1", results }),
	);
} finally {
	await worker.stop();
	rmSync(root, { recursive: true, force: true });
}
