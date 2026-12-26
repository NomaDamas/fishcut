// Integrated loudness (ITU-R BS.1770-4, gated as in EBU R128) of decoded PCM, and 음량 맞춤: a segment with a
// loudness target but no measured loudness gets the measurement of the source range it plays before the mix is planned.
import {
	type Asset,
	findSegment,
	mapSegments,
	type Segment,
	type VideoDocument,
} from "../document/index.ts";
import type { AudioDucking, PcmBuffer } from "./audio.ts";
import { Planner, type PlannerOptions } from "./planner.ts";

type Biquad = readonly [number, number, number, number, number];

/** K-weighting: a high shelf (+4 dB above 1.7 kHz) then a 38 Hz high-pass, for any sample rate. */
function kWeighting(rate: number): readonly [Biquad, Biquad] {
	const Vh = 10 ** (3.999843853973347 / 20);
	const Vb = Vh ** 0.4996667741545416;
	const k0 = Math.tan((Math.PI * 1681.9744509555319) / rate);
	const q0 = 0.7071752369554196;
	const d0 = 1 + k0 / q0 + k0 * k0;
	const shelf: Biquad = [
		(Vh + (Vb * k0) / q0 + k0 * k0) / d0,
		(2 * (k0 * k0 - Vh)) / d0,
		(Vh - (Vb * k0) / q0 + k0 * k0) / d0,
		(2 * (k0 * k0 - 1)) / d0,
		(1 - k0 / q0 + k0 * k0) / d0,
	];
	const K = Math.tan((Math.PI * 38.13547087602444) / rate);
	const Q = 0.5003270373238773;
	const d = 1 + K / Q + K * K;
	const high: Biquad = [
		1,
		-2,
		1,
		(2 * (K * K - 1)) / d,
		(1 - K / Q + K * K) / d,
	];
	return [shelf, high];
}

/** One biquad stage as a stateful per-sample step: no buffer of the signal is kept. */
function stage([b0, b1, b2, a1, a2]: Biquad): (v: number) => number {
	let x1 = 0;
	let x2 = 0;
	let y1 = 0;
	let y2 = 0;
	return (v) => {
		const o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
		x2 = x1;
		x1 = v;
		y2 = y1;
		y1 = o;
		return o;
	};
}

/**
 * Mean-square power of the 400 ms blocks that start every 100 ms (BS.1770-4 momentary windows) of the K-weighted
 * `channels` (the first two count, weight 1 each); empty when the signal is shorter than one block. The signal is
 * filtered and summed sample by sample, so the memory is the block powers (10 per second of signal), not a filtered
 * copy of the signal (a 10 minute stereo file took 900 MB, #1305).
 */
function blockPowers(
	channels: readonly Float32Array[],
	rate: number,
): number[] {
	const [shelf, high] = kWeighting(rate);
	const used = channels.slice(0, 2);
	const steps = used.map(() => {
		const a = stage(shelf);
		const b = stage(high);
		return (v: number) => b(a(v));
	});
	const block = Math.round(0.4 * rate);
	const hop = Math.round(0.1 * rate);
	const n = used[0]?.length ?? 0;
	const powers: number[] = [];
	// the blocks that are open now: a start and the energy summed so far
	const starts: number[] = [];
	const sums: number[] = [];
	for (let i = 0; i < n; i++) {
		if (i % hop === 0 && i + block <= n) {
			starts.push(i);
			sums.push(0);
		}
		let e = 0;
		for (let c = 0; c < used.length; c++) {
			const w = (steps[c] as (v: number) => number)(
				(used[c] as Float32Array)[i] as number,
			);
			e += w * w;
		}
		for (let k = 0; k < sums.length; k++) sums[k] = (sums[k] as number) + e;
		if (starts.length > 0 && i + 1 === (starts[0] as number) + block) {
			powers.push((sums[0] as number) / block);
			starts.shift();
			sums.shift();
		}
	}
	return powers;
}

const blockLufs = (z: number) => -0.691 + 10 * Math.log10(z);

/**
 * Integrated loudness in LUFS of `channels` (the first two count, weight 1 each), or undefined when the signal is
 * shorter than one 400 ms block or entirely below the absolute gate (-70 LUFS).
 */
