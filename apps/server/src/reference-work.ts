// Reference worker jobs (worker process side of reference-jobs.ts). Analysis: a video file and a few switches in,
// 편집점 and 전사 times out, and with the rea-video model its 분석 묶음 in the project plus the chosen extras (곡 인식,
// 폰트 식별). 내려받기: a link in, a file in the project out. 소리 분리: a video file in, the 말소리 and 배경음 files in
// the project's run folder and the 효과음 후보 times out. 편집점 조사, 핵심 순간 찾기, 구간 확대, 판독 준비/반영: rea-video's
// files in a 분석 묶음, one job at a time. The worker never sees the document. Providers are built the way the daemon
// built them.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import { defined, type Json } from "@fishcut/core/kernel";
import { acquirePidLock, releasePidLock } from "@fishcut/core/pid-lock";
import {
	type AnswerStep,
	CAPABILITIES,
	type CloseUpRequest,
	defaultMusicSegments,
	type FontRecognition,
	loadProviders,
	type MusicRecognition,
	modelWindowUs,
	ProviderError,
	type ProviderSet,
	REA_VIDEO_ID,
	type ReaStep,
	ReaVideoProvider,
	type ReferenceAnalysis,
	type ReferenceDownload,
	type ReferenceLanguage,
	type ReferenceResult,
	type ReferenceSeparation,
	sfxCandidatesInFile,
	taskFiles,
} from "@fishcut/core/providers";
import { bundleLock, openBundleInWorker } from "./analysis-bundle.ts";
import { placeClip } from "./composition-work.ts";
import {
	IMPORT_DIR,
	importKind,
	importName,
	placeImported,
} from "./import-file.ts";
import { MediaCache } from "./media-cache.ts";
import {
	inProviderWorkDir,
	providerFailure,
	providerRun,
	workerProvider,
} from "./provider-work.ts";
import type {
	DownloadedReference,
	SeparatedReference,
} from "./reference-jobs.ts";
import { moveFile } from "./storage.ts";
import type { WorkerContext, WorkerJob } from "./worker.ts";

type Obj = { readonly [key: string]: unknown };
const obj = (v: unknown): Obj | undefined =>
	typeof v === "object" && v !== null && !Array.isArray(v)
		? (v as Obj)
		: undefined;

/** What a provider call gets when it reports no progress of its own. */
const quietRun = (ctx: WorkerContext, workDir: string) => ({
	workDir,
	signal: ctx.signal,
	notice: (m: string) => ctx.notice(m),
});

/** An extra that did not run: a status and the provider's code, never the whole analysis failing. Cancel still stops. */
function unavailable(error: unknown, ctx: WorkerContext): Json {
	if (ctx.signal?.aborted) throw error;
	const said = error instanceof Error ? error.message : String(error);
	return {
		status: "unavailable",
		reason: error instanceof ProviderError ? `${error.code}: ${said}` : said,
	};
}

/** 곡 인식 of the reference with the model the job picked. */
async function recognizeMusic(
	set: ProviderSet,
	params: { readonly [key: string]: Json },
	workDir: string,
	ctx: WorkerContext,
): Promise<Json> {
	try {
		const { provider, model } = workerProvider<MusicRecognition>(
			{
				provider: params.music_provider as Json,
				model: params.music_model as Json,
			},
			CAPABILITIES.musicRecognition,
			set,
		);
		const got = await provider.recognize(
			{
				model,
				file: String(params.video),
				segments: defaultMusicSegments(
					Number(params.duration_us),
					modelWindowUs(model),
				),
			},
			quietRun(ctx, workDir),
		);
		return {
			status: "complete",
			model: model.id,
			matches: JSON.parse(JSON.stringify(got.matches)) as Json,
		};
	} catch (error) {
		return unavailable(error, ctx);
	}
}

/**
 * The still a 폰트 식별 sends: the first full-size frame of the first shot where rea-video's OCR read text
 * (`shots[].text.items`), as a path inside the 분석 묶음. Undefined when no shot has text.
 */
