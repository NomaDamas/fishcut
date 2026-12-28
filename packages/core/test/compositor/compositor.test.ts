import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	type Canvas2DLike,
	demuxMp4,
	drawPlan,
	keyframeAtOrBefore,
	sourceFrames,
} from "../../compositor/index.ts";
import { type FramePlan, layoutBlock, Planner } from "../../planner/index.ts";
import { FOUR_SPLIT, fourSplitDocument } from "../fixtures/four-split.ts";

const FIXTURES = join(
	import.meta.dir,
	"../../../../scripts/proof/bench/compositor/fixtures",
);

// Every glyph 64 px wide: enough to check what the compositor does with planned text.
const planner = new Planner(fourSplitDocument(), {
	text: (r) =>
		layoutBlock(r, (t) => 64 * Array.from(t).length, {
			ascent: 61,
			descent: 15,
		}),
});

function recorder() {
	const calls: string[] = [];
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
		save: () => calls.push("save"),
		restore: () => calls.push("restore"),
		transform: (a, b, c, d, e, f) =>
			calls.push(
				`transform ${[a, b, c, d, e, f].map((v) => v.toFixed(3)).join(",")}`,
			),
		fillRect: (x, y, w, h) =>
			calls.push(
				`fill ${ctx.fillStyle} ${x},${y},${w},${h} a=${ctx.globalAlpha}`,
			),
		fillText: (t, x, y) =>
			calls.push(`text ${t} ${x},${y} a=${ctx.globalAlpha}${shadowed()}`),
		strokeText: (t, x, y) =>
			calls.push(
				`stroke ${t} ${x},${y} w=${ctx.lineWidth} ${ctx.strokeStyle}${shadowed()}`,
			),
		drawImage: (img, x, y, w, h) =>
			calls.push(
				`image ${img} ${x},${y},${w},${h} a=${ctx.globalAlpha}${ctx.globalCompositeOperation === "source-over" ? "" : ` blend=${ctx.globalCompositeOperation}`}${ctx.filter === "none" ? "" : ` filter=${ctx.filter}`}`,
			),
		beginPath: () => calls.push("path"),
		roundRect: (x, y, w, h, r) =>
			calls.push(`round ${x},${y},${w},${h} r=${r}`),
		fill: () => calls.push(`fillpath ${ctx.fillStyle} a=${ctx.globalAlpha}`),
	};
	// a pass drawn with a shadow says so; one without says nothing (the older records read as before)
	const shadowed = () =>
		ctx.shadowColor === "transparent"
			? ""
			: ` shadow=${ctx.shadowColor}/${ctx.shadowBlur}/${ctx.shadowOffsetX},${ctx.shadowOffsetY}`;
	return { ctx, calls };
}

/** A 1-op picture plan of 4 x 1 px for the 조정 and 혼합 모드 tests. */
function pictureOp(extra: Partial<FramePlan["ops"][number]>): FramePlan {
	return {
		width: 4,
		height: 1,
		frame: 0,
		time_us: 0,
		fps: { num: 30, den: 1 },
		background: "#000",
		ops: [
			{
				kind: "image",
				layer: 0,
				segment_id: "s",
				source: "pic",
				dst: { x: 0, y: 0, w: 4, h: 1 },
				alpha: false,
				opacity: 0.5,
				...extra,
			} as FramePlan["ops"][number],
		],
	};
}

