// Compositor bench (F1, #959): measures candidate (가) browser and (나) Skia against AC-2 and prints the numbers.
//   bun scripts/proof/bench/compositor/bench.ts [--candidates browser,skia] [--out report.json] [--keep]
// Exit 0 when every requested candidate was measured (whether or not it meets AC-2); 2 on a tool error.
// `--require browser` exits 1 unless that candidate meets every AC-2 threshold (scripts/proof/checks/ac-2.sh).
//
// AC-2 thresholds (not loosened per candidate):
//   play     120 frames of the 4-split scene on a real-time 30 fps clock, no frame late; throughput >= 30 fps
//   seek     20 fixed targets, each from request to a fully drawn frame within 100 ms (max, not p95)
//   equality preview vs export frames within the tolerance measured as in scripts/proof/README.md
//            (each path twice in separate processes, plus late/shift/no-alpha controls that must be rejected)
//   korean   planner layout (HarfBuzz) vs Chrome HTML text: same line breaks, glyph x within 0.5 px, first
//            baseline within 0.5 px; the candidate's glyph render vs the reference image within the measured
//            tolerance (reference twice + controls: letter spacing +1 px, a moved line break)
//   alpha    VP9-alpha clip over the 4-split vs an ffmpeg `overlay` composite of the same sources, within a
//            tolerance measured on the same scene without the alpha clip; drawing it without alpha must fail
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { FFMPEG } from "../../../../packages/core/ffmpeg/index.ts";
import { createHarfBuzzLayouter } from "../../../../packages/core/planner/harfbuzz.ts";
import {
	Planner,
	recordingLayouter,
	type TextTable,
} from "../../../../packages/core/planner/index.ts";
import {
	FOUR_SPLIT,
	fourSplitDocument,
} from "../../../../packages/core/test/fixtures/four-split.ts";
import { ffmpegVersion, run } from "../../lib/exec.ts";
import {
	type DiffSummary,
	frameDiff,
	pixelMetrics,
} from "../../lib/frame-diff.ts";
import {
	DEFAULT_MARGINS,
	deriveTolerance,
	measureTolerance,
	type Tolerance,
	type ToleranceReport,
	within,
	worst,
} from "../../lib/tolerance.ts";
import { type BrowserTask, runBrowser } from "./browser/run.ts";
import {
	benchPlanner,
	CLIPS,
	FIXTURES,
	FONT_FAMILY,
	FONT_PATH,
	FONT_WEIGHT,
	FRAMES,
	OVERLAY,
	TEXT_SAMPLES,
} from "./scene.ts";
import { runSkia } from "./skia/run.ts";
import type { Paced, Quantiles, Throughput } from "./stats.ts";
import {
	centroidShift,
	compareGeometry,
	type Geometry,
	glyphsToDraw,
	loadHbFont,
	sampleLayout,
	type TextReference,
	tableMeasure,
} from "./text.ts";

const ROOT = resolve(import.meta.dir, "../../../..");
const TIMES = [0.1, 0.5, 0.9, 1.3, 1.7];
/** The candidate F1 picked by these numbers (RESULTS.md); `--picked` measures only it and requires AC-2. */
export const PICKED: Candidate = "browser";

export const THRESHOLDS = {
	fps: 30,
	lateFrames: 0,
	seekMs: 100,
	glyphDxPx: 0.5,
	baselinePx: 0.5,
};

type Candidate = "browser" | "skia";

function runner(c: Candidate) {
	return c === "browser" ? runBrowser : runSkia;
}

interface MeasuredText {
	widths: Record<string, number>;
	ascent: number;
	descent: number;
}

function rgbOf(rgba: Uint8Array | number[]): Uint8Array {
	const n = rgba.length / 4;
	const out = new Uint8Array(n * 3);
	for (let i = 0; i < n; i++) {
		out[i * 3] = rgba[i * 4] ?? 0;
		out[i * 3 + 1] = rgba[i * 4 + 1] ?? 0;
		out[i * 3 + 2] = rgba[i * 4 + 2] ?? 0;
	}
	return out;
}

