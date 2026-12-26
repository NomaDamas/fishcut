// The local speech providers: model-bound Python behind the file-in/file-out contract.
//   mlx-qwen3-tts  python/tts_job.py        -> python/tts.py (mlx-audio Qwen3-TTS)
//   supertonic     python/supertonic_job.py -> the vendored Supertonic helper (ONNX Runtime, CPU)
//   whispermlx     python/align_job.py      -> python/item_timings.py (pinned whispermlx)
// The shims (python/*_job.py) translate a request file into calls of the modules beside them.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import {
	hfHubCache,
	missingWeights,
	onPath,
	UV_MISSING,
	UvScriptProvider,
} from "../local.ts";
import {
	filesPresent,
	hasWeights,
	localModel,
	modelDirectory,
	registeredCloneVoices,
} from "../local-discovery.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import type {
	Alignment,
	AlignmentRequest,
	AlignmentResult,
	SynthesisRequest,
	SynthesisResult,
	TextToSpeech,
} from "./types.ts";

export const PYTHON_DIR = join(import.meta.dir, "python");

/** The vendored Supertonic helper (MIT, Supertone Inc.; SUPERTONIC-CODE-LICENSE beside it), next to supertonic_job.py. */
export const SUPERTONIC_HELPER = join(PYTHON_DIR, "supertonic.py");

export class QwenTtsProvider extends UvScriptProvider implements TextToSpeech {
	readonly id = "mlx-qwen3-tts";
	readonly label = "Qwen3-TTS";
	readonly description = "Qwen3-TTS로 이 기기에서 읽어 줍니다.";
	readonly capabilities = [CAPABILITIES.textToSpeech];
	protected readonly script = join(PYTHON_DIR, "tts_job.py");
	override inspectModel(model: ModelEntry, path?: string) {
		const dir = modelDirectory(model, path);
		const result = localModel(
			model,
			path,
			filesPresent(dir, ["config.json", "tokenizer_config.json"]) &&
				hasWeights(dir),
		);
		if (result.availability === "installed" && dir) {
			let compatible = false;
			try {
				const config = JSON.parse(
					readFileSync(join(dir, "config.json"), "utf8"),
				);
				const expected =
					model.params.voice_mode === "clone" ? "base" : "custom_voice";
				compatible =
					config.model_type === "qwen3_tts" &&
					config.tts_model_type === expected &&
					config.tts_model_size === "1b7" &&
					config.tokenizer_type === "qwen3_tts_tokenizer_12hz";
			} catch {}
			if (!compatible)
				return {
					...result,
					supported: false,
					entry: undefined,
					availability: "unknown" as const,
					reason:
						"모델 설정이 선택한 Qwen3-TTS 종류와 호환되지 않거나 확인할 수 없습니다",
				};
		}
		if (model.params.voice_mode !== "clone") return result;
		const voices = registeredCloneVoices();
		return {
			...result,
			options: [
				{
					id: "voice",
					label: "등록한 목소리",
					type: "enum" as const,
					executable: true,
					values: voices,
				},
			],
			entry: result.entry ? { ...result.entry, voices } : undefined,
		};
	}

	async synthesize(
		req: SynthesisRequest,
		ctx: RunContext,
	): Promise<SynthesisResult> {
		const repo = req.model.params.local_path ?? req.model.params.repo;
		if (typeof repo !== "string")
			throw new ProviderError(
				"bad_model",
				`${req.model.id} has no params.repo`,
			);
		const mode = req.model.params.voice_mode;
		if (typeof mode === "string" && mode !== req.voice.mode)
			throw new ProviderError(
				"bad_voice",
				`${req.model.id} takes ${mode} voices, not ${req.voice.mode}`,
			);
		const missing =
			typeof req.model.params.local_path === "string"
				? this.inspectModel(req.model, req.model.params.local_path)
						.availability === "installed"
					? []
					: ["configured model folder"]
				: missingWeights(req.model.weights);
		if (missing.length > 0)
			throw new ProviderError(
				"model_missing",
				`model weights not in the local cache: ${missing.join(", ")}`,
			);
		if (req.sampling?.seed !== undefined)
			throw new ProviderError(
				"bad_sampling",
				`${req.model.id} has no seed; change sampling.temperature for another take`,
			);
		const result = await this.exchange<SynthesisResult>(
			"tts",
			{
				repo,
				voice: req.voice,
				language: req.language,
				lines: req.lines,
				...(req.sampling?.temperature !== undefined
					? { temperature: req.sampling.temperature }
					: {}),
			},
			ctx,
		);
		return result;
	}
}

/** The pinned snapshot folder of a Hugging Face repo in the local cache. */
export function snapshotDir(
	repo: string,
	revision: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	return join(
		hfHubCache(env),
		`models--${repo.replaceAll("/", "--")}`,
		"snapshots",
		revision,
	);
}

/**
 * Supertonic 3 (Korean preset voices M1..M5, F1..F5) on ONNX Runtime, CPU only. Reads only the prepared local
 * snapshot (모델 받기, `./fishcut models download supertonic-3`); never downloads. Deterministic: the same line, voice
 * and seed give the same clip.
 */
