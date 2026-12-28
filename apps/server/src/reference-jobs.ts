// Reference analysis job type (daemon side, #904). A reference (glossary 레퍼런스) is an asset of kind `reference`
// that sits in the project but never on a track. `reference.analyze` hands the provider the reference's file and
// length (never the document), and turns the plain result into notes on the reference's own time:
//   one 편집점 note per cut and one 전사 note per transcribed line (packages/core/providers/reference/notes.ts),
//   applied as one system history entry (like speech.align). The entry first deletes the notes an earlier
//   analysis (author system) left on the same reference, so running it again replaces them; notes a person or an
//   agent left on the reference stay.
// `reference.download` (glossary 내려받기) puts the video behind a link into the project as a reference: the worker
// downloads it with the ReferenceDownload provider (yt-dlp; a fake in tests), places the file in `media/imported`
// like an upload, and the daemon adds the asset with the source facts (title, uploader, channel, upload date, views,
// link, license) and the tool version on it, as one system history entry. Cancel kills the download and leaves no file.
// `reference.separate` (glossary 소리 분리) splits a reference's sound into 말소리 and 배경음 with the
// ReferenceSeparation provider (Demucs; a fake in tests). The worker writes the two wav files into the project under
// `media/stems/<run>/` and measures the 효과음 후보 on the 배경음 (packages/core/providers/reference/sfx.ts); the daemon
// then sends one system history entry: `reference.set_stems` (the two paths and the model on the reference asset) and
// one 효과음 후보 note per candidate, replacing the candidates an earlier 소리 분리 left. Old run folders stay on disk
// (undo can return to them), like 3D and composition runs.
// With the rea-video model, `reference.analyze` also keeps rea-video's 분석 묶음 in `analysis/references/<id>/rea-video/`
// and may add 곡 인식 (`music_recognition`), 폰트 식별 (`font_model`, an API model: key and paid confirmation are checked
// before the job starts) and 전체 분석 (`full_analysis`; its VLM step only with `confirm_paid`). `reference.review.prepare`
// and `reference.review.apply` (판독 준비, 판독 반영) run rea-video's review on that 분석 묶음, `reference.moments` (핵심
// 순간 찾기) its moments and `reference.tiles` (구간 확대) a close-up. `reference.survey` (편집점 조사) runs before the
// analysis, which then cuts by it. survey and moments stop at a question and go on when they run again.
// The worker side is reference-work.ts. Providers and models come from @fishcut/core/providers.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { programCliName } from "@fishcut/core/addons";
import type { Command } from "@fishcut/core/commands";
import { discoveryIdOfUrl } from "@fishcut/core/discovery";
import {
	findAsset,
	newId,
	REFERENCE_KIND,
	referenceNotes,
} from "@fishcut/core/document";
import { defined, type Json, truthy } from "@fishcut/core/kernel";
import { failureText } from "@fishcut/core/protocol/failure";
import {
	ApiProvider,
	analysisNotes,
	CAPABILITIES,
	CLOSE_UP_MAX_FRAMES,
	type CloseUpRequest,
	checkDownloadUrl,
	cleanFacts,
	closeUpFrames,
	isAnalysisNote,
	isSfxNote,
	type ProviderSet,
	REA_VIDEO_ID,
	REFERENCE_LANGUAGES,
	REVIEWER_PATTERN,
	type ReferenceLanguage,
	type ReferenceResult,
	readAnalysisRecord,
	reaSfxNotes,
	type SfxCandidate,
	sfxNotes,
} from "@fishcut/core/providers";
import { analysisBundle, bundleToReplace } from "./analysis-bundle.ts";
import { apiError, badParams, notFound } from "./errors.ts";
import { referenceAsset } from "./import-file.ts";
import {
	assetFile,
	catalogModel,
	modelIdParam,
	only,
	pickModel,
	requireJobProvider,
} from "./job-params.ts";
import type { JobType } from "./jobs.ts";
import type { CachedMedia } from "./media-cache.ts";
import {
	enforceMaxCost,
	jobCost,
	maxCostParam,
	paidConfirmationRequired,
} from "./paid-cost.ts";

