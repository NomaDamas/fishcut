// The rea-video reference provider (#1220): the installed `rea-video` CLI (github.com/JuneYaooo/rea-video, Apache-2.0)
// decomposes a reference into shots, audio, packaging and a remake plan. It is a LocalProvider: every run goes
// through `exchange()`, so the program gets the pinned ffmpeg (its bin folder first on PATH; rea-video runs ffmpeg by
// name), its own process group (a cancel and the time limit stop rea-video and every child, SIGTERM then SIGKILL),
// and the shared failure codes (`tool_missing`, `provider_failed` for a non-zero exit, `no_result`, `bad_result`,
// `cancelled`; `timeout` here).
//
// rea-video writes a folder, not a result file, so the argv is a /bin/sh line that runs it with its arguments as
// positional parameters (nothing is interpolated) and then copies the folder's own JSON (breakdown.json,
// review_tasks.json) to the exchange's result file. `survey`, `moments` and `tiles` answer on stdout instead, and that
// text becomes the result file.
//
// `survey` (편집점 조사) and `moments` (핵심 순간 찾기) stop at each question and go on when they run again after an
// answer (rea-questions.ts). The survey runs before decompose: decompose cuts by `survey/timeline.json` when it finds
// one in its output folder, so analyze() carries the survey of the same file there. Neither ever gets `--vlm`.
//
// What leaves the machine: only with full analysis AND a job that allowed a paid call (RunContext.allowPaid) does
// rea-video run its VLM (`--vlm`), which sends shot frames, short clips and a low-resolution copy of the whole video,
// with their sound, to the OpenAI-compatible endpoint the person configured for rea-video (REA_VLM_*). Otherwise it
// runs `--no-vlm` and the VLM variables are blanked, so a rea-video .env or prefs file cannot turn it on. Under
// FISHCUT_API_FAKE_ONLY=1 (the tests) the VLM variables are blanked even then, so a test never hands rea-video a real
// endpoint or key. ASR (local SenseVoice through sherpa-onnx) runs only with full analysis and a transcript; rea-video
// downloads that speech model (~160 MB) on its first use.

import { randomUUID } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { sha256FileSync } from "../../file-hash.ts";
import type { Json } from "../../kernel/index.ts";
import { FAKE_ONLY_ENV } from "../api.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { type ExchangeFiles, LocalProvider, onPath } from "../local.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import { REA_VIDEO_ID } from "./ids.ts";
import { bundleFault } from "./rea-bundle.ts";
import {
	isBundlePicture,
	REVIEW_ANSWERS_FILE,
	type ReviewedLabel,
	reviewedLabels,
} from "./rea-questions.ts";
import type {
	ReferenceAnalysis,
	ReferenceRequest,
	ReferenceResult,
	TranscriptLine,
} from "./types.ts";

export { REA_VIDEO_ID } from "./ids.ts";
/** Longest decompose; past it the process group is stopped like a cancel and the run fails with `timeout`. */
export const REA_VIDEO_MAX_MS = 15 * 60 * 1000;
/** The limit in effect (`FISHCUT_REA_VIDEO_MAX_MS` lowers it, for tests). */
function limitMs(fallback: number): number {
	const v = Number(process.env.FISHCUT_REA_VIDEO_MAX_MS);
	return Number.isFinite(v) && v > 0 ? Math.min(v, fallback) : fallback;
}
/** Longest review / apply-review (they rewrite files, no analysis). */
export const REA_REVIEW_MAX_MS = 5 * 60 * 1000;
/** Longest one step of a survey or of moments (it reads every frame of the video once). */
export const REA_STEP_MAX_MS = 10 * 60 * 1000;
/** Longest close-up (a few frames). */
export const REA_TILES_MAX_MS = 2 * 60 * 1000;
/** Which file a survey is of (`source_sha256`). Outside `survey/`, which rea-video empties when it starts over. */
export const SURVEY_STAMP = "fishcut-survey.json";
/** Folder of the close-ups in a 분석 묶음. */
export const CLOSE_UP_DIR = "zoom";
/** Most frames of one close-up. */
export const CLOSE_UP_MAX_FRAMES = 24;
/** Environment variables rea-video reads its VLM endpoint and key from (rea_video/vlm.py). */
export const REA_VLM_ENV = [
	"REA_VLM_BASE_URL",
	"REA_VLM_API_KEY",
	"REA_VLM_MODEL",
	"VIDEO_ANALYSIS_BASE_URL",
	"VIDEO_ANALYSIS_API_KEY",
	"VIDEO_ANALYSIS_MODEL_NAME",
	"GEMINI3_BASE_URL",
	"GEMINI3_API_KEY",
	"GEMINI3_MODEL_NAME",
] as const;
/** A reviewer name for `apply-review --by`: no control characters, 1..64 characters. */
export const REVIEWER_PATTERN = /^[^\p{Cc}]{1,64}$/u;

