// Audio plan and the one mix point (#390). The planner turns the document into per-block voice lists (gain
// ramps already computed from volume, keyframed volume and fades); `AudioMixer` sums them and runs the
// true-peak limiter. Preview (an audio worklet pulling blocks) and export (`renderMix`) both go through
// `AudioMixer`, so they hear the same mix and the same limiter.
import {
	type Asset,
	byStart,
	endOf,
	type Segment,
	type SourceRange,
	type Track,
} from "../document/index.ts";
import { canonicalJson } from "../kernel/index.ts";
import { evaluateKeyframes } from "./keyframes.ts";
import type { AudioBlockPlan, AudioVoice } from "./plan.ts";
import type { SegmentMap } from "./segment-map.ts";
import {
	averageSpeed,
	compoundSourceParts,
	hasSpeedCurve,
	sourceTimeExact,
} from "./speed.ts";
import { sampleAtOrAfterUs, sampleTimeUs } from "./time.ts";

/**
 * 음량 맞춤: linear gain that brings the measured loudness to the target (both LUFS); 1 when either is missing.
 * CapCut keeps the measured value (`loudnesses.loudness_param.avg_loudness`) and the target (default -23).
 */
export function loudnessGain(s: Segment): number {
	const target = s.props.loudness_target_lufs;
	const source = s.props.loudness_source_lufs;
	if (typeof target !== "number" || typeof source !== "number") return 1;
	return 10 ** ((target - source) / 20);
}

function fadeGain(progress: number, curved: boolean): number {
	const p = Math.max(0, progress);
	return curved ? Math.sin((Math.PI / 2) * p) : p;
}

/** Lengths of the fade in and the fade out (µs). */
const fadesOf = (s: Segment): [number, number] => [
	Number(s.props.fade_in_us ?? 0),
	Number(s.props.fade_out_us ?? 0),
];

/** Gain of a sounding segment at local time t (µs): volume (keyframed or stored) x fade in x fade out x 음량 맞춤. */
export function segmentGain(s: Segment, t: number): number {
	const column = s.keyframes?.volume;
	const volume =
		column && column.length > 0
			? evaluateKeyframes(column, t)
			: Number(s.props.volume ?? 1);
	const [fadeIn, fadeOut] = fadesOf(s);
	const curved = s.props.fade_curve === "sine";
	let g = Math.max(0, volume) * loudnessGain(s);
	if (fadeIn > 0 && t < fadeIn) g *= fadeGain(t / fadeIn, curved);
	const left = s.duration_us - t;
	if (fadeOut > 0 && left < fadeOut) g *= fadeGain(left / fadeOut, curved);
	return g;
}

/** Whether a segment on this asset sounds: audio assets, and video files with audio. */
export function sounds(m: Asset | undefined): boolean {
	if (!m) return false;
	if (m.kind === "audio") return true;
	return m.kind === "video" && m.props.has_audio !== false;
}

const FADE_CURVE_STEPS = 32;

/**
 * Interior times of a sine fade for the mixer's linear interpolation, also used by trimmed compounds.
 * 32 equal pieces keep the maximum amplitude error of one sine fade below 0.00031.
 */
export function fadeCurveBends(s: Segment): number[] {
	if (s.props.fade_curve !== "sine") return [];
	const [fadeIn, fadeOut] = fadesOf(s);
	if (fadeIn <= 0 && fadeOut <= 0) return [];
	const out: number[] = [];
	for (let i = 1; i < FADE_CURVE_STEPS; i++) {
		if (fadeIn > 0) out.push((fadeIn * i) / FADE_CURVE_STEPS);
		if (fadeOut > 0) out.push(s.duration_us - (fadeOut * i) / FADE_CURVE_STEPS);
	}
	return out;
}

/** Times inside a segment where the gain curve bends (fade ends, volume keyframes). */
function bends(s: Segment): number[] {
	const out: number[] = [];
	const [fadeIn, fadeOut] = fadesOf(s);
	if (fadeIn > 0) out.push(fadeIn);
	if (fadeOut > 0) out.push(s.duration_us - fadeOut);
	for (const k of s.keyframes?.volume ?? []) out.push(k.at_us);
	return out;
}

