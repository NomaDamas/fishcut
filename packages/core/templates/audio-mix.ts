import type { Segment, VideoDocument } from "../document/index.ts";
import type { AudioDucking } from "../planner/audio.ts";
import type { SfxLevelRule } from "../planner/sfx-level.ts";
import data from "./audio-mix.json" with { type: "json" };
import {
	type Frame,
	frameOfDocument,
	frameTrackRoles,
	styleOfDocument,
	type TrackRole,
	trackOf,
} from "./catalog.ts";

/**
 * The hook span (단어장 "훅 구간"): the first 3 s of a short. audio-mix.md 「효과음」 puts a sound that pairs with
 * a screen event inside it.
 */
export const HOOK_SPAN_US = 3_000_000;

export interface AudioMixProfile {
	readonly target_lufs: number;
	readonly bgm_below_voice_db: number;
	/** How far under the voice the loudest 400 ms of a sound effect is put (`sfx-level`, #2362), dB. */
	readonly sfx_below_voice_db: number;
	/**
	 * The sample peak a sound effect does not go above (#2362), dBFS. -4 is an assumption taken from the loudest effect
	 * of one video, not a value a person chose (docs/decisions.md 2026-12-20).
	 */
	readonly sfx_peak_ceiling_dbfs: number;
	readonly duck_db: number;
	readonly attack_us: number;
	readonly release_us: number;
}

/** The profile a document keeps (`template_snapshot.mix`): documents saved before #2362 have no `sfx_*` key. */
export type AudioMixSnapshot = Omit<
	AudioMixProfile,
	"sfx_below_voice_db" | "sfx_peak_ceiling_dbfs"
> &
	Partial<
		Pick<AudioMixProfile, "sfx_below_voice_db" | "sfx_peak_ceiling_dbfs">
	>;

const mixData = data as unknown as {
	readonly default_profile: string;
	readonly profiles: Record<string, AudioMixProfile>;
};
const profiles = mixData.profiles;

export function audioMixProfile(id?: string): AudioMixProfile {
	const profile = profiles[id ?? mixData.default_profile];
	if (!profile)
		throw new Error(
			`audio mix profile "${id ?? mixData.default_profile}" is missing`,
		);
	return profile;
}

/**
 * How far under the voice the music is placed: the frame's own `audio.bgm.under_db` (a frame may set its own, 0 for
 * `product-stage`), else the profile's `bgm_below_voice_db`. The mixer (`audioDuckingForDocument`) and `style check`
 * (`bgm_audible`) both read it here, so the check judges the gap the mixer makes.
 */
export function bgmBelowVoiceDb(
	profile: Pick<AudioMixProfile, "bgm_below_voice_db">,
	frame: Pick<Frame, "audio">,
): number {
	return frame.audio.bgm?.under_db ?? profile.bgm_below_voice_db;
}

function narrationWindows(
	doc: VideoDocument,
	fallback: readonly { at_us: number; duration_us: number }[],
) {
	const spokenLines = doc.script.lines.filter((line) => line.words.length > 0);
	const lines = spokenLines
		.map((line) => {
			const timed = line.words.filter(
				(word) => word.start_us !== undefined && word.end_us !== undefined,
			);
			if (timed.length !== line.words.length) return undefined;
			return {
				start_us: Math.min(...timed.map((word) => word.start_us as number)),
				end_us: Math.max(...timed.map((word) => word.end_us as number)),
			};
		})
		.filter(
			(window): window is { start_us: number; end_us: number } =>
				window !== undefined,
		);
	if (lines.length === spokenLines.length && lines.length > 0) return lines;
	return fallback.map((segment) => ({
		start_us: segment.at_us,
		end_us: segment.at_us + segment.duration_us,
	}));
}

/**
 * The track the frame gives a role (`trk_narration`, `trk_sfx`...): the frame's own, else, for a document whose recorded
 * frame no longer exists, the role its tracks carry. undefined for a document with no frame.
 */
function trackIdOfRole(
	doc: VideoDocument,
	role: TrackRole,
): string | undefined {
	const frame = frameOfDocument(doc);
	if (frame) return trackOf(frame, role)?.id;
	if (doc.frame === undefined) return undefined;
	return [...frameTrackRoles(doc)].find(([, r]) => r === role)?.[0];
}