/** The program: FISHCUT_REA_VIDEO_BIN (an absolute path or a name on PATH), else `rea-video`. */
export const reaVideoBin = (): string =>
	process.env.FISHCUT_REA_VIDEO_BIN || "rea-video";

/** Runs "$@" (rea-video and its arguments), then copies $src to $result when rea-video left it. */
const RUN_AND_COPY =
	'src="$1"; result="$2"; shift 2; "$@" || exit $?; if [ -f "$src" ]; then cp "$src" "$result"; fi';

/** Runs "$@" and keeps the JSON it prints as $result; a command that ends in words instead is `{"status":"done"}`. */
const RUN_AND_KEEP =
	'result="$1"; shift; out=$("$@") || exit $?; case "$out" in "{"*) printf "%s\\n" "$out" > "$result";; *) printf "%s\\n" "$out"; printf "{\\"status\\":\\"done\\"}\\n" > "$result";; esac';

/**
 * rea-video's report language (`--lang`, zh|en) and subtitle OCR language (`--ocr-lang`, zh|ja|ko) for a reference
 * language. rea-video has no Korean report, so a Korean reference gets an English report (`report_supported: false`,
 * shown on screen) and Korean subtitle OCR. zh OCR also reads English.
 */
export function reaLanguages(language: string): {
	readonly report: "en";
	readonly ocr: "ko" | "zh";
	readonly report_supported: boolean;
} {
	return {
		report: "en",
		ocr: language === "ko" ? "ko" : "zh",
		report_supported: language !== "ko",
	};
}

/** The decompose arguments after the program name (exported for tests). */
export function decomposeArgs(
	video: string,
	out: string,
	opts: {
		readonly language: string;
		readonly vlm: boolean;
		readonly asr: boolean;
	},
): string[] {
	const lang = reaLanguages(opts.language);
	return [
		"decompose",
		video,
		"-o",
		out,
		"--lang",
		lang.report,
		"--ocr-lang",
		lang.ocr,
		opts.vlm ? "--vlm" : "--no-vlm",
		...(opts.asr ? [] : ["--no-asr"]),
	];
}

type Obj = { readonly [key: string]: unknown };
const obj = (v: unknown): Obj | undefined =>
	typeof v === "object" && v !== null && !Array.isArray(v)
		? (v as Obj)
		: undefined;
const json = (v: unknown): Json =>
	JSON.parse(JSON.stringify(v ?? null)) as Json;

/** A JSON object in a file, undefined when there is none or it is something else. */
function readObj(file: string): Obj | undefined {
	try {
		return obj(JSON.parse(readFileSync(file, "utf8")));
	} catch {
		return undefined;
	}
}