interface AudioWindow {
	start: number;
	end: number;
	source: SourceRange;
}

const trackWindows = new WeakMap<readonly Track[], Map<Segment, AudioWindow>>();

/** Match the same clock on the same timeline, including its shape and its exact original placement.
 * Unit-rate slices that need no stored clock still share their constant source-minus-timeline offset. */
function clockKey(s: Segment): unknown {
	const c = s.source_clock;
	if (c) {
		const { offset_us, ...origin } = c;
		return [
			s.asset_id,
			(BigInt(s.at_us) - BigInt(offset_us)).toString(),
			origin,
		];
	}
	if (
		s.source &&
		!hasSpeedCurve(s) &&
		s.source.out_us - s.source.in_us === s.duration_us
	)
		return [s.asset_id, s.source.in_us - s.at_us];
	return s.id;
}

function ownWindow(s: Segment): AudioWindow {
	return {
		start: s.at_us,
		end: endOf(s),
		source: s.source as SourceRange,
	};
}

function audioWindow(map: SegmentMap, s: Segment): AudioWindow {
	if (!s.source_clock && !compoundSourceParts(s)) return ownWindow(s);
	const tracks = map.document.tracks;
	let cached = trackWindows.get(tracks);
	if (!cached) {
		cached = new Map();
		const runs = new Map<string, Segment[]>();
		for (const track of tracks) {
			if (track.muted) continue;
			for (const segment of track.segments) {
				if (!segment.source || segment.disabled || !hasSpeedCurve(segment))
					continue;
				const parts = compoundSourceParts(segment);
				if (!parts && !segment.source_clock) continue;
				const outerTrack = parts?.[0]
					? map.placed(parts[0].id)?.track.id
					: track.id;
				const key = canonicalJson([
					outerTrack,
					(parts ?? [segment]).map(clockKey),
					segment.props.keep_pitch !== false,
				]);
				const group = runs.get(key);
				if (group) group.push(segment);
				else runs.set(key, [segment]);
			}
		}
		for (const group of runs.values()) {
			let run: AudioWindow | undefined;
			for (const segment of group.sort(byStart)) {
				const next = ownWindow(segment);
				if (
					run &&
					run.end === next.start &&
					run.source.out_us === next.source.in_us
				) {
					run.end = next.end;
					run.source = { in_us: run.source.in_us, out_us: next.source.out_us };
				} else run = next;
				cached.set(segment, run);
			}
		}
		trackWindows.set(tracks, cached);
	}
	return cached.get(s) ?? ownWindow(s);
}

/** Output samples per constant-speed piece of a speed curve (about 5 ms at 48 kHz). */
const CURVE_PIECE = 128;

/** Metadata only: audible sample ranges relative to the requested block, never mix-ready voices. */
export interface AudioActivity {
	readonly segment_id: string;
	readonly from: number;
	readonly to: number;
}

/** A time range in which a target sound should be lowered, with linear attack and release. */
export interface AudioDuckingWindow {
	readonly start_us: number;
	readonly end_us: number;
	readonly duck_db: number;
	readonly attack_us: number;
	readonly release_us: number;
}

/** A derived mix policy. The document remains unchanged and preview/export can share the same policy. */
export interface AudioDucking {
	readonly reference_segment_ids?: readonly string[];
	readonly target_segment_ids: readonly string[];
	readonly bgm_below_voice_db?: number;
	readonly windows: readonly AudioDuckingWindow[];
}

function duckGainAt(
	ducking: AudioDucking | undefined,
	segmentId: string,
	timeUs: number,
): number {
	if (!ducking?.target_segment_ids.includes(segmentId)) return 1;
	let gain = 1;
	for (const w of ducking.windows) {
		const attack = Math.max(0, w.attack_us);
		const release = Math.max(0, w.release_us);
		const from = w.start_us - attack;
		const to = w.end_us + release;
		if (timeUs < from || timeUs > to) continue;
		let progress = 1;
		if (timeUs < w.start_us)
			progress = attack > 0 ? (timeUs - from) / attack : 1;
		else if (timeUs > w.end_us)
			progress = release > 0 ? (to - timeUs) / release : 1;
		progress = Math.max(0, Math.min(1, progress));
		gain = Math.min(gain, 10 ** ((w.duck_db * progress) / 20));
	}
	return gain;
}

