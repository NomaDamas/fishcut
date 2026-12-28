// Candidate (가): Chromium (Electron 45) page. WebCodecs decodes the H.264 clips (frame-exact, demuxed by
// @fishcut/core's mp4 reader); the VP9-alpha overlay goes through a <video> element, because WebCodecs has no
// way to pass VP9 alpha side data. Frames are drawn by the shared drawPlan on a Canvas2D context:
//   preview: an on-screen <canvas> (GPU raster), sequential playback decode with read-ahead
//   export:  an OffscreenCanvas with willReadFrequently (CPU raster), frames sent to the main process -> ffmpeg
// The main process (main.cjs) calls the functions on `window.bench` and collects results.
import {
	type DrawOptions,
	demuxMp4,
	drawPlan,
	keyframeAtOrBefore,
	type Mp4Track,
	sourceFrames,
} from "../../../../../packages/core/compositor/index.ts";
import type {
	FramePlan,
	TextTable,
} from "../../../../../packages/core/planner/index.ts";
import {
	benchPlanner,
	CLIPS,
	FIXTURES,
	FONT_FAMILY,
	FONT_PATH,
	FONT_WEIGHT,
	FPS,
	FRAMES,
	font,
	HEIGHT,
	OVERLAY,
	type SceneOptions,
	SEEK_TARGETS,
	type TextSample,
	WIDTH,
} from "../scene.ts";
import { paced, quantiles, round2, throughput } from "../stats.ts";

interface Host {
	root: string;
	read(path: string): Promise<Uint8Array>;
	beginStream(name: string, kind: "lossless" | "h264"): Promise<void>;
	frame(name: string, rgba: ArrayBuffer): Promise<void>;
	endStream(name: string): Promise<void>;
}
const host = (window as unknown as { benchHost: Host }).benchHost;

type Img = CanvasImageSource;

/** Frame-exact H.264 source over WebCodecs. Frames are kept until a later frame is requested. */
class WebCodecsSource {
	private decoder!: VideoDecoder;
	private frames = new Map<number, VideoFrame>();
	private waiters = new Map<number, () => void>();
	private nextFeed = 0;
	private outputMax = -1;
	private flushed = false;
	private error: unknown;
	constructor(
		private track: Mp4Track,
		private data: Uint8Array,
		private lookahead: number,
	) {
		this.reset();
	}
	private reset() {
		if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
		for (const f of this.frames.values()) f.close();
		this.frames.clear();
		this.decoder = new VideoDecoder({
			output: (frame) => {
				const i = Math.round((frame.timestamp * FPS) / 1e6);
				this.outputMax = Math.max(this.outputMax, i);
				this.frames.get(i)?.close();
				this.frames.set(i, frame);
				this.waiters.get(i)?.();
			},
			error: (e) => {
				this.error = e;
			},
		});
		this.decoder.configure({
			codec: this.track.codec,
			description: this.track.description,
			codedWidth: this.track.width,
			codedHeight: this.track.height,
			hardwareAcceleration: "no-preference",
			optimizeForLatency: true,
		});
		this.nextFeed = 0;
		this.outputMax = -1;
		this.flushed = false;
	}
	private feed(upTo: number) {
		const s = this.track.samples;
		const end = Math.min(upTo, s.length - 1);
		for (; this.nextFeed <= end; this.nextFeed++) {
			const x = s[this.nextFeed];
			if (!x) break;
			this.decoder.decode(
				new EncodedVideoChunk({
					type: x.key ? "key" : "delta",
					timestamp: Math.round((x.cts * 1e6) / this.track.timescale),
					duration: Math.round((x.duration * 1e6) / this.track.timescale),
					data: this.data.subarray(x.offset, x.offset + x.size),
				}),
			);
		}
	}
	/** Makes frame `i` available; seeks (reset + decode from the keyframe) when it is not ahead of the decoder. */
	async get(i: number): Promise<VideoFrame> {
		const have = this.frames.get(i);
		if (have) return have;
		const key = keyframeAtOrBefore(this.track.samples, i);
		const passed = i <= this.outputMax; // already decoded and released
		const jump = key > this.nextFeed; // a later keyframe is closer than decoding forward
		if (passed || jump || this.flushed || this.nextFeed === 0) {
			this.reset();
			this.nextFeed = key;
		}
		const ready = new Promise<void>((resolve) => this.waiters.set(i, resolve));
		this.feed(i + this.lookahead);
		// A decoder may hold the last frames until it gets more input; at the end of the stream, flush.
		const timeout = new Promise<"timeout">((r) =>
			setTimeout(() => r("timeout"), 40),
		);
		if ((await Promise.race([ready, timeout])) === "timeout") {
			await this.decoder.flush();
			this.flushed = true; // after a flush the next chunk must be a keyframe: the next miss seeks
			await ready;
		}
		this.waiters.delete(i);
		if (this.error) throw this.error;
		for (const [k, f] of this.frames)
			if (k < i) {
				f.close();
				this.frames.delete(k);
			}
		const f = this.frames.get(i);
		if (!f) throw new Error(`frame ${i} not decoded`);
		return f;
	}
}