function imageMetrics(a: Uint8Array, b: Uint8Array) {
	const m = pixelMetrics(a, b);
	return {
		psnr: Math.round(m.psnr * 100) / 100,
		meanAbs: Math.round(m.meanAbs * 1000) / 1000,
		maxAbs: m.maxAbs,
	};
}

async function readCapture(ref: TextReference): Promise<Uint8Array> {
	if (!ref.capture) throw new Error("reference was not captured");
	if (ref.capture.width !== ref.rect.w || ref.capture.height !== ref.rect.h)
		throw new Error(
			`capture is ${ref.capture.width}x${ref.capture.height}, box is ${ref.rect.w}x${ref.rect.h}`,
		);
	return rgbOf(await Bun.file(ref.capture.file).bytes());
}

/**
 * ffmpeg composite of the bench scene without text: the alpha check reference (lossless RGB). `premultiplied`
 * blends the same overlay through ffmpeg's premultiplied path: mathematically the same picture with different
 * rounding, which is the blending noise any second implementation (Skia, Chrome) is allowed.
 */
async function ffmpegReference(
	out: string,
	mode: "base" | "straight" | "premultiplied",
) {
	const overlay = mode !== "base";
	// Geometry and start frames from the planner's first frame of the same document (one source of truth).
	const first = benchPlanner({ text: false, overlay }, {}).frame(0);
	const videos = first.ops.filter((o) => o.kind === "video");
	const clips = videos
		.filter((o) => !o.alpha)
		.map((o) => ({ source: o.source, dst: o.dst, sourceStart: o.frame }));
	const args = [FFMPEG, "-hide_banner", "-v", "error", "-y"];
	for (const c of clips)
		args.push(
			"-stream_loop",
			"1",
			"-i",
			join(ROOT, FIXTURES, `${c.source}.mp4`),
		);
	if (overlay)
		args.push(
			"-c:v",
			"libvpx-vp9",
			"-i",
			join(ROOT, FIXTURES, `${OVERLAY}.webm`),
		);
	const toRgb = "scale=in_color_matrix=bt709:in_range=tv,format=rgba";
	const parts: string[] = clips.map(
		(c, i) =>
			`[${i}:v]trim=start_frame=${c.sourceStart}:end_frame=${c.sourceStart + FRAMES},setpts=PTS-STARTPTS,${toRgb}[c${i}]`,
	);
	const layout = clips.map((c) => `${c.dst.x}_${c.dst.y}`).join("|");
	parts.push(
		`${clips.map((_, i) => `[c${i}]`).join("")}xstack=inputs=${clips.length}:layout=${layout}[base]`,
	);
	if (overlay) {
		const o = videos.find((v) => v.alpha);
		if (!o) throw new Error("no overlay clip");
		const pre = mode === "premultiplied";
		parts.push(
			`[${clips.length}:v]${toRgb}${pre ? ",format=gbrap,premultiply=inplace=1" : ""}[ov]`,
		);
		parts.push(
			`[base][ov]overlay=x=${o.dst.x}:y=${o.dst.y}:format=rgb:alpha=${pre ? "premultiplied" : "straight"},format=gbrp[out]`,
		);
	} else parts.push("[base]format=gbrp[out]");
	args.push(
		"-filter_complex",
		parts.join(";"),
		"-map",
		"[out]",
		"-frames:v",
		String(FRAMES),
		"-r",
		"30",
		"-c:v",
		"ffv1",
		out,
	);
	const r = await run(args);
	if (r.code !== 0) throw new Error(`ffmpeg reference failed: ${r.stderr}`);
	return out;
}