function duckingBends(
	ducking: AudioDucking | undefined,
	segmentId: string,
	segmentStartUs: number,
	from: number,
	to: number,
	rate: number,
): number[] {
	if (!ducking?.target_segment_ids.includes(segmentId)) return [];
	const out: number[] = [];
	for (const w of ducking.windows) {
		for (const t of [
			w.start_us - Math.max(0, w.attack_us),
			w.start_us,
			w.end_us,
			w.end_us + Math.max(0, w.release_us),
		]) {
			const k = sampleAtOrAfterUs(t, rate);
			if (k > from && k < to) out.push(sampleTimeUs(k, rate) - segmentStartUs);
		}
	}
	return out;
}

/** Voices of the block [start, start + length) at `rate` Hz. Gains are exact at fade ends and keyframes. */
export function planAudioBlock(
	map: SegmentMap,
	assets: ReadonlyMap<string, Asset>,
	start: number,
	length: number,
	rate: number,
	ducking?: AudioDucking,
): AudioBlockPlan {
	const { voices } = planAudio(
		map,
		assets,
		start,
		length,
		rate,
		false,
		ducking,
	);
	return { sample_rate: rate, start, length, voices };
}

/** Audibility metadata splits only at gain bends; speed tessellation belongs exclusively to mixing. */
export function planAudioActivity(
	map: SegmentMap,
	assets: ReadonlyMap<string, Asset>,
	start: number,
	length: number,
	rate: number,
): AudioActivity[] {
	return planAudio(map, assets, start, length, rate, true).activity;
}

