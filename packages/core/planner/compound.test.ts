// 복합 조각 (#1368): the planner draws a compound 조각's inner timeline at the inner time the outer 조각 maps to (trim and
// speed), under the outer placement and opacity, and hears and prefetches its inner 조각. Checked against a flat document
// that places the same inner 조각 by hand (test/fixtures/compound-document.ts).
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import {
	COMPOUND_KIND,
	type Track,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { sine } from "../test/fixtures/audio-document.ts";
import {
	compoundDocument,
	flatDocument,
} from "../test/fixtures/compound-document.ts";
import {
	AudioMixer,
	type DrawOp,
	expandCompounds,
	hashPlan,
	layoutBlock,
	type Matrix,
	Planner,
	renderMix,
	segmentGain,
	sourceTime,
	type TextLayouter,
} from "./index.ts";

const kinds = createDefaultKinds();
const monoText: TextLayouter = (r) =>
	layoutBlock(r, (t) => r.size * Array.from(t).length, {
		ascent: r.size * 0.95,
		descent: r.size * 0.24,
	});

const apply = (m: Matrix | undefined, x: number, y: number) =>
	m ? [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] : [x, y];
const round = (v: number) => Math.round(v * 1e4) / 1e4;

/** What an op puts where on the canvas, whatever matrix carries it: corners of its rectangle, glyph pens. */
function geometry(op: DrawOp) {
	const pts: number[][] = [];
	if ("dst" in op) {
		const { x, y, w, h } = op.dst;
		for (const [px, py] of [
			[x, y],
			[x + w, y],
			[x, y + h],
			[x + w, y + h],
		] as const)
			pts.push(apply(op.matrix, px, py));
	}
	if (op.kind === "text")
		for (const g of op.glyphs) pts.push(apply(op.matrix, g.x, g.y));
	return {
		kind: op.kind,
		source: "source" in op ? op.source : undefined,
		source_us: "source_us" in op ? op.source_us : undefined,
		frame: "frame" in op ? op.frame : undefined,
		opacity: round(op.opacity),
		points: pts.map((p) => p.map(round)),
		glyphs: op.kind === "text" ? op.glyphs.map((g) => g.text).join("") : "",
	};
}

describe("a compound 조각 is a valid document", () => {
	test("the fixture validates; its inner 조각 share the id namespace", () => {
		expect(validateDocument(compoundDocument(), kinds)).toEqual([]);
		expect(validateDocument(flatDocument(), kinds)).toEqual([]);
	});

	test("an inner timeline obeys the track rules and the asset rules, with paths under the asset", () => {
		const doc = compoundDocument();
		const compound = doc.assets.find((a) => a.kind === COMPOUND_KIND);
		if (!compound?.timeline) throw new Error("no compound");
		const tracks = compound.timeline.tracks;
		const bad: VideoDocument = {
			...doc,
			assets: doc.assets.map((a) =>
				a === compound
					? {
							...a,
							timeline: {
								tracks: [
									{
										...(tracks[0] as Track),
										segments: [
											{
												...((tracks[0] as Track)
													.segments[0] as Track["segments"][number]),
												asset_id: "gone",
											},
										],
									},
									{ ...(tracks[1] as Track), id: "outer-main" },
								],
							},
						}
					: a,
			),
		};
		const errors = validateDocument(bad, kinds).map(
			(e) => `${e.path} ${e.code}`,
		);
		const at = `assets[${doc.assets.indexOf(compound)}].timeline.tracks`;
		expect(errors).toContain(`${at}[0].segments[0].asset_id dangling_ref`);
		expect(errors).toContain(`${at}[1].id duplicate_id`);
	});

	test("only a compound asset has a timeline, a compound asset must have one, and it cannot contain itself", () => {
		const doc = compoundDocument();
		const i = doc.assets.findIndex((a) => a.kind === COMPOUND_KIND);
		const compound = doc.assets[i];
		if (!compound?.timeline) throw new Error("no compound");
		const { timeline: _t, ...noTimeline } = compound;
		const codes = (d: VideoDocument) =>
			validateDocument(d, kinds).map((e) => `${e.path} ${e.code}`);
		expect(
			codes({
				...doc,
				assets: doc.assets.map((a, j) => (j === i ? noTimeline : a)),
			}),
		).toContain(`assets[${i}].timeline missing_field`);
		expect(
			codes({
				...doc,
				assets: doc.assets.map((a, j) =>
					j === 0 ? { ...a, timeline: { tracks: [] } } : a,
				),
			}),
		).toContain("assets[0].timeline unknown_field");
		const loop = {
			...compound,
			timeline: {
				tracks: [
					...compound.timeline.tracks,
					{
						id: "inner-loop",
						type: "visual" as const,
						name: "",
						layer: 5,
						muted: false,
						hidden: false,
						locked: false,
						segments: [
							{
								...(doc.tracks[0]?.segments[0] as Track["segments"][number]),
								id: "inner-self",
							},
						],
					},
				],
			},
		};
		expect(
			codes({
				...doc,
				assets: doc.assets.map((a, j) => (j === i ? loop : a)),
			}),
		).toContain(`assets[${i}].timeline compound_cycle`);
	});
});

describe("the planner draws the inner timeline under the outer 조각", () => {
	const compound = new Planner(compoundDocument(), { text: monoText });
	const flat = new Planner(flatDocument(), { text: monoText });

	test("every frame puts the same pictures and glyphs in the same places as the flat document", () => {
		expect(compound.frames).toBe(flat.frames);
		for (let k = 0; k < compound.frames; k++) {
			const a = compound.frame(k).ops.map(geometry);
			const b = flat.frame(k).ops.map(geometry);
			expect({ k, ops: a }).toEqual({ k, ops: b });
		}
	});

	test("inner ops are clipped to the inner canvas, keyed by the outer 조각, on its layer; same plan twice", () => {
		const plan = compound.frame(10);
		expect(plan.ops.length).toBeGreaterThan(0);
		for (const op of plan.ops) {
			expect(op.layer).toBe(0);
			expect(op.segment_id.startsWith("outer/inner-")).toBe(true);
			expect(op.world_clip).toEqual({ x: 0, y: 0, w: 640, h: 360 });
			expect(op.world_clip_matrix).toEqual([0.5, 0, 0, 0.5, 320, 90]);
		}
		expect(hashPlan(compound.frame(10))).toBe(hashPlan(plan));
	});

	test("trim follows: a later source start shows later inner frames", () => {
		const later = new Planner(
			compoundDocument({ source: { in_us: 1_000_000, out_us: 4_000_000 } }),
			{ text: monoText },
		);
		const a = later.frame(0).ops.find((o) => o.kind === "video");
		expect(a && "source_us" in a ? a.source_us : -1).toBe(1_000_000);
	});

	// V1 13317923d: a group owns the placement of its viewport and scales it as a whole, regardless of child position.
	test("every inner picture keeps the same projected viewport at generated group positions and scales", () => {
		for (const scale of [0.25, 0.5, 1.25])
			for (const x of [-0.4, 0, 0.6]) {
				const y = -x / 2;
				const doc = compoundDocument({
					props: { scale_x: scale, scale_y: scale, x, y },
				});
				const plan = new Planner(doc, { text: monoText }).frame(5);
				const ops = plan.ops.filter((op) => op.segment_id.startsWith("outer/"));
				expect(ops.length).toBeGreaterThan(0);
				const expected = [
					scale,
					0,
					0,
					scale,
					(doc.canvas.width * (1 + x - scale)) / 2,
					(doc.canvas.height * (1 + y - scale)) / 2,
				];
				for (const op of ops) {
					expect(op.world_clip).toEqual({ x: 0, y: 0, w: 640, h: 360 });
					expect(op.world_clip_matrix?.map(round)).toEqual(expected.map(round));
				}
			}
	});

	test("rotation and flip of the outer 조각 turn the inner picture about the outer centre", () => {
		const turned = new Planner(
			compoundDocument({
				props: { rotation: 90, scale_x: 1, scale_y: 1, x: 0 },
			}),
			{ text: monoText },
		);
		const op = turned.frame(0).ops.find((o) => o.kind === "video");
		if (!op || !("dst" in op)) throw new Error("no video op");
		// the 640x360 inner canvas turned a quarter about the canvas centre (320, 180): 360 wide, 640 high
		const pts = [
			[0, 0],
			[640, 360],
		].map(([x, y]) => apply(op.matrix, x as number, y as number).map(round));
		expect(pts).toEqual([
			[500, -140],
			[140, 500],
		]);
	});

	test("nothing is drawn where the outer 조각 is not, and a nested compound draws its own inner timeline", () => {
		const doc = compoundDocument();
		const outerAsset = doc.assets.find((a) => a.kind === COMPOUND_KIND);
		if (!outerAsset) throw new Error("no compound");
		const wrapper = {
			...outerAsset,
			id: "asset-wrapper",
			props: { ...outerAsset.props, duration_us: 1_500_000 },
			timeline: { tracks: doc.tracks },
		};
		const nested: VideoDocument = {
			...doc,
			assets: [...doc.assets, wrapper],
			tracks: [
				{
					...(doc.tracks[0] as Track),
					id: "wrap-main",
					segments: [
						{
							...(doc.tracks[0]?.segments[0] as Track["segments"][number]),
							id: "wrap",
							asset_id: "asset-wrapper",
							source: { in_us: 0, out_us: 1_500_000 },
							props: {
								...doc.tracks[0]?.segments[0]?.props,
								x: 0,
								scale_x: 1,
								scale_y: 1,
								opacity: 1,
								volume: 1,
							},
						},
					],
				},
			],
		};
		expect(validateDocument(nested, kinds)).toEqual([]);
		const plan = new Planner(nested, { text: monoText }).frame(0);
		const video = plan.ops.find((o) => o.kind === "video");
		expect(video?.segment_id).toBe("wrap/outer/inner-a");
		expect(video && "source_us" in video ? video.source_us : -1).toBe(500_000);
	});
});

describe("sound and prefetch read the inner 조각 on the outer time", () => {
	const compound = new Planner(compoundDocument(), { text: monoText });
	const flat = new Planner(flatDocument(), { text: monoText });
	const voices = (p: Planner) =>
		p
			.audioBlock(0, 48_000 * 2)
			.voices.map(({ segment_id: _s, ...v }) => ({
				...v,
				gain_from: round(v.gain_from),
				gain_to: round(v.gain_to),
			}))
			.sort((a, b) =>
				a.source === b.source ? a.from - b.from : a.source < b.source ? -1 : 1,
			);

	test("the voices are the flat document's: same files, samples, source times, speeds and gains", () => {
		expect(voices(compound).length).toBe(3);
		expect(voices(compound)).toEqual(voices(flat));
	});

	test("prefetch names the inner files and the ranges the outer 조각 plays", () => {
		expect(compound.prefetch(0, compound.frames)).toEqual(
			flat.prefetch(0, flat.frames),
		);
	});

	test("expandCompounds puts the inner 조각 on the outer time and leaves a document without compounds alone", () => {
		const flatDoc = flatDocument();
		expect(expandCompounds(flatDoc)).toBe(flatDoc);
		const expanded = expandCompounds(compoundDocument());
		const inner = expanded.tracks
			.slice(1)
			.flatMap((t) =>
				t.segments.map((s) => [s.id, s.asset_id, s.at_us, s.duration_us]),
			);
		expect(inner).toEqual([
			["outer/inner-a", "asset-inner-a", 0, 750_000],
			["outer/inner-b", "asset-inner-b", 750_000, 750_000],
			["outer/inner-t", "asset-inner-text", 250_000, 1_000_000],
			["outer/inner-s", "asset-inner-sound", 0, 1_500_000],
		]);
	});
});

/** The compound document with the inner 조각 `id` changed (its timeline is read only to commands, not to fixtures). */
function withInner(
	doc: VideoDocument,
	id: string,
	patch: (s: Track["segments"][number]) => Track["segments"][number],
): VideoDocument {
	return {
		...doc,
		assets: doc.assets.map((a) =>
			a.timeline
				? {
						...a,
						timeline: {
							tracks: a.timeline.tracks.map((t) => ({
								...t,
								segments: t.segments.map((x) => (x.id === id ? patch(x) : x)),
							})),
						},
					}
				: a,
		),
	};
}

const expanded = (doc: VideoDocument, id: string) => {
	const s = expandCompounds(doc)
		.tracks.flatMap((t) => t.segments)
		.find((x) => x.id === id);
	if (!s) throw new Error(`no ${id}`);
	return s;
};

describe("the inner sound keeps its fades, volume keyframes and speed curve on the outer time", () => {
	// outer: inner 0.5 s .. 3.5 s at speed 2 and volume 0.5; outer local t is inner time 0.5 s + 2t
	const inner = (doc: VideoDocument, id: string) =>
		doc.assets
			.flatMap((a) => a.timeline?.tracks ?? [])
			.flatMap((t) => t.segments)
			.find((x) => x.id === id) as Track["segments"][number];

	test("a fade-in the trim cuts into goes on from where the cut leaves it", () => {
		const doc = withInner(compoundDocument(), "inner-s", (x) => ({
			...x,
			props: { ...x.props, fade_in_us: 2_000_000 },
		}));
		const u = inner(doc, "inner-s");
		const m = expanded(doc, "outer/inner-s");
		expect(m.props.fade_in_us).toBeUndefined();
		for (let t = 0; t < m.duration_us; t += 50_000)
			expect(segmentGain(m, t)).toBeCloseTo(
				segmentGain(u, 500_000 + 2 * t) * 0.5,
				9,
			);
	});

	// #1368, 884d8a8c0; #1439, 0b737a2e1. Compare with an independent amplitude model on the inner clock.
	test("a trimmed compound preserves the inner fade envelope across rates and fade lengths", () => {
		for (const rate of [0.5, 1, 2]) {
			const sourceIn = 500_000;
			const source = { in_us: sourceIn, out_us: sourceIn + rate * 1_500_000 };
			for (const fade of [750_000, 1_250_000, 2_000_000]) {
				for (const curve of ["linear", "sine"]) {
					const doc = withInner(
						compoundDocument({ source }),
						"inner-s",
						(s) => ({
							...s,
							props: { ...s.props, fade_in_us: fade, fade_curve: curve },
						}),
					);
					const mapped = expanded(doc, "outer/inner-s");
					for (let i = 0; i < 19; i++) {
						const local = Math.floor((mapped.duration_us * i) / 19);
						const progress = Math.min(1, (sourceIn + rate * local) / fade);
						const envelope =
							curve === "sine" ? Math.sin((progress * Math.PI) / 2) : progress;
						const expected =
							0.5 * envelope * Number(inner(doc, "inner-s").props.volume ?? 1);
						expect(
							Math.abs(segmentGain(mapped, local) - expected),
							JSON.stringify({ rate, fade, curve, local }),
						).toBeLessThan(0.00031);
					}
				}
			}
		}
	});

	test("a trimmed sine fade keeps the curve on the compound's faster timeline", () => {
		const doc = withInner(compoundDocument(), "inner-s", (segment) => ({
			...segment,
			props: { ...segment.props, fade_in_us: 2_000_000, fade_curve: "sine" },
		}));
		const original = inner(doc, "inner-s");
		const mapped = expanded(doc, "outer/inner-s");
		for (let t = 0; t < mapped.duration_us; t += 15_321)
			expect(
				Math.abs(
					segmentGain(mapped, t) - 0.5 * segmentGain(original, 500_000 + 2 * t),
				),
			).toBeLessThan(0.00031);
	});

	test.each([
		{ in_us: 0, out_us: 500_000 },
		{ in_us: 3_500_000, out_us: 4_000_000 },
	])(
		"a trim through either end of a fade keeps its gain ($in_us .. $out_us)",
		(source) => {
			const doc = withInner(compoundDocument({ source }), "inner-s", (s) => ({
				...s,
				props: { ...s.props, fade_in_us: 1_000_000, fade_out_us: 1_000_000 },
			}));
			const original = inner(doc, "inner-s");
			const mapped = expanded(doc, "outer/inner-s");
			const span = source.out_us - source.in_us;
			for (const fraction of [0, 0.25, 0.5, 0.75, 1])
				expect(segmentGain(mapped, mapped.duration_us * fraction)).toBeCloseTo(
					segmentGain(original, source.in_us + span * fraction) * 0.5,
					9,
				);
		},
	);

	test("whole fades scale with the speed; volume keyframes move and scale with it", () => {
		const doc = withInner(
			compoundDocument({ source: { in_us: 0, out_us: 3_000_000 } }),
			"inner-s",
			(x) => ({
				...x,
				props: { ...x.props, fade_in_us: 400_000, fade_out_us: 1_000_000 },
				keyframes: {
					volume: [
						{ at_us: 0, value: 1, interp: "linear" },
						{ at_us: 1_000_000, value: 0.2, interp: "linear" },
						{ at_us: 2_000_000, value: 1, interp: "linear" },
					],
				},
			}),
		);
		const u = inner(doc, "inner-s");
		const m = expanded(doc, "outer/inner-s");
		// the outer 조각 plays inner 0 .. 3 s: the fade-in is whole (half as long), the fade-out (3 .. 4 s) is not played
		expect([m.props.fade_in_us, m.props.fade_out_us]).toEqual([
			200_000,
			undefined,
		]);
		expect(m.keyframes?.volume?.map((k) => [k.at_us, k.value])).toEqual([
			[0, 0.5],
			[500_000, 0.1],
			[1_000_000, 0.5],
		]);
		for (let t = 0; t < m.duration_us; t += 25_000)
			expect(segmentGain(m, t)).toBeCloseTo(segmentGain(u, 2 * t) * 0.5, 9);
	});

	test("an untrimmed inner 조각 keeps its fades as fades, half as long at speed 2", () => {
		const doc = withInner(
			compoundDocument({ source: { in_us: 0, out_us: 4_000_000 } }),
			"inner-s",
			(x) => ({
				...x,
				props: { ...x.props, fade_in_us: 400_000, fade_out_us: 1_000_000 },
			}),
		);
		// a 1.5 s outer 조각 playing 4 s: speed 8/3
		const m = expanded(doc, "outer/inner-s");
		expect([m.props.fade_in_us, m.props.fade_out_us]).toEqual([
			150_000, 375_000,
		]);
	});

	test("an inner speed curve stays a curve: the expanded 조각 hears the source times the picture shows", () => {
		const doc = withInner(compoundDocument(), "inner-a", (x) => ({
			...x,
			keyframes: {
				speed: [
					{ at_us: 0, value: 0.5, interp: "linear" },
					{ at_us: 2_000_000, value: 3, interp: "linear" },
				],
			},
		}));
		const u = inner(doc, "inner-a");
		const m = expanded(doc, "outer/inner-a");
		for (let t = 0; t < m.duration_us; t += 50_000)
			expect(
				Math.abs(sourceTime(m, t) - sourceTime(u, 500_000 + 2 * t)),
			).toBeLessThan(2_000);
		const picture = new Planner(doc, { text: monoText });
		for (const k of [3, 10, 18]) {
			const op = picture.frame(k).ops.find((o) => o.kind === "video");
			const t = Math.round((k * 1_000_000) / 30);
			expect(
				Math.abs(
					(op && "source_us" in op ? op.source_us : -1) - sourceTime(m, t),
				),
			).toBeLessThan(2_000);
		}
	});
});

test("a source end past the inner length by less than a frame holds the inner timeline's last moment", () => {
	const base = compoundDocument({
		source: { in_us: 3_000_000, out_us: 4_020_000 },
	});
	const doc: VideoDocument = {
		...base,
		tracks: base.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => ({ ...s, duration_us: 1_020_000 })),
		})),
	};
	expect(validateDocument(doc, kinds)).toEqual([]);
	const p = new Planner(doc, { text: monoText });
	const last = p.frame(p.frames - 1).ops.find((o) => o.kind === "video");
	expect(last?.segment_id).toBe("outer/inner-b");
	expect(last && "source_us" in last ? last.source_us : -1).toBe(2_999_999);
});

