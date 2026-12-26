// Candidate (나): Skia native through @napi-rs/canvas in bun, ffmpeg (libav) decode in child processes.
// Usage (the bench driver runs this): bun skia/main.ts <job.json>
// The job and result shapes match browser/main.cjs, and the task names match window.bench in browser/page.ts.
// Preview here means: render with Skia, read the pixels back and hand them to a UI process (measured as a write
// to a pipe; the UI-side upload is not part of this candidate's numbers).
import { join } from "node:path";
import {
	type Canvas,
	createCanvas,
	GlobalFonts,
	ImageData,
} from "@napi-rs/canvas";
import {
	drawPlan,
	sourceFrames,
} from "../../../../../packages/core/compositor/index.ts";
import { FFMPEG } from "../../../../../packages/core/ffmpeg/index.ts";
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

interface Job {
	root: string;
	outDir: string;
	run: number;
	tasks: { id: string; fn: string; args?: unknown[] }[];
}

const job = (await Bun.file(Bun.argv[2] ?? "").json()) as Job;

/** Reads exact-size records from a byte stream. */
class RecordReader {
	private chunks: Uint8Array[] = [];
	private have = 0;
	private reader: ReadableStreamDefaultReader<Uint8Array>;
	constructor(stream: ReadableStream<Uint8Array>) {
		this.reader = stream.getReader();
	}
	async read(size: number): Promise<Uint8Array | null> {
		while (this.have < size) {
			const r = await this.reader.read();
			if (r.done) return null;
			this.chunks.push(r.value);
			this.have += r.value.byteLength;
		}
		const out = new Uint8Array(size);
		let off = 0;
		while (off < size) {
			const c = this.chunks[0];
			if (!c) break;
			const take = Math.min(c.byteLength, size - off);
			out.set(c.subarray(0, take), off);
			off += take;
			if (take === c.byteLength) this.chunks.shift();
			else this.chunks[0] = c.subarray(take);
		}
		this.have -= size;
		return out;
	}
	cancel() {
		this.reader.cancel().catch(() => {});
	}
}

/** One ffmpeg decoder process per source; sequential reads, a seek restarts the process at the frame time. */
class FfmpegSource {
	private proc: ReturnType<typeof Bun.spawn> | undefined;
	private reader: RecordReader | undefined;
	private next = 0;
	private current = -1;
	readonly canvas: Canvas;
	constructor(
		private path: string,
		private w: number,
		private h: number,
		private alpha: boolean,
	) {
		this.canvas = createCanvas(w, h);
	}
	private start(frame: number) {
		this.stop();
		const args = [FFMPEG, "-hide_banner", "-v", "error", "-nostdin"];
		if (this.alpha) args.push("-c:v", "libvpx-vp9"); // ffmpeg's native vp9 decoder drops alpha
		args.push(
			"-ss",
			String(frame / FPS),
			"-i",
			this.path,
			"-vf",
			"scale=in_color_matrix=bt709:in_range=tv,format=rgba",
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgba",
			"-",
		);
		const proc = Bun.spawn(args, {
			stdout: "pipe",
			stderr: "ignore",
			stdin: "ignore",
		});
		this.proc = proc;
		this.reader = new RecordReader(proc.stdout as ReadableStream<Uint8Array>);
		this.next = frame;
	}
	stop() {
		this.reader?.cancel();
		this.proc?.kill();
		this.proc = undefined;
		this.reader = undefined;
	}
	async get(i: number): Promise<Canvas> {
		if (i === this.current) return this.canvas;
		if (!this.reader || i < this.next || i > this.next + 15) this.start(i);
		let buf: Uint8Array | null = null;
		while (this.next <= i) {
			buf = (await this.reader?.read(this.w * this.h * 4)) ?? null;
			if (!buf) throw new Error(`${this.path}: no frame ${this.next}`);
			this.next++;
		}
		if (!buf) throw new Error(`${this.path}: frame ${i} not read`);
		const ctx = this.canvas.getContext("2d");
		ctx.putImageData(
			new ImageData(new Uint8ClampedArray(buf.buffer), this.w, this.h),
			0,
			0,
		);
		this.current = i;
		return this.canvas;
	}
}