/** VP9-alpha WebM through a <video> element: seek to the middle of the frame, wait for `seeked`. */
class VideoElementSource {
	readonly el: HTMLVideoElement;
	private current = -1;
	constructor(url: string) {
		this.el = document.createElement("video");
		this.el.muted = true;
		this.el.preload = "auto";
		this.el.src = url;
	}
	async ready() {
		if (this.el.readyState >= 2) return;
		await new Promise<void>((resolve, reject) => {
			this.el.onloadeddata = () => resolve();
			this.el.onerror = () =>
				reject(new Error(`video: ${this.el.error?.message}`));
		});
	}
	async get(i: number): Promise<HTMLVideoElement> {
		if (i === this.current) return this.el;
		const seeked = new Promise<void>((r) => {
			this.el.onseeked = () => r();
		});
		this.el.currentTime = (i + 0.5) / FPS;
		await seeked;
		this.current = i;
		return this.el;
	}
}

class Sources {
	clips = new Map<string, WebCodecsSource>();
	overlay!: VideoElementSource;
	private images = new Map<string, Img>();
	static async open(lookahead: number): Promise<Sources> {
		const s = new Sources();
		for (const name of CLIPS) {
			const data = await host.read(`${FIXTURES}/${name}.mp4`);
			s.clips.set(name, new WebCodecsSource(demuxMp4(data), data, lookahead));
		}
		s.overlay = new VideoElementSource(
			`file://${host.root}/${FIXTURES}/${OVERLAY}.webm`,
		);
		await s.overlay.ready();
		return s;
	}
	/** Decodes every source frame the plan needs (in parallel), then returns a sync lookup for drawPlan. */
	async prepare(plan: FramePlan): Promise<(source: string) => Img> {
		const jobs: Promise<void>[] = [];
		for (const [source, frame] of sourceFrames(plan)) {
			const clip = this.clips.get(source);
			const p = clip
				? clip.get(frame)
				: source === OVERLAY
					? this.overlay.get(frame)
					: Promise.reject(new Error(`no source ${source}`));
			jobs.push(
				p.then((img) => {
					this.images.set(source, img);
				}),
			);
		}
		await Promise.all(jobs);
		return (source) => {
			const img = this.images.get(source);
			if (!img) throw new Error(`no frame for ${source}`);
			return img;
		};
	}
}

let fontReady: Promise<void> | undefined;
function loadFont(): Promise<void> {
	fontReady ??= (async () => {
		const data = await host.read(FONT_PATH);
		const face = new FontFace(FONT_FAMILY, data.slice().buffer, {
			weight: String(FONT_WEIGHT),
		});
		await face.load();
		document.fonts.add(face);
	})();
	return fontReady;
}

function previewCanvas(): CanvasRenderingContext2D {
	let c = document.getElementById("preview") as HTMLCanvasElement | null;
	if (!c) {
		c = document.createElement("canvas");
		c.id = "preview";
		c.width = WIDTH;
		c.height = HEIGHT;
		document.body.appendChild(c);
	}
	const ctx = c.getContext("2d", { alpha: false });
	if (!ctx) throw new Error("no 2d context");
	return ctx;
}

/**
 * Export draws on an OffscreenCanvas. GPU raster by default, like the preview; `cpu` asks Chromium for a
 * software canvas (willReadFrequently), which converts YUV and filters differently (measured in the bench).
 */
