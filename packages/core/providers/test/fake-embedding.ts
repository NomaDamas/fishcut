// Fake AudioEmbedding provider for tests (no model, no Python): a sound's embedding comes from its file bytes and a
// sentence's from its text, so equal input gives an equal answer and every call is countable
// (`FISHCUT_FAKE_EMBEDDING_LOG` names a file that gets one line per call). Load into a daemon with
// FISHCUT_PROVIDER_MODULES=<this file>; the model is `fake-embedding-model` (not a default, ask for it with
// the `embedding_model` param).
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import type {
	AudioEmbedding,
	AudioEmbeddingRequest,
	ClipDescription,
	Description,
} from "../audio/embedding.ts";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import {
	Provider,
	type ProviderRegistry,
	type RunContext,
} from "../provider.ts";

const unit = (seed: string): number[] => {
	const h = createHash("sha256").update(seed).digest();
	const v = Array.from({ length: 16 }, (_, i) => (h[i] as number) - 127.5);
	const n = Math.hypot(...v) || 1;
	return v.map((x) => Math.round((x / n) * 1e6) / 1e6);
};

export class FakeEmbeddingProvider extends Provider implements AudioEmbedding {
	readonly id = "fake-embedding";
	readonly label = "Fake 소리 묘사";
	readonly capabilities = [CAPABILITIES.audioEmbedding];
	readonly runs = "local" as const;

	async embed(
		req: AudioEmbeddingRequest,
		_ctx: RunContext,
	): Promise<Description> {
		if (process.env.FISHCUT_FAKE_EMBEDDING_LOG)
			appendFileSync(
				process.env.FISHCUT_FAKE_EMBEDDING_LOG,
				`${req.clips.length} clips, ${req.texts.length} texts\n`,
			);
		const clips: ClipDescription[] = req.clips.map((c) => {
			try {
				const bytes = readFileSync(c.path);
				return {
					id: c.id,
					embedding: unit(bytes.toString("base64")),
					features: {
						duration_s: 0.3,
						peak_db: -10,
						attack_ms: 5,
						decay_ms: 100,
						centroid_hz: 2000,
						hf_ratio: 0.2,
					},
					total_s: 0.5,
					error: null,
				};
			} catch (error) {
				return {
					id: c.id,
					embedding: null,
					features: null,
					total_s: null,
					error: (error as Error).message,
				};
			}
		});
		return {
			model: "fake-embedding-model@1",
			clips,
			texts: new Map(req.texts.map((t) => [t, unit(`text:${t}`)])),
		};
	}
}

export const FAKE_EMBEDDING_MODEL = {
	id: "fake-embedding-model",
	capability: CAPABILITIES.audioEmbedding,
	served_by: "fake-embedding",
	label: "Fake 소리 묘사",
	languages: ["auto"],
	default_for: [],
	params: { revision: "fake" },
};

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
): void {
	registry.register(new FakeEmbeddingProvider());
	catalog.add(FAKE_EMBEDDING_MODEL);
}
