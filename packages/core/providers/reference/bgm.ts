// 원곡 찾기 (glossary 원곡, 원곡 구간): from a reference's sound to the original song, its audio and the stretch of
// the song the reference plays. `findBgm` is the one function a caller (the daemon job `reference.bgm`, the remake
// assembly) uses; it takes the three capabilities as plain objects, so a test passes fakes and a new provider
// (ShazamKit, another search) needs no change here. Order: clues (platform tag, 곡 인식 with backoff on a rate limit),
// the recordings they may mean (best first), the audio of each (at most two), the placement of the reference's sound in
// it. The alignment confidence is the last judge between two recordings. The song's status and the segment's status
// are separate answers (docs/reference-analysis-design.md).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ProviderError, type RunContext } from "../provider.ts";
import {
	type SongAudioCache,
	type SuppliedAudio,
	suppliedAudio,
} from "./bgm-cache.ts";
import { clueSong, compact } from "./bgm-resolve.ts";
import {
	type AlignInput,
	type AlignResult,
	BGM_RECORD_SCHEMA,
	type BgmRecord,
	type OriginalSong,
	type OriginalSongAudio,
	type OriginalSongResolution,
	type ReferenceBgmAlignment,
	type ResolveRequest,
	type SegmentStatus,
	type SongAudio,
	type SongClue,
} from "./bgm-types.ts";
import { cleanText } from "./download.ts";

/** At or above this alignment confidence the placement counts as `confirmed`. Measured (#1428): the right song 0.66-1.0, a wrong song (R1 against R2 and back) at most 0.23. */
export const SEGMENT_CONFIRMED = 0.6;
/** Above this but under SEGMENT_CONFIRMED it is a `candidate` (a cover, or a melody that repeats in the song). */
export const SEGMENT_CANDIDATE = 0.3;
/** How many recordings are tried for audio and placement. */
export const MAX_SONGS_TRIED = 2;
/** Waits after a `rate_limited` answer from the recognizer, in ms. */
export const RECOGNITION_BACKOFF_MS = [3000, 9000, 27000];

const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

export function segmentStatus(confidence: number): SegmentStatus {
	return confidence >= SEGMENT_CONFIRMED
		? "confirmed"
		: confidence >= SEGMENT_CANDIDATE
			? "candidate"
			: "unconfirmed";
}

/** What a recognizer window said (the shape of `MusicMatch`, only the fields used). */
export interface HeardWindow {
	readonly matched: boolean;
	readonly title?: string;
	readonly artist?: string;
}

export interface BgmInput {
	readonly reference_id: string | null;
	/** The reference's sound, best candidate for the song's own mix first (`music-stem`, `vocals`, `mix`). */
	readonly sounds: readonly { readonly label: string; readonly file: string }[];
	readonly platform_tag?: SongClue;
	/** Windows an earlier 곡 인식 heard (the 분석 기록's), or null when it did not run. */
	readonly heard: readonly HeardWindow[] | null;
	readonly hint_text: string;
	readonly given?: { readonly title?: string; readonly artist?: string };
	readonly speech: readonly (readonly [number, number])[];
	readonly range_us?: readonly [number, number];
}

export interface BgmDeps {
	readonly resolver: OriginalSongResolution;
	readonly audio: OriginalSongAudio;
	readonly aligner: ReferenceBgmAlignment;
	/** Listens to the reference now; absent when 곡 인식 is not available. */
	readonly recognize?: (ctx: RunContext) => Promise<readonly HeardWindow[]>;
	readonly sleep?: (ms: number) => Promise<void>;
	/** Kept audio by sha256: asked before any search, filled after a download (#1469). */
	readonly cache?: SongAudioCache;
	/** A pinned file for the first candidate; verified before anything runs, never replaced by a search. */
	readonly supplied?: SuppliedAudio;
}

export interface BgmFound {
	readonly song: OriginalSong | null;
	readonly audio: SongAudio | null;
	readonly align: AlignResult | null;
	readonly trail: readonly string[];
}

/** Recognized windows as clues, the title heard most often first. */
export function cluesOf(heard: readonly HeardWindow[]): SongClue[] {
	const counts = new Map<string, { clue: SongClue; n: number }>();
	for (const w of heard) {
		if (!w.matched || !w.title) continue;
		const key = compact(`${w.title}|${w.artist ?? ""}`);
		const clue: SongClue = {
			title: cleanText(w.title, 200) ?? w.title,
			...(w.artist ? { artist: cleanText(w.artist, 200) ?? w.artist } : {}),
		};
		const got = counts.get(key);
		if (got) got.n++;
		else counts.set(key, { clue, n: 1 });
	}
	return [...counts.values()].sort((a, b) => b.n - a.n).map((c) => c.clue);
}

