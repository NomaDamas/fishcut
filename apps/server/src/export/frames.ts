// `frames.render`, the worker side: draws chosen frames of a document with the export's own renderer (renderFrames in
// the hidden Chromium page: the same Planner, the same text table, the same drawPlan), losslessly at the document
// size, and cuts them into one PNG per frame, a contact sheet and a report `frames.json`. Nothing here writes the
// project's exports or touches the document. The folder is written as `<out>.partial-<pid>` and renamed at the end,
// so a cancelled or failed run leaves no folder at its path.

import {
	existsSync,
	mkdirSync,
	readdirSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
	GUIDE_AXES,
	gridLines,
	guidesReport,
	type VideoDocument,
} from "@fishcut/core/document";
import { sha256FileSync } from "@fishcut/core/file-hash";
import { truthy } from "@fishcut/core/kernel";
import { Planner } from "@fishcut/core/planner";
import { playableVisual } from "./export.ts";
import { ffmpeg } from "./ffmpeg.ts";
import {
	FRAMES_REPORT,
	FRAMES_SCHEMA,
	FRAMES_SHEET,
	type FramesFile,
	type FramesReport,
	frameFileName,
	sheetLayout,
} from "./frames-report.ts";
import type { PickedFrame } from "./frames-select.ts";
import { renderFrames } from "./render.ts";
import type { ExportSources } from "./sources.ts";

export interface FramesOptions {
	doc: VideoDocument;
	sources: ExportSources;
	projectDir?: string;
	fontDirs: readonly string[];
	picks: readonly PickedFrame[];
	/** The folder to make (it must not exist). */
	out: string;
	sheet: boolean;
	/** Draw the 안내선 and the 미리보기 격자 over the pictures and the sheet. */
	guides?: boolean;
	revision: number;
	documentHash: string;
	workDir: string;
	derivedDir: string;
	onProgress?: (fraction: number, message: string) => void;
	signal?: AbortSignal;
}

export interface FramesSummary {
	report: FramesReport;
	/** Absolute path of the folder. */
	path: string;
	render_ms: number;
	elapsed_ms: number;
}

/** The preview's own colours of the two (`--guide`, `--grid-line`, apps/web/src/shared/ui/tokens.css). */
const GUIDE_COLOR = "0xFF3D71";
const GRID_COLOR = "0x3DB4FF";

/**
 * ffmpeg `drawbox` filters for the document's 안내선 and 미리보기 격자 on a picture of `width`x`height`: a line in the
 * preview's colour with a dark one beside it, so it shows on bright and dark pictures. `thickness` is in pixels of
 * that picture; a line at the far edge is moved inside it.
 */
export function guideFilters(
	doc: Pick<VideoDocument, "canvas" | "guides" | "grid">,
	width: number,
	height: number,
	thickness: number,
): string[] {
	const lines = GUIDE_AXES.flatMap((axis) => [
		...(doc.grid ? gridLines(doc.grid, axis, doc.canvas) : []).map((at) => ({
			axis,
			at,
			color: GRID_COLOR,
		})),
		// after the grid, so a placed line shows on top of one
		...(doc.guides ?? [])
			.filter((g) => g.axis === axis)
			.map((g) => ({ axis, at: g.at, color: GUIDE_COLOR })),
	]);
	return lines.flatMap(({ axis, at, color: line }) => {
		const [side, canvasSide] =
			axis === "x" ? [width, doc.canvas.width] : [height, doc.canvas.height];
		const from = Math.max(
			0,
			Math.min(
				side - 2 * thickness,
				Math.round((at * side) / canvasSide - thickness / 2),
			),
		);
		return [line, "black"].map((color, i) => {
			const start = from + i * thickness;
			const box =
				axis === "x"
					? `x=${start}:y=0:w=${thickness}:h=ih`
					: `x=0:y=${start}:w=iw:h=${thickness}`;
			return `drawbox=${box}:color=${color}:t=fill`;
		});
	});
}

