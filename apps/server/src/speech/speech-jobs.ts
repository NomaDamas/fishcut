// Speech job types (daemon side). The daemon reads the document, turns it into plain lines and paths for the
// worker, and turns the worker's plain result back into edits:
//   speech.synthesize  places a placeholder audio asset (one system entry), the worker synthesizes, trims
//                      and fits the narration into <project>/media/speech/<recipe>.wav (a line's speaker picks
//                      its voice, voice effects run on the joined result; `style` supplies the defaults), and the finished
//                      asset goes in through history.writeBack (sha256 locator, provenance, segment timing
//                      "measured"), so it also lands in past snapshots that still hold the placeholder
//   speech.align       the worker aligns the narration audio; the daemon converts word times to the timeline
//                      and applies one system entry `script.set_word_times`, which moves segments bound to
//                      those words (anchors) and marks them "measured"
// The worker side is speech-work.ts. Providers and models come from @fishcut/core/providers.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "@fishcut/core/commands";
import {
	createAsset,
	findAsset,
	findSegment,
	newId,
	type ScriptLine,
	type VideoDocument,
} from "@fishcut/core/document";
import { defined, type Json, truthy } from "@fishcut/core/kernel";
import { localTimeAtSource, sourceTimeExact } from "@fishcut/core/planner";
import {
	ApiProvider,
	CAPABILITIES,
	callCounts,
	estimateNarrationUs,
	type LineSpan,
	type NarrationResult,
	type ProviderSet,
	type Sampling,
	spokenText,
	type VoiceFxConfig,
	type VoiceRecord,
	voiceChainOf,
	voiceFxProblems,
	voiceHistoryFor,
	type WordFlag,
	type WordTime,
} from "@fishcut/core/providers";
import type { PublishingStore } from "@fishcut/core/publishing";
import { loudnessTarget } from "@fishcut/core/templates/audio-mix";
import { apiError, badParams, notFound } from "../errors.ts";
import { jsonHash } from "../generated-asset.ts";
import {
	only,
	placeholderRefused,
	requireModelFiles,
	str,
} from "../job-params.ts";
import type { JobType } from "../jobs.ts";
import {
	enforceMaxCost,
	jobCost,
	maxCostParam,
	paidConfirmationRequired,
} from "../paid-cost.ts";
import { voiceNote } from "./narration-voice.ts";
import { speechGenerateJob } from "./speech-generate-job.ts";
import {
	assertLinesRead,
	blameChannel,
	language,
	narratorRequest,
	pickModel,
	readingDictionary,
	readingsUsed,
	scriptLines,
	speakerVoices,
} from "./speech-request.ts";
import { speechSampleJob } from "./speech-sample-job.ts";
import { UserReadingStore } from "./user-readings.ts";
import { VoicePresetStore } from "./voice-presets.ts";

function voiceFx(
	value: Json | undefined,
	lines: readonly ScriptLine[],
): VoiceFxConfig | undefined {
	if (value === undefined || value === null) return undefined;
	const problems = voiceFxProblems(
		value,
		lines.map((l) => l.id),
		undefined,
		"fx",
	);
	if (problems.length > 0) throw badParams(problems.join("; "));
	return value as unknown as VoiceFxConfig;
}

function samplingOf(value: Json | undefined): Sampling | undefined {
	if (value === undefined) return undefined;
	const v = value as { [key: string]: Json };
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw badParams("params.sampling must be {temperature?} or {seed?}");
	for (const key of Object.keys(v))
		if (key !== "temperature" && key !== "seed")
			throw badParams(`params.sampling has unknown field "${key}"`);
	const t = v.temperature;
	const seed = v.seed;
	if (t !== undefined && (typeof t !== "number" || !(t > 0) || t > 2))
		throw badParams("params.sampling.temperature must be in (0, 2]");
	if (
		seed !== undefined &&
		(typeof seed !== "number" || !Number.isSafeInteger(seed) || seed < 0)
	)
		throw badParams("params.sampling.seed must be a non-negative integer");
	if (t === undefined && seed === undefined) return undefined;
	return defined({
		temperature: t as number | undefined,
		seed: seed as number | undefined,
	});
}

/**
 * A narration is made again in its own segment (`segment_id`; the screen always sends it). Asked for without the id where
 * one already is, made or started and never finished, the answer names that segment and the command that has it (#2807),
 * instead of the overlap of a placeholder the person never saw. It is not taken over silently: its job may still run.
 */
