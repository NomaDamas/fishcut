// 조각 애니메이션 (CapCut식, #1167), the command side: what the 애니메이션 tab sends (segment.animate through the real
// command runner and history, one entry per pick), the length clamp, a combo replacing in and out, and the planner
// drawing it at a frame (the one plan preview and export draw). The screen side is animation.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { History } from "@fishcut/core/history";
import { animationPresets } from "@fishcut/core/kinds";
import { layoutBlock, Planner, type TextLayouter } from "@fishcut/core/planner";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	ANIMATION_MIN_US,
	ANIMATION_TABS,
	animateCommand,
	animationLengthCommand,
	animationOf,
} from "../src/features/edit/index.ts";
import type { CommandJson } from "../src/shared/api/index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
/** Every glyph `size` px wide (the sample has a text; shaping is not what this tests). */
const monoText: TextLayouter = (r) =>
	layoutBlock(r, (t) => r.size * Array.from(t).length, {
		ascent: r.size * 0.95,
		descent: r.size * 0.24,
	});
const framePlan = (doc: VideoDocument, k: number) =>
	new Planner(doc, { text: monoText }).frame(k).ops;

function historyOf(doc: VideoDocument): History {
	return new History(runner, doc);
}
function apply(h: History, commands: CommandJson | CommandJson[]): void {
	const r = h.apply(commands as never, { actor: "human", label: "애니메이션" });
	if (!r.ok) throw new Error(JSON.stringify(r));
}
const segOf = (doc: VideoDocument, id: string) =>
	doc.tracks.flatMap((t) => t.segments).find((s) => s.id === id) as Segment;

describe("segment animation", () => {
	// covers(command): segment-animation-presets
	test("a card is one segment.animate, one history entry, on a clip and on a text; 없음 takes it off", () => {
		expect(ANIMATION_TABS.map((t) => t.label)).toEqual(["인", "아웃", "조합"]);
		for (const { slot } of ANIMATION_TABS)
			expect(animationPresets(slot).length).toBeGreaterThanOrEqual(5);
		const h = historyOf(sampleDocument());
		const before = h.entries.length;
		apply(h, animateCommand("seg_clip_a", "in", "rise"));
		expect(h.entries.length).toBe(before + 1);
		expect(animationOf(segOf(h.doc, "seg_clip_a"), "in")).toEqual({
			preset: "rise",
			duration_us: 500_000,
		});
		apply(h, animateCommand("seg_title", "out", "fade"));
		expect(segOf(h.doc, "seg_title").props.animation_out).toBe("fade");
		apply(h, animateCommand("seg_title", "out", null));
		expect(animationOf(segOf(h.doc, "seg_title"), "out")).toBeUndefined();
		expect(h.entries.length).toBe(before + 3);
		expect(() => apply(h, animateCommand("seg_voice", "in", "fade"))).toThrow(
			/no animation/,
		);
	});

	// covers(command): segment-animation-length
	test("the length is one command, clamped to [0.1 s, the segment]; a length past the segment plays over it", () => {
		const doc = sampleDocument();
		const clip = segOf(doc, "seg_clip_a");
		expect(animationLengthCommand(clip, "in", 1_234.4).params).toMatchObject({
			duration_us: ANIMATION_MIN_US,
		});
		expect(animationLengthCommand(clip, "in", 9_000_000).params).toMatchObject({
			duration_us: clip.duration_us,
		});
		const h = historyOf(doc);
		apply(h, animateCommand("seg_clip_a", "in", "fade"));
		apply(h, animationLengthCommand(clip, "in", 1_200_000));
		expect(animationOf(segOf(h.doc, "seg_clip_a"), "in")?.duration_us).toBe(
			1_200_000,
		);
		const long = {
			...clip,
			props: {
				...clip.props,
				animation_in: "fade",
				animation_in_us: 9_000_000,
			},
		};
		expect(animationOf(long, "in")?.duration_us).toBe(clip.duration_us);
	});

	// covers(command): segment-animation-combo
	test("a combo replaces in and out, in or out replaces a combo, and the planner draws it at a frame", () => {
		const h = historyOf(sampleDocument());
		apply(h, animateCommand("seg_clip_a", "in", "fade"));
		apply(h, animateCommand("seg_clip_a", "out", "shrink"));
		const plainFrame = framePlan(sampleDocument(), 1);
		const fadingFrame = framePlan(h.doc, 1);
		expect(fadingFrame).not.toEqual(plainFrame);
		apply(h, animateCommand("seg_clip_a", "combo", "pulse"));
		const s = segOf(h.doc, "seg_clip_a");
		expect(animationOf(s, "combo")).toEqual({
			preset: "pulse",
			duration_us: s.duration_us,
		});
		expect(animationOf(s, "in")).toBeUndefined();
		expect(animationOf(s, "out")).toBeUndefined();
		apply(h, animateCommand("seg_clip_a", "out", "fade"));
		expect(animationOf(segOf(h.doc, "seg_clip_a"), "combo")).toBeUndefined();
		h.undo();
		expect(animationOf(segOf(h.doc, "seg_clip_a"), "combo")?.preset).toBe(
			"pulse",
		);
	});
});