/** History label of the entry an analysis writes (shown as the last edit on the screen). */
export const ANALYSIS_LABEL = "레퍼런스 분석";
/** History label of the entry a 내려받기 writes. */
export const DOWNLOAD_LABEL = "레퍼런스 내려받기";
/** History label of the entry a 소리 분리 writes. */
export const SEPARATION_LABEL = "소리 분리";
/** Project folder of the 소리 분리 runs (ReferenceKind STEM_PATH_PATTERN). */
export const STEM_DIR = "media/stems";

/** What the separation worker answers (reference-work.ts), plain data. */
export interface SeparatedReference {
	readonly vocals_path: string;
	readonly background_path: string;
	readonly separated_with: string;
	readonly candidates: readonly SfxCandidate[];
}

/** What the download worker answers (reference-work.ts), plain data. */
export interface DownloadedReference {
	readonly name: string;
	readonly path: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly metadata: CachedMedia["metadata"];
	readonly facts: {
		readonly source_url: string;
		readonly title?: string;
		readonly description?: string;
		readonly uploader?: string;
		readonly channel?: string;
		readonly upload_date?: string;
		readonly view_count?: number;
		readonly license?: string;
		readonly music_track?: string;
		readonly music_artist?: string;
	};
	readonly tool: { readonly name: string; readonly version: string };
}

/** The provider a download uses: the one named, else the last registered (a provider module takes over from yt-dlp). */
function downloader(set: ProviderSet, id: unknown) {
	const all = set.registry.forCapability(CAPABILITIES.referenceDownload);
	const picked =
		id === undefined ? all.at(-1) : all.find((p) => p.id === String(id));
	if (!picked)
		throw apiError(
			400,
			"unknown_provider",
			id === undefined
				? `no provider is registered for ${CAPABILITIES.referenceDownload}`
				: `provider "${String(id)}" does not implement ${CAPABILITIES.referenceDownload}`,
		);
	return picked;
}

/**
 * Called when a 내려받기 has put a reference in a project: the candidate whose link is the same video (the same platform
 * and video id) learns its 받은 자리. The daemon passes the discovery store's `linkDownload`.
 */
export type OnReferenceDownloaded = (
	candidateId: string,
	download: { project_dir: string; asset_id: string },
) => void;

export function referenceDownloadJob(
	set: ProviderSet,
	onDownloaded?: OnReferenceDownloaded,
): JobType {
	return {
		type: "reference.download",
		description:
			"Download the video behind a link with yt-dlp into the project as a reference, keeping its title, post text (description), length, uploader, channel, upload date, views, link and the tool version on the asset (params: url, provider?). A reference is for analysis and never goes into the export",
		prepare(project, params) {
			only(params, ["url", "provider"]);
			let url: string;
			try {
				url = checkDownloadUrl(params.url);
			} catch (error) {
				throw badParams(`params.url: ${(error as Error).message}`);
			}
			const provider = downloader(set, params.provider);
			return {
				worker: { provider: provider.id, url, project_dir: project.dir },
				finish(target, raw, job) {
					const got = raw as unknown as DownloadedReference;
					const f = cleanFacts(got.facts, url);
					const asset = referenceAsset(
						f.title ?? got.name,
						got.path,
						{
							sha256: got.sha256,
							bytes: got.bytes,
							metadata: got.metadata,
							cached: false,
						},
						{
							source_url: f.source_url,
							...truthy({
								title: f.title,
								description: f.description,
								uploader: f.uploader,
								channel: f.channel,
								upload_date: f.upload_date,
							}),
							...defined({ view_count: f.view_count }),
							...truthy({
								license: f.license,
								music_track: f.music_track,
								music_artist: f.music_artist,
							}),
							downloaded_with: `${got.tool.name} ${got.tool.version}`,
						},
					);
					const applied = target.apply({
						commands: [{ type: "asset.add", params: asset }],
						actor: "system",
						label: DOWNLOAD_LABEL,
					});
					if (!applied.ok)
						throw new Error(
							`reference rejected: ${applied.errors.map((e) => `${e.path} ${e.code}`).join(", ")}`,
						);
					// never fails the download: a link that is no candidate's, or a store that cannot be written, records nothing
					const referenceId = applied.changed_ids[0];
					const candidateId = discoveryIdOfUrl(f.source_url);
					if (onDownloaded && referenceId && candidateId)
						try {
							onDownloaded(candidateId, {
								project_dir: target.dir,
								asset_id: referenceId,
							});
						} catch (error) {
							job.notes.push(
								`the video is in the project, but its discovery candidate does not know it: ${failureText(error)}`,
							);
						}
					return {
						reference_id: applied.changed_ids[0] ?? null,
						path: got.path,
						name: asset.name as string,
						source_url: f.source_url,
						downloaded_with: `${got.tool.name} ${got.tool.version}`,
						entry: (applied.entry ?? null) as unknown as Json,
					};
				},
			};
		},
	};
}