/**
 * Whether a later candidate's placement replaces the earlier one. Only an exact find (the same recording, chroma-xcorr)
 * can overrule the evidence order: a cover's placement (chroma-dtw) is a weak signal and never moves the choice.
 */
export function betterPlacement(next: AlignResult, kept: AlignResult): boolean {
	if (next.method !== "chroma-xcorr") return false;
	if (kept.method !== "chroma-xcorr")
		return next.confidence >= SEGMENT_CONFIRMED;
	return next.confidence > kept.confidence;
}

export async function findBgm(
	input: BgmInput,
	deps: BgmDeps,
	ctx: RunContext,
): Promise<BgmFound> {
	const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
	const trail: string[] = [];
	// a wrong sha256 stops the whole run before any search, so a pin can never be silently swapped for another upload
	const supplied = deps.supplied ? suppliedAudio(deps.supplied) : null;
	let heard = input.heard;
	const tagged =
		input.platform_tag &&
		!/^original sound$/i.test(input.platform_tag.title.trim());
	const haveClue =
		tagged || input.given?.title || (heard?.some((h) => h.matched) ?? false);
	if (!haveClue && deps.recognize) {
		ctx.progress?.(0.05, "곡 인식");
		for (let attempt = 0; ; attempt++) {
			try {
				heard = await deps.recognize(ctx);
				trail.push(
					`recognition heard ${heard.filter((h) => h.matched).length} of ${heard.length} windows`,
				);
				break;
			} catch (error) {
				const wait = RECOGNITION_BACKOFF_MS[attempt];
				if (
					error instanceof ProviderError &&
					error.code === "rate_limited" &&
					wait !== undefined
				) {
					trail.push(`recognition was rate limited; waiting ${wait / 1000} s`);
					await sleep(wait);
					continue;
				}
				if (ctx.signal?.aborted) throw error;
				trail.push(`recognition failed: ${messageOf(error)}`);
				break;
			}
		}
	}
	const req: ResolveRequest = {
		...(input.platform_tag ? { platform_tag: input.platform_tag } : {}),
		recognized: cluesOf(heard ?? []),
		hint_text: input.hint_text,
		...(input.given ? { given: input.given } : {}),
	};
	ctx.progress?.(0.15, "원곡 찾는 중");
	let songs: OriginalSong[] = [];
	try {
		songs = await deps.resolver.resolve(req, ctx);
	} catch (error) {
		if (ctx.signal?.aborted) throw error;
		trail.push(`original lookup failed: ${messageOf(error)}`);
	}
	if (songs.length === 0) {
		const guess = clueSong(req);
		if (guess) {
			trail.push("MusicBrainz named no recording; the clue itself is the song");
			songs = [guess];
		}
	}
	if (songs.length === 0) {
		trail.push("nothing named the music: not identified");
		return { song: null, audio: null, align: null, trail };
	}
	let best: {
		song: OriginalSong;
		audio: SongAudio;
		align: AlignResult;
	} | null = null;
	const tried = songs.slice(0, MAX_SONGS_TRIED);
	for (const [i, song] of tried.entries()) {
		trail.push(
			`candidate ${i + 1}: "${song.title}" by ${song.artist || "?"} (${song.status})`,
		);
		const dir = join(ctx.workDir, `song-${i + 1}`);
		mkdirSync(dir, { recursive: true });
		const sub: RunContext = { ...ctx, workDir: dir };
		let audio: SongAudio;
		try {
			ctx.progress?.(0.25 + 0.3 * i, "원곡 소리 내려받는 중");
			const kept = i === 0 && supplied ? supplied : deps.cache?.lookup(song);
			if (kept) {
				audio = kept;
				trail.push(
					`${kept.origin === "supplied" ? "supplied" : "reused from the cache"} ${kept.source_url} (${kept.picked_by.join(", ")})`,
				);
			} else {
				audio = await deps.audio.fetch({ song }, sub);
				audio = { ...audio, origin: "download" };
				trail.push(
					`downloaded ${audio.source_url} "${audio.source_title}" (${audio.picked_by.join(", ")})`,
				);
			}
			if (audio.origin !== "cache") {
				try {
					deps.cache?.store(song, audio);
				} catch (error) {
					trail.push(`the audio was not kept: ${messageOf(error)}`);
				}
			}
		} catch (error) {
			if (ctx.signal?.aborted) throw error;
			trail.push(`no audio for candidate ${i + 1}: ${messageOf(error)}`);
			continue;
		}
		const asked: AlignInput = {
			original: audio.file,
			references: input.sounds,
			speech: input.speech,
			...(input.range_us ? { range_us: input.range_us } : {}),
		};
		let align: AlignResult;
		try {
			ctx.progress?.(0.45 + 0.3 * i, "원곡 구간 맞추는 중");
			align = await deps.aligner.align(asked, sub);
		} catch (error) {
			if (ctx.signal?.aborted) throw error;
			trail.push(
				`placement failed for candidate ${i + 1}: ${messageOf(error)}`,
			);
			continue;
		}
		trail.push(
			`candidate ${i + 1} placed by ${align.method} at ${(align.original_start_us / 1e6).toFixed(2)}-${(align.original_end_us / 1e6).toFixed(2)} s, speed ${align.speed}, confidence ${align.confidence}`,
		);
		if (!best || betterPlacement(align, best.align))
			best = { song, audio, align };
		// an exact find ends the search; so does a song named by evidence (a cover's placement is weak, never a reason to move on)
		if (
			(align.method === "chroma-xcorr" &&
				align.confidence >= SEGMENT_CONFIRMED) ||
			song.status === "identified"
		)
			break;
	}
	if (!best) {
		trail.push("no candidate gave audio that could be placed");
		return { song: songs[0] ?? null, audio: null, align: null, trail };
	}
	return { song: best.song, audio: best.audio, align: best.align, trail };
}

