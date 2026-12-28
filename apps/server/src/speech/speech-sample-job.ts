// 시험 듣기 (glossary): one line of the script read with a chosen voice, to hear before the narration is made again with
// it (#1623). It is `speech.synthesize` without the document: nothing is placed, no history entry is made, the pool
// stays as it is. The worker writes the audio to <data>/cache/speech-samples/<recipe 16 hex>.wav and the daemon serves
// it at `GET /api/projects/:id/speech-samples/<name>`. The raw clip goes to the same speech cache the real narration
// reads (<data>/cache/speech), so the line is not made twice when the person then takes that voice, an API voice
// included: `speech.sample` is a paid call that needs `confirm_paid` like `speech.generate`.
import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	ApiProvider,
	callCounts,
	type NarrationResult,
	type ProviderSet,
	spokenText,
} from "@fishcut/core/providers";
import type { PublishingStore } from "@fishcut/core/publishing";
import { apiError, badParams } from "../errors.ts";
import { jsonHash } from "../generated-asset.ts";
import { only, requireModelFiles } from "../job-params.ts";
import type { JobType } from "../jobs.ts";
import {
	enforceMaxCost,
	jobCost,
	maxCostParam,
	paidConfirmationRequired,
} from "../paid-cost.ts";
import {
	blameChannel,
	narratorRequest,
	readingDictionary,
	readingsUsed,
	scriptLines,
} from "./speech-request.ts";
import type { UserReadingStore } from "./user-readings.ts";
import type { VoicePresetStore } from "./voice-presets.ts";

/** A sample file's name: 16 hex characters of the recipe hash and `.wav`. */
export const SAMPLE_NAME = /^[0-9a-f]{16}\.wav$/;

/** Samples older than this go when the next one is made. */
export const SAMPLE_KEEP_MS = 24 * 60 * 60 * 1000;

export const sampleDir = (dataDir: string): string =>
	join(dataDir, "cache", "speech-samples");

/** Delete the samples older than `SAMPLE_KEEP_MS`, never `keep`. A full or missing folder is not an error. */
export function pruneSamples(
	dir: string,
	keep: string,
	now: number = Date.now(),
): void {
	try {
		for (const name of readdirSync(dir)) {
			if (name === keep || !SAMPLE_NAME.test(name)) continue;
			const path = join(dir, name);
			if (now - statSync(path).mtimeMs > SAMPLE_KEEP_MS)
				rmSync(path, { force: true });
		}
	} catch {
		// the cache is a convenience
	}
}

export function speechSampleJob(
	set: ProviderSet,
	dataDir: string,
	presets: VoicePresetStore,
	userReadings: UserReadingStore,
	publishing: PublishingStore,
): JobType {
	return {
		type: "speech.sample",
		description:
			"Read one script line with a voice to listen to; the document is not changed (params: style?, preset? (a voice preset id, shared or mine), voice?, voice_mode?, instruct?, model?, language?, rate?, line_ids? (one line, default the first line without a speaker), confirm_paid? (an API model is paid), max_cost_usd? (the most this call may cost, USD))",
		prepare(project, params) {
			only(params, [
				"style",
				"preset",
				"voice",
				"voice_mode",
				"instruct",
				"model",
				"language",
				"rate",
				"line_ids",
				"confirm_paid",
				"max_cost_usd",
			]);
			const confirm = params.confirm_paid;
			if (confirm !== undefined && typeof confirm !== "boolean")
				throw badParams("params.confirm_paid must be boolean");
			const { channel } = publishing.videoChannel(project.dir);
			const { lang, narrator, rate, from } = narratorRequest(
				set,
				project,
				params,
				presets,
				channel,
			);
			const { model, provider, voice } = narrator;
			blameChannel(from === "channel" ? channel : undefined, () =>
				requireModelFiles(set, model),
			);
			const served = set.registry.get(provider);
			const paid = served instanceof ApiProvider && served.paid;
			const maxCost = maxCostParam(params);
			const ids = params.line_ids;
			if (ids !== undefined && (!Array.isArray(ids) || ids.length !== 1))
				throw badParams(
					"params.line_ids must name one line to read as the sample",
				);
			const all = scriptLines(project, ids);
			// a line that names a speaker is read with that speaker's voice in the narration; the sample hears the narrator
			const line = all.find((l) => l.speaker === undefined) ?? all[0];
			if (!line)
				throw apiError(422, "no_script", "the document has no script line");
			const text = { id: line.id, text: line.text };
			// the sample is read through the person's readings too, so a reading just set can be heard (#2168)
			const used = readingsUsed(project, userReadings, lang);
			const readings = readingDictionary(used, lang);
			// the characters this sample sends (the one line): the price counts them
			const cost = jobCost(set, [
				{
					model,
					counts: callCounts({
						kind: "speech",
						text: line.text,
						language: lang,
						...(readings ? { readings } : {}),
					}),
				},
			]);
			if (paid && confirm !== true)
				throw paidConfirmationRequired(
					"Confirm this paid sample with params.confirm_paid=true",
					cost,
					maxCost,
				);
			if (paid) enforceMaxCost(cost, maxCost);
			const recipe = {
				provider,
				model: model.id,
				voice,
				language: lang,
				rate,
				line: text,
				// only when the readings change this line's spoken text, so a plain sample keeps its file name
				...(readings &&
				spokenText(line.text, lang, readings) !== spokenText(line.text, lang)
					? { spoken: spokenText(line.text, lang, readings) }
					: {}),
			};
			const hash = jsonHash(recipe).slice(0, 16);
			const name = `${hash}.wav`;
			const dir = sampleDir(dataDir);
			return {
				worker: {
					provider,
					model: model.id,
					voice: voice as unknown as Json,
					language: lang,
					rate,
					from: "synthesize",
					// the API provider refuses a paid call unless the job allows it; the confirmation above is that allowance
					...(paid ? { allow_paid: true } : {}),
					lines: [text],
					...(used ? { readings: used as unknown as Json } : {}),
					out: join(dir, name),
				},
				requiresOpenProject: false,
				finish(_target, raw) {
					const r = raw as unknown as NarrationResult;
					pruneSamples(dir, name);
					return {
						sample: name,
						line_id: line.id,
						model: model.id,
						voice: voice as unknown as Json,
						duration_us: r.duration_us,
						bytes: r.bytes,
						synthesized: r.synthesized,
						...(cost ? { estimate: cost as unknown as Json } : {}),
					};
				},
			};
		},
	};
}
