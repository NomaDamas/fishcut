import { describe, expect, test } from "bun:test";
import { renderCacheRequest } from "../src/render-cache.ts";
import type { RustRenderWorker } from "../src/render-engine.ts";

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
	draw_width: 2,
	draw_height: 1,
	fps: "30/1",
	color_mode: "bt709",
	alpha_mode: "opaque",
	renderer_version: "rust-v1",
	backend: "chromium-fallback",
} as const;

describe("render cache JSON boundary", () => {
	test("returns an explicit disabled fallback when no native worker is present", async () => {
		expect(await renderCacheRequest(undefined, { op: "reserve", key })).toEqual(
			{
				enabled: false,
				status: "disabled",
				cache_hit: false,
				payload: null,
			},
		);
	});

	test("preserves the worker response payload as base64", async () => {
		const worker = {
			publish: async () => ({
				version: 1,
				request_id: 1,
				ok: true,
				status: "published",
				cache_hit: false,
				stats: {
					hits: 0,
					misses: 1,
					puts: 1,
					evictions: 0,
					bytes: 4,
					entries: 1,
					in_flight: 0,
				},
				payload: Uint8Array.from([0, 1, 2, 255]),
			}),
		} as unknown as RustRenderWorker;
		expect(
			await renderCacheRequest(worker, {
				op: "publish",
				key,
				payload: "AAEC/w==",
			}),
		).toMatchObject({
			enabled: true,
			status: "published",
			cache_hit: false,
			payload: "AAEC/w==",
		});
	});

	test("forwards a solid raster plan to the native worker", async () => {
		let received: unknown;
		const worker = {
			renderSolid: async (plan: unknown) => {
				received = plan;
				return {
					version: 1,
					request_id: 1,
					ok: true,
					status: "rendered",
					cache_hit: false,
					stats: {
						hits: 0,
						misses: 0,
						puts: 0,
						evictions: 0,
						bytes: 8,
						entries: 0,
						in_flight: 0,
					},
					payload: Uint8Array.from([0, 0, 0, 255, 255, 0, 0, 255]),
				};
			},
		} as unknown as RustRenderWorker;
		const plan = {
			width: 2,
			height: 1,
			background: [0, 0, 0, 255] as [number, number, number, number],
			ops: [],
		};
		expect(
			await renderCacheRequest(worker, {
				op: "render_solid",
				raster_plan: plan,
			}),
		).toMatchObject({
			enabled: true,
			status: "rendered",
			payload: "AAAA//8AAP8=",
		});
		expect(received).toEqual(plan);
	});
});