export function integratedLoudness(
	channels: readonly Float32Array[],
	rate: number,
): number | undefined {
	const lufs = blockLufs;
	const loud = blockPowers(channels, rate).filter(
		(z) => z > 0 && lufs(z) > -70,
	);
	if (loud.length === 0) return undefined;
	const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
	const relative = lufs(mean(loud)) - 10;
	const kept = loud.filter((z) => lufs(z) > relative);
	return kept.length === 0 ? undefined : lufs(mean(kept));
}

/**
 * The loudest 400 ms block (momentary loudness, LUFS, no gating) of `channels`, the blocks starting every 100 ms from
 * the first sample; undefined when the signal is shorter than one block or silent. Pad a short sound with zeros to a
 * whole block first, as `sfxLevels` does.
 */
export function momentaryMaxLoudness(
	channels: readonly Float32Array[],
	rate: number,
): number | undefined {
	const loudest = blockPowers(channels, rate).reduce(
		(a, b) => Math.max(a, b),
		0,
	);
	return loudest > 0 ? blockLufs(loudest) : undefined;
}

/** What was measured, by the decoded buffer and the range: playing again does not measure again (#1305). */
const measured = new WeakMap<PcmBuffer, Map<string, number | undefined>>();

/** Loudness of the source range a segment plays (its own speed is ignored: the level is the same). */
function measureSegment(s: Segment, pcm: PcmBuffer): number | undefined {
	const key = `${s.source?.in_us ?? 0}:${s.source?.out_us ?? s.duration_us}`;
	let known = measured.get(pcm);
	if (!known) {
		known = new Map();
		measured.set(pcm, known);
	}
	if (known.has(key)) return known.get(key);
	const lufs = measureRange(s, pcm);
	known.set(key, lufs);
	return lufs;
}

function measureRange(s: Segment, pcm: PcmBuffer): number | undefined {
	const from = Math.max(
		0,
		Math.floor(((s.source?.in_us ?? 0) * pcm.sample_rate) / 1_000_000),
	);
	const to = Math.min(
		pcm.channels[0]?.length ?? 0,
		Math.ceil(
			((s.source?.out_us ?? s.duration_us) * pcm.sample_rate) / 1_000_000,
		),
	);
	if (to <= from) return undefined;
	return integratedLoudness(
		pcm.channels.map((c) => c.subarray(from, to)),
		pcm.sample_rate,
	);
}

const withProp = (s: Segment, name: string, value: number): Segment => ({
	...s,
	props: { ...s.props, [name]: value },
});

/**
 * The loudness of the voice the music and the sound effects are placed under: the median over the narration segments
 * `referenceIds` of what the listener hears, which is the segment's 음량 맞춤 target when it has one (the narration is
 * brought to it, #1391), else the measured level of the range it plays. undefined when none of them can be read.
 * `withRelativeLoudness` (the music) and `sfxLevels` (the sound effects) both take their reference here.
 */
export function voiceLoudness(
	doc: VideoDocument,
	pcm: (assetId: string) => PcmBuffer | undefined,
	referenceIds: readonly string[],
	assets: ReadonlyMap<string, Asset> = new Map(
		doc.assets.map((a) => [a.id, a]),
	),
): number | undefined {
	const referenceLoudness = referenceIds
		.map((id) => {
			const segment = findSegment(doc, id)?.segment;
			const buffer = segment && pcm(segment.asset_id);
			if (!segment || !assets.has(segment.asset_id)) return undefined;
			// what the listener hears: the segment's 음량 맞춤 target when it has one (the narration is brought to
			// it, #1391), else the measured level of the range it plays
			const heard =
				typeof segment.props.loudness_source_lufs === "number"
					? segment.props.loudness_source_lufs
					: buffer
						? measureRange(segment, buffer)
						: undefined;
			if (heard === undefined) return undefined;
			return typeof segment.props.loudness_target_lufs === "number"
				? segment.props.loudness_target_lufs
				: heard;
		})
		.filter(
			(value): value is number =>
				typeof value === "number" && Number.isFinite(value),
		)
		.sort((a, b) => a - b);
	if (referenceLoudness.length === 0) return undefined;
	return referenceLoudness[Math.floor(referenceLoudness.length / 2)] as number;
}

/** Where in which file a piece starts: pieces that share it play the same music again. */
const startOf = (s: Segment): string => `${s.asset_id}@${s.source?.in_us ?? 0}`;

/**
 * The measured level of what plays more than once among `ids` (music laid again from its start until the video's end,
 * `frame.set_bgm`): the longest piece's, for all that start at the same place in the file. Levelled one by one, the last
 * piece would get the level of the few seconds it plays, and a piece under one 400 ms block would have none and keep its
 * own volume (#2812). Pieces cut by hand start elsewhere in the file and are measured one by one.
 */
