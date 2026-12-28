// 시험 듣기 of a voice preset (glossary, #2290): the preset reading a fixed line of its language, to hear a voice where no
// script is open (the settings' 기본 목소리 window).
//   GET /api/voice-presets/:id/sample   -> the audio (Range works)
// Only for a preset of a local model. An API model's is refused (404 `no_preview`): reading it would be a paid call that
// nobody confirmed, and the screen has the service's own free sample of that voice (미리듣기, voice-previews.ts).
// The first ask reads the line and the file is kept with the other samples for a day (speech-sample-job.ts). It is read on
// a lane of its own like the posters': one at a time, no project, no job record, never a place ahead of a narration. A
// reading ends when nobody listens for it any more, at its time limit, and when the daemon stops.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	ApiProvider,
	CAPABILITIES,
	type ProviderSet,
	presetPick,
	type SPEECH_RULES,
} from "@fishcut/core/providers";
import { ApiError, apiError, notFound } from "../errors.ts";
import { fileResponse } from "../files.ts";
import { jsonHash } from "../generated-asset.ts";
import { catalogModel, requireModelFiles } from "../job-params.ts";
import { FINISHED, type Job, JobQueue, type JobType } from "../jobs.ts";
import type { Project } from "../project.ts";
import { resolveVoice } from "./speech-request.ts";
import { pruneSamples, sampleDir } from "./speech-sample-job.ts";
import { namedVoicePreset, type VoicePresetStore } from "./voice-presets.ts";

/** What each language's presets read: a greeting and one plain sentence, enough to hear the voice and its speed. */
const SAMPLE_LINES: Record<keyof typeof SPEECH_RULES.languages, string> = {
	ko: "안녕하세요. 이 목소리와 이 속도로 대본을 읽습니다.",
	en: "Hello. This is the voice and the speed your script is read with.",
};

/** The longest one reading may take (agent-made): a cold clone model loads for some seconds, a hung one never ends. */
export const PRESET_SAMPLE_TIME_LIMIT_MS = 120_000;

/** The lane's one job: its params come from VoicePresetSamples only (not reachable from `POST jobs`). */
const presetSampleJob: JobType = {
	type: "speech.sample",
	description:
		"Read a voice preset's sample line into the data folder (internal)",
	prepare(_project, params) {
		return {
			worker: params,
			requiresOpenProject: false,
			finish: (_target, result) => result,
		};
	},
};

/** One line being read now and those who wait for it. */
interface Reading {
	job: string;
	readonly listeners: Set<(failure: ApiError | undefined) => void>;
	timer?: ReturnType<typeof setTimeout>;
	timedOut?: boolean;
}

const gone = () =>
	apiError(409, "canceled", "the sample was stopped before it was read");

export class VoicePresetSamples {
	readonly #queue: JobQueue;
	readonly #timeLimitMs: number;
	/** By the file each one makes. */
	readonly #readings = new Map<string, Reading>();
	#stopped = false;

