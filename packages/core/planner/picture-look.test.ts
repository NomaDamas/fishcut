// 마스크, 크로마 키, 배경 채우기, 모션 블러 (#1169): the commands, the planner's plan values and the compositor's
// drawing (a recording context; the real pixels are checked by the export e2e in apps/cli/test).
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	type Canvas2DLike,
	chromaKeyPixels,
	drawPlan,
	type LookContext,
	sourceFrames,
} from "../compositor/index.ts";
import {
	assetIdsOf,
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	parseDocument,
	type Segment,
	segmentsUsingAsset,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import {
	MASK_SHAPES,
	MOTION_BLUR_SAMPLES,
	WATERMARK_REPEAT_TILES_MAX,
} from "../kinds/index.ts";
import { compoundDocument } from "../test/fixtures/compound-document.ts";
import { kinds, SHA } from "../test/fixtures/sample-document.ts";
import { type ImageOp, Planner, type VideoOp } from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

/** One 2 s video segment "s": a 1080x1080 picture on the 1080x1920 canvas (so it leaves room above and below). */
function oneClip(
	props: Record<string, string | number | boolean> = {},
): VideoDocument {
	const m = createAsset(kinds, {
		id: "m",
		kind: "video",
		source: { root: "project", path: "a.mp4", sha256: SHA },
		props: { duration_us: 10_000_000, width: 1080, height: 1080 },
	});
	const bg = createAsset(kinds, {
		id: "bg",
		kind: "image",
		source: { root: "project", path: "bg.png", sha256: SHA },
		props: { width: 200, height: 100 },
	});
	const s: Segment = createSegment(kinds, {
		id: "s",
		kind: "video",
		asset_id: "m",
		at_us: 0,
		duration_us: 2_000_000,
		source: { in_us: 0, out_us: 2_000_000 },
		props,
	});
	const doc = {
		...createDocument({
			name: "one",
			id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
		}),
		assets: [m, bg],
		tracks: [createTrack({ id: "t", type: "visual", layer: 0, segments: [s] })],
	};
	expect(validateDocument(doc, kinds)).toEqual([]);
	return doc;
}

/** A white 도형 turned 27° on its own track, with an image 워터마크 (asset "bg") over it on another, both 0-2 s. */
function shapeWatermarkDoc(
	o: {
		repeat?: boolean;
		watermarkRotation?: number;
		shapeAtUs?: number;
		shapeDurationUs?: number;
	} = {},
): VideoDocument {
	const base = oneClip();
	const shapeAsset = createAsset(kinds, {
		id: "shape-asset",
		kind: "solid",
		props: { color: "#FFFFFF", width: 400, height: 240 },
	});
	const shape = createSegment(kinds, {
		id: "shape-segment",
		kind: "solid",
		asset_id: "shape-asset",
		at_us: o.shapeAtUs ?? 0,
		duration_us: o.shapeDurationUs ?? 2_000_000,
		props: { x: 0.2, y: -0.1, scale_x: 1.2, scale_y: 0.8, rotation: 27 },
	});
	const watermark = createSegment(kinds, {
		id: "shape-watermark",
		kind: "image",
		asset_id: "bg",
		at_us: 0,
		duration_us: 2_000_000,
		props: {
			watermark_owner_id: "shape-segment",
			...(o.repeat === false
				? {}
				: { repeat_mode: "grid", repeat_spacing: 120 }),
			...(o.watermarkRotation === undefined
				? {}
				: { rotation: o.watermarkRotation }),
			opacity: 0.2,
		},
	});
	const doc = {
		...base,
		assets: [...base.assets, shapeAsset],
		tracks: [
			...base.tracks,
			createTrack({
				id: "shape-track",
				type: "visual",
				layer: 1,
				segments: [shape],
			}),
			createTrack({
				id: "watermark-track",
				type: "visual",
				layer: 2,
				segments: [watermark],
			}),
		],
	};
	expect(validateDocument(doc, kinds)).toEqual([]);
	return doc;
}

type Affine = readonly number[];
const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** m · n, as Canvas2D's transform() composes them (n applied first). */
function compose(m: Affine, n: Affine): Affine {
	const [a, b, c, d, e, f] = m as [
		number,
		number,
		number,
		number,
		number,
		number,
	];
	const [g, h, i, j, k, l] = n as [
		number,
		number,
		number,
		number,
		number,
		number,
	];
	return [
		a * g + c * h,
		b * g + d * h,
		a * i + c * j,
		b * i + d * j,
		a * k + c * l + e,
		b * k + d * l + f,
	];
}

function close(m: Affine | undefined, n: Affine | undefined): boolean {
	const x = m ?? IDENTITY;
	const y = n ?? IDENTITY;
	return x.every((v, k) => Math.abs(v - (y[k] as number)) < 1e-6);
}

/** A context that keeps the current transform: what it is at each drawImage, and when each clip rectangle is laid out. */
function transformRecorder() {
	let ctm: Affine = IDENTITY;
	const stack: Affine[] = [];
	const draws: { image: string; ctm: Affine }[] = [];
	const clipPaths: Affine[] = [];
	const ctx: Canvas2DLike<string> = {
		fillStyle: "",
		strokeStyle: "",
		lineWidth: 1,
		lineJoin: "miter",
		globalAlpha: 1,
		globalCompositeOperation: "source-over",
		filter: "none",
		font: "",
		textBaseline: "",
		shadowColor: "transparent",
		shadowBlur: 0,
		shadowOffsetX: 0,
		shadowOffsetY: 0,
		save: () => stack.push(ctm),
		restore: () => {
			ctm = stack.pop() ?? IDENTITY;
		},
		transform: (a, b, c, d, e, f) => {
			ctm = compose(ctm, [a, b, c, d, e, f]);
		},
		fillRect: () => {},
		fillText: () => {},
		strokeText: () => {},
		drawImage: (image) => draws.push({ image, ctm }),
		beginPath: () => {},
		rect: () => clipPaths.push(ctm),
		clip: () => {},
	};
	return { ctx, draws, clipPaths };
}

const seg = (doc: VideoDocument) => doc.tracks[0]?.segments[0] as Segment;

function apply(
	doc: VideoDocument,
	type: string,
	props: Record<string, unknown>,
) {
	return runner.apply(
		doc,
		{ type, params: { segment_id: "s", props } as Command["params"] },
		{ actor: "human" },
	);
}
function ok(doc: VideoDocument, type: string, props: Record<string, unknown>) {
	const r = apply(doc, type, props);
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}

const picture = (doc: VideoDocument, frame = 15) =>
	new Planner(doc).frame(frame).ops.find((o) => o.kind === "video") as VideoOp;

describe("commands", () => {
	test("segment.set_repeat accepts image segments", () => {
		const doc = oneClip();
		const image = createSegment(kinds, {
			id: "watermark",
			kind: "image",
			asset_id: "bg",
			at_us: 0,
			duration_us: 2_000_000,
		});
		const imageDoc = {
			...doc,
			tracks: [
				...doc.tracks,
				createTrack({
					id: "watermarks",
					type: "visual",
					layer: 1,
					segments: [image],
				}),
			],
		};
		const result = runner.apply(
			imageDoc,
			{
				type: "segment.set_repeat",
				params: {
					segment_id: "watermark",
					props: { repeat_mode: "grid", repeat_spacing: 120 },
				},
			},
			{ actor: "human" },
		);
		if (!result.ok) throw new Error(JSON.stringify(result.errors));
		expect(result.doc.tracks.at(-1)?.segments[0]?.props).toMatchObject({
			repeat_mode: "grid",
			repeat_spacing: 120,
		});
	});

	test("segment.set_source with duration_us keeps that length (the speed follows): how a 광학 흐름 result goes in", () => {
		const half = runner.apply(
			oneClip(),
			{
				type: "segment.set_source",
				params: { segment_id: "s", in_us: 0, out_us: 1_000_000 },
			},
			{ actor: "human" },
		);
		if (!half.ok) throw new Error(JSON.stringify(half.errors));
		expect(seg(half.doc).duration_us).toBe(1_000_000);
		const kept = runner.apply(
			half.doc,
			{
				type: "segment.set_source",
				params: {
					segment_id: "s",
					in_us: 0,
					out_us: 4_000_000,
					duration_us: 1_000_000,
				},
			},
			{ actor: "system" },
		);
		if (!kept.ok) throw new Error(JSON.stringify(kept.errors));
		expect(seg(kept.doc).duration_us).toBe(1_000_000);
		expect(seg(kept.doc).source).toEqual({ in_us: 0, out_us: 4_000_000 });
	});

	test("segment.set_mask sets the mask fields in one step, marks them edited, and null takes the mask off", () => {
		const doc = ok(oneClip(), "segment.set_mask", {
			mask: "circle",
			mask_feather: 0.2,
			mask_invert: true,
		});
		expect(seg(doc).props).toMatchObject({
			mask: "circle",
			mask_feather: 0.2,
			mask_invert: true,
		});
		expect(seg(doc).edited?.["props.mask"]).toBe(true);
		const off = ok(doc, "segment.set_mask", { mask: null });
		expect(seg(off).props.mask).toBeUndefined();
		expect(seg(off).props.mask_feather).toBe(0.2);
	});

	test("a field of another group, an unknown shape or an out-of-range value is refused", () => {
		expect(
			apply(oneClip(), "segment.set_mask", { chroma_color: "#00FF00" }).ok,
		).toBe(false);
		expect(apply(oneClip(), "segment.set_mask", { mask: "brush" }).ok).toBe(
			false,
		);
		expect(
			apply(oneClip(), "segment.set_chroma_key", { chroma_strength: 2 }).ok,
		).toBe(false);
		expect(
			apply(oneClip(), "segment.set_motion_blur", { motion_blur: -0.1 }).ok,
		).toBe(false);
	});

	test("segment.set_backdrop takes an image asset only", () => {
		const doc = ok(oneClip(), "segment.set_backdrop", {
			backdrop: "image",
			backdrop_asset: "bg",
		});
		expect(seg(doc).props.backdrop_asset).toBe("bg");
		const bad = apply(oneClip(), "segment.set_backdrop", {
			backdrop: "image",
			backdrop_asset: "m",
		});
		expect(bad.ok).toBe(false);
	});

	test("a text or solid segment takes a mask over the frame; a sound segment has none", () => {
		const doc = oneClip();
		const r = runner.apply(
			{
				...doc,
				assets: [
					...doc.assets,
					createAsset(kinds, { id: "tx", kind: "text", props: { text: "hi" } }),
				],
				tracks: [
					...doc.tracks,
					createTrack({
						id: "t2",
						type: "visual",
						layer: 1,
						segments: [
							createSegment(kinds, {
								id: "w",
								kind: "text",
								asset_id: "tx",
								at_us: 0,
								duration_us: 1_000_000,
							}),
						],
					}),
				],
			},
			{
				type: "segment.set_mask",
				params: { segment_id: "w", props: { mask: "circle" } },
			},
			{ actor: "human" },
		);
		expect(r.ok).toBe(true);
	});
});

describe("planner", () => {
	test("an image watermark grid repeats the image with the v1 stagger and angle", () => {
		const doc = oneClip();
		const image = createSegment(kinds, {
			id: "watermark",
			kind: "image",
			asset_id: "bg",
			at_us: 0,
			duration_us: 2_000_000,
			props: {
				repeat_mode: "grid",
				repeat_spacing: 120,
				repeat_angle: -32,
				opacity: 0.2,
			},
		});
		const repeated = {
			...doc,
			tracks: [
				...doc.tracks,
				createTrack({
					id: "watermarks",
					type: "visual",
					layer: 1,
					segments: [image],
				}),
			],
		};
		expect(validateDocument(repeated, kinds)).toEqual([]);
		const ops = new Planner(repeated)
			.frame(15)
			.ops.filter(
				(o): o is ImageOp => o.segment_id === "watermark" && o.kind === "image",
			);
		expect(ops.length).toBeGreaterThan(1);
		expect(ops.length).toBeLessThanOrEqual(WATERMARK_REPEAT_TILES_MAX);
		expect(ops.some((o) => o.matrix !== undefined)).toBe(true);
		// a tiny picture at the smallest spacing on a big canvas: still at most the cap, spread over the canvas
		const W = 8000;
		const H = 8000;
		const tiny = {
			...repeated,
			canvas: { ...repeated.canvas, width: W, height: H },
			tracks: repeated.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) =>
					s.id === "watermark"
						? {
								...s,
								props: {
									...s.props,
									scale_x: 0.001,
									scale_y: 0.001,
									repeat_spacing: 12,
								},
							}
						: s,
				),
			})),
		};
		const tinyOps = new Planner(tiny)
			.frame(15)
			.ops.filter(
				(o): o is ImageOp => o.segment_id === "watermark" && o.kind === "image",
			);
		// v1's repeating image watermark (0e61710f7, 2f9e8fb61; #1253): all stamps keep the same
		// source picture and native aspect ratio, across orientations, scales and positions.
		for (const angle of [-45, 0, 32, 90]) {
			for (const scale of [0.15, 0.5, 1.2]) {
				const variant = {
					...repeated,
					tracks: repeated.tracks.map((t) => ({
						...t,
						segments: t.segments.map((s) =>
							s.id === "watermark"
								? {
										...s,
										props: {
											...s.props,
											repeat_angle: angle,
											scale_x: scale,
											scale_y: scale,
										},
									}
								: s,
						),
					})),
				};
				const stamps = new Planner(variant)
					.frame(15)
					.ops.filter(
						(o): o is ImageOp =>
							o.kind === "image" && o.segment_id === "watermark",
					);
				expect(stamps.length).toBeGreaterThan(0);
				for (const stamp of stamps) {
					expect(stamp.source).toBe("bg");
					expect(stamp.dst.w / stamp.dst.h).toBeCloseTo(2, 8);
				}
			}
		}
		expect(tinyOps.length).toBeGreaterThan(WATERMARK_REPEAT_TILES_MAX / 2);
		expect(tinyOps.length).toBeLessThanOrEqual(WATERMARK_REPEAT_TILES_MAX);
		const ys = tinyOps.map((o) => o.dst.y);
		expect(Math.min(...ys)).toBeLessThan(H * 0.1);
		expect(Math.max(...ys)).toBeGreaterThan(H * 0.9);
	});

	test("a shape-owned watermark carries the rotated owner clip into every tile", () => {
		const doc = shapeWatermarkDoc();
		const ops = new Planner(doc)
			.frame(15)
			.ops.filter(
				(o): o is ImageOp =>
					o.segment_id === "shape-watermark" && o.kind === "image",
			);
		expect(ops.length).toBeGreaterThan(1);
		expect(ops.every((o) => o.world_clip !== undefined)).toBe(true);
		expect(ops.every((o) => o.world_clip_matrix !== undefined)).toBe(true);
		// without its 도형 (removed some other way than segment.delete) the watermark is not drawn at all
		const orphan = {
			...doc,
			tracks: doc.tracks.filter((t) => t.id !== "shape-track"),
		};
		expect(
			new Planner(orphan)
				.frame(15)
				.ops.filter((o) => o.segment_id === "shape-watermark"),
		).toEqual([]);
	});

	test("a watermark on a turned 도형 is drawn with its own matrix only: the 도형's turn shapes the clip, not the picture", () => {
		const doc = shapeWatermarkDoc({ repeat: false, watermarkRotation: 10 });
		const plan = new Planner(doc).frame(15);
		const op = plan.ops.find(
			(o): o is ImageOp =>
				o.segment_id === "shape-watermark" && o.kind === "image",
		);
		expect(op?.world_clip_matrix).toBeDefined();
		expect(op?.matrix).toBeDefined();
		const { ctx, draws, clipPaths } = transformRecorder();
		drawPlan(ctx, plan, (source) => source);
		const drawn = draws.filter((d) => d.image === op?.source);
		expect(drawn.length).toBe(1);
		// the context's transform at the draw is the watermark's own (10°), not the 도형's 27° times it
		expect(close(drawn[0]?.ctm, op?.matrix)).toBe(true);
		// and the clip rectangle was laid out in the 도형's turned frame
		expect(clipPaths.some((m) => close(m, op?.world_clip_matrix))).toBe(true);
	});

	// #1236, 92aa717a4, ca507023a and e14a17ba0. Owner time, tile time and draw rotation vary independently.
	test("each frame draws a watermark only within its owner's interval, clipped in the owner's coordinates", () => {
		for (const first of [1, 7, 19]) {
			for (const duration of [1, 6, 15]) {
				for (const rotation of [-37, 12, 68]) {
					const doc = shapeWatermarkDoc({
						repeat: false,
						watermarkRotation: rotation,
						shapeAtUs: Math.ceil((first * 1_000_000) / 30),
						shapeDurationUs:
							Math.ceil(((first + duration) * 1_000_000) / 30) -
							Math.ceil((first * 1_000_000) / 30),
					});
					const orphan = new Planner({
						...doc,
						tracks: doc.tracks.filter((t) => t.id !== "shape-track"),
					});
					const planner = new Planner(doc);
					for (const frame of [
						first - 1,
						first,
						first + duration - 1,
						first + duration,
					]) {
						const plan = planner.frame(frame);
						const ops = plan.ops.filter(
							(o): o is ImageOp =>
								o.kind === "image" && o.segment_id === "shape-watermark",
						);
						expect(
							orphan
								.frame(frame)
								.ops.some((o) => o.segment_id === "shape-watermark"),
						).toBe(false);
						const visible = frame >= first && frame < first + duration;
						expect(
							ops.length,
							JSON.stringify({ frame, first, duration, rotation }),
						).toBe(visible ? 1 : 0);
						const op = ops[0];
						if (!op) continue;
						expect(op.world_clip).toBeDefined();
						expect(op.world_clip_matrix).toBeDefined();
						const { ctx, draws, clipPaths } = transformRecorder();
						drawPlan(ctx, plan, (source) => source);
						expect(clipPaths.some((m) => close(m, op.world_clip_matrix))).toBe(
							true,
						);
						expect(
							close(draws.find((d) => d.image === op.source)?.ctm, op.matrix),
						).toBe(true);
					}
				}
			}
		}
	});

	test("outside its 도형's time the watermark is not drawn (the 도형 moved or trimmed on the timeline)", () => {
		// 도형 at 1-2 s, its watermark still 0-2 s: frame 5 (0.17 s at 30 fps) has no 도형 under it
		const doc = shapeWatermarkDoc({
			shapeAtUs: 1_000_000,
			shapeDurationUs: 1_000_000,
		});
		const at = (frame: number) =>
			new Planner(doc)
				.frame(frame)
				.ops.filter((o) => o.segment_id === "shape-watermark");
		expect(at(5)).toEqual([]);
		expect(at(45).length).toBeGreaterThan(0);
		expect(at(29)).toEqual([]);
		expect(at(30).length).toBeGreaterThan(0);
	});

	test("no look fields: the picture op carries none of them (old documents plan as before)", () => {
		const op = picture(oneClip());
		expect(op.mask).toBeUndefined();
		expect(op.chroma).toBeUndefined();
		expect(op.samples).toBeUndefined();
		expect(op.blur).toBeUndefined();
	});

	test("the mask sits in the picture's box: centre, size, feather and corner radius in output px", () => {
		const op = picture(
			oneClip({
				mask: "rectangle",
				mask_x: 0.5,
				mask_y: -0.5,
				mask_width: 0.4,
				mask_height: 0.2,
				mask_feather: 0.1,
				mask_round: 1,
				mask_rotation: 30,
			}),
		);
		// the 1080x1080 picture is centred: x 0..1080, y 420..1500
		expect(op.dst).toEqual({ x: 0, y: 420, w: 1080, h: 1080 });
		expect(op.mask).toEqual({
			shape: "rectangle",
			cx: 810,
			cy: 690,
			w: 432,
			h: 216,
			rotation: 30,
			feather: 54,
			round: 108,
			invert: false,
		});
	});

	test("a keyframed mask moves at the playhead; a text mask has its letters and font", () => {
		const doc = oneClip({ mask: "text", mask_text: "HI" });
		const keyed = {
			...doc,
			tracks: [
				{
					...(doc.tracks[0] as VideoDocument["tracks"][number]),
					segments: [
						{
							...seg(doc),
							keyframes: {
								mask_x: [
									{ at_us: 0, value: -1, interp: "linear" as const },
									{ at_us: 1_000_000, value: 1, interp: "linear" as const },
								],
							},
						},
					],
				},
			],
		};
		expect(picture(keyed, 0).mask?.cx).toBe(0);
		expect(picture(keyed, 15).mask?.cx).toBe(540);
		expect(picture(keyed, 15).mask?.text).toBe("HI");
		expect(picture(keyed, 15).mask?.font).toBe("800 540px Pretendard");
	});

	test("the chroma key carries the colour channels and the defaults", () => {
		expect(picture(oneClip({ chroma_color: "#00FF10" })).chroma).toEqual({
			r: 0,
			g: 255,
			b: 16,
			strength: 0.4,
			edge: 0.1,
		});
	});

	test("배경 채우기 goes under the picture: a canvas fill, the picture blurred over the canvas, or an image covering it", () => {
		const color = new Planner(
			oneClip({ backdrop: "color", backdrop_color: "#112233" }),
		).frame(0).ops;
		expect(color.map((o) => o.kind)).toEqual(["fill", "video"]);
		expect(color[0]).toMatchObject({
			dst: { x: 0, y: 0, w: 1080, h: 1920 },
			color: "#112233",
		});

		const blur = new Planner(
			oneClip({ backdrop: "blur", backdrop_blur: 1 }),
		).frame(0).ops;
		expect(blur.map((o) => o.kind)).toEqual(["video", "video"]);
		const under = blur[0] as VideoOp;
		expect(under.blur).toBe(54);
		expect(under.dst).toEqual({ x: -420, y: 0, w: 1920, h: 1920 });
		expect(under.frame).toBe((blur[1] as VideoOp).frame);

		const image = new Planner(
			oneClip({ backdrop: "image", backdrop_asset: "bg" }),
		).frame(0).ops;
		expect(image.map((o) => o.kind)).toEqual(["image", "video"]);
		expect((image[0] as ImageOp).dst).toEqual({
			x: -1380,
			y: 0,
			w: 3840,
			h: 1920,
		});
	});

	// #1459, 1d7218db0. Cover is the smallest centered rectangle that covers the canvas at the source ratio.
	test("blur backgrounds cover every canvas edge while preserving a portrait or landscape source ratio", () => {
		const base = oneClip({ backdrop: "blur", backdrop_blur: 1 });
		for (const w of [432, 640, 1080]) {
			for (const h of [360, 768, 1080]) {
				for (const sourceWidth of [540, 1080, 1920]) {
					const doc = {
						...base,
						canvas: { ...base.canvas, width: w, height: h },
						assets: base.assets.map((a) =>
							a.id === "m"
								? { ...a, props: { ...a.props, width: sourceWidth } }
								: a,
						),
					};
					const op = new Planner(doc).frame(0).ops[0];
					if (op?.kind !== "video") throw new Error("missing blur background");
					const rect = op.dst;
					expect(rect.w / rect.h).toBeCloseTo(sourceWidth / 1080, 8);
					expect(rect.x + rect.w / 2).toBeCloseTo(w / 2, 8);
					expect(rect.y + rect.h / 2).toBeCloseTo(h / 2, 8);
					expect(Math.min(rect.w / w, rect.h / h)).toBeCloseTo(1, 8);
				}
			}
		}
	});

	test("a non-square blur backdrop covers the canvas at the source aspect ratio", () => {
		const doc = oneClip({ backdrop: "blur", backdrop_blur: 1 });
		const nonSquare = {
			...doc,
			canvas: { ...doc.canvas, width: 1920, height: 1080 },
			assets: doc.assets.map((asset) =>
				asset.id === "m"
					? { ...asset, props: { ...asset.props, width: 1440 } }
					: asset,
			),
		};
		const [backdrop, foreground] = new Planner(nonSquare).frame(0).ops;
		expect(backdrop).toMatchObject({
			dst: { x: 0, y: -180, w: 1920, h: 1440 },
		});
		expect(foreground).toMatchObject({
			dst: { x: 240, y: 0, w: 1440, h: 1080 },
		});
	});

	test("모션 블러 plans the pictures of a shutter around the instant; its frames are decoded too", () => {
		const doc = oneClip({ motion_blur: 1 });
		const op = picture(doc, 15);
		expect(op.samples?.length).toBe(MOTION_BLUR_SAMPLES);
		// a two-frame shutter at 30 fps centred on the start of frame 15 (one frame back is 14, one ahead is just short of 16)
		expect(op.samples?.map((s) => s.frame)).toEqual([14, 14, 15, 15, 15]);
		expect(sourceFrames(new Planner(doc).frame(15))).toEqual([
			["m", 15],
			["m", 14],
		]);
		expect(picture(oneClip({ motion_blur: 0 })).samples).toBeUndefined();
	});
});