export interface CandidateReport {
	candidate: Candidate;
	runtime: Record<string, unknown>;
	alphaFormats: Record<string, unknown>;
	play: { throughput: Throughput; paced: Paced };
	seek: { targets: number; ms: Quantiles; all: number[] };
	equality: ToleranceReport;
	alpha: {
		noise: Pick<DiffSummary, "minPsnr" | "minSsim" | "maxMeanAbs" | "maxAbs">;
		tolerance: Tolerance;
		composite: DiffSummary;
		noAlphaControl: DiffSummary;
		pass: boolean;
	};
	korean: {
		samples: {
			id: string;
			planner: Geometry;
			candidateMeasure: Geometry;
			/** Largest glyph ink-centroid distance from the reference image, px. */
			centroidPx: number;
			/** The same for the reference rendered again in another process. */
			noisePx: number;
			controlsPx: Record<string, number>;
			/** Pixel difference from the reference (information: rasterizers antialias differently). */
			image: { psnr: number; meanAbs: number; maxAbs: number };
		}[];
		centroidTolerancePx: number;
		pass: boolean;
	};
	info: {
		exportLosslessVsPreview: DiffSummary;
		cpuCanvasVsPreview?: DiffSummary;
	};
	verdict: Record<"play" | "seek" | "equality" | "korean" | "alpha", boolean>;
	pass: boolean;
}

interface Shared {
	refs: Map<string, TextReference>;
	refs2: Map<string, TextReference>;
	controls: Map<string, TextReference>;
	planner: Map<string, ReturnType<typeof sampleLayout>>;
	plannerBroken: Map<string, ReturnType<typeof sampleLayout>>;
	browserMeasure: Map<string, MeasuredText>;
	/** HarfBuzz layouts of every text the bench document plans, keyed like the planner asks. */
	sceneText: TextTable;
	refBase: string;
	refAlpha: string;
	refAlphaPremultiplied: string;
}

/** Chrome HTML references (twice, in two processes) and the HarfBuzz planner layouts; both candidates use them. */
async function prepareShared(out: string): Promise<Shared> {
	const hbFont = await loadHbFont(join(ROOT, FONT_PATH));
	const planner = new Map<string, ReturnType<typeof sampleLayout>>();
	const plannerBroken = new Map<string, ReturnType<typeof sampleLayout>>();
	for (const s of TEXT_SAMPLES) {
		const m = hbFont.measure(s.size);
		planner.set(s.id, sampleLayout(s, m, hbFont.metrics(s.size)));
		// Control: the box 15% narrower, so a line break moves.
		plannerBroken.set(
			s.id,
			sampleLayout(
				s,
				m,
				hbFont.metrics(s.size),
				0,
				-Math.round(s.maxWidth * 0.15),
			),
		);
	}
	const sceneText: TextTable = {};
	const layouter = recordingLayouter(
		createHarfBuzzLayouter([
			{
				family: FONT_FAMILY,
				weight: FONT_WEIGHT,
				data: await Bun.file(join(ROOT, FONT_PATH)).arrayBuffer(),
			},
		]),
		sceneText,
	);
	{
		// Plan every frame once with the shaper, recording the layouts the candidates will look up.
		const p = new Planner(fourSplitDocument(), { text: layouter });
		for (let n = 0; n < FRAMES; n++) p.frame(n);
		const last = p.frame(FRAMES - 1).ops.find((o) => o.kind === "text");
		const y0 = last?.kind === "text" ? last.glyphs[0]?.y : undefined;
		if (y0 === undefined || Math.abs(y0 - FOUR_SPLIT.captionBox.y) > 1e-6)
			throw new Error(
				`caption first baseline is ${y0}, the bench document expects ${FOUR_SPLIT.captionBox.y}`,
			);
	}

	const refTasks = (suffix: string, delta = 0): BrowserTask[] =>
		TEXT_SAMPLES.map((s) => ({
			id: `ref-${s.id}${suffix}`,
			fn: "textReference",
			args: [s, delta],
			capture: true,
		}));
	const r1 = await runBrowser(ROOT, out, 101, [
		...refTasks(""),
		...refTasks("-ls1", 1),
		...TEXT_SAMPLES.map((s) => ({
			id: `measure-${s.id}`,
			fn: "textMeasure",
			args: [s],
		})),
	]);
	const r2 = await runBrowser(ROOT, out, 102, refTasks(""));
	const refs = new Map<string, TextReference>();
	const refs2 = new Map<string, TextReference>();
	const controls = new Map<string, TextReference>();
	const browserMeasure = new Map<string, MeasuredText>();
	for (const s of TEXT_SAMPLES) {
		refs.set(s.id, r1.tasks[`ref-${s.id}`] as TextReference);
		controls.set(s.id, r1.tasks[`ref-${s.id}-ls1`] as TextReference);
		refs2.set(s.id, r2.tasks[`ref-${s.id}`] as TextReference);
		browserMeasure.set(s.id, r1.tasks[`measure-${s.id}`] as MeasuredText);
	}
	return {
		refs,
		refs2,
		controls,
		planner,
		plannerBroken,
		browserMeasure,
		sceneText,
		refBase: await ffmpegReference(join(out, "ref-base.mkv"), "base"),
		refAlpha: await ffmpegReference(join(out, "ref-alpha.mkv"), "straight"),
		refAlphaPremultiplied: await ffmpegReference(
			join(out, "ref-alpha-premultiplied.mkv"),
			"premultiplied",
		),
	};
}

