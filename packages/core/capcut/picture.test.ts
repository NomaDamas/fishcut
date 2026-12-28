// Render bundle 1 (goal capcut-render row 9): CapCut's placement rules, checked through the real planner. Each case
// states what CapCut shows (docs/capcut/field-map.md "그림 조각의 배치") and asks the planner where the picture lands.
import { describe, expect, test } from "bun:test";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import type { DrawOp, Matrix, Rect } from "../planner/plan.ts";
import { Planner } from "../planner/planner.ts";
import { kinds, SHA } from "../test/fixtures/sample-document.ts";
import { layersOf } from "./layers.ts";
import {
	backdropOf,
	cropEdgesOf,
	fillEntry,
	pictureClip,
	pictureProps,
} from "./picture.ts";

type Case = {
	W: number;
	H: number;
	w: number;
	h: number;
	sx: number;
	sy: number;
	tx: number;
	ty: number;
	rotation: number;
	hflip: boolean;
	vflip: boolean;
	alpha: number;
	crop: { left: number; top: number; right: number; bottom: number };
};

const clipOf = (c: Case) => ({
	scale: { x: c.sx, y: c.sy },
	rotation: c.rotation,
	transform: { x: c.tx, y: c.ty },
	flip: { vertical: c.vflip, horizontal: c.hflip },
	alpha: c.alpha,
});
const cropOf = (c: Case) => ({
	upper_left_x: c.crop.left,
	upper_left_y: c.crop.top,
	upper_right_x: 1 - c.crop.right,
	upper_right_y: c.crop.top,
	lower_left_x: c.crop.left,
	lower_left_y: 1 - c.crop.bottom,
	lower_right_x: 1 - c.crop.right,
	lower_right_y: 1 - c.crop.bottom,
});

/** A one-picture document with the props the import makes from the case. */
function docOf(c: Case): VideoDocument {
	const r = pictureProps({
		clip: clipOf(c),
		crop: cropOf(c),
		fill: undefined,
		width: c.w,
		height: c.h,
		canvasWidth: c.W,
		canvasHeight: c.H,
	});
	if ("refused" in r) throw new Error(r.refused);
	const a = createAsset(kinds, {
		id: "p",
		kind: "image",
		source: { root: "project", path: "p.png", sha256: SHA },
		props: { width: c.w, height: c.h },
	});
	const s = createSegment(kinds, {
		id: "s",
		kind: "image",
		asset_id: "p",
		at_us: 0,
		duration_us: 1_000_000,
		props: r.props as { [k: string]: Json },
	});
	const doc = {
		...createDocument({
			name: "case",
			id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
			canvas: { width: c.W, height: c.H, fps: { num: 30, den: 1 } },
		}),
		assets: [a],
		tracks: [createTrack({ id: "t", type: "visual", layer: 0, segments: [s] })],
	};
	expect(validateDocument(doc, kinds)).toEqual([]);
	return doc;
}

const apply = (
	m: Matrix | undefined,
	x: number,
	y: number,
): [number, number] =>
	m ? [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] : [x, y];

/** Where the planner puts the visible part: centre on screen, size before rotation, and the matrix. */
function drawn(c: Case) {
	const op = new Planner(docOf(c)).frame(0).ops[0] as DrawOp & {
		dst: Rect;
		clip?: Rect;
		matrix?: Matrix;
		opacity: number;
	};
	const part = op.clip ?? op.dst;
	const [cx, cy] = apply(op.matrix, part.x + part.w / 2, part.y + part.h / 2);
	return { cx, cy, w: part.w, h: part.h, op };
}

/** What CapCut shows (research bundle1 2-5): the cropped part fitted inside the canvas, times clip.scale, centred on the transform (half sizes, y up). */
function capcut(c: Case) {
	const cw = c.w * (1 - c.crop.left - c.crop.right);
	const ch = c.h * (1 - c.crop.top - c.crop.bottom);
	const fit = Math.min(c.W / cw, c.H / ch);
	return {
		cx: c.W / 2 + (c.tx * c.W) / 2,
		cy: c.H / 2 - (c.ty * c.H) / 2,
		w: cw * fit * c.sx,
		h: ch * fit * c.sy,
	};
}

const base: Case = {
	W: 1080,
	H: 1920,
	w: 1920,
	h: 1080,
	sx: 1,
	sy: 1,
	tx: 0,
	ty: 0,
	rotation: 0,
	hflip: false,
	vflip: false,
	alpha: 1,
	crop: { left: 0, top: 0, right: 0, bottom: 0 },
};

