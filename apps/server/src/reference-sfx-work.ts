// 효과음 맞춤 worker (worker process side of reference-sfx-jobs.ts, #1429). The real parts of
// packages/core/providers/reference/sfx-match.ts are wired here: CLAP (ClapEmbedder), the kit and library sounds on this
// Mac, CapCut's local sound cache, the free online search providers, and a local AI generator when one is installed.
// The worker never sees the document; it writes `sfx-match.json`, the snippets and the whole files it fetched or
// generated into the run folder of the project and returns the report.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultCacheRoots } from "@fishcut/core/capcut/lut-files";
import type { Json } from "@fishcut/core/kernel";
import {
	ApiProvider,
	type AudioEmbedding,
	type AudioGeneration,
	AudioSearchProvider,
	aiSource,
	bindEmbedder,
	CAPABILITIES,
	cachedEmbedder,
	capcutCacheSource,
	embeddingModelKey,
	eventsOfRecord,
	loadProviders,
	localKitManifest,
	localKitSource,
	matchSfx,
	onlineSource,
	type ProviderSet,
	readAnalysisRecord,
	SFX_SOURCE_ORDER,
	type SfxSource,
	type SfxSourceId,
} from "@fishcut/core/providers";
import { openBundleInWorker } from "./analysis-bundle.ts";
import { libraryDirsOf } from "./library.ts";
import { inWorkDir, providerFailure, providerRun } from "./provider-work.ts";
import type { WorkerContext, WorkerJob } from "./worker.ts";

/** The free search providers of the online source (Openverse needs no key, Freesound uses the one in the key service). */
const ONLINE_IDS = ["openverse", "freesound"];

/** The first local generator that can run here: `{provider, model}` plus how to call it, or the reason none can. */
async function localGenerator(set: ProviderSet): Promise<
	| {
			label: string;
			generate: (
				prompt: string,
				out: string,
				ctx: WorkerContext,
				workDir: string,
			) => Promise<void>;
	  }
	| { unavailable: string }
> {
	const why: string[] = [];
	for (const model of set.catalog.forCapability(
		CAPABILITIES.soundEffectGeneration,
	)) {
		const provider = set.registry.require<AudioGeneration>(
			model.served_by,
			CAPABILITIES.soundEffectGeneration,
		);
		// only free and local: an API model may cost money
		if (
			provider instanceof ApiProvider ||
			(provider as { runs?: string }).runs !== "local"
		) {
			why.push(`${model.id}: not a local model`);
			continue;
		}
		const ok = await (
			provider as unknown as {
				available(): Promise<{ ok: boolean; reason?: string }>;
			}
		).available();
		if (!ok.ok) {
			why.push(`${model.id}: ${ok.reason ?? "not available"}`);
			continue;
		}
		return {
			label: model.label ?? model.id,
			async generate(prompt, out, ctx, workDir) {
				await provider.generate(
					{ model, prompt, out },
					{
						// a local model never costs money; nothing paid is ever allowed here
						...providerRun(ctx, workDir, { allowPaid: false }),
						progress: (f, m) => ctx.progress(0.7 + f * 0.25, m),
					},
				);
			},
		};
	}
	return {
		unavailable:
			why.length > 0
				? `no local sound-effect generator: ${why.join("; ")}`
				: "no sound-effect generation model is registered",
	};
}

async function buildSources(
	want: readonly SfxSourceId[],
	set: ProviderSet,
	ctx: WorkerContext,
	runDir: string,
	workDir: string,
): Promise<SfxSource[]> {
	const sources: SfxSource[] = [];
	for (const id of SFX_SOURCE_ORDER) {
		if (!want.includes(id)) continue;
		if (id === "local-kit")
			sources.push(
				localKitSource({
					manifest: localKitManifest(),
					libraryDirs: libraryDirsOf(ctx.dataDir),
				}),
			);
		else if (id === "capcut-cache")
			sources.push(
				capcutCacheSource({ userData: defaultCacheRoots()[0] ?? null }),
			);
		else if (id === "online")
			sources.push(
				onlineSource({
					providers: set.registry
						.forCapability(CAPABILITIES.audioSearch)
						.filter(
							(p): p is AudioSearchProvider =>
								p instanceof AudioSearchProvider && ONLINE_IDS.includes(p.id),
						)
						.map((p) => ({ id: p.id, search: p })),
					dir: join(workDir, "previews"),
				}),
			);
		else {
			const gen = await localGenerator(set);
			const dir = join(runDir, "assets");
			sources.push(
				aiSource(
					"unavailable" in gen
						? { ...gen, generate: async () => {}, dir, label: "local AI" }
						: {
								unavailable: null,
								generate: (prompt, out, rc) =>
									gen.generate(prompt, out, ctx, rc.workDir),
								dir,
								label: gen.label,
							},
				),
			);
		}
	}
	return sources;
}

/**
 * The 소리 묘사 for this run: the registered `audio_embedding` model (the named one, else the default) through its
 * provider, behind the cross-run cache `<data dir>/cache/sfx-embedding` (packages/core/providers/reference/sfx-embed-cache.ts).
 */
function embedderOf(set: ProviderSet, params: Json, dataDir: string) {
	const asked = (params as { [key: string]: unknown }).embedding_model;
	const model = set.catalog.pick(
		CAPABILITIES.audioEmbedding,
		"auto",
		typeof asked === "string" ? asked : undefined,
	);
	if (!model)
		throw new Error(
			`no audio_embedding model${typeof asked === "string" ? ` "${asked}"` : ""} is registered`,
		);
	const provider = set.registry.require<AudioEmbedding>(
		model.served_by,
		CAPABILITIES.audioEmbedding,
	);
	return cachedEmbedder(bindEmbedder(provider, model), {
		dir: join(dataDir, "cache", "sfx-embedding"),
		modelKey: embeddingModelKey(model),
		modelLabel: model.label ?? model.id,
	});
}

export const referenceSfxWorker: WorkerJob = {
	type: "reference.sfx",
	async run(params, ctx) {
		const set = loadProviders();
		const bundle = openBundleInWorker(String(params.bundle_dir));
		const record = readAnalysisRecord(bundle);
		if (!record) throw new Error(`no rea-video 분석 묶음 in ${bundle}`);
		const projectDir = String(params.project_dir);
		const out = String(params.out);
		const runDir = join(projectDir, out);
		mkdirSync(runDir, { recursive: true });
		return inWorkDir(ctx, "sfx-match-", async (workDir) => {
			const sources = await buildSources(
				(params.sources as SfxSourceId[] | undefined) ?? [...SFX_SOURCE_ORDER],
				set,
				ctx,
				runDir,
				workDir,
			);
			try {
				const embedder = embedderOf(set, params, ctx.dataDir);
				const report = await matchSfx({
					events: eventsOfRecord(record),
					record,
					stem: String(params.stem),
					snippetDir: join(runDir, "snippets"),
					assetDir: join(runDir, "assets"),
					sources,
					embedder,
					ctx: providerRun(ctx, workDir, { scale: 0.9 }),
				});
				const file = join(runDir, "sfx-match.json");
				writeFileSync(`${file}.tmp`, `${JSON.stringify(report, null, 1)}\n`);
				renameSync(`${file}.tmp`, file);
				ctx.progress(1, "효과음 맞춤");
				return {
					...(report as unknown as { [key: string]: Json }),
					file: `${out}/sfx-match.json`,
				} as unknown as Json;
			} catch (error) {
				providerFailure(error);
			}
		});
	},
};

export const REFERENCE_SFX_WORKER_JOBS: readonly WorkerJob[] = [
	referenceSfxWorker,
];
