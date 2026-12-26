// Unit tests of the preview's pointer math and the commands it and the layer list send (#997): segment boxes
// from a real frame plan, picking by layer, the move/scale/rotate math, reordering layers as one batch that core
// accepts, keyframed fields getting keyframes, and a frame's own tracks staying out of the free-track choice.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { type FramePlan, layoutBlock, Planner } from "@fishcut/core/planner";
import { FRAMES } from "@fishcut/core/templates";
import {
	addImageWatermark,
	addShape,
	addText,
	addTextWatermark,
	freeTrack,
	reorderLayers,
	SHAPE_TRACK_NAME,
	splitAt,
	toggleKeyframes,
	transformCommands,
	WATERMARK_TRACK_NAME,
} from "../src/features/edit/index.ts";
import {
	dragBy,
	type MeasureText,
	moveBy,
	orientedBox,
	pick,
	rotateFromHandle,
	sameBoxes,
	scaleFromHandle,
	segmentBoxes,
} from "../src/widgets/preview/lib/canvas-geometry.ts";

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());
const W = 1080;
const H = 1920;
const SEC = 1_000_000;
/** Ten px per character, 8 above and 2 below the baseline. */
const measure: MeasureText = (_font, text) => ({
	width: 10 * text.length,
	ascent: 8,
	descent: 2,
});

/** Three solid rectangles on three visual tracks (layers 0, 5, 9), all over 0..2 s. */
function threeLayers(): VideoDocument {
	const solid = (id: string, w: number, h: number) =>
		createAsset(kinds, {
			id,
			kind: "solid",
			props: { color: "#ff0000", width: w, height: h },
		});
	const track = (
		id: string,
		layer: number,
		asset: string,
		props: { [k: string]: number } = {},
	) =>
		createTrack({
			id,
			type: "visual",
			layer,
			segments: [
				createSegment(kinds, {
					id: `seg_${id}`,
					kind: "solid",
					asset_id: asset,
					at_us: 0,
					duration_us: 2 * SEC,
					props,
				}),
			],
		});
	return {
		...createDocument({
			name: "canvas",
			canvas: { width: W, height: H, fps: { num: 30, den: 1 } },
		}),
		assets: [
			solid("full", W, H),
			solid("square", 100, 100),
			solid("bar", 400, 100),
		],
		tracks: [
			track("back", 0, "full"),
			track("middle", 5, "square", { scale_x: 0.5, scale_y: 0.5 }),
			track("front", 9, "bar", { x: 0.5, rotation: 90, scale_x: 0.5 }),
		],
	};
}

const frame0 = (doc: VideoDocument) => new Planner(doc).frame(0);
const order = (doc: VideoDocument) =>
	doc.tracks
		.filter((t) => t.type === "visual")
		.sort((a, b) => (b.layer ?? 0) - (a.layer ?? 0))
		.map((t) => t.id);