describe("drawPlan executes a planner plan", () => {
	test("the four-split plan: clips bottom-up, looping sources wrap, overlay with alpha, then the caption", () => {
		const plan = planner.frame(45);
		expect(sourceFrames(plan)).toEqual([
			["clip-a", 45],
			["clip-b", 52],
			["clip-c", 59],
			["clip-d", 6],
			["overlay", 45],
		]);
		const { ctx, calls } = recorder();
		drawPlan(ctx, plan, (s, f) => `${s}#${f}`);
		expect(calls.slice(0, 7)).toEqual([
			"save",
			"fill #000000 0,0,1080,1920 a=1",
			"image clip-a#45 0,0,540,960 a=1",
			"image clip-b#52 540,0,540,960 a=1",
			"image clip-c#59 0,960,540,960 a=1",
			"image clip-d#6 540,960,540,960 a=1",
			"image overlay#45 270,690,540,540 a=1",
		]);
		const texts = calls.filter((c) => c.startsWith("text "));
		expect(texts.length).toBe(
			Array.from(FOUR_SPLIT.caption.replaceAll(" ", "")).length,
		);
		expect(calls[calls.length - 1]).toBe("restore");
	});

	test("matrix ops are wrapped in save/transform/restore; stroke is drawn under the fill", () => {
		const plan: FramePlan = {
			width: 100,
			height: 100,
			frame: 0,
			time_us: 0,
			fps: { num: 30, den: 1 },
			background: "#000",
			ops: [
				{
					kind: "text",
					layer: 0,
					segment_id: "s",
					font: "700 10px Pretendard",
					color: "#fff",
					stroke: { color: "#000", width: 3 },
					glyphs: [{ text: "가", x: 1, y: 2, opacity: 0.5 }],
					opacity: 0.8,
					matrix: [0, 1, -1, 0, 100, 0],
				},
			],
		};
		const { ctx, calls } = recorder();
		drawPlan(ctx, plan, () => "");
		expect(calls).toEqual([
			"save",
			"fill #000 0,0,100,100 a=1",
			"save",
			"transform 0.000,1.000,-1.000,0.000,100.000,0.000",
			"stroke 가 1,2 w=3 #000",
			"text 가 1,2 a=0.4",
			"restore",
			"restore",
		]);
	});

	test("glow under the text, the shadow on the outline pass only, a rounded box as a path", () => {
		const plan: FramePlan = {
			width: 100,
			height: 100,
			frame: 0,
			time_us: 0,
			fps: { num: 30, den: 1 },
			background: "#000",
			ops: [
				{
					kind: "fill",
					layer: 0,
					segment_id: "s",
					dst: { x: 0, y: 0, w: 40, h: 10 },
					color: "#222",
					radius: 8,
					opacity: 1,
				},
				{
					kind: "text",
					layer: 0,
					segment_id: "s",
					font: "700 10px Pretendard",
					color: "#fff",
					stroke: { color: "#000", width: 3 },
					shadow: { color: "#00000080", blur: 4, dx: 2, dy: 3 },
					glow: { color: "#ff0", blur: 6 },
					glyphs: [{ text: "가", x: 1, y: 2, opacity: 1 }],
					opacity: 1,
				},
				{
					kind: "text",
					layer: 0,
					segment_id: "t",
					font: "700 10px Pretendard",
					color: "#fff",
					shadow: { color: "#000", blur: 1, dx: 1, dy: 1 },
					glyphs: [{ text: "나", x: 5, y: 6, opacity: 1 }],
					opacity: 1,
				},
			],
		};
		const { ctx, calls } = recorder();
		drawPlan(ctx, plan, () => "");
		expect(calls).toEqual([
			"save",
			"fill #000 0,0,100,100 a=1",
			"path",
			// the radius is capped at half the box's short side
			"round 0,0,40,10 r=5",
			"fillpath #222 a=1",
			"stroke 가 1,2 w=3 #ff0 shadow=#ff0/6/0,0",
			"stroke 가 1,2 w=3 #000 shadow=#00000080/4/2,3",
			"text 가 1,2 a=1",
			"text 나 5,6 a=1 shadow=#000/1/1,1",
			"restore",
		]);
		expect(ctx.shadowColor).toBe("transparent");
	});

	test("the broken controls: shiftX moves everything, ignoreAlpha puts black under alpha clips", () => {
		const { ctx, calls } = recorder();
		drawPlan(ctx, planner.frame(30), (s) => s, {
			shiftX: 2,
			ignoreAlpha: true,
		});
		expect(calls).toContain("image clip-a 2,0,540,960 a=1");
		const black = calls.indexOf("fill #000000 272,690,540,540 a=1");
		expect(black).toBeGreaterThan(0);
		expect(calls[black + 1]).toBe("image overlay 272,690,540,540 a=1");
	});
});