function planAudio(
	map: SegmentMap,
	assets: ReadonlyMap<string, Asset>,
	start: number,
	length: number,
	rate: number,
	activityOnly: boolean,
	ducking?: AudioDucking,
): { voices: AudioVoice[]; activity: AudioActivity[] } {
	const end = start + length;
	const t0 = Math.floor(sampleTimeUs(start, rate));
	const t1 = Math.ceil(sampleTimeUs(end, rate));
	const ids = new Set<string>();
	for (const iv of map.range(t0, t1 + 1)) {
		for (const id of iv.audio) ids.add(id);
		for (const id of iv.visual) ids.add(id);
	}
	const voices: AudioVoice[] = [];
	const activity: AudioActivity[] = [];
	for (const id of ids) {
		const p = map.placed(id);
		if (!p) continue;
		const track = map.track(p.track.id) ?? p.track;
		if (track.muted) continue;
		const s = p.segment;
		// 조각 끄기 (glossary): the segment stays on its track and is not heard
		if (s.disabled) continue;
		const m = assets.get(s.asset_id);
		if (!m || !sounds(m)) continue;
		const from = Math.max(start, sampleAtOrAfterUs(s.at_us, rate));
		const to = Math.min(end, sampleAtOrAfterUs(endOf(s), rate));
		if (to <= from) continue;
		const speed = averageSpeed(s);
		const curve = s.source !== undefined && hasSpeedCurve(s);
		const keepPitch = s.props.keep_pitch !== false;
		const window = curve && !activityOnly ? audioWindow(map, s) : undefined;
		const pan = typeof s.props.pan === "number" ? s.props.pan : 0;
		// Split at bends so each piece's gain is a straight line. A piece's end gain is the value just before its
		// end (the left limit), so a hold keyframe stays flat up to the step.
		const cutTime = new Map<number, number>([
			[to, sampleTimeUs(to, rate) - s.at_us],
		]);
		for (const b of bends(s)) {
			const k = sampleAtOrAfterUs(s.at_us + b, rate);
			if (k > from && k < to) cutTime.set(k, b);
		}
		if (!activityOnly)
			for (const b of [
				...fadeCurveBends(s),
				...duckingBends(ducking, s.id, s.at_us, from, to, rate),
			]) {
				const k = sampleAtOrAfterUs(s.at_us + b, rate);
				// These are interior samples of a continuous curve. Keep any actual bend already at this sample.
				if (k > from && k < to && !cutTime.has(k))
					cutTime.set(k, sampleTimeUs(k, rate) - s.at_us);
			}
		// A speed curve plays as short pieces of constant speed (the grid is absolute, so blocks agree).
		if (curve && !activityOnly)
			for (
				let k = (Math.floor(from / CURVE_PIECE) + 1) * CURVE_PIECE;
				k < to;
				k += CURVE_PIECE
			)
				if (!cutTime.has(k)) cutTime.set(k, sampleTimeUs(k, rate) - s.at_us);
		const points = [from, ...[...cutTime.keys()].sort((a, b) => a - b)];
		for (let i = 0; i + 1 < points.length; i++) {
			const a = points[i] as number;
			const b = points[i + 1] as number;
			const la = sampleTimeUs(a, rate) - s.at_us;
			const ga =
				segmentGain(s, la) * duckGainAt(ducking, s.id, sampleTimeUs(a, rate));
			const gb =
				segmentGain(s, (cutTime.get(b) as number) - 1e-3) *
				duckGainAt(ducking, s.id, sampleTimeUs(b, rate) - 1e-3);
			if (ga === 0 && gb === 0) continue;
			if (activityOnly) {
				activity.push({ segment_id: s.id, from: a - start, to: b - start });
				continue;
			}
			let source_us: number;
			let pieceSpeed = speed;
			if (window) {
				// Bound the absolute cell at actual edit edges. An intact split keeps the original
				// window, while a trim or removal cannot extrapolate into discarded source audio.
				const cell = Math.floor(a / CURVE_PIECE) * CURVE_PIECE;
				const cellStart = sampleTimeUs(cell, rate);
				const cellEnd = sampleTimeUs(cell + CURVE_PIECE, rate);
				const begin = Math.max(cellStart, window.start);
				const finish = Math.min(cellEnd, window.end);
				const first = sourceTimeExact(s, begin - s.at_us);
				const last = sourceTimeExact(s, finish - s.at_us);
				const lo = begin === cellStart ? cell : (begin * rate) / 1e6;
				const hi =
					finish === cellEnd ? cell + CURVE_PIECE : (finish * rate) / 1e6;
				pieceSpeed = (last - first) / sampleTimeUs(hi - lo, rate);
				source_us = first + ((a - lo) / (hi - lo)) * (last - first);
			} else {
				source_us = sourceTimeExact(s, la);
			}
			voices.push({
				segment_id: s.id,
				source: m.id,
				from: a - start,
				to: b - start,
				source_us,
				...(window ? { source_window: window.source } : {}),
				speed: pieceSpeed,
				gain_from: ga,
				gain_to: gb,
				...(pan !== 0 ? { pan } : {}),
				...(keepPitch && (curve || Math.abs(speed - 1) > 1e-9)
					? { keep_pitch: true }
					: {}),
			});
		}
	}
	return { voices, activity };
}

/** Decoded PCM of an asset: planar float channels at `sample_rate`. */
export interface PcmBuffer {
	readonly sample_rate: number;
	readonly channels: readonly Float32Array[];
}

export type PcmLookup = (source: string) => PcmBuffer | undefined;

/** Silence: `channels` planar channels of `length` samples. */
const silence = (channels: number, length: number): Float32Array[] =>
	Array.from({ length: channels }, () => new Float32Array(length));

/** Anything that plans audio blocks (the Planner). */
export interface AudioPlanSource {
	audioBlock(start: number, length: number, rate: number): AudioBlockPlan;
}

// --- True peak -------------------------------------------------------------------------------------------------