export function fontFrame(result: ReferenceResult): string | undefined {
	const shots = obj(result.analysis)?.shots;
	if (!Array.isArray(shots)) return undefined;
	for (const s of shots) {
		const shot = obj(s);
		const items = obj(shot?.text)?.items;
		const frame = obj(shot?.assets)?.first_frame;
		if (
			Array.isArray(items) &&
			items.length > 0 &&
			typeof frame === "string" &&
			/^shots\/[\w.-]+\.(jpe?g|png)$/i.test(frame)
		)
			return frame;
	}
	return undefined;
}

/** 폰트 식별 of one still of the 분석 묶음 with the API model the job named (the job allowed the paid call). */
async function identifyFont(
	set: ProviderSet,
	params: { readonly [key: string]: Json },
	result: ReferenceResult,
	workDir: string,
	ctx: WorkerContext,
): Promise<Json> {
	const frame = fontFrame(result);
	if (!frame) return { status: "no_text_frame", candidates: [] };
	const artifactDir = String(params.artifact_dir);
	const service = String(params.font_provider);
	// disclosed before it leaves: the job record shows which still went to which service
	ctx.notice(`폰트 식별: ${frame}를 ${service}에 보냅니다`);
	try {
		const { provider, model } = workerProvider<FontRecognition>(
			{ provider: service, model: params.font_model as Json },
			CAPABILITIES.fontRecognition,
			set,
		);
		const got = await provider.identify(
			{ model, image: join(artifactDir, frame) },
			{ ...quietRun(ctx, workDir), allowPaid: params.allow_paid === true },
		);
		return {
			status: got.candidates.length > 0 ? "complete" : "no_match",
			model: model.id,
			sent: { frame, service },
			candidates: JSON.parse(JSON.stringify(got.candidates)) as Json,
			human_feedback: [],
		};
	} catch (error) {
		const failed = unavailable(error, ctx) as { [key: string]: Json };
		return { ...failed, sent: { frame, service } };
	}
}

export const referenceAnalyzeWorker: WorkerJob = {
	type: "reference.analyze",
	async run(params, ctx) {
		const set = loadProviders();
		const { provider, model } = workerProvider<ReferenceAnalysis>(
			params,
			CAPABILITIES.referenceAnalysis,
			set,
		);
		const dir = params.artifact_dir;
		const analyze = async (workDir: string) => {
			const result = await provider.analyze(
				{
					model,
					video: String(params.video),
					duration_us: Number(params.duration_us),
					language: String(params.language) as ReferenceLanguage,
					transcript: params.transcript === true,
					full_analysis: params.full_analysis === true,
					...defined({
						artifact_dir: typeof dir === "string" ? dir : undefined,
					}),
				},
				providerRun(ctx, workDir, { allowPaid: params.allow_paid === true }),
			);
			const extras: { [key: string]: Json } = {};
			if (typeof params.music_provider === "string")
				extras.music_recognition = await recognizeMusic(
					set,
					params,
					workDir,
					ctx,
				);
			if (typeof params.font_provider === "string")
				extras.font_candidates = await identifyFont(
					set,
					params,
					result,
					workDir,
					ctx,
				);
			const enriched: ReferenceResult =
				Object.keys(extras).length === 0
					? result
					: { ...result, analysis: { ...(result.analysis ?? {}), ...extras } };
			return enriched as unknown as Json;
		};
		const run = () => inProviderWorkDir(ctx, "reference-", analyze);
		return typeof dir === "string" ? holdingBundle(dir, run) : run();
	},
};

