// `capcut loudness <draft>`: how loud a CapCut draft's whole mix is, and which 조각 make it so, without a render (#1647).
//   draft folder -(openDraft: the reader every edit command uses)-> core document -(the export's decode and mix)->
//   the sum of the sound 조각 -(the pinned ffmpeg ebur128)-> integrated loudness, range, true peak, momentary peak.
// Files only: no daemon, no write, and the draft is never changed. The mix is the planner's one mix point (volume, fades,
// speed with the pitch kept, 음량 맞춤) summed WITHOUT the limiter, so a sum over 0 dBFS shows. It is a rebuilt mix, not
// a measurement of a CapCut export; what CapCut does on its own (its time stretch, its own handling of a sum over
// 0 dBFS) is not in it.
import { statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { locateMedia } from "@fishcut/core/capcut/media-check";
import type { Asset, Segment, Track } from "@fishcut/core/document";
import { ffmpegMissing } from "@fishcut/core/ffmpeg";
import {
	decodeAudioSources,
	decodePcm,
	hasAudioStream,
	measureBlocks,
	SAMPLE_RATE,
	type SoundMeasure,
} from "@fishcut/core/ffmpeg/audio";
import {
	type AudioVoice,
	averageSpeed,
	expandCompounds,
	mixPlanner,
	onlyVoices,
	Planner,
	sampleAtOrAfterUs,
	sounds,
	sumMix,
} from "@fishcut/core/planner";
import { audioDuckingForDocument } from "@fishcut/core/templates/audio-mix";
import { openDraft } from "./capcut-edit/engine.ts";
import { capcutFailure, failure } from "./client.ts";

/** A momentary window is 400 ms: a shorter 조각 cannot fill one. */
const MOMENTARY_WINDOW_US = 400_000;
/** Silence kept around a 조각 shorter than a momentary window when it is read alone, so that a window can open. */
const SHORT_SEGMENT_PAD_US = 500_000;
/** A speed this far from 1 with the pitch kept is read through the mixer's grains, which lose some level. */
const STRETCH_MIN = 0.01;
/** A reading under this true peak (dBFS) is digital silence for practical purposes. */
const SILENT_PEAK_DBFS = -90;
const SEGMENT_LIST_RANK = 5;

export type SegmentState =
	| "sounding"
	| "silent"
	| "volume_zero"
	| "track_muted"
	| "disabled"
	| "no_audio_stream"
	| "unreadable";

export interface TrackLoudness extends SoundMeasure {
	readonly index: number;
	readonly id: string;
	readonly type: string;
	readonly segments: number;
}

export interface KindLoudness extends SoundMeasure {
	readonly asset_kind: string;
	readonly segments: number;
}

export interface SegmentLoudness {
	readonly id: string;
	readonly track_index: number;
	readonly track_id: string;
	readonly asset_kind: string;
	readonly at_us: number;
	readonly duration_us: number;
	readonly speed: number;
	/** 음높이 유지 with a speed other than 1: read through the mixer's grains (see the notes). */
	readonly stretched: boolean;
	/** 20 log10 of the 조각's volume; null at volume 0. */
	readonly volume_db: number | null;
	readonly volume_keyframes: boolean;
	readonly state: SegmentState;
	/** Why, for `unreadable`. */
	readonly reason?: string;
	/** The 조각 mixed alone, at its place on the timeline. Null for a 조각 that was not mixed. */
	readonly integrated_lufs: number | null;
	readonly momentary_max_lufs: number | null;
	readonly true_peak_dbtp: number | null;
}

export interface LoudnessReport {
	readonly draft: string;
	readonly name: string;
	/** What the numbers are, so no reader mistakes them for a CapCut export measurement. */
	readonly measured: "rebuilt_mix";
	readonly method: string;
	readonly duration_us: number;
	readonly sample_rate: number;
	readonly mix: SoundMeasure;
	readonly tracks: readonly TrackLoudness[];
	readonly asset_kinds: readonly KindLoudness[];
	readonly segments: readonly SegmentLoudness[];
	readonly counts: { readonly [state: string]: number };
	/** 조각 ids, loudest and quietest by momentary maximum among the sounding ones. */
	readonly loudest: readonly string[];
	readonly quietest: readonly string[];
	/** 조각 the draft has but the mix does not (their media is missing or refused), so they may be sound that is not here. */
	readonly unmeasured: readonly {
		readonly id: string;
		readonly at_us: number;
		readonly duration_us: number;
		readonly reason: string;
	}[];
	readonly notes: readonly string[];
}

export const LOUDNESS_METHOD =
	"rebuilt mix, not a CapCut export measurement: the sound 조각 of the draft are summed sample by sample from their " +
	"source files by Fishcut's mixer (volume, fades, speed, pitch keeping, 음량 맞춤), with no limiter, then read with the " +
	"pinned ffmpeg ebur128. What only CapCut does (its own time stretch, what it does with a sum over 0 dBFS) is not " +
	"in it.";

interface Row {
	readonly track: Track;
	readonly trackIndex: number;
	readonly segment: Segment;
	readonly asset: Asset;
}

function hasVolumeKeyframes(s: Segment): boolean {
	return (s.keyframes?.volume?.length ?? 0) > 0;
}

function volumeOf(s: Segment): number {
	return Math.max(0, Number(s.props.volume ?? 1));
}

/** Why a 조각 is not in the mix whatever its file holds, or undefined when it can sound. */
function inactiveState(row: Row): SegmentState | undefined {
	if (row.segment.disabled) return "disabled";
	if (row.track.muted) return "track_muted";
	if (!hasVolumeKeyframes(row.segment) && volumeOf(row.segment) === 0)
		return "volume_zero";
	return undefined;
}

function groupBy<T>(
	items: readonly T[],
	key: (item: T) => string,
): Map<string, T[]> {
	const out = new Map<string, T[]>();
	for (const item of items) {
		const k = key(item);
		const group = out.get(k);
		if (group) group.push(item);
		else out.set(k, [item]);
	}
	return out;
}

const round = (v: number | null, digits = 1): number | null =>
	v === null ? null : Math.round(v * 10 ** digits) / 10 ** digits;

/** ffmpeg's integrated reading when no 400 ms block is above its -70 LUFS gate (silence): no loudness to report. */
const GATE_FLOOR_LUFS = -70;

/** The reading for a report: rounded, and with nothing for a sound that has none (the gate floor, its 0 LU range). */
const roundMeasure = (m: SoundMeasure): SoundMeasure => {
	const heard =
		m.integrated_lufs !== null && m.integrated_lufs > GATE_FLOOR_LUFS;
	return {
		integrated_lufs: heard ? round(m.integrated_lufs) : null,
		loudness_range_lu: heard ? round(m.loudness_range_lu) : null,
		true_peak_dbtp: round(m.true_peak_dbtp),
		momentary_max_lufs: round(m.momentary_max_lufs),
	};
};

function draftFolderOf(input: string): string {
	const st = statSync(input, { throwIfNoEntry: false });
	if (!st) throw failure("not_found", `no such draft: ${input}`);
	if (st.isDirectory()) return input;
	if (basename(input) !== "draft_info.json")
		throw capcutFailure(
			"usage",
			"capcut loudness takes a CapCut draft folder or its draft_info.json",
		);
	return dirname(input);
}

export interface LoudnessOptions {
	readonly cwd?: string;
	/** Progress and slow steps, one line each (stderr). */
	readonly notice?: (line: string) => void;
}

export async function measureDraftLoudness(
	input: string,
	options: LoudnessOptions = {},
): Promise<LoudnessReport> {
	const missing = ffmpegMissing();
	if (missing) throw failure("not_found", missing, { next: ["check"] });
	const notice = options.notice ?? (() => {});
	const { root, doc, report } = openDraft(draftFolderOf(input), options.cwd);

	// every sound 조각 of the draft, compound 조각's inner ones included (they sit on the outer time)
	const expanded = expandCompounds(doc);
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	const rows: Row[] = [];
	expanded.tracks.forEach((track, i) => {
		for (const segment of track.segments) {
			const asset = assets.get(segment.asset_id);
			if (asset && sounds(asset))
				rows.push({ track, trackIndex: i + 1, segment, asset });
		}
	});

	// decode only what a sounding 조각 reads
	const active = rows.filter((r) => inactiveState(r) === undefined);
	const fileOf = new Map<string, string>();
	const sources: Record<string, string> = {};
	for (const r of active) {
		if (r.asset.id in sources) continue;
		const real = locateMedia(String(r.asset.capcut?.path ?? ""), root);
		if (real.status === "ok") {
			sources[r.asset.id] = real.real;
			fileOf.set(r.asset.id, real.real);
		}
	}
	const noStream = new Set<string>();
	const unreadable = new Map<string, string>();
	notice(
		`decoding ${new Set(Object.values(sources)).size} sound files of the draft`,
	);
	const pcm = await decodeAudioSources(
		sources,
		() => {},
		async (file) => {
			try {
				if (!(await hasAudioStream(file))) {
					noStream.add(file);
					return undefined;
				}
				return await decodePcm(file);
			} catch (e) {
				unreadable.set(file, e instanceof Error ? e.message : String(e));
				return undefined;
			}
		},
	);

	const ducking = audioDuckingForDocument(doc);
	const plannerOptions = {
		sample_rate: SAMPLE_RATE,
		...(ducking ? { ducking } : {}),
	};
	const base = new Planner(doc, plannerOptions);
	const plans = mixPlanner(doc, (id) => pcm.get(id), plannerOptions, base);
	const durationUs = base.duration;
	const total = sampleAtOrAfterUs(durationUs, SAMPLE_RATE);
	const lookup = (id: string) => pcm.get(id);
	const trackOfSegment = new Map(rows.map((r) => [r.segment.id, r.track.id]));
	const kindOfSegment = new Map(rows.map((r) => [r.segment.id, r.asset.kind]));

	const measure = (keep: (v: AudioVoice) => boolean, from = 0, to = total) =>
		measureBlocks(
			sumMix(onlyVoices(plans, keep), lookup, { from, to }),
			SAMPLE_RATE,
			{ momentary: true },
		);

	// a 조각 that has audio to mix
	const mixed = active.filter((r) => pcm.has(r.asset.id));
	const mixedIds = new Set(mixed.map((r) => r.segment.id));
	notice(`measuring the whole mix and ${mixed.length} 조각`);
	const whole =
		mixed.length > 0
			? await measure((v) => mixedIds.has(v.segment_id))
			: {
					integrated_lufs: null,
					loudness_range_lu: null,
					true_peak_dbtp: null,
					momentary_max_lufs: null,
				};

	const tracks: TrackLoudness[] = [];
	const trackRows = groupBy(mixed, (r) => r.track.id);
	for (const [id, group] of trackRows) {
		const first = group[0] as Row;
		tracks.push({
			index: first.trackIndex,
			id,
			type: first.track.type,
			segments: group.length,
			...roundMeasure(
				await measure((v) => trackOfSegment.get(v.segment_id) === id),
			),
		});
	}
	tracks.sort((a, b) => a.index - b.index);

	const asset_kinds: KindLoudness[] = [];
	for (const [kind, group] of groupBy(mixed, (r) => r.asset.kind))
		asset_kinds.push({
			asset_kind: kind,
			segments: group.length,
			...roundMeasure(
				await measure((v) => kindOfSegment.get(v.segment_id) === kind),
			),
		});
	asset_kinds.sort((a, b) => a.asset_kind.localeCompare(b.asset_kind));

	const segments: SegmentLoudness[] = [];
	for (const r of rows) {
		const s = r.segment;
		const speed = averageSpeed(s);
		const volume = volumeOf(s);
		const common = {
			id: s.id,
			track_index: r.trackIndex,
			track_id: r.track.id,
			asset_kind: r.asset.kind,
			at_us: s.at_us,
			duration_us: s.duration_us,
			speed: Math.round(speed * 1000) / 1000,
			stretched:
				s.props.keep_pitch !== false && Math.abs(speed - 1) > STRETCH_MIN,
			volume_db: volume > 0 ? round(20 * Math.log10(volume)) : null,
			volume_keyframes: hasVolumeKeyframes(s),
		};
		const idle: Omit<SegmentLoudness, keyof typeof common | "state"> = {
			integrated_lufs: null,
			momentary_max_lufs: null,
			true_peak_dbtp: null,
		};
		const inactive = inactiveState(r);
		if (inactive) {
			segments.push({ ...common, state: inactive, ...idle });
			continue;
		}
		const file = fileOf.get(r.asset.id);
		if (!pcm.has(r.asset.id)) {
			const reason = file ? unreadable.get(file) : "the file is not readable";
			segments.push({
				...common,
				state: file && noStream.has(file) ? "no_audio_stream" : "unreadable",
				...(reason ? { reason } : {}),
				...idle,
			});
			continue;
		}
		// as long as it plays; one too short for a momentary window gets silence around it to open one
		const pad = s.duration_us < MOMENTARY_WINDOW_US ? SHORT_SEGMENT_PAD_US : 0;
		const from = Math.max(0, sampleAtOrAfterUs(s.at_us - pad, SAMPLE_RATE));
		const to = Math.min(
			total,
			sampleAtOrAfterUs(s.at_us + s.duration_us + pad, SAMPLE_RATE),
		);
		const m = roundMeasure(
			await measure((v) => v.segment_id === s.id, from, to),
		);
		const silent =
			m.true_peak_dbtp === null || m.true_peak_dbtp < SILENT_PEAK_DBFS;
		segments.push({
			...common,
			state: silent ? "silent" : "sounding",
			integrated_lufs: m.integrated_lufs,
			momentary_max_lufs: m.momentary_max_lufs,
			true_peak_dbtp: m.true_peak_dbtp,
		});
	}
	segments.sort((a, b) => a.at_us - b.at_us || a.track_index - b.track_index);

	const counts: { [state: string]: number } = {};
	for (const s of segments) counts[s.state] = (counts[s.state] ?? 0) + 1;
	const ranked = segments
		.filter((s) => s.state === "sounding" && s.momentary_max_lufs !== null)
		.sort(
			(a, b) =>
				(b.momentary_max_lufs as number) - (a.momentary_max_lufs as number),
		);

	const notes: string[] = [];
	const stretched = segments.filter(
		(s) => s.stretched && s.state === "sounding",
	);
	if (stretched.length > 0)
		notes.push(
			`${stretched.length} sounding 조각 play at a speed other than 1 with the pitch kept: Fishcut's mixer stretches them with overlapping windows that cancel part of the sound (a 440 Hz sine at 1.05x reads 3 dB low), so speech reads lower than it does through a time stretch that keeps the level (ffmpeg atempo) and these 조각, and the whole mix, are the least certain part of this reading`,
		);
	if (
		segments.some(
			(s) => s.state === "sounding" && s.duration_us < MOMENTARY_WINDOW_US,
		)
	)
		notes.push(
			"a 조각 shorter than 400 ms never fills a momentary window: it is read with silence around it, so its momentary and integrated readings sit below the same sound held longer; read its true peak",
		);
	if (whole.true_peak_dbtp !== null && whole.true_peak_dbtp > 0)
		notes.push(
			`the sum of the 조각 reaches ${whole.true_peak_dbtp.toFixed(1)} dBTP, over 0 dBFS: nothing limits it here, so a CapCut export may clip or be limited at that place`,
		);
	const soundIds = new Set(rows.map((r) => r.segment.id));
	for (const u of report.undrawn)
		if (
			soundIds.has(u.id) &&
			/\b(volume|audio|pan|speed|reverse|loudness|sound)\b/i.test(u.what)
		)
			notes.push(`${u.id.slice(0, 8)}: ${u.what}`);

	// a 조각 whose media the importer refused or could not find, when that media can carry sound (a CapCut video or
	// audio; a sticker or an effect has none). One whose list cannot be told stays in the list.
	const unmeasured = report.capcutKind
		.filter((k) => /media/i.test(k.reason))
		.flatMap((k) => {
			const at = expanded.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.id === k.id);
			const list = at ? assets.get(at.asset_id)?.capcut?.list : undefined;
			if (list !== undefined && list !== "videos" && list !== "audios")
				return [];
			return [
				{
					id: k.id,
					at_us: at?.at_us ?? 0,
					duration_us: at?.duration_us ?? 0,
					reason: k.reason,
				},
			];
		});
	if (unmeasured.length > 0)
		notes.push(
			`not in the mix because their media is missing or refused (${unmeasured.length} 조각, listed as unmeasured): if they carry sound, it is not counted`,
		);

	return {
		draft: root,
		name: doc.name,
		measured: "rebuilt_mix",
		method: LOUDNESS_METHOD,
		duration_us: durationUs,
		sample_rate: SAMPLE_RATE,
		mix: roundMeasure(whole),
		tracks,
		asset_kinds,
		segments,
		counts,
		loudest: ranked.slice(0, SEGMENT_LIST_RANK).map((s) => s.id),
		quietest: ranked
			.slice(-SEGMENT_LIST_RANK)
			.reverse()
			.map((s) => s.id),
		unmeasured,
		notes,
	};
}

