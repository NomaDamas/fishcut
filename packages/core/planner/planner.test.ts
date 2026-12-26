import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	type Asset,
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type Keyframe,
	parseDocument,
	type Segment,
	serializeDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { TEXT_FONT_SIZE_DEFAULT } from "../kinds/index.ts";
import { FOUR_SPLIT, fourSplitDocument } from "../test/fixtures/four-split.ts";
import {
	kinds,
	SHA,
	sampleDocument,
} from "../test/fixtures/sample-document.ts";
import {
	cubicBezier,
	evaluateKeyframes,
	frameAtUs,
	frameCount,
	frameStartUs,
	hashPlan,
	layoutBlock,
	Planner,
	SegmentMap,
	type TextLayouter,
} from "./index.ts";

/** Every glyph `size` px wide; enough where the test is not about shaping. */
const monoText: TextLayouter = (r) =>
	layoutBlock(r, (t) => r.size * Array.from(t).length, {
		ascent: r.size * 0.95,
		descent: r.size * 0.24,
	});

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe("frame snapping", () => {
	const fpsList = [
		{ num: 30, den: 1 },
		{ num: 30000, den: 1001 },
		{ num: 24, den: 1 },
		{ num: 60, den: 1 },
		{ num: 25, den: 1 },
	];

	// covers(command): preview-seek
	test("a stored document can report a rate beyond the renderer's microsecond clock", () => {
		const doc = createDocument({
			name: "fast",
			canvas: { width: 2, height: 2, fps: { num: 2000000, den: 1 } },
		});
		expect(validateDocument(doc, kinds)).toEqual([]);
		expect(() => new Planner(doc).frame(1)).toThrow(
			"frame rate exceeds the microsecond clock",
		);
		expect(() => frameAtUs(1, doc.canvas.fps)).toThrow(RangeError);
		expect(frameStartUs(2, { num: 1000000, den: 1 })).toBe(2);
	});
	test("prefetching zero frames inside an interval needs no assets", () => {
		const planner = new Planner(fourSplitDocument());
		expect(planner.segmentMap.at(50000)).toBeDefined();
		expect(planner.segmentMap.range(50000, 50000)).toEqual([]);
		expect(planner.prefetch(2, 0)).toEqual([]);
	});

	test("30 fps: frame k starts at ceil(k * 33333.33) µs and every µs maps back to its frame", () => {
		const fps = { num: 30, den: 1 };
		expect([0, 1, 2, 3, 30].map((k) => frameStartUs(k, fps))).toEqual([
			0, 33334, 66667, 100000, 1_000_000,
		]);
		expect(frameAtUs(33333, fps)).toBe(0);
		expect(frameAtUs(33334, fps)).toBe(1);
		expect(frameCount(2_000_000, fps)).toBe(60);
		expect(frameCount(2_000_001, fps)).toBe(61);
		expect(frameCount(0, fps)).toBe(0);
	});

	test("no drift over 24 hours: exact against BigInt, round trip, frame edges", () => {
		for (const fps of fpsList) {
			const day = 24 * 3600 * 1_000_000;
			const last = frameCount(day, fps);
			// The 24 h frame count is exact: 24 h * num / den frames (rounded up for 29.97).
			expect(last).toBe(Math.ceil((24 * 3600 * fps.num) / fps.den));
			const r = rng(fps.num);
			const probes = [
				0,
				1,
				2,
				last - 1,
				last - 2,
				...Array.from({ length: 2000 }, () => Math.floor(r() * last)),
			];
			for (const k of probes) {
				const t = frameStartUs(k, fps);
				const exact = Number(
					(BigInt(k) * 1_000_000n * BigInt(fps.den) + BigInt(fps.num) - 1n) /
						BigInt(fps.num),
				);
				expect(t).toBe(exact);
				expect(frameAtUs(t, fps)).toBe(k);
				if (k > 0) expect(frameAtUs(t - 1, fps)).toBe(k - 1);
				expect(frameAtUs(frameStartUs(k + 1, fps) - 1, fps)).toBe(k);
			}
		}
	});

	test("a frame index at 30 fps lands where k / 30 s is, within 1 µs, even after 10 hours", () => {
		const fps = { num: 30, den: 1 };
		const k = 10 * 3600 * 30 + 1;
		expect(Math.abs(frameStartUs(k, fps) - (k * 1e6) / 30)).toBeLessThan(1);
	});
});