/** A context that records the calls a look makes; `pixels` stands for what getImageData reads. */
function recorder(pixels?: Uint8ClampedArray) {
	const calls: string[] = [];
	const ctx = {
		fillStyle: "",
		strokeStyle: "",
		lineWidth: 1,
		lineJoin: "miter",
		globalAlpha: 1,
		globalCompositeOperation: "source-over",
		filter: "none",
		textAlign: "start",
		font: "",
		textBaseline: "",
		shadowColor: "transparent",
		shadowBlur: 0,
		shadowOffsetX: 0,
		shadowOffsetY: 0,
		save: () => calls.push("save"),
		restore: () => calls.push("restore"),
		transform: () => calls.push("transform"),
		setTransform: () => calls.push("setTransform"),
		clearRect: () => calls.push("clear"),
		fillRect: (x: number, y: number, w: number, h: number) =>
			calls.push(`fillRect ${x},${y},${w},${h}`),
		fillText: (t: string) => calls.push(`text ${t}`),
		strokeText: () => calls.push("strokeText"),
		drawImage: (img: string, ...rectangles: number[]) =>
			calls.push(
				`image ${img} ${rectangles.join(",")} a=${Math.round(ctx.globalAlpha * 100) / 100} f=${ctx.filter}`,
			),
		beginPath: () => calls.push("beginPath"),
		rect: (x: number, y: number, w: number, h: number) =>
			calls.push(`rect ${x},${y},${w},${h}`),
		clip: () => calls.push("clip"),
		closePath: () => {},
		moveTo: () => {},
		lineTo: () => {},
		bezierCurveTo: () => {},
		arcTo: () => {},
		ellipse: () => calls.push("ellipse"),
		fill: () =>
			calls.push(`fill ${ctx.globalCompositeOperation} f=${ctx.filter}`),
		measureText: (t: string) => ({ width: 10 * t.length }),
		getImageData: (x: number, y: number, w: number, h: number) => {
			calls.push(`get ${x},${y},${w},${h}`);
			return { data: pixels ?? new Uint8ClampedArray(4), width: 1, height: 1 };
		},
		putImageData: () => calls.push("put"),
	};
	return { ctx: ctx as LookContext<string>, calls };
}

