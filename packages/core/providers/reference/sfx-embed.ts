// 소리 묘사 (glossary): what 효과음 맞춤 compares. A sound file (or one stretch of it) is described by a CLAP embedding
// (the sound in a space shared with sentences) and a few plain numbers (how long it sounds, how bright, how much of it
// is high). The model-bound part is Python (python/sfx_embed_job.py, files in, JSON out, CLAP is an allowed Python
// part); this file is the file-in/file-out wrapper. The model is pinned like the Demucs weights: a one-time local
// Hugging Face download, never fetched at run time. `ClapEmbedder` is the `audio_embedding` provider (audio/embedding.ts);
// the matching (sfx-match.ts) is written against `SfxEmbedder`, so tests pass a fake that answers from plain numbers.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import type {
	AudioEmbedding,
	AudioEmbeddingRequest,
	ClipDescription,
	Description,
} from "../audio/embedding.ts";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import { hfHubCache, UvScriptProvider } from "../local.ts";
import { ProviderError, type RunContext } from "../provider.ts";

/**
 * The pinned CLAP model (code and weights: Apache-2.0 / CC0-style open release on the Hugging Face hub). The same
 * values are in models.json (`clap-htsat-unfused`, `params.repo`, `params.revision`); a test keeps them equal.
 */
export const CLAP_MODEL = {
	repo: "laion/clap-htsat-unfused",
	revision: "8fa0f1c6d0433df6e97c127f64b2a1d6c0dcda8a",
} as const;

/** The model's fixed fields (models.json `params`), checked. */
export interface ClapParams {
	readonly repo: string;
	readonly revision: string;
	readonly device: "cpu" | "mps" | "auto";
}

export function clapParams(model: ModelEntry): ClapParams {
	const p = model.params;
	const str = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
	const device = str("device") || "auto";
	if (
		!/^[\w.-]+\/[\w.-]+$/.test(str("repo")) ||
		!/^[0-9a-f]{40}$/.test(str("revision"))
	)
		throw new ProviderError(
			"bad_model",
			`${model.id} needs params.repo (owner/name) and params.revision (a 40-hex commit)`,
		);
	if (!["cpu", "mps", "auto"].includes(device))
		throw new ProviderError(
			"bad_model",
			`${model.id}: params.device must be cpu, mps or auto`,
		);
	return {
		repo: str("repo"),
		revision: str("revision"),
		device: device as ClapParams["device"],
	};
}
/** The huggingface_hub version that runs the download command (same as the Demucs hint). */
const HF_HUB_VERSION = "2.2.0";

export function clapDownloadHint(
	p: { repo: string; revision: string } = CLAP_MODEL,
): string {
	return `uvx --from huggingface_hub==${HF_HUB_VERSION} hf download ${p.repo} --revision ${p.revision}`;
}

interface RawDescription {
	model: string;
	clips: ClipDescription[];
	texts: { text: string; embedding: number[] }[];
}

export class ClapEmbedder extends UvScriptProvider implements AudioEmbedding {
	readonly id = "clap";
	readonly label = "CLAP 소리 묘사";
	readonly description = "이 기기에서 소리를 문장과 견줄 수 있게 묘사합니다.";
	readonly capabilities = [CAPABILITIES.audioEmbedding];

	/** `hubEnv` locates the Hugging Face cache (HF_HUB_CACHE, HF_HOME); tests point it at a folder of their own. */
	constructor(private readonly hubEnv: NodeJS.ProcessEnv = process.env) {
		super();
	}

	protected readonly script = join(
		import.meta.dir,
		"python",
		"sfx_embed_job.py",
	);

	/** The pinned snapshot folder in the local Hugging Face cache. */
	snapshot(p: { repo: string; revision: string } = CLAP_MODEL): string {
		return join(
			hfHubCache(this.hubEnv),
			`models--${p.repo.replaceAll("/", "--")}`,
			"snapshots",
			p.revision,
		);
	}

	async embed(
		req: AudioEmbeddingRequest,
		ctx: RunContext,
	): Promise<Description> {
		const p = clapParams(req.model);
		const ok = await this.available();
		if (!ok.ok)
			throw new ProviderError(
				"model_missing",
				ok.reason ?? "CLAP is not ready",
			);
		const snapshot = this.snapshot(p);
		if (!existsSync(join(snapshot, "config.json")))
			throw new ProviderError(
				"model_missing",
				`CLAP weights not found locally; download them once with: ${clapDownloadHint(p)}`,
			);
		const raw = await this.exchange<RawDescription>(
			"sfx-embed",
			{
				ffmpeg: FFMPEG,
				snapshot,
				device: p.device,
				clips: req.clips,
				texts: req.texts,
			},
			ctx,
		);
		return {
			model: `${p.repo}@${p.revision.slice(0, 8)}`,
			clips: raw.clips,
			texts: new Map(raw.texts.map((t) => [t.text, t.embedding])),
		};
	}
}