function near(a: number, b: number, tol = 1e-6) {
	expect(Math.abs(a - b)).toBeLessThan(tol);
}

describe("picture placement (render bundle 1)", () => {
	test("contain fit times clip.scale; transform in half canvas sizes with y up", () => {
		// a landscape picture in a portrait canvas: 1080 wide, centred
		let d = drawn(base);
		expect([d.cx, d.cy, d.w, d.h]).toEqual([540, 960, 1080, 607.5]);
		// a 2x2 grid (a real draft lays four clips out this way): scale 0.5 at (-0.5, 0.5) is the top-left quarter's centre
		d = drawn({
			...base,
			w: 1080,
			h: 1920,
			sx: 0.5,
			sy: 0.5,
			tx: -0.5,
			ty: 0.5,
		});
		expect([d.cx, d.cy, d.w, d.h]).toEqual([270, 480, 540, 960]);
		// y up: a positive transform y sits above the centre
		d = drawn({ ...base, ty: -0.73 });
		near(d.cy, 960 + 0.73 * 960);
	});

	test("rotation is clockwise about the picture centre; opacity is clip.alpha", () => {
		const d = drawn({ ...base, rotation: 90, alpha: 0.4, tx: 0.2 });
		expect(d.op.opacity).toBe(0.4);
		near(d.cx, 540 + 0.2 * 540);
		// the picture's right end (local +x) turns to point down on screen
		const [, yRight] = apply(d.op.matrix, d.op.dst.x + d.op.dst.w, d.cy);
		expect(yRight).toBeGreaterThan(d.cy);
	});

	test("flips: horizontal mirrors; vertical is a mirror turned 180 degrees; both is a half turn", () => {
		const h = pictureProps({
			clip: clipOf({ ...base, hflip: true }),
			crop: undefined,
			fill: undefined,
			width: 1920,
			height: 1080,
			canvasWidth: 1080,
			canvasHeight: 1920,
		});
		const v = pictureProps({
			clip: clipOf({ ...base, vflip: true, rotation: 10 }),
			crop: undefined,
			fill: undefined,
			width: 1920,
			height: 1080,
			canvasWidth: 1080,
			canvasHeight: 1920,
		});
		const hv = pictureProps({
			clip: clipOf({ ...base, hflip: true, vflip: true }),
			crop: undefined,
			fill: undefined,
			width: 1920,
			height: 1080,
			canvasWidth: 1080,
			canvasHeight: 1920,
		});
		expect("props" in h && h.props).toMatchObject({
			flip_x: true,
			rotation: 0,
		});
		expect("props" in v && v.props).toMatchObject({
			flip_x: true,
			rotation: 190,
		});
		expect("props" in hv && hv.props.flip_x).toBeUndefined();
		expect("props" in hv && hv.props.rotation).toBe(180);
		// a vertical flip maps the picture's top edge to the bottom (mirror about the horizontal axis)
		const d = drawn({ ...base, vflip: true });
		const [, yTop] = apply(d.op.matrix, d.cx, d.op.dst.y);
		near(yTop, d.op.dst.y + d.op.dst.h);
		const [xLeft] = apply(d.op.matrix, d.op.dst.x, d.cy);
		near(xLeft, d.op.dst.x);
	});

	test("a crop is fitted again as the picture; position, size and centre match CapCut for random cases", () => {
		let seed = 7;
		const rnd = () => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed / 2147483648;
		};
		for (let i = 0; i < 300; i++) {
			const c: Case = {
				W: rnd() < 0.5 ? 1080 : 1920,
				H: rnd() < 0.5 ? 1920 : 1080,
				w: 200 + Math.floor(rnd() * 3800),
				h: 200 + Math.floor(rnd() * 3800),
				sx: 0.2 + rnd() * 3,
				sy: 0,
				tx: rnd() * 2 - 1,
				ty: rnd() * 2 - 1,
				rotation: rnd() < 0.3 ? 0 : rnd() * 720 - 360,
				hflip: rnd() < 0.3,
				vflip: rnd() < 0.2,
				alpha: 1,
				crop: {
					left: rnd() * 0.4,
					top: rnd() * 0.4,
					right: rnd() * 0.4,
					bottom: rnd() * 0.4,
				},
			};
			c.sy = rnd() < 0.7 ? c.sx : 0.2 + rnd() * 3;
			const want = capcut(c);
			const got = drawn(c);
			near(got.cx, want.cx, 1e-6);
			near(got.cy, want.cy, 1e-6);
			near(got.w, want.w, 1e-6);
			near(got.h, want.h, 1e-6);
		}
	});

	test("the writer's inverse gives the same clip and crop back", () => {
		const c: Case = {
			...base,
			sx: 1.7,
			sy: 1.3,
			tx: 0.3,
			ty: -0.4,
			rotation: 33,
			vflip: true,
			crop: { left: 0.1, top: 0.2, right: 0.05, bottom: 0 },
		};
		const dims = {
			width: c.w,
			height: c.h,
			canvasWidth: c.W,
			canvasHeight: c.H,
		};
		const r = pictureProps({
			clip: clipOf(c),
			crop: cropOf(c),
			fill: undefined,
			...dims,
		});
		if ("refused" in r) throw new Error(r.refused);
		const w = pictureClip(r.props, { clip: clipOf(c), crop: cropOf(c) }, dims);
		// same numbers up to rounding keep the base values exactly
		expect(w.clip).toEqual(clipOf(c) as unknown as typeof w.clip);
		expect(w.crop).toBeUndefined();
		// an edit: move right by a quarter canvas
		const moved = pictureClip(
			{ ...r.props, x: (r.props.x as number) + 0.5 },
			{ clip: clipOf(c), crop: cropOf(c) },
			dims,
		);
		const t = moved.clip.transform as { x: number; y: number };
		near(t.x, 0.8);
		expect(t.y).toBe(-0.4);
	});

	test("crops the core cannot draw are refused (the 조각 stays kind capcut)", () => {
		expect(
			cropEdgesOf({
				...cropOf({
					...base,
					crop: { left: 0.6, top: 0, right: 0.4, bottom: 0 },
				}),
			}),
		).toMatch(/5%/);
		expect(cropEdgesOf({ ...cropOf(base), upper_right_y: 0.1 })).toMatch(
			/upright/,
		);
		expect(cropEdgesOf(undefined)).toEqual({
			left: 0,
			top: 0,
			right: 0,
			bottom: 0,
		});
	});

	test("background fill: colour, blur strength, black and image", () => {
		expect(
			backdropOf({ type: "canvas_color", color: "", blur: 0 }).props,
		).toEqual({});
		expect(
			backdropOf({ type: "canvas_color", color: "#000000FF" }).props,
		).toEqual({});
		expect(
			backdropOf({ type: "canvas_color", color: "#ff0000ff" }).props,
		).toEqual({ backdrop: "color", backdrop_color: "#FF0000" });
		expect(
			backdropOf({ type: "canvas_blur", color: "", blur: 0.375 }).props,
		).toEqual({ backdrop: "blur", backdrop_blur: 0.375 });
		expect(
			backdropOf({ type: "canvas_image", image: "x.png" }).notes[0],
		).toMatch(/not drawn/);
		const blur = { id: "F", type: "canvas_blur", color: "", blur: 1 };
		expect(fillEntry({ backdrop: "blur", backdrop_blur: 1 }, blur)).toEqual(
			blur,
		);
		expect(fillEntry({}, blur)).toEqual({
			...blur,
			type: "canvas_color",
			blur: 0,
		});
		expect(
			fillEntry({ backdrop: "color", backdrop_color: "#00ff00" }, blur),
		).toEqual({ ...blur, type: "canvas_color", color: "#00FF00FF" });
		expect(fillEntry({ backdrop: "image", backdrop_asset: "a" }, blur)).toMatch(
			/image/,
		);
	});
});