async function measureCandidate(
	c: Candidate,
	shared: Shared,
	out: string,
): Promise<CandidateReport> {
	const dir = join(out, c);
	await Bun.write(join(dir, ".keep"), "");
	const L = shared.sceneText;
	const render = (
		name: string,
		path: string,
		kind: string,
		options: Record<string, unknown> = {},
	): BrowserTask => ({
		id: name,
		fn: "render",
		args: [name, path, kind, L, options],
	});
	const alphaFiles =
		c === "browser"
			? { webm: `file://${join(ROOT, FIXTURES, `${OVERLAY}.webm`)}` }
			: {
					webm: join(ROOT, FIXTURES, `${OVERLAY}.webm`),
					prores4444: join(out, "overlay-prores.mov"),
					png: join(out, "overlay-png.mov"),
				};
	const textTasks: BrowserTask[] = TEXT_SAMPLES.flatMap((s) => {
		const ref = shared.refs.get(s.id);
		const p = shared.planner.get(s.id);
		if (!ref || !p) throw new Error(`no reference for ${s.id}`);
		const broken = shared.plannerBroken.get(s.id);
		if (!broken) throw new Error(`no broken layout for ${s.id}`);
		const tasks: BrowserTask[] = [
			{
				id: `text-${s.id}`,
				fn: "textRender",
				args: [s, ref.rect.w, ref.rect.h, glyphsToDraw(p.layout)],
			},
			{
				id: `text-broken-${s.id}`,
				fn: "textRender",
				args: [s, ref.rect.w, ref.rect.h, glyphsToDraw(broken.layout)],
			},
		];
		if (c === "skia")
			tasks.push({ id: `measure-${s.id}`, fn: "textMeasure", args: [s] });
		return tasks;
	});
	const go = runner(c);
	const r1 = await go(ROOT, dir, 1, [
		{ id: "alpha-formats", fn: "alphaFormats", args: [alphaFiles] },
		{ id: "fps", fn: "fps", args: [2, L] },
		{ id: "seek", fn: "seek", args: [L] },
		render("preview-1", "preview", "lossless"),
		render("export-1", "export", "h264"),
		render("late-1", "export", "h264", { late: 1 }),
		render("shift-1", "export", "h264", { shiftX: 2 }),
		render("no-alpha-1", "export", "h264", { ignoreAlpha: true }),
		render("export-lossless", "export", "lossless"),
		...(c === "browser"
			? [render("export-cpu", "export", "lossless", { cpu: true })]
			: []),
		render("alpha-base", "export", "lossless", { text: false, overlay: false }),
		render("alpha", "export", "lossless", { text: false }),
		render("alpha-ignored", "export", "lossless", {
			text: false,
			ignoreAlpha: true,
		}),
		...textTasks,
	]);
	await go(ROOT, dir, 2, [
		render("preview-2", "preview", "lossless"),
		render("export-2", "export", "h264"),
	]);

	// Preview vs export, the H1 way.
	const equality = await measureTolerance({
		generate: async (variant, n, ext) => {
			const name = `${variant}-${n}`;
			return join(dir, `${name}.${variant === "preview" ? "mkv" : ext}`);
		},
		ext: "mp4",
		timestampsSec: TIMES,
		base: "preview",
		equivalent: ["export"],
		controls: ["late", "shift", "no-alpha"],
	});

	// Alpha composite against ffmpeg.
	const noiseDiff = (
		await frameDiff(join(dir, "alpha-base.mkv"), shared.refBase, TIMES)
	).summary;
	// Noise: the candidate's decode/colour difference on the same scene without the alpha clip, and ffmpeg's own
	// blending rounding (straight vs premultiplied path).
	const blendNoise = (
		await frameDiff(shared.refAlpha, shared.refAlphaPremultiplied, TIMES)
	).summary;
	const noise = worst([noiseDiff, blendNoise]);
	const alphaTol = deriveTolerance(noise, DEFAULT_MARGINS);
	const composite = (
		await frameDiff(join(dir, "alpha.mkv"), shared.refAlpha, TIMES)
	).summary;
	const noAlphaControl = (
		await frameDiff(join(dir, "alpha-ignored.mkv"), shared.refAlpha, TIMES)
	).summary;

	// Information: preview vs export before encoding, and (browser) Chromium's CPU canvas vs its GPU canvas.
	const preview1 = join(dir, "preview-1.mkv");
	const info: CandidateReport["info"] = {
		exportLosslessVsPreview: (
			await frameDiff(join(dir, "export-lossless.mkv"), preview1, TIMES)
		).summary,
	};
	if (c === "browser")
		info.cpuCanvasVsPreview = (
			await frameDiff(join(dir, "export-cpu.mkv"), preview1, TIMES)
		).summary;

	// Korean text: layout geometry (planner vs DOM) and the candidate's pixels vs the reference image.
	const samples: CandidateReport["korean"]["samples"] = [];
	for (const s of TEXT_SAMPLES) {
		const ref = shared.refs.get(s.id);
		const ref2 = shared.refs2.get(s.id);
		const ctl = shared.controls.get(s.id);
		const p = shared.planner.get(s.id);
		if (!ref || !ref2 || !ctl || !p)
			throw new Error(`missing data for ${s.id}`);
		const refImg = await readCapture(ref);
		const ref2Img = await readCapture(ref2);
		const ctlImg = await readCapture(ctl);
		const img = rgbOf(r1.tasks[`text-${s.id}`] as number[]);
		const brokenImg = rgbOf(r1.tasks[`text-broken-${s.id}`] as number[]);
		const own = (
			c === "browser"
				? shared.browserMeasure.get(s.id)
				: (r1.tasks[`measure-${s.id}`] as MeasuredText)
		) as MeasuredText;
		const ownLayout = sampleLayout(s, tableMeasure(own.widths), own);
		const shift = (x: Uint8Array) =>
			centroidShift(ref, s.lineHeight, refImg, x);
		samples.push({
			id: s.id,
			planner: compareGeometry(ref, p.baseline, p.layout),
			candidateMeasure: compareGeometry(
				ref,
				ownLayout.baseline,
				ownLayout.layout,
			),
			centroidPx: shift(img),
			noisePx: shift(ref2Img),
			controlsPx: {
				"letter-spacing +1px": shift(ctlImg),
				"moved line break": shift(brokenImg),
			},
			image: imageMetrics(refImg, img),
		});
	}
	const centroidTolerance =
		Math.max(...samples.map((x) => x.noisePx)) + THRESHOLDS.glyphDxPx;
	const geometryOk = samples.every(
		(x) =>
			x.planner.lineMismatches === 0 &&
			x.planner.missing === 0 &&
			x.planner.maxDx <= THRESHOLDS.glyphDxPx &&
			Math.abs(x.planner.baselineDelta) <= THRESHOLDS.baselinePx,
	);
	const koreanPass =
		geometryOk &&
		samples.every((x) => x.centroidPx <= centroidTolerance) &&
		samples.every((x) =>
			Object.values(x.controlsPx).every((v) => v > centroidTolerance),
		);

	const fps = r1.tasks.fps as CandidateReport["play"];
	const seek = r1.tasks.seek as CandidateReport["seek"];
	const verdict = {
		play:
			fps.throughput.fps >= THRESHOLDS.fps &&
			fps.paced.late <= THRESHOLDS.lateFrames,
		seek: seek.ms.max <= THRESHOLDS.seekMs,
		equality: equality.ok,
		korean: koreanPass,
		alpha: within(composite, alphaTol) && !within(noAlphaControl, alphaTol),
	};
	const { tasks: _t, ...runtime } = r1 as unknown as Record<string, unknown>;
	return {
		candidate: c,
		runtime,
		alphaFormats: r1.tasks["alpha-formats"] as Record<string, unknown>,
		play: fps,
		seek,
		equality,
		alpha: {
			noise,
			tolerance: alphaTol,
			composite,
			noAlphaControl,
			pass: verdict.alpha,
		},
		korean: {
			samples,
			centroidTolerancePx: centroidTolerance,
			pass: koreanPass,
		},
		info,
		verdict,
		pass: Object.values(verdict).every(Boolean),
	};
}

