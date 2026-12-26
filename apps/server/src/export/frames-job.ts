// `frames.render`: the daemon side (params checked against the open document, the folder named) and the worker side.
// The job draws chosen frames of the document with the export's renderer and writes picture files, a contact sheet and
// a report into a folder inside the project (default `review/frames-r<revision>-<hash8>`, then `-2`, `-3`...; a
// folder that is there is never written into). It is not an export and not an edit: the document and its history stay
// as they are, no line goes to `exports.jsonl`, and the stage gates do not name it (stage-rules.json), so it works on
// any project at any stage. The report and the sheet are the evidence of the `visual_check` stage.
import { existsSync, rmSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { hashDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { apiError, badParams } from "../errors.ts";
import { inside, only, outputInside } from "../job-params.ts";
import type { JobType } from "../jobs.ts";
import type { WorkerJob } from "../worker.ts";
import { missingFonts, renderFrameCount } from "./export-job.ts";
import { fontDirs } from "./fonts.ts";
import {
	FRAMES_REPORT,
	FRAMES_SHEET,
	type FramesReport,
} from "./frames-report.ts";
import {
	type FrameRequest,
	FrameSelectError,
	MAX_FRAMES,
	pickFrames,
} from "./frames-select.ts";
import { exportSources, projectFile, refusingSources } from "./sources.ts";

export const FRAMES_DIR = "review";

const posix = (p: string) => p.split(sep).join("/");

function uintList(value: unknown, what: string): number[] | undefined {
	if (value === undefined) return undefined;
	if (
		!Array.isArray(value) ||
		value.length === 0 ||
		!value.every(
			(v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0,
		)
	)
		throw badParams(
			`params.${what} must be a non-empty list of non-negative integers (µs)`,
		);
	return value as number[];
}

export const framesJob: JobType = {
	type: "frames.render",
	description: `Draw chosen frames of the document with the export's renderer into picture files, a contact sheet and a report in a project folder (params, all optional: at_us (list of timeline times, µs), segments (true: the middle of each 조각 on the screen track and the first and last frame; the default when no time is asked), every_us (one frame every this many µs), out (portable folder path in the project, must not exist; default ${FRAMES_DIR}/frames-r<revision>-<hash8>), sheet (false: no contact sheet), guides (true: draw the guide lines and the grid over the pictures and the sheet; those are not visual_check evidence); at most ${MAX_FRAMES} frames). Not an edit and not an export: the document, its history and exports.jsonl stay as they are`,
	prepare(project, params) {
		only(params, ["at_us", "segments", "every_us", "out", "sheet", "guides"]);
		const at = uintList(params.at_us, "at_us");
		const every = params.every_us;
		if (
			every !== undefined &&
			(typeof every !== "number" || !Number.isSafeInteger(every) || every <= 0)
		)
			throw badParams("params.every_us must be a positive integer (µs)");
		for (const key of ["segments", "sheet", "guides"] as const)
			if (params[key] !== undefined && typeof params[key] !== "boolean")
				throw badParams(`params.${key} must be true or false`);
		const request: FrameRequest = {
			...(at ? { at_us: at } : {}),
			...(typeof every === "number" ? { every_us: every } : {}),
			segments:
				params.segments === true ||
				(at === undefined && every === undefined && params.segments !== false),
		};
		const doc = project.doc;
		if (renderFrameCount(doc, doc.canvas.fps, "frames") === 0)
			throw apiError(
				422,
				"empty_document",
				"the document has no segments to draw",
				{ next: ["commands"] },
			);
		const guides = params.guides === true;
		const lined = Boolean(doc.guides || doc.grid);
		if (guides && !lined)
			throw badParams(
				"params.guides draws the guide lines and the grid, and this project has neither: add one (guides add, guides grid) or leave guides out",
			);
		const revision = project.revision;
		const documentHash = hashDocument(doc);
		let picks: ReturnType<typeof pickFrames>;
		try {
			picks = pickFrames(doc, request);
		} catch (error) {
			if (error instanceof FrameSelectError)
				throw apiError(
					error.code === "no_screen_track" ? 422 : 400,
					error.code,
					error.message,
				);
			throw error;
		}
		if (picks.length === 0)
			throw badParams("no frames asked: give at_us, every_us or segments");
		const named = params.out;
		if (named !== undefined && typeof named !== "string")
			throw badParams("params.out must be a folder path");
		let rel: string;
		if (named !== undefined) {
			rel = posix(relative(project.dir, inside(project, named, "out")));
			if (existsSync(resolve(project.dir, rel)))
				throw apiError(
					409,
					"exists",
					`${rel} already exists: frames never write into a folder that is there, name another with --out`,
				);
		} else {
			const stem = `${FRAMES_DIR}/frames-r${revision}-${documentHash.slice(0, 8)}`;
			rel = stem;
			for (let i = 2; existsSync(resolve(project.dir, rel)); i++)
				rel = `${stem}-${i}`;
		}
		const out = resolve(project.dir, rel);
		outputInside(project, out);
		// pictures only: the sound a draft names is not read, so a missing sound file does not stop a visual check
		const sources = refusingSources(() =>
			exportSources(
				doc,
				(m) =>
					m.kind === "video" || m.kind === "image"
						? projectFile(project.dir, m)
						: "",
				{ video: true },
			),
		);
		const dirs = fontDirs(project.dir);
		const missing = missingFonts(doc, dirs);
		if (missing.length > 0)
			throw apiError(
				422,
				"font_missing",
				`no font file for ${missing.join(", ")}: put <Family>-<Style>.otf files in ${join(project.dir, "fonts")}`,
			);
		const sheet = params.sheet !== false;
		return {
			worker: {
				doc: doc as unknown as Json,
				sources: sources as unknown as Json,
				project_dir: project.dir,
				font_dirs: dirs,
				picks: picks as unknown as Json,
				out,
				sheet,
				guides,
				revision,
				document_hash: documentHash,
			},
			requiresOpenProject: false,
			finish(_target, result) {
				const { report, render_ms, elapsed_ms } = result as unknown as {
					report: FramesReport;
					render_ms: number;
					elapsed_ms: number;
				};
				if (!existsSync(join(out, FRAMES_REPORT)))
					throw new Error(`the worker reported ${rel} but it is missing`);
				const files = report.frames.map((f) => `${rel}/${f.file}`);
				const sheetFile = report.sheet ? `${rel}/${FRAMES_SHEET}` : null;
				return {
					path: rel,
					file: out,
					report: `${rel}/${FRAMES_REPORT}`,
					sheet: sheetFile,
					files,
					// what `stage done visual_check --evidence` takes: the report names every picture by sha256.
					// Pictures with lines drawn over them are not what the export shows: none
					...(guides
						? { guides_drawn: true }
						: {
								evidence: [
									`${rel}/${FRAMES_REPORT}`,
									...(sheetFile ? [sheetFile] : files),
								],
							}),
					frames: report.frames.length,
					width: report.width,
					height: report.height,
					revision,
					document_hash: documentHash,
					render_ms,
					elapsed_ms,
					// where each segment landed, for lining edges up on the guide lines: only a project that has lines.
					// Last: it is long, and the built-in Pi's reader cuts an answer off at its budget
					...(lined
						? {
								pictures: report.frames.map((f) => ({
									time_us: f.time_us,
									boxes: f.boxes,
								})),
							}
						: {}),
				} as unknown as Json;
			},
		};
	},
};

export const framesWorkerJob: WorkerJob = {
	type: "frames.render",
	async run(params, ctx) {
		const work = join(ctx.dataDir, "tmp", `frames-${ctx.jobId}`);
		try {
			const { renderFrameFiles: draw } = await import("./frames.ts");
			const summary = await draw({
				doc: params.doc as unknown as Parameters<typeof draw>[0]["doc"],
				sources: params.sources as unknown as Parameters<
					typeof draw
				>[0]["sources"],
				...(typeof params.project_dir === "string"
					? { projectDir: params.project_dir }
					: {}),
				fontDirs: params.font_dirs as string[],
				picks: params.picks as unknown as Parameters<typeof draw>[0]["picks"],
				out: params.out as string,
				sheet: params.sheet === true,
				guides: params.guides === true,
				revision: params.revision as number,
				documentHash: params.document_hash as string,
				workDir: work,
				derivedDir: join(ctx.dataDir, "cache", "derived"),
				onProgress: (f, m) => ctx.progress(f, m),
				signal: ctx.signal,
			});
			return {
				report: summary.report,
				render_ms: summary.render_ms,
				elapsed_ms: summary.elapsed_ms,
			} as unknown as Json;
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	},
};