describe("compositor", () => {
	// fa8dbdf5a, noted by 5121feb05: each masked, keyed or motion-blurred source frame is cropped on its scratch before it is drawn.
	test("every picture-effect sample is clipped to the source crop before compositing", () => {
		const looks: Record<string, string | number | boolean>[] = [
			{ mask: "circle" },
			{ chroma_color: "#00FF00" },
			{ motion_blur: 0.5 },
			{ mask: "circle", motion_blur: 1 },
		];
		for (const [left, top, right, bottom] of [
			[0.25, 0, 0, 0.5],
			[0, 0.125, 0.5, 0],
			[0.125, 0.25, 0.375, 0.125],
		] as const)
			for (const props of looks) {
				const doc = ok(oneClip(props), "segment.set_crop", {
					crop_left: left,
					crop_top: top,
					crop_right: right,
					crop_bottom: bottom,
				});
				const plan = new Planner(doc).frame(15);
				const op = plan.ops.find((op) => op.kind === "video");
				if (op?.kind !== "video") throw Error("fixture has no video");
				const rect = {
					x: op.dst.x + left * op.dst.w,
					y: op.dst.y + top * op.dst.h,
					w: op.dst.w * (1 - left - right),
					h: op.dst.h * (1 - top - bottom),
				};
				expect(op.clip).toEqual(rect);
				const frame = recorder(),
					scratch = recorder();
				drawPlan(frame.ctx, plan, () => "source", {
					lookScratch: () => ({ ctx: scratch.ctx, image: "effects" }),
				});
				const expected = props.motion_blur ? MOTION_BLUR_SAMPLES : 1;
				const blits = scratch.calls.flatMap((call, i) =>
					call.startsWith("image source ") ? [i] : [],
				);
				expect(blits).toHaveLength(expected);
				for (const i of blits)
					expect(scratch.calls.slice(i - 3, i)).toEqual([
						"beginPath",
						`rect ${rect.x},${rect.y},${rect.w},${rect.h}`,
						"clip",
					]);
				expect(
					frame.calls.filter((call) => call.startsWith("image effects ")),
				).toHaveLength(1);
			}
	});

	test("a feathered inverted circle: the picture goes onto the scratch, the shape cuts it out blurred, then the scratch onto the frame", () => {
		const plan = new Planner(
			oneClip({
				mask: "circle",
				mask_feather: 0.1,
				mask_invert: true,
				opacity: 0.5,
			}),
		).frame(0);
		const frame = recorder();
		const scratch = recorder();
		drawPlan(frame.ctx as Canvas2DLike<string>, plan, (s, f) => `${s}#${f}`, {
			lookScratch: () => ({ ctx: scratch.ctx, image: "scratch" }) as never,
		});
		expect(scratch.calls).toContain("image m#0 0,420,1080,1080 a=1 f=none");
		expect(scratch.calls).toContain("ellipse");
		expect(scratch.calls).toContain("fill destination-out f=blur(54px)");
		expect(frame.calls).toContain("image scratch 0,0,1080,1920 a=0.5 f=none");
	});

	test("motion blur blends the samples in equal parts", () => {
		const plan = new Planner(oneClip({ motion_blur: 1 })).frame(15);
		const frame = recorder();
		const scratch = recorder();
		drawPlan(frame.ctx as Canvas2DLike<string>, plan, (s, f) => `${s}#${f}`, {
			lookScratch: () => ({ ctx: scratch.ctx, image: "scratch" }) as never,
		});
		expect(
			scratch.calls
				.filter((c) => c.startsWith("image"))
				.map((c) => c.split(" a=")[1]),
		).toEqual([
			"1 f=none",
			"0.5 f=none",
			"0.33 f=none",
			"0.25 f=none",
			"0.2 f=none",
		]);
	});

	test("a blur backdrop samples its canvas edges before blurring and moves as a whole", () => {
		const doc = oneClip({ backdrop: "blur", backdrop_blur: 1 });
		const plan = new Planner({
			...doc,
			canvas: { ...doc.canvas, width: 128, height: 72 },
		}).frame(0);
		const frame = recorder();
		const work = new Map<string, ReturnType<typeof recorder>>();
		drawPlan(frame.ctx, plan, () => "source", {
			shiftX: 11,
			backdropScratch: (w, h) => {
				const image = `scratch-${w}x${h}`;
				const scratch = recorder();
				work.set(image, scratch);
				return { ctx: scratch.ctx, image };
			},
		});
		const cropped = work.get("scratch-128x72")?.calls;
		const edges = work.get("scratch-158x102")?.calls;
		expect(cropped).toContain("image source 0,-28,128,128 a=1 f=none");
		expect(edges).toContain(
			"image scratch-128x72 0,0,1,1,0,0,15,15 a=1 f=none",
		);
		expect(edges).toContain(
			"image scratch-128x72 127,71,1,1,143,87,15,15 a=1 f=none",
		);
		expect(cropped).toContain(
			"image scratch-158x102 -15,-15,158,102 a=1 f=blur(3.6px)",
		);
		expect(frame.calls.filter((call) => call.startsWith("image"))).toEqual([
			"image scratch-128x72 11,0,128,72 a=1 f=none",
			"image source 39,0,72,72 a=1 f=none",
		]);
	});

	test("chroma key: the key colour goes transparent, far colours stay, the edge is between", () => {
		const px = new Uint8ClampedArray([
			0,
			255,
			0,
			255, // the key
			255,
			0,
			0,
			255, // far
			40,
			200,
			40,
			255, // near the key
			0,
			0,
			0,
			0, // already transparent
		]);
		chromaKeyPixels(
			{ data: px, width: 4, height: 1 },
			{ r: 0, g: 255, b: 0, strength: 0.4, edge: 0.1 },
		);
		expect(px[3]).toBe(0);
		expect(Array.from(px.slice(4, 8))).toEqual([255, 0, 0, 255]);
		expect(px[11]).toBe(0);
		const soft = new Uint8ClampedArray([90, 170, 90, 255]);
		chromaKeyPixels(
			{ data: soft, width: 1, height: 1 },
			{ r: 0, g: 255, b: 0, strength: 0.3, edge: 1 },
		);
		expect(soft[3]).toBeGreaterThan(0);
		expect(soft[3]).toBeLessThan(255);
	});

	test("every built shape draws a path or text on the scratch", () => {
		for (const shape of MASK_SHAPES) {
			const plan = new Planner(oneClip({ mask: shape })).frame(0);
			const scratch = recorder();
			drawPlan(recorder().ctx as Canvas2DLike<string>, plan, (s) => s, {
				lookScratch: () => ({ ctx: scratch.ctx, image: "scratch" }) as never,
			});
			const cut = scratch.calls.find(
				(c) => c.startsWith("fill destination-in") || c.startsWith("text "),
			);
			expect(cut).toBeDefined();
		}
	});
});