// --- plain output ----------------------------------------------------------------------------------------------

const lufs = (v: number | null) => (v === null ? "-" : v.toFixed(1));
const db = (v: number | null) =>
	v === null ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
const sec = (us: number) => (us / 1_000_000).toFixed(2);

function measureLine(m: SoundMeasure): string {
	return `I ${lufs(m.integrated_lufs)} LUFS  LRA ${lufs(m.loudness_range_lu)} LU  true peak ${db(m.true_peak_dbtp)} dBTP  momentary max ${lufs(m.momentary_max_lufs)} LUFS`;
}

export function loudnessLines(r: LoudnessReport): string[] {
	const out: string[] = [];
	out.push(`${r.name || "(unnamed draft)"}  ${sec(r.duration_us)} s`);
	out.push(`NOTE: ${r.method}`);
	out.push("", `whole mix    ${measureLine(r.mix)}`);
	out.push("", "by track (draft order)");
	for (const t of r.tracks)
		out.push(
			`  #${String(t.index).padEnd(2)} ${t.type.padEnd(6)} ${String(t.segments).padStart(3)} 조각  ${measureLine(t)}`,
		);
	out.push("", "by asset kind (video 조각 count by the sound of their file)");
	for (const k of r.asset_kinds)
		out.push(
			`  ${k.asset_kind.padEnd(6)} ${String(k.segments).padStart(3)} 조각  ${measureLine(k)}`,
		);
	out.push(
		"",
		"조각 (each mixed alone at its place; id = first 8 characters, `capcut audio volume --segment <id>` takes them)",
		"  id        track  at      length  vol dB  speed  mom max  I      peak    state",
	);
	for (const s of r.segments) {
		const state =
			s.state === "unreadable" && s.reason
				? `unreadable (${s.reason})`
				: s.state;
		out.push(
			`  ${s.id.slice(0, 8)}  #${String(s.track_index).padEnd(3)}  ${sec(s.at_us).padStart(6)}  ${sec(s.duration_us).padStart(6)}  ${(s.volume_db === null ? "-inf" : db(s.volume_db)).padStart(6)}  ${s.speed.toFixed(2).padStart(5)}${s.stretched ? "*" : " "} ${lufs(s.momentary_max_lufs).padStart(7)}  ${lufs(s.integrated_lufs).padStart(5)}  ${db(s.true_peak_dbtp).padStart(5)}  ${state}`,
		);
	}
	const byId = new Map(r.segments.map((s) => [s.id, s]));
	const rank = (ids: readonly string[]) =>
		ids
			.map((id) => {
				const s = byId.get(id) as SegmentLoudness;
				return `${id.slice(0, 8)} (${lufs(s.momentary_max_lufs)})`;
			})
			.join(", ");
	if (r.loudest.length > 0) {
		out.push("", `loudest by momentary max:  ${rank(r.loudest)}`);
		out.push(`quietest by momentary max: ${rank(r.quietest)}`);
	}
	out.push(
		"",
		`조각: ${Object.entries(r.counts)
			.map(([state, n]) => `${state} ${n}`)
			.join(", ")}`,
	);
	for (const n of r.notes) out.push(`note: ${n}`);
	if (r.segments.some((s) => s.stretched))
		out.push("* speed other than 1, pitch kept");
	return out;
}