const ANALYZE_PARAMS = [
	"reference_id",
	"model",
	"language",
	"transcript",
	"music_recognition",
	"font_model",
	"full_analysis",
	"confirm_paid",
	"max_cost_usd",
];

export function referenceAnalyzeJob(set: ProviderSet): JobType {
	return {
		type: "reference.analyze",
		description:
			"Find a reference's 편집점 and 전사 and leave them as notes on its own time, replacing the last analysis (params: reference_id, model?, language? auto|ko|en, transcript? default true)",
		prepare(project, params) {
			only(params, ANALYZE_PARAMS);
			const {
				id: referenceId,
				duration,
				video,
				sha256,
			} = referenceFile(project, params.reference_id);
			const language = (params.language ?? "auto") as ReferenceLanguage;
			if (!REFERENCE_LANGUAGES.includes(language))
				throw badParams(
					`params.language must be one of ${REFERENCE_LANGUAGES.join(", ")}`,
				);
			const transcript = params.transcript ?? true;
			if (typeof transcript !== "boolean")
				throw badParams("params.transcript must be true or false");
			for (const flag of ["music_recognition", "full_analysis", "confirm_paid"])
				if (params[flag] !== undefined && typeof params[flag] !== "boolean")
					throw badParams(`params.${flag} must be true or false`);
			const fullAnalysis = params.full_analysis === true;
			const confirmPaid = params.confirm_paid === true;
			const modelId = modelIdParam(params);
			const model = catalogModel(
				set,
				CAPABILITIES.referenceAnalysis,
				language,
				modelId,
			);
			requireJobProvider(set, model.served_by, CAPABILITIES.referenceAnalysis);
			const rea = model.served_by === REA_VIDEO_ID;
			const fontId = modelIdParam(params, "font_model");
			if ((fullAnalysis || fontId !== undefined) && !rea)
				throw badParams(
					`params.full_analysis and params.font_model need a model served by ${REA_VIDEO_ID} (its 분석 묶음 has the frames)`,
				);
			const recognitionLanguage = language === "auto" ? "en" : language;
			const music =
				params.music_recognition === true
					? pickModel(
							set,
							CAPABILITIES.musicRecognition,
							undefined,
							recognitionLanguage,
						)
					: undefined;
			const font =
				fontId === undefined
					? undefined
					: pickModel(
							set,
							CAPABILITIES.fontRecognition,
							fontId,
							recognitionLanguage,
						);
			const fontProvider = font ? set.registry.get(font.served_by) : undefined;
			if (fontProvider instanceof ApiProvider && !fontProvider.keyPresent())
				throw apiError(
					400,
					"key_missing",
					`model "${font?.id}" needs ${fontProvider.keyName} (a keychain item of that name, or the environment variable; \`${programCliName()} keys\` lists the names)`,
				);
			// the font model gets one still frame (one request); the VLM of 전체 분석 is a remote model the person set up
			// outside the catalog, so it has no price and its cost is unknown
			const fontPaid = fontProvider instanceof ApiProvider && fontProvider.paid;
			const fontCost = font
				? jobCost(set, [{ model: font, counts: { image: 1, request: 1 } }])
				: undefined;
			const maxCost = maxCostParam(params);
			if (fontPaid && !confirmPaid)
				throw paidConfirmationRequired(
					`model "${font?.id}" may be billed; confirm it with params.confirm_paid=true`,
					fontCost,
					maxCost,
				);
			if (maxCost !== undefined) {
				if (fullAnalysis && confirmPaid)
					enforceMaxCost(
						{ unknown: "no_price", model: "rea-video VLM" },
						maxCost,
					);
				if (fontPaid) enforceMaxCost(fontCost, maxCost);
			}
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					video,
					duration_us: duration,
					language,
					transcript,
					...(rea
						? {
								artifact_dir: bundleToReplace(project.dir, referenceId),
								full_analysis: fullAnalysis,
							}
						: {}),
					...(music
						? { music_provider: music.served_by, music_model: music.id }
						: {}),
					...(font
						? { font_provider: font.served_by, font_model: font.id }
						: {}),
					// the person confirmed a paid call for this run (a VLM step of full analysis, a 폰트 식별 past its free quota)
					...(confirmPaid ? { allow_paid: true } : {}),
				},
				finish(target, raw) {
					const now = findAsset(target.doc, referenceId);
					if (now?.kind !== REFERENCE_KIND || now.source?.sha256 !== sha256)
						throw new Error(
							`stale: reference ${referenceId} changed or is gone while it was analysed; run reference.analyze again`,
						);
					const result = raw as unknown as ReferenceResult;
					const analysed = analysisNotes(result);
					// rea-video's typed sounds replace the loudness 효과음 후보 of an earlier 소리 분리 (only when it
					// found some; otherwise the candidates stay). What people wrote stays either way.
					const typed = rea ? reaSfxEvents(project.dir, referenceId) : [];
					const sfx = typed.length > 0 ? reaSfxNotes(typed) : [];
					const notes = [...analysed, ...sfx];
					const old = referenceNotes(target.doc, referenceId).filter(
						(n) => isAnalysisNote(n) || (sfx.length > 0 && isSfxNote(n)),
					);
					const commands = replaceNotes(referenceId, old, notes);
					const summary = {
						reference_id: referenceId,
						model: model.id,
						cuts: result.cuts_us.length,
						lines: result.lines.length,
						notes: notes.length,
						replaced: old.length,
						transcript_source: result.transcript_source,
						...(result.analysis ? { analysis: result.analysis } : {}),
						...(fontPaid && fontCost
							? { estimate: fontCost as unknown as Json }
							: {}),
					};
					if (commands.length === 0) return { ...summary, entry: null };
					const applied = target.apply({
						commands,
						actor: "system",
						label: ANALYSIS_LABEL,
					});
					if (!applied.ok)
						throw new Error(
							`analysis notes rejected: ${applied.errors.map((e) => `${e.path} ${e.code}`).join(", ")}`,
						);
					return {
						...summary,
						entry: (applied.entry ?? null) as unknown as Json,
					};
				},
			};
		},
	};
}

