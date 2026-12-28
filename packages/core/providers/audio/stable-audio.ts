import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import { catalogModel } from "../discovery-metadata.ts";
import type {
	DiscoveredModel,
	DiscoveryContext,
	DiscoveryResult,
} from "../discovery-types.ts";
import { type ExchangeFiles, LocalProvider } from "../local.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import rules from "./stable-audio-runtime.json" with { type: "json" };
import type { AudioGeneration, AudioRequest, AudioResult } from "./types.ts";

export const STABLE_AUDIO_SCRIPT = join(
	import.meta.dir,
	"python",
	"stable_audio_job.py",
);
export const STABLE_AUDIO_HOME_ENV = "FISHCUT_STABLE_AUDIO_HOME";
export const STABLE_AUDIO_PYTHON_ENV = "FISHCUT_STABLE_AUDIO_PYTHON";
function file(path: string): boolean {
	try {
		return statSync(path).isFile() && statSync(path).size > 0;
	} catch {
		return false;
	}
}

interface Installation {
	root: string;
	runtime: string;
	python: string;
}

/** Existing official SA3 MLX CLI, invoked with an installed Python. Never starts a server. */
export class StableAudioProvider
	extends LocalProvider
	implements AudioGeneration
{
	readonly id = "stable-audio-3";
	readonly label = "Stable Audio 3 Medium";
	readonly description =
		"이 기기에 설치된 Stable Audio 3 Medium으로 음악과 효과음을 만듭니다.";
	readonly capabilities = [
		CAPABILITIES.musicGeneration,
		CAPABILITIES.soundEffectGeneration,
	];
	constructor(private readonly options: { env?: NodeJS.ProcessEnv } = {}) {
		super();
	}
	/** The folder a person named: the configured path, the model's own, else the environment's. None named: undefined. */
	private installation(
		model?: ModelEntry,
		path?: string,
	): Installation | undefined {
		const env = this.options.env ?? process.env;
		const root =
			path ??
			(typeof model?.params.local_path === "string"
				? model.params.local_path
				: undefined) ??
			env[STABLE_AUDIO_HOME_ENV];
		if (!root) return undefined;
		const runtime = file(join(root, "scripts", "sa3_mlx.py"))
			? root
			: join(root, "vendor", "stable-audio-3", "optimized", "mlx");
		const python =
			typeof model?.params.local_python === "string"
				? model.params.local_python
				: (env[STABLE_AUDIO_PYTHON_ENV] ??
					join(root, ".venv", "bin", "python"));
		return {
			root: resolve(root),
			runtime: resolve(runtime),
			python: resolve(python),
		};
	}
	override discoveryRevision() {
		const env = this.options.env ?? process.env;
		return `${this.id}:${env[STABLE_AUDIO_HOME_ENV] ?? ""}:${env[STABLE_AUDIO_PYTHON_ENV] ?? ""}`;
	}
	private complete(config: Installation | undefined): config is Installation {
		return (
			config !== undefined &&
			[
				config.python,
				...[...rules.scripts, ...rules.weights].map((p) =>
					join(config.runtime, p),
				),
			].every(file)
		);
	}
	override async available() {
		return this.complete(this.installation())
			? { ok: true }
			: {
					ok: false,
					reason:
						"설치된 Stable Audio 3 Medium 폴더와 Python을 연결하세요 (자동 설치하지 않음)",
				};
	}
	override inspectModel(model: ModelEntry, path?: string): DiscoveredModel {
		const config = this.installation(model, path);
		const installed = this.complete(config);
		return {
			...catalogModel(model),
			source: "local",
			folder_configurable: true,
			supported: true,
			availability: installed ? "installed" : "missing",
			reason: installed
				? null
				: "설치된 Python과 Stable Audio 3 Medium 가중치가 있는 폴더를 연결하세요. 자동으로 내려받지 않습니다",
			options: [
				{
					id: "duration_seconds",
					label: "길이 (초)",
					type: "number",
					min: rules.duration_seconds.min,
					max: rules.duration_seconds.max,
					executable: true,
				},
				{
					id: "seed",
					label: "시드",
					type: "number",
					min: rules.seed.min,
					max: rules.seed.max,
					executable: true,
				},
			],
			entry: {
				...model,
				params: {
					...model.params,
					...(config
						? { local_path: config.root, local_python: config.python }
						: {}),
				},
			},
		};
	}
	override async discover(ctx: DiscoveryContext): Promise<DiscoveryResult> {
		const models = ctx.models.map((m) =>
			this.inspectModel(m, ctx.config.model_paths[m.id]),
		);
		return {
			connection: "unchecked",
			source: "local",
			tools: models.some((m) => m.availability === "installed")
				? "available"
				: "missing",
			models,
		};
	}
	protected command(files: ExchangeFiles): string[] {
		const req = JSON.parse(readFileSync(files.request, "utf8")) as {
			python: string;
		};
		return [req.python, STABLE_AUDIO_SCRIPT, files.request, files.result];
	}
	protected override env() {
		return {
			HF_HUB_OFFLINE: "1",
			TRANSFORMERS_OFFLINE: "1",
			HF_HUB_DISABLE_TELEMETRY: "1",
			PYTHONDONTWRITEBYTECODE: "1",
		};
	}
	async generate(req: AudioRequest, ctx: RunContext): Promise<AudioResult> {
		if (!isAbsolute(req.out) || !req.prompt.trim())
			throw new ProviderError(
				"bad_request",
				"절대 출력 경로와 프롬프트가 필요합니다",
			);
		const kind =
			req.model.capability === CAPABILITIES.musicGeneration
				? "music"
				: req.model.capability === CAPABILITIES.soundEffectGeneration
					? "sfx"
					: undefined;
		if (!kind || req.model.params.audio_type !== kind)
			throw new ProviderError(
				"bad_request",
				"Stable Audio 음악/효과음 모델 종류가 맞지 않습니다",
			);
		const raw = req.model.params.discovery_options;
		if (
			raw !== undefined &&
			(!raw || typeof raw !== "object" || Array.isArray(raw))
		)
			throw new ProviderError("bad_request", "생성 옵션은 객체여야 합니다");
		const options = (raw ?? {}) as Record<string, unknown>;
		if (
			Object.keys(options).some(
				(k) => !["duration_seconds", "seed"].includes(k),
			)
		)
			throw new ProviderError(
				"bad_request",
				"지원하지 않는 Stable Audio 옵션입니다",
			);
		const seconds =
			options.duration_seconds ?? rules.types[kind].duration_seconds;
		const seed = options.seed ?? rules.seed.default;
		if (
			typeof seconds !== "number" ||
			!Number.isFinite(seconds) ||
			seconds < rules.duration_seconds.min ||
			seconds > rules.duration_seconds.max ||
			typeof seed !== "number" ||
			!Number.isInteger(seed) ||
			seed < rules.seed.min ||
			seed > rules.seed.max
		)
			throw new ProviderError(
				"bad_request",
				"Stable Audio 길이 또는 시드가 범위를 벗어났습니다",
			);
		const config = this.installation(req.model);
		if (!this.complete(config))
			throw new ProviderError(
				"model_missing",
				"Stable Audio Python/런타임/필수 가중치가 없습니다. 자동 설치하지 않습니다",
			);
		if (ctx.signal?.aborted)
			throw new ProviderError("cancelled", "생성이 취소되었습니다");
		const result = await this.exchange<{
			path?: unknown;
			bytes?: unknown;
			sample_rate?: unknown;
			channels?: unknown;
			frames?: unknown;
		}>(
			"stable-audio",
			{
				...config,
				prompt: req.prompt,
				audio_type: kind,
				seconds,
				seed,
				out: req.out,
			},
			ctx,
		);
		if (
			result.path !== req.out ||
			!existsSync(req.out) ||
			result.bytes !== statSync(req.out).size ||
			result.sample_rate !== rules.sample_rate ||
			result.channels !== rules.channels ||
			typeof result.frames !== "number" ||
			result.frames <= 0
		)
			throw new ProviderError(
				"bad_result",
				"Stable Audio 출력 오디오를 확인할 수 없습니다",
			);
		return {
			path: req.out,
			bytes: statSync(req.out).size,
			generation_params: {
				audio_type: kind,
				prompt_prefix: rules.types[kind].prefix,
				duration_seconds: seconds,
				seed,
				steps: rules.steps,
				cfg: rules.cfg,
				model: "medium",
				decoder: "same-l",
				runtime_sha256: createHash("sha256")
					.update(readFileSync(join(config.runtime, "scripts", "sa3_mlx.py")))
					.digest("hex"),
			},
		};
	}
}
