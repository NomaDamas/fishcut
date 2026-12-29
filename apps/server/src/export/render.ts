// Draws document frames in the hidden Chromium renderer (page/) and encodes them with ffmpeg. Runs in a job's
// worker process (or in a Proof check). The text layout is computed here with HarfBuzz through the planner
// (recordingLayouter) and handed to the page as a table, so the page plans exactly what the worker planned.
import {
	copyFileSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { documentLutPaths } from "@fishcut/core/compositor";
import { hashDocument, type VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { truthy } from "@fishcut/core/kernel";
import {
	layoutBlock,
	Planner,
	recordingLayouter,
	requiresTextLayout,
	type TextLayouter,
	type TextTable,
} from "@fishcut/core/planner";
import {
	type HarfBuzzFont,
	loadHarfBuzzFont,
} from "@fishcut/core/planner/harfbuzz";
import { type ErrorBody, errorBody } from "@fishcut/core/protocol";
import { exportSize } from "@fishcut/core/protocol/export-settings";
import { asFailure } from "@fishcut/core/protocol/failure";
import { safeExternalTail } from "@fishcut/core/providers";
import { resolveLookup } from "../project-lut.ts";
import { findElectron } from "./electron.ts";
import { type FontFile, pickFont, scanFonts } from "./fonts.ts";
import type {
	PageFaults,
	PageJob,
	PageResult,
	PageSource,
} from "./page/page.ts";

const PAGE_DIR = join(import.meta.dir, "page");

export interface RenderOptions {
	doc: VideoDocument;
	/** Committed daemon revision. Preview and export use the same revision identity when available. */
	documentRevision?: string;
	/** Asset id -> file and how to decode it (every video/image asset a visible segment shows). */
	sources: Record<string, PageSource>;
	projectDir?: string;
	fontDirs: readonly string[];
	mode: "export" | "preview";
	/** encoded: the export file (`video` says the codec, size and container, `audio` copied in); lossless: FFV1
	 *  Matroska at the document size (preview capture). */
	kind: "encoded" | "lossless";
	out: string;
	/** Encoded audio (m4a) to mux, encoded only. */
	audio?: string;
	/** The export encode (kind encoded). Default: H.264 crf 18 yuv420p at the document size in mp4. */
	video?: VideoEncode;
	preset?: string;
	/** Output frames to draw (default: every frame of the document). */
	frames?: number[];
	/** Also return where each segment landed on every drawn frame (`boxes` of the result). */
	boxes?: boolean;
	/** Broken renders for tolerance controls (never set by the export job). */
	faults?: PageFaults;
	/** Explicit draw size for a thumbnail capture. The planner stays in document units and the page scales to this size. */
	size?: { width: number; height: number };
	/** Scratch folder for the page bundle, the job file and the Electron profile. */
	workDir: string;
	onProgress?: (done: number, total: number) => void;
	signal?: AbortSignal;
}

/** How main.cjs encodes the drawn frames: ffmpeg encoder + its arguments, output size, container, and a constant rate
 *  factor or a target bitrate (neither: the codec fixes its rate). An output larger than the default export size
 *  (`exportSize(canvas, null)`) is drawn at that size (`drawSize`); a smaller one is drawn at the document size and
 *  scaled down by ffmpeg (lanczos). */
export interface VideoEncode {
	encoder: string;
	args: string[];
	width: number;
	height: number;
	container: "mp4" | "mov";
	crf?: number;
	kbps?: number;
	/** The codec keeps transparency: the page draws on a clear canvas instead of the document background. */
	alpha?: boolean;
}

/** A font file the page must load, for one family and weight the document asks for. */
interface UsedFont {
	family: string;
	weight: number;
	file: string;
}

export interface RenderResult extends PageResult {
	electron: string;
	chrome: string;
	fonts: UsedFont[];
	/** Colour lookups (필터, LUT) the document names that are missing from the project or CapCut cache or cannot be read: drawn without them. */
	missing_luts: string[];
}

/**
 * The pixel size the page draws the frames at. An encoded export larger than the document's own export size is drawn
 * at the output size, so a clip's own pixels and the glyphs and edges of text and shapes come out at that density
 * (#2207); layout stays in document units, the page scales the plan (`scalePlan`). Everything else is drawn at the
 * document size: lossless captures (preview, poster, frames), an export of the document's size (the size an odd
 * canvas rounds to included), and a smaller one, which ffmpeg scales down with lanczos from the larger drawing.
 */
export function drawSize(
	doc: VideoDocument,
	kind: RenderOptions["kind"],
	video: Pick<VideoEncode, "width" | "height"> | undefined,
	size?: RenderOptions["size"],
): { width: number; height: number } {
	const { width, height } = doc.canvas;
	if (size) return size;
	if (kind !== "encoded" || !video) return { width, height };
	const base = exportSize(doc.canvas, null);
	return video.width > base.width || video.height > base.height
		? { width: video.width, height: video.height }
		: { width, height };
}

/** A HarfBuzz layouter over font files that remembers which file each (family, weight) request used. */
export function fontLayouter(fonts: readonly FontFile[]): {
	layouter: TextLayouter;
	used: Map<string, UsedFont>;
} {
	const loaded = new Map<string, HarfBuzzFont>();
	const used = new Map<string, UsedFont>();
	const layouter: TextLayouter = (r) => {
		const f = pickFont(fonts, r.family, r.weight);
		if (!f)
			throw new Error(
				`no font file for family "${r.family}" (put <Family>-<Style>.otf in the project's fonts/ folder)`,
			);
		let font = loaded.get(f.file);
		if (!font) {
			font = loadHarfBuzzFont(readFileSync(f.file));
			loaded.set(f.file, font);
		}
		used.set(`${r.family}#${r.weight}`, {
			family: r.family,
			weight: r.weight,
			file: f.file,
		});
		return layoutBlock(r, font.measure(r.size), font.metrics(r.size));
	};
	return { layouter, used };
}

/** Plans the frames once here to collect the text layout table and the fonts the page must load. */
export function textTable(
	doc: VideoDocument,
	fontDirs: readonly string[],
	frames: readonly number[],
	late = 0,
): { table: TextTable; fonts: RenderResult["fonts"] } {
	// Only explicit no-text planner metadata permits this shortcut. Text/placeholder/unknown kinds
	// retain the original all-frame collection, including animated visibility and fault frames.
	if (!requiresTextLayout(doc)) return { table: {}, fonts: [] };
	const { layouter, used } = fontLayouter(scanFonts(fontDirs));
	const table: TextTable = {};
	const planner = new Planner(doc, {
		text: recordingLayouter(layouter, table),
	});
	const last = Math.max(0, planner.frames - 1);
	for (const k of frames) planner.frame(Math.min(last, k + late));
	return { table, fonts: [...used.values()] };
}

/** Bundles page.ts into a folder with index.html (about 50 ms; a render's work folder is its own). */
async function bundlePage(dir: string): Promise<string> {
	mkdirSync(dir, { recursive: true });
	const r = await Bun.build({
		entrypoints: [join(PAGE_DIR, "page.ts")],
		outdir: dir,
		target: "browser",
		naming: "page.js",
	});
	if (!r.success)
		throw new Error(
			`renderer page bundle failed: ${r.logs.map(String).join("\n")}`,
		);
	const html = join(dir, "index.html");
	copyFileSync(join(PAGE_DIR, "index.html"), html);
	return html;
}

/** A render that failed, with the parts the renderer page or the encoder gave (`failureOf` reads `body`). */
export class RenderError extends Error {
	constructor(
		message: string,
		readonly body?: ErrorBody,
	) {
		super(message);
		this.name = "RenderError";
	}
}

export async function renderFrames(o: RenderOptions): Promise<RenderResult> {
	const planner = new Planner(o.doc);
	const frames =
		o.frames ?? Array.from({ length: planner.frames }, (_, k) => k);
	if (frames.length === 0)
		throw new Error("the document has no frames (empty timeline)");
	const { table, fonts } = textTable(
		o.doc,
		o.fontDirs,
		frames,
		o.faults?.late_frames ?? 0,
	);
	// colour lookups: the document names them relative to CapCut's User Data folder; they are found here, on this Mac
	const luts: Record<string, string> = {};
	const missingLuts: string[] = [];
	for (const path of documentLutPaths(o.doc)) {
		const file = resolveLookup(o.projectDir, path);
		if (file) luts[path] = file;
		else missingLuts.push(path);
	}
	mkdirSync(o.workDir, { recursive: true });
	const html = await bundlePage(join(o.workDir, "page"));
	const size = drawSize(o.doc, o.kind, o.video, o.size);
	const renderCacheSocket = process.env.FISHCUT_RENDER_SOCKET?.trim();
	const renderCache = renderCacheSocket
		? {
				socket: renderCacheSocket,
				document_revision: o.documentRevision ?? hashDocument(o.doc),
				font_fingerprint: JSON.stringify(
					fonts
						.map(({ family, weight, file }) => [family, weight, file])
						.sort(([a], [b]) => String(a).localeCompare(String(b))),
				),
				lut_fingerprint: JSON.stringify(
					Object.entries(luts).sort(([a], [b]) => a.localeCompare(b)),
				),
				clip_fingerprint: "none",
				effect_fingerprint: "none",
				keyframe_fingerprint: "none",
				global_settings_fingerprint: "none",
				coverage_fingerprint: "none",
				renderer_version: "web-compositor-v1",
				backend: "chromium",
			}
		: undefined;
	const page: PageJob = {
		doc: o.doc,
		table,
		fonts,
		sources: o.sources,
		...(Object.keys(luts).length > 0 ? { luts } : {}),
		frames,
		mode: o.mode,
		native_handoff_dir: join(o.workDir, "native-handoffs"),
		...(process.env.FISHCUT_NATIVE_VIDEO === "1" ? { native_video: true } : {}),
		...(process.env.FISHCUT_NATIVE_VALIDATION === "quality"
			? { native_validation: { min_psnr_db: 34, max_mean_abs: 1 } }
			: {}),
		...(renderCache ? { render_cache: renderCache } : {}),
		// absent: the document size (the page draws the plan as the planner made it)
		...(size.width !== o.doc.canvas.width || size.height !== o.doc.canvas.height
			? { size }
			: {}),
		...truthy({ alpha: o.video?.alpha, faults: o.faults, boxes: o.boxes }),
	};
	const jobFile = join(o.workDir, `render-${process.pid}-${Date.now()}.json`);
	writeFileSync(
		jobFile,
		JSON.stringify({
			html,
			page,
			encoder: {
				ffmpeg: FFMPEG,
				kind: o.kind,
				out: o.out,
				// the size of the frames the page sends: what ffmpeg reads from the pipe
				width: size.width,
				height: size.height,
				fps: o.doc.canvas.fps,
				...truthy({ audio: o.audio, preset: o.preset }),
				video: o.video ?? {
					encoder: "libx264",
					args: ["-pix_fmt", "yuv420p"],
					width: o.doc.canvas.width,
					height: o.doc.canvas.height,
					container: "mp4",
					crf: 18,
				},
			},
		}),
	);
	const profile = join(o.workDir, `electron-profile-${process.pid}`);
	const proc = Bun.spawn(
		[
			findElectron(),
			`--user-data-dir=${profile}`,
			join(PAGE_DIR, "main.cjs"),
			jobFile,
		],
		{ stdin: "pipe", stdout: "pipe", stderr: "pipe" },
	);
	// TERM lets main.cjs kill ffmpeg first; KILL if it does not go.
	const kill = () => {
		proc.kill("SIGTERM");
		setTimeout(() => {
			if (proc.exitCode === null) proc.kill("SIGKILL");
		}, 3000).unref();
	};
	o.signal?.addEventListener("abort", kill, { once: true });
	if (o.signal?.aborted) kill();
	const stderr = new Response(proc.stderr).text();
	let result: RenderResult | undefined;
	let failure: string | undefined;
	let body: ErrorBody | undefined;
	try {
		let buffer = "";
		const decoder = new TextDecoder();
		for await (const chunk of proc.stdout) {
			buffer += decoder.decode(chunk, { stream: true });
			let nl = buffer.indexOf("\n");
			while (nl >= 0) {
				const line = buffer.slice(0, nl).trim();
				buffer = buffer.slice(nl + 1);
				nl = buffer.indexOf("\n");
				if (!line.startsWith('{"fc"')) continue;
				const msg = JSON.parse(line) as {
					fc: string;
					done?: number;
					total?: number;
					result?: PageResult & { electron: string; chrome: string };
					message?: string;
					failure?: unknown;
				};
				if (msg.fc === "progress")
					o.onProgress?.(msg.done ?? 0, msg.total ?? 0);
				else if (msg.fc === "result" && msg.result)
					result = {
						...msg.result,
						fonts,
						missing_luts: [
							...missingLuts,
							...(msg.result.unreadable_luts ?? []).map((l) => l.path),
						],
					};
				else if (msg.fc === "error") {
					failure = msg.message ?? "renderer error";
					body = asFailure(msg.failure);
				}
			}
		}
		const code = await proc.exited;
		if (o.signal?.aborted) throw new Error("render cancelled");
		if (failure) throw new RenderError(failure, body);
		if (!result) {
			const said = safeExternalTail(await stderr, 3, 500);
			const message = `renderer exited ${code}${proc.signalCode ? ` (${proc.signalCode})` : ""} without a result: ${said || "it wrote no reason"}`;
			throw new RenderError(
				message,
				errorBody("renderer_exited", message, {
					details: {
						step: "renderer",
						exit_code: code,
						...truthy({ signal: proc.signalCode, stderr: said }),
					},
				}),
			);
		}
		return result;
	} finally {
		o.signal?.removeEventListener("abort", kill);
		if (proc.exitCode === null) {
			kill();
			await proc.exited;
		}
		rmSync(profile, { recursive: true, force: true });
		rmSync(jobFile, { force: true });
	}
}
