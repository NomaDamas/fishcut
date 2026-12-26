// 효과음 음량 정하기 (#2362): the `volume` a sound effect gets from what it measures, not from a hand-set number.
//
// Each effect segment is drawn alone by the mixer's own path (its source range, its fades, its speed, the 음량 맞춤
// it has, the mono-to-stereo spread; `volume` 1, no volume keyframes), followed by 400 ms of silence so that a sound
// shorter than one window still fills one. Two numbers come out of that drawing: the loudest K-weighted 400 ms window
// (BS.1770 momentary loudness) and the sample peak. Rule 1 puts that loudest window `below_voice_db` under the voice.
// Rule 2 is a ceiling: when rule 1 would push the sample peak above `peak_ceiling_dbfs`, the gain is cut until the peak
// equals it. The ceiling only limits; it never raises a sound. A sound under about 0.2 s (a click) reads quiet in a
// 400 ms window, so for it the ceiling, not the loudness rule, sets the level.
//
// Pure: it reads the document and the decoded sources and returns numbers. Writing them is a command batch the caller
// sends (`segment.set_audio`). The mixer never levels effects by itself (.agents/skills/fishcut/references/audio-mix.md): a
// project exported again must sound as it did.
import type { Segment, Track, VideoDocument } from "../document/index.ts";
import { mixBlock, type PcmBuffer } from "./audio.ts";
import { momentaryMaxLoudness, voiceLoudness } from "./loudness.ts";
import { Planner } from "./planner.ts";

/** The silence drawn after each effect: one momentary window, so a short sound fills a window and a late peak is read. */
const TAIL_US = 400_000;
/** Decimals of a written `volume`: 4 keeps the level within 0.001 dB at the volumes effects have. */
const VOLUME_DECIMALS = 4;

export interface SfxLevelRule {
	/** How far under the voice the loudest 400 ms window of an effect is put, dB. */
	readonly below_voice_db: number;
	/** The sample peak an effect does not go above, dBFS. */
	readonly peak_ceiling_dbfs: number;
}

export interface SfxLevelInput extends SfxLevelRule {
	/** The effect segments to measure (any other segment of the document is left out of the drawing). */
	readonly sfx_segment_ids: readonly string[];
	/** The narration segments the voice reference is taken from (the median, as the music's is). */
	readonly narration_segment_ids: readonly string[];
	/** The largest `volume` a segment takes (the audio kind's maximum). Default: no limit. */
	readonly max_volume?: number;
	/** Samples per second of the decoded sources. Default 48000. */
	readonly sample_rate?: number;
}

export interface SfxLevel {
	readonly segment_id: string;
	/** The loudest 400 ms window of the effect at `volume` 1, LUFS. */
	readonly momentary_max_lufs: number;
	/** Its sample peak at `volume` 1, dBFS (the stereo mix of it, so a mono file reads 3 dB under its file). */
	readonly peak_dbfs: number;
	/** The voice the effect is put under, LUFS. */
	readonly voice_reference_lufs: number;
	/** The gain from `volume` 1 that rule 1 asks for, dB. */
	readonly loudness_gain_db: number;
	/** The gain written: rule 1's, cut by the ceiling (and by the largest volume), dB. */
	readonly gain_db: number;
	/** Rule 2 cut the gain: the ceiling, not the loudness, sets this effect's level. */
	readonly clamped_by_ceiling: boolean;
	/** The largest volume cut the gain (a very quiet sound): the loudness rule is not reached. */
	readonly capped_by_max_volume: boolean;
	/** The `volume` to write. */
	readonly volume: number;
	/** The `volume` the segment has now. */
	readonly current_volume: number;
	/** `volume` against `current_volume`, dB (the change the person hears); null when the segment is silent now. */
	readonly change_db: number | null;
}

export interface SfxLevelSkip {
	readonly segment_id: string;
	/** `volume_keyframes`: `volume` does not play while the segment has them. `no_sound`: no decoded source or silent. */
	readonly reason: "volume_keyframes" | "no_sound";
}

export interface SfxLevelReport {
	/** The voice reference, LUFS; undefined when no narration segment can be read (then there are no levels). */
	readonly voice_reference_lufs: number | undefined;
	readonly levels: readonly SfxLevel[];
	readonly skipped: readonly SfxLevelSkip[];
}

