// An adjustment layer (CapCut's filter track, feature `adjustment-layer`) in the one compositor: the frame drawn so far
// goes through the op's colour lookup, `opacity` mixes the result with the frame as it was. The canvas here is a small
// pixel buffer that implements just what the layer needs, so the numbers are the compositor's own (no browser).
import { describe, expect, test } from "bun:test";
import {
	drawPlan,
	lutPaths,
	parseCube,
	type ScratchCanvas,
} from "../../compositor/index.ts";
import type { AdjustLayerOp, FillOp, FramePlan } from "../../planner/plan.ts";

const W = 4;
const H = 2;

/** A W x H RGBA buffer with the few Canvas2D calls drawPlan makes for a fill and an adjustment layer. */
function fakeCanvas() {
	const data = new Uint8ClampedArray(W * H * 4);
	const self = {
		data,
		globalAlpha: 1,
		globalCompositeOperation: "source-over",
		filter: "none",
		fillStyle: "#000000" as unknown,
		strokeStyle: "",
		lineWidth: 1,
		lineJoin: "",
		font: "",
		textBaseline: "",
		shadowColor: "",
		shadowBlur: 0,
		shadowOffsetX: 0,
		shadowOffsetY: 0,
		save() {},
		restore() {},
		transform() {},
		setTransform() {},
		clearRect() {
			data.fill(0);
		},
		fillText() {},
		strokeText() {},
		fillRect(x: number, y: number, w: number, h: number) {
			const hex = String(self.fillStyle).replace("#", "");
			const rgb = [0, 2, 4].map((i) =>
				Number.parseInt(hex.slice(i, i + 2), 16),
			);
			for (let yy = y; yy < y + h; yy++)
				for (let xx = x; xx < x + w; xx++)
					rgb.forEach((v, c) => {
						data[(yy * W + xx) * 4 + c] = v;
						data[(yy * W + xx) * 4 + 3] = 255;
					});
		},
		getImageData() {
			return { data: Uint8ClampedArray.from(data), width: W, height: H };
		},
		putImageData(px: { data: Uint8ClampedArray }) {
			data.set(px.data);
		},
		drawImage(image: { data: Uint8ClampedArray }) {
			const a = self.globalAlpha;
			for (let i = 0; i < data.length; i += 4)
				for (let c = 0; c < 3; c++) {
					const was = data[i + c] as number;
					const src = image.data[i + c] as number;
					data[i + c] =
						self.globalCompositeOperation === "copy"
							? src
							: Math.round(src * a + was * (1 - a));
				}
		},
	};
	return self;
}

const base = { layer: 0, segment_id: "s", opacity: 1 } as const;
const red: FillOp = {
	...base,
	kind: "fill",
	dst: { x: 0, y: 0, w: W, h: H },
	color: "#C86432",
};
const planOf = (ops: FramePlan["ops"]): FramePlan => ({
	width: W,
	height: H,
	frame: 0,
	time_us: 0,
	fps: { num: 30, den: 1 },
	background: "#000000",
	ops,
});
// a 2-point table is the straight line between its corners: this one inverts every channel
const invert = parseCube(
	[
		"LUT_3D_SIZE 2",
		...[0, 1].flatMap((b) =>
			[0, 1].flatMap((g) => [0, 1].map((r) => `${1 - r} ${1 - g} ${1 - b}`)),
		),
	].join("\n"),
);
const layer = (opacity: number): AdjustLayerOp => ({
	...base,
	kind: "adjust-layer",
	opacity,
	adjust: { lut: { path: "Cache/effect/1/x", intensity: 1 } },
});
function draw(ops: FramePlan["ops"]) {
	const ctx = fakeCanvas();
	const scratch = fakeCanvas();
	drawPlan(
		ctx as never,
		planOf(ops),
		() => {
			throw new Error("no pictures in this plan");
		},
		{
			scratch: () =>
				({ ctx: scratch, image: scratch }) as unknown as ScratchCanvas<unknown>,
			luts: (path) => (path === "Cache/effect/1/x" ? invert : undefined),
		},
	);
	return [...ctx.data.slice(0, 3)];
}

describe("adjustment layer [feature: adjustment-layer]", () => {
	test("it puts the colour lookup over everything drawn under it, and over nothing drawn after it", () => {
		expect(draw([red])).toEqual([200, 100, 50]);
		const [r, g, b] = draw([red, layer(1)]);
		expect(Math.abs((r as number) - 55)).toBeLessThanOrEqual(1);
		expect(Math.abs((g as number) - 155)).toBeLessThanOrEqual(1);
		expect(Math.abs((b as number) - 205)).toBeLessThanOrEqual(1);
		// a fill drawn after the layer is untouched
		const above: FillOp = { ...red, color: "#000000" };
		expect(draw([red, layer(1), above]).slice(0, 3)).toEqual([0, 0, 0]);
	});

	test("opacity mixes the result with the frame as it was", () => {
		const [r] = draw([red, layer(0.5)]);
		// halfway between 200 (before) and 55 (after the lookup)
		expect(Math.abs((r as number) - 127.5)).toBeLessThanOrEqual(2);
		expect(draw([red, layer(0)])).toEqual([200, 100, 50]);
	});

	test("the lookup path of the layer is one the host has to read", () => {
		expect(lutPaths(planOf([red, layer(1)]))).toEqual(["Cache/effect/1/x"]);
	});

	test("a frame canvas that cannot read its pixels is refused with a reason", () => {
		const ctx = fakeCanvas() as unknown as { getImageData?: unknown };
		ctx.getImageData = undefined;
		expect(() =>
			drawPlan(
				ctx as never,
				planOf([layer(1)]),
				() => {
					throw new Error("none");
				},
				{
					scratch: () => ({ ctx: fakeCanvas(), image: fakeCanvas() }) as never,
				},
			),
		).toThrow("getImageData");
	});
});
