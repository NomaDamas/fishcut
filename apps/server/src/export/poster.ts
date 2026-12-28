// 프로젝트 포스터 (#1957), the worker side: draws ONE frame of a document with the export's renderer (renderFrames in the
// hidden Chromium page: the same planner, text table and drawPlan as preview and export), losslessly at the document
// size, then scales it to POSTER_WIDTH and writes a JPEG where the daemon says (its data folder). A frame of one flat
// colour (nothing drawn at that moment, or all of it covered by one colour) is reported as blank and no picture is kept,
// so the card keeps the poster it had. The lossless frame is RGB (`gbrp`), so a flat frame is exactly flat: the test
// reads every colour channel, and a dark or low-contrast scene, or two colours of the same brightness, is not flat. Nothing here reads a document from disk or writes a project or CapCut draft
// folder: scratch files go to the work folder, which the caller removes. A simple full-canvas video frame uses a direct
// FFmpeg path and keeps Chromium for compositions that need it.
import {
	mkdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { VideoDocument } from "@fishcut/core/document";
import { truthy } from "@fishcut/core/kernel";
import {
	type FramePlan,
	Planner,
	type TextLayouter,
} from "@fishcut/core/planner";
import { playableVisual } from "./export.ts";
import { ffmpeg } from "./ffmpeg.ts";
import { renderFrames } from "./render.ts";
import type { ExportSources } from "./sources.ts";

/** Width of the poster JPEG: a 모든 영상 card is about 180 CSS px wide, so this stays sharp at 2x. */
export const POSTER_WIDTH = 360;
/** The blank test reads the frame at this size, three bytes (R, G, B) per pixel. */
const PROBE = { width: 90, height: 160 } as const;
/** A frame whose probe pixels differ by at most this much (of 255) in every channel is one flat colour (agent-made: a
 *  flat lossless frame differs by 0; 2 leaves room for scaling rounding and nothing more). */
export const BLANK_SPREAD = 2;

export interface PosterOptions {
	doc: VideoDocument;
	sources: ExportSources["visual"];
	projectDir?: string;
	fontDirs: readonly string[];
	/** The output frame to draw (core `posterFrame`). */
	frame: number;
	/** The JPEG to write. */
	out: string;
	workDir: string;
	derivedDir: string;
	signal?: AbortSignal;
}

export interface PosterResult {
	/** One flat colour: no file was written. */
	blank: boolean;
	bytes: number;
	render_ms: number;
}

/** The largest spread (lightest minus darkest) of any channel of packed 8-bit RGB samples. */
export function colourSpread(rgb: Uint8Array): number {
	if (rgb.length < 3) return 0;
	const lo = [255, 255, 255];
	const hi = [0, 0, 0];
	for (let i = 0; i + 2 < rgb.length; i += 3)
		for (let c = 0; c < 3; c++) {
			const v = rgb[i + c] as number;
			if (v < (lo[c] as number)) lo[c] = v;
			if (v > (hi[c] as number)) hi[c] = v;
		}
	return Math.max(...hi.map((h, c) => h - (lo[c] as number)));
}

/** Thrown out of the planner at the first text of the frame: words are drawn by the compositor, with its fonts. */
class FrameHasText extends Error {}

const refuseText: TextLayouter = () => {
	throw new FrameHasText();
};

/** A poster can skip Chromium when the frame is one opaque, untransformed video covering the canvas. */
function simpleVideoFrame(
	doc: VideoDocument,
	frame: number,
	sources: ExportSources["visual"],
): { file: string; seconds: number } | undefined {
	let plan: FramePlan;
	try {
		plan = new Planner(doc, { text: refuseText }).frame(frame);
	} catch (error) {
		if (error instanceof FrameHasText) return;
		throw error;
	}
	const op = plan.ops[0];
	if (!op || plan.ops.length !== 1 || op.kind !== "video") return;
	const video = op;
	if (
		video.alpha ||
		video.opacity !== 1 ||
		video.dst.x !== 0 ||
		video.dst.y !== 0 ||
		video.dst.w !== doc.canvas.width ||
		video.dst.h !== doc.canvas.height ||
		video.matrix ||
		video.clip ||
		video.world_clip ||
		video.world_clip_matrix ||
		video.inner_clips ||
		video.blend ||
		video.adjust ||
		video.mask ||
		video.chroma ||
		video.samples ||
		video.blur ||
		video.backdropBounds
	)
		return;
	const source = sources[video.source];
	if (source?.kind !== "video") return;
	return { file: source.file, seconds: video.source_us / 1e6 };
}

async function fastPoster(
	o: PosterOptions,
	visual: ExportSources["visual"],
): Promise<PosterResult | undefined> {
	const source = simpleVideoFrame(o.doc, o.frame, visual);
	if (!source) return;
	const started = performance.now();
	const temp = join(o.workDir, "poster.fast.jpg");
	try {
		const jpeg = await ffmpeg(
			[
				"-i",
				source.file,
				"-ss",
				String(source.seconds),
				"-frames:v",
				"1",
				"-vf",
				`scale=${POSTER_WIDTH}:-2:flags=lanczos`,
				"-q:v",
				"4",
				"-update",
				"1",
				"-f",
				"image2",
				"pipe:1",
			],
			"poster fast JPEG",
		);
		writeFileSync(temp, jpeg);
		const rgb = await ffmpeg(
			[
				"-i",
				temp,
				"-frames:v",
				"1",
				"-vf",
				`scale=${PROBE.width}:${PROBE.height}:flags=area,format=rgb24`,
				"-f",
				"rawvideo",
				"pipe:1",
			],
			"poster fast blank test",
		);
		const render_ms = Math.round(performance.now() - started);
		if (colourSpread(rgb) <= BLANK_SPREAD)
			return { blank: true, bytes: 0, render_ms };
		renameSync(temp, o.out);
		return { blank: false, bytes: statSync(o.out).size, render_ms };
	} finally {
		rmSync(temp, { force: true });
	}
}

export async function renderPoster(o: PosterOptions): Promise<PosterResult> {
	mkdirSync(o.workDir, { recursive: true });
	const visual = await playableVisual(o.sources, o.derivedDir, o.signal);
	const lossless = join(o.workDir, "poster.mkv");
	const posterHeight = Math.max(
		2,
		Math.round((POSTER_WIDTH * o.doc.canvas.height) / o.doc.canvas.width / 2) *
			2,
	);
	const fast = await fastPoster(o, visual);
	if (fast) return fast;
	const render = await renderFrames({
		doc: o.doc,
		sources: visual,
		...truthy({ projectDir: o.projectDir, signal: o.signal }),
		fontDirs: o.fontDirs,
		mode: "export",
		kind: "lossless",
		out: lossless,
		frames: [o.frame],
		size: { width: POSTER_WIDTH, height: posterHeight },
		workDir: o.workDir,
	});
	const rgb = await ffmpeg(
		[
			"-i",
			lossless,
			"-frames:v",
			"1",
			"-vf",
			`scale=${PROBE.width}:${PROBE.height}:flags=area,format=rgb24`,
			"-f",
			"rawvideo",
			"pipe:1",
		],
		"poster blank test",
	);
	if (colourSpread(rgb) <= BLANK_SPREAD)
		return { blank: true, bytes: 0, render_ms: render.ms };
	try {
		await ffmpeg(
			[
				"-i",
				lossless,
				"-frames:v",
				"1",
				"-vf",
				`scale=${POSTER_WIDTH}:-2:flags=lanczos`,
				"-q:v",
				"4",
				"-update",
				"1",
				"-f",
				"image2",
				o.out,
			],
			"poster JPEG",
		);
	} catch (error) {
		rmSync(o.out, { force: true });
		throw error;
	}
	return { blank: false, bytes: statSync(o.out).size, render_ms: render.ms };
}
