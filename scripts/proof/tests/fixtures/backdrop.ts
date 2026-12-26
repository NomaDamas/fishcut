import { drawPlan } from "../../../../packages/core/compositor/index.ts";
import { createDocument } from "../../../../packages/core/document/index.ts";
import { Planner } from "../../../../packages/core/planner/index.ts";

function sampleBackdrop(width: number, height: number) {
	const portrait = height > width;
	const source = new OffscreenCanvas(
		portrait ? Math.round(height * 0.75) : width,
		portrait ? height : Math.round(width * 0.75),
	);
	const src = source.getContext("2d")!;
	const output = new OffscreenCanvas(width, height);
	const ctx = output.getContext("2d", { willReadFrequently: true })!;
	const base = createDocument({
		name: "Backdrop pixel test",
		id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
	});
	const doc = {
		...base,
		canvas: { ...base.canvas, width, height },
		assets: [{ id: "photo", kind: "image", props: { width: source.width, height: source.height } }],
	};
	function plan(level: number) {
		return new Planner({
			...doc,
			tracks: [{
				id: "track",
				type: "visual",
				layer: 0,
				segments: [{
					id: "segment",
					kind: "image",
					asset_id: "photo",
					at_us: 0,
					duration_us: 1_000_000,
					props: { backdrop: "blur", backdrop_blur: level },
				}],
			}],
		}, { background: "transparent" }).frame(0);
	}
	function stripes(period: number) {
		const tile = new OffscreenCanvas(portrait ? period : 1, portrait ? 1 : period);
		const stripe = tile.getContext("2d")!;
		const pixels = stripe.createImageData(tile.width, tile.height);
		for (let x = 0; x < period; x++) {
			const grey = 128 + Math.round(110 * Math.sin(2 * Math.PI * x / period));
			pixels.data.set([grey, grey, grey, 255], x * 4);
		}
		stripe.putImageData(pixels, 0, 0);
		src.fillStyle = src.createPattern(tile, "repeat")!;
		src.fillRect(0, 0, source.width, source.height);
	}
	// Exposed side, covering positions across tile boundaries, away from the frame edge.
	function sample() {
		const short = Math.min(width, height);
		const inset = Math.floor(short / 20);
		const values = portrait
			? ctx.getImageData(inset, inset, width - 2 * inset, 1)
			: ctx.getImageData(inset, inset, 1, height - 2 * inset);
		return Array.from(values.data).filter((_, i) => i % 4 === 0);
	}
	function rms(values: number[]) {
		const mean = values.reduce((a, b) => a + b, 0) / values.length;
		return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length);
	}
	function compare(level: number) {
		const real = plan(level);
		drawPlan(ctx, real, () => source);
		const actual = sample();
		// Independent full-resolution CSS blur in this interior region. It has
		// the same visible result here because stripes are constant transverse to the sample.
		ctx.clearRect(0, 0, width, height);
		const { blur, dst } = real.ops[0]!;
		ctx.filter = `blur(${blur}px)`;
		ctx.drawImage(source, dst.x, dst.y, dst.w, dst.h);
		ctx.filter = "none";
		const reference = sample();
		const at = Math.ceil(blur * 4);
		const inside = actual.slice(at, -at);
		return Math.sqrt(inside.reduce((s, v, i) => s + (v - reference[i + at]!) ** 2, 0) / inside.length);
	}
	stripes(6);
	drawPlan(ctx, plan(0), () => source);
	const zero = rms(sample());
	drawPlan(ctx, plan(0.1 / (0.05 * Math.min(width, height))), () => source);
	const nearZero = rms(sample());
	stripes(8);
	const minimumDifference = compare(0.0625);
	stripes(6);
	const strongDifference = compare(0.75);

	src.clearRect(0, 0, source.width, source.height);
	src.fillStyle = "rgba(16,120,206,0.5)";
	src.fillRect(0, 0, source.width, source.height);
	const scratch = new OffscreenCanvas(1, 1);
	let legacyScratchCalls = 0;
	drawPlan(ctx, plan(0.0625), () => source, {
		scratch(w, h) {
			legacyScratchCalls++;
			scratch.width = w;
			scratch.height = h;
			return { image: scratch, ctx: scratch.getContext("2d")! };
		},
	});
	const pixel = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data);
	const alpha = pixel(0, 0);
	let largestTile = 0;
	drawPlan(ctx, plan(0.0625), () => source, {
		shiftX: 11,
		backdropScratch(w, h) {
			largestTile = Math.max(largestTile, w * h);
			const canvas = new OffscreenCanvas(w, h);
			return { image: canvas, ctx: canvas.getContext("2d")! };
		},
	});
	return {
		zero, nearZero, minimumDifference, strongDifference, alpha, largestTile,
		offsetOutside: pixel(0, 0), offsetInside: pixel(11, 0), legacyScratchCalls,
	};
}

Object.assign(globalThis, { sampleBackdrop });
