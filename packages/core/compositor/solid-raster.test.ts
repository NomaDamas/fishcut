import { expect, test } from "bun:test";
import type { DrawOp } from "../planner/plan.ts";
import {
	CHROMIUM_RENDER_BACKEND,
	RUST_RASTER_RENDER_BACKEND,
	renderBackendForNativePlan,
} from "./render-backend.ts";
import { solidRasterPlan } from "./solid-raster.ts";

const frame = (ops: DrawOp[]) => ({
	width: 4,
	height: 3,
	frame: 0,
	time_us: 0,
	fps: { num: 30, den: 1 },
	background: "#102030",
	ops,
});

test("render backend identity separates native and Chromium cache entries", () => {
	expect(renderBackendForNativePlan(false)).toBe(CHROMIUM_RENDER_BACKEND);
	expect(renderBackendForNativePlan(true)).toBe(RUST_RASTER_RENDER_BACKEND);
});

test("solidRasterPlan serializes clear and supported fill layers", () => {
	const result = solidRasterPlan(
		frame([
			{
				kind: "fill",
				layer: 0,
				segment_id: "fill",
				opacity: 0.5,
				dst: { x: 1, y: 0, w: 2, h: 1 },
				color: "#f80",
			},
		]),
	);
	expect(result).toEqual({
		width: 4,
		height: 3,
		background: [16, 32, 48, 255],
		ops: [
			{
				kind: "solid",
				rect: { x: 1, y: 0, width: 2, height: 1 },
				matrix: [1, 0, 0, 1, 0, 0],
				color: [255, 136, 0, 255],
				opacity: 0.5,
			},
		],
	});
});

test("solidRasterPlan refuses text, pictures and unsupported fill features", () => {
	expect(
		solidRasterPlan(
			frame([
				{
					kind: "text",
					layer: 0,
					segment_id: "text",
					opacity: 1,
					font: "16px sans-serif",
					color: "#fff",
					glyphs: [],
				},
			]),
		),
	).toBeUndefined();
	expect(
		solidRasterPlan(
			frame([
				{
					kind: "fill",
					layer: 0,
					segment_id: "rounded",
					opacity: 1,
					dst: { x: 0, y: 0, w: 1, h: 1 },
					color: "#fff",
					radius: 4,
				},
			]),
		),
	).toBeUndefined();
});

test("solidRasterPlan maps a project-local image only when the host resolves its path", () => {
	const image = frame([
		{
			kind: "image",
			layer: 0,
			segment_id: "image",
			opacity: 1,
			source: "asset-image",
			alpha: false,
			dst: { x: 0, y: 0, w: 2, h: 1 },
		},
	]);
	expect(solidRasterPlan(image)).toBeUndefined();
	expect(solidRasterPlan(image, { imagePath: () => "/tmp/image.png" })).toEqual(
		{
			width: 4,
			height: 3,
			background: [16, 32, 48, 255],
			ops: [
				{
					kind: "image",
					path: "/tmp/image.png",
					rect: { x: 0, y: 0, width: 2, height: 1 },
					matrix: [1, 0, 0, 1, 0, 0],
					opacity: 1,
				},
			],
		},
	);
});

test("solidRasterPlan maps a simple project-local video with source time", () => {
	const video = frame([
		{
			kind: "video",
			layer: 0,
			segment_id: "video",
			opacity: 1,
			source: "asset-video",
			source_us: 250_000,
			frame: 7,
			alpha: false,
			dst: { x: 0, y: 0, w: 2, h: 1 },
		},
	]);
	expect(solidRasterPlan(video)).toBeUndefined();
	expect(solidRasterPlan(video, { videoPath: () => "/tmp/video.mp4" })).toEqual(
		{
			width: 4,
			height: 3,
			background: [16, 32, 48, 255],
			ops: [
				{
					kind: "video",
					path: "/tmp/video.mp4",
					timestamp_us: 250_000,
					width: 2,
					height: 1,
					rect: { x: 0, y: 0, width: 2, height: 1 },
					matrix: [1, 0, 0, 1, 0, 0],
					opacity: 1,
				},
			],
		},
	);
});

test("solidRasterPlan keeps video effects on Chromium fallback", () => {
	const video = frame([
		{
			kind: "video",
			layer: 0,
			segment_id: "video",
			opacity: 1,
			source: "asset-video",
			source_us: 0,
			frame: 0,
			alpha: false,
			dst: { x: 0, y: 0, w: 2, h: 1 },
			clip: { x: 0, y: 0, w: 1, h: 1 },
		},
	]);
	expect(
		solidRasterPlan(video, { videoPath: () => "/tmp/video.mp4" }),
	).toBeUndefined();
});