/** Alpha formats for the Skia candidate's ffmpeg probe (derived from the committed VP9-alpha fixture). */
async function deriveAlphaFormats(out: string) {
	const src = join(ROOT, FIXTURES, `${OVERLAY}.webm`);
	for (const [file, codec] of [
		[
			"overlay-prores.mov",
			["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le"],
		],
		["overlay-png.mov", ["-c:v", "png", "-pix_fmt", "rgba"]],
	] as const) {
		const r = await run([
			FFMPEG,
			"-hide_banner",
			"-v",
			"error",
			"-y",
			"-c:v",
			"libvpx-vp9",
			"-i",
			src,
			...codec,
			join(out, file),
		]);
		if (r.code !== 0) throw new Error(`ffmpeg ${file}: ${r.stderr}`);
	}
}

const fmt = (x: number, d = 1) => x.toFixed(d);

/** One line with every AC-2 number, for the Proof runner (it prefixes PASS/FAIL AC-2). */
export function compactLine(r: CandidateReport): string {
	const k = r.korean.samples;
	const eq = r.equality.pairs.filter((p) => p.role !== "control");
	const ctl = r.equality.pairs.filter((p) => p.role === "control");
	const failed = Object.entries(r.verdict)
		.filter(([, ok]) => !ok)
		.map(([name]) => name);
	// The runner keeps 300 characters of this line.
	return [
		`${r.candidate}${failed.length ? ` misses ${failed.join(",")}` : " ok"}:`,
		`play ${fmt(r.play.throughput.fps)}fps late ${r.play.paced.late}/${r.play.paced.frames};`,
		`seek max ${fmt(r.seek.ms.max)}ms<=${THRESHOLDS.seekMs};`,
		`preview=export ${Math.min(...eq.map((p) => p.summary.minPsnr))}dB>=${r.equality.tolerance.minPsnr} ctl ${ctl.filter((p) => !p.withinTolerance).length}/${ctl.length} out;`,
		`korean breaks ${k.reduce((s, x) => s + x.planner.lineMismatches, 0)} dx ${Math.max(...k.map((x) => x.planner.maxDx))}px img ${Math.max(...k.map((x) => x.centroidPx))}px<=${r.korean.centroidTolerancePx};`,
		`alpha ${r.alpha.composite.minPsnr}dB>=${r.alpha.tolerance.minPsnr} ctl ${r.alpha.noAlphaControl.minPsnr}dB out`,
	].join(" ");
}