export const referenceDownloadWorker: WorkerJob = {
	type: "reference.download",
	async run(params, ctx) {
		const set = loadProviders();
		const provider = set.registry.require<ReferenceDownload>(
			String(params.provider),
			CAPABILITIES.referenceDownload,
		);
		const projectDir = String(params.project_dir);
		const base = join(ctx.dataDir, "tmp");
		mkdirSync(base, { recursive: true, mode: 0o700 });
		const workDir = mkdtempSync(join(base, "download-"));
		const importDir = join(projectDir, IMPORT_DIR);
		mkdirSync(importDir, { recursive: true });
		const tmp = join(
			importDir,
			`.import.${process.pid}.${crypto.randomUUID()}.tmp`,
		);
		try {
			const got = await provider
				.download(
					{ url: String(params.url) },
					{
						workDir,
						progress: (f, m) => ctx.progress(f * 0.9, m),
						signal: ctx.signal,
					},
				)
				.catch(providerFailure);
			if (ctx.signal.aborted) throw new Error("cancelled");
			ctx.progress(0.92, "프로젝트에 넣는 중");
			const ext = extname(got.file).toLowerCase() || ".mp4";
			const name = `${importName(got.facts.title ?? "reference").slice(0, 100)}${ext}`;
			// next to its destination, so the rename into place is atomic
			moveFile(got.file, tmp);
			const placed = await placeImported(
				projectDir,
				name,
				tmp,
				undefined,
				ctx.assetWorkspace,
			);
			const media = await new MediaCache(
				join(ctx.dataDir, "cache", "media"),
			).get(placed.file, undefined, placed.hashed);
			if (importKind(name, media.metadata) !== "video")
				throw new Error(`${name} is not a video; a reference is a video file`);
			ctx.progress(1, "내려받음");
			const result: DownloadedReference = {
				name,
				path: placed.rel,
				sha256: media.sha256,
				bytes: media.bytes,
				metadata: media.metadata,
				facts: got.facts,
				tool: got.tool,
			};
			return result as unknown as Json;
		} finally {
			rmSync(tmp, { force: true });
			rmSync(workDir, { recursive: true, force: true });
		}
	},
};

export const referenceSeparateWorker: WorkerJob = {
	type: "reference.separate",
	async run(params, ctx) {
		const { provider, model } = workerProvider<ReferenceSeparation>(
			params,
			CAPABILITIES.referenceSeparation,
		);
		const projectDir = String(params.project_dir);
		const out = String(params.out);
		const duration_us = Number(params.duration_us);
		return inProviderWorkDir(ctx, "separate-", async (workDir) => {
			const got = await provider.separate(
				{ model, video: String(params.video), duration_us },
				providerRun(ctx, workDir, { scale: 0.85 }),
			);
			if (ctx.signal.aborted) throw new Error("cancelled");
			ctx.progress(0.88, "효과음 후보");
			const candidates = await sfxCandidatesInFile(got.background, duration_us);
			if (ctx.signal.aborted) throw new Error("cancelled");
			const vocals_path = `${out}/vocals.wav`;
			const background_path = `${out}/background.wav`;
			placeClip(got.vocals, join(projectDir, vocals_path), projectDir);
			placeClip(got.background, join(projectDir, background_path), projectDir);
			ctx.progress(1, "나눔");
			const result: SeparatedReference = {
				vocals_path,
				background_path,
				separated_with: got.separated_with,
				candidates,
			};
			return result as unknown as Json;
		});
	},
};

/** The rea-video provider of a review job (registered by id; review is not a capability of its own). */
function reaVideo(set: ProviderSet): ReaVideoProvider {
	const p = set.registry.require(REA_VIDEO_ID, CAPABILITIES.referenceAnalysis);
	if (!(p instanceof ReaVideoProvider))
		throw new Error(`provider "${REA_VIDEO_ID}" is not the rea-video provider`);
	return p;
}

/**
 * One job at a time on a 분석 묶음: each of them reads its breakdown.json, works on it and writes it back whole, and two
 * jobs run at once, so the later one would drop what the other wrote.
 */
async function holdingBundle<T>(dir: string, run: () => Promise<T>) {
	const lock = bundleLock(dir);
	if (acquirePidLock(lock, false) !== undefined)
		throw new Error(
			"analysis_busy: another job is working on this 분석 묶음; run this again when it has ended",
		);
	try {
		return await run();
	} finally {
		releasePidLock(lock);
	}
}

