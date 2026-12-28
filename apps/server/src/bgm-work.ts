// 원곡 찾기 worker (worker process side of bgm-jobs.ts). A reference's sounds and clues in, the original song's audio in
// the project's import folder and the placement out; the worker never sees the document. Providers are built the way
// the daemon built them.
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	type AlignInput,
	type BgmInput,
	CAPABILITIES,
	defaultMusicSegments,
	findBgm,
	type HeardWindow,
	loadProviders,
	type MusicRecognition,
	modelWindowUs,
	type OriginalSongAudio,
	type OriginalSongResolution,
	type ReferenceBgmAlignment,
	SongAudioCache,
} from "@fishcut/core/providers";
import { importAudioFile } from "./audio-import.ts";
import type { BgmWorkResult } from "./bgm-jobs.ts";
import { inProviderWorkDir, providerRun } from "./provider-work.ts";
import type { WorkerJob } from "./worker.ts";

export const bgmWorker: WorkerJob = {
	type: "reference.bgm",
	async run(params, ctx) {
		const set = loadProviders();
		const pick = <T>(cap: string) =>
			set.registry.forCapability(cap).at(-1) as unknown as T & { id: string };
		const resolver = pick<OriginalSongResolution>(
			CAPABILITIES.originalSongResolution,
		);
		const audio = pick<OriginalSongAudio>(CAPABILITIES.originalSongAudio);
		const aligner = pick<ReferenceBgmAlignment>(
			CAPABILITIES.referenceBgmAlignment,
		);
		const projectDir = String(params.project_dir);
		const rec = params.recognition as {
			provider: string;
			model: string;
		} | null;
		const recognize = rec
			? async (rc: {
					workDir: string;
					signal?: AbortSignal;
				}): Promise<readonly HeardWindow[]> => {
					const provider = set.registry.require<MusicRecognition>(
						rec.provider,
						CAPABILITIES.musicRecognition,
					);
					const model = set.catalog.get(rec.model);
					if (!model)
						throw new Error(`model "${rec.model}" is not in the catalog`);
					const got = await provider.recognize(
						{
							model,
							file: String(params.video),
							segments: defaultMusicSegments(
								Number(params.duration_us),
								modelWindowUs(model),
							),
						},
						{
							workDir: rc.workDir,
							signal: rc.signal,
							notice: (m) => ctx.notice(m),
						},
					);
					return got.matches;
				}
			: undefined;
		return inProviderWorkDir(ctx, "bgm-", async (workDir) => {
			const speech = (params.speech as unknown as [number, number][]) ?? [];
			const input: BgmInput = {
				reference_id: String(params.reference_id),
				sounds: params.sounds as unknown as BgmInput["sounds"],
				...(params.platform_tag
					? {
							platform_tag:
								params.platform_tag as unknown as BgmInput["platform_tag"],
						}
					: {}),
				heard: (params.heard as unknown as HeardWindow[] | null) ?? null,
				hint_text: String(params.hint_text ?? ""),
				...(params.given
					? { given: params.given as unknown as BgmInput["given"] }
					: {}),
				speech,
				...(params.range_us
					? { range_us: params.range_us as unknown as [number, number] }
					: {}),
			};
			// the speed bounds ride on the alignment request through a thin wrapper
			const bounds = {
				...(typeof params.speed_min === "number"
					? { speed_min: params.speed_min }
					: {}),
				...(typeof params.speed_max === "number"
					? { speed_max: params.speed_max }
					: {}),
			};
			const withBounds: ReferenceBgmAlignment = {
				align: (req: AlignInput, c) => aligner.align({ ...req, ...bounds }, c),
			};
			const found = await findBgm(
				input,
				{
					resolver,
					audio,
					aligner: withBounds,
					cache: new SongAudioCache(join(ctx.dataDir, "cache", "bgm")),
					...(typeof params.audio_file === "string"
						? {
								supplied: {
									file: params.audio_file,
									sha256: String(params.audio_sha256),
									...(typeof params.audio_source_url === "string"
										? { source_url: params.audio_source_url }
										: {}),
								},
							}
						: {}),
					...(recognize ? { recognize } : {}),
				},
				providerRun(ctx, workDir, { scale: 0.9 }),
			);
			ctx.signal.throwIfAborted();
			let placed: BgmWorkResult["placed"] = null;
			if (found.audio && found.align) {
				ctx.progress(0.93, "프로젝트에 넣는 중");
				const label = `${found.song?.artist ?? ""}-${found.song?.title ?? "original"}`;
				placed = await importAudioFile(
					found.audio.file,
					label,
					found.audio.source_url.slice(-11),
					projectDir,
					ctx,
				);
			}
			ctx.progress(1, "원곡 찾음");
			const result: BgmWorkResult = {
				found: {
					song: (found.song ?? null) as unknown as Json,
					align: (found.align ?? null) as unknown as Json,
					trail: found.trail,
					audio: (found.audio
						? { ...found.audio, file: undefined }
						: null) as unknown as Json,
				},
				placed,
			};
			return JSON.parse(JSON.stringify(result)) as Json;
		});
	},
};

export const BGM_WORKER_JOBS: readonly WorkerJob[] = [bgmWorker];
