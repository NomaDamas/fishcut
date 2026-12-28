// 원곡 (glossary): the BGM of a reference is a song somebody else made. This file is the plain data of the three steps
// that find it again, kept apart as docs/reference-analysis-design.md asks:
//   - the song (sound asset side): which recording it is, with the evidence; `identified`, `candidate` or `unidentified`;
//   - the audio file of that recording (sha256 and where it came from);
//   - the usage (원곡 구간): where in the song the reference plays, how fast, how loud, faded and ducked. Its own
//     status (`confirmed`, `candidate`, `unconfirmed`) is separate from the song's.
// A provider never sees the video document; the daemon (apps/server/src/bgm-jobs.ts) turns the result into an audio asset
// and a file `analysis/references/<id>/bgm/bgm.json` that `readBgmRecord` parses.
import type { RunContext } from "../provider.ts";

export const BGM_RECORD_SCHEMA = "fishcut.bgm-record";

export type SongStatus = "identified" | "candidate" | "unidentified";
export type SegmentStatus = "confirmed" | "candidate" | "unconfirmed";

/** Who or what pointed to a song. */
export type EvidenceSource =
	| "given"
	| "platform_tag"
	| "recognition"
	| "text_hint"
	| "musicbrainz"
	| "earliest_release";

export interface SongEvidence {
	readonly source: EvidenceSource;
	/** One plain line, safe to print. */
	readonly text: string;
}

/** The recording the reference's BGM comes from. */
export interface OriginalSong {
	readonly title: string;
	readonly artist: string;
	readonly status: SongStatus;
	readonly evidence: readonly SongEvidence[];
	/** MusicBrainz recording id, when the song was found there. */
	readonly musicbrainz_id?: string;
	readonly length_ms?: number;
	/** `YYYY`, `YYYY-MM` or `YYYY-MM-DD` of the earliest release MusicBrainz lists. */
	readonly first_release?: string;
	/** What the recognizer (Shazam) heard when it is another artist's version (a cover, a sped-up upload). */
	readonly heard_as?: { readonly title: string; readonly artist: string };
}

/** What a recognizer or the platform said the music is. */
export interface SongClue {
	readonly title: string;
	readonly artist?: string;
}

export interface ResolveRequest {
	/** The platform's own music tag of the video (title and artist), or none. */
	readonly platform_tag?: SongClue;
	/** What 곡 인식 heard, most frequent first. */
	readonly recognized: readonly SongClue[];
	/** The video's title and description: an artist named there counts as evidence. */
	readonly hint_text: string;
	/** A person's own answer; it wins over everything. */
	readonly given?: { readonly title?: string; readonly artist?: string };
}

/** Capability "original_song_resolution": the recordings a reference's music may be, best first (at most 3). */
export interface OriginalSongResolution {
	resolve(req: ResolveRequest, ctx: RunContext): Promise<OriginalSong[]>;
}

export interface SongAudioRequest {
	readonly song: OriginalSong;
}

export interface SongAudio {
	/** Absolute path of the audio file, inside `ctx.workDir`. */
	readonly file: string;
	readonly source_url: string;
	readonly source_title: string;
	readonly source_channel: string | null;
	readonly duration_s: number | null;
	/** Why this upload (duration within the song's length, official audio, ...). */
	readonly picked_by: readonly string[];
	/** Uploads that were tried before this one and why they did not work. */
	readonly skipped: readonly string[];
	readonly tool: { readonly name: string; readonly version: string };
	/** Where the bytes came from: a fresh `download`, the content-addressed `cache`, or a `supplied` pinned file (absent in a record from before #1469 = download). */
	readonly origin?: AudioOrigin;
}

export type AudioOrigin = "download" | "cache" | "supplied";

/** Capability "original_song_audio": the audio of a recording, searched for and downloaded. */
export interface OriginalSongAudio {
	fetch(req: SongAudioRequest, ctx: RunContext): Promise<SongAudio>;
}

