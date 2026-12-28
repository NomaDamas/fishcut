import { expect } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "../../../packages/core/document/index.ts";
import { type Fps, Planner } from "../../../packages/core/planner/index.ts";
import {
	kinds,
	SHA,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";

const sceneLevels = [20, 55, 90, 125, 160, 195];
const logoLevel = 240;
const width = 12,
	height = 8,
	frameCount = 23;
const firstFrames = [0, 3, 8, 10, 16, 19];

function cutSequence(fps: Fps, phase: number) {
	const frameStart = (frame: number) =>
		Math.ceil((frame * 1_000_000 * fps.den) / fps.num);
	// Each cut is known to appear first on its chosen frame. Move its event within that frame boundary
	// interval, including one microsecond after the previous frame and the exact start of this one.
	const times = firstFrames.map((frame, i) => {
		if (frame === 0) return 0;
		const previous = frameStart(frame - 1),
			current = frameStart(frame);
		switch ((i + phase) % 4) {
			case 0:
				return previous + 1;
			case 1:
				return Math.floor((previous + current) / 2);
			case 2:
				return current - 1;
			default:
				return current;
		}
	});
	const end = frameStart(frameCount);
	const asset = (id: string, kind: "image" | "video") =>
		createAsset(kinds, {
			id,
			kind,
			source: {
				root: "project",
				path: id + (kind === "image" ? ".png" : ".mp4"),
				sha256: SHA,
			},
			props: {
				width,
				height,
				...(kind === "video" ? { duration_us: end } : {}),
			},
		});
	const scenes = sceneLevels.map((_, i) =>
		asset(`scene${i}`, i % 2 ? "video" : "image"),
	);
	const logo = asset("logo", "image");
	const shots = times.map((time, i) =>
		createSegment(kinds, {
			id: `shot${i}`,
			kind: i % 2 ? "video" : "image",
			asset_id: `scene${i}`,
			at_us: time,
			duration_us: (times[i + 1] ?? end) - time,
		}),
	);
	const logos = shots.flatMap((shot, i) =>
		i % 2
			? [
					createSegment(kinds, {
						id: `logo${i}`,
						kind: "image",
						asset_id: logo.id,
						at_us: shot.at_us,
						duration_us: shot.duration_us,
						props: { scale_x: 0.5, scale_y: 0.5 },
					}),
				]
			: [],
	);
	const planner = new Planner({
		...createDocument({
			name: "Alternating shots",
			canvas: { width, height, fps },
		}),
		assets: [...scenes, logo],
		tracks: [
			createTrack({ id: "base", type: "visual", layer: 0, segments: shots }),
			createTrack({ id: "overlay", type: "visual", layer: 1, segments: logos }),
		],
	});
	return Array.from({ length: planner.frames }, (_, frame) =>
		planner.frame(frame),
	);
}

// ff9f16271, 33b1dfe0c, f6b2ad305 (#151): adjacent cuts and logos used to round in different directions.
// The FFmpeg ClipCache was removed in 78311db8c. Preview and export now use Planner.frame and drawPlan.
browserTest(
	"consecutive hard cuts and their overlays first appear on the same rendered frame",
	async () => {
		const build = await Bun.build({
			entrypoints: [
				join(import.meta.dir, "../../../packages/core/compositor/draw.ts"),
			],
			target: "browser",
		});
		if (!build.success || !build.outputs[0]) throw Error(build.logs.join("\n"));
		const code = await build.outputs[0].text();
		const colors = Object.fromEntries([
			...sceneLevels.map((level, i) => [`scene${i}`, level] as const),
			["logo", logoLevel] as const,
		]);
		const expected = Array.from({ length: frameCount }, (_, frame) => {
			const scene = firstFrames.findLastIndex((first) => first <= frame);
			return [sceneLevels[scene], scene % 2 ? logoLevel : sceneLevels[scene]];
		});
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			const timelines = [];
			for (const fps of [
				{ num: 24, den: 1 },
				{ num: 30, den: 1 },
				{ num: 30_000, den: 1_001 },
			]) {
				for (let phase = 0; phase < 4; phase++) {
					timelines.push({
						label: `fps ${fps.num}/${fps.den}, phase ${phase}`,
						plans: cutSequence(fps, phase),
					});
				}
			}
			const pixels = await page.evaluate(
				async ({ code, colors, timelines, width, height }) => {
					const url = URL.createObjectURL(
						new Blob([code], { type: "text/javascript" }),
					);
					type Draw =
						typeof import("../../../packages/core/compositor/draw.ts").drawPlan;
					const draw: Draw = (await import(url)).drawPlan;
					URL.revokeObjectURL(url);
					const sources = new Map<string, OffscreenCanvas>();
					for (const [id, level] of Object.entries(colors)) {
						const swatch = new OffscreenCanvas(width, height);
						const swatchCtx = swatch.getContext("2d");
						if (!swatchCtx) throw Error("2D canvas is unavailable");
						swatchCtx.fillStyle = `rgb(${level}, ${level}, ${level})`;
						swatchCtx.fillRect(0, 0, width, height);
						sources.set(id, swatch);
					}
					const canvas = new OffscreenCanvas(width, height);
					const ctx = canvas.getContext("2d", { willReadFrequently: true });
					if (!ctx) throw Error("2D canvas is unavailable");
					return timelines.map(({ label, plans }) => ({
						label,
						frames: plans.map((plan) => {
							draw(ctx, plan, (source) => {
								const swatch = sources.get(source);
								if (!swatch) throw Error(`No swatch for ${source}`);
								return swatch;
							});
							const data = ctx.getImageData(0, 0, width, height).data;
							return [data[0], data[4 * ((height / 2) * width + width / 2)]];
						}),
					}));
				},
				{ code, colors, timelines, width, height },
			);
			for (const timeline of pixels)
				expect(timeline.frames, timeline.label).toEqual(expected);
		} finally {
			await browser.close();
		}
	},
);
