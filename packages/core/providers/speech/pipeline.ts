// Narration pipeline over the speech capabilities: synthesize -> trim -> tempo fit -> join, and
// align -> map heard words onto script words. Runs in a worker process; takes plain lines, writes files,
// returns plain JSON. Raw clips are cached by content (provider, model, voice, language, spoken text, sampling), so
// an unchanged line is never synthesized twice and `from: "fit"` redoes the fit without any synthesis (#827).
// A line's speaker picks its own voice setup (#866: hey-claude, what-if); voice effects run on the joined result.
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	renameSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalJson, type Json, truthy } from "../../kernel/index.ts";
import type { ModelEntry } from "../catalog.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import {
	type MapResult,
	mapWords,
	type ScriptLineRef,
	type Span,
} from "./align-words.ts";
import {
	audioInfo,
	detectSilences,
	joinAndFit,
	sha256File,
	trimClip,
} from "./audio.ts";
import { estimateSyllables, SPEECH_RULES, tempoForRate } from "./estimate.ts";
import { type ReadingDictionary, spokenText } from "./readings.ts";
import type {
	Alignment,
	HeardWord,
	Sampling,
	TextToSpeech,
	Voice,
} from "./types.ts";
import {
	applyVoiceFx,
	planVoiceFx,
	type VoiceFxConfig,
	type VoiceFxReport,
} from "./voice-fx.ts";

export interface NarrationLine {
	readonly id: string;
	readonly text: string;
	/** Who says the line; a speaker listed in `speakers` speaks with that voice setup. */
	readonly speaker?: string;
}

/** Which provider, model and voice speak a line. */
export interface VoiceSetup {
	readonly providerId: string;
	readonly tts: TextToSpeech;
	readonly model: ModelEntry;
	readonly voice: Voice;
}

export interface SynthesizeOptions extends VoiceSetup {
	/** Voice setups by speaker id; lines without a listed speaker use the options' own setup. */
	readonly speakers?: { readonly [speaker: string]: VoiceSetup };
	/** Another take of the same text (part of the clip key only when given). */
	readonly sampling?: Sampling;
	/** Voice effects over the joined narration (raw clips stay dry). */
	readonly fx?: VoiceFxConfig;
	readonly language: string;
	/**
	 * The dictionary the lines are read through: readings.json with a person's readings over it (`mergeReadings`, #2168).
	 * Absent: readings.json alone. The clip key holds the spoken text, so only a line whose spoken text changes is
	 * synthesized again.
	 */
	readonly readings?: ReadingDictionary;
	/** Target syllables per second. */
	readonly rate: number;
	readonly lines: readonly NarrationLine[];
	/** Raw clip cache folder (shared across projects). */
	readonly cacheDir: string;
	/** Absolute path of the narration wav to write. */
	readonly out: string;
	/** "fit": never synthesize; every line must already be in the cache (#827). */
	readonly from?: "synthesize" | "fit";
}

export interface LineSpan {
	readonly line_id: string;
	readonly start_us: number;
	readonly end_us: number;
	/** First sound of the line (after the kept pre-roll). */
	readonly onset_us: number;
	readonly cached: boolean;
	/** Model and voice that spoke the line. */
	readonly model: string;
	readonly voice: Voice;
	readonly speaker?: string;
}

export interface NarrationResult {
	readonly duration_us: number;
	readonly sample_rate: number;
	readonly channels: number;
	readonly sha256: string;
	readonly bytes: number;
	readonly tempo: number;
	/** Measured syllables per second of the result (shared counter). */
	readonly rate: number;
	readonly synthesized: number;
	readonly lines: readonly LineSpan[];
	/** What the voice effects did (absent without effects). */
	readonly fx?: VoiceFxReport;
}