async function machine(): Promise<string> {
	const text = async (cmd: string[]) =>
		new TextDecoder().decode((await run(cmd)).stdout).trim();
	return `${await text(["sysctl", "-n", "machdep.cpu.brand_string"])}, macOS ${await text(["sw_vers", "-productVersion"])}`;
}

export function summaryLines(r: CandidateReport): string[] {
	const v = (ok: boolean) => (ok ? "ok" : "FAIL");
	const k = r.korean;
	const worstDx = Math.max(...k.samples.map((x) => x.planner.maxDx));
	const worstBase = Math.max(
		...k.samples.map((x) => Math.abs(x.planner.baselineDelta)),
	);
	const breaks = k.samples.reduce((s, x) => s + x.planner.lineMismatches, 0);
	const worstCentroid = Math.max(...k.samples.map((x) => x.centroidPx));
	const worstImg = Math.min(...k.samples.map((x) => x.image.psnr));
	const weakestControl = Math.min(
		...k.samples.flatMap((x) => Object.values(x.controlsPx)),
	);
	const eqGood = r.equality.pairs.filter((p) => p.role !== "control");
	const eqWorst = Math.min(...eqGood.map((p) => p.summary.minPsnr));
	return [
		`${r.candidate}: play ${v(r.verdict.play)} throughput ${fmt(r.play.throughput.fps)} fps (p95 ${fmt(r.play.throughput.frameMs.p95)} ms/frame), real-time 30 fps late ${r.play.paced.late}/${r.play.paced.frames} (worst ${fmt(r.play.paced.worstLateMs)} ms)`,
		`${r.candidate}: seek ${v(r.verdict.seek)} max ${fmt(r.seek.ms.max)} ms, p95 ${fmt(r.seek.ms.p95)} ms, p50 ${fmt(r.seek.ms.p50)} ms (limit ${THRESHOLDS.seekMs} ms)`,
		`${r.candidate}: equality ${v(r.verdict.equality)} preview vs export min PSNR ${eqWorst} dB; tolerance PSNR >= ${r.equality.tolerance.minPsnr} dB, SSIM >= ${r.equality.tolerance.minSsim}, mean abs <= ${r.equality.tolerance.maxMeanAbs}; controls rejected ${r.equality.pairs.filter((p) => p.role === "control" && !p.withinTolerance).length}/${r.equality.pairs.filter((p) => p.role === "control").length}`,
		`${r.candidate}: korean ${v(r.verdict.korean)} planner (HarfBuzz) vs Chrome HTML: line-break mismatches ${breaks}, glyph dx max ${worstDx} px, baseline max ${worstBase} px; render vs reference image: glyph centroid max ${worstCentroid} px (tolerance ${k.centroidTolerancePx} px, weakest control ${weakestControl} px), min PSNR ${worstImg} dB`,
		`${r.candidate}: alpha ${v(r.verdict.alpha)} composite vs ffmpeg overlay min PSNR ${r.alpha.composite.minPsnr} dB, mean abs ${r.alpha.composite.maxMeanAbs} (tolerance PSNR >= ${r.alpha.tolerance.minPsnr}, mean abs <= ${r.alpha.tolerance.maxMeanAbs}); no-alpha control PSNR ${r.alpha.noAlphaControl.minPsnr} dB`,
	];
}

