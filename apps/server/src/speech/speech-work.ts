// Speech worker jobs (worker process side of speech-jobs.ts). Plain params in, files and plain JSON out; the
// worker never sees the document. Providers are built the same way the daemon built them (loadProviders).
import { mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { decodePcm } from "@fishcut/core/ffmpeg/audio";
import { defined, type Json, truthy } from "@fishcut/core/kernel";
import { integratedLoudness } from "@fishcut/core/planner";
import {
	type Alignment,
	ApiProvider,
	alignNarration,
	CAPABILITIES,
	loadProviders,
	type ModelEntry,
	mergeReadings,
	type ReadingOverrides,
	type Sampling,
	synthesizeNarration,
	type TextToSpeech,
	type Voice,
	type VoiceFxConfig,
	type VoiceSetup,
} from "@fishcut/core/providers";
import { recordSuccess } from "../provider-status.ts";
import { inProviderWorkDir, providerRun } from "../provider-work.ts";
import type { WorkerJob } from "../worker.ts";

/** The dictionary of the readings a job carries (the project's and the user's, over readings.json); absent: readings.json. */
function readingsOf(params: {
	readonly language?: Json;
	readonly readings?: Json;
}): ReturnType<typeof mergeReadings> | undefined {
	const r = params.readings;
	if (typeof r !== "object" || r === null || Array.isArray(r)) return undefined;
	return mergeReadings(
		String(params.language),
		r as unknown as ReadingOverrides,
	);
}

function model(
	id: Json | undefined,
	set: ReturnType<typeof loadProviders>,
): ModelEntry {
	const m = typeof id === "string" ? set.catalog.get(id) : undefined;
	if (!m) throw new Error(`model "${String(id)}" is not in the catalog`);
	return m;
}

export const synthesizeWork: WorkerJob = {
	type: "speech.synthesize",
	run(params, ctx) {
		const set = loadProviders();
		const providerId = String(params.provider);
		const tts = set.registry.require<TextToSpeech>(
			providerId,
			CAPABILITIES.textToSpeech,
		);
		const out = String(params.out);
		// a speaker's voice setup: its own provider and model, built like the narration's
		const speakers: { [speaker: string]: VoiceSetup } = {};
		for (const [id, raw] of Object.entries(
			(params.speakers ?? {}) as unknown as {
				[speaker: string]: { provider: string; model: string; voice: Voice };
			},
		))
			speakers[id] = {
				providerId: raw.provider,
				tts: set.registry.require<TextToSpeech>(
					raw.provider,
					CAPABILITIES.textToSpeech,
				),
				model: model(raw.model, set),
				voice: raw.voice,
			};
		return inProviderWorkDir(ctx, "speech-", async (workDir) => {
			mkdirSync(dirname(out), { recursive: true });
			const tmp = out.replace(/\.wav$/, `.${process.pid}.tmp.wav`);
			const result = await synthesizeNarration(
				{
					providerId,
					tts,
					model: model(params.model, set),
					voice: params.voice as unknown as Voice,
					language: String(params.language),
					...truthy({ readings: readingsOf(params) }),
					rate: Number(params.rate),
					lines: params.lines as unknown as {
						id: string;
						text: string;
						speaker?: string;
					}[],
					speakers,
					...truthy({
						fx: params.fx as unknown as VoiceFxConfig | undefined,
						sampling: params.sampling as unknown as Sampling | undefined,
					}),
					cacheDir: join(ctx.dataDir, "cache", "speech"),
					out: tmp,
					from: params.from === "fit" ? "fit" : "synthesize",
				},
				providerRun(ctx, workDir, { allowPaid: params.allow_paid === true }),
			);
			renameSync(tmp, out);
			// 음량 맞춤 needs the level of the whole file: the daemon stores it with the target, so a piece cut from the
			// narration later keeps the gain of the whole file instead of measuring its own range (#1391)
			const pcm = await decodePcm(out);
			const loudness = integratedLoudness(pcm.channels, pcm.sample_rate);
			// the last success of each API model the narration used, for the model list (ids and times only)
			const used = [
				{ provider: providerId, model: String(params.model) },
				...Object.values(speakers).map((s) => ({
					provider: s.providerId,
					model: s.model.id,
				})),
			];
			for (const u of used)
				if (set.registry.get(u.provider) instanceof ApiProvider)
					recordSuccess(ctx.dataDir, u.model);
			return {
				...result,
				...defined({ loudness_lufs: loudness }),
			} as unknown as Json;
		});
	},
};

export const alignWork: WorkerJob = {
	type: "speech.align",
	run(params, ctx) {
		const set = loadProviders();
		const aligner = set.registry.require<Alignment>(
			String(params.provider),
			CAPABILITIES.alignment,
		);
		return inProviderWorkDir(ctx, "speech-", async (workDir) => {
			const r = await alignNarration(
				{
					aligner,
					model: model(params.model, set),
					audio: String(params.audio),
					language: String(params.language),
					...truthy({ readings: readingsOf(params) }),
					lines: params.lines as unknown as {
						id: string;
						text: string;
						words: { id: string; text: string }[];
					}[],
					lineOnsets: (params.line_onsets ?? {}) as { [id: string]: number },
				},
				providerRun(ctx, workDir),
			);
			return {
				words: r.words,
				flags: r.flags,
				matched_ratio: r.matched_ratio,
				heard: r.heard.length,
			} as unknown as Json;
		});
	},
};

export const SPEECH_WORKER_JOBS: readonly WorkerJob[] = [
	synthesizeWork,
	{ ...synthesizeWork, type: "speech.generate" },
	{ ...synthesizeWork, type: "speech.sample" },
	alignWork,
];