describe("조정 and 혼합 모드 in the compositor", () => {
	test("a blend mode and the filter adjustments wrap the op in save/restore", () => {
		const { ctx, calls } = recorder();
		drawPlan(
			ctx,
			pictureOp({
				blend: "screen",
				adjust: {
					brightness: 0.25,
					exposure: 1,
					contrast: -0.5,
					saturation: 0.5,
				},
			}),
			(s) => s,
		);
		expect(calls).toEqual([
			"save",
			"fill #000 0,0,4,1 a=1",
			"save",
			"image pic 0,0,4,1 a=0.5 blend=screen filter=brightness(2.5) contrast(0.5) saturate(1.5)",
			"restore",
			"restore",
		]);
	});

	test("temperature, tint, highlights and shadows go through the scratch canvas, then blend and opacity", () => {
		const { ctx, calls } = recorder();
		// The scratch holds 4 grey pixels; the op draws there at full opacity, the pixels are adjusted in place.
		const pixels = new Uint8ClampedArray([
			100, 100, 100, 255, 100, 100, 100, 255, 0, 0, 0, 0, 100, 100, 100, 255,
		]);
		const scratchCalls: string[] = [];
		const scratch = recorder();
		const sctx = Object.assign(scratch.ctx, {
			setTransform: () => scratchCalls.push("setTransform"),
			clearRect: () => scratchCalls.push("clear"),
			getImageData: (x: number, y: number, w: number, h: number) => {
				scratchCalls.push(`get ${x},${y},${w},${h}`);
				return { data: pixels, width: w, height: h };
			},
			putImageData: () => scratchCalls.push("put"),
		});
		drawPlan(
			ctx,
			pictureOp({ blend: "multiply", adjust: { temperature: 1, tint: -1 } }),
			(s) => s,
			{ scratch: () => ({ ctx: sctx, image: "scratch" }) },
		);
		expect(scratch.calls).toContain("image pic 0,0,4,1 a=1");
		expect(scratchCalls).toEqual([
			"setTransform",
			"clear",
			"get 0,0,4,1",
			"put",
		]);
		// warm: red x1.2, blue x0.8; tint -1 (green): green x1.2; transparent pixels stay
		expect([...pixels.slice(0, 4)]).toEqual([120, 120, 80, 255]);
		expect([...pixels.slice(8, 12)]).toEqual([0, 0, 0, 0]);
		expect(calls).toContain("image scratch 0,0,4,1 a=0.5 blend=multiply");
	});

	test("shadows lift dark pixels more than bright ones; highlights the other way", async () => {
		const { adjustPixels } = await import("../../compositor/index.ts");
		const px = {
			data: new Uint8ClampedArray([20, 20, 20, 255, 230, 230, 230, 255]),
			width: 2,
			height: 1,
		};
		adjustPixels(px, { shadows: 0.5 });
		const darkLift = (px.data[0] as number) - 20;
		const brightLift = (px.data[4] as number) - 230;
		expect(darkLift).toBeGreaterThan(40);
		expect(brightLift).toBeLessThan(2);
		const hp = {
			data: new Uint8ClampedArray([20, 20, 20, 255, 200, 200, 200, 255]),
			width: 2,
			height: 1,
		};
		adjustPixels(hp, { highlights: -0.5 });
		expect(20 - (hp.data[0] as number)).toBeLessThan(1);
		expect(200 - (hp.data[4] as number)).toBeGreaterThan(30);
	});

	test("without a scratch canvas a pixel adjustment fails loudly instead of drawing it unadjusted", () => {
		const { ctx } = recorder();
		const had = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
		if (had) return; // a runtime with OffscreenCanvas makes its own scratch
		expect(() =>
			drawPlan(ctx, pictureOp({ adjust: { shadows: 0.3 } }), (s) => s),
		).toThrow(/no scratch canvas/);
	});
});