describe("keyframe interpolation", () => {
	const col = (...k: Keyframe[]) => k;

	test("linear between, first value before, last value after", () => {
		const c = col(
			{ at_us: 100, value: 0, interp: "linear" },
			{ at_us: 300, value: 10, interp: "linear" },
		);
		expect(evaluateKeyframes(c, 0)).toBe(0);
		expect(evaluateKeyframes(c, 200)).toBe(5);
		expect(evaluateKeyframes(c, 250)).toBe(7.5);
		expect(evaluateKeyframes(c, 1000)).toBe(10);
	});

	test("hold keeps the value until the next keyframe, then jumps", () => {
		const c = col(
			{ at_us: 0, value: 1, interp: "hold" },
			{ at_us: 100, value: 2, interp: "linear" },
			{ at_us: 200, value: 4, interp: "linear" },
		);
		expect(evaluateKeyframes(c, 99)).toBe(1);
		expect(evaluateKeyframes(c, 100)).toBe(2);
		expect(evaluateKeyframes(c, 150)).toBe(3);
	});

	test("bezier follows the CSS curve: ease-out values, end points exact, linear control = linear", () => {
		expect(cubicBezier(0.25, 0.25, 0.75, 0.75, 0.3)).toBeCloseTo(0.3, 6);
		// CSS ease (0.25, 0.1, 0.25, 1) at x = 0.5 is about 0.8024.
		expect(cubicBezier(0.25, 0.1, 0.25, 1, 0.5)).toBeCloseTo(0.8024, 3);
		const c = col(
			{ at_us: 0, value: 0, interp: "bezier", bezier: [0.4, 0, 0.2, 1] },
			{ at_us: 1000, value: 100, interp: "linear" },
		);
		expect(evaluateKeyframes(c, 0)).toBe(0);
		expect(evaluateKeyframes(c, 1000)).toBe(100);
		const mid = evaluateKeyframes(c, 500);
		expect(mid).toBeGreaterThan(50); // ease-out side of the curve is ahead
		expect(mid).toBeCloseTo(100 * cubicBezier(0.4, 0, 0.2, 1, 0.5), 9);
		// Monotonic for an S-curve.
		let prev = -1;
		for (let t = 0; t <= 1000; t += 10) {
			const v = evaluateKeyframes(c, t);
			expect(v).toBeGreaterThanOrEqual(prev);
			prev = v;
		}
	});

	test("the planner applies keyframed opacity and x to the draw op of a segment", () => {
		const doc = oneClip({
			keyframes: {
				opacity: [
					{ at_us: 0, value: 0, interp: "linear" },
					{ at_us: 1_000_000, value: 1, interp: "linear" },
				],
				x: [
					{ at_us: 0, value: -1, interp: "hold" },
					{ at_us: 500_000, value: 0, interp: "linear" },
				],
			},
		});
		const p = new Planner(doc);
		const op = (k: number) => p.frame(k).ops[0];
		expect(op(0)).toBeUndefined(); // opacity 0 draws nothing
		const at15 = op(15);
		expect(at15?.opacity).toBeCloseTo(0.5, 4);
		// x holds -1 (centre on the left edge) until 0.5 s, then 0 (centre of the canvas).
		const at14 = op(14);
		expect(at14?.kind === "video" && at14.dst.x).toBe(-540);
		expect(at15?.kind === "video" && at15.dst.x).toBe(0);
		const at20 = op(20);
		expect(at20?.kind === "video" && at20.dst.x + at20.dst.w / 2).toBe(540);
	});
});

