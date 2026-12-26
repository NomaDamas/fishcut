// The local 소리 분리 provider: Demucs v4 (adefossez/demucs, MIT code and weights) behind the file-in/file-out
// contract. ffmpeg (here, not in Python) decodes the reference's sound into raw 44.1 kHz stereo float samples in the
// work folder; python/separate_job.py runs the pinned model from the pinned local snapshot and writes 말소리 (`vocals`)
// and 배경음 (the other sources summed) as wav files. Nothing is downloaded at run time: the weights are a one-time
// Hugging Face download of the pinned revision (providers/README.md "소리 분리").
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import { UvScriptProvider } from "../local.ts";
import {
	filesPresent,
	localModel,
	modelDirectory,
} from "../local-discovery.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import { runTool } from "../speech/audio.ts";
import type {
	ReferenceSeparation,
	SeparationRequest,
	SeparationResult,
} from "./separation.ts";

interface RawSeparation {
	vocals: string;
	background: string;
	demucs: string;
	torch: string;
	device: string;
}

/** The model's fixed fields (models.json `params`), checked. */
export interface DemucsParams {
	readonly repo: string;
	readonly revision: string;
	/** Bag name in the snapshot (`<name>.yaml`). */
	readonly name: string;
	readonly rate: number;
	readonly channels: number;
	readonly device: "cpu" | "mps" | "auto";
	readonly shifts: number;
	readonly seed: number;
}

export function demucsParams(model: ModelEntry): DemucsParams {
	const p = model.params;
	const str = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
	const num = (k: string, d: number) =>
		typeof p[k] === "number" ? (p[k] as number) : d;
	const device = str("device") || "cpu";
	if (!str("repo") || !str("revision") || !str("name"))
		throw new ProviderError(
			"bad_model",
			`${model.id} needs params.repo, params.revision and params.name`,
		);
	if (!["cpu", "mps", "auto"].includes(device))
		throw new ProviderError(
			"bad_model",
			`${model.id}: params.device must be cpu, mps or auto`,
		);
	return {
		repo: str("repo"),
		revision: str("revision"),
		name: str("name"),
		rate: num("rate", 44100),
		channels: num("channels", 2),
		device: device as DemucsParams["device"],
		shifts: num("shifts", 1),
		seed: num("seed", 0),
	};
}

/**
 * The huggingface_hub that runs the download command: pinned, so the hint gives the same `hf download` every time
 * (checked 2026-11-10 that 2.2.0 has `hf download --revision`).
 */
export const DEMUCS_HF_HUB_VERSION = "2.2.0";

/** The one-time command that puts the pinned weights into the local Hugging Face cache. */
export function demucsDownloadHint(p: DemucsParams): string {
	return `uvx --from huggingface_hub==${DEMUCS_HF_HUB_VERSION} hf download ${p.repo} --revision ${p.revision}`;
}

export class DemucsProvider
	extends UvScriptProvider
	implements ReferenceSeparation
{
	readonly id = "demucs";
	readonly label = "Demucs";
	readonly description = "이 기기에서 소리를 말소리와 배경음으로 나눕니다.";
	readonly capabilities = [CAPABILITIES.referenceSeparation];

	/** `env` locates the Hugging Face cache (HF_HUB_CACHE, HF_HOME); tests point it at a folder of their own. */
	constructor(private readonly hubEnv: NodeJS.ProcessEnv = process.env) {
		super();
	}

	protected readonly script = join(
		import.meta.dir,
		"python",
		"separate_job.py",
	);

	override inspectModel(model: ModelEntry, path?: string) {
		const dir = modelDirectory(model, path, this.hubEnv);
		if (!filesPresent(dir, [`${String(model.params.name)}.yaml`]))
			return localModel(model, path, false);
		try {
			const bag = Bun.YAML.parse(
				readFileSync(
					join(dir as string, `${String(model.params.name)}.yaml`),
					"utf8",
				),
			) as { models?: unknown };
			if (
				!Array.isArray(bag?.models) ||
				!bag.models.length ||
				!bag.models.every(
					(s) => typeof s === "string" && /^[a-zA-Z0-9_-]+$/.test(s),
				)
			)
				throw new Error();
			return localModel(
				model,
				path,
				filesPresent(
					dir,
					bag.models.map((s) => `${s}.safetensors`),
				),
			);
		} catch {
			return {
				...localModel(model, path, false),
				supported: false,
				entry: undefined,
				availability: "unknown" as const,
				reason: "Demucs 모델 묶음 설정을 확인할 수 없습니다",
			};
		}
	}

	/** Files of the pinned snapshot that are missing (empty = ready). */
	missingFiles(model: ModelEntry): string[] {
		const p = demucsParams(model);
		const snapshot = modelDirectory(model, undefined, this.hubEnv) ?? "";
		const bag = join(snapshot, `${p.name}.yaml`);
		if (!existsSync(bag)) return [bag];
		const weights = readdirSync(snapshot).filter((f) =>
			f.endsWith(".safetensors"),
		);
		return weights.length > 0 ? [] : [join(snapshot, "*.safetensors")];
	}

	async separate(
		req: SeparationRequest,
		ctx: RunContext,
	): Promise<SeparationResult> {
		const p = demucsParams(req.model);
		const missing = this.missingFiles(req.model);
		if (missing.length > 0)
			throw new ProviderError(
				"model_missing",
				`Demucs weights not found locally (${missing.join(", ")}); download them once with: ${demucsDownloadHint(p)}`,
			);
		ctx.progress?.(0.02, "소리 읽기");
		const mix = join(ctx.workDir, "mix.f32");
		await runTool([
			FFMPEG,
			"-nostdin",
			"-v",
			"error",
			"-y",
			"-i",
			req.video,
			"-map",
			"0:a:0",
			"-ac",
			String(p.channels),
			"-ar",
			String(p.rate),
			"-f",
			"f32le",
			mix,
		]);
		if (ctx.signal?.aborted)
			throw new ProviderError("cancelled", "소리 분리 was stopped");
		const vocals = join(ctx.workDir, "vocals.wav");
		const background = join(ctx.workDir, "background.wav");
		const raw = await this.exchange<RawSeparation>(
			"separate",
			{
				snapshot: modelDirectory(req.model, undefined, this.hubEnv),
				name: p.name,
				mix,
				rate: p.rate,
				channels: p.channels,
				device: p.device,
				shifts: p.shifts,
				seed: p.seed,
				vocals,
				background,
			},
			ctx,
		);
		for (const f of [vocals, background])
			if (!existsSync(f))
				throw new ProviderError("no_result", `the separator wrote no ${f}`);
		return {
			vocals,
			background,
			separated_with: `${p.name}, demucs ${String(raw.demucs)}, torch ${String(raw.torch)}, ${String(raw.device)}`,
		};
	}
}