/** 4x oversampling interpolator: 12-tap Hann-windowed sinc per phase (phases 1/4, 2/4, 3/4 between samples). */
const TAPS = 12;
const HALF = TAPS / 2;
const PHASES: Float64Array[] = [1, 2, 3].map((p) => {
	const f = p / 4;
	const h = new Float64Array(TAPS);
	let sum = 0;
	for (let j = 0; j < TAPS; j++) {
		const u = f - (j - (HALF - 1));
		const sinc = u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u);
		const w = 0.5 * (1 + Math.cos((Math.PI * u) / (HALF + 0.5)));
		h[j] = sinc * w;
		sum += h[j] as number;
	}
	for (let j = 0; j < TAPS; j++) h[j] = (h[j] as number) / sum;
	return h;
});
/** Samples of look-ahead the interpolator needs after sample k (to place points between k and k + 1). */
export const TRUE_PEAK_DELAY = HALF;

/**
 * Peak of x around sample k: |x[k]| and the three interpolated points between x[k] and x[k+1].
 * `get(i)` returns sample i (0 outside the signal).
 */
function peakAround(get: (i: number) => number, k: number): number {
	let peak = Math.abs(get(k));
	for (const h of PHASES) {
		let v = 0;
		for (let j = 0; j < TAPS; j++)
			v += (h[j] as number) * get(k + j - (HALF - 1));
		const a = Math.abs(v);
		if (a > peak) peak = a;
	}
	return peak;
}

/** True peak of planar channels, dBTP (dBFS scale, 4x oversampled). -Infinity for silence. */
export function truePeakDb(channels: readonly Float32Array[]): number {
	let peak = 0;
	for (const ch of channels) {
		const get = (i: number) =>
			i >= 0 && i < ch.length ? (ch[i] as number) : 0;
		for (let k = -1; k < ch.length; k++)
			peak = Math.max(peak, peakAround(get, k));
	}
	return 20 * Math.log10(peak);
}

/**
 * Headroom under the ceiling. The planner's meter reads a pure sine within 0.1 dB of its true peak, but the
 * AC-3 probe (ffmpeg ebur128 peak=true, scripts/proof/lib/true-peak.ts) reads high-frequency content up to
 * 0.6 dB above it (measured 2026-11-08: a -1.3 dBTP sine reads -0.7 at 11,987 Hz, -1.0 at 6, 15 and 18 kHz,
 * -1.3 at 1 and 9 kHz). 0.8 dB keeps that probe at or below the ceiling.
 */
export const LIMITER_MARGIN_DB = 0.8;

/** The true-peak ceiling of the mix limiter (#390). The one value: Proof checks read it too. */
export const DEFAULT_CEILING_DBTP = -1;

export interface LimiterOptions {
	/** Ceiling, dBTP. Default `DEFAULT_CEILING_DBTP`. */
	ceiling_dbtp?: number;
	/** Headroom under the ceiling, dB (default LIMITER_MARGIN_DB). */
	margin_db?: number;
	/** Gain ramp length in samples (attack and look-ahead). */
	window?: number;
	/** Release time constant, ms. */
	release_ms?: number;
}

/**
 * Look-ahead true-peak limiter, gain linked across channels. Per input sample k it needs the gain
 * g[k] = min(1, T / truePeak around k). The applied gain is a sliding minimum over `window` samples, limited in
 * how fast it may rise (release), then averaged over `window` samples: every averaged value is <= the needed
 * gain of the sample it is applied to, so no output sample (or point between samples, up to the meter error the
 * margin covers) exceeds the ceiling. Output is delayed by `delay` samples.
 */
export class TruePeakLimiter {
	readonly delay: number;
	private readonly target: number;
	private readonly window: number;
	private readonly release: number;
	private readonly channels: number;
	/** Input history (ring, per channel). */
	private readonly hist: Float64Array[];
	private readonly histLen: number;
	private n = 0;
	/** Needed gains (ring) and the sliding-minimum deque over them. */
	private readonly need: Float64Array;
	private readonly dq: Float64Array;
	private dqHead = 0;
	private dqTail = 0;
	private rel = 1;
	private readonly box: Float64Array;
	private boxSum: number;