/** A 1000x500 solid and a text on the 1080x1920 canvas, each with a band mask (a gap through the middle). */
function shapes(
	mask: Record<string, string | number | boolean>,
): VideoDocument {
	const solid = createAsset(kinds, {
		id: "solid",
		kind: "solid",
		props: { color: "#FFFFFF", width: 1080, height: 900 },
	});
	const text = createAsset(kinds, {
		id: "text",
		kind: "text",
		props: { text: "hi" },
	});
	const at = (id: string, kind: string, asset: string, layer: number) =>
		createTrack({
			id: `t_${id}`,
			type: "visual",
			layer,
			segments: [
				createSegment(kinds, {
					id,
					kind,
					asset_id: asset,
					at_us: 0,
					duration_us: 1_000_000,
					props: mask,
				}),
			],
		});
	const doc = {
		...createDocument({
			name: "shapes",
			id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
		}),
		assets: [solid, text],
		tracks: [at("box", "solid", "solid", 0), at("word", "text", "text", 1)],
	};
	expect(validateDocument(doc, kinds)).toEqual([]);
	return doc;
}

describe("mask on a solid and a text (the title card's opening)", () => {
	const stubText = (r: { text: string }) => ({
		lines: [r.text],
		glyphs: [{ index: 0, text: "h", x: 0, y: 8, line: 0 }],
		widths: [10],
		baseline: 8,
		height: 10,
	});
	const band = {
		mask: "band",
		mask_invert: true,
		mask_y: 0.5,
		mask_height: 0.25,
	};

	// #1618, 9af332a8b. The title card opening spans the frame independently of picture size or aspect ratio.
	test("title text and solid opening bands share the same frame coordinates on every canvas", () => {
		for (const [width, height] of [
			[640, 360],
			[720, 1280],
			[1080, 1080],
		] as const) {
			for (let tick = 1; tick <= 8; tick++) {
				const fraction = tick / 8;
				const y = 1 - 2 * fraction;
				const base = shapes({ ...band, mask_y: y, mask_height: fraction });
				const plan = new Planner(
					{ ...base, canvas: { ...base.canvas, width, height } },
					{ text: stubText },
				).frame(0);
				for (const id of ["box", "word"]) {
					const op = plan.ops.find((o) => o.segment_id === id);
					expect(op && "mask" in op ? op.mask : undefined).toMatchObject({
						shape: "band",
						in_frame: true,
						invert: true,
						cx: width / 2,
						cy: (1 - fraction) * height,
						h: fraction * height,
					});
				}
			}
		}
	});

	test("the planner puts the mask over the whole frame, not in the shape's box", () => {
		const plan = new Planner(shapes(band), { text: stubText }).frame(0);
		for (const id of ["box", "word"]) {
			const op = plan.ops.find((o) => o.segment_id === id);
			// centre y: (0.5 + 1) / 2 of 1920; height 0.25 of 1920; x is the frame's middle
			expect(op && "mask" in op ? op.mask : undefined).toMatchObject({
				shape: "band",
				in_frame: true,
				invert: true,
				cx: 540,
				cy: 1440,
				h: 480,
				w: 540,
			});
		}
	});

	test("the compositor draws the solid on the scratch, cuts it without the op's matrix, then puts it on the frame", () => {
		const plan = new Planner(shapes({ ...band, scale_y: 0.5, opacity: 0.5 }), {
			text: stubText,
		}).frame(0);
		const frame = recorder();
		const scratch = recorder();
		drawPlan(
			frame.ctx as Canvas2DLike<string>,
			{ ...plan, ops: plan.ops.filter((o) => o.segment_id === "box") },
			(s, f) => `${s}#${f}`,
			{
				lookScratch: () => ({ ctx: scratch.ctx, image: "scratch" }) as never,
			},
		);
		// the solid goes onto the scratch at full opacity; the cut is the inverted band (destination-out)
		expect(scratch.calls.some((c) => c.startsWith("fillRect "))).toBe(true);
		expect(scratch.calls).toContain("fill destination-out f=none");
		expect(frame.calls).toContain("image scratch 0,0,1080,1920 a=0.5 f=none");
		// the solid itself is not drawn on the frame
		expect(frame.calls.filter((c) => c.startsWith("fillRect ")).length).toBe(1);
	});
});

