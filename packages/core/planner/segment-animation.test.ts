// 조각 애니메이션 (#1167): the presets as data, the segment.animate command, and the planner's placement with them.
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import {
	ANIMATION_CHANNELS,
	ANIMATION_DEFAULT_US,
	ANIMATION_SLOTS,
	animationPresets,
} from "../kinds/index.ts";
import { kinds, SHA } from "../test/fixtures/sample-document.ts";
import { animationAt, NO_ANIMATION, Planner } from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

/** One 2 s video segment "s" (1080x1920 picture on the default canvas). */
function oneClip(props: Record<string, string | number> = {}): VideoDocument {
	const m = createAsset(kinds, {
		id: "m",
		kind: "video",
		source: { root: "project", path: "a.mp4", sha256: SHA },
		props: { duration_us: 10_000_000, width: 1080, height: 1920 },
	});
	const s: Segment = createSegment(kinds, {
		id: "s",
		kind: "video",
		asset_id: "m",
		at_us: 0,
		duration_us: 2_000_000,
		props,
	});
	const doc = {
		...createDocument({
			name: "one",
			id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
		}),
		assets: [m],
		tracks: [createTrack({ id: "t", type: "visual", layer: 0, segments: [s] })],
	};
	expect(validateDocument(doc, kinds)).toEqual([]);
	return doc;
}