function refuseSecondNarration(
	doc: VideoDocument,
	trackId: string,
	at: number,
	length: number,
	params: { readonly [key: string]: Json },
): void {
	const there = doc.tracks
		.find((t) => t.id === trackId)
		?.segments.find(
			(s) =>
				s.at_us < at + length &&
				s.at_us + s.duration_us > at &&
				Array.isArray(findAsset(doc, s.asset_id)?.provenance?.params?.line_ids),
		);
	if (!there) return;
	const unfinished = findAsset(doc, there.asset_id)?.kind === "placeholder";
	throw apiError(
		409,
		"narration_exists",
		`segment "${there.id}" ${
			unfinished
				? "holds a narration that was started here and has not finished; when its job has ended (`jobs`), make it again in place"
				: "is the narration here; make it again in place"
		} with params.segment_id`,
		{
			next: [
				"speech",
				"synthesize",
				"--params",
				JSON.stringify({ ...params, segment_id: there.id }),
				"--wait",
			],
			details: { segment_id: there.id },
		},
	);
}

export function speechSynthesizeJob(
	set: ProviderSet,
	presets: VoicePresetStore,
	userReadings: UserReadingStore,
	publishing: PublishingStore,
): JobType {
	return {
		type: "speech.synthesize",
		description:
			"Speak the script into one narration audio asset. Without a voice in the params the default voice of the channel picked for the video reads it when it speaks the language, else the style's (params: style?, preset? (a voice preset id, shared or mine: its model, voice, instruct and rate; the fields below replace its one by one), voice?, voice_mode?, instruct?, model?, language? (default: the document's language, else the preset's, else the style's), rate?, speakers?, fx?, sampling?, line_ids?, track_id?, at_us?, segment_id?, group?, from?: synthesize|fit, confirm_paid? (the channel's default voice is an API model, which is paid), max_cost_usd? (the most the paid voices may cost, USD))",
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
				"speakers",
				"fx",
				"sampling",
				"line_ids",
				"track_id",
				"at_us",
				"segment_id",
				"group",
				"from",
				"confirm_paid",
				"max_cost_usd",
			]);
			const confirm = params.confirm_paid;
			if (confirm !== undefined && typeof confirm !== "boolean")
				throw badParams("params.confirm_paid must be boolean");
			const { channel } = publishing.videoChannel(project.dir);
			const request = narratorRequest(set, project, params, presets, channel);
			const { style, lang, fromStyle, narrator, rate } = request;
			const { model, provider, voice } = narrator;
			/** The channel whose default voice reads this. */
			const voiceOf = request.from === "channel" ? channel : undefined;
			const group = str(params, "group");
			const from = str(params, "from") ?? "synthesize";
			if (from !== "synthesize" && from !== "fit")
				throw badParams("params.from must be synthesize or fit");
			const lines = scriptLines(project, params.line_ids);
			// a person's readings over the reading dictionary (#2168): the project's and the user's, for this language
			const used = readingsUsed(project, userReadings, lang);
			const readings = readingDictionary(used, lang);
			// a Korean line with a Latin-letter word no reading covers stops here, before the placeholder is placed (#2193)
			assertLinesRead(lines, lang, readings);
			const speakers = speakerVoices(
				set,
				lang,
				fromStyle?.speakers ?? {},
				params.speakers,
				lines,
				presets,
			);
			/** The model that reads a line: its speaker's own, else the narrator's. */
			const readerOf = (l: ScriptLine) => {
				const own =
					l.speaker !== undefined ? speakers[l.speaker]?.model : undefined;
				return (own !== undefined ? set.catalog.get(own) : undefined) ?? model;
			};
			// `fit` places the clips made before and calls no model
			if (from === "synthesize")
				for (const reader of new Set(lines.map(readerOf)))
					blameChannel(reader === model ? voiceOf : undefined, () =>
						requireModelFiles(set, reader),
					);
			const fx = voiceFx(
				params.fx ?? (fromStyle?.fx as Json | undefined),
				lines,
			);
			const sampling = samplingOf(params.sampling);
			// An API voice the caller named (the narrator's or a speaker's) allows its paid call without a confirmation here
			// (`viaApi` below, #1724), so `max_cost_usd` is the one check before the first call: the characters each model
			// will be sent, counted by the voice that reads the line. `from: "fit"` calls no provider (it fits the cached
			// clips or fails with cache_miss), so it has no estimate and the limit has nothing to stop.
			const maxCost = maxCostParam(params);
			const cost =
				from === "fit"
					? undefined
					: jobCost(
							set,
							lines.map((l) => ({
								model: readerOf(l),
								counts: callCounts({
									kind: "speech",
									text: l.text,
									language: lang,
									...truthy({ readings }),
								}),
							})),
						);
			// the served provider: an API one is paid, a local one is not
			const served = set.registry.get(provider);
			const viaApi = served instanceof ApiProvider;
			// a paid voice the caller did not name came with the channel: a person says yes to each narration (#2290)
			if (
				voiceOf &&
				viaApi &&
				params.model === undefined &&
				confirm !== true &&
				from === "synthesize" &&
				lines.some((l) => readerOf(l) === model)
			)
				throw paidConfirmationRequired(
					`The default voice of the channel "${voiceOf.name}" is a paid one (${model.label}). Confirm this narration with params.confirm_paid=true`,
					cost,
					maxCost,
				);
			enforceMaxCost(cost, maxCost);
			const recipe = {
				provider,
				model: model.id,
				voice,
				language: lang,
				rate,
				lines: lines.map((l) => ({
					id: l.id,
					text: l.text,
					...defined({ speaker: l.speaker }),
				})),
				// only when a reading changes a line's spoken text, so recipes (and file names) of plain narrations stay as they
				// were, and a reading no line uses does not make the narration a new file (#2168)
				...(readings &&
				lines.some(
					(l) =>
						spokenText(l.text, lang, readings) !== spokenText(l.text, lang),
				)
					? { spoken: lines.map((l) => spokenText(l.text, lang, readings)) }
					: {}),
				// only when used, so recipes (and file names) of plain narrations stay as they were
				...(Object.keys(speakers).length > 0 ? { speakers } : {}),
				...truthy({ fx, sampling }),
			};
			const recipeHash = jsonHash(recipe);
			const rel = `media/speech/${recipeHash.slice(0, 16)}.wav`;
			const expected = estimateNarrationUs(
				lines.map((l) => l.text),
				lang,
				rate,
			);
			const placeholderId = newId("asset");
			// 음량 맞춤 to the document's script style (#1391); none for a document without one. Taken now, so a
			// style change while the job runs does not move it.
			const loudnessTo = loudnessTarget(project.doc);
			// making a narration again in place drops the old asset from the pool, so the voices behind it ride on the new
			// one's provenance (`voice_history`, 나레이션 목소리 기록): the editor lists them to go back to
			const replacing = str(params, "segment_id");
			const before = replacing
				? findSegment(project.doc, replacing)
				: undefined;
			const previous = before
				? findAsset(project.doc, before.segment.asset_id)
				: undefined;
			// a target on the segment that is not the profile's was set by a person or an agent on purpose: it stays
			const heldTarget = before?.segment.props.loudness_target_lufs;
			const keepTarget =
				typeof heldTarget === "number" && heldTarget !== loudnessTo;
			// the per-job local/API choice and the exact service model stay on the asset (#304); a local run says nothing
			const viaApiFacts = viaApi
				? {
						runs: "api" as const,
						...(typeof model.params.api_model === "string"
							? { api_model: model.params.api_model }
							: {}),
					}
				: {};
			const voiceNow: VoiceRecord = { model: model.id, voice, ...viaApiFacts };
			// a re-make that failed leaves its placeholder behind: the retry carries that placeholder's chain on
			const chain =
				previous?.kind === "audio" || previous?.kind === "placeholder"
					? voiceChainOf(previous.provenance?.params, previous.kind === "audio")
					: [];
			const earlier = voiceHistoryFor(voiceNow, chain);
			const provenance = {
				provider,
				recipe_hash: recipeHash,
				params: {
					model: model.id,
					...viaApiFacts,
					voice: voice as unknown as Json,
					// which rule picked it, so making it again follows the channel or keeps the voice named for this video; never
					// in the recipe, or the same voice would be read (and paid) again
					voice_from: request.from,
					language: lang,
					rate,
					...defined({ style: style?.id }),
					...(Object.keys(speakers).length > 0
						? { speakers: speakers as unknown as Json }
						: {}),
					...truthy({
						fx: fx as unknown as Json,
						sampling: sampling as unknown as Json,
					}),
					line_ids: lines.map((l) => l.id),
					// what was read, so the screen can tell when the script changed after the narration
					line_texts: lines.map((l) => l.text),
					// the readings it was read through, so alignment matches the same spoken text and the screen can tell
					// when a reading changed after the narration (#2168)
					...truthy({ readings: used as unknown as Json }),
				},
			};
			const placeholder = {
				id: placeholderId,
				kind: "placeholder",
				name: "Narration",
				provenance: {
					...provenance,
					params: {
						...provenance.params,
						// the whole chain: a failed run must not lose the voice it was started for either
						...(chain.length > 0
							? { voice_history: chain as unknown as Json }
							: {}),
					},
				},
				props: {
					for_kind: "audio",
					label: "Narration",
					expected_duration_us: expected,
				},
			};
			const commands: Command[] = [];
			let segmentId = str(params, "segment_id");
			if (segmentId) {
				if (!findSegment(project.doc, segmentId))
					throw notFound(`segment "${segmentId}" does not exist`);
				commands.push(
					// regenerating in place: the segment keeps its trims, so the placeholder claims no length
					{
						type: "asset.add",
						params: {
							...placeholder,
							props: { for_kind: "audio", label: "Narration" },
						},
					},
					{
						type: "asset.replace",
						params: { segment_id: segmentId, asset_id: placeholderId },
					},
				);
			} else {
				let trackId = str(params, "track_id");
				if (!trackId) {
					trackId = project.doc.tracks.find((t) => t.type === "audio")?.id;
					if (!trackId) {
						trackId = newId("trk");
						commands.push({
							type: "track.add",
							params: { id: trackId, type: "audio", name: "Narration" },
						});
					}
				}
				const at = params.at_us ?? 0;
				if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0)
					throw badParams("params.at_us must be a non-negative integer");
				refuseSecondNarration(project.doc, trackId, at, expected, params);
				segmentId = newId("seg");
				commands.push({
					type: "segment.add",
					params: {
						track_id: trackId,
						id: segmentId,
						asset: placeholder,
						at_us: at,
						duration_us: expected,
						timing: "estimated",
					},
				});
			}
			const applied = project.apply({
				commands,
				actor: "system",
				label: "나레이션 만들기 시작",
				...truthy({ group }),
			});
			if (!applied.ok)
				throw placeholderRefused("narration placeholder", applied.errors);
			const placed = segmentId;
			const note = voiceNote(request, channel, publishing);
			return {
				worker: {
					provider,
					model: model.id,
					voice: voice as unknown as Json,
					language: lang,
					rate,
					from,
					// the person named an API model for this job, or confirmed the channel's: that allows its paid call
					...(viaApi ||
					Object.values(speakers).some(
						(s) => set.registry.get(s.provider) instanceof ApiProvider,
					)
						? { allow_paid: true }
						: {}),
					lines: recipe.lines.map((l) => ({
						id: l.id,
						text: l.text,
						...defined({ speaker: l.speaker }),
					})),
					...truthy({
						readings: used as unknown as Json,
						speakers: recipe.speakers as unknown as Json,
						fx: fx as unknown as Json,
						sampling: sampling as unknown as Json,
					}),
					out: join(project.dir, rel),
				},
				finish(target, raw, job) {
					const r = raw as unknown as NarrationResult & {
						loudness_lufs?: number;
					};
					const asset = createAsset(target.runner.kinds, {
						kind: "audio",
						name: "Narration",
						source: {
							root: "project",
							path: rel,
							sha256: r.sha256,
							bytes: r.bytes,
						},
						provenance: {
							...provenance,
							params: {
								...provenance.params,
								...(earlier.length > 0
									? { voice_history: earlier as unknown as Json }
									: {}),
								tempo: r.tempo,
								measured_rate: r.rate,
								line_spans: r.lines as unknown as Json,
								...truthy({ fx_report: r.fx as unknown as Json }),
							},
							job_id: job.id,
						},
						props: {
							duration_us: r.duration_us,
							sample_rate: r.sample_rate,
							channels: r.channels,
						},
					});
					// The target comes with the whole file's measured level, so a piece cut from the narration later keeps
					// the file's gain instead of measuring its own range. A target already on the segment that differs from the profile's stays.
					const written = target.writeBack(placeholderId, asset, {
						duration_us: r.duration_us,
						source: { in_us: 0, out_us: r.duration_us },
						timing: "measured",
						...(loudnessTo === undefined
							? {}
							: {
									props: {
										...(keepTarget ? {} : { loudness_target_lufs: loudnessTo }),
										...(typeof r.loudness_lufs === "number"
											? { loudness_source_lufs: r.loudness_lufs }
											: {}),
									},
								}),
					});
					return {
						asset_id: asset.id,
						segment_id: placed,
						path: rel,
						duration_us: r.duration_us,
						estimated_us: expected,
						tempo: r.tempo,
						rate: r.rate,
						synthesized: r.synthesized,
						lines: r.lines as unknown as Json,
						write_back: written,
						voice_from: request.from,
						...truthy({
							voice_note: note,
							estimate: cost as unknown as Json,
						}),
					};
				},
			};
		},
	};
}