describe("segment boxes from the drawn plan", () => {
	test("one box per segment in draw order, with the planner's rectangle and rotation", () => {
		const boxes = segmentBoxes(frame0(threeLayers()), measure);
		expect(boxes.map((b) => b.segment_id)).toEqual([
			"seg_back",
			"seg_middle",
			"seg_front",
		]);
		const middle = orientedBox(boxes[1] as (typeof boxes)[number]);
		// 100x100 fitted into 1080x1920 is 1080 wide, then scale 0.5: 540x540 at the centre
		expect(middle).toMatchObject({ cx: 540, cy: 960, w: 540, h: 540 });
		const front = orientedBox(boxes[2] as (typeof boxes)[number]);
		expect(front.cx).toBeCloseTo(810, 6);
		expect(front.cy).toBeCloseTo(960, 6);
		expect(front.angle).toBeCloseTo(90, 6);
		expect(front.w).toBeCloseTo(540, 6); // 1080 wide fit x scale_x 0.5
		expect(front.h).toBeCloseTo(270, 6);
	});

	test("the same layout planned again gives equal boxes; a moved segment does not", () => {
		const doc = threeLayers();
		const a = segmentBoxes(frame0(doc), measure);
		expect(sameBoxes(a, segmentBoxes(frame0(doc), measure))).toBe(true);
		const moved = runner.apply(
			doc,
			{
				type: "segment.set_transform",
				params: { segment_id: "seg_middle", props: { x: 0.1 } },
			},
			{ actor: "human" },
		).doc;
		expect(sameBoxes(a, segmentBoxes(frame0(moved), measure))).toBe(false);
	});

	test("a text box is the union of its glyphs and background, then its scale and rotation", () => {
		const plan: FramePlan = {
			width: W,
			height: H,
			frame: 0,
			time_us: 0,
			fps: { num: 30, den: 1 },
			background: "#000",
			ops: [
				{
					kind: "fill",
					layer: 1,
					segment_id: "t",
					opacity: 1,
					dst: { x: 100, y: 90, w: 50, h: 30 },
					color: "#000",
					matrix: [2, 0, 0, 2, -100, -100],
				},
				{
					kind: "text",
					layer: 1,
					segment_id: "t",
					opacity: 1,
					font: "700 10px Pretendard",
					color: "#fff",
					glyphs: [
						{ text: "가", x: 100, y: 100, opacity: 1 },
						{ text: "나다", x: 110, y: 112, opacity: 1 },
					],
					matrix: [2, 0, 0, 2, -100, -100],
				},
			],
		};
		const [box] = segmentBoxes(plan, measure);
		// glyphs: x 100..130, y 92..114; background 100..150 x 90..120 -> 100..150 x 90..120 (+ glyph bottom 114)
		expect(box?.rect).toEqual({ x: 100, y: 90, w: 50, h: 30 });
		expect(orientedBox(box as NonNullable<typeof box>)).toMatchObject({
			w: 100,
			h: 60,
			angle: 0,
		});
	});

	test("picking takes the top box under the point and skips what the caller excludes", () => {
		const boxes = segmentBoxes(frame0(threeLayers()), measure);
		// the centre: back and middle overlap there, front (at x 810, turned) does not reach it
		expect(pick(boxes, { x: 540, y: 960 })?.segment_id).toBe("seg_middle");
		// the front bar turned 90 degrees stands upright: 270 wide, 540 tall about (810, 960)
		expect(pick(boxes, { x: 810, y: 1200 })?.segment_id).toBe("seg_front");
		expect(pick(boxes, { x: 1000, y: 960 })?.segment_id).toBe("seg_back");
		// a locked middle is passed through to what is under it
		expect(
			pick(boxes, { x: 540, y: 960 }, (id) => id !== "seg_middle")?.segment_id,
		).toBe("seg_back");
		expect(pick(boxes, { x: -5, y: 10 })).toBeUndefined();
	});
});

describe("drag math", () => {
	const canvas = { width: W, height: H };
	const start = { x: 0, y: 0, scale_x: 1, scale_y: 1, rotation: 0 };

	test("moving converts canvas px to the -1..1 range and stays inside it", () => {
		expect(moveBy(start, 270, -480, canvas)).toEqual({ x: 0.5, y: -0.5 });
		expect(moveBy(start, 5000, 0, canvas)).toEqual({ x: 1, y: 0 });
		// Shift keeps the larger direction only
		expect(moveBy(start, ...dragBy(270, 40, true), canvas)).toEqual({
			x: 0.5,
			y: 0,
		});
	});

	test("a corner drag scales each axis about the pivot; Shift keeps the ratio", () => {
		const from = { x: 640, y: 1060 }; // 100 px right and down of the centre
		expect(scaleFromHandle(start, canvas, from, { x: 740, y: 1110 })).toEqual({
			scale_x: 2,
			scale_y: 1.5,
		});
		const kept = scaleFromHandle(
			start,
			canvas,
			from,
			{ x: 740, y: 1110 },
			true,
		);
		expect(kept.scale_x).toBe(kept.scale_y);
		expect(kept.scale_x).toBeCloseTo(
			Math.hypot(200, 150) / Math.hypot(100, 100),
			3,
		);
		// on a segment turned 90 degrees, a pull along the screen's x is a pull along its own y
		const turned = { ...start, rotation: 90 };
		expect(scaleFromHandle(turned, canvas, from, { x: 840, y: 1060 })).toEqual({
			scale_x: 1,
			scale_y: 3,
		});
		// never below the floor, even through the pivot
		expect(
			scaleFromHandle(start, canvas, from, { x: 540, y: 960 }).scale_x,
		).toBe(0.01);
	});

	test("the rotation handle turns by the swept angle; Shift snaps to 15 degrees", () => {
		const top = { x: 540, y: 760 };
		expect(
			rotateFromHandle(start, canvas, top, { x: 740, y: 960 }).rotation,
		).toBe(90);
		expect(
			rotateFromHandle(start, canvas, top, { x: 340, y: 960 }).rotation,
		).toBe(-90);
		expect(
			rotateFromHandle({ ...start, rotation: 10 }, canvas, top, {
				x: 560,
				y: 760,
			}).rotation,
		).toBeCloseTo(15.7, 1);
		expect(
			rotateFromHandle(
				{ ...start, rotation: 10 },
				canvas,
				top,
				{ x: 560, y: 760 },
				true,
			).rotation,
		).toBe(15);
	});
});