	constructor(channels: number, rate: number, o: LimiterOptions = {}) {
		this.channels = channels;
		const ceiling = o.ceiling_dbtp ?? DEFAULT_CEILING_DBTP;
		const margin = o.margin_db ?? LIMITER_MARGIN_DB;
		this.target = 10 ** ((ceiling - margin) / 20);
		this.window = o.window ?? 64;
		this.release = 1 - Math.exp(-1000 / ((o.release_ms ?? 80) * rate));
		this.delay = TRUE_PEAK_DELAY + this.window - 1;
		this.histLen = 1 << Math.ceil(Math.log2(this.delay + TAPS + 2));
		this.hist = Array.from(
			{ length: channels },
			() => new Float64Array(this.histLen),
		);
		this.need = new Float64Array(this.window * 2);
		this.dq = new Float64Array(this.window * 2 + 2);
		this.box = new Float64Array(this.window).fill(1);
		this.boxSum = this.window;
	}

	/** Push input frames; writes the same number of delayed, limited frames into `out` from `offset`. */
	process(
		input: readonly Float32Array[],
		out: Float32Array[],
		offset: number,
		length: number,
	): void {
		const mask = this.histLen - 1;
		const W = this.window;
		for (let i = 0; i < length; i++) {
			const n = this.n;
			for (let c = 0; c < this.channels; c++)
				(this.hist[c] as Float64Array)[n & mask] =
					(input[c] as Float32Array)[offset + i] ?? 0;
			// The points between k and k+1 are known once x[k + HALF] arrived.
			const k = n - TRUE_PEAK_DELAY;
			let peak = 0;
			for (let c = 0; c < this.channels; c++) {
				const h = this.hist[c] as Float64Array;
				const get = (j: number) =>
					j < 0 || j > n || n - j > mask ? 0 : (h[j & mask] as number);
				const p = peakAround(get, k);
				if (p > peak) peak = p;
			}
			const g = peak > this.target ? this.target / peak : 1;
			// Sliding minimum over the last W needed gains: a monotonic deque of sample counts n (ring-indexed).
			const ring = this.need.length;
			this.need[n % ring] = g;
			const dql = this.dq.length;
			while (
				this.dqTail > this.dqHead &&
				(this.need[
					(this.dq[(this.dqTail - 1) % dql] as number) % ring
				] as number) >= g
			)
				this.dqTail--;
			this.dq[this.dqTail % dql] = n;
			this.dqTail++;
			while ((this.dq[this.dqHead % dql] as number) <= n - W) this.dqHead++;
			const min = this.need[
				(this.dq[this.dqHead % dql] as number) % ring
			] as number;
			// Release: the gain may rise only slowly; it may fall at once (the box below smooths the fall).
			this.rel = Math.min(min, this.rel + (1 - this.rel) * this.release);
			const b = n % W;
			this.boxSum += this.rel - (this.box[b] as number);
			this.box[b] = this.rel;
			const gain = Math.min(1, this.boxSum / W);
			// Output the input sample `delay` frames back.
			const m = n - this.delay;
			for (let c = 0; c < this.channels; c++) {
				const x =
					m < 0 ? 0 : ((this.hist[c] as Float64Array)[m & mask] as number);
				(out[c] as Float32Array)[offset + i] = x * gain;
			}
			this.n++;
		}
	}
}

export interface MixOptions extends LimiterOptions {
	sample_rate?: number;
	/** Output channels (1 or 2). */
	channels?: number;
	/** Samples per planned block. */
	block?: number;
}

/** Linear read of a channel at a fractional sample position (0 outside the signal). */
function readAt(
	ch: Float32Array,
	at: number,
	first = 0,
	end = ch.length,
): number {
	let pos = at;
	const r = Math.round(pos);
	if (Math.abs(pos - r) < 1e-6) pos = r;
	const i0 = Math.floor(pos);
	if (i0 < 0 || i0 >= ch.length || i0 >= end || i0 + 1 < first) return 0;
	const f = pos - i0;
	const a = i0 >= first ? (ch[i0] as number) : 0;
	if (f === 0) return a;
	const b = i0 + 1 < end ? (ch[i0 + 1] ?? 0) : 0;
	return a + (b - a) * f;
}

