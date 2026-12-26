import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	CommandRunner,
	createDefaultCommands,
} from "../../../../packages/core/commands/index.ts";
import { drawPlan } from "../../../../packages/core/compositor/draw.ts";
import { SPEED_EFFECT_IDS } from "../../../../packages/core/kinds/builtin.ts";
import type { FramePlan } from "../../../../packages/core/planner/plan.ts";
import { Planner } from "../../../../packages/core/planner/planner.ts";
import {
	kinds,
	sampleDocument,
} from "../../../../packages/core/test/fixtures/sample-document.ts";

test.skipIf(!existsSync(join(import.meta.dir, "node_modules/@napi-rs/canvas")))(
	"each speed effect retains the draw operations and pixels on both sides of an off-frame split",
	async () => {
		const { createCanvas } = await import("@napi-rs/canvas");
		const runner = new CommandRunner(kinds, createDefaultCommands());
		const d = sampleDocument();
		const original = {
			...d,
			canvas: { ...d.canvas, width: 96, height: 64 },
			slots: [],
			tracks: d.tracks.filter((t) => t.id !== "trk_text"),
		};
		const image = createCanvas(96, 64);
		const source = image.getContext("2d");
		source.fillStyle = "#a52";
		source.fillRect(0, 0, 96, 64);
		source.fillStyle = "#fff";
		for (let x = 0; x < 96; x += 9) source.fillRect(x, 8, 4, 48);
		const pixels = (plan: FramePlan) => {
			const ctx = createCanvas(96, 64).getContext("2d");
			drawPlan(ctx, plan, () => image);
			return Buffer.from(ctx.getImageData(0, 0, 96, 64).data);
		};
		for (const effect of SPEED_EFFECT_IDS) {
			const enabled = runner.apply(original, {
				type: "segment.set_speed_effect",
				params: { segment_id: "seg_clip_a", effect },
			});
			if (!enabled.ok) throw new Error(JSON.stringify(enabled.errors));
			const segment = enabled.doc.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.id === "seg_clip_a");
			if (!segment) throw new Error("missing clip");
			const cut = Math.floor(segment.duration_us * 0.43) + 1;
			const split = runner.apply(enabled.doc, {
				type: "segment.split",
				params: { segment_id: segment.id, at_us: cut, new_id: "right" },
			});
			if (!split.ok) throw new Error(JSON.stringify(split.errors));
			const before = new Planner(enabled.doc),
				after = new Planner(split.doc);
			const k = before.frameAt(cut);
			for (const index of [k, k + 1, k + 2]) {
				const a = before.frame(index),
					b = after.frame(index);
				const originalIds = b.ops.map((o) => ({
					...o,
					segment_id: o.segment_id === "right" ? segment.id : o.segment_id,
				}));
				expect(pixels(b).equals(pixels(a))).toBe(true);
				expect(originalIds).toEqual(a.ops);
			}
		}
	},
);
