// Audio forecast (소리 예측, #2298): what the export's sound will read, measured by the export's own audio stage and
// nothing written. The loudness the style asks for (`audio-mix.json`) is matched on the narration and the sum goes
// through the true-peak limiter, but the file is not what the limiter leaves: `encodeUnderCeiling` encodes AAC, reads
// the decoded AAC again, and when it reads above PEAK_TARGET_DBTP encodes the same mix again with the whole file turned
// down. One overshoot of a few dB at one moment is enough to lower every second of the sound by that much, and the
// export's `loudness_warning` only tells so after the picture is drawn. The forecast runs the same steps without the
// picture (`decodeAudioSources`, `mixPlanner`, `writeMix`, `encodeUnderCeiling`, ebur128 on the result), so it equals
// the export's sound and not a formula: the narration's peak, its PLR and the limiter's loss on it alone were measured
// on 32 narrations and the export results and do not tell which exports come out quiet
// (.agents/skills/fishcut/references/audio-mix.md 「내보내기 소리 예측」).
//
// Pure of the project: it reads the files `sources` names and writes only inside `workDir`, which the caller removes.
import { closeSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { allTracks, type VideoDocument } from "@fishcut/core/document";
import {
	decodeAudioSources,
	decodePcm,
	measureFile,
	SAMPLE_RATE,
} from "@fishcut/core/ffmpeg/audio";
import { truthy } from "@fishcut/core/kernel";
import {
	type AudioBlockPlan,
	frameStartUs,
	mixBlock,
	mixPlanner,
	type PcmLookup,
	Planner,
	sampleAtOrAfterUs,
	truePeakDb,
} from "@fishcut/core/planner";
import { audioDuckingForDocument } from "@fishcut/core/templates/audio-mix";
import {
	type AudioPass,
	encodeUnderCeiling,
	encodeWav,
	LOUDNESS_TOLERANCE_LU,
	loudnessWarning,
	PEAK_TARGET_DBTP,
	writeMix,
} from "./audio.ts";

/** Half of the window around the first encode's highest sample that the evidence reads (20 ms each side). */
const EVIDENCE_HALF_SAMPLES = Math.round(0.02 * SAMPLE_RATE);
/** How many sounds the evidence names, loudest first. */
const EVIDENCE_SOUNDS = 4;
/** A correction smaller than this (dB) is rounding, not a turned-down file. */
const CORRECTION_EPSILON_DB = 0.05;
/** What the forecast does not read, said in every result (the person and the agent see the gap, not only the doc). */
export const FORECAST_NOT_CHECKED: readonly string[] = [
	"The video export measures the muxed file again and corrects up to two more times when it reads hot; the forecast measures the AAC before it is muxed. The export copies that AAC into the file (no new encode), so the two are expected to read alike, but this was not run.",
];

/** One sound that plays at the moment the first encode overshot. */
export interface ForecastSound {
	readonly segment_id: string;
	/** The asset's name. */
	readonly name: string;
	/** Its own highest sample in the window, before the limiter, dBFS. */
	readonly peak_dbfs: number;
}

/** Where the first AAC encode read hot (only when the export would turn the file down). */
export interface ForecastOvershoot {
	/** Timeline time of the highest decoded sample of the first encode, µs. */
	readonly at_us: number;
	/** The limiter's output around that sample (±20 ms), true peak by the planner's meter, dBTP. */
	readonly mix_dbtp: number | null;
	/** The decoded first encode around that sample (±20 ms), the same meter, dBTP. */
	readonly aac_dbtp: number | null;
	/** The sounds playing there by their own peak before the limiter, loudest first. */
	readonly sounds: readonly ForecastSound[];
}

export interface AudioForecast {
	/** What the export's final sound reads, LUFS (the last encode, ebur128). Null for silence. */
	readonly integrated_loudness_lufs: number | null;
	/** The style profile's target, when the document has a style. */
	readonly loudness_target_lufs: number | null;
	/** Final loudness minus the target, LU. */
	readonly loudness_delta_lu: number | null;
	/** The limiter's output before any encode, LUFS (ebur128 on the mix): what the match and the limiter leave. */
	readonly limiter_loudness_lufs: number | null;
	/** The gain the export applies to the whole file after the encode reads hot, dB (0 or negative). */
	readonly correction_db: number;
	/** The planner meter's true peak of the limiter's output, dBTP. */
	readonly mix_true_peak_dbtp: number | null;
	/** The first encode's reading, dBTP: above PEAK_TARGET_DBTP is what makes the export turn the file down. */
	readonly first_pass_true_peak_dbtp: number | null;
	/** The final encode's reading, dBTP. */
	readonly true_peak_dbtp: number | null;
	readonly audio_passes: readonly AudioPass[];
	readonly overshoot?: ForecastOvershoot;
	/** The export's wording of a final sound off the target, with what this forecast found behind it. */
	readonly loudness_warning?: string;
	readonly not_checked: readonly string[];
	/** Timeline samples mixed. */
	readonly audio_samples: number;
	readonly elapsed_ms: number;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** The pure verdict: a warning when the forecast final sound is off the target by more than the tolerance. */
export function forecastWarning(f: {
	readonly final_lufs: number | null;
	readonly target_lufs: number | null;
	readonly limiter_lufs: number | null;
	readonly correction_db: number;
	readonly first_pass_true_peak_dbtp: number | null;
	readonly overshoot?: Pick<ForecastOvershoot, "at_us" | "sounds">;
}): string | undefined {
	const { final_lufs: final, target_lufs: target } = f;
	if (loudnessWarning(final, target) === undefined) return undefined;
	if (final === null || target === null) return undefined;
	const diff = round1(final - target);
	const head = `the export would read ${final.toFixed(1)} LUFS, ${Math.abs(diff)} LU ${diff > 0 ? "above" : "below"} the style's ${target} LUFS (the limit is ${LOUDNESS_TOLERANCE_LU} LU).`;
	const limited =
		f.limiter_lufs === null ? undefined : f.limiter_lufs.toFixed(1);
	const limiter = limited === undefined ? "" : ` (${limited} LUFS)`;
	const afterLimiter =
		limited === undefined
			? ""
			: ` After the limiter the mix reads ${limited} LUFS.`;
	const corrected = f.correction_db < -CORRECTION_EPSILON_DB;
	// above the target: the sound is too loud, so the encode's turn-down is not what to remove (it already lowers the
	// file) and the levels are what to lower
	if (diff > 0)
		return `${head}${afterLimiter}${corrected ? ` The AAC encode reads hot and the export already lowers the whole file by ${Math.abs(round1(f.correction_db))} dB.` : ""} The mix is louder than the style asks: lower the narration, music or sound effect levels. See .agents/skills/fishcut/references/audio-mix.md`;
	if (corrected) {
		const at = f.overshoot
			? ` around ${(f.overshoot.at_us / 1e6).toFixed(2)} s`
			: "";
		const first =
			f.first_pass_true_peak_dbtp === null
				? "above the ceiling"
				: `${f.first_pass_true_peak_dbtp > 0 ? "+" : ""}${f.first_pass_true_peak_dbtp.toFixed(1)} dBTP`;
		// ids only, two of them: the names and the rest are in `overshoot.sounds`, and the whole text has to fit the
		// embedded Pi's 600 character limit on a string it shows (pi-production-cli.ts publicText)
		const named = f.overshoot?.sounds.length
			? ` (loudest there before the limiter: ${f.overshoot.sounds
					.slice(0, 2)
					.map((s) => s.segment_id)
					.join(", ")})`
			: "";
		return `${head}${afterLimiter} The AAC encode reads ${first}${at}, above the ${PEAK_TARGET_DBTP} dBTP the export accepts, so the export lowers the whole file by ${Math.abs(round1(f.correction_db))} dB. What can change it: the narration's peaks (compressing it changes the voice: listen first), the sounds playing there${named}, the music and sound effect levels. None is certain: run the forecast again after each change. See .agents/skills/fishcut/references/audio-mix.md`;
	}
	return `${head} The AAC encode needed no correction, so the level is the mix's own${limiter}: check the narration, music and sound effect levels. See .agents/skills/fishcut/references/audio-mix.md`;
}

/** Highest |sample| of planar channels: its index and value (0 for silence). */
function highestSample(channels: readonly Float32Array[]): {
	index: number;
	value: number;
} {
	let index = 0;
	let value = 0;
	for (const ch of channels)
		for (let i = 0; i < ch.length; i++) {
			const v = Math.abs(ch[i] as number);
			if (v > value) {
				value = v;
				index = i;
			}
		}
	return { index, value };
}

const finiteOrNull = (v: number): number | null =>
	Number.isFinite(v) ? Math.round(v * 100) / 100 : null;

/** The limiter's output (interleaved f32le stereo) for samples [from, to) as planar channels. */
function readMixWindow(
	mixFile: string,
	from: number,
	to: number,
): Float32Array[] {
	const count = Math.max(0, to - from);
	const bytes = new Uint8Array(count * 2 * 4);
	const fd = openSync(mixFile, "r");
	try {
		readSync(fd, bytes, 0, bytes.length, from * 2 * 4);
	} finally {
		closeSync(fd);
	}
	const inter = new Float32Array(bytes.buffer);
	const left = new Float32Array(count);
	const right = new Float32Array(count);
	for (let i = 0; i < count; i++) {
		left[i] = inter[i * 2] as number;
		right[i] = inter[i * 2 + 1] as number;
	}
	return [left, right];
}

/** What the first encode did around its highest sample, and which sounds were playing there. */
function overshootEvidence(
	doc: VideoDocument,
	plans: Planner,
	pcm: PcmLookup,
	mixFile: string,
	decoded: readonly Float32Array[],
): ForecastOvershoot {
	const total = decoded[0]?.length ?? 0;
	const { index } = highestSample(decoded);
	const from = Math.max(0, index - EVIDENCE_HALF_SAMPLES);
	const to = Math.min(total, index + EVIDENCE_HALF_SAMPLES);
	const aac = decoded.map((c) => c.subarray(from, to));
	const mix = readMixWindow(mixFile, from, to);
	const plan: AudioBlockPlan = plans.audioBlock(from, to - from, SAMPLE_RATE);
	const names = new Map(doc.assets.map((a) => [a.id, a.name]));
	const owner = new Map(
		allTracks(doc)
			.flatMap((t) => t.segments)
			.map((s) => [s.id, names.get(s.asset_id) ?? s.asset_id]),
	);
	const sounds = plan.voices
		.map((voice): ForecastSound => {
			const out = mixBlock({ ...plan, voices: [voice] }, pcm, 2);
			const { value } = highestSample(out);
			return {
				segment_id: voice.segment_id,
				name: owner.get(voice.segment_id) ?? voice.source,
				peak_dbfs: finiteOrNull(20 * Math.log10(value)) ?? -120,
			};
		})
		.sort((a, b) => b.peak_dbfs - a.peak_dbfs)
		.slice(0, EVIDENCE_SOUNDS);
	return {
		at_us: Math.round((index / SAMPLE_RATE) * 1e6),
		mix_dbtp: finiteOrNull(truePeakDb(mix)),
		aac_dbtp: finiteOrNull(truePeakDb(aac)),
		sounds,
	};
}

export interface AudioForecastRequest {
	readonly doc: VideoDocument;
	/** Audio asset id -> file, as the export reads them (`exportSources(...).audio`). */
	readonly sources: Readonly<Record<string, string>>;
	/** The style profile's loudness target (`loudnessTarget(doc)`), null for a document without a style. */
	readonly target_lufs: number | null;
	/** A folder the forecast may write its mix and encodes into; the caller removes it. */
	readonly workDir: string;
	readonly onProgress?: (fraction: number, message: string) => void;
	/** Throws when the job was cancelled. */
	readonly check?: () => void;
}

/** Runs the export's audio stage on `doc` and reports what its sound would read. Writes only inside `workDir`. */
export async function forecastExportAudio(
	o: AudioForecastRequest,
): Promise<AudioForecast> {
	const t0 = performance.now();
	const check = o.check ?? (() => {});
	const progress = o.onProgress ?? (() => {});
	const doc = o.doc;
	// the export's own timing (export.ts): the document's frame rate, the sound as long as the picture
	const ducking = audioDuckingForDocument(doc);
	const options = { sample_rate: SAMPLE_RATE, ...truthy({ ducking }) };
	const planner = new Planner(doc, options);
	if (planner.frames === 0)
		throw new Error("the document is empty (no segments)");
	const samples = sampleAtOrAfterUs(
		frameStartUs(planner.frames, doc.canvas.fps),
		SAMPLE_RATE,
	);
	const mixFile = join(o.workDir, "mix.f32");
	const wavFile = join(o.workDir, "mix.wav");
	const m4a = join(o.workDir, "audio.m4a");

	progress(0, "소리 읽는 중");
	const pcm = await decodeAudioSources(o.sources, check);
	const lookup: PcmLookup = (id) => pcm.get(id);
	progress(0.2, "소리 섞는 중");
	const plans = mixPlanner(doc, lookup, options, planner);
	const mixPeak = writeMix(plans, lookup, samples, mixFile, (f) =>
		progress(0.2 + 0.4 * f, "소리 섞는 중"),
	);
	check();
	const silent = !Number.isFinite(mixPeak);
	progress(0.6, "리미터 뒤 음량 재는 중");
	let limiterLufs: number | null = null;
	if (!silent) {
		await encodeWav(mixFile, wavFile, 0);
		limiterLufs = (await measureFile(wavFile)).integrated_lufs;
	}
	check();
	progress(0.7, "소리 압축하는 중");
	let overshoot: ForecastOvershoot | undefined;
	const passes = await encodeUnderCeiling(
		mixFile,
		m4a,
		0,
		async (pass, file) => {
			// the first encode that reads hot is the one the whole file is turned down for: read where, before it is overwritten
			if (
				overshoot === undefined &&
				pass.true_peak_dbtp !== null &&
				pass.true_peak_dbtp > PEAK_TARGET_DBTP
			)
				overshoot = overshootEvidence(
					doc,
					plans,
					lookup,
					mixFile,
					(await decodePcm(file)).channels,
				);
		},
	);
	check();
	progress(0.95, "소리 크기 재는 중");
	const final = await measureFile(m4a);
	const last = passes.at(-1);
	const correctionDb = last?.gain_db ?? 0;
	const finalLufs = silent ? null : final.integrated_lufs;
	const target = o.target_lufs;
	const first = passes[0]?.true_peak_dbtp ?? null;
	const warning = forecastWarning({
		final_lufs: finalLufs,
		target_lufs: target,
		limiter_lufs: limiterLufs,
		correction_db: correctionDb,
		first_pass_true_peak_dbtp: first,
		...truthy({ overshoot }),
	});
	progress(1, "끝");
	return {
		integrated_loudness_lufs: finalLufs,
		loudness_target_lufs: target,
		loudness_delta_lu:
			finalLufs !== null && target !== null ? finalLufs - target : null,
		limiter_loudness_lufs: limiterLufs,
		correction_db: correctionDb,
		mix_true_peak_dbtp: finiteOrNull(mixPeak),
		first_pass_true_peak_dbtp: first,
		true_peak_dbtp: last?.true_peak_dbtp ?? null,
		audio_passes: passes,
		...truthy({ overshoot, loudness_warning: warning }),
		not_checked: FORECAST_NOT_CHECKED,
		audio_samples: samples,
		elapsed_ms: Math.round(performance.now() - t0),
	};
}