function oneClip(
	extra: Partial<Segment> = {},
	props: Record<string, number> = {},
): VideoDocument {
	const m = createAsset(kinds, {
		id: "m",
		kind: "video",
		source: { root: "project", path: "a.mp4", sha256: SHA },
		props: { duration_us: 10_000_000, width: 1080, height: 1920 },
	});
	const s: Segment = {
		...createSegment(kinds, {
			id: "s",
			kind: "video",
			asset_id: "m",
			at_us: 0,
			duration_us: 2_000_000,
			props,
		}),
		...extra,
	};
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

describe("segment map", () => {
	const runner = new CommandRunner(kinds, createDefaultCommands());

	function busyDocument(): VideoDocument {
		const m = createAsset(kinds, {
			id: "m",
			kind: "video",
			source: { root: "project", path: "a.mp4", sha256: SHA },
			props: { duration_us: 100_000_000, width: 1080, height: 1920 },
		});
		const a = createAsset(kinds, {
			id: "a",
			kind: "audio",
			source: { root: "project", path: "a.wav", sha256: SHA },
			props: { duration_us: 100_000_000 },
		});
		const r = rng(7);
		const tracks = Array.from({ length: 8 }, (_, t) => {
			const audio = t >= 6;
			let at = Math.floor(r() * 500_000);
			const segments: Segment[] = [];
			for (let i = 0; i < 12; i++) {
				const d = 200_000 + Math.floor(r() * 900_000);
				segments.push(
					createSegment(kinds, {
						id: `s${t}_${i}`,
						kind: audio ? "audio" : "video",
						asset_id: audio ? "a" : "m",
						at_us: at,
						duration_us: d,
						source: { in_us: at, out_us: at + d },
					}),
				);
				at += d + Math.floor(r() * 400_000);
			}
			return createTrack({
				id: `t${t}`,
				type: audio ? "audio" : "visual",
				...(audio ? {} : { layer: t * 10 }),
				segments,
			});
		});
		const doc = {
			...createDocument({
				name: "busy",
				id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
			}),
			assets: [m, a],
			tracks,
		};
		expect(validateDocument(doc, kinds)).toEqual([]);
		return doc;
	}

	test("intervals cut at every edge, visual bottom layer first, gaps left out, lookup by binary search", () => {
		const doc = busyDocument();
		const map = SegmentMap.build(doc);
		const ivs = map.intervals;
		for (let i = 0; i < ivs.length; i++) {
			const iv = ivs[i] as (typeof ivs)[number];
			expect(iv.end).toBeGreaterThan(iv.start);
			if (i > 0)
				expect(iv.start).toBeGreaterThanOrEqual((ivs[i - 1] as typeof iv).end);
			expect(iv.visual.length + iv.audio.length).toBeGreaterThan(0);
			const layers = iv.visual.map((id) => map.placed(id)?.track.layer ?? 0);
			expect([...layers].sort((a, b) => a - b)).toEqual(layers);
			// Every listed segment really covers the interval, and every segment covering it is listed.
			const covering = doc.tracks.flatMap((t) =>
				t.segments
					.filter(
						(s) => s.at_us <= iv.start && s.at_us + s.duration_us >= iv.end,
					)
					.map((s) => s.id),
			);
			expect([...iv.visual, ...iv.audio].sort()).toEqual(covering.sort());
		}
		for (const t of [0, 1, 123_456, 3_000_000, 9_999_999]) {
			const iv = map.at(t);
			const expected = doc.tracks.flatMap((tr) =>
				tr.segments
					.filter((s) => s.at_us <= t && t < s.at_us + s.duration_us)
					.map((s) => s.id),
			);
			expect([...(iv?.visual ?? []), ...(iv?.audio ?? [])].sort()).toEqual(
				expected.sort(),
			);
		}
	});

	test("incremental update from changed_ids equals a full rebuild after every one of 400 random edits", () => {
		let doc = busyDocument();
		const map = SegmentMap.build(doc);
		const r = rng(42);
		const pick = <T>(xs: readonly T[]): T =>
			xs[Math.floor(r() * xs.length)] as T;
		let applied = 0;
		let fresh = 0;
		for (let step = 0; step < 1500 && applied < 400; step++) {
			const track = pick(doc.tracks);
			const s = track.segments.length > 0 ? pick(track.segments) : undefined;
			const visual = doc.tracks.filter((t) => t.type === "visual");
			const ops: (() => Command | Command[] | undefined)[] = [
				() =>
					s && {
						type: "segment.move",
						params: { segment_id: s.id, at_us: Math.floor(r() * 12_000_000) },
					},
				() =>
					s && {
						type: "segment.move",
						params: {
							segment_id: s.id,
							track_id: pick(doc.tracks.filter((t) => t.type === track.type))
								.id,
						},
					},
				() =>
					s && {
						type: "segment.trim",
						params: {
							segment_id: s.id,
							edge: r() < 0.5 ? "start" : "end",
							to_us: s.at_us + Math.floor((r() - 0.3) * s.duration_us),
						},
					},
				() =>
					s && s.duration_us > 2
						? {
								type: "segment.split",
								params: {
									segment_id: s.id,
									at_us: s.at_us + 1 + Math.floor(r() * (s.duration_us - 2)),
									new_id: `n${fresh++}`,
								},
							}
						: undefined,
				() => s && { type: "segment.delete", params: { segment_id: s.id } },
				() => {
					const a = pick(visual);
					const b = pick(visual);
					if (a === b) return undefined;
					return [
						{
							type: "track.set_layer",
							params: { track_id: a.id, layer: 9999 },
						},
						{
							type: "track.set_layer",
							params: { track_id: b.id, layer: a.layer ?? 0 },
						},
						{
							type: "track.set_layer",
							params: { track_id: a.id, layer: b.layer ?? 0 },
						},
					];
				},
				() => ({
					type: "track.set",
					params: { track_id: track.id, hidden: r() < 0.5 },
				}),
				() =>
					track.type === "visual"
						? {
								type: "segment.add",
								params: {
									track_id: track.id,
									segment: {
										id: `n${fresh++}`,
										kind: "video",
										asset_id: "m",
										at_us: Math.floor(r() * 14_000_000),
										duration_us: 100_000 + Math.floor(r() * 600_000),
									},
								},
							}
						: undefined,
			];
			const cmd = pick(ops)();
			if (!cmd) continue;
			const res = runner.apply(doc, cmd, { actor: "human" });
			if (!res.ok) continue;
			map.update(res.doc, res.changed_ids);
			doc = res.doc;
			applied++;
			const full = SegmentMap.build(doc);
			expect(map.intervals).toEqual(full.intervals);
		}
		expect(applied).toBe(400);
	});

	test("an edit far from the rest rebuilds only its own span", () => {
		const doc = busyDocument();
		const map = SegmentMap.build(doc);
		const before = [...map.intervals];
		const s = doc.tracks[0]?.segments[0] as Segment;
		const res = runner.apply(
			doc,
			{
				type: "segment.trim",
				params: {
					segment_id: s.id,
					edge: "end",
					to_us: s.at_us + s.duration_us - 50_000,
				},
			},
			{ actor: "human" },
		);
		expect(res.ok).toBe(true);
		const spans = map.update(res.doc, res.changed_ids);
		expect(spans).toEqual([{ start: s.at_us, end: s.at_us + s.duration_us }]);
		// Intervals after the touched span are the same objects (not rebuilt).
		const last = before[before.length - 1];
		expect(map.intervals[map.intervals.length - 1]).toBe(
			last as (typeof before)[number],
		);
	});
});

describe("frame plans", () => {
	// covers(command): preview-playback
	test("the four-split document: one plan per frame, loops wrap, the caption rises glyph by glyph", () => {
		const p = new Planner(fourSplitDocument(), { text: monoText });
		expect(p.frames).toBe(FOUR_SPLIT.frames);
		const videos = (k: number) =>
			p
				.frame(k)
				.ops.filter((o) => o.kind === "video")
				.map((o) => (o.kind === "video" ? [o.source, o.frame] : []));
		for (const k of [0, 1, 38, 39, 45, 46, 52, 53, 59])
			expect(videos(k)).toEqual([
				...FOUR_SPLIT.clips.map((c, i) => [
					c,
					((FOUR_SPLIT.starts[i] ?? 0) + k) % 60,
				]),
				["overlay", k],
			]);
		const glyphs = (k: number) => p.frame(k).ops.find((o) => o.kind === "text");
		expect(glyphs(2)).toBeUndefined(); // starts at frame 2, glyph 0 at progress 0
		const g3 = glyphs(3);
		expect(g3?.kind === "text" && g3.glyphs.length).toBe(1);
		const settled = glyphs(59);
		const all = Array.from(FOUR_SPLIT.caption.replaceAll(" ", "")).length;
		expect(settled?.kind === "text" && settled.glyphs.length).toBe(all);
		if (settled?.kind === "text") {
			expect(settled.font).toBe("600 64px Pretendard");
			expect(settled.glyphs.every((g) => g.opacity === 1)).toBe(true);
		}
		// Mid-animation a glyph is below its place and partly transparent.
		const mid = glyphs(5);
		if (mid?.kind === "text" && settled?.kind === "text") {
			const g = mid.glyphs[0];
			expect(g && g.opacity > 0 && g.opacity < 1).toBe(true);
			expect(g && g.y > (settled.glyphs[0]?.y ?? 0)).toBe(true);
		}
	});

	test("same input -> same plan hash; a changed document -> a different hash", () => {
		const hashes = (doc: VideoDocument) => {
			const p = new Planner(doc, { text: monoText });
			return Array.from({ length: p.frames }, (_, k) => hashPlan(p.frame(k)));
		};
		const a = hashes(fourSplitDocument());
		expect(hashes(fourSplitDocument())).toEqual(a);
		// Out of order and repeated frames give the same plans (no hidden state, hint is only a cache).
		const p = new Planner(fourSplitDocument(), { text: monoText });
		for (const k of [59, 3, 3, 40, 0, 17])
			expect(hashPlan(p.frame(k))).toBe(a[k] as string);
		const b = hashes(fourSplitDocument({ overlay: false }));
		expect(b[10]).not.toBe(a[10]);
		expect(hashPlan({ b: 1, a: [1, 2] })).toBe(hashPlan({ a: [1, 2], b: 1 }));
	});

	// V1 076ebe577: preserving picture placement and caption suppression across a saved document affects the rendered frame.
	test("saved frames keep picture placement and suppress only the chosen caption track", () => {
		const initial = sampleDocument();
		for (const x of [-0.6, 0, 0.25])
			for (const y of [-0.4, 0, 0.7]) {
				for (const hidden of [true, false]) {
					const doc = {
						...initial,
						tracks: initial.tracks.map((t) =>
							t.id === "trk_text"
								? { ...t, hidden }
								: {
										...t,
										segments: t.segments.map((s) =>
											s.id === "seg_clip_a"
												? { ...s, props: { ...s.props, x, y } }
												: s,
										),
									},
						),
					};
					const encoded = parseDocument(serializeDocument(doc), { kinds });
					if (!encoded.ok) throw new Error(JSON.stringify(encoded.errors));
					const result = new Planner(encoded.doc, { text: monoText }).frame(19);
					expect(result.ops.some((op) => op.segment_id === "seg_title")).toBe(
						!hidden,
					);
					const video = result.ops.find(
						(op) => op.kind === "video" && op.segment_id === "seg_clip_a",
					);
					if (video?.kind !== "video")
						throw new Error("expected video in saved frame");
					expect(video.dst.x + video.dst.w / 2).toBeCloseTo(
						((x + 1) * doc.canvas.width) / 2,
						7,
					);
					expect(video.dst.y + video.dst.h / 2).toBeCloseTo(
						((y + 1) * doc.canvas.height) / 2,
						7,
					);
				}
			}
	});

	test("hidden tracks draw nothing; rotation becomes a matrix about the centre", () => {
		const rotated = new Planner(oneClip({}, { rotation: 90 })).frame(0).ops[0];
		expect(rotated?.matrix?.map((v) => Math.round(v * 1000) / 1000)).toEqual([
			0, 1, -1, 0, 1500, 420,
		]);
		const doc = oneClip();
		const hidden = {
			...doc,
			tracks: doc.tracks.map((t) => ({ ...t, hidden: true })),
		};
		expect(new Planner(hidden).frame(0).ops).toEqual([]);
	});

	test("a new text that names no size gets the readable default (96 px, #1001), stored and planned", () => {
		const runner = new CommandRunner(kinds, createDefaultCommands());
		const doc = createDocument({ name: "t" });
		const r = runner.apply(
			doc,
			[
				{ type: "track.add", params: { id: "v", type: "visual" } },
				{
					type: "segment.add",
					params: {
						track_id: "v",
						id: "s",
						asset: { id: "m", kind: "text", props: { text: "가" } },
						at_us: 0,
						duration_us: 1_000_000,
					},
				},
			],
			{ actor: "human" },
		);
		expect(r.ok).toBe(true);
		expect(r.doc.assets[0]?.props.font_size).toBe(TEXT_FONT_SIZE_DEFAULT);
		expect(TEXT_FONT_SIZE_DEFAULT).toBe(96);
		const op = new Planner(r.doc, { text: monoText })
			.frame(0)
			.ops.find((o) => o.kind === "text");
		expect(op?.kind === "text" && op.font).toBe("700 96px Pretendard");
		// an asset without the field (made before validation filled it) plans at the same size
		const bare = {
			...r.doc,
			assets: [{ ...(r.doc.assets[0] as Asset), props: { text: "가" } }],
		};
		const op2 = new Planner(bare, { text: monoText })
			.frame(0)
			.ops.find((o) => o.kind === "text");
		expect(op2?.kind === "text" && op2.font).toBe("700 96px Pretendard");
	});

	test("update() after a command plans the new document", () => {
		const runner = new CommandRunner(kinds, createDefaultCommands());
		const doc = oneClip();
		const p = new Planner(doc);
		const r = runner.apply(
			doc,
			{
				type: "segment.set_transform",
				params: { segment_id: "s", props: { opacity: 0.25 } },
			},
			{ actor: "human" },
		);
		p.update(r.doc, r.changed_ids);
		expect(p.frame(0).ops[0]?.opacity).toBe(0.25);
	});

	test("placeholder: a rendering card from its props (panel, progress bar, label with percent)", () => {
		const ph = createAsset(kinds, {
			id: "ph",
			kind: "placeholder",
			provenance: { provider: "3d.unity", recipe_hash: "c".repeat(64) },
			props: { for_kind: "video", label: "3D 컷 만드는 중", progress: 0.4 },
		});
		const doc = {
			...createDocument({
				name: "ph",
				id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
			}),
			assets: [ph],
			tracks: [
				createTrack({
					id: "t",
					type: "visual",
					layer: 0,
					segments: [
						createSegment(kinds, {
							id: "s",
							kind: "placeholder",
							asset_id: "ph",
							at_us: 0,
							duration_us: 1_000_000,
						}),
					],
				}),
			],
		};
		expect(validateDocument(doc, kinds)).toEqual([]);
		const ops = new Planner(doc, { text: monoText }).frame(0).ops;
		expect(ops.map((o) => o.kind)).toEqual(["fill", "fill", "fill", "text"]);
		expect(ops[0]?.kind === "fill" && ops[0].dst).toEqual({
			x: 0,
			y: 0,
			w: 1080,
			h: 1920,
		});
		const bar = ops[1];
		const done = ops[2];
		if (bar?.kind === "fill" && done?.kind === "fill")
			expect(done.dst.w / bar.dst.w).toBeCloseTo(0.4, 9);
		const label = ops[3];
		expect(
			label?.kind === "text" && label.glyphs.map((g) => g.text).join(""),
		).toBe("3D컷만드는중40%");
		// Without a label or progress it still says what it is.
		const plain = {
			...doc,
			assets: [{ ...ph, props: { for_kind: "video", label: "" } }],
		};
		const t = new Planner(plain, { text: monoText })
			.frame(0)
			.ops.find((o) => o.kind === "text");
		expect(t?.kind === "text" && t.glyphs.map((g) => g.text).join("")).toBe(
			"rendering...",
		);
	});
});

describe("prefetch list", () => {
	test("the next frames' assets with merged source ranges, in order of first use", () => {
		const p = new Planner(fourSplitDocument(), { text: monoText });
		const items = p.prefetch(50, 10);
		expect(items.map((i) => i.source)).toEqual([
			"clip-a",
			"clip-b",
			"clip-c",
			"clip-d",
			"overlay",
		]);
		const d = items.find((i) => i.source === "clip-d");
		// clip-d loops at output frame 39 (60 - 21): frames 50..59 read source 11..20 only.
		expect(d?.ranges).toEqual([
			{
				in_us:
					frameStartUs(50, FOUR_SPLIT.fps) -
					frameStartUs(39, FOUR_SPLIT.fps) +
					0,
				out_us: frameStartUs(21, FOUR_SPLIT.fps),
			},
		]);
		// Across a loop point the same asset needs two ranges.
		const b = p.prefetch(50, 10).find((i) => i.source === "clip-b");
		expect(b?.ranges.length).toBe(2);
		expect(items.every((i) => i.first_frame === 50)).toBe(true);
		// A segment that starts later is listed with its first frame.
		const late = new Planner(fourSplitDocument(), { text: monoText }).prefetch(
			0,
			5,
		);
		expect(late.find((i) => i.source === "clip-a")?.first_frame).toBe(0);
		expect(p.prefetch(60, 10)).toEqual([]);
	});
});