/** What a survey or moments step answers: open questions with their pictures (paths in the folder), or the outcome. */
export interface ReaStep {
	readonly status: "waiting" | "done";
	/** rea-video's name of the round: cuts, keyframes (survey), find, pin_r1.., explain (moments). */
	readonly stage?: string;
	readonly open: readonly {
		readonly task: string;
		readonly images: readonly string[];
	}[];
	/** Outcome of a survey that is done. */
	readonly shots?: number;
	readonly cuts?: number;
	readonly keyframes?: number;
	/** Outcome of moments that are done. */
	readonly moments?: readonly {
		readonly id: string;
		readonly kind: string;
		readonly at_us: number;
		readonly what: string;
	}[];
}

/** A close-up: frames of one range side by side (`rea-video tiles`). */
export interface CloseUpRequest {
	readonly start_us: number;
	readonly end_us: number;
	readonly every_us: number;
	/** The part of the picture to enlarge: x0, y0, x1, y1 in 0..1. */
	readonly focus?: readonly [number, number, number, number];
	/** Lines at every tenth of the picture, to read a position. */
	readonly grid?: boolean;
}

/** How many frames a close-up takes (rea-video steps from the start and leaves the end out). */
export const closeUpFrames = (r: CloseUpRequest): number =>
	Math.ceil((r.end_us - r.start_us) / r.every_us);

/** The tiles arguments after the program name (exported for tests). One row is one picture of about 1920 px. */
export function tilesArgs(
	video: string,
	out: string,
	r: CloseUpRequest,
): string[] {
	const n = closeUpFrames(r);
	const cols = Math.min(n, r.focus ? 4 : 6);
	return [
		"tiles",
		video,
		"--start",
		String(r.start_us / 1e6),
		"--end",
		String(r.end_us / 1e6),
		"--every",
		String(r.every_us / 1e6),
		"--cols",
		String(cols),
		"--cell",
		String(Math.min(960, Math.floor(1920 / cols))),
		"--max",
		String(n),
		...(r.focus ? ["--focus", r.focus.join(",")] : []),
		...(r.grid ? ["--grid"] : []),
		"-o",
		out,
	];
}

/** The question files rea-video named in a step's answer, as ids and picture paths in the folder. */
function openTasks(answer: Obj): ReaStep["open"] {
	const files = Array.isArray(answer.tasks) ? answer.tasks.map(String) : [];
	return files.map((file) => {
		const images = readObj(file)?.images;
		return {
			task: basename(file, ".task.json"),
			images: Array.isArray(images) ? images.filter(isBundlePicture) : [],
		};
	});
}

/** The survey of this file in a 분석 묶음 folder: its stamp names the same bytes. */
const surveyMatches = (dir: string, sha256: string): boolean =>
	readObj(join(dir, SURVEY_STAMP))?.source_sha256 === sha256;

/** Replace `dir` with a copy of `from` by renames on the same disk, so old frames and review answers never mix in. */
export function replaceDir(from: string, dir: string): void {
	const parent = dirname(dir);
	mkdirSync(parent, { recursive: true });
	const tag = randomUUID();
	const fresh = join(parent, `.rea-video.new.${tag}`);
	const old = join(parent, `.rea-video.old.${tag}`);
	cpSync(from, fresh, { recursive: true });
	if (existsSync(dir)) renameSync(dir, old);
	renameSync(fresh, dir);
	rmSync(old, { recursive: true, force: true });
}

/** Keys whose strings are words read off the video. rea-video never opens them, and a path on screen is just words. */
const WORDS = new Set(["text", "texts"]);

/**
 * Which key of a breakdown.json names a file outside the folder, if any: rea-video opens the pictures named there
 * whatever they are called and draws them into pictures of the folder. The ids it makes file names from are checked
 * with the rest of the folder (rea-bundle.ts).
 */