/** The segments on the track a role names; undefined when the document has no such track. */
function segmentsOfRole(
	doc: VideoDocument,
	role: TrackRole,
): readonly Segment[] | undefined {
	const id = trackIdOfRole(doc, role);
	return doc.tracks.find((track) => track.id === id)?.segments;
}

/** Build the derived BGM policy from the document's frame roles and measured or planned narration times. */
export function audioDuckingForDocument(
	doc: VideoDocument,
): AudioDucking | undefined {
	const frame = frameOfDocument(doc);
	// A document whose recorded frame no longer exists (canvas-dark, removed in #2178) keeps the roles its tracks
	// carry (track ids are shared between frames) and the profile's gap, so its export still ducks the BGM.
	if (!frame && doc.frame === undefined) return undefined;
	const segmentsOn = (role: "bgm" | "narration") =>
		segmentsOfRole(doc, role) ?? [];
	const bgm = segmentsOn("bgm");
	const narration = segmentsOn("narration");
	if (bgm.length === 0 || narration.length === 0) return undefined;
	const profile =
		doc.template_snapshot?.mix ??
		audioMixProfile(styleOfDocument(doc)?.audio.mix_profile);
	if (profile.duck_db === 0) return undefined;
	return {
		reference_segment_ids: narration.map((segment) => segment.id),
		target_segment_ids: bgm.map((segment) => segment.id),
		bgm_below_voice_db: frame
			? bgmBelowVoiceDb(profile, frame)
			: profile.bgm_below_voice_db,
		windows: narrationWindows(doc, narration).map((window) => ({
			...window,
			duck_db: profile.duck_db,
			attack_us: profile.attack_us,
			release_us: profile.release_us,
		})),
	};
}

/**
 * The integrated loudness (LUFS) the document's script style asks of the finished video: its `audio.mix_profile`'s
 * `target_lufs` in audio-mix.json, the one source of the final level (#1391). Narration synthesis brings the narration
 * to it, and the export reports how far the file is from it. undefined for a document without a script style (an
 * imported CapCut draft): nothing is matched or reported then.
 */
export function loudnessTarget(doc: VideoDocument): number | undefined {
	const style = styleOfDocument(doc);
	return style
		? (doc.template_snapshot?.mix ?? audioMixProfile(style.audio.mix_profile))
				.target_lufs
		: undefined;
}

/**
 * The two numbers of 효과음 음량 정하기 (#2362) for this document: the profile's `sfx_below_voice_db` and
 * `sfx_peak_ceiling_dbfs`. A document keeps the profile it was started with (`template_snapshot.mix`); one saved before
 * these two keys existed has no value for them, so each falls back to the profile of its script style as it is now.
 */
export function sfxLevelRule(doc: VideoDocument): SfxLevelRule {
	const own = doc.template_snapshot?.mix;
	const current = audioMixProfile(styleOfDocument(doc)?.audio.mix_profile);
	return {
		below_voice_db: own?.sfx_below_voice_db ?? current.sfx_below_voice_db,
		peak_ceiling_dbfs:
			own?.sfx_peak_ceiling_dbfs ?? current.sfx_peak_ceiling_dbfs,
	};
}

/**
 * The segments 효과음 음량 정하기 reads: the narration the voice reference comes from and the sound effects it
 * levels, found by the roles of the frame's tracks (a document with no frame: the tracks `trk_narration`, `trk_sfx`).
 * Only audio segments count.
 */
export function sfxLevelTargets(doc: VideoDocument): {
	readonly narration_segment_ids: readonly string[];
	readonly sfx_segment_ids: readonly string[];
} {
	const on = (role: TrackRole, fallback: string) =>
		(
			segmentsOfRole(doc, role) ??
			(doc.frame === undefined
				? doc.tracks.find((track) => track.id === fallback)?.segments
				: undefined) ??
			[]
		)
			.filter((segment) => segment.kind === "audio")
			.map((segment) => segment.id);
	return {
		narration_segment_ids: on("narration", "trk_narration"),
		sfx_segment_ids: on("sfx", "trk_sfx"),
	};
}