function exportCanvas(cpu = false): OffscreenCanvasRenderingContext2D {
	const ctx = new OffscreenCanvas(WIDTH, HEIGHT).getContext("2d", {
		alpha: false,
		willReadFrequently: cpu,
	});
	if (!ctx) throw new Error("no 2d context");
	return ctx;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function draw(ctx: Ctx, plan: FramePlan, lookup: (s: string) => Img, o = {}) {
	drawPlan<Img>(ctx, plan, (s) => lookup(s), o as DrawOptions);
}

/** Playback: decode + plan + draw on the GPU preview canvas, forcing the GPU to finish each frame. */
async function fps(loops: number, text: TextTable) {
	await loadFont();
	const planner = benchPlanner({}, text);
	const ctx = previewCanvas();
	const play = async () => {
		const sources = await Sources.open(4);
		return async (n: number) => {
			const plan = planner.frame(n % FRAMES);
			draw(ctx, plan, await sources.prepare(plan));
			ctx.getImageData(0, 0, 1, 1); // waits for the GPU to finish the frame
		};
	};
	return {
		throughput: await throughput(loops * FRAMES, await play()),
		paced: await paced(loops * FRAMES, FPS, await play()),
	};
}

/** Seek latency: from the request to a fully drawn frame, at fixed pseudo-random targets. */
async function seek(text: TextTable) {
	await loadFont();
	const planner = benchPlanner({}, text);
	const sources = await Sources.open(4);
	const ctx = previewCanvas();
	const times: number[] = [];
	for (const target of SEEK_TARGETS) {
		const s = performance.now();
		const plan = planner.frame(target);
		draw(ctx, plan, await sources.prepare(plan));
		ctx.getImageData(0, 0, 1, 1);
		times.push(performance.now() - s);
	}
	return {
		targets: SEEK_TARGETS.length,
		ms: quantiles(times),
		all: times.map(round2),
	};
}

/** Renders every frame through one path and streams it to the main process. */
async function render(
	name: string,
	path: "preview" | "export",
	kind: "lossless" | "h264",
	text: TextTable,
	options: SceneOptions & {
		cpu?: boolean;
		late?: number;
		shiftX?: number;
		ignoreAlpha?: boolean;
	} = {},
) {
	await loadFont();
	const planner = benchPlanner(options, text);
	const sources = await Sources.open(path === "preview" ? 4 : 8);
	const ctx: Ctx =
		path === "preview" ? previewCanvas() : exportCanvas(options.cpu);
	await host.beginStream(name, kind);
	const t0 = performance.now();
	for (let n = 0; n < FRAMES; n++) {
		const frame = Math.min(FRAMES - 1, n + (options.late ?? 0));
		const plan = planner.frame(frame);
		draw(ctx, plan, await sources.prepare(plan), {
			shiftX: options.shiftX,
			ignoreAlpha: options.ignoreAlpha,
		});
		const px = ctx.getImageData(0, 0, WIDTH, HEIGHT);
		await host.frame(name, px.data.buffer as ArrayBuffer);
	}
	const ms = performance.now() - t0;
	await host.endStream(name);
	return { name, path, kind, frames: FRAMES, ms };
}

// --- Korean text ---------------------------------------------------------------------------------------------

/** Chrome HTML text: per-character pen x and line, plus the first baseline, measured from the DOM. */
async function textReference(sample: TextSample, letterSpacingDelta = 0) {
	await loadFont();
	document.getElementById("ref")?.remove();
	const div = document.createElement("div");
	div.id = "ref";
	Object.assign(div.style, {
		position: "absolute",
		left: "0px",
		top: "0px",
		width: `${sample.maxWidth}px`,
		font: font(sample.size),
		lineHeight: `${sample.lineHeight}px`,
		letterSpacing: `${sample.letterSpacing + letterSpacingDelta}px`,
		wordBreak: "keep-all",
		whiteSpace: "normal",
		color: "#000",
		background: "#fff",
		margin: "0",
		padding: "0",
		fontKerning: "normal",
	} satisfies Partial<CSSStyleDeclaration>);
	const textNode = document.createTextNode(sample.text);
	div.append(textNode);
	// The first baseline comes from a twin box with a zero-size inline-block before one syllable. Putting the
	// probe in the measured text itself adds a break opportunity: a long first word then wraps below it.
	const twin = div.cloneNode(false) as HTMLDivElement;
	twin.id = "ref-baseline";
	twin.style.left = `${sample.maxWidth + 40}px`;
	const probe = document.createElement("span");
	Object.assign(probe.style, {
		display: "inline-block",
		width: "0px",
		height: "0px",
	});
	twin.append(probe, document.createTextNode("가"));
	document.getElementById("ref-baseline")?.remove();
	document.body.appendChild(twin);
	document.body.appendChild(div);
	await document.fonts.ready;
	// Let the new text paint before the main process captures it (a capture right away shows the old frame).
	await new Promise<void>((resolve) => {
		const t = setTimeout(resolve, 200);
		requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				clearTimeout(t);
				setTimeout(resolve, 50);
			}),
		);
	});
	const box = div.getBoundingClientRect();
	const baseline =
		probe.getBoundingClientRect().bottom - twin.getBoundingClientRect().top;
	const range = document.createRange();
	const glyphs: { index: number; text: string; top: number; x: number }[] = [];
	for (let i = 0; i < sample.text.length; i++) {
		const ch = sample.text[i] ?? "";
		if (ch === " ") continue;
		range.setStart(textNode, i);
		range.setEnd(textNode, i + 1);
		const r = range.getClientRects()[0];
		if (!r) continue;
		glyphs.push({
			index: i,
			text: ch,
			top: r.top - box.top,
			x: r.left - box.left,
		});
	}
	const tops = [...new Set(glyphs.map((g) => Math.round(g.top)))].sort(
		(a, b) => a - b,
	);
	return {
		baseline,
		rect: {
			x: box.left,
			y: box.top,
			w: Math.ceil(box.width),
			h: Math.ceil(box.height),
		},
		glyphs: glyphs.map((g) => ({
			index: g.index,
			text: g.text,
			x: g.x,
			line: tops.indexOf(Math.round(g.top)),
		})),
	};
}