describe("draw order from render_index", () => {
	const seg = (start: number, end: number, renderIndex: number) => ({
		start,
		end,
		renderIndex,
	});
	test("the track list when nothing overlaps; render_index where 조각 overlap", () => {
		expect(
			layersOf([
				{ visual: true, segments: [seg(0, 10, 0)] },
				{ visual: false, segments: [seg(0, 10, 0)] },
				{ visual: true, segments: [seg(20, 30, 0)] },
			]),
		).toEqual({ layers: [0, undefined, 1], conflicts: 0 });
		// a text track listed before a video track but drawn over it (render_index 14000 > 1)
		expect(
			layersOf([
				{ visual: true, segments: [seg(0, 10, 0)] },
				{ visual: true, segments: [seg(0, 10, 14000)] },
				{ visual: true, segments: [seg(0, 10, 1)] },
			]).layers,
		).toEqual([0, 2, 1]);
	});

	test("orders no single track order can keep are counted", () => {
		const r = layersOf([
			{ visual: true, segments: [seg(0, 10, 1), seg(20, 30, 4)] },
			{ visual: true, segments: [seg(0, 10, 2), seg(20, 30, 3)] },
		]);
		expect(r.conflicts).toBe(1);
		expect(r.layers).toEqual([0, 1]);
	});
});
