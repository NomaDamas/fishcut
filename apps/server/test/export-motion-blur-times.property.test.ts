import { expect, test } from "bun:test";
import { type Canvas2DLike, drawPlan } from "@fishcut/core/compositor";
import type { FramePlan, VideoOp } from "@fishcut/core/planner";
import { preparePictures, streamKey } from "../src/export/page/prepare.ts";

// 42c4b0ecc, 6ded218be (#1145): the same asset and nominal frame can need multiple distinct shutter samples on more than one timeline segment.
test("motion blur prepares each segment's precise sample times and draws them in shutter order", async () => {
	const dst = { x: 0, y: 0, w: 32, h: 32 };
	for (const distance of [1, 73, 1_000]) {
		for (const sequence of [
			[-1, 0, 1],
			[1, 0, -1],
			[0, 1, 0, -1],
		]) {
			const ops: VideoOp[] = ["a", "b"].map((id, layer) => {
				const center = 510_000 + layer * 5_000;
				return {
					kind: "video",
					source: "clip",
					segment_id: id,
					layer,
					opacity: 1,
					alpha: false,
					dst,
					source_us: center,
					frame: 15,
					samples: sequence.map((step) => ({
						frame: 15,
						source_us: center + step * distance,
						dst,
					})),
				};
			});
			const plan: FramePlan = {
				width: 32,
				height: 32,
				background: "#000",
				frame: 15,
				time_us: 500_000,
				fps: { num: 30, den: 1 },
				ops,
			};
			const requested: string[] = [],
				drawn: string[] = [];
			const sources = new Map(
				ops.map((op) => [
					streamKey("clip", op.segment_id),
					{
						release() {},
						async get(t: number) {
							const frame = `${op.segment_id}@${t}`;
							requested.push(frame);
							return frame;
						},
					},
				]),
			);
			const lookup = await preparePictures(plan, sources, streamKey);
			const context = {
				save() {},
				restore() {},
				setTransform() {},
				clearRect() {},
				fillRect() {},
				drawImage() {},
			};
			drawPlan(context as unknown as Canvas2DLike<string>, plan, lookup, {
				lookScratch: () =>
					({
						ctx: {
							...context,
							drawImage(picture: string) {
								drawn.push(picture);
							},
						},
						image: "scratch",
					}) as never,
			});
			const expected = ops.flatMap((op) =>
				(op.samples ?? []).map((s) => `${op.segment_id}@${s.source_us}`),
			);
			expect(drawn).toEqual(expected);
			expect(requested.sort()).toEqual([...new Set(expected)].sort());
		}
	}
});