if (import.meta.main) {
	let out: string | undefined;
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			candidates: { type: "string", default: "browser,skia" },
			require: { type: "string" },
			picked: { type: "boolean", default: false },
			out: { type: "string" },
			keep: { type: "boolean", default: false },
		},
	});
	try {
		if (values.picked) {
			values.candidates = PICKED;
			values.require = PICKED;
		}
		const candidates = (values.candidates ?? "")
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean) as Candidate[];
		for (const c of candidates)
			if (c !== "browser" && c !== "skia")
				throw new Error(`unknown candidate ${c}`);
		out = await mkdtemp(join(tmpdir(), "current-compositor."));
		console.error(`compositor bench: work dir ${out}`);
		await deriveAlphaFormats(out);
		const shared = await prepareShared(out);
		const reports: CandidateReport[] = [];
		for (const c of candidates) {
			const r = await measureCandidate(c, shared, out);
			reports.push(r);
			for (const line of summaryLines(r)) console.log(line);
			console.log(`${c}: AC-2 ${r.pass ? "met" : "not met"}`);
		}
		const report = {
			tool: "compositor-bench/1",
			ffmpeg: await ffmpegVersion(),
			machine: await machine(),
			thresholds: THRESHOLDS,
			fixtures: [...CLIPS.map((c) => `${c}.mp4`), `${OVERLAY}.webm`],
			reports,
		};
		if (values.out)
			await Bun.write(values.out, `${JSON.stringify(report, null, "\t")}\n`);
		if (values.require) {
			const r = reports.find((x) => x.candidate === values.require);
			if (!r) throw new Error(`--require ${values.require} was not measured`);
			console.log(compactLine(r));
			process.exitCode = r.pass ? 0 : 1;
		}
	} catch (e) {
		console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
		process.exitCode = 2;
	} finally {
		if (out && !values.keep && out.includes("current-compositor."))
			await rm(out, { recursive: true, force: true });
		else if (out) console.error(`compositor bench: kept ${out}`);
	}
}