export function clipKey(
	providerId: string,
	model: ModelEntry,
	voice: Voice,
	language: string,
	spoken: string,
	sampling?: Sampling,
	rate?: number,
): string {
	return createHash("sha256")
		.update(
			canonicalJson({
				provider: providerId,
				model: model.id,
				params: model.params,
				voice,
				language,
				text: spoken,
				// only when given, so clips made before sampling existed keep their keys
				...(sampling && Object.keys(sampling).length > 0
					? { sampling: sampling as unknown as Json }
					: {}),
				// only for models whose speed follows the rate (Supertonic, #1075): the clip depends on it
				...(rate !== undefined ? { rate } : {}),
			}),
		)
		.digest("hex");
}

export async function synthesizeNarration(
	o: SynthesizeOptions,
	ctx: RunContext,
): Promise<NarrationResult> {
	if (o.lines.length === 0)
		throw new ProviderError("no_lines", "nothing to synthesize");
	mkdirSync(o.cacheDir, { recursive: true });
	const plannedKeys = new Set<string>();
	const plan = o.lines.map((line, index) => {
		const setup =
			(line.speaker !== undefined ? o.speakers?.[line.speaker] : undefined) ??
			o;
		const spoken = spokenText(line.text, o.language, o.readings);
		const key = clipKey(
			setup.providerId,
			setup.model,
			setup.voice,
			o.language,
			spoken,
			o.sampling,
			setup.model.params.speed === "rate" ? o.rate : undefined,
		);
		const cached = join(o.cacheDir, `${key}.wav`);
		const hit = plannedKeys.has(key) || existsSync(cached);
		plannedKeys.add(key);
		return { line, setup, spoken, key, cached, hit, index };
	});
	const missing = plan.filter((p) => !p.hit);
	if (o.from === "fit" && missing.length > 0)
		throw new ProviderError(
			"cache_miss",
			`from "fit" needs every line's clip in the cache; missing: ${missing.map((m) => m.line.id).join(", ")}`,
		);
	if (missing.length > 0) {
		ctx.progress?.(0.05, `synthesizing ${missing.length} line(s)`);
		// one provider call per voice setup, in order of first use
		const groups = new Map<VoiceSetup, typeof missing>();
		for (const m of missing)
			groups.set(m.setup, [...(groups.get(m.setup) ?? []), m]);
		let done = 0;
		for (const [setup, group] of groups) {
			const before = done;
			const pending = new Map(group.map((m) => [m.key, m]));
			const cacheClip = (clip: { key: string; path: string }) => {
				const m = pending.get(clip.key);
				if (!m || !existsSync(clip.path)) return;
				const tmp = `${m.cached}.${crypto.randomUUID()}.tmp`;
				try {
					copyFileSync(clip.path, tmp);
					renameSync(tmp, m.cached);
					pending.delete(clip.key);
				} finally {
					rmSync(tmp, { force: true });
				}
			};
			const result = await setup.tts.synthesize(
				{
					model: setup.model,
					voice: setup.voice,
					language: o.language,
					lines: group.map((m) => ({
						key: m.key,
						text: m.spoken,
						out: join(ctx.workDir, `raw_${m.index}.wav`),
						...(setup.model.params.speed === "rate"
							? { syllables: estimateSyllables(m.spoken, o.language) }
							: {}),
					})),
					...(setup.model.params.speed === "rate" ? { rate: o.rate } : {}),
					...(o.sampling ? { sampling: o.sampling } : {}),
				},
				{
					...ctx,
					clipReady: cacheClip,
					progress: (f, msg) =>
						ctx.progress?.(
							0.05 + ((before + f * group.length) / missing.length) * 0.75,
							msg,
						),
				},
			);
			for (const clip of result.lines) cacheClip(clip);
			const firstMissing = pending.values().next().value;
			if (firstMissing)
				throw new ProviderError(
					"no_result",
					`the provider wrote no clip for line ${firstMissing.line.id}`,
				);
			done += group.length;
		}
	}
	ctx.progress?.(0.82, "trimming");
	const trimmed: Awaited<ReturnType<typeof trimClip>>[] = [];
	for (const [i, p] of plan.entries())
		trimmed.push(await trimClip(p.cached, join(ctx.workDir, `trim_${i}.wav`)));
	const tempo = tempoForRate(
		plan.map((p) => p.spoken),
		trimmed.map((t) => t.duration_us),
		o.language,
		o.rate,
	);
	ctx.progress?.(0.9, `fitting tempo x${tempo.toFixed(2)}`);
	const joined = o.fx ? join(ctx.workDir, "dry.wav") : o.out;
	await joinAndFit(
		trimmed.map((_, i) => join(ctx.workDir, `trim_${i}.wav`)),
		tempo,
		SPEECH_RULES.gap_us,
		joined,
		ctx.workDir,
	);
	let cur = 0;
	const lines: LineSpan[] = plan.map((p, i) => {
		const t = trimmed[i] as (typeof trimmed)[number];
		const span = {
			line_id: p.line.id,
			start_us: Math.round(cur / tempo),
			end_us: Math.round((cur + t.duration_us) / tempo),
			onset_us: Math.round((cur + t.onset_us) / tempo),
			cached: p.hit,
			model: p.setup.model.id,
			voice: p.setup.voice,
			...(p.line.speaker !== undefined ? { speaker: p.line.speaker } : {}),
		};
		cur += t.duration_us + SPEECH_RULES.gap_us;
		return span;
	});
	let fx: VoiceFxReport | undefined;
	if (o.fx) {
		ctx.progress?.(0.95, "voice effects");
		const dryInfo = await audioInfo(joined);
		const regions = planVoiceFx(
			o.fx,
			lines.map((l) => ({
				id: l.line_id,
				start_us: l.start_us,
				end_us: l.end_us,
			})),
			dryInfo.duration_us,
		);
		if (regions.length > 0)
			fx = await applyVoiceFx(joined, o.out, regions, dryInfo.duration_us);
		else {
			copyFileSync(joined, o.out);
			fx = { gain_db: {}, regions: [] };
		}
	}
	const info = await audioInfo(o.out);
	const hash = await sha256File(o.out);
	const syl = estimateSyllables(
		plan.map((p) => p.spoken).join(" "),
		o.language,
	);
	ctx.progress?.(1, "narration ready");
	return {
		...info,
		...hash,
		tempo: Math.round(tempo * 1000) / 1000,
		rate: Math.round((syl / (info.duration_us / 1e6)) * 100) / 100,
		synthesized: missing.length,
		lines,
		...(fx ? { fx } : {}),
	};
}