/**
 * 음높이 유지 (docs/glossary.md): grains of GRAIN samples every HOP samples, each read at the natural rate around
 * the source moment its centre maps to, Hann-windowed so overlapping grains sum to 1. The grain grid is on the
 * timeline (absolute output samples), so it needs no state between blocks and preview seeks; at speed 1 every grain
 * reads the same positions as the plain path.
 */
const HOP = 1024;
const GRAIN = 2 * HOP;
const HANN = Float64Array.from(
	{ length: GRAIN },
	(_, j) => 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / GRAIN),
);

/** Balance law: the centre is unchanged and moving away from it turns the far channel down linearly to silence. */
export function balanceGain(
	pan: number,
	channel: number,
	count: number,
): number {
	if (count !== 2 || pan === 0) return 1;
	const p = Math.max(-1, Math.min(1, pan));
	return channel === 0 ? Math.min(1, 1 - p) : Math.min(1, 1 + p);
}

/**
 * Adds one voice into planar `out` (block-relative; `start` is the block's first timeline sample). Linear
 * resampling when speed or rate differ; a voice that keeps its pitch is read in grains instead.
 */
function addVoice(
	v: AudioVoice,
	pcm: PcmBuffer,
	rate: number,
	out: Float32Array[],
	start: number,
): void {
	const natural = pcm.sample_rate / rate;
	const step = v.speed * natural;
	const pos0 = (v.source_us * pcm.sample_rate) / 1_000_000;
	const span = v.to - v.from;
	const n0 = start + v.from;
	const src = pcm.channels;
	const firstSample = v.source_window
		? Math.ceil((v.source_window.in_us * pcm.sample_rate) / 1e6)
		: 0;
	const endSample = v.source_window
		? Math.ceil((v.source_window.out_us * pcm.sample_rate) / 1e6)
		: Infinity;
	for (let c = 0; c < out.length; c++) {
		const ch = (src[c] ?? src[0]) as Float32Array | undefined;
		if (!ch) continue;
		const o = out[c] as Float32Array;
		const side = balanceGain(v.pan ?? 0, c, out.length);
		if (side === 0) continue;
		for (let i = 0; i < span; i++) {
			let x: number;
			if (v.keep_pitch) {
				const n = n0 + i;
				const k1 = Math.floor(n / HOP);
				x = 0;
				for (let k = k1 - 1; k <= k1; k++) {
					const centre = k * HOP + HOP;
					const at = pos0 + (centre - n0) * step + (n - centre) * natural;
					x +=
						(HANN[n - k * HOP] as number) *
						readAt(ch, at, firstSample, endSample);
				}
			} else x = readAt(ch, pos0 + i * step, firstSample, endSample);
			const g = v.gain_from + ((v.gain_to - v.gain_from) * i) / span;
			o[v.from + i] = (o[v.from + i] as number) + x * g * side;
		}
	}
}

/** Sums one planned block (no limiter). */
export function mixBlock(
	plan: AudioBlockPlan,
	pcm: PcmLookup,
	channels: number,
): Float32Array[] {
	const out = silence(channels, plan.length);
	for (const v of plan.voices) {
		const buf = pcm(v.source);
		if (buf) addVoice(v, buf, plan.sample_rate, out, plan.start);
	}
	return out;
}

/**
 * The one mix point: pulls planned blocks, sums the voices and runs the true-peak limiter. Output sample n is
 * timeline sample n (the limiter's delay is compensated by mixing ahead).
 */
export class AudioMixer {
	readonly sample_rate: number;
	readonly channels: number;
	private readonly block: number;
	private limiter!: TruePeakLimiter;
	/** Next input sample to mix. */
	private inPos = 0;
	/** Unconsumed tail of one planned block; consumed samples are never recopied as the queue grows. */
	private pending: Float32Array[] | undefined;
	private pendingOffset = 0;
	/** The former queue appended one configured block even when a plan returned fewer samples. */
	private pendingLength = 0;

	constructor(
		private readonly plans: AudioPlanSource,
		private readonly pcm: PcmLookup,
		private readonly options: MixOptions = {},
	) {
		this.sample_rate = options.sample_rate ?? 48_000;
		this.channels = options.channels ?? 2;
		this.block = options.block ?? 512;
		this.seek(0);
	}