function leadsOutside(
	value: unknown,
	dir: string,
	video: string,
	key = "",
): string | undefined {
	if (typeof value === "string") {
		if (WORDS.has(key) || !(value.startsWith("/") || value.includes("..")))
			return undefined;
		const path = resolve(dir, value);
		if (!existsSync(path)) return undefined;
		const real = realpathSync(path);
		return real === realpathSync(video) ||
			real.startsWith(`${realpathSync(dir)}/`)
			? undefined
			: key;
	}
	if (typeof value !== "object" || value === null) return undefined;
	for (const [name, child] of Object.entries(value)) {
		const found = leadsOutside(
			child,
			dir,
			video,
			Array.isArray(value) ? key : name,
		);
		if (found !== undefined) return found;
	}
	return undefined;
}

/**
 * A rea-video home for one run on a 분석 묶음 that knows where the reference's video is. rea-video cuts pictures from the
 * video breakdown.json names: by file name only, looked up in `$REA_VIDEO_HOME/sources.json` (which has nothing for a
 * project that was moved or came from another machine) and then beside the folder. It takes any other path there as it
 * is, so a 분석 묶음 from someone else could turn another video of this computer into pictures of the folder: refused.
 * Everything else in the person's own home (prefs, corrections) is linked, not copied.
 */
function homeKnowing(
	dir: string,
	video: string,
	workDir: string,
): string | undefined {
	const breakdown = readObj(join(dir, "breakdown.json"));
	const stray = leadsOutside(breakdown, dir, video);
	if (stray !== undefined)
		throw new ProviderError(
			"bad_request",
			`"${stray}" in breakdown.json leads outside the 분석 묶음; run reference.analyze again`,
		);
	const { path, sha256_head: key } = obj(breakdown?.source) ?? {};
	// Without a source rea-video has no video to open. Python reads JSON that JavaScript does not (NaN): not a pass.
	if (breakdown && !path) return undefined;
	const named =
		typeof path === "string" &&
		(basename(path) === path ||
			// rea-video once wrote the whole path of the video; the project may have moved since
			(isAbsolute(path) &&
				(!existsSync(path) || realpathSync(path) === realpathSync(video))));
	if (!named || typeof key !== "string" || key === "")
		throw new ProviderError(
			"bad_request",
			"breakdown.json does not name this reference's video; run reference.analyze again",
		);
	const own = process.env.REA_VIDEO_HOME || join(homedir(), ".rea-video");
	const home = mkdtempSync(join(workDir, "rea-home-"));
	for (const name of existsSync(own) ? readdirSync(own) : [])
		if (name !== "sources.json") symlinkSync(join(own, name), join(home, name));
	writeFileSync(join(home, "sources.json"), JSON.stringify({ [key]: video }));
	return home;
}