describe("commands the preview and the layer list send", () => {
	// covers(command): layer-order
	test("reordering moves a track several places as one batch core accepts", () => {
		const doc = threeLayers();
		expect(order(doc)).toEqual(["front", "middle", "back"]);
		const batch = reorderLayers(doc, "back", 0);
		const r = runner.apply(doc, batch, { actor: "human" });
		expect(r.ok).toBe(true);
		expect(order(r.doc)).toEqual(["back", "front", "middle"]);
		// the tracks keep their layer numbers between them
		expect(r.doc.tracks.map((t) => t.layer).sort()).toEqual([0, 5, 9]);
		expect(reorderLayers(doc, "middle", 1)).toEqual([]);
		const down = runner.apply(doc, reorderLayers(doc, "front", 9), {
			actor: "human",
		});
		expect(order(down.doc)).toEqual(["middle", "back", "front"]);
	});

	test("timeline arrows swap with the neighbour and submit the selected track first", () => {
		const doc = threeLayers();
		for (const [direction, neighbour, layer] of [
			["up", "front", 9],
			["down", "back", 0],
		] as const) {
			expect(reorderLayers(doc, "middle", direction)).toEqual([
				{ type: "track.set_layer", params: { track_id: "middle", layer } },
				{ type: "track.set_layer", params: { track_id: neighbour, layer: 5 } },
			]);
		}
		expect(reorderLayers(doc, "front", "up")).toEqual([]);
		expect(reorderLayers(doc, "back", "down")).toEqual([]);
		expect(reorderLayers(doc, "unknown", "up")).toEqual([]);
	});

	test("a drag's values: plain fields in one set_transform, keyframed ones as keyframes at the playhead", () => {
		const doc = threeLayers();
		const keyed = runner.apply(
			doc,
			{
				type: "keyframe.set",
				params: { segment_id: "seg_middle", prop: "x", at_us: 0, value: 0 },
			},
			{ actor: "human" },
		).doc;
		const seg = keyed.tracks[1]?.segments[0];
		if (!seg) throw new Error("no segment");
		const batch = transformCommands(keyed, seg, { x: 0.3, y: -0.2 }, SEC);
		expect(batch).toEqual([
			{
				type: "segment.set_transform",
				params: { segment_id: "seg_middle", props: { y: -0.2 } },
			},
			{
				type: "keyframe.set",
				params: { segment_id: "seg_middle", prop: "x", at_us: SEC, value: 0.3 },
			},
		]);
		expect(runner.apply(keyed, batch, { actor: "human" }).ok).toBe(true);
	});

	test("text added to a frame project does not land on the frame's own tracks", () => {
		const blank = createDocument({
			name: "letterbox",
			canvas: { width: W, height: H, fps: { num: 30, den: 1 } },
		});
		const framed = runner.apply(
			blank,
			{ type: "frame.apply", params: { frame: "letterbox" } },
			{ actor: "human" },
		);
		expect(framed.ok).toBe(true);
		const own = new Set(framed.doc.tracks.map((t) => t.id));
		expect(freeTrack(framed.doc, "visual", 0, SEC)).toBeUndefined();
		const { commands } = addText(framed.doc, 0);
		const added = runner.apply(framed.doc, commands, { actor: "human" });
		expect(added.ok).toBe(true);
		const holder = added.doc.tracks.find((t) => t.segments.length > 0);
		expect(holder && own.has(holder.id)).toBe(false);
		// a subtitle still goes on the frame's 자막 track
		const sub = addText(framed.doc, 0, { subtitle: true });
		const r = runner.apply(framed.doc, sub.commands, { actor: "human" });
		expect(r.doc.tracks.find((t) => t.segments.length > 0)?.id).toBe(
			"trk_subtitle",
		);
	});

	// covers(command): shape-add
	test("the 도형 card puts a translucent 사각형 at the playhead on the 도형 track", () => {
		const blank = createDocument({
			name: "shape",
			canvas: { width: W, height: H, fps: { num: 30, den: 1 } },
		});
		const shape = addShape(blank, 1_000_000);
		const r = runner.apply(blank, shape.commands, { actor: "human" });
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		const track = r.doc.tracks.find((t) =>
			t.segments.some((g) => g.id === shape.segmentId),
		);
		const segment = track?.segments.find((g) => g.id === shape.segmentId);
		expect(track?.name).toBe(SHAPE_TRACK_NAME);
		expect(segment).toMatchObject({ kind: "solid", at_us: 1_000_000 });
		expect(segment?.props).toMatchObject({ scale_x: 0.75, opacity: 0.28 });
		expect(r.doc.assets.find((a) => a.id === segment?.asset_id)?.name).toBe(
			"사각형",
		);
		// a second 도형 at the same time goes on another track, a later one on the same
		const again = runner.apply(r.doc, addShape(r.doc, 5_000_000).commands, {
			actor: "human",
		});
		expect(
			again.ok &&
				again.doc.tracks.filter((t) => t.name === SHAPE_TRACK_NAME).length,
		).toBe(1);
	});

	// covers(command): shape-watermark
	test("a 도형's 워터마크: 글자 and 이미지 overlays with the base defaults, clipped to the 도형, deleted with it", () => {
		const blank = createDocument({
			name: "watermark",
			canvas: { width: W, height: H, fps: { num: 30, den: 1 } },
		});
		const shapeAsset = createAsset(kinds, {
			id: "shape",
			kind: "solid",
			props: { color: "#FFFFFF", width: W, height: H },
		});
		const shapeSegment = createSegment(kinds, {
			id: "shape-segment",
			kind: "solid",
			asset_id: shapeAsset.id,
			at_us: 0,
			duration_us: 3 * SEC,
			props: { scale_x: 0.75, scale_y: 0.18 },
		});
		const shapeDoc = {
			...blank,
			assets: [shapeAsset],
			tracks: [
				createTrack({
					id: "shape-track",
					type: "visual",
					name: "도형",
					layer: 1,
					segments: [shapeSegment],
				}),
			],
		};
		const text = addTextWatermark(shapeDoc, shapeSegment);
		expect(text).toBeDefined();
		if (!text) return;
		const textResult = runner.apply(shapeDoc, text.commands, {
			actor: "human",
		});
		expect(textResult.ok).toBe(true);
		if (!textResult.ok) return;
		const textTrack = textResult.doc.tracks.find((track) =>
			track.segments.some((segment) => segment.id === text.segmentId),
		);
		const textSegment = textTrack?.segments.find(
			(segment) => segment.id === text.segmentId,
		);
		const textAsset = textResult.doc.assets.find(
			(asset) => asset.id === textSegment?.asset_id,
		);
		expect(textTrack?.name).toBe(WATERMARK_TRACK_NAME);
		expect(textSegment?.props).toMatchObject({
			watermark_owner_id: "shape-segment",
			opacity: 0.48,
			repeat_mode: "grid",
			repeat_spacing: 96,
			repeat_angle: -32,
		});
		expect(textAsset?.props).toMatchObject({
			text: "내 이미지",
			font_weight: 400,
			font_size: 56,
			color: "#D8FF5F",
		});
		const textOps = new Planner(textResult.doc, {
			text: (request) =>
				layoutBlock(request, (text) => 10 * Array.from(text).length, {
					ascent: request.size * 0.95,
					descent: request.size * 0.24,
				}),
		})
			.frame(0)
			.ops.filter((op) => op.segment_id === text.segmentId);
		expect(textOps.length).toBeGreaterThan(0);
		expect(textOps.every((op) => op.world_clip?.w === W * 0.75)).toBe(true);
		expect(textOps.every((op) => op.world_clip?.h === H * 0.18)).toBe(true);

		const image = addImageWatermark(
			shapeDoc,
			{
				path: "media/logo.png",
				kind: "image",
				asset: {
					id: "source-image",
					kind: "image",
					source: {
						root: "project",
						path: "media/logo.png",
						sha256: "a".repeat(64),
					},
					props: { width: 600, height: 300 },
				},
				default_duration_us: null,
			},
			shapeSegment,
		);
		expect(image).toBeDefined();
		if (!image) return;
		const imageResult = runner.apply(shapeDoc, image.commands, {
			actor: "human",
		});
		expect(imageResult.ok).toBe(true);
		if (!imageResult.ok) return;
		const imageSegment = imageResult.doc.tracks
			.flatMap((track) => track.segments)
			.find((segment) => segment.id === image.segmentId);
		expect(imageSegment?.props).toMatchObject({
			watermark_owner_id: "shape-segment",
			opacity: 0.55,
			scale_x: 0.18,
			scale_y: 0.18,
			repeat_mode: "none",
			repeat_spacing: 72,
			repeat_angle: 0,
		});
		const imageOps = new Planner(imageResult.doc)
			.frame(0)
			.ops.filter((op) => op.segment_id === image.segmentId);
		expect(imageOps.length).toBe(1);
		expect(imageOps[0]?.world_clip?.w).toBe(W * 0.75);
		expect(imageOps[0]?.world_clip?.h).toBe(H * 0.18);

		// 나누기 at the playhead with nothing selected cuts the 도형 once; its 워터마크 are cut with it, not twice (#1252)
		const split = splitAt(textResult.doc, 1.5 * SEC, null);
		expect(split.map((c) => c.params?.segment_id)).toEqual(["shape-segment"]);
		const splitResult = runner.apply(textResult.doc, split, {
			actor: "human",
		});
		expect(splitResult.ok).toBe(true);
		if (splitResult.ok) {
			const rightShape = split[0]?.params?.new_id;
			const marks = splitResult.doc.tracks
				.flatMap((track) => track.segments)
				.filter((segment) => segment.props.watermark_owner_id !== undefined)
				.map((segment) => [
					segment.props.watermark_owner_id,
					segment.at_us,
					segment.duration_us,
				]);
			expect(marks).toEqual([
				["shape-segment", 0, 1.5 * SEC],
				[rightShape, 1.5 * SEC, 1.5 * SEC],
			]);
		}

		const deleted = runner.apply(textResult.doc, {
			type: "segment.delete",
			params: { segment_id: "shape-segment" },
		});
		expect(deleted.ok).toBe(true);
		if (deleted.ok)
			expect(
				deleted.doc.tracks
					.flatMap((track) => track.segments)
					.some(
						(segment) =>
							segment.id === "shape-segment" || segment.id === text.segmentId,
					),
			).toBe(false);
	});
});