const seg = (doc: VideoDocument) => doc.tracks[0]?.segments[0] as Segment;
function apply(doc: VideoDocument, command: Command): VideoDocument {
	const r = runner.apply(doc, command, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}
const run = (doc: VideoDocument, params: Record<string, unknown>) =>
	apply(doc, {
		type: "segment.animate",
		params: { segment_id: "s", ...params } as Command["params"],
	});

describe("presets", () => {
	test("every preset has known channels with points from 0 to 1; in ends at rest, out starts at rest", () => {
		for (const slot of ANIMATION_SLOTS) {
			expect(animationPresets(slot).length).toBeGreaterThanOrEqual(5);
			for (const p of animationPresets(slot)) {
				for (const [channel, points] of Object.entries(p.channels)) {
					expect(ANIMATION_CHANNELS).toContain(channel as never);
					expect(points?.[0]?.[0]).toBe(0);
					expect(points?.at(-1)?.[0]).toBe(1);
					const rest = channel === "opacity" || channel === "scale" ? 1 : 0;
					// in ends at rest, out starts at rest (a combo may fade in from somewhere and out to somewhere)
					if (slot === "in") expect(points?.at(-1)?.[1]).toBe(rest);
					if (slot === "out") expect(points?.[0]?.[1]).toBe(rest);
				}
				expect(p.ease[0]).toBeGreaterThanOrEqual(0);
				expect(p.ease[2]).toBeLessThanOrEqual(1);
			}
		}
	});
});

describe("segment.animate", () => {
	test("sets a slot's preset, then its length; a combo replaces in and out and the other way round", () => {
		let doc = run(oneClip(), { slot: "in", preset: "rise" });
		expect(seg(doc).props.animation_in).toBe("rise");
		expect(seg(doc).edited?.["props.animation_in"]).toBe(true);
		doc = run(doc, { slot: "out", preset: "fade", duration_us: 300_000 });
		doc = run(doc, { slot: "in", duration_us: 800_000 });
		expect(seg(doc).props).toMatchObject({
			animation_in: "rise",
			animation_in_us: 800_000,
			animation_out: "fade",
			animation_out_us: 300_000,
		});
		expect(validateDocument(doc, kinds)).toEqual([]);
		doc = run(doc, { slot: "combo", preset: "sway" });
		expect(seg(doc).props.animation_combo).toBe("sway");
		for (const k of [
			"animation_in",
			"animation_in_us",
			"animation_out",
			"animation_out_us",
		])
			expect(k in seg(doc).props).toBe(false);
		doc = run(doc, { slot: "in", preset: "fade" });
		expect("animation_combo" in seg(doc).props).toBe(false);
		doc = run(doc, { slot: "in", preset: null });
		expect("animation_in" in seg(doc).props).toBe(false);
	});

	test("refuses an unknown preset, a length without a preset, an audio segment and an empty change", () => {
		const doc = oneClip();
		expect(() => run(doc, { slot: "in", preset: "nope" })).toThrow(
			/no in preset/,
		);
		expect(() => run(doc, { slot: "out", duration_us: 100_000 })).toThrow(
			/no out animation/,
		);
		expect(() => run(doc, { slot: "in" })).toThrow(/give preset/);
		expect(() => run(doc, { slot: "middle", preset: "fade" })).toThrow();
		expect(run(doc, { slot: "in", preset: null })).toBe(doc);
	});

	test("a split keeps in on the left part, out on the right part, a combo on both", () => {
		let doc = run(oneClip(), { slot: "in", preset: "fade" });
		doc = run(doc, { slot: "out", preset: "shrink" });
		const split = apply(doc, {
			type: "segment.split",
			params: { segment_id: "s", at_us: 1_000_000, new_id: "r" },
		});
		const [left, right] = split.tracks[0]?.segments ?? [];
		expect(left?.props.animation_in).toBe("fade");
		expect("animation_out" in (left?.props ?? {})).toBe(false);
		expect(right?.props.animation_out).toBe("shrink");
		expect("animation_in" in (right?.props ?? {})).toBe(false);
	});
});

describe("planner", () => {
	test("no animation is identity; in runs from the start, out up to the end, each over its length", () => {
		expect(animationAt(seg(oneClip()), 0)).toBe(NO_ANIMATION);
		const s = seg(
			oneClip({
				animation_in: "rise",
				animation_out: "fade",
				animation_out_us: 400_000,
			}),
		);
		expect(animationAt(s, 0).opacity).toBe(0);
		expect(animationAt(s, 0).y).toBeCloseTo(0.3, 6);
		const mid = animationAt(s, ANIMATION_DEFAULT_US / 2);
		expect(mid.y).toBeGreaterThan(0);
		expect(mid.y).toBeLessThan(0.3);
		expect(animationAt(s, ANIMATION_DEFAULT_US)).toBe(NO_ANIMATION);
		expect(animationAt(s, 1_599_999)).toBe(NO_ANIMATION);
		expect(animationAt(s, 1_800_000).opacity).toBeGreaterThan(0);
		expect(animationAt(s, 1_800_000).opacity).toBeLessThan(1);
		expect(animationAt(s, 1_999_999).opacity).toBeLessThan(0.05);
	});

	test("a combo lasts the whole segment unless set, and a length past the segment plays over the segment", () => {
		const s = seg(oneClip({ animation_combo: "pulse" }));
		expect(animationAt(s, 500_000).scale).toBeCloseTo(1.08, 3);
		expect(animationAt(s, 1_500_000).scale).toBeCloseTo(1.08, 3);
		const long = seg(
			oneClip({ animation_in: "fade", animation_in_us: 9_000_000 }),
		);
		expect(animationAt(long, 1_000_000).opacity).toBeGreaterThan(0.4);
		expect(animationAt(long, 1_000_000).opacity).toBeLessThan(0.9);
	});

	test("the draw op moves with the animation on top of the segment's own values (the frame preview and export draw)", () => {
		const plain = new Planner(oneClip({ x: 0.5 }));
		const moving = new Planner(
			oneClip({ x: 0.5, animation_in: "from_left", animation_out: "grow" }),
		);
		const at = (p: Planner, k: number) => {
			const op = p.frame(k).ops[0];
			return op?.kind === "video" ? op : undefined;
		};
		// frame 3 (0.1 s) is inside the in animation: further left and fainter than the plain segment
		expect(at(moving, 3)?.dst.x ?? 0).toBeLessThan(at(plain, 3)?.dst.x ?? 0);
		expect(at(moving, 3)?.opacity ?? 1).toBeLessThan(1);
		// frame 30 (1 s) is between: same as the plain segment
		expect(at(moving, 30)).toEqual(at(plain, 30));
		// frame 57 (1.9 s) is in the out animation: bigger and fainter
		expect(at(moving, 57)?.dst.w ?? 0).toBeGreaterThan(
			at(plain, 57)?.dst.w ?? 0,
		);
		expect(at(moving, 57)?.opacity ?? 1).toBeLessThan(1);
	});
});