test("an image used only as a backdrop stays in the document and its draw plan", () => {
	const doc = ok(oneClip(), "segment.set_backdrop", {
		backdrop: "image",
		backdrop_asset: "bg",
	});
	expect(segmentsUsingAsset(doc.tracks, "bg").map((s) => s.id)).toEqual(["s"]);
	expect(assetIdsOf(doc.tracks).has("bg")).toBe(true);
	const prefetch = (source: VideoDocument) =>
		new Planner(source).prefetch(0, 1).map((item) => item.source);
	expect(prefetch(doc)).toContain("bg");
	expect(
		prefetch(oneClip({ backdrop: "color", backdrop_asset: "bg" })),
	).not.toContain("bg");
	expect(
		prefetch({
			...doc,
			tracks: doc.tracks.map((t) => ({ ...t, hidden: true })),
		}),
	).not.toContain("bg");
	const deletion = runner.apply(doc, {
		type: "asset.delete",
		params: { asset_id: "bg" },
	});
	expect(deletion.errors[0]?.code).toBe("conflict");
	expect(new Planner(deletion.doc).frame(0).ops.map((op) => op.kind)).toEqual([
		"image",
		"video",
	]);
	const removed = { ...doc, assets: doc.assets.filter((a) => a.id !== "bg") };
	const wrongKind = {
		...doc,
		tracks: doc.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => ({
				...s,
				props: { ...s.props, backdrop_asset: "m" },
			})),
		})),
	};
	for (const [document, code] of [
		[removed, "dangling_ref"],
		[wrongKind, "kind_mismatch"],
	] as const) {
		const errors = validateDocument(document, kinds);
		expect(errors).toContainEqual(
			expect.objectContaining({
				path: "tracks[0].segments[0].props.backdrop_asset",
				code,
			}),
		);
		const stored = {
			...document,
			tracks: document.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) => ({
					...s,
					capcut: { unknown_field: "keep" },
				})),
			})),
		};
		const parsed = parseDocument(JSON.stringify(stored), { kinds });
		if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
		expect(parsed.repaired_backdrops).toBe(true);
		expect(seg(parsed.doc).capcut).toEqual({ unknown_field: "keep" });
		expect(seg(parsed.doc).props.backdrop_asset).toBeUndefined();
		expect(new Planner(parsed.doc).frame(0).ops.map((o) => o.kind)).toEqual([
			"video",
		]);
		expect(parseDocument(JSON.stringify(parsed.doc), { kinds })).toMatchObject({
			ok: true,
			doc: parsed.doc,
		});
	}
	expect(
		parseDocument(JSON.stringify({ ...removed, id: "invalid" }), { kinds }).ok,
	).toBe(false);
	const clear = ok(doc, "segment.set_backdrop", { backdrop_asset: null });
	expect(
		runner.apply(clear, { type: "asset.delete", params: { asset_id: "bg" } })
			.ok,
	).toBe(true);
});