class Sources {
	private map = new Map<string, FfmpegSource>();
	private images = new Map<string, Canvas>();
	constructor() {
		for (const name of CLIPS)
			this.map.set(
				name,
				new FfmpegSource(
					join(job.root, FIXTURES, `${name}.mp4`),
					540,
					960,
					false,
				),
			);
		this.map.set(
			OVERLAY,
			new FfmpegSource(
				join(job.root, FIXTURES, `${OVERLAY}.webm`),
				540,
				540,
				true,
			),
		);
	}
	async prepare(plan: FramePlan): Promise<(source: string) => Canvas> {
		await Promise.all(
			[...sourceFrames(plan)].map(async ([source, frame]) => {
				const s = this.map.get(source);
				if (!s) throw new Error(`no source ${source}`);
				this.images.set(source, await s.get(frame));
			}),
		);
		return (source) => {
			const img = this.images.get(source);
			if (!img) throw new Error(`no frame for ${source}`);
			return img;
		};
	}
	close() {
		for (const s of this.map.values()) s.stop();
	}
}

GlobalFonts.registerFromPath(join(job.root, FONT_PATH), FONT_FAMILY);

function output() {
	const canvas = createCanvas(WIDTH, HEIGHT);
	return { canvas, ctx: canvas.getContext("2d") };
}

type DrawCtx = Parameters<typeof drawPlan<Canvas>>[0];

/** A sink standing in for the UI process: a pipe that takes every frame (8.3 MB RGBA). */
function uiPipe() {
	const proc = Bun.spawn(["sh", "-c", "cat >/dev/null"], {
		stdin: "pipe",
		stdout: "ignore",
		stderr: "ignore",
	});
	return {
		write: async (bytes: Uint8Array) => {
			proc.stdin.write(bytes);
			await proc.stdin.flush();
		},
		close: async () => {
			proc.stdin.end();
			await proc.exited;
		},
	};
}

async function fps(loops: number, text: TextTable) {
	const planner = benchPlanner({}, text);
	const { ctx } = output();
	const ui = uiPipe();
	const play = () => {
		const sources = new Sources();
		const fn = async (n: number) => {
			const plan = planner.frame(n % FRAMES);
			drawPlan(ctx as unknown as DrawCtx, plan, await sources.prepare(plan));
			const px = ctx.getImageData(0, 0, WIDTH, HEIGHT);
			await ui.write(px.data as unknown as Uint8Array);
		};
		return { fn, sources };
	};
	const a = play();
	const tp = await throughput(loops * FRAMES, a.fn);
	a.sources.close();
	const b = play();
	const pc = await paced(loops * FRAMES, FPS, b.fn);
	b.sources.close();
	await ui.close();
	return { throughput: tp, paced: pc };
}

async function seek(text: TextTable) {
	const planner = benchPlanner({}, text);
	const { ctx } = output();
	const sources = new Sources();
	// Open the decoders once, as a running preview would have.
	const first = planner.frame(0);
	drawPlan(ctx as unknown as DrawCtx, first, await sources.prepare(first));
	const times: number[] = [];
	for (const target of SEEK_TARGETS) {
		const s = performance.now();
		const plan = planner.frame(target);
		drawPlan(ctx as unknown as DrawCtx, plan, await sources.prepare(plan));
		ctx.getImageData(0, 0, WIDTH, HEIGHT);
		times.push(performance.now() - s);
	}
	sources.close();
	return {
		targets: SEEK_TARGETS.length,
		ms: quantiles(times),
		all: times.map(round2),
	};
}

function encoderArgs(kind: "lossless" | "h264", out: string): string[] {
	const input = [
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgba",
		"-s",
		`${WIDTH}x${HEIGHT}`,
		"-r",
		String(FPS),
		"-i",
		"-",
	];
	if (kind === "lossless")
		return [...input, "-c:v", "ffv1", "-pix_fmt", "gbrp", out];
	return [
		...input,
		"-vf",
		"scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
		"-c:v",
		"libx264",
		"-preset",
		"medium",
		"-crf",
		"18",
		"-threads",
		"1",
		"-colorspace",
		"bt709",
		"-color_primaries",
		"bt709",
		"-color_trc",
		"bt709",
		"-color_range",
		"tv",
		"-movflags",
		"+faststart",
		out,
	];
}

