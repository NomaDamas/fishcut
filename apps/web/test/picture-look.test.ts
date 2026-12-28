// What the inspector's 마스크, 배경 제거 and 기본 (모션 블러, 배경 채우기) sections send (#1169): the commands through the
// real command runner and history (one entry a pick), a new mask's CapCut식 size, a shape change keeping the rest,
// 초기화 taking a group off with its keyframes, and a keyframe instead of the plain value once a field has keyframes.
// The daemon and export side is apps/cli/test/picture-look.e2e.test.ts, the screen side picture-look.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { History } from "@fishcut/core/history";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	lookCommand,
	lookCommandType,
	lookValue,
	MASK_CARDS,
	maskShapeCommand,
	PICTURE_SUBTABS,
	resetLook,
} from "../src/features/edit/index.ts";
import type { CommandJson } from "../src/shared/api/index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
function apply(h: History, commands: CommandJson[]): void {
	const r = h.apply(commands as never, { actor: "human", label: "마스크" });
	if (!r.ok) throw new Error(JSON.stringify(r));
}
const segOf = (doc: VideoDocument, id: string) =>
	doc.tracks.flatMap((t) => t.segments).find((s) => s.id === id) as Segment;
const CLIP = "seg_clip_a";

describe("picture look commands", () => {
	test("the sub-tabs and the mask cards, CapCut식 order; 브러시 and 펜 carry the reason they are off", () => {
		expect(PICTURE_SUBTABS.map((t) => t.label)).toEqual([
			"기본",
			"배경 제거",
			"마스크",
			"인물 보정",
		]);
		expect(MASK_CARDS.map((c) => c.label)).toEqual([
			"분할",
			"띠",
			"원",
			"직사각형",
			"별",
			"하트",
			"글자",
			"브러시",
			"펜",
		]);
		expect(MASK_CARDS.filter((c) => c.reason).map((c) => c.id)).toEqual([
			"brush",
			"pen",
		]);
	});

	test("each field goes to its group's command", () => {
		expect(lookCommandType("mask_feather")).toBe("segment.set_mask");
		expect(lookCommandType("chroma_edge")).toBe("segment.set_chroma_key");
		expect(lookCommandType("backdrop_blur")).toBe("segment.set_backdrop");
		expect(lookCommandType("motion_blur")).toBe("segment.set_motion_blur");
		expect(lookCommandType("x")).toBeUndefined();
	});

	test("a new mask is centred at half size (분할 full width, 띠 a fifth high); a new shape keeps the rest; one entry each", () => {
		const h = new History(runner, sampleDocument());
		const n0 = h.entries.length;
		apply(h, maskShapeCommand(segOf(h.doc, CLIP), "band"));
		expect(segOf(h.doc, CLIP).props).toMatchObject({
			mask: "band",
			mask_width: 0.5,
			mask_height: 0.2,
		});
		apply(h, lookCommand(segOf(h.doc, CLIP), { mask_invert: true }));
		apply(h, maskShapeCommand(segOf(h.doc, CLIP), "star"));
		expect(segOf(h.doc, CLIP).props).toMatchObject({
			mask: "star",
			mask_height: 0.2,
			mask_invert: true,
		});
		expect(h.entries.length).toBe(n0 + 3);
		apply(h, maskShapeCommand(segOf(h.doc, CLIP), null));
		expect(segOf(h.doc, CLIP).props.mask).toBeUndefined();
	});

	test("a number field takes a keyframe at the playhead once it has keyframes; 초기화 takes the group and its keyframes off", () => {
		const h = new History(runner, sampleDocument());
		const seg = segOf(h.doc, CLIP);
		apply(h, lookCommand(seg, { chroma_color: "#00FF00" }));
		expect(
			lookValue(h.doc, segOf(h.doc, CLIP), "chroma_strength", 0.7, seg.at_us),
		).toEqual([
			{
				type: "segment.set_chroma_key",
				params: { segment_id: CLIP, props: { chroma_strength: 0.7 } },
			},
		]);
		apply(h, [
			{
				type: "keyframe.set",
				params: {
					segment_id: CLIP,
					prop: "chroma_strength",
					at_us: 0,
					value: 0.2,
				},
			},
		]);
		const keyed = lookValue(
			h.doc,
			segOf(h.doc, CLIP),
			"chroma_strength",
			0.7,
			seg.at_us + 100_000,
		);
		expect(keyed[0]?.type).toBe("keyframe.set");
		apply(h, keyed);
		const n = h.entries.length;
		apply(h, resetLook(segOf(h.doc, CLIP), "chroma"));
		expect(h.entries.length).toBe(n + 1);
		const after = segOf(h.doc, CLIP);
		expect(after.props.chroma_color).toBeUndefined();
		expect(after.keyframes?.chroma_strength ?? []).toEqual([]);
	});
});