export async function renderFrameFiles(
	o: FramesOptions,
): Promise<FramesSummary> {
	const t0 = performance.now();
	const progress = o.onProgress ?? (() => {});
	const check = () => {
		if (o.signal?.aborted) throw new Error("frames cancelled");
	};
	if (o.picks.length === 0) throw new Error("no frames to draw");
	if (existsSync(o.out)) throw new Error(`${basename(o.out)} already exists`);
	const partial = `${o.out}.partial-${process.pid}`;
	const { width, height, fps } = o.doc.canvas;
	mkdirSync(o.workDir, { recursive: true });
	rmSync(partial, { recursive: true, force: true });
	try {
		progress(0, "영상 준비하는 중");
		const visual = await playableVisual(
			o.sources.visual,
			o.derivedDir,
			o.signal,
		);
		check();
		const lossless = join(o.workDir, "frames.mkv");
		const render = await renderFrames({
			doc: o.doc,
			sources: visual,
			...truthy({ projectDir: o.projectDir, signal: o.signal }),
			fontDirs: o.fontDirs,
			mode: "export",
			kind: "lossless",
			out: lossless,
			frames: o.picks.map((p) => p.frame),
			boxes: true,
			workDir: o.workDir,
			onProgress: (done, total) =>
				progress(
					0.05 + 0.8 * (done / Math.max(1, total)),
					`프레임 ${done}/${total}`,
				),
		});
		check();

		progress(0.88, "파일 쓰는 중");
		const raw = join(o.workDir, "raw");
		mkdirSync(raw, { recursive: true });
		// one picture per drawn frame, in the order they were drawn
		const overlay = o.guides
			? guideFilters(
					o.doc,
					width,
					height,
					Math.max(1, Math.round(Math.max(width, height) / 960)),
				)
			: [];
		await ffmpeg(
			[
				"-i",
				lossless,
				"-fps_mode",
				"passthrough",
				...(overlay.length > 0 ? ["-vf", overlay.join(",")] : []),
				join(raw, "%04d.png"),
			],
			"frame files",
		);
		const drawn = readdirSync(raw)
			.filter((f) => f.endsWith(".png"))
			.sort();
		if (drawn.length !== o.picks.length)
			throw new Error(
				`the renderer drew ${drawn.length} frames, ${o.picks.length} were asked`,
			);
		mkdirSync(partial, { recursive: true });
		let sheet: FramesReport["sheet"] = null;
		if (o.sheet) {
			progress(0.95, "시트 만드는 중");
			const grid = sheetLayout(width, height, o.picks.length);
			const file = join(partial, FRAMES_SHEET);
			// the sheet's pictures are small: its lines are drawn after scaling, from the clean pictures
			const clean = o.guides ? join(o.workDir, "clean") : raw;
			if (o.guides) {
				mkdirSync(clean, { recursive: true });
				await ffmpeg(
					["-i", lossless, "-fps_mode", "passthrough", join(clean, "%04d.png")],
					"sheet pictures",
				);
			}
			const lines = o.guides
				? guideFilters(o.doc, grid.thumbWidth, grid.thumbHeight, 1)
				: [];
			await ffmpeg(
				[
					"-framerate",
					"1",
					"-i",
					join(clean, "%04d.png"),
					"-vf",
					[
						`scale=${grid.thumbWidth}:${grid.thumbHeight}:flags=lanczos`,
						...lines,
						`tile=${grid.columns}x${grid.rows}:padding=6:margin=6:color=0x202020`,
					].join(","),
					"-frames:v",
					"1",
					file,
				],
				"sheet",
			);
			sheet = {
				file: FRAMES_SHEET,
				sha256: sha256FileSync(file),
				columns: grid.columns,
				rows: grid.rows,
				thumb_width: grid.thumbWidth,
				thumb_height: grid.thumbHeight,
			};
		}
		const frames: FramesFile[] = o.picks.map((p, i) => {
			const file = frameFileName(i, p.time_us);
			renameSync(join(raw, drawn[i] as string), join(partial, file));
			return {
				file,
				frame: p.frame,
				time_us: p.time_us,
				sha256: sha256FileSync(join(partial, file)),
				picks: p.picks,
				boxes: render.boxes?.[i] ?? [],
			};
		});
		check();

		const report: FramesReport = {
			schema: FRAMES_SCHEMA,
			version: 1,
			name: o.doc.name,
			revision: o.revision,
			document_hash: o.documentHash,
			width,
			height,
			fps,
			duration_us: new Planner(o.doc).duration,
			frames,
			sheet,
			electron: render.electron,
			chrome: render.chrome,
			missing_luts: render.missing_luts,
			...(o.doc.guides || o.doc.grid ? { guides: guidesReport(o.doc) } : {}),
			...(o.guides ? { guides_drawn: true as const } : {}),
		};
		writeFileSync(
			join(partial, FRAMES_REPORT),
			`${JSON.stringify(report, null, 2)}\n`,
		);
		if (existsSync(o.out)) throw new Error(`${basename(o.out)} already exists`);
		renameSync(partial, o.out);
		progress(1, "끝");
		return {
			report,
			path: o.out,
			render_ms: render.ms,
			elapsed_ms: Math.round(performance.now() - t0),
		};
	} finally {
		rmSync(partial, { recursive: true, force: true });
	}
}