/** The reference asset of a job and its file in the project; the job's errors when it is not one. */
export function referenceFile(
	project: {
		readonly doc: Parameters<typeof findAsset>[0];
		readonly dir: string;
	},
	referenceId: unknown,
) {
	if (typeof referenceId !== "string" || referenceId === "")
		throw badParams("params.reference_id is required");
	const asset = findAsset(project.doc, referenceId);
	if (!asset) throw notFound(`asset "${referenceId}" does not exist`);
	if (asset.kind !== REFERENCE_KIND)
		throw apiError(
			422,
			"not_a_reference",
			`asset "${referenceId}" is a ${asset.kind}, not a ${REFERENCE_KIND}; add the video as a reference first`,
		);
	const duration = asset.props.duration_us;
	if (typeof duration !== "number")
		throw apiError(
			422,
			"not_ready",
			`reference "${referenceId}" has no length (props.duration_us)`,
		);
	const { file: video, sha256 } = assetFile(project, asset, "reference");
	return { id: referenceId, asset, duration, video, sha256 };
}

export function referenceSeparateJob(set: ProviderSet): JobType {
	return {
		type: "reference.separate",
		description:
			"소리 분리: split a reference's sound into 말소리 and 배경음 with a local model, keep the two files on the reference, and leave a 효과음 후보 note at each short sound that jumps out of the 배경음, replacing the last 소리 분리 (params: reference_id, model?)",
		prepare(project, params) {
			only(params, ["reference_id", "model"]);
			const ref = referenceFile(project, params.reference_id);
			if (ref.asset.props.has_audio === false)
				throw apiError(
					422,
					"no_audio",
					`reference "${ref.id}" has no sound to separate`,
				);
			const modelId = modelIdParam(params);
			const model = pickModel(
				set,
				CAPABILITIES.referenceSeparation,
				modelId,
				"auto",
			);
			const run = `${STEM_DIR}/${newId("run")}`;
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					video: ref.video,
					duration_us: ref.duration,
					project_dir: project.dir,
					out: run,
				},
				finish(target, raw) {
					const now = findAsset(target.doc, ref.id);
					if (now?.kind !== REFERENCE_KIND || now.source?.sha256 !== ref.sha256)
						throw new Error(
							`stale: reference ${ref.id} changed or is gone while it was separated; run reference.separate again`,
						);
					const got = raw as unknown as SeparatedReference;
					// rea-video typed the sounds when this reference has its 분석 묶음: those events replace the loudness
					// candidates, which also fire on every beat of a music bed
					const typed = reaSfxEvents(project.dir, ref.id);
					const notes =
						typed.length > 0 ? reaSfxNotes(typed) : sfxNotes(got.candidates);
					const old = referenceNotes(target.doc, ref.id).filter(isSfxNote);
					const commands: Command[] = [
						{
							type: "reference.set_stems",
							params: {
								reference_id: ref.id,
								vocals_path: got.vocals_path,
								background_path: got.background_path,
								separated_with: got.separated_with,
							},
						},
						...replaceNotes(ref.id, old, notes),
					];
					const applied = target.apply({
						commands,
						actor: "system",
						label: SEPARATION_LABEL,
					});
					if (!applied.ok)
						throw new Error(
							`separation rejected: ${applied.errors.map((e) => `${e.path} ${e.code}`).join(", ")}`,
						);
					return {
						reference_id: ref.id,
						model: model.id,
						vocals_path: got.vocals_path,
						background_path: got.background_path,
						separated_with: got.separated_with,
						candidates: notes.length,
						replaced: old.length,
						entry: (applied.entry ?? null) as unknown as Json,
					};
				},
			};
		},
	};
}

