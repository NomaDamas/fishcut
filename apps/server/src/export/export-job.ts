// `export.render`: the daemon side (params and export settings checked against the open document and this machine's
// ffmpeg, the export record) and the worker side (exportVideo in the job's worker process). An export is not an edit:
// the result is a file (in the workspace's result folder or the folder the person picked, 저장 위치) and one line in
// `<project>/.fishcut/exports.jsonl`, and the document and its history stay as they are. The record's paths are
// project-relative for files in the project and absolute for files in a picked folder outside it.
import { appendFileSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import {
	allTracks,
	documentDuration,
	FRAME_RATES,
	hashDocument,
	segmentDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { isPortablePath, type Json } from "@fishcut/core/kernel";
import {
	type Fps,
	frameCount,
	isFrameRateRenderable,
} from "@fishcut/core/planner";
import {
	codecById,
	coverFileOf,
	EXPORT_AUDIO_FILES,
	EXPORT_BITRATES,
	EXPORT_CODECS,
	EXPORT_CONTAINERS,
	EXPORT_RESOLUTIONS,
	EXPORT_SETTING_KEYS,
	type ExportCodec,
	type ExportSettings,
	ExportSettingsError,
	exportFps,
	readExportSettings,
} from "@fishcut/core/protocol/export-settings";
import {
	EXPORT_RECORDS,
	ensureOutputDirectory,
} from "@fishcut/core/protocol/output-folder";
import { apiError } from "../errors.ts";
import type { JobType } from "../jobs.ts";
import { projectOutputFolder } from "../output.ts";
import type { WorkerJob } from "../worker.ts";
import { codecAvailability } from "./encoders.ts";
import { usableFolder } from "./folder-grants.ts";
import { fontDirs, pickFont, scanFonts } from "./fonts.ts";
import {
	type RenderNames,
	renderIdentity,
	selectRenderOutput,
	stagingFile,
} from "./render-output.ts";
import {
	type ExportSources,
	exportSources,
	projectFile,
	refusingSources,
} from "./sources.ts";

export { EXPORT_RECORDS };

function slug(name: string): string {
	return (
		name
			.normalize("NFKC")
			.replace(/[^\p{L}\p{N}._-]+/gu, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 60) || "export"
	);
}

/** Text fonts the document asks for that no font folder has (family names). */
export function missingFonts(
	doc: VideoDocument,
	dirs: readonly string[],
): string[] {
	const fonts = scanFonts(dirs);
	const missing = new Set<string>();
	// 복합 조각 inner timelines too: their texts are drawn (document/timelines.ts)
	const used = new Set(
		allTracks(doc)
			.filter((t) => !t.hidden)
			.flatMap((t) =>
				t.segments.filter((s) => !s.disabled).map((s) => s.asset_id),
			),
	);
	for (const m of doc.assets) {
		if (m.kind !== "text" || !used.has(m.id)) continue;
		const family = String(m.props.font_family ?? "Pretendard");
		if (!pickFont(fonts, family, Number(m.props.font_weight ?? 700)))
			missing.add(family);
	}
	return [...missing];
}

/** Job preflight uses the output clock. A legacy document may be stored with a rate that cannot be rendered. */
export function renderFrameCount(
	doc: VideoDocument,
	fps: Fps,
	output: "export" | "frames",
): number {
	const duration = documentDuration(doc);
	if (duration === 0) return 0;
	const rate = `${fps.num}/${fps.den}`;
	if (!isFrameRateRenderable(fps))
		throw apiError(
			422,
			"unsupported_frame_rate",
			`the frame rate ${rate} cannot be rendered on the microsecond clock. ${output === "export" ? "Choose a supported export frame rate, for example --fps 30." : "Change the document frame rate with canvas.set, for example fps_num 30 and fps_den 1."}`,
		);
	try {
		return frameCount(duration, fps);
	} catch (error) {
		if (!(error instanceof RangeError)) throw error;
		throw apiError(
			422,
			"unsupported_timeline",
			`the duration ${duration} µs exceeds the frame clock's integer range at ${rate} fps; shorten the timeline or choose a lower frame rate`,
		);
	}
}

const ids = (list: readonly { readonly id: string }[]) =>
	list.map((x) => x.id).join("|");

export const exportJob: JobType = {
	type: "export.render",
	description: `Render the document to a video file (params, all optional: name (file name, <folder>/<name>.<container>) or out (portable path in the project) or folder (an absolute existing folder, Unix socket only) or folder_grant (a one-time grant from POST /api/export/folder-grants for the port; default the workspace result folder), cover_us (timeline time of the cover frame) or cover_asset (an image asset as the cover; default covers/<name>.cover.jpg, beside the video for a chosen destination), resolution ${ids(EXPORT_RESOLUTIONS)} (default the document size), codec ${ids(EXPORT_CODECS)}, bitrate ${ids(EXPORT_BITRATES)} with bitrate_kbps, or crf 0-51, container ${EXPORT_CONTAINERS.join("|")}, fps ${ids(FRAME_RATES)} (default the document's), video false for sound only, audio ${ids(EXPORT_AUDIO_FILES)} for a sound file next to it; packages/core/protocol/export-settings.ts). Default: the workspace result folder's <name>-r<revision>.mp4, H.264 crf 18 at the document size and fps`,
	prepare(project, params, request) {
		const known = new Set<string>([
			"out",
			"folder_grant",
			"segment_id",
			...EXPORT_SETTING_KEYS,
		]);
		for (const key of Object.keys(params))
			if (!known.has(key))
				throw apiError(400, "bad_params", `unknown param "${key}"`);
		const {
			out: outParam,
			folder_grant: grant,
			segment_id: segmentId,
			...rest
		} = params;
		// 저장 위치 outside the project is privileged (folder-grants.ts): the socket may name a folder, the port only
		// presents a grant. A port request naming a folder is refused here, before the daemon touches that path.
		if (rest.folder !== undefined && grant !== undefined)
			throw apiError(
				400,
				"bad_params",
				"params.folder and params.folder_grant both place the file: give one",
			);
		if (rest.folder !== undefined && rest.folder !== null && !request.local)
			throw apiError(
				403,
				"folder_not_granted",
				"a folder outside the project is accepted only from the desktop app's folder picker (params.folder_grant) or the Unix socket (the CLI)",
			);
		let settings: ExportSettings;
		try {
			settings = readExportSettings(rest);
		} catch (error) {
			if (error instanceof ExportSettingsError)
				throw apiError(400, "bad_params", error.message);
			throw error;
		}
		// 고른 조각 내보내기 (#1168): that segment alone, from 0
		if (segmentId !== undefined && typeof segmentId !== "string")
			throw apiError(
				400,
				"bad_params",
				"params.segment_id must be a segment id",
			);
		const doc = segmentId ? onlySegment(project.doc, segmentId) : project.doc;
		const frames = renderFrameCount(
			doc,
			exportFps(doc.canvas.fps, settings.fps),
			"export",
		);
		const codec = codecById(settings.codec) as ExportCodec;
		if (settings.video) {
			const availability = codecAvailability().find((c) => c.id === codec.id);
			if (!availability?.available)
				throw apiError(
					422,
					"codec_unavailable",
					`${codec.label}: ${availability?.reason ?? "no encoder"}`,
					{ next: ["export"] },
				);
		}
		const revision = project.revision;
		if (settings.cover?.kind === "image") {
			const id = settings.cover.asset_id;
			if (doc.assets.find((a) => a.id === id)?.kind !== "image")
				throw apiError(
					400,
					"bad_params",
					`params.cover_asset: no image asset "${id}" in the document`,
				);
		}
		if (
			(settings.folder !== null || grant !== undefined) &&
			outParam !== undefined
		)
			throw apiError(
				400,
				"bad_params",
				"params.out and params.folder both place the file: give one",
			);
		// the canonical folder: a grant's (realpath'd when the socket granted it) or the socket's own, realpath'd
		// before any check; missing, not a folder and not writable get one answer
		let placed: string | null = null;
		if (grant !== undefined) {
			placed = request.folderGrants?.consume(grant) ?? null;
			if (placed === null)
				throw apiError(
					403,
					"folder_not_granted",
					"params.folder_grant is not a grant this daemon handed out, or it was used or is too old: pick the folder again",
				);
		} else if (settings.folder !== null) placed = usableFolder(settings.folder);
		if (placed !== null) settings = { ...settings, folder: placed };
		const ext = settings.video
			? `.${settings.container}`
			: `.${settings.audio as string}`;
		const audioExt =
			settings.video && settings.audio ? `.${settings.audio}` : null;
		if (outParam !== undefined && settings.name !== null)
			throw apiError(
				400,
				"bad_params",
				"params.out and params.name both name the file: give one",
			);
		if (
			outParam !== undefined &&
			(typeof outParam !== "string" ||
				!isPortablePath(outParam) ||
				!outParam.endsWith(ext))
		)
			throw apiError(
				400,
				"bad_params",
				`params.out must be a portable path ending in ${ext}, relative to the project folder`,
			);
		const documentHash = hashDocument(doc);
		// the folder the files go into, and how the export record names a file there
		const managedOutput = outParam === undefined && placed === null;
		const folder = placed ?? projectOutputFolder(project.dir);
		const coverDir =
			managedOutput && settings.cover
				? projectOutputFolder(project.dir, "covers")
				: undefined;
		const coverPath = (file: string) =>
			join(coverDir ?? dirname(file), basename(coverFileOf(file)));
		const recordPath = (file: string) => {
			const r = relative(project.dir, file);
			return r.startsWith(`..${sep}`) || r === ".." || isAbsolute(r)
				? file
				: r.split(sep).join("/");
		};
		const names: RenderNames = {
			project: project.dir,
			stem: settings.name ?? slug(doc.name),
			revision: settings.name === null ? revision : null,
			hash: documentHash,
			folder,
			ext,
			audioExt,
			coverDir: settings.cover ? (coverDir ?? folder) : null,
		};
		const out =
			outParam !== undefined
				? resolve(project.dir, outParam as string)
				: join(folder, selectRenderOutput(names).name);
		if (outParam !== undefined) {
			const inside = relative(project.dir, out);
			if (inside.startsWith(`..${sep}`) || isAbsolute(inside))
				throw apiError(
					400,
					"bad_params",
					"params.out leaves the project folder",
				);
		}
		const audioOut = audioExt ? out.slice(0, -ext.length) + audioExt : null;
		const coverOut = settings.cover ? coverPath(out) : null;
		if (frames === 0)
			throw apiError(
				422,
				"empty_document",
				"the document has no segments to export",
				{ next: ["commands"] },
			);
		const sources = refusingSources(() =>
			exportSources(doc, (m) => projectFile(project.dir, m), {
				video: settings.video,
			}),
		);
		const cover = settings.cover;
		const coverAsset =
			cover?.kind === "image"
				? doc.assets.find((a) => a.id === cover.asset_id)
				: undefined;
		const coverImage = coverAsset
			? refusingSources(() => projectFile(project.dir, coverAsset))
			: null;
		const dirs = fontDirs(project.dir);
		const missing = settings.video ? missingFonts(doc, dirs) : [];
		if (missing.length > 0)
			throw apiError(
				422,
				"font_missing",
				`no font file for ${missing.join(", ")}: put <Family>-<Style>.otf files in ${join(project.dir, "fonts")}`,
			);
		if (managedOutput) {
			ensureOutputDirectory(folder);
			if (coverDir && coverDir !== folder) ensureOutputDirectory(coverDir);
		}
		return {
			worker: {
				doc: doc as unknown as Json,
				document_revision: revision,
				sources: sources as unknown as Json,
				project_dir: project.dir,
				font_dirs: dirs,
				out,
				...(outParam === undefined
					? { output_names: names as unknown as Json }
					: {}),
				audio_out: audioOut,
				cover_out: coverOut,
				cover_image: coverImage,
				settings: settings as unknown as Json,
			},
			finish(target, result, job) {
				const { published_name, written_identities, ...summary } =
					result as Record<string, Json>;
				if (
					published_name !== undefined &&
					(outParam !== undefined ||
						typeof published_name !== "string" ||
						published_name !== basename(published_name) ||
						!published_name.endsWith(ext))
				)
					throw new Error("the worker returned an invalid output name");
				const output =
					typeof published_name === "string"
						? join(folder, published_name)
						: out;
				const audioFile = audioExt
					? output.slice(0, -ext.length) + audioExt
					: null;
				const coverFile = settings.cover ? coverPath(output) : null;
				const rel = recordPath(output);
				const audioRel = audioFile ? recordPath(audioFile) : null;
				const coverRel = coverFile ? recordPath(coverFile) : null;
				const paths = [output, audioFile, coverFile].filter(
					(f): f is string => f !== null,
				);
				if (
					!Array.isArray(written_identities) ||
					written_identities.length !== paths.length
				)
					throw new Error("the worker returned no verified export files");
				const stats = paths.map((file, i) => {
					const stat = lstatSync(file, { throwIfNoEntry: false });
					if (!stat?.isFile() || renderIdentity(stat) !== written_identities[i])
						throw new Error(
							`export output changed before recording: ${recordPath(file)}`,
						);
					return stat;
				});
				const [primary] = stats;
				if (!primary) throw new Error("the export has no primary file");
				const audioIndex = 1,
					coverIndex = audioFile ? 2 : 1;
				const outputIdentities = {
					primary: written_identities[0],
					...(audioFile ? { audio: written_identities[audioIndex] } : {}),
					...(coverFile ? { cover: written_identities[coverIndex] } : {}),
				};
				const record = {
					job_id: job.id,
					path: rel,
					...(audioRel ? { audio_path: audioRel } : {}),
					...(coverRel ? { cover_path: coverRel } : {}),
					revision,
					document_hash: documentHash,
					bytes: primary.size,
					...(audioFile ? { audio_bytes: stats[audioIndex]?.size } : {}),
					...(coverFile ? { cover_bytes: stats[coverIndex]?.size } : {}),
					created_at: new Date().toISOString(),
					...summary,
				};
				// The worker's absolute paths are replaced by the record's paths above.
				record.path = rel;
				mkdirSync(join(target.dir, ".fishcut"), { recursive: true });
				appendFileSync(
					join(target.dir, EXPORT_RECORDS),
					`${JSON.stringify({ ...record, output_identities: outputIdentities })}\n`,
				);
				return {
					...record,
					file: output,
					...(audioFile ? { audio_file: audioFile } : {}),
					...(coverFile ? { cover_file: coverFile } : {}),
				} as unknown as Json;
			},
		};
	},
};

export const exportWorkerJob: WorkerJob = {
	type: "export.render",
	async run(params, ctx) {
		const { exportVideo } = await import("./export.ts");
		const work = join(ctx.dataDir, "tmp", `export-${ctx.jobId}`);
		const names = params.output_names as unknown as RenderNames | undefined;
		const stage = (value: Json | undefined) =>
			typeof value === "string"
				? names
					? stagingFile(value, ctx.jobId)
					: value
				: null;
		const out = stage(params.out);
		if (!out) throw new Error("no render output path");
		const audioOut = stage(params.audio_out);
		const coverOut = stage(params.cover_out);
		const files = [out, audioOut, coverOut].filter(
			(f): f is string => f !== null,
		);
		try {
			let writtenIdentities: string[] = [];
			const summary = await exportVideo({
				doc: params.doc as unknown as VideoDocument,
				documentRevision:
					typeof params.document_revision === "number"
						? String(params.document_revision)
						: undefined,
				sources: params.sources as unknown as ExportSources,
				...(typeof params.project_dir === "string"
					? { projectDir: params.project_dir }
					: {}),
				fontDirs: params.font_dirs as string[],
				out,
				audioOut,
				coverOut,
				coverImage:
					typeof params.cover_image === "string" ? params.cover_image : null,
				settings: params.settings as unknown as ExportSettings,
				workDir: work,
				derivedDir: join(ctx.dataDir, "cache", "derived"),
				onProgress: (f, m) => ctx.progress(f, m),
				signal: ctx.signal,
				beforePublish: names
					? undefined
					: (files) => {
							writtenIdentities = files.map((file) =>
								renderIdentity(lstatSync(file)),
							);
						},
			});
			const {
				path: _path,
				audio_path: _audio,
				cover_path: _cover,
				...rest
			} = summary;
			const published = names ? selectRenderOutput(names, files) : undefined;
			return {
				...rest,
				...(published ? { published_name: published.name } : {}),
				written_identities: published?.identities ?? writtenIdentities,
			} as unknown as Json;
		} finally {
			if (names) for (const f of files) rmSync(f, { force: true });
			rmSync(work, { recursive: true, force: true });
		}
	},
};

/**
 * 고른 조각 내보내기 (#1168): the document with one segment left, moved to 0 on its own track; every other segment goes
 * (the canvas, the tracks' order and switches, and the assets stay). A segment that is not there is refused.
 */
export function onlySegment(
	doc: VideoDocument,
	segmentId: string,
): VideoDocument {
	const selected = segmentDocument(doc, segmentId);
	if (!selected)
		throw apiError(404, "not_found", `segment "${segmentId}" does not exist`);
	return selected;
}