function compoundWithBackdrop(assetId: string): VideoDocument {
	const base = compoundDocument();
	return {
		...base,
		assets: base.assets.map((a) =>
			!a.timeline
				? a
				: {
						...a,
						timeline: {
							...a.timeline,
							tracks: a.timeline.tracks.map((t) => ({
								...t,
								segments: t.segments.map((s) =>
									s.id !== "inner-a"
										? s
										: {
												...s,
												props: {
													...s.props,
													backdrop: "image",
													backdrop_asset: assetId,
												},
												capcut: { extra: { keep: 1 } },
											},
								),
							})),
						},
					},
		),
	};
}

test("a hidden compound keeps its inner backdrop for later use and a visible one prefetches it", () => {
	const base = compoundWithBackdrop("bg");
	const bg = oneClip().assets.find((asset) => asset.id === "bg");
	if (!bg) throw new Error("missing fixture backdrop");
	for (const hidden of [true, false]) {
		const doc = {
			...base,
			assets: [...base.assets, bg],
			tracks: base.tracks.map((track) => ({ ...track, hidden, locked: true })),
		};
		expect(validateDocument(doc, kinds)).toEqual([]);
		const sources = new Planner(doc).prefetch(0, 1).map((item) => item.source);
		expect(sources.includes(bg.id)).toBe(!hidden);
		const deletion = runner.apply(doc, {
			type: "asset.delete",
			params: { asset_id: bg.id },
		});
		expect(deletion.errors[0]?.code).toBe("conflict");
		expect(deletion.doc).toBe(doc);
	}
});

test("opening a saved compound repairs an inner backdrop and retains its unknown CapCut fields", () => {
	const stored = compoundWithBackdrop("gone");
	const opened = parseDocument(JSON.stringify(stored), { kinds });
	if (!opened.ok) throw new Error(JSON.stringify(opened.errors));
	expect(opened.repaired_backdrops).toBe(true);
	const inner = opened.doc.assets.find((a) => a.id === "asset-compound")
		?.timeline?.tracks[0]?.segments[0];
	expect(inner?.props.backdrop_asset).toBeUndefined();
	expect(inner?.capcut).toEqual({ extra: { keep: 1 } });
});
