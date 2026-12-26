// MusicRecognition: identify the music in windows of an audio or video file. The request is plain data (an
// absolute file path and the windows to listen to); the result says per window whether a song was found. A
// provider never sees the video document and finding nothing is a normal answer (`matched: false`), not an
// error. The daemon job (apps/server/src/music-jobs.ts) returns the matches and does not edit the document.
import { isAbsolute } from "node:path";
import { defined } from "../../kernel/index.ts";
import type { ModelEntry } from "../catalog.ts";
import { ProviderError, type RunContext } from "../provider.ts";

/** Longest window a recognizer listens to unless the model says otherwise (`params.window_us`). Shazam answers
 * "no match" for 15 s or more and its clients send 12 s. */
export const DEFAULT_WINDOW_US = 12_000_000;
/** Most windows one request may carry; every window is a network call for the usual provider. */
export const MAX_MUSIC_SEGMENTS = 10;
/** Windows `defaultMusicSegments` spreads over a file at most. */
export const DEFAULT_WINDOW_COUNT = 3;

/** A window of the file, in microseconds from its start. */
export interface MusicSegment {
	readonly start_us: number;
	readonly duration_us: number;
}

export interface MusicMatch extends MusicSegment {
	readonly matched: boolean;
	readonly title?: string;
	readonly artist?: string;
	/** Page of the song at the provider. */
	readonly url?: string;
	readonly isrc?: string;
	/** The provider's own id of the song. */
	readonly provider_track_id?: string;
}

export interface MusicRecognitionRequest {
	readonly model: ModelEntry;
	/** Absolute path of the audio or video file. */
	readonly file: string;
	/** Windows to listen to, in order. Use `defaultMusicSegments` when the caller has no preference. */
	readonly segments: readonly MusicSegment[];
}

export interface MusicRecognitionResult {
	/** One per requested window, in order. */
	readonly matches: readonly MusicMatch[];
}

/**
 * Capability "music_recognition". Failures that may pass (network, rate limit) throw a retryable
 * ProviderError (`network`, `rate_limited`); a window with no song is `matched: false`.
 */
export interface MusicRecognition {
	recognize(
		req: MusicRecognitionRequest,
		ctx: RunContext,
	): Promise<MusicRecognitionResult>;
}

/** Longest window the model's recognizer takes (`params.window_us`, default 12 s). */
export function modelWindowUs(model: ModelEntry): number {
	const w = model.params.window_us;
	return typeof w === "number" && Number.isSafeInteger(w) && w > 0
		? w
		: DEFAULT_WINDOW_US;
}

/** The windows as plain checked data. Throws Error with the reason (the daemon turns it into `bad_params`). */
export function checkMusicSegments(
	segments: unknown,
	windowUs: number,
): MusicSegment[] {
	if (!Array.isArray(segments) || segments.length === 0)
		throw new Error("segments must be a non-empty list");
	if (segments.length > MAX_MUSIC_SEGMENTS)
		throw new Error(`segments takes at most ${MAX_MUSIC_SEGMENTS} windows`);
	return segments.map((s: { start_us?: unknown; duration_us?: unknown }, i) => {
		if (typeof s !== "object" || s === null || Array.isArray(s))
			throw new Error(`segments[${i}] must be {start_us, duration_us}`);
		for (const key of Object.keys(s))
			if (key !== "start_us" && key !== "duration_us")
				throw new Error(`segments[${i}] has unknown field "${key}"`);
		const { start_us, duration_us } = s;
		if (
			typeof start_us !== "number" ||
			!Number.isSafeInteger(start_us) ||
			start_us < 0
		)
			throw new Error(`segments[${i}].start_us must be a non-negative integer`);
		if (
			typeof duration_us !== "number" ||
			!Number.isSafeInteger(duration_us) ||
			duration_us <= 0 ||
			duration_us > windowUs
		)
			throw new Error(
				`segments[${i}].duration_us must be an integer from 1 to ${windowUs}`,
			);
		return { start_us, duration_us };
	});
}

