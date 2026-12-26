import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { drawPlan } from "../../../../packages/core/compositor/draw.ts";
import { validateDocument } from "../../../../packages/core/document/index.ts";
import { createDefaultKinds } from "../../../../packages/core/kinds/index.ts";
import type {
	AdjustLayerOp,
	FramePlan,
} from "../../../../packages/core/planner/plan.ts";
import { Planner } from "../../../../packages/core/planner/planner.ts";
import { compoundDocument } from "../../../../packages/core/test/fixtures/compound-document.ts";

const withCanvas = test.skipIf(
	!existsSync(join(import.meta.dir, "node_modules/@napi-rs/canvas")),
);

withCanvas(
	"a translated nested video is clipped by its centered half-size parent",
	async () => {
		const { createCanvas } = await import("@napi-rs/canvas");
		const doc = compoundDocument({
			props: { x: 1, scale_x: 1, scale_y: 1, opacity: 1 },
		});
		const compound = doc.assets.find((a) => a.kind === "compound");
		const track = doc.tracks[0];
		const segment = track?.segments[0];
		if (!compound || !track || !segment)
			throw new Error("compound fixture is incomplete");
		const wrapper = {
			...compound,
			id: "wrapper",
			props: { ...compound.props, duration_us: 1500000 },
			timeline: { tracks: doc.tracks },
		};
		const nested = {
			...doc,
			assets: [...doc.assets, wrapper],
			tracks: [
				{
					...track,
					id: "wrap-track",
					segments: [
						{
							...segment,
							id: "wrap",
							asset_id: "wrapper",
							source: { in_us: 0, out_us: 1500000 },
							props: {
								...segment.props,
								x: 0,
								scale_x: 0.5,
								scale_y: 0.5,
								opacity: 1,
							},
						},
					],
				},
			],
		};
		expect(validateDocument(nested, createDefaultKinds())).toEqual([]);
		const plan = new Planner(nested).frame(0);
		const image = createCanvas(640, 360);
		const source = image.getContext("2d");
		source.fillStyle = "#ff0000";
		source.fillRect(0, 0, 640, 360);
		const ctx = createCanvas(640, 360).getContext("2d");
		drawPlan(ctx, plan, () => image);
		// The translated child spans x=[320,640); the parent spans x=[160,480).
		expect(Array.from(ctx.getImageData(400, 180, 1, 1).data)).toEqual([
			255, 0, 0, 255,
		]);
		expect(Array.from(ctx.getImageData(560, 180, 1, 1).data)).toEqual([
			0, 0, 0, 255,
		]);
	},
);

withCanvas(
	"per-pixel adjustment obeys the intersection of rotated and axis-aligned clips",
	async () => {
		const { createCanvas } = await import("@napi-rs/canvas");
		const width = 8,
			height = 8;
		const ctx = createCanvas(width, height).getContext("2d");
		const scratch = createCanvas(width, height);
		const op: AdjustLayerOp = {
			kind: "adjust-layer",
			layer: 0,
			segment_id: "a",
			opacity: 0.5,
			adjust: { temperature: 1 },
			world_clip: { x: 1, y: 1, w: 4, h: 4 },
			inner_clips: [
				{ rect: { x: 0, y: 0, w: 4, h: 4 }, matrix: [0, 1, -1, 0, 7, 3] },
			],
		};
		const plan: FramePlan = {
			width,
			height,
			frame: 0,
			time_us: 0,
			fps: { num: 30, den: 1 },
			background: "#808080",
			ops: [op],
		};
		drawPlan(ctx, plan, () => scratch, {
			scratch: () => ({ image: scratch, ctx: scratch.getContext("2d") }),
		});
		const pixel = (x: number, y: number) =>
			Array.from(ctx.getImageData(x, y, 1, 1).data);
		expect(pixel(4, 4)).not.toEqual([128, 128, 128, 255]);
		expect(pixel(2, 3)).toEqual([128, 128, 128, 255]);
		expect(pixel(6, 4)).toEqual([128, 128, 128, 255]);
	},
);