/** The commands that put `notes` on a reference in place of its `old` ones. */
function replaceNotes(
	referenceId: string,
	old: readonly { id: string }[],
	notes: readonly { text: string; at_us: number }[],
): Command[] {
	return [
		...old.map((n) => ({ type: "note.delete", params: { note_id: n.id } })),
		...notes.map((n) => ({
			type: "note.add",
			params: { text: n.text, at_us: n.at_us, reference_id: referenceId },
		})),
	];
}

/** The sounds rea-video typed in a reference's 분석 묶음; none when there is no folder or it cannot be read. */
function reaSfxEvents(projectDir: string, referenceId: string) {
	try {
		return (
			readAnalysisRecord(analysisBundle(projectDir, referenceId))?.sfx ?? []
		);
	} catch {
		return [];
	}
}

/**
 * The 분석 묶음 of the reference's current file (its fishcut-run.json `source_sha256`): 404 without one, 409 `stale` for
 * one of another file.
 */
export function currentBundle(
	project: { readonly dir: string },
	ref: { readonly id: string; readonly sha256?: string | undefined },
): string {
	const dir = analysisBundle(project.dir, ref.id);
	requireRunOf(dir, ref);
	return dir;
}

/** The analysis in an opened 분석 묶음 is of the reference's current file: 404 without one, else 409 `stale`. */
export function requireRunOf(
	dir: string,
	ref: { readonly id: string; readonly sha256?: string | undefined },
): void {
	const runFile = join(dir, "fishcut-run.json");
	if (!existsSync(join(dir, "breakdown.json")) || !existsSync(runFile))
		throw notFound(
			`reference "${ref.id}" has no rea-video 분석 묶음; run reference.analyze with the rea-video model first`,
		);
	let source: unknown;
	try {
		source = JSON.parse(readFileSync(runFile, "utf8")).source_sha256;
	} catch {
		source = undefined;
	}
	if (source !== ref.sha256)
		throw apiError(
			409,
			"stale",
			`the 분석 묶음 of reference "${ref.id}" is of another file; run reference.analyze again`,
		);
}