	constructor(
		private readonly set: () => ProviderSet,
		private readonly presets: VoicePresetStore,
		private readonly dataDir: string,
		/** Tests give a stand-in worker and a short limit. */
		options: { readonly worker?: string; readonly timeLimitMs?: number } = {},
	) {
		this.#timeLimitMs = options.timeLimitMs ?? PRESET_SAMPLE_TIME_LIMIT_MS;
		this.#queue = new JobQueue(
			dataDir,
			(job) => this.#changed(job),
			1,
			[presetSampleJob],
			options.worker,
		);
	}

	/** The file of a preset's sample, read first when it is not kept. `signal`: the one who asked has left. */
	async file(id: string, signal?: AbortSignal): Promise<string> {
		const preset = namedVoicePreset(this.presets, id);
		if (!preset) throw notFound(`no voice preset "${id}"`);
		const set = this.set();
		const { language, rate } = preset;
		const served = catalogModel(
			set,
			CAPABILITIES.textToSpeech,
			language,
			preset.model,
		).served_by;
		if (set.registry.get(served) instanceof ApiProvider)
			throw apiError(
				404,
				"no_preview",
				`"${id}" speaks with a paid service, which is never called for a sample here`,
			);
		const { model, provider, voice } = resolveVoice(
			set,
			language,
			presetPick(preset),
			`voice preset "${id}"`,
		);
		requireModelFiles(set, model);
		const reads = {
			provider,
			model: model.id,
			voice: voice as unknown as Json,
			language,
			rate,
			lines: [
				{
					id: "sample",
					text: SAMPLE_LINES[language as keyof typeof SAMPLE_LINES],
				},
			],
		};
		const name = `${jsonHash(reads).slice(0, 16)}.wav`;
		const out = join(sampleDir(this.dataDir), name);
		if (!existsSync(out)) {
			await this.#read(out, reads, signal);
			pruneSamples(sampleDir(this.dataDir), name);
		}
		return out;
	}

	/** Waits for the reading that makes `out`, and starts it for the first who asks. */
	#read(
		out: string,
		reads: { readonly [key: string]: Json },
		signal: AbortSignal | undefined,
	): Promise<void> {
		if (this.#stopped || signal?.aborted) return Promise.reject(gone());
		const reading = this.#readings.get(out) ?? this.#start(out, reads);
		return new Promise((resolve, reject) => {
			const leave = () => {
				reading.listeners.delete(listener);
				reject(gone());
				// nobody is left to hear it; whoever asks after this starts another
				if (reading.listeners.size === 0) {
					this.#over(out, reading);
					this.#queue.cancel(reading.job);
				}
			};
			const listener = (failure: ApiError | undefined) => {
				signal?.removeEventListener("abort", leave);
				if (failure) reject(failure);
				else resolve();
			};
			reading.listeners.add(listener);
			signal?.addEventListener("abort", leave, { once: true });
		});
	}

	#start(out: string, reads: { readonly [key: string]: Json }): Reading {
		const reading: Reading = { job: "", listeners: new Set() };
		this.#readings.set(out, reading);
		// the queue reads a project's id and folder; this lane's job reads nothing of it
		const owner = { id: "voice-preset-samples", dir: this.dataDir } as Project;
		reading.job = this.#queue.submit(
			owner,
			presetSampleJob.type,
			{ ...reads, from: "synthesize", out },
			() => owner,
			{ local: true },
		).id;
		return reading;
	}

	/** Nobody can join this reading any more. */
	#over(out: string, reading: Reading): void {
		clearTimeout(reading.timer);
		this.#readings.delete(out);
	}

	/** A job of the lane changed: its time limit starts when it runs, and its end answers those who wait. */
	#changed(job: Job): void {
		const [out, reading] =
			[...this.#readings].find(([, r]) => r.job === job.id) ?? [];
		if (job.status === "running" && reading && !reading.timer) {
			reading.timer = setTimeout(() => {
				reading.timedOut = true;
				this.#queue.cancel(job.id);
			}, this.#timeLimitMs);
			reading.timer.unref?.();
		}
		if (!FINISHED.includes(job.status)) return;
		this.#queue.forget(job.id);
		if (out === undefined || !reading) return; // everybody left before the end
		this.#over(out, reading);
		const failure =
			job.status === "done"
				? undefined
				: reading.timedOut
					? apiError(
							504,
							"sample_timeout",
							`the voice did not read the sample within ${Math.round(this.#timeLimitMs / 1000)} s`,
							{ retryable: true },
						)
					: job.failure
						? new ApiError(500, job.failure)
						: gone();
		for (const listener of reading.listeners) listener(failure);
	}

	/** Ends every reading (the daemon calls it when it stops); later asks start nothing. */
	stop(): void {
		this.#stopped = true;
		for (const { job } of [...this.#readings.values()]) this.#queue.cancel(job);
		this.#queue.stop();
	}
}

/** `GET /api/voice-presets/:id/sample`, or undefined when the path is not it. */
export async function voicePresetSampleRoute(
	req: Request,
	parts: readonly string[],
	samples: VoicePresetSamples,
): Promise<Response | undefined> {
	if (
		req.method !== "GET" ||
		parts.length !== 4 ||
		parts[0] !== "api" ||
		parts[1] !== "voice-presets" ||
		parts[3] !== "sample"
	)
		return undefined;
	const id = decodeURIComponent(parts[2] ?? "");
	return fileResponse(req, await samples.file(id, req.signal));
}