/** Browser canvas measureText for every substring (our layout runs in the driver with these widths). */
async function textMeasure(sample: TextSample) {
	await loadFont();
	const c = new OffscreenCanvas(8, 8).getContext("2d");
	if (!c) throw new Error("no 2d context");
	c.font = font(sample.size);
	const m = c.measureText("가");
	const cs = Array.from(sample.text);
	const widths: Record<string, number> = {};
	for (let i = 0; i <= cs.length; i++)
		for (let j = i; j <= cs.length; j++) {
			const t = cs.slice(i, j).join("");
			widths[t] ??= c.measureText(t).width;
		}
	return {
		ascent: m.fontBoundingBoxAscent,
		descent: m.fontBoundingBoxDescent,
		widths,
	};
}

/** Draws given glyph positions on a white canvas the size of the reference box; returns RGBA. */
async function textRender(
	sample: TextSample,
	w: number,
	h: number,
	glyphs: { text: string; x: number; y: number }[],
) {
	await loadFont();
	const ctx = new OffscreenCanvas(w, h).getContext("2d", {
		willReadFrequently: true,
	});
	if (!ctx) throw new Error("no 2d context");
	ctx.fillStyle = "#fff";
	ctx.fillRect(0, 0, w, h);
	ctx.fillStyle = "#000";
	ctx.font = font(sample.size);
	ctx.textBaseline = "alphabetic";
	for (const g of glyphs) ctx.fillText(g.text, g.x, g.y);
	return Array.from(ctx.getImageData(0, 0, w, h).data);
}

/** Which alpha formats this Chromium decodes (WebCodecs config support and <video> alpha readback). */
async function alphaFormats(urls: Record<string, string>) {
	const out: Record<string, unknown> = {};
	for (const codec of [
		"avc1.64001f",
		"vp09.00.10.08",
		"av01.0.04M.08",
		"hvc1.1.6.L93.B0",
		"ap4h",
	]) {
		try {
			out[`webcodecs ${codec}`] = (
				await VideoDecoder.isConfigSupported({
					codec,
					codedWidth: 540,
					codedHeight: 540,
				})
			).supported;
		} catch (e) {
			out[`webcodecs ${codec}`] = String(e);
		}
	}
	for (const [name, url] of Object.entries(urls)) {
		const v = new VideoElementSource(url);
		try {
			await v.ready();
			await v.get(30);
			const c = new OffscreenCanvas(540, 540).getContext("2d", {
				willReadFrequently: true,
			});
			if (!c) throw new Error("no 2d context");
			c.drawImage(v.el, 0, 0);
			const px = (x: number, y: number) =>
				Array.from(c.getImageData(x, y, 1, 1).data);
			// transparent corner, opaque disc centre, half-transparent bar (expected alpha 0, 255, 128)
			out[`video ${name}`] = {
				corner: px(5, 5),
				disc: px(270, 220),
				bar: px(270, 470),
			};
		} catch (e) {
			out[`video ${name}`] = String(e);
		}
	}
	return out;
}

(window as unknown as { bench: unknown }).bench = {
	fps,
	seek,
	render,
	textReference,
	textMeasure,
	textRender,
	alphaFormats,
	userAgent: () => navigator.userAgent,
};