/**
 * Where to listen when the caller names no windows: up to three windows of `windowUs` (12 s), each centered in
 * an equal part of the file, so they spread over the whole file without overlapping. A file shorter than two
 * windows gets one window, the whole file.
 */
export function defaultMusicSegments(
	durationUs: number,
	windowUs = DEFAULT_WINDOW_US,
): MusicSegment[] {
	if (!Number.isFinite(durationUs) || durationUs <= 0) return [];
	const count = Math.min(
		DEFAULT_WINDOW_COUNT,
		Math.max(1, Math.floor(durationUs / windowUs)),
	);
	const part = Math.floor(durationUs / count);
	const length = Math.min(windowUs, part);
	return Array.from({ length: count }, (_, i) => ({
		start_us: i * part + Math.floor((part - length) / 2),
		duration_us: length,
	}));
}

/** Checks a request before any program starts. Throws ProviderError `bad_request` (not retryable). */
export function checkMusicRequest(req: MusicRecognitionRequest): void {
	if (!isAbsolute(req.file))
		throw new ProviderError(
			"bad_request",
			`file must be an absolute path, got "${req.file}"`,
		);
	try {
		checkMusicSegments(req.segments, modelWindowUs(req.model));
	} catch (error) {
		throw new ProviderError("bad_request", (error as Error).message);
	}
}

const TRANSIENT = new Set(["network", "rate_limited"]);

/**
 * The program's result file as a MusicRecognitionResult. Shape: `{matches: [{start_us, duration_us, matched,
 * title?, artist?, url?, isrc?, provider_track_id?}]}`, one per requested window in order, or
 * `{error: {code: "network" | "rate_limited", message}}` when the service could not be reached (retryable).
 * Anything else is `bad_result`.
 */
export function readMusicResult(
	raw: unknown,
	segments: readonly MusicSegment[],
	provider: string,
): MusicRecognitionResult {
	const bad = (why: string) =>
		new ProviderError("bad_result", `${provider}: ${why}`);
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		throw bad("result is not an object");
	const r = raw as { matches?: unknown; error?: unknown };
	if (r.error !== undefined) {
		const e = r.error as { code?: unknown; message?: unknown } | null;
		if (typeof e !== "object" || e === null || typeof e.message !== "string")
			throw bad("error needs a message");
		if (typeof e.code === "string" && TRANSIENT.has(e.code))
			throw new ProviderError(e.code, `${provider}: ${e.message}`, true);
		throw new ProviderError("provider_failed", `${provider}: ${e.message}`);
	}
	if (!Array.isArray(r.matches) || r.matches.length !== segments.length)
		throw bad(`matches must list ${segments.length} windows`);
	const matches = r.matches.map((m: Record<string, unknown> | null, i) => {
		const seg = segments[i] as MusicSegment;
		if (
			typeof m !== "object" ||
			m === null ||
			m.start_us !== seg.start_us ||
			m.duration_us !== seg.duration_us
		)
			throw bad(`matches[${i}] is not the requested window`);
		if (typeof m.matched !== "boolean")
			throw bad(`matches[${i}].matched must be true or false`);
		if (!m.matched)
			return {
				start_us: seg.start_us,
				duration_us: seg.duration_us,
				matched: false,
			};
		const text = (key: string): string | undefined => {
			const v = m[key];
			if (v === undefined) return undefined;
			if (typeof v !== "string" || v === "")
				throw bad(`matches[${i}].${key} must be a non-empty string`);
			return v;
		};
		const title = text("title");
		if (title === undefined) throw bad(`matches[${i}] matched without a title`);
		const artist = text("artist");
		const url = text("url");
		const isrc = text("isrc");
		const id = text("provider_track_id");
		return {
			start_us: seg.start_us,
			duration_us: seg.duration_us,
			matched: true,
			title,
			...defined({ artist, url, isrc, provider_track_id: id }),
		};
	});
	return { matches };
}