// ecaeaa32a: fresh text and subtitle tracks go in the overlay stack, below a frame's title tracks.
test("new text tracks respect the frame's layer order for text and subtitles even with occupied tracks", () => {
	for (const frame of FRAMES) {
		let doc = runner.apply(
			createDocument({ name: frame.id }),
			{ type: "frame.apply", params: { frame: frame.id } },
			{ actor: "human" },
		).doc;
		for (const subtitle of [false, true, false, true]) {
			const edit = addText(doc, 0, { subtitle });
			const r = runner.apply(doc, edit.commands, { actor: "human" });
			expect(r.ok, frame.id).toBe(true);
			const where = r.doc.tracks.find((t) =>
				t.segments.some((s) => s.id === edit.segmentId),
			);
			if (!where) throw new Error(`missing text in ${frame.id}`);
			const fromFrame = frame.tracks.find((t) => t.id === where.id);
			if (fromFrame) expect(fromFrame.role).toBe("subtitle");
			else {
				const screen = r.doc.tracks.find(
					(t) => t.id === frame.tracks.find((t) => t.role === "screen")?.id,
				);
				if (screen)
					expect(where.layer ?? 0, frame.id).toBeGreaterThan(screen.layer ?? 0);
				for (const title of frame.tracks.filter((t) => t.role === "title")) {
					expect(where.layer ?? 0, frame.id).toBeLessThan(
						r.doc.tracks.find((t) => t.id === title.id)?.layer ?? 0,
					);
				}
			}
			doc = r.doc;
		}
	}
});