async function render(
	name: string,
	path: "preview" | "export",
	kind: "lossless" | "h264",
	text: TextTable,
	options: SceneOptions & {
		late?: number;
		shiftX?: number;
		ignoreAlpha?: boolean;
	} = {},
) {
	const planner = benchPlanner(options, text);
	const { ctx } = output();
	const sources = new Sources();
	const out = join(
		job.outDir,
		`${name}.${kind === "lossless" ? "mkv" : "mp4"}`,
	);
	const enc = Bun.spawn(encoderArgs(kind, out), {
		stdin: "pipe",
		stdout: "ignore",
		stderr: "pipe",
	});
	const t0 = performance.now();
	for (let n = 0; n < FRAMES; n++) {
		const frame = Math.min(FRAMES - 1, n + (options.late ?? 0));
		const plan = planner.frame(frame);
		drawPlan(ctx as unknown as DrawCtx, plan, await sources.prepare(plan), {
			shiftX: options.shiftX,
			ignoreAlpha: options.ignoreAlpha,
		});
		const px = ctx.getImageData(0, 0, WIDTH, HEIGHT);
		enc.stdin.write(px.data as unknown as Uint8Array);
		await enc.stdin.flush();
	}
	enc.stdin.end();
	const [err, code] = await Promise.all([
		new Response(enc.stderr).text(),
		enc.exited,
	]);
	sources.close();
	if (code !== 0) throw new Error(`ffmpeg ${code}: ${err}`);
	return {
		name,
		path,
		kind,
		frames: FRAMES,
		ms: round2(performance.now() - t0),
	};
}

/** Our layout with Skia's measureText (an alternative to the HarfBuzz planner layout). */
function textMeasure(sample: TextSample) {
	const ctx = createCanvas(8, 8).getContext("2d");
	ctx.font = font(sample.size);
	const m = ctx.measureText("가");
	return {
		ascent: m.fontBoundingBoxAscent,
		descent: m.fontBoundingBoxDescent,
		widths: Object.fromEntries(
			prefixes(sample.text).map((p) => [p, ctx.measureText(p).width]),
		),
	};
}

function prefixes(text: string): string[] {
	const cs = Array.from(text);
	const out = new Set<string>();
	for (let i = 0; i <= cs.length; i++)
		for (let j = i; j <= cs.length; j++) out.add(cs.slice(i, j).join(""));
	return [...out];
}

function textRender(
	sample: TextSample,
	w: number,
	h: number,
	glyphs: { text: string; x: number; y: number }[],
) {
	const canvas = createCanvas(w, h);
	const ctx = canvas.getContext("2d");
	ctx.fillStyle = "#fff";
	ctx.fillRect(0, 0, w, h);
	ctx.fillStyle = "#000";
	ctx.font = font(sample.size);
	ctx.textBaseline = "alphabetic";
	for (const g of glyphs) ctx.fillText(g.text, g.x, g.y);
	return Array.from(ctx.getImageData(0, 0, w, h).data);
}

/** Which alpha formats ffmpeg decodes with alpha (pixel at the disc centre, the bar and a transparent corner). */
async function alphaFormats(files: Record<string, string>) {
	const out: Record<string, unknown> = {};
	for (const [name, file] of Object.entries(files)) {
		const s = new FfmpegSource(file, 540, 540, name === "webm");
		try {
			const c = await s.get(30);
			const ctx = c.getContext("2d");
			const px = (x: number, y: number) =>
				Array.from(ctx.getImageData(x, y, 1, 1).data);
			out[`ffmpeg ${name}`] = {
				corner: px(5, 5),
				disc: px(270, 220),
				bar: px(270, 470),
			};
		} catch (e) {
			out[`ffmpeg ${name}`] = String(e);
		} finally {
			s.stop();
		}
	}
	return out;
}

const fns: Record<string, (...args: never[]) => unknown> = {
	fps,
	seek,
	render,
	textMeasure,
	textRender,
	alphaFormats,
};

const results: Record<string, unknown> = {
	runtime: `bun ${Bun.version}`,
	canvas: "@napi-rs/canvas",
	tasks: {} as Record<string, unknown>,
};
let code = 0;
try {
	for (const t of job.tasks) {
		const fn = fns[t.fn];
		if (!fn) throw new Error(`unknown task ${t.fn}`);
		(results.tasks as Record<string, unknown>)[t.id] = await fn(
			...((t.args ?? []) as never[]),
		);
	}
} catch (e) {
	results.error = e instanceof Error ? (e.stack ?? e.message) : String(e);
	code = 1;
}
await Bun.write(
	join(job.outDir, `skia-run${job.run}.json`),
	JSON.stringify(results),
);
process.exit(code);