test("splitting both levels preserves each decoded frame, prefetch window and PCM across different mix blocks", () => {
	const runner = new CommandRunner(kinds, createDefaultCommands());
	const split = (doc: VideoDocument, segment_id: string, at_us: number) => {
		const result = runner.apply(
			doc,
			{
				type: "segment.split",
				params: { segment_id, at_us, new_id: `${segment_id}-right` },
			},
			{ actor: "human" },
		);
		if (!result.ok) throw new Error(JSON.stringify(result.errors));
		return result.doc;
	};
	const original = withInner(
		compoundDocument({ source: { in_us: 500_000, out_us: 3_499_999 } }),
		"inner-a",
		(s) => ({
			...s,
			keyframes: {
				speed: [
					{ at_us: 0, value: 0.5, interp: "linear" },
					{ at_us: 1_200_000, value: 2.3, interp: "hold" },
					{ at_us: 2_000_000, value: 1, interp: "linear" },
				],
			},
		}),
	);
	const asset = original.assets.find((a) => a.timeline);
	if (!asset?.timeline) throw Error("missing fixture timeline");
	const child = split(
		{
			...original,
			tracks: asset.timeline.tracks,
			assets: original.assets.filter((a) => !a.timeline),
		},
		"inner-a",
		1_335_785,
	);
	const withSplitChild = {
		...original,
		assets: original.assets.map((a) =>
			a === asset ? { ...asset, timeline: { tracks: child.tracks } } : a,
		),
	};
	const both = split(withSplitChild, "outer", 417_891);
	const before = new Planner(original, { text: monoText });
	const after = new Planner(both, { text: monoText });
	const video = (planner: Planner, k: number) =>
		planner
			.frame(k)
			.ops.flatMap((op) =>
				op.kind === "video" ? [[op.source, op.source_us, op.frame]] : [],
			);
	for (let k = 0; k < before.frames; k++) {
		expect(video(after, k)).toEqual(video(before, k));
		expect(after.prefetch(k, 1)).toEqual(before.prefetch(k, 1));
	}
	const tone = sine(2, 440, 0.2);
	const pcm = (id: string) => (id === "asset-inner-a" ? tone : undefined);
	const from = 19_000,
		to = 21_100;
	const baseline = renderMix(before, pcm, { from, to }, { block: 257 });
	const exported = renderMix(after, pcm, { from, to }, { block: 511 });
	expect(exported[0]?.some((sample) => sample !== 0)).toBe(true);
	expect(exported).toEqual(baseline);
	const preview = new AudioMixer(after, pcm, { block: 193 });
	preview.seek(from);
	expect(preview.read(to - from)).toEqual(baseline);
});