// 7932c92ba: a shape's text watermark belongs to the selected shape for the entire shape duration.
test("the inspector's watermark occupies the owner's exact interval and copies its position", () => {
	for (const at of [0, 500000, 1500000])
		for (const x of [-0.8, 0, 0.15, 1])
			for (const y of [-1, 0, 0.3]) {
				const blank = createDocument({ name: "shape" });
				const shape = addShape(blank, at);
				const placed = runner.apply(blank, shape.commands, {
					actor: "human",
				}).doc;
				const moved = runner.apply(
					placed,
					{
						type: "segment.set_transform",
						params: { segment_id: shape.segmentId, props: { x, y } },
					},
					{ actor: "human" },
				);
				expect(moved.ok).toBe(true);
				const owner = moved.doc.tracks
					.flatMap((t) => t.segments)
					.find((s) => s.id === shape.segmentId);
				if (!owner) throw new Error("no shape");
				const edit = addTextWatermark(moved.doc, owner);
				if (!edit) throw new Error("missing watermark");
				const result = runner.apply(moved.doc, edit.commands, {
					actor: "human",
				});
				expect(result.ok).toBe(true);
				const added = result.doc.tracks
					.flatMap((t) => t.segments)
					.find((s) => s.id === edit.segmentId);
				expect(added).toMatchObject({
					at_us: owner.at_us,
					duration_us: owner.duration_us,
					props: { watermark_owner_id: owner.id, x, y },
				});
			}
});

