import { expect, test } from "bun:test";
import {
	RustRenderWorker,
	renderWorkerCommand,
	validateRenderFrameKey,
} from "../src/render-engine.ts";

const key = {
	document_revision: "revision-1",
	plan_hash: "plan-0",
	frame: 0,
	source_fingerprint: "source-sha",
	font_fingerprint: "fonts",
	lut_fingerprint: "luts",
	clip_fingerprint: "clips",
	effect_fingerprint: "effects",
	keyframe_fingerprint: "keyframes",
	global_settings_fingerprint: "globals",
	coverage_fingerprint: "coverage",
	draw_width: 1920,
	draw_height: 1080,
	fps: "30/1",
	color_mode: "bt709",
	alpha_mode: "opaque",
	renderer_version: "rust-v1",
	backend: "chromium-fallback",
} as const;

test("render worker command is opt-in and frame keys reject invalid identity", () => {
	expect(renderWorkerCommand({})).toBeUndefined();
	expect(renderWorkerCommand({ FISHCUT_RENDER_WORKER: "/tmp/worker" })).toEqual(
		["/tmp/worker"],
	);
	validateRenderFrameKey(key);
	expect(() => validateRenderFrameKey({ ...key, frame: -1 })).toThrow();
});

test("one daemon worker is started once and stopped cleanly", async () => {
	let spawnCount = 0;
	let killCount = 0;
	let endCount = 0;
	const process = {
		stdin: {
			write: () => {},
			end: () => {
				endCount++;
			},
		},
		stdout: {
			async *[Symbol.asyncIterator]() {},
		},
		exited: Promise.resolve(0),
		kill: () => {
			killCount++;
		},
	};
	const worker = new RustRenderWorker(["fake-render-worker"], () => {
		spawnCount++;
		return process;
	});
	await worker.stop();
	await worker.stop();
	expect(spawnCount).toBe(1);
	expect(endCount).toBe(1);
	expect(killCount).toBe(1);
	expect(worker.telemetry()).toMatchObject({
		enabled: true,
		started: true,
		requests: 0,
	});
});
