// The planner never reads the CapCut field (#1298): the CapCut field and the kind capcut are a stopgap that keeps a
// draft whole until rendering maps a CapCut feature into core kinds and props. Pictures, sound and prefetch must be
// the same whether the field is there, gone, or says the opposite of the core fields.
import { describe, expect, test } from "bun:test";
import type {
	Asset,
	CapcutFields,
	Segment,
	Track,
	VideoDocument,
} from "../document/index.ts";
import {
	CC,
	capcutShapedDocument,
} from "../test/fixtures/capcut-shaped-document.ts";
import { planAudioBlock } from "./audio.ts";
import { Planner } from "./planner.ts";

/** The fixture without its text track: text needs a text layouter, and nothing here is about text. */
function base(): VideoDocument {
	const doc = capcutShapedDocument();
	return { ...doc, tracks: doc.tracks.filter((t) => t.id !== CC.textTrack) };
}

type WithCapcut = { readonly capcut?: CapcutFields };

/** Every node's CapCut field replaced by `f(node)` (undefined removes it). */
function mapFields(
	doc: VideoDocument,
	f: (node: WithCapcut) => CapcutFields | undefined,
): VideoDocument {
	const put = <T extends WithCapcut>(node: T): T => {
		const { capcut: _old, ...rest } = node;
		const next = f(node);
		return (next === undefined ? rest : { ...rest, capcut: next }) as T;
	};
	return put({
		...doc,
		tracks: doc.tracks.map((t: Track) =>
			put({ ...t, segments: t.segments.map((s: Segment) => put(s)) }),
		),
		assets: doc.assets.map((a: Asset) => put(a)),
	});
}

/** CapCut values that contradict the core fields: hidden, silent, transparent, elsewhere. */
const CONTRADICTING: CapcutFields = {
	visible: false,
	volume: 0,
	clip: { alpha: 0, scale: { x: 9, y: 9 }, transform: { x: 1, y: 1 } },
	target_timerange: { start: 99_000_000, duration: 1 },
	source_timerange: { start: 0, duration: 1 },
	canvas_config: { width: 16, height: 16 },
	fps: 1,
	path: "/fake-home/elsewhere.mp4",
};

function plans(doc: VideoDocument): string {
	const p = new Planner(doc);
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	const frames = Array.from({ length: p.frames }, (_, k) => p.frame(k));
	const rate = 48_000;
	const samples = Math.ceil((p.duration / 1_000_000) * rate);
	const sound = planAudioBlock(p.segmentMap, assets, 0, samples, rate);
	return JSON.stringify({ frames, sound, prefetch: p.prefetch(0, p.frames) });
}

describe("the planner never reads the CapCut field (#1298)", () => {
	test("the same pictures, sound and prefetch with the field, without it, and with values that contradict the core", () => {
		const doc = base();
		const withField = plans(doc);
		expect(withField).toContain(CC.clipA);
		expect(withField).toContain(CC.music);
		expect(plans(mapFields(doc, () => undefined))).toBe(withField);
		expect(plans(mapFields(doc, () => CONTRADICTING))).toBe(withField);
	});

	test("a CapCut 조각 draws nothing and makes no sound", () => {
		const doc = base();
		const withSticker = plans(doc);
		const withoutSticker = plans({
			...doc,
			tracks: doc.tracks.map((t) =>
				t.id === CC.stickerTrack ? { ...t, segments: [] } : t,
			),
		});
		expect(withSticker).not.toContain(CC.sticker);
		expect(withSticker).toBe(withoutSticker);
	});
});