describe("mp4 demuxer", () => {
	test("reads the bench fixture: codec string, avcC, size, 60 samples, a keyframe every 15", async () => {
		const data = await Bun.file(join(FIXTURES, "clip-a.mp4")).bytes();
		const t = demuxMp4(data);
		expect(t.codec).toMatch(/^avc1\.[0-9a-f]{6}$/);
		expect(t.description[0]).toBe(1); // AVCDecoderConfigurationRecord version
		expect([t.width, t.height]).toEqual([540, 960]);
		expect(t.samples).toHaveLength(60);
		expect(t.samples.filter((s) => s.key).map((_, i) => i)).toHaveLength(4);
		expect(
			t.samples.map((s, i) => (s.key ? i : -1)).filter((i) => i >= 0),
		).toEqual([0, 15, 30, 45]);
		expect(keyframeAtOrBefore(t.samples, 44)).toBe(30);
		expect(keyframeAtOrBefore(t.samples, 45)).toBe(45);
		// No B-frames in the fixture: presentation order is decode order, one frame per 1/30 s.
		const step = t.timescale / 30;
		t.samples.forEach((s, i) => {
			expect(s.cts).toBe(s.dts);
			expect(s.dts).toBe(i * step);
		});
		// Sample bytes lie inside the file and start with a length-prefixed NAL unit.
		for (const s of t.samples) {
			expect(s.offset + s.size).toBeLessThanOrEqual(data.byteLength);
			const nalLen = new DataView(
				data.buffer,
				data.byteOffset + s.offset,
				4,
			).getUint32(0);
			expect(nalLen).toBeLessThanOrEqual(s.size - 4);
		}
	});

	test("the edit list sets presentation time 0 (x264 B-frames start the media two frames in)", () => {
		// a tiny moov: 4 samples of 512 ticks (30 fps at timescale 15360), B-frame composition offsets, and
		// optionally an edit list that starts the media at 1024 (two frames), like the pinned ffmpeg's x264 output
		const box = (type: string, ...parts: Uint8Array[]) => {
			const len = 8 + parts.reduce((n, p) => n + p.length, 0);
			const out = new Uint8Array(len);
			new DataView(out.buffer).setUint32(0, len);
			out.set(new TextEncoder().encode(type), 4);
			let at = 8;
			for (const p of parts) {
				out.set(p, at);
				at += p.length;
			}
			return out;
		};
		const u32 = (...v: number[]) => {
			const out = new Uint8Array(v.length * 4);
			const d = new DataView(out.buffer);
			v.forEach((x, i) => {
				d.setInt32(i * 4, x);
			});
			return out;
		};
		const file = (edits: [number, number][] | null) => {
			const avc1 = box(
				"avc1",
				new Uint8Array(78),
				box("avcC", new Uint8Array([1, 0x64, 0, 0x1f, 0xff])),
			);
			const stbl = box(
				"stbl",
				box("stsd", u32(0, 1), avc1),
				box("stsz", u32(0, 0, 4, 10, 10, 10, 10)),
				box("stco", u32(0, 1, 0)),
				box("stsc", u32(0, 1, 1, 4, 1)),
				box("stts", u32(0, 1, 4, 512)),
				box("ctts", u32(0, 4, 1, 1024, 1, 2048, 1, 0, 1, 512)),
			);
			const mdia = box(
				"mdia",
				box("mdhd", u32(0, 0, 0, 15360, 2048, 0)),
				box("hdlr", u32(0, 0), new TextEncoder().encode("vide"), u32(0, 0, 0)),
				box("minf", stbl),
			);
			const edts = edits
				? [
						box(
							"edts",
							box(
								"elst",
								u32(
									0,
									edits.length,
									...edits.flatMap(([d, m]) => [d, m, 0x10000]),
								),
							),
						),
					]
				: [];
			const trak = box("trak", ...edts, mdia);
			return box("moov", box("mvhd", u32(0, 0, 0, 1000, 133)), trak);
		};
		const pts = (edits: [number, number][] | null) =>
			demuxMp4(file(edits)).samples.map((x) => x.cts);
		expect(pts(null)).toEqual([1024, 2560, 1024, 2048]);
		// media starts at 1024: the first frame shows at 0
		expect(pts([[133, 1024]])).toEqual([0, 1536, 0, 1024]);
		// a leading empty edit of 100 ms (movie timescale 1000) delays the media by 1536 ticks
		expect(
			pts([
				[100, -1],
				[133, 1024],
			]),
		).toEqual([1536, 3072, 1536, 2560]);
	});

	test("a file without a video track or moov is an error, not an empty track", () => {
		expect(() => demuxMp4(new Uint8Array(16))).toThrow();
	});
});