/** One rea-video command on a 분석 묶음, in a work folder of its own; provider errors become `code: message` job errors. */
async function runOnBundle(
	ctx: WorkerContext,
	dir: string,
	run: (p: ReaVideoProvider, workDir: string) => Promise<Json>,
): Promise<Json> {
	return holdingBundle(dir, () => {
		openBundleInWorker(dir);
		return inProviderWorkDir(ctx, "review-", async (workDir) =>
			run(reaVideo(loadProviders()), workDir),
		);
	});
}

/** What a step answers: the open questions with their files (paths in the 분석 묶음), or the outcome. */
function stepResult(dir: string, step: AnswerStep, result: ReaStep): Json {
	return {
		...(result as unknown as { [key: string]: Json }),
		artifact_dir: dir,
		open: result.open.map(({ task, images }) => {
			const files = taskFiles(step, task);
			return {
				task,
				images: [...images],
				...(files
					? { question_file: files.question, answer_file: files.answer }
					: {}),
			};
		}),
	};
}

export const referenceSurveyWorker: WorkerJob = {
	type: "reference.survey",
	run(params, ctx) {
		const dir = String(params.artifact_dir);
		return runOnBundle(ctx, dir, async (p, workDir) =>
			stepResult(
				dir,
				"survey",
				await p.survey(
					dir,
					String(params.video),
					{ redo: params.redo === true },
					quietRun(ctx, workDir),
				),
			),
		);
	},
};

export const referenceMomentsWorker: WorkerJob = {
	type: "reference.moments",
	run(params, ctx) {
		const dir = String(params.artifact_dir);
		return runOnBundle(ctx, dir, async (p, workDir) =>
			stepResult(
				dir,
				"moments",
				await p.moments(
					dir,
					String(params.video),
					{ redo: params.redo === true },
					quietRun(ctx, workDir),
				),
			),
		);
	},
};

export const referenceTilesWorker: WorkerJob = {
	type: "reference.tiles",
	run(params, ctx) {
		const dir = String(params.artifact_dir);
		return runOnBundle(ctx, dir, async (p, workDir) => ({
			status: "complete",
			artifact_dir: dir,
			...(await p.closeUp(
				dir,
				String(params.video),
				params.request as unknown as CloseUpRequest,
				quietRun(ctx, workDir),
			)),
		}));
	},
};

export const referenceReviewPrepareWorker: WorkerJob = {
	type: "reference.review.prepare",
	run(params, ctx) {
		const dir = String(params.artifact_dir);
		return runOnBundle(ctx, dir, async (p, workDir) => {
			const tasks = obj(
				await p.prepareReview(
					dir,
					String(params.video),
					quietRun(ctx, workDir),
				),
			);
			const shots = Array.isArray(tasks?.shots) ? tasks.shots : [];
			return {
				status: "complete",
				artifact_dir: dir,
				shots: shots.length,
				high_priority: shots.filter((s) => obj(s)?.priority === "high").length,
				tasks_file: join(dir, "review_tasks.json"),
				answers_file: join(dir, "review_answers.json"),
			};
		});
	},
};

export const referenceReviewApplyWorker: WorkerJob = {
	type: "reference.review.apply",
	run(params, ctx) {
		const dir = String(params.artifact_dir);
		const reviewer = String(params.reviewer);
		return runOnBundle(ctx, dir, async (p, workDir) => ({
			status: "complete",
			artifact_dir: dir,
			reviewer,
			...((await p.applyReview(
				dir,
				String(params.video),
				reviewer,
				quietRun(ctx, workDir),
			)) as unknown as { [key: string]: Json }),
		}));
	},
};

export const REFERENCE_WORKER_JOBS: readonly WorkerJob[] = [
	referenceAnalyzeWorker,
	referenceDownloadWorker,
	referenceSeparateWorker,
	referenceSurveyWorker,
	referenceMomentsWorker,
	referenceTilesWorker,
	referenceReviewPrepareWorker,
	referenceReviewApplyWorker,
];