/** The end of a job that changes files of a 분석 묶음 only: its result with the reference's id. */
const bundleJob = (referenceId: string, worker: { [key: string]: Json }) => ({
	worker,
	requiresOpenProject: false as const,
	finish(_target: unknown, raw: Json): Json {
		return {
			reference_id: referenceId,
			...(raw as { [key: string]: Json }),
		};
	},
});

function redoParam(params: { readonly [key: string]: Json }): boolean {
	const redo = params.redo ?? false;
	if (typeof redo !== "boolean")
		throw badParams("params.redo must be true or false");
	return redo;
}

/**
 * 편집점 조사 (`reference.survey`, params reference_id, redo?). It needs no 분석 묶음: it runs before the analysis, which
 * cuts by it. The worker starts over by itself when the survey in the folder is of another file.
 */
export const referenceSurveyJob: JobType = {
	type: "reference.survey",
	description:
		"편집점 조사: ask where a reference's cuts and key frames are, before reference.analyze, which then cuts by the answers; run again after each answer until status is done (params: reference_id, redo? to start over)",
	prepare(project, params) {
		only(params, ["reference_id", "redo"]);
		const redo = redoParam(params);
		const ref = referenceFile(project, params.reference_id);
		return bundleJob(ref.id, {
			artifact_dir: analysisBundle(project.dir, ref.id),
			video: ref.video,
			redo,
		});
	},
};

/** 핵심 순간 찾기 (`reference.moments`, params reference_id, redo?) on the 분석 묶음 of the reference's current file. */
export const referenceMomentsJob: JobType = {
	type: "reference.moments",
	description:
		"핵심 순간 찾기: ask for the passages worth pointing at in an analysed reference; run again after each answer until status is done (params: reference_id, redo? to start over)",
	prepare(project, params) {
		only(params, ["reference_id", "redo"]);
		const redo = redoParam(params);
		const ref = referenceFile(project, params.reference_id);
		return bundleJob(ref.id, {
			artifact_dir: currentBundle(project, ref),
			video: ref.video,
			redo,
		});
	},
};

/** Longest range of one close-up. */
const CLOSE_UP_MAX_US = 60_000_000;
/** Frames of a close-up that names no spacing. */
const CLOSE_UP_FRAMES = 12;
const CLOSE_UP_MIN_STEP_US = 10_000;

/**
 * 구간 확대 (`reference.tiles`, params reference_id, start_us, end_us, every_us?, focus?, grid?): frames of a short range
 * as pictures in the 분석 묶음's `zoom/`. It reads the reference's own video, so it also works before an analysis.
 */
