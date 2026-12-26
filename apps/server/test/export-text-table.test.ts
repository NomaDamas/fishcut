import { expect, test } from "bun:test";
import type { Asset, VideoDocument } from "@fishcut/core/document";
import {
	Planner,
	recordingLayouter,
	requiresTextLayout,
	type TextTable,
	type VisualKindPlanner,
} from "@fishcut/core/planner";
import { fourSplitDocument } from "../../../packages/core/test/fixtures/four-split.ts";
import { LIBRARY_FONTS, scanFonts } from "../src/export/fonts.ts";
import { fontLayouter, textTable } from "../src/export/render.ts";

function reference(doc: VideoDocument, frames: readonly number[], late = 0) {
	const { layouter, used } = fontLayouter(scanFonts([LIBRARY_FONTS]));
	const table: TextTable = {};
	const p = new Planner(doc, { text: recordingLayouter(layouter, table) });
	for (const k of frames)
		p.frame(Math.min(Math.max(0, p.frames - 1), k + late));
	return { table, fonts: [...used.values()] };
}
const frames = [0, 1, 10, 29, 59];
function withoutText(): VideoDocument {
	const d = fourSplitDocument();
	const ids = new Set(
		d.assets.filter((a) => a.kind === "text").map((a) => a.id),
	);
	return {
		...d,
		tracks: d.tracks.map((t) => ({
			...t,
			segments: t.segments.filter((s) => !ids.has(s.asset_id)),
		})),
	};
}

test("no-text export table matches old prepass and does not iterate fonts or output frames", () => {
	const d = withoutText();
	const before = reference(d, frames);
	let reads = 0;
	const trap = <T>(a: T[]) =>
		new Proxy(a, {
			get(target, key, receiver) {
				reads++;
				return Reflect.get(target, key, receiver);
			},
		});
	expect(textTable(d, trap([LIBRARY_FONTS]), trap(frames))).toEqual(before);
	expect(reads).toBe(0);
	expect(before).toEqual({ table: {}, fonts: [] });
});

test("text, placeholder and keyframed visibility retain exact old table and font coverage", () => {
	const original = fourSplitDocument();
	const keyed = {
		...original,
		tracks: original.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => ({
				...s,
				keyframes: {
					...s.keyframes,
					opacity: [
						{ at_us: 0, value: 0, interp: "linear" as const },
						{ at_us: 500000, value: 1, interp: "hold" as const },
					],
				},
			})),
		})),
	};
	const placeholder = {
		...original,
		assets: original.assets.map((a) =>
			a.kind === "text"
				? ({
						...a,
						kind: "placeholder",
						props: { label: "진행 중", progress: 0.5 },
					} as Asset)
				: a,
		),
	};
	for (const d of [original, keyed, placeholder]) {
		expect(requiresTextLayout(d)).toBe(true);
		expect(textTable(d, [LIBRARY_FONTS], frames, 1)).toEqual(
			reference(d, frames, 1),
		);
	}
	const hidden = {
		...original,
		tracks: original.tracks.map((t) => ({
			...t,
			hidden: t.segments.some(
				(s) =>
					original.assets.find((a) => a.id === s.asset_id)?.kind === "text",
			),
		})),
	};
	expect(textTable(hidden, [LIBRARY_FONTS], frames)).toEqual(
		reference(hidden, frames),
	);
});

test("unknown metadata and custom/new kinds stay conservative", () => {
	const d = withoutText();
	expect(requiresTextLayout(d, [])).toBe(true);
	const missingFlags: VisualKindPlanner[] = d.assets.map((a) => ({
		kind: a.kind,
		plan() {},
	}));
	expect(requiresTextLayout(d, missingFlags)).toBe(true);
	const known: VisualKindPlanner[] = d.assets.map((a) => ({
		kind: a.kind,
		usesText: false,
		plan() {},
	}));
	expect(requiresTextLayout(d, known)).toBe(false);
	const unknown = {
		...d,
		assets: d.assets.map((a, i) =>
			i === 0 ? { ...a, kind: "new-custom-kind" } : a,
		),
	};
	expect(requiresTextLayout(unknown, known)).toBe(true);
});