/** The record to keep: the song and the usage as separate answers, with the trail that led to them. */
export function bgmRecord(
	found: BgmFound,
	extras: {
		readonly reference_id: string | null;
		readonly asset_id: string | null;
		readonly path: string | null;
		readonly sha256: string | null;
		readonly bytes: number | null;
		readonly duration_us: number;
	},
): BgmRecord {
	const { song, audio, align } = found;
	const unidentified: OriginalSong = {
		title: "",
		artist: "",
		status: "unidentified",
		evidence: [],
	};
	return {
		schema: BGM_RECORD_SCHEMA,
		reference_id: extras.reference_id,
		song: song ?? unidentified,
		audio: audio
			? {
					asset_id: extras.asset_id,
					path: extras.path,
					sha256: extras.sha256,
					bytes: extras.bytes,
					duration_us: extras.duration_us,
					source_url: audio.source_url,
					source_title: audio.source_title,
					source_channel: audio.source_channel,
					picked_by: audio.picked_by,
					skipped: audio.skipped,
					downloaded_with: `${audio.tool.name} ${audio.tool.version}`,
					origin: audio.origin ?? "download",
				}
			: null,
		segment: align
			? {
					status: segmentStatus(align.confidence),
					method: align.method,
					confidence: align.confidence,
					score: align.score,
					margin: align.margin,
					speed: align.speed,
					speed_mode: align.speed_mode,
					pitch_shift_semitones: align.pitch_shift_semitones,
					matched_with: align.label,
					reference_start_us: align.ref_start_us,
					reference_end_us: align.ref_end_us,
					original_start_us: align.original_start_us,
					original_end_us: align.original_end_us,
					original_duration_us: align.original_duration_us,
					runner_up: align.runner_up,
					candidates: align.candidates,
				}
			: null,
		usage: align?.usage ?? null,
		trail: found.trail,
	};
}

const SAFE_ID = /^[A-Za-z0-9_][\w-]{0,63}$/;

/** Where the daemon keeps a reference's record, inside the project folder. */
export function bgmRecordPath(referenceId: string): string {
	if (!SAFE_ID.test(referenceId))
		throw new Error(`"${referenceId}" is not a reference id`);
	return `analysis/references/${referenceId}/bgm/bgm.json`;
}

/** A parsed record, or null when the text is not one (the schema is the check; a new run replaces it whole). */
export function parseBgmRecord(text: string): BgmRecord | null {
	let v: unknown;
	try {
		v = JSON.parse(text);
	} catch {
		return null;
	}
	return typeof v === "object" &&
		v !== null &&
		(v as { schema?: unknown }).schema === BGM_RECORD_SCHEMA
		? (v as BgmRecord)
		: null;
}