const db = (linear: number) => 20 * Math.log10(linear);
const round = (v: number, digits: number) => {
	const k = 10 ** digits;
	return Math.round(v * k) / k;
};

/** The effect as it is drawn for measuring: enabled, unmuted, `volume` 1, nothing else changed. */
function unit(s: Segment): Segment {
	const { disabled: _off, ...rest } = s;
	return { ...rest, props: { ...s.props, volume: 1 } };
}

/** A document that holds only the effects, so the planner draws nothing else. */
function onlyEffects(doc: VideoDocument, ids: ReadonlySet<string>) {
	const tracks: Track[] = doc.tracks.map((track) => ({
		...track,
		muted: false,
		segments: track.segments.filter((s) => ids.has(s.id)).map(unit),
	}));
	return { ...doc, tracks };
}

/** The sample peak of planar channels, dBFS (-Infinity for silence). */
function samplePeakDb(channels: readonly Float32Array[]): number {
	let peak = 0;
	for (const ch of channels)
		for (let i = 0; i < ch.length; i++)
			peak = Math.max(peak, Math.abs(ch[i] as number));
	return db(peak);
}

/**
 * The level of each effect in `input.sfx_segment_ids`: what it measures, what the two rules ask and the `volume` that
 * results. `pcm` is the decoded source of an asset. A segment with volume keyframes is skipped (`volume` is not read
 * while they exist), as is one with no decoded source or no sound.
 */
export function sfxLevels(
	doc: VideoDocument,
	pcm: (assetId: string) => PcmBuffer | undefined,
	input: SfxLevelInput,
): SfxLevelReport {
	const voice = voiceLoudness(doc, pcm, input.narration_segment_ids);
	if (voice === undefined)
		return { voice_reference_lufs: undefined, levels: [], skipped: [] };
	const rate = input.sample_rate ?? 48_000;
	const wanted = new Set(input.sfx_segment_ids);
	const planner = new Planner(onlyEffects(doc, wanted), { sample_rate: rate });
	const own = (assetId: string) => pcm(assetId);
	const levels: SfxLevel[] = [];
	const skipped: SfxLevelSkip[] = [];
	for (const track of doc.tracks)
		for (const s of track.segments) {
			if (!wanted.has(s.id)) continue;
			if ((s.keyframes?.volume?.length ?? 0) > 0) {
				skipped.push({ segment_id: s.id, reason: "volume_keyframes" });
				continue;
			}
			const from = Math.round((s.at_us * rate) / 1e6);
			const count = Math.max(
				1,
				Math.round(((s.duration_us + TAIL_US) * rate) / 1e6),
			);
			const plan = planner.audioBlock(from, count, rate);
			const drawn = mixBlock(
				{ ...plan, voices: plan.voices.filter((v) => v.segment_id === s.id) },
				own,
				2,
			);
			const momentary = momentaryMaxLoudness(drawn, rate);
			const peak = samplePeakDb(drawn);
			if (momentary === undefined || !Number.isFinite(peak)) {
				skipped.push({ segment_id: s.id, reason: "no_sound" });
				continue;
			}
			const loudnessGain = voice - input.below_voice_db - momentary;
			const ceilingGain = input.peak_ceiling_dbfs - peak;
			const clamped = ceilingGain < loudnessGain;
			let gain = Math.min(loudnessGain, ceilingGain);
			const limit = input.max_volume;
			const capped = limit !== undefined && 10 ** (gain / 20) > limit;
			if (capped) gain = db(limit as number);
			const volume = Math.max(
				10 ** -VOLUME_DECIMALS,
				round(10 ** (gain / 20), VOLUME_DECIMALS),
			);
			const current = Number(s.props.volume ?? 1);
			levels.push({
				segment_id: s.id,
				momentary_max_lufs: momentary,
				peak_dbfs: peak,
				voice_reference_lufs: voice,
				loudness_gain_db: loudnessGain,
				gain_db: gain,
				clamped_by_ceiling: clamped,
				capped_by_max_volume: capped,
				volume,
				current_volume: current,
				change_db: current > 0 ? db(volume / current) : null,
			});
		}
	return { voice_reference_lufs: voice, levels, skipped };
}