	/** Restart at timeline sample `s` (preview seek). The limiter starts fresh. */
	seek(s: number): void {
		this.limiter = new TruePeakLimiter(
			this.channels,
			this.sample_rate,
			this.options,
		);
		this.inPos = s;
		this.pending = undefined;
		this.pendingOffset = 0;
		this.pendingLength = 0;
		// Prime: push `delay` samples so the next output is sample s.
		this.read(this.limiter.delay);
	}

	/** Mixed pre-limiter samples, planning blocks as needed and copying each sample once into the result. */
	private take(n: number): Float32Array[] {
		const out = silence(this.channels, n);
		let written = 0;
		while (written < n) {
			if (!this.pending || this.pendingOffset >= this.pendingLength) {
				const plan = this.plans.audioBlock(
					this.inPos,
					this.block,
					this.sample_rate,
				);
				this.pending = mixBlock(plan, this.pcm, this.channels);
				this.pendingOffset = 0;
				this.pendingLength = this.block;
				this.inPos += this.block;
			}
			const count = Math.min(
				this.pendingLength - this.pendingOffset,
				n - written,
			);
			for (let c = 0; c < this.channels; c++) {
				const source = this.pending?.[c] as Float32Array;
				const copied = Math.max(
					0,
					Math.min(count, source.length - this.pendingOffset),
				);
				if (copied > 0)
					(out[c] as Float32Array).set(
						source.subarray(this.pendingOffset, this.pendingOffset + copied),
						written,
					);
			}
			written += count;
			this.pendingOffset += count;
		}
		return out;
	}

	/** The next `length` limited output samples. */
	read(length: number): Float32Array[] {
		const input = this.take(length);
		const out = silence(this.channels, length);
		this.limiter.process(input, out, 0, length);
		return out;
	}
}

/** Export: the mixed, limited PCM of timeline samples [from, to). Same path as the preview's mixer. */
export function renderMix(
	plans: AudioPlanSource,
	pcm: PcmLookup,
	range: { from: number; to: number },
	options: MixOptions = {},
): Float32Array[] {
	const mixer = new AudioMixer(plans, pcm, options);
	mixer.seek(range.from);
	return mixer.read(range.to - range.from);
}

/** The plans of `plans` with only the voices `keep` accepts: the same plan, a part of it (a track, a 조각). */
export function onlyVoices(
	plans: AudioPlanSource,
	keep: (voice: AudioVoice) => boolean,
): AudioPlanSource {
	return {
		audioBlock(start, length, rate) {
			const plan = plans.audioBlock(start, length, rate);
			return { ...plan, voices: plan.voices.filter(keep) };
		},
	};
}

/**
 * The sum of the planned voices of timeline samples [from, to), in chunks of `chunk` samples (default 1 s), with no
 * limiter: what `AudioMixer` hands its limiter, so a reading of it shows the level the 조각 add up to (a peak over
 * 0 dBFS included) where `renderMix` shows the level after the limit. The blocks are planned and summed by the same
 * code as the preview and the export (`mixBlock` over `planAudioBlock`).
 */
export function* sumMix(
	plans: AudioPlanSource,
	pcm: PcmLookup,
	range: { from: number; to: number },
	options: MixOptions & { chunk?: number } = {},
): Generator<Float32Array[]> {
	const rate = options.sample_rate ?? 48_000;
	const channels = options.channels ?? 2;
	const block = options.block ?? 512;
	const chunk = options.chunk ?? rate;
	for (let at = range.from; at < range.to; at += chunk) {
		const length = Math.min(chunk, range.to - at);
		const out = silence(channels, length);
		for (let done = 0; done < length; done += block) {
			const n = Math.min(block, length - done);
			const mixed = mixBlock(
				plans.audioBlock(at + done, block, rate),
				pcm,
				channels,
			);
			for (let c = 0; c < channels; c++)
				(out[c] as Float32Array).set(
					(mixed[c] as Float32Array).subarray(0, n),
					done,
				);
		}
		yield out;
	}
}