export class ReaVideoProvider
	extends LocalProvider
	implements ReferenceAnalysis
{
	readonly id = REA_VIDEO_ID;
	readonly label = "rea-video 레퍼런스 분석";
	readonly description =
		"이 기기에 설치된 rea-video로 컷, 소리, 재현을 분석합니다.";
	readonly capabilities = [CAPABILITIES.referenceAnalysis];
	/** argv per exchange, keyed by its request file (command() only gets the files). */
	readonly #argv = new Map<string, string[]>();
	#vlmAllowed = false;
	#home: string | undefined;

	/** Cheap: looks the program up and never runs it (the daemon calls this while it lists models). */
	override async available(): Promise<{ ok: boolean; reason?: string }> {
		const b = reaVideoBin();
		const found = isAbsolute(b) ? existsSync(b) : onPath(b) !== undefined;
		return found
			? { ok: true }
			: {
					ok: false,
					reason: `${b} is not installed (install rea-video, or set FISHCUT_REA_VIDEO_BIN)`,
				};
	}

	protected override command(files: ExchangeFiles): string[] {
		const argv = this.#argv.get(files.request);
		if (!argv)
			throw new ProviderError("bad_request", `${this.id}: no command queued`);
		return argv;
	}

	/**
	 * Blank the VLM variables unless this run may call the VLM (rea-video treats an empty value as unset); always
	 * under FISHCUT_API_FAKE_ONLY=1.
	 */
	protected override env(): Record<string, string> {
		if (this.#vlmAllowed && process.env[FAKE_ONLY_ENV] !== "1") return {};
		return {
			...Object.fromEntries(REA_VLM_ENV.map((k) => [k, ""])),
			...(this.#home ? { REA_VIDEO_HOME: this.#home } : {}),
		};
	}

	/**
	 * One rea-video command through exchange(), stopped after `maxMs` (code `timeout`). `copy` is the file rea-video
	 * leaves its answer in; without one the answer is what it prints.
	 */
	async #run(
		name: string,
		args: readonly string[],
		copy: string | undefined,
		request: object,
		ctx: RunContext,
		maxMs: number,
	): Promise<unknown> {
		const ready = await this.available();
		if (!ready.ok)
			throw new ProviderError("tool_missing", `${this.id}: ${ready.reason}`);
		maxMs = limitMs(maxMs);
		const requestFile = join(ctx.workDir, `${name}.request.json`);
		this.#argv.set(requestFile, [
			"/bin/sh",
			"-c",
			copy === undefined ? RUN_AND_KEEP : RUN_AND_COPY,
			"rea-video-run",
			...(copy === undefined ? [] : [copy]),
			join(ctx.workDir, `${name}.result.json`),
			reaVideoBin(),
			...args,
		]);
		const limit = new AbortController();
		const stop = () => limit.abort();
		ctx.signal?.addEventListener("abort", stop, { once: true });
		if (ctx.signal?.aborted) stop();
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			limit.abort();
		}, maxMs);
		try {
			return await this.exchange<unknown>(name, request, {
				...ctx,
				signal: limit.signal,
			});
		} catch (error) {
			if (
				timedOut &&
				!ctx.signal?.aborted &&
				error instanceof ProviderError &&
				error.code === "cancelled"
			)
				throw new ProviderError(
					"timeout",
					`${this.id}: ${args[0]} ran longer than ${Math.round(maxMs / 1000)} s and was stopped`,
				);
			throw error;
		} finally {
			clearTimeout(timer);
			ctx.signal?.removeEventListener("abort", stop);
			this.#argv.delete(requestFile);
		}
	}

	async analyze(
		req: ReferenceRequest,
		ctx: RunContext,
	): Promise<ReferenceResult> {
		if (!existsSync(req.video))
			throw new ProviderError(
				"bad_request",
				`reference video does not exist: ${req.video}`,
			);
		const full = req.full_analysis === true;
		const vlm = full && ctx.allowPaid === true;
		const asr = full && req.transcript;
		const out = join(ctx.workDir, "rea-video");
		const sha256 = sha256FileSync(req.video);
		const survey = this.#carrySurvey(req.artifact_dir, out, sha256);
		const args = decomposeArgs(req.video, out, {
			language: req.language,
			vlm,
			asr,
		});
		if (vlm)
			ctx.notice?.(
				`${this.id}: full analysis sends shot frames, clips and a low-resolution copy of the video to the VLM endpoint configured for rea-video (REA_VLM_*)`,
			);
		this.#vlmAllowed = vlm;
		let breakdown: Obj | undefined;
		try {
			breakdown = obj(
				await this.#run(
					"decompose",
					args,
					join(out, "breakdown.json"),
					{ video: req.video, language: req.language, vlm, asr },
					ctx,
					REA_VIDEO_MAX_MS,
				),
			);
		} finally {
			this.#vlmAllowed = false;
		}
		if (!breakdown)
			throw new ProviderError(
				"bad_result",
				`${this.id}: breakdown.json is not an object`,
			);
		return this.#result(req, breakdown, out, {
			full,
			vlm,
			asr,
			sha256,
			survey: obj(breakdown.survey) ? "used" : survey,
		});
	}

	/**
	 * Puts the survey the 분석 묶음 already has into the folder decompose is about to write, so its cuts are used and it
	 * is still there afterwards. Says what became of it; decompose itself ignores a survey it cannot use in silence.
	 */
	#carrySurvey(
		dir: string | undefined,
		out: string,
		sha256: string,
	): "none" | "unusable" | "of_another_file" | "unfinished" | "not_used" {
		if (!dir || !existsSync(join(dir, "survey"))) return "none";
		// The analysis makes the folder anew, so a survey nobody may open is left behind instead of stopping it.
		if (bundleFault(dir, ["survey", SURVEY_STAMP])) return "unusable";
		if (!surveyMatches(dir, sha256)) return "of_another_file";
		cpSync(join(dir, "survey"), join(out, "survey"), { recursive: true });
		cpSync(join(dir, SURVEY_STAMP), join(out, SURVEY_STAMP));
		return existsSync(join(out, "survey", "timeline.json"))
			? "not_used"
			: "unfinished";
	}

	#result(
		req: ReferenceRequest,
		breakdown: Obj,
		out: string,
		run: {
			full: boolean;
			vlm: boolean;
			asr: boolean;
			sha256: string;
			survey: string;
		},
	): ReferenceResult {
		const summary = obj(breakdown.summary);
		const duration = Number(summary?.duration ?? req.duration_us / 1e6);
		const shots = Array.isArray(breakdown.shots) ? breakdown.shots : [];
		const cuts = shots
			.map((s) => Number(obj(s)?.start ?? Number.NaN))
			.filter((n) => Number.isFinite(n) && n > 0 && n < duration)
			.sort((a, b) => a - b);
		const speech = obj(breakdown.speech);
		const heard: TranscriptLine[] = [];
		if (run.asr && speech?.ok === true && Array.isArray(speech.lines))
			for (const l of speech.lines) {
				const line = obj(l);
				const start = Number(line?.start);
				const end = Number(line?.end);
				const text = typeof line?.text === "string" ? line.text.trim() : "";
				// lines inside the reference only: notes sit on its own time
				if (
					Number.isFinite(start) &&
					start >= 0 &&
					end > start &&
					start * 1e6 < req.duration_us &&
					text
				)
					heard.push({
						start_us: Math.round(start * 1e6),
						end_us: Math.min(Math.round(end * 1e6), req.duration_us),
						text,
					});
			}
		const vlmInfo = obj(obj(breakdown.analysis)?.vlm);
		const tool = obj(breakdown.tool);
		const version = typeof tool?.version === "string" ? tool.version : null;
		const lang = reaLanguages(req.language);
		// a transcript that came back empty always says why
		const transcript = !req.transcript
			? { status: "not_requested" }
			: !run.full
				? { status: "needs_full_analysis" }
				: speech?.ok === true
					? { status: "complete", lines: heard.length }
					: {
							status: "unavailable",
							reason:
								typeof speech?.reason === "string"
									? speech.reason
									: "no_speech",
						};
		const vlm = !run.full
			? { status: "disabled" }
			: !run.vlm
				? { status: "paid_not_allowed" }
				: { status: String(vlmInfo?.status ?? "unknown") };
		const fullStatus = !run.full
			? "disabled"
			: vlm.status === "ok" &&
					(!req.transcript || transcript.status === "complete")
				? "complete"
				: "partial";
		const metadata = {
			provider: this.id,
			version,
			source_sha256: run.sha256,
			survey: run.survey,
			options: {
				requested_language: req.language,
				report_language: lang.report,
				ocr_language: lang.ocr,
				transcript: req.transcript,
				full_analysis: run.full,
				vlm: run.vlm,
				asr: run.asr,
			},
			artifacts: req.artifact_dir ?? null,
		};
		if (req.artifact_dir) {
			writeFileSync(
				join(out, "fishcut-run.json"),
				`${JSON.stringify(metadata, null, 2)}\n`,
			);
			replaceDir(out, req.artifact_dir);
		}
		return {
			cuts_us: [...new Set(cuts)].map((n) => Math.round(n * 1e6)),
			lines: heard,
			transcript_source:
				heard.length > 0
					? `rea-video ${version ?? ""} ${String(speech?.engine ?? "")}`
							.replace(/\s+/g, " ")
							.trim()
					: null,
			analysis: {
				summary: json(summary),
				shots: json(shots),
				// only what rea-video reported; nothing is filled in here
				audio: json(breakdown.audio ?? null),
				remake: json(breakdown.production_plan ?? null),
				packaging: json(breakdown.packaging ?? null),
				language: {
					requested: req.language,
					report: lang.report,
					report_supported: lang.report_supported,
				},
				transcript: json(transcript),
				full_analysis: json({ status: fullStatus, vlm }),
				metadata: json(metadata),
			},
		};
	}

	/**
	 * `rea-video survey <video> -o <dir> --no-vlm` (편집점 조사): goes as far as the answers allow. A survey of another
	 * file, or `redo`, starts over.
	 */
	async survey(
		dir: string,
		video: string,
		opts: { readonly redo?: boolean },
		ctx: RunContext,
	): Promise<ReaStep> {
		const sha256 = sha256FileSync(video);
		if (opts.redo || !surveyMatches(dir, sha256)) {
			rmSync(join(dir, "survey"), { recursive: true, force: true });
			mkdirSync(dir, { recursive: true });
			const stamp = join(dir, SURVEY_STAMP);
			const fresh = `${stamp}.${randomUUID()}.tmp`;
			writeFileSync(fresh, `${JSON.stringify({ source_sha256: sha256 })}\n`);
			renameSync(fresh, stamp);
		}
		const answer = this.#step(
			await this.#run(
				"survey",
				["survey", video, "-o", dir, "--no-vlm"],
				undefined,
				{ dir, video },
				ctx,
				REA_STEP_MAX_MS,
			),
		);
		if (answer.status === "waiting")
			return {
				status: "waiting",
				stage: String(answer.stage ?? ""),
				open: openTasks(answer),
			};
		return {
			status: "done",
			open: [],
			shots: Number(answer.shots ?? 0),
			cuts: Number(answer.cuts ?? 0),
			keyframes: Number(answer.keyframes ?? 0),
		};
	}

	/**
	 * `rea-video moments <dir> --no-vlm` (핵심 순간 찾기) on an analysed folder: goes as far as the answers allow and,
	 * once every question is answered, writes the moments, their clips and the report. `redo` drops earlier answers.
	 */
	async moments(
		dir: string,
		video: string,
		opts: { readonly redo?: boolean },
		ctx: RunContext,
	): Promise<ReaStep> {
		const answer = this.#step(
			await this.#onOwnVideo(dir, video, ctx, () =>
				this.#run(
					"moments",
					["moments", dir, "--no-vlm", ...(opts.redo ? ["--redo"] : [])],
					undefined,
					{ dir, video },
					ctx,
					REA_STEP_MAX_MS,
				),
			),
		);
		if (answer.status === "waiting")
			return {
				status: "waiting",
				stage: String(answer.stage ?? ""),
				open: openTasks(answer),
			};
		const items = obj(readObj(join(dir, "breakdown.json"))?.moments)?.items;
		return {
			status: "done",
			open: [],
			moments: (Array.isArray(items) ? items : []).map((raw) => {
				const it = obj(raw);
				return {
					id: String(it?.id ?? ""),
					kind: String(it?.kind ?? ""),
					at_us: Math.round(Number(it?.t ?? 0) * 1e6),
					what: String(it?.what ?? ""),
				};
			}),
		};
	}

	/** Runs a command on the 분석 묶음 in `dir` that opens the video its breakdown.json names. */
	async #onOwnVideo(
		dir: string,
		video: string,
		ctx: RunContext,
		run: () => Promise<unknown>,
	): Promise<unknown> {
		this.#home = homeKnowing(dir, video, ctx.workDir);
		try {
			return await run();
		} finally {
			this.#home = undefined;
		}
	}

	#step(raw: unknown): Obj {
		const answer = obj(raw);
		if (answer?.status !== "waiting" && answer?.status !== "done")
			throw new ProviderError(
				"bad_result",
				`${this.id}: the answer has no status (waiting or done)`,
			);
		return answer;
	}

	/** `rea-video tiles`: frames of one range as pictures in the folder's `zoom/`; the paths are inside the folder. */
	async closeUp(
		dir: string,
		video: string,
		request: CloseUpRequest,
		ctx: RunContext,
	): Promise<{ images: string[]; times_us: number[] }> {
		const n = closeUpFrames(request);
		if (!(n >= 1 && n <= CLOSE_UP_MAX_FRAMES))
			throw new ProviderError(
				"bad_request",
				`a close-up shows 1..${CLOSE_UP_MAX_FRAMES} frames, not ${n}`,
			);
		const ms = (us: number) => Math.round(us / 1000);
		const name = [
			`${ms(request.start_us)}-${ms(request.end_us)}-${ms(request.every_us)}`,
			...(request.focus
				? [request.focus.map((v) => Math.round(v * 100)).join("-")]
				: []),
			...(request.grid ? ["grid"] : []),
		].join("_");
		const made = join(ctx.workDir, CLOSE_UP_DIR);
		mkdirSync(made, { recursive: true });
		const answer = obj(
			await this.#run(
				"tiles",
				tilesArgs(video, join(made, `t${name}.jpg`), request),
				undefined,
				{ dir, video, ...request },
				ctx,
				REA_TILES_MAX_MS,
			),
		);
		const files = Array.isArray(answer?.tiles) ? answer.tiles : [];
		if (files.length === 0)
			throw new ProviderError("no_result", `${this.id}: tiles made no picture`);
		const into = join(dir, CLOSE_UP_DIR);
		mkdirSync(into, { recursive: true });
		const images = files.map((file) => {
			const name = basename(String(file));
			cpSync(join(made, name), join(into, name));
			return `${CLOSE_UP_DIR}/${name}`;
		});
		const times = Array.isArray(answer?.times) ? answer.times : [];
		return { images, times_us: times.map((t) => Math.round(Number(t) * 1e6)) };
	}

	/** `rea-video review <dir>`: writes review_tasks.json and a review_answers.json template for an agent or a person. */
	async prepareReview(
		dir: string,
		video: string,
		ctx: RunContext,
	): Promise<Json> {
		return json(
			await this.#onOwnVideo(dir, video, ctx, () =>
				this.#run(
					"review",
					["review", dir],
					join(dir, "review_tasks.json"),
					{ dir },
					ctx,
					REA_REVIEW_MAX_MS,
				),
			),
		);
	}

	/** `rea-video apply-review <dir> --by=<reviewer>`: merges review_answers.json and rewrites breakdown.json. */
	async applyReview(
		dir: string,
		video: string,
		reviewer: string,
		ctx: RunContext,
	): Promise<{
		readonly summary: Json;
		readonly labels: readonly ReviewedLabel[];
	}> {
		if (!REVIEWER_PATTERN.test(reviewer))
			throw new ProviderError(
				"bad_request",
				"reviewer must be 1..64 characters without control characters",
			);
		// `--by=<value>`: a value that starts with "-" stays a value and is never read as an option
		const breakdown = await this.#onOwnVideo(dir, video, ctx, () =>
			this.#run(
				"apply-review",
				["apply-review", dir, `--by=${reviewer}`],
				join(dir, "breakdown.json"),
				{ dir, reviewer },
				ctx,
				REA_REVIEW_MAX_MS,
			),
		);
		return {
			summary: json(obj(breakdown)?.summary ?? null),
			labels: reviewedLabels(
				breakdown,
				readObj(join(dir, REVIEW_ANSWERS_FILE)),
			),
		};
	}
}