export class SupertonicProvider
	extends UvScriptProvider
	implements TextToSpeech
{
	readonly id = "supertonic";
	readonly label = "Supertonic";
	readonly description = "Supertonic 3으로 이 기기의 CPU에서 읽어 줍니다.";
	readonly capabilities = [CAPABILITIES.textToSpeech];
	protected readonly script = join(PYTHON_DIR, "supertonic_job.py");
	override inspectModel(model: ModelEntry, path?: string) {
		const dir = modelDirectory(model, path, this.hubEnv);
		const required = [
			"onnx/tts.json",
			"onnx/unicode_indexer.json",
			"onnx/duration_predictor.onnx",
			"onnx/text_encoder.onnx",
			"onnx/vector_estimator.onnx",
			"onnx/vocoder.onnx",
			...(model.voices ?? []).map((v) => `voice_styles/${v.id}.json`),
		];
		const result = localModel(model, path, filesPresent(dir, required));
		if (result.availability === "installed" && dir) {
			try {
				const config = JSON.parse(
					readFileSync(join(dir, "onnx/tts.json"), "utf8"),
				);
				if (
					typeof config.tts_version !== "string" ||
					config.split !== "opensource-multilingual" ||
					!config.ttl ||
					!config.ae ||
					!config.dp
				)
					throw new Error();
			} catch {
				return {
					...result,
					supported: false,
					entry: undefined,
					availability: "unknown" as const,
					reason: "Supertonic 모델 설정 형식을 확인할 수 없습니다",
				};
			}
		}
		return result;
	}

	/** `env` locates the Hugging Face cache (HF_HUB_CACHE, HF_HOME); tests point it at a folder of their own. */
	constructor(private readonly hubEnv: NodeJS.ProcessEnv = process.env) {
		super();
	}

	/** Local files the model needs that are missing (empty = ready). */
	missingFiles(req: SynthesisRequest): string[] {
		const snapshot = modelDirectory(req.model, undefined, this.hubEnv) ?? "";
		const want = [
			join(snapshot, "onnx", "tts.json"),
			join(snapshot, "onnx", "unicode_indexer.json"),
			join(snapshot, "onnx", "duration_predictor.onnx"),
			join(snapshot, "onnx", "text_encoder.onnx"),
			join(snapshot, "onnx", "vector_estimator.onnx"),
			join(snapshot, "onnx", "vocoder.onnx"),
			join(snapshot, "voice_styles", `${req.voice.name ?? ""}.json`),
			SUPERTONIC_HELPER,
		];
		return want.filter((f) => !existsSync(f));
	}

	async synthesize(
		req: SynthesisRequest,
		ctx: RunContext,
	): Promise<SynthesisResult> {
		const p = req.model.params;
		if (typeof p.repo !== "string" || typeof p.revision !== "string")
			throw new ProviderError(
				"bad_model",
				`${req.model.id} needs params.repo and params.revision`,
			);
		if (req.voice.mode !== "preset" || !req.voice.name)
			throw new ProviderError(
				"bad_voice",
				`${req.model.id} takes a preset voice name (M1..M5, F1..F5), not ${req.voice.mode}`,
			);
		if (req.voice.instruct)
			throw new ProviderError(
				"bad_voice",
				`${req.model.id} takes no speaking instruction`,
			);
		if (req.sampling?.temperature !== undefined)
			throw new ProviderError(
				"bad_sampling",
				`${req.model.id} has no temperature; change sampling.seed for another take`,
			);
		const missing = this.missingFiles(req);
		if (missing.length > 0)
			throw new ProviderError(
				"model_missing",
				`Supertonic files not found locally: ${missing.join(", ")}`,
			);
		return this.exchange<SynthesisResult>(
			"tts",
			{
				helper: SUPERTONIC_HELPER,
				snapshot: modelDirectory(req.model, undefined, this.hubEnv),
				voice: req.voice,
				language: req.language,
				steps: p.steps ?? 8,
				// "rate": the job picks the model speed per line from the target rate (#1075)
				speed: typeof p.speed === "number" ? p.speed : 1,
				...(p.speed === "rate" && req.rate !== undefined
					? { rate: req.rate }
					: {}),
				threads: p.threads ?? 2,
				seed: req.sampling?.seed ?? p.seed ?? 0,
				lines: req.lines,
			},
			ctx,
		);
	}
}

export class WhisperMlxProvider extends UvScriptProvider implements Alignment {
	readonly id = "whispermlx";
	readonly label = "Whisper";
	readonly description =
		"Whisper로 이 기기에서 말을 글로 옮기고 단어마다 시각을 맞춥니다.";
	readonly capabilities = [CAPABILITIES.alignment];
	protected readonly script = join(PYTHON_DIR, "align_job.py");

	override async available(): Promise<{ ok: boolean; reason?: string }> {
		const base = await super.available();
		if (!base.ok) return base;
		if (!onPath("uvx")) return { ok: false, reason: UV_MISSING };
		return { ok: true };
	}

	async align(
		req: AlignmentRequest,
		ctx: RunContext,
	): Promise<AlignmentResult> {
		const p = req.model.params;
		const alignModels = (p.align_models ?? {}) as { [lang: string]: string };
		// whispermlx fetches the models it reads by itself, for minutes in which nothing else moves: the first run says so
		const others = new Set(Object.values(alignModels));
		others.delete(alignModels[req.language] ?? "");
		const fetching = missingWeights(
			req.model.weights?.filter((repo) => !others.has(repo)),
		);
		const raw = await this.exchange<{
			words: { text: string; start: number; end: number }[];
			raw: string;
			command: string[];
		}>(
			"align",
			{
				audio: req.audio,
				language: req.language,
				whisper_model: p.whisper_model ?? "large-v3-turbo",
				align_model: alignModels[req.language] ?? null,
				chunk_size: p.chunk_size ?? 15,
				work_dir: join(ctx.workDir, "whispermlx"),
				...(fetching.length > 0
					? { message: "단어 시각 모델 받는 중 (처음 한 번)" }
					: {}),
			},
			ctx,
		);
		return {
			words: raw.words.map((w) => ({
				text: w.text,
				start_us: Math.round(w.start * 1e6),
				end_us: Math.round(Math.max(w.end, w.start) * 1e6),
			})),
			info: {
				command: raw.command,
				model: req.model.id,
				language: req.language,
			},
		};
	}
}