export interface AlignOptions {
	readonly aligner: Alignment;
	readonly model: ModelEntry;
	readonly audio: string;
	readonly language: string;
	/** The dictionary the narration was read through (the one the synthesis used). */
	readonly readings?: ReadingDictionary;
	readonly lines: readonly (ScriptLineRef & { readonly text: string })[];
	/** Sound onset of each line inside the audio, when the synthesis measured it. */
	readonly lineOnsets?: { readonly [lineId: string]: number };
}

export interface AlignNarrationResult extends MapResult {
	readonly heard: readonly HeardWord[];
	readonly silences: readonly Span[];
}

export async function alignNarration(
	o: AlignOptions,
	ctx: RunContext,
): Promise<AlignNarrationResult> {
	ctx.progress?.(0.05, "transcribing");
	const result = await o.aligner.align(
		{
			model: o.model,
			audio: o.audio,
			language: o.language,
			expected_text: o.lines.map((l) => l.text).join("\n"),
		},
		{ ...ctx, progress: (f, m) => ctx.progress?.(0.05 + f * 0.8, m) },
	);
	ctx.progress?.(0.9, "measuring silences");
	const silences = await detectSilences(o.audio, {
		thresholdDb: SPEECH_RULES.onset.threshold_db,
		minSilenceUs: SPEECH_RULES.onset.min_silence_us,
	});
	const mapped = mapWords(o.lines, result.words, {
		language: o.language,
		silences,
		...truthy({ readings: o.readings, lineOnsets: o.lineOnsets }),
	});
	ctx.progress?.(1, "aligned");
	return { ...mapped, heard: result.words, silences };
}