export const referenceTilesJob: JobType = {
	type: "reference.tiles",
	description: `구간 확대: frames of a short range of a reference side by side, as pictures in its 분석 묶음 (params: reference_id, start_us, end_us, every_us? (at most ${CLOSE_UP_MAX_FRAMES} frames), focus? [x0, y0, x1, y1] in 0..1, grid?)`,
	prepare(project, params) {
		only(params, [
			"reference_id",
			"start_us",
			"end_us",
			"every_us",
			"focus",
			"grid",
		]);
		const ref = referenceFile(project, params.reference_id);
		const { start_us, end_us, focus, grid = false } = params;
		const whole = (v: unknown): v is number =>
			typeof v === "number" && Number.isSafeInteger(v);
		if (
			!whole(start_us) ||
			!whole(end_us) ||
			start_us < 0 ||
			end_us <= start_us ||
			end_us > ref.duration
		)
			throw badParams(
				`params.start_us and params.end_us must be whole microseconds with 0 <= start_us < end_us <= ${ref.duration} (the reference's length)`,
			);
		if (end_us - start_us > CLOSE_UP_MAX_US)
			throw badParams(
				`a close-up covers at most ${CLOSE_UP_MAX_US / 1e6} s; ask for a shorter range`,
			);
		const every_us =
			params.every_us ??
			Math.max(
				CLOSE_UP_MIN_STEP_US,
				Math.ceil((end_us - start_us) / CLOSE_UP_FRAMES),
			);
		if (!whole(every_us) || every_us < CLOSE_UP_MIN_STEP_US)
			throw badParams(
				`params.every_us must be a whole number of microseconds, ${CLOSE_UP_MIN_STEP_US} or more`,
			);
		if (typeof grid !== "boolean")
			throw badParams("params.grid must be true or false");
		if (focus !== undefined && !isFocus(focus))
			throw badParams(
				"params.focus must be [x0, y0, x1, y1] in 0..1 with x0 < x1 and y0 < y1",
			);
		const request: CloseUpRequest = {
			start_us,
			end_us,
			every_us,
			...(focus ? { focus } : {}),
			...(grid ? { grid } : {}),
		};
		const frames = closeUpFrames(request);
		if (frames > CLOSE_UP_MAX_FRAMES)
			throw badParams(
				`${frames} frames are too many for one close-up (at most ${CLOSE_UP_MAX_FRAMES}); raise every_us or shorten the range`,
			);
		const dir = analysisBundle(project.dir, ref.id);
		return bundleJob(ref.id, {
			artifact_dir: existsSync(join(dir, "breakdown.json"))
				? currentBundle(project, ref)
				: dir,
			video: ref.video,
			request: request as unknown as Json,
		});
	},
};

function isFocus(v: unknown): v is [number, number, number, number] {
	if (!Array.isArray(v) || v.length !== 4) return false;
	if (!v.every((n) => typeof n === "number" && n >= 0 && n <= 1)) return false;
	const [x0, y0, x1, y1] = v as [number, number, number, number];
	return x0 < x1 && y0 < y1;
}

/**
 * 판독 준비 (`reference.review.prepare`, params reference_id) and 판독 반영 (`reference.review.apply`, params
 * reference_id, reviewer): rea-video's `review` and `apply-review` on the reference's 분석 묶음. They change files of the
 * 분석 묶음 only, never the document. The 분석 묶음 must be of the reference's current file (its fishcut-run.json
 * source_sha256), or the job is `stale`.
 */
export function referenceReviewJob(kind: "prepare" | "apply"): JobType {
	const allowed =
		kind === "apply" ? ["reference_id", "reviewer"] : ["reference_id"];
	return {
		type: `reference.review.${kind}`,
		description:
			kind === "prepare"
				? "판독 준비: write rea-video's review_tasks.json and review_answers.json template in a reference's 분석 묶음 (params: reference_id)"
				: "판독 반영: merge review_answers.json into a reference's rea-video 분석 묶음 (params: reference_id, reviewer)",
		prepare(project, params) {
			only(params, allowed);
			const ref = referenceFile(project, params.reference_id);
			const reviewer = params.reviewer;
			if (
				kind === "apply" &&
				(typeof reviewer !== "string" || !REVIEWER_PATTERN.test(reviewer))
			)
				throw badParams(
					"params.reviewer must be 1..64 characters without control characters",
				);
			const dir = currentBundle(project, ref);
			if (kind === "apply" && !existsSync(join(dir, "review_answers.json")))
				throw notFound(
					"review_answers.json is missing; run reference.review.prepare and fill it in first",
				);
			return bundleJob(ref.id, {
				artifact_dir: dir,
				video: ref.video,
				...(kind === "apply" ? { reviewer: reviewer as string } : {}),
			});
		},
	};
}

export function referenceJobTypes(
	set: ProviderSet,
	onDownloaded?: OnReferenceDownloaded,
): JobType[] {
	return [
		referenceAnalyzeJob(set),
		referenceDownloadJob(set, onDownloaded),
		referenceSeparateJob(set),
		referenceSurveyJob,
		referenceMomentsJob,
		referenceTilesJob,
		referenceReviewJob("prepare"),
		referenceReviewJob("apply"),
	];
}