function repeatedLoudness(
	doc: VideoDocument,
	pcm: (assetId: string) => PcmBuffer | undefined,
	ids: readonly string[],
): ReadonlyMap<string, number> {
	const pieces = new Map<string, Segment[]>();
	for (const s of doc.tracks.flatMap((t) => t.segments))
		if (ids.includes(s.id))
			pieces.set(startOf(s), [...(pieces.get(startOf(s)) ?? []), s]);
	const played = (s: Segment) =>
		s.source ? s.source.out_us - s.source.in_us : s.duration_us;
	const out = new Map<string, number>();
	for (const [start, list] of pieces) {
		if (list.length === 1) continue;
		const longest = list.reduce((a, b) => (played(b) > played(a) ? b : a));
		const buffer = pcm(longest.asset_id);
		const lufs = buffer && measureSegment(longest, buffer);
		if (lufs !== undefined) out.set(start, lufs);
	}
	return out;
}

/**
 * Set a derived loudness target on BGM segments from the measured narration level. Existing user targets stay intact.
 * The segment's current volume is included so an older frame's fixed gain does not double-attenuate the BGM. Music that
 * is laid again is brought to it from one measurement (`repeatedLoudness`), so it sounds the same each time it plays.
 */
export function withRelativeLoudness(
	doc: VideoDocument,
	pcm: (assetId: string) => PcmBuffer | undefined,
	policy: AudioDucking | undefined,
	assets: ReadonlyMap<string, Asset> = new Map(
		doc.assets.map((a) => [a.id, a]),
	),
): VideoDocument {
	const referenceIds = policy?.reference_segment_ids ?? [];
	if (!policy || referenceIds.length === 0) return doc;
	const voiceLufs = voiceLoudness(doc, pcm, referenceIds, assets);
	if (voiceLufs === undefined) return doc;
	const repeated = repeatedLoudness(doc, pcm, policy.target_segment_ids);
	return mapSegments(doc, (segment) => {
		if (
			!policy.target_segment_ids.includes(segment.id) ||
			typeof segment.props.loudness_target_lufs === "number"
		)
			return segment;
		const volume = Number(segment.props.volume ?? 1);
		if (!(volume > 0)) return segment;
		const volumeDb = 20 * Math.log10(volume);
		const target = voiceLufs - (policy.bgm_below_voice_db ?? 14) - volumeDb;
		const levelled = withProp(segment, "loudness_target_lufs", target);
		const source = repeated.get(startOf(segment));
		return source === undefined ||
			typeof segment.props.loudness_source_lufs === "number"
			? levelled
			: withProp(levelled, "loudness_source_lufs", source);
	});
}

/** The document with `loudness_source_lufs` measured on every 조각 that has a target and no measurement. */
export function withMeasuredLoudness(
	doc: VideoDocument,
	pcm: (assetId: string) => PcmBuffer | undefined,
	assets: ReadonlyMap<string, Asset> = new Map(
		doc.assets.map((a) => [a.id, a]),
	),
): VideoDocument {
	return mapSegments(doc, (s) => {
		if (
			typeof s.props.loudness_target_lufs !== "number" ||
			typeof s.props.loudness_source_lufs === "number" ||
			!assets.has(s.asset_id)
		)
			return s;
		const buf = pcm(s.asset_id);
		const lufs = buf && measureSegment(s, buf);
		return lufs === undefined ? s : withProp(s, "loudness_source_lufs", lufs);
	});
}

/**
 * The planner whose audio is mixed. A BGM level taken from the narration (`withRelativeLoudness`) and the
 * measurement of each 조각 with a 음량 맞춤 target (`withMeasuredLoudness`) are settled from the decoded sources
 * before the plan is made. The export and `capcut loudness` both build the mix's planner here; `base` is the planner
 * of the document as it is, used again when nothing was settled.
 */
export function mixPlanner(
	doc: VideoDocument,
	pcm: (assetId: string) => PcmBuffer | undefined,
	options: PlannerOptions,
	base?: Planner,
): Planner {
	const autoMixed = withRelativeLoudness(doc, pcm, options.ducking);
	const measured = withMeasuredLoudness(autoMixed, pcm);
	return measured === doc && base ? base : new Planner(measured, options);
}