// ba1923693: moving a selection by the same fraction of the canvas gives the same stored transform
// regardless of resolution. An axis-locked drag changes only the axis with the larger pixel displacement.
test("canvas drag deltas are resolution-independent and respect the selected drag axis", () => {
	const start = { x: 0, y: 0, scale_x: 1, scale_y: 1, rotation: 0 };
	for (const [width, height] of [
		[320, 180],
		[1080, 1920],
		[4096, 2160],
	] as const) {
		for (const fx of [-0.75, -0.25, 0, 0.125, 0.5])
			for (const fy of [-0.5, -0.25, 0, 0.125, 0.75]) {
				const dx = width * fx,
					dy = height * fy;
				const free = moveBy(start, dx, dy, { width, height });
				expect(free.x).toBe(Math.max(-1, Math.min(1, fx * 2)));
				expect(free.y).toBe(Math.max(-1, Math.min(1, fy * 2)));
				const locked = moveBy(start, ...dragBy(dx, dy, true), {
					width,
					height,
				});
				expect(locked).toEqual(
					Math.abs(dx) >= Math.abs(dy)
						? { x: free.x, y: 0 }
						: { x: 0, y: free.y },
				);
			}
	}
});

// 4c8b39eb8: new text has a readable default size on the canvas; an expressly chosen size always wins.
test("new text across canvas sizes and explicit looks uses 96 px by default and preserves the selected size", () => {
	for (const [width, height] of [
		[320, 180],
		[1080, 1920],
		[3840, 2160],
	] as const)
		for (const fontSize of [undefined, 18, 72, 150]) {
			const blank = createDocument({
				name: "title",
				canvas: { width, height, fps: { num: 30, den: 1 } },
			});
			const edit = addText(
				blank,
				0,
				fontSize ? { look: { font_size: fontSize } } : {},
			);
			const added = runner.apply(blank, edit.commands, { actor: "human" });
			expect(added.ok).toBe(true);
			const asset = added.doc.assets.find((a) => a.kind === "text");
			expect(asset?.props.font_size).toBe(fontSize ?? 96);
		}
});

// 2877dea34: the inspector treats a locked pair of scale keyframes as one toggle at the playhead.
test("the scale diamond adds both axes together and removes only the axes already keyed at that frame", () => {
	const fields = ["scale_x", "scale_y"];
	for (const at of [100000, 500000, 1300000])
		for (let mask = 0; mask < 4; mask++) {
			let doc = threeLayers();
			const id = "seg_middle";
			for (const [i, prop] of fields.entries())
				if (mask & (1 << i)) {
					const made = runner.apply(
						doc,
						{
							type: "keyframe.set",
							params: { segment_id: id, prop, at_us: at, value: 1.5 },
						},
						{ actor: "human" },
					);
					expect(made.ok).toBe(true);
					doc = made.doc;
				}
			const segment = doc.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.id === id);
			if (!segment) throw Error("missing middle clip");
			const edited = runner.apply(
				doc,
				toggleKeyframes(doc, segment, fields, at, () => 1),
				{ actor: "human" },
			);
			expect(edited.ok).toBe(true);
			const result = edited.doc.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.id === id);
			for (const f of fields)
				expect(
					result?.keyframes?.[f]?.some((k) => k.at_us === at) ?? false,
					`frame ${at}, mask ${mask}`,
				).toBe(mask === 0);
		}
});
