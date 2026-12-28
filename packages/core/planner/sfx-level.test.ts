// 효과음 음량 정하기 (#2362) on synthetic sound: a long sound is leveled by loudness, a short loud click is held by the
// ceiling, the ceiling never raises a sound, and the voice reference is the narration's target when it has one, else
// what it measures. The numbers of the case that raised the issue are in the PR; these are built from sines whose
// levels are known.
import { describe, expect, test } from "bun:test";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "../document/build.ts";
import type { Props, VideoDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import type { PcmBuffer } from "./audio.ts";
import { integratedLoudness, momentaryMaxLoudness } from "./loudness.ts";
import { type SfxLevelInput, sfxLevels } from "./sfx-level.ts";

const RATE = 48_000;
const kinds = createDefaultKinds();
const sine = (hz: number, amp: number, seconds: number) =>
	Float32Array.from(
		{ length: Math.round(RATE * seconds) },
		(_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE),
	);
/** A stereo file: the same samples on both channels, so the mixer adds no mono spread. */
const stereo = (x: Float32Array): PcmBuffer => ({
	sample_rate: RATE,
	channels: [x, x],
});
const peakDb = (x: Float32Array) =>
	20 * Math.log10(x.reduce((m, v) => Math.max(m, Math.abs(v)), 0));

const BELOW = 9;
const CEILING = -4;

interface Sound {
	readonly id: string;
	readonly pcm: PcmBuffer;
	readonly volume?: number;
	readonly seconds: number;
	readonly extra?: Props;
	readonly keyframes?: boolean;
}

function build(narrationProps: Props, narrationPcm: PcmBuffer, sfx: Sound[]) {
	const asset = (id: string) =>
		createAsset(kinds, {
			id: `asset_${id}`,
			kind: "audio",
			source: { root: "project", path: `${id}.wav`, sha256: "0".repeat(64) },
			props: { duration_us: 10_000_000 },
		});
	const narration = createSegment(kinds, {
		id: "seg_voice",
		kind: "audio",
		asset_id: "asset_voice",
		at_us: 0,
		duration_us: 3_000_000,
		props: narrationProps,
	});
	const segments = sfx.map((s, i) => {
		const base = createSegment(kinds, {
			id: s.id,
			kind: "audio",
			asset_id: `asset_${s.id}`,
			at_us: 4_000_000 + i * 2_000_000,
			duration_us: Math.round(s.seconds * 1e6),
			props: { volume: s.volume ?? 1, ...s.extra },
		});
		return s.keyframes
			? {
					...base,
					keyframes: {
						volume: [
							{ at_us: 0, value: 1, interp: "linear" as const },
							{ at_us: 100_000, value: 0.5, interp: "linear" as const },
						],
					},
				}
			: base;
	});
	const doc: VideoDocument = {
		...createDocument({ name: "sfx" }),
		assets: [asset("voice"), ...sfx.map((s) => asset(s.id))],
		tracks: [
			createTrack({
				id: "trk_narration",
				type: "audio",
				segments: [narration],
			}),
			createTrack({ id: "trk_sfx", type: "audio", segments }),
		],
	};
	const files = new Map<string, PcmBuffer>([
		["asset_voice", narrationPcm],
		...sfx.map((s): [string, PcmBuffer] => [`asset_${s.id}`, s.pcm]),
	]);
	const input: SfxLevelInput = {
		below_voice_db: BELOW,
		peak_ceiling_dbfs: CEILING,
		sfx_segment_ids: sfx.map((s) => s.id),
		narration_segment_ids: ["seg_voice"],
	};
	return { doc, pcm: (id: string) => files.get(id), input };
}

// a 3 s voice at -20 dBFS: a 1 kHz stereo sine, about -17 LUFS
const voice = stereo(sine(1000, 0.1, 3));
const VOICE_LUFS = integratedLoudness(voice.channels, RATE) as number;
// a voice at -3 dBFS, about -6 LUFS: effects 9 dB under it are loud
const loudVoice = stereo(sine(1000, 0.7, 3));

describe("sfxLevels", () => {
	test("a long sound is leveled by its loudest 400 ms, `below_voice_db` under the voice", () => {
		// 1 s of 1 kHz at -30 dBFS: loud enough to measure, far under the ceiling at any gain the rule asks for
		const sound = stereo(sine(1000, 10 ** (-30 / 20), 1));
		const { doc, pcm, input } = build({}, voice, [
			{ id: "seg_long", pcm: sound, seconds: 1 },
		]);
		const report = sfxLevels(doc, pcm, input);
		expect(report.voice_reference_lufs).toBeCloseTo(VOICE_LUFS, 6);
		const [level] = report.levels;
		expect(report.levels).toHaveLength(1);
		// the loudest window of the sound alone, read the way the function reads it
		const alone = momentaryMaxLoudness(
			sound.channels.map((c) => {
				const padded = new Float32Array(c.length + RATE * 0.4);
				padded.set(c);
				return padded;
			}),
			RATE,
		) as number;
		expect(level?.momentary_max_lufs).toBeCloseTo(alone, 3);
		expect(level?.loudness_gain_db).toBeCloseTo(
			VOICE_LUFS - BELOW - (level?.momentary_max_lufs as number),
			9,
		);
		// the rule asks for a gain the ceiling does not touch: peak -30 + 20.x dB is under -4
		expect(level?.clamped_by_ceiling).toBe(false);
		expect(level?.gain_db).toBeCloseTo(level?.loudness_gain_db as number, 9);
		expect(level?.volume).toBeCloseTo(
			10 ** ((level?.gain_db as number) / 20),
			3,
		);
		// the written volume puts the loudest window where the rule says
		const heard =
			(level?.momentary_max_lufs as number) +
			20 * Math.log10(level?.volume as number);
		expect(heard).toBeCloseTo(VOICE_LUFS - BELOW, 2);
	});

	test("a short loud click is held by the ceiling, not by its loudness", () => {
		// 50 ms of 1 kHz at -2 dBFS: in a 400 ms window it reads about 9 dB under its own level, so the loudness rule
		// asks to raise it, and the ceiling stops it at -4 dBFS
		const click = stereo(sine(1000, 10 ** (-2 / 20), 0.05));
		const { doc, pcm, input } = build({}, loudVoice, [
			{ id: "seg_click", pcm: click, seconds: 0.05 },
		]);
		const [level] = sfxLevels(doc, pcm, input).levels;
		expect(level?.peak_dbfs).toBeCloseTo(
			peakDb(click.channels[0] as Float32Array),
			1,
		);
		expect(level?.loudness_gain_db).toBeGreaterThan(
			CEILING - (level?.peak_dbfs as number),
		);
		expect(level?.clamped_by_ceiling).toBe(true);
		// the sample peak after the volume is the ceiling
		expect(
			(level?.peak_dbfs as number) + 20 * Math.log10(level?.volume as number),
		).toBeCloseTo(CEILING, 2);
		expect(level?.gain_db).toBeCloseTo(
			CEILING - (level?.peak_dbfs as number),
			9,
		);
	});

	test("the ceiling only limits: a quiet sound is raised by the loudness rule alone, never up to the ceiling", () => {
		// the rule's gain is smaller than the room under the ceiling: 0 dBFS-ish loud sound with the voice louder still
		const sound = stereo(sine(1000, 10 ** (-30 / 20), 1));
		const { doc, pcm, input } = build({}, loudVoice, [
			{ id: "seg_quiet", pcm: sound, seconds: 1 },
		]);
		const [level] = sfxLevels(doc, pcm, input).levels;
		expect(level?.clamped_by_ceiling).toBe(false);
		expect(level?.gain_db).toBeCloseTo(level?.loudness_gain_db as number, 9);
		// well under the ceiling after the gain
		expect(
			(level?.peak_dbfs as number) + (level?.gain_db as number),
		).toBeLessThan(CEILING - 1);
		// and a sound the voice leaves loud is turned down by the loudness rule, which the ceiling does not change
		const loud = stereo(sine(1000, 0.9, 1));
		const turned = build({}, voice, [
			{ id: "seg_loud", pcm: loud, seconds: 1 },
		]);
		const [down] = sfxLevels(turned.doc, turned.pcm, turned.input).levels;
		expect(down?.gain_db).toBeLessThan(0);
		expect(down?.gain_db).toBeCloseTo(down?.loudness_gain_db as number, 9);
	});

	test("the voice reference is the narration's target when it has one, else what it measures", () => {
		const sound = stereo(sine(1000, 10 ** (-30 / 20), 1));
		const sfx = [{ id: "seg_a", pcm: sound, seconds: 1 }];
		const measured = build({}, voice, sfx);
		const a = sfxLevels(measured.doc, measured.pcm, measured.input);
		expect(a.voice_reference_lufs).toBeCloseTo(VOICE_LUFS, 6);
		// a target of -16 (the narration is brought to it): the reference is -16, whatever the file measures
		const targeted = build({ loudness_target_lufs: -16 }, voice, sfx);
		const b = sfxLevels(targeted.doc, targeted.pcm, targeted.input);
		expect(b.voice_reference_lufs).toBe(-16);
		expect(b.levels[0]?.voice_reference_lufs).toBe(-16);
		// the gain moves with the reference one for one
		expect(
			(b.levels[0]?.loudness_gain_db as number) -
				(a.levels[0]?.loudness_gain_db as number),
		).toBeCloseTo(-16 - VOICE_LUFS, 6);
		// a measured loudness_source_lufs on the narration is what it is heard at when there is no target
		const sourced = build({ loudness_source_lufs: -23 }, voice, sfx);
		expect(
			sfxLevels(sourced.doc, sourced.pcm, sourced.input).voice_reference_lufs,
		).toBe(-23);
	});

	test("with no narration to read there is no reference and no level", () => {
		const sound = stereo(sine(1000, 0.1, 1));
		const built = build({}, voice, [{ id: "seg_a", pcm: sound, seconds: 1 }]);
		const report = sfxLevels(built.doc, built.pcm, {
			...built.input,
			narration_segment_ids: [],
		});
		expect(report.voice_reference_lufs).toBeUndefined();
		expect(report.levels).toEqual([]);
	});

	test("a segment with volume keyframes, and one that makes no sound, are skipped with their reason", () => {
		const sound = stereo(sine(1000, 0.05, 1));
		const { doc, pcm, input } = build({}, voice, [
			{ id: "seg_keys", pcm: sound, seconds: 1, keyframes: true },
			{ id: "seg_silent", pcm: stereo(new Float32Array(RATE)), seconds: 1 },
			{ id: "seg_ok", pcm: sound, seconds: 1 },
		]);
		const report = sfxLevels(doc, pcm, input);
		expect(report.levels.map((l) => l.segment_id)).toEqual(["seg_ok"]);
		expect(report.skipped).toEqual([
			{ segment_id: "seg_keys", reason: "volume_keyframes" },
			{ segment_id: "seg_silent", reason: "no_sound" },
		]);
	});

	test("the measurement is at volume 1 whatever the segment has now, and the fades are part of it", () => {
		const sound = stereo(sine(1000, 10 ** (-30 / 20), 1));
		const plain = build({}, voice, [
			{ id: "seg_s", pcm: sound, seconds: 1, volume: 1 },
		]);
		const turned = build({}, voice, [
			{ id: "seg_s", pcm: sound, seconds: 1, volume: 0.3 },
		]);
		const a = sfxLevels(plain.doc, plain.pcm, plain.input).levels[0];
		const b = sfxLevels(turned.doc, turned.pcm, turned.input).levels[0];
		// the same sound at another current volume lands on the same volume
		expect(b?.volume).toBe(a?.volume);
		expect(b?.current_volume).toBe(0.3);
		expect(b?.change_db).toBeCloseTo(
			20 * Math.log10((a?.volume as number) / 0.3),
			6,
		);
		// a fade-out over the whole second takes the loudest window down: the volume goes up to make it up
		const faded = build({}, voice, [
			{
				id: "seg_s",
				pcm: sound,
				seconds: 1,
				extra: { fade_out_us: 1_000_000 },
			},
		]);
		const f = sfxLevels(faded.doc, faded.pcm, faded.input).levels[0];
		expect(f?.momentary_max_lufs).toBeLessThan(a?.momentary_max_lufs as number);
		expect(f?.volume).toBeGreaterThan(a?.volume as number);
	});

	test("a volume above the audio kind's maximum is cut to it and says so", () => {
		const quiet = stereo(sine(1000, 10 ** (-70 / 20), 1));
		const { doc, pcm, input } = build({}, voice, [
			{ id: "seg_q", pcm: quiet, seconds: 1 },
		]);
		const [level] = sfxLevels(doc, pcm, { ...input, max_volume: 6 }).levels;
		expect(level?.volume).toBe(6);
		expect(level?.capped_by_max_volume).toBe(true);
	});
});