export function speechAlignJob(set: ProviderSet): JobType {
	return {
		type: "speech.align",
		description:
			"Align a narration segment's audio to the script words; bound segments follow (params: segment_id, model?, language?, group?)",
		prepare(project, params) {
			only(params, ["segment_id", "model", "language", "group"]);
			const segmentId = str(params, "segment_id");
			if (!segmentId) throw badParams("params.segment_id is required");
			const group = str(params, "group");
			const segment = findSegment(project.doc, segmentId)?.segment;
			if (!segment) throw notFound(`segment "${segmentId}" does not exist`);
			const asset = findAsset(project.doc, segment.asset_id);
			if (asset?.kind !== "audio" || asset.source?.root !== "project")
				throw apiError(
					422,
					"not_ready",
					`segment "${segmentId}" has no finished project audio yet (wait for speech.synthesize)`,
					{ retryable: true },
				);
			const audio = join(project.dir, asset.source.path);
			if (!existsSync(audio))
				throw notFound(`${asset.source.path} is missing in the project`);
			const made = asset.provenance?.params ?? {};
			const lang = language(
				params,
				typeof made.language === "string" ? made.language : "ko",
			);
			const { model, provider } = pickModel(
				set,
				CAPABILITIES.alignment,
				lang,
				str(params, "model"),
			);
			const lines = scriptLines(
				project,
				Array.isArray(made.line_ids) ? made.line_ids : undefined,
			);
			// the match goes through the readings the narration was made with, not the ones of today (#2168)
			const madeWith =
				typeof made.readings === "object" &&
				made.readings !== null &&
				!Array.isArray(made.readings)
					? made.readings
					: undefined;
			const spans = (Array.isArray(made.line_spans)
				? made.line_spans
				: []) as unknown as LineSpan[];
			const assetId = asset.id;
			return {
				worker: {
					provider,
					model: model.id,
					language: lang,
					...truthy({ readings: madeWith }),
					audio,
					lines: lines.map((l) => ({
						id: l.id,
						text: l.text,
						words: l.words.map((w) => ({ id: w.id, text: w.text })),
					})),
					line_onsets: Object.fromEntries(
						spans.map((s) => [s.line_id, s.onset_us]),
					),
				},
				finish(target, raw) {
					const r = raw as unknown as {
						words: WordTime[];
						flags: WordFlag[];
						matched_ratio: number;
					};
					const seg = findSegment(target.doc, segmentId)?.segment;
					if (!seg || seg.asset_id !== assetId)
						throw new Error(
							`stale: segment ${segmentId} no longer plays the aligned audio; run speech.align again`,
						);
					// The user can split, trim or retime the narration while alignment runs. Use the
					// currently playing segment's source clock, including the inherited part of a speed curve.
					const from = sourceTimeExact(seg, 0),
						to = sourceTimeExact(seg, seg.duration_us);
					const timelineAt = (us: number) =>
						Math.round(seg.at_us + localTimeAtSource(seg, us));
					const times = r.words
						.filter((w) => w.end_us > from && w.start_us < to)
						.map((w) => ({
							word_id: w.word_id,
							start_us: timelineAt(w.start_us),
							end_us: timelineAt(w.end_us),
						}));
					const applied = target.apply({
						commands: [{ type: "script.set_word_times", params: { times } }],
						actor: "system",
						label: "단어 시각 맞추기",
						...truthy({ group }),
					});
					if (!applied.ok)
						throw new Error(
							`word times rejected: ${applied.errors.map((e) => `${e.path} ${e.code}`).join(", ")}`,
						);
					return {
						words: times.length,
						matched_ratio: r.matched_ratio,
						flags: r.flags as unknown as Json,
						changed_ids: applied.changed_ids as unknown as Json,
						entry: (applied.entry ?? null) as unknown as Json,
					};
				},
			};
		},
	};
}

export function speechJobTypes(
	set: ProviderSet,
	dataDir: string,
	publishing: PublishingStore,
): JobType[] {
	// 내 읽기 사전 lives in the data folder; read per call, so a reading saved while the daemon runs counts
	const userReadings = new UserReadingStore(dataDir);
	// the 내 목소리 프리셋 live in the data folder; the store reads it per call, so a preset saved while the daemon runs counts
	const presets = new VoicePresetStore(dataDir);
	return [
		speechSynthesizeJob(set, presets, userReadings, publishing),
		speechAlignJob(set),
		speechGenerateJob(set),
		speechSampleJob(set, dataDir, presets, userReadings, publishing),
	];
}