export interface AlignInput {
	/** Audio file of the original song. */
	readonly original: string;
	/** The reference's sound, one or more files; the best match wins. */
	readonly references: readonly {
		readonly label: string;
		readonly file: string;
	}[];
	/** Where someone speaks on the reference (µs), for ducking. */
	readonly speech: readonly (readonly [number, number])[];
	/** The part of the reference to place (µs); all of it when absent. */
	readonly range_us?: readonly [number, number];
	readonly speed_min?: number;
	readonly speed_max?: number;
}

export interface AlignCandidate {
	readonly label: string;
	readonly method: string;
	readonly score: number;
	readonly margin: number;
	readonly confidence: number;
	readonly speed: number;
}

/** What the aligner measured (python/bgm_align_job.py). */
export interface AlignResult {
	readonly label: string;
	readonly method: "chroma-xcorr" | "chroma-dtw";
	readonly speed: number;
	readonly speed_mode: "resample" | "tempo";
	readonly pitch_shift_semitones: number;
	readonly origin_us: number;
	readonly ref_start_us: number;
	readonly ref_end_us: number;
	readonly original_start_us: number;
	readonly original_end_us: number;
	readonly original_duration_us: number;
	readonly score: number;
	readonly margin: number;
	readonly confidence: number;
	readonly runner_up: {
		readonly score: number;
		readonly original_s: number;
		readonly speed: number;
	} | null;
	readonly candidates: readonly AlignCandidate[];
	readonly usage: AlignUsage;
}

export interface AlignUsage {
	readonly basis: string;
	readonly gain_db: number | null;
	readonly fade_in_us: number | null;
	readonly fade_out_us: number | null;
	readonly ducking: readonly {
		readonly start_us: number;
		readonly end_us: number;
		readonly delta_db: number;
	}[];
	readonly ducking_db?: number;
	readonly reference_level_db?: number;
	readonly step_us?: number;
	readonly curve: readonly (number | null)[];
}

/** Capability "reference_bgm_alignment": where a reference's sound sits inside the original song. */
export interface ReferenceBgmAlignment {
	align(req: AlignInput, ctx: RunContext): Promise<AlignResult>;
}

/** The whole answer for one reference (what `reference bgm` returns and `bgm.json` keeps). */
export interface BgmRecord {
	readonly schema: typeof BGM_RECORD_SCHEMA;
	readonly reference_id: string | null;
	/** Sound asset side. */
	readonly song: OriginalSong;
	readonly audio: {
		/** Asset id in the project, set by the daemon. */
		readonly asset_id: string | null;
		readonly path: string | null;
		readonly sha256: string | null;
		readonly bytes: number | null;
		readonly duration_us: number;
		readonly source_url: string;
		readonly source_title: string;
		readonly source_channel: string | null;
		readonly picked_by: readonly string[];
		readonly skipped: readonly string[];
		readonly downloaded_with: string;
		/** `download` (fresh), `cache` (kept earlier by sha256) or `supplied` (a pinned file the caller gave); absent in older records. */
		readonly origin?: AudioOrigin;
	} | null;
	/** Usage side: 원곡 구간. */
	readonly segment: {
		readonly status: SegmentStatus;
		readonly method: AlignResult["method"];
		readonly confidence: number;
		readonly score: number;
		readonly margin: number;
		readonly speed: number;
		readonly speed_mode: AlignResult["speed_mode"];
		readonly pitch_shift_semitones: number;
		/** The reference's own sound that matched best (`mix`, `music-stem`, `vocals`). */
		readonly matched_with: string;
		readonly reference_start_us: number;
		readonly reference_end_us: number;
		readonly original_start_us: number;
		readonly original_end_us: number;
		readonly original_duration_us: number;
		readonly runner_up: AlignResult["runner_up"];
		readonly candidates: readonly AlignCandidate[];
	} | null;
	readonly usage: AlignUsage | null;
	/** What happened, in order, for a person who doubts the answer. */
	readonly trail: readonly string[];
}
