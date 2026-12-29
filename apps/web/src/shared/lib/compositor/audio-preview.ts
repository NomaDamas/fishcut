// Preview sound: the planner's audio plan through core's one mix point (AudioMixer, the same true-peak limiter
// export uses), played with WebAudio. Assets that sound are decoded once with decodeAudioData at the
// context's rate. While playing, mixed chunks are scheduled back to back a little ahead of the context clock, so
// the mix is sample-continuous; a seek, a pause or a new document starts a fresh mixer at the playhead.
// The picture follows the page's wall clock (features/playback) and the sound the audio clock; both start at the
// same playhead, so they drift only by the two clocks' difference over one play.

import type { Asset, VideoDocument } from "@fishcut/core/document";
import {
	AudioMixer,
	type AudioPlanSource,
	expandCompounds,
	type PcmBuffer,
	Planner,
	sampleAtOrAfterUs,
	sounds,
	withMeasuredLoudness,
	withRelativeLoudness,
} from "@fishcut/core/planner";
import { audioDuckingForDocument } from "@fishcut/core/templates/audio-mix";
import { errorKind, withKind } from "../media-failure.ts";
import { checkPreviewAbort, waitForPreview } from "./preview-wait.ts";

/** Seconds of sound mixed and scheduled ahead of the context clock. */
const AHEAD_S = 0.4;
/** Samples per scheduled chunk at 48 kHz (about 85 ms). */
const CHUNK = 4096;
// A blocked OS audio route must not keep the browser suspended indefinitely.
const AUDIO_START_WAIT_MS = 1500;

export type AudioPreload = "all" | "none";

export interface AudioPreviewStats {
	/** Samples scheduled since the last start. */
	scheduled: number;
	/** Largest absolute sample scheduled since the last start (0 = silence). */
	peak: number;
	/** Sounding assets decoded so far. */
	decoded: number;
}

/** The daemon's answer for a sound that did not come. */
class HttpError extends Error {
	constructor(status: number) {
		super(`HTTP ${status}`);
	}
}

function sourceKey(m: Asset): string {
	return `${m.id}|${m.source?.root}|${m.source?.path}|${m.source?.sha256}`;
}

export class AudioPreview {
	#ctx: AudioContext | undefined;
	/** Every sample goes through it on the way to the device: 0 while the timeline is quiet. */
	#out: GainNode | undefined;
	#quiet = false;
	#playAbort?: AbortController;
	readonly #retrySources = new Set<string>();
	readonly #pcm = new Map<string, PcmBuffer>();
	readonly #loading = new Map<string, Promise<void>>();
	readonly #controllers = new Map<string, AbortController>();
	#activeKeys = new Set<string>();
	#preload: AudioPreload = "all";
	#generation = 0;
	#disposed = false;
	/** asset id -> source key of the current document. */
	#keys = new Map<string, string>();
	#plans: AudioPlanSource | undefined;
	#doc: VideoDocument | undefined;
	#mixer: AudioMixer | undefined;
	#timer: ReturnType<typeof setInterval> | undefined;
	#nodes: AudioBufferSourceNode[] = [];
	/** Context time where the next chunk starts. */
	#nextAt = 0;
	#playing = false;
	/** Peak of each scheduled chunk per channel, oldest first, for the 음량 막대 (dropped once played). */
	#peaks: { at: number; end: number; l: number; r: number }[] = [];
	readonly stats: AudioPreviewStats = { scheduled: 0, peak: 0, decoded: 0 };

	constructor(
		private readonly mediaUrl: (assetId: string) => string,
		private readonly onStats?: (s: AudioPreviewStats) => void,
		/** Told why some sound does not play, and null once all of it does again. The picture plays on either way. */
		private readonly onProblem?: (problem: string | null) => void,
	) {}

	/** source key -> why its sound is missing. */
	readonly #unread = new Map<string, string>();
	/** Why the last start made no sound at all. */
	#silent: string | null = null;
	#told: string | null = null;

	#tell(): void {
		const [first] = this.#unread.values();
		const more = this.#unread.size > 1 ? ` 외 ${this.#unread.size - 1}개` : "";
		const problem =
			this.#silent ??
			(first === undefined ? null : `소리를 읽지 못했습니다: ${first}${more}`);
		if (problem === this.#told || this.#disposed) return;
		this.#told = problem;
		this.onProblem?.(problem);
	}

	get playing(): boolean {
		return this.#playing;
	}

	/** The document to sound and the planner of it. `none` defers transfers until playback needs them. */
	setDocument(
		doc: VideoDocument,
		plans: AudioPlanSource,
		timeUs = 0,
		preload: AudioPreload = "all",
	): void {
		if (this.#disposed) return;
		this.#generation++;
		this.#plans = plans;
		this.#doc = doc;
		this.#preload = preload;
		// a 복합 조각's inner 조각 sound too (core planner compound.ts)
		const referenced = new Map<string, number>();
		for (const track of expandCompounds(doc).tracks) {
			if (track.muted) continue;
			for (const segment of track.segments) {
				const delay =
					segment.at_us + segment.duration_us <= timeUs
						? Infinity
						: Math.max(0, segment.at_us - timeUs);
				referenced.set(
					segment.asset_id,
					Math.min(delay, referenced.get(segment.asset_id) ?? Infinity),
				);
			}
		}
		const assets = doc.assets.filter(
			(m) => referenced.has(m.id) && sounds(m) && m.source,
		);
		this.#keys = new Map(assets.map((m) => [m.id, sourceKey(m)]));
		this.#activeKeys = new Set(this.#keys.values());
		for (const key of this.#pcm.keys())
			if (!this.#activeKeys.has(key)) this.#pcm.delete(key);
		for (const key of this.#controllers.keys())
			if (!this.#activeKeys.has(key)) this.#dropLoad(key);
		for (const key of this.#unread.keys())
			if (!this.#activeKeys.has(key)) this.#unread.delete(key);
		this.#tell();
		this.stats.decoded = this.#pcm.size;

		if (!this.#keys.size || typeof AudioContext === "undefined") return;
		if (preload === "all") {
			// Start transfers before opening the device (synchronous in Chromium).
			// Later sounds still preload even if an earlier request stalls.
			const order = (m: Asset) => referenced.get(m.id) ?? Infinity;
			this.#decodeAll(
				assets.sort((a, b) => order(a) - order(b)),
				referenced,
			);
			this.#context();
		}
	}

	#dropLoad(key: string): void {
		this.#controllers.get(key)?.abort();
		this.#controllers.delete(key);
		this.#loading.delete(key);
	}

	#decodeAll(
		assets: readonly Asset[],
		delays?: ReadonlyMap<string, number>,
	): void {
		for (const m of assets) {
			if (!sounds(m) || !m.source) continue;
			const key = sourceKey(m);
			if (
				(!delays && !this.#retrySources.has(key)) ||
				!this.#activeKeys.has(key) ||
				this.#pcm.has(key) ||
				this.#loading.has(key)
			)
				continue;
			this.#retrySources.delete(key);
			const controller = new AbortController();
			this.#controllers.set(key, controller);
			// Removed sources abort here too.
			const unwanted = () =>
				controller.signal.aborted ||
				this.#disposed ||
				!this.#activeKeys.has(key);
			// `?sound=1`: the daemon serves the original (or a lossless audio copy of a huge file), never the sound-less
			// picture copy of a ProRes file (#1305)
			const pending = fetch(`${this.mediaUrl(m.id)}?sound=1`, {
				credentials: "same-origin",
				priority:
					!delays || (delays.get(m.id) ?? Infinity) <= AHEAD_S * 1e6
						? "high"
						: "auto",
				signal: controller.signal,
			})
				.then((r) => {
					if (!r.ok) throw new HttpError(r.status);
					return r.arrayBuffer();
				})
				.then((bytes) => {
					if (controller.signal.aborted || this.#disposed) return undefined;
					return this.#ctx?.decodeAudioData(bytes);
				})
				.then((buf) => {
					if (!buf || unwanted()) return;
					const channels: Float32Array[] = [];
					for (let c = 0; c < buf.numberOfChannels; c++)
						channels.push(buf.getChannelData(c));
					this.#pcm.set(key, { sample_rate: buf.sampleRate, channels });
					this.#unread.delete(key);
					this.#tell();
					this.stats.decoded = this.#pcm.size;
					this.onStats?.(this.stats);
				})
				.catch((error) => {
					// The picture still plays.
					if (unwanted()) return;
					// a video that was never read may have no sound at all: only one that says it has is missing it
					if (m.kind === "video" && m.props.has_audio !== true) return;
					const why =
						error instanceof HttpError
							? error.message
							: (errorKind(error) ?? "원인 미확인");
					this.#unread.set(key, `${m.name ?? m.id} (${why})`);
					this.#tell();
				})
				.finally(() => {
					if (this.#loading.get(key) === pending) {
						this.#loading.delete(key);
						this.#controllers.delete(key);
					}
				});
			this.#loading.set(key, pending);
		}
	}

	#context(): AudioContext | undefined {
		if (!this.#ctx && typeof AudioContext !== "undefined") {
			try {
				const ctx = new AudioContext({ latencyHint: "interactive" });
				this.#out = ctx.createGain();
				this.#out.gain.value = this.#quiet ? 0 : 1;
				this.#out.connect(ctx.destination);
				this.#ctx = ctx;
			} catch (error) {
				/* The picture remains available when the OS cannot allocate an audio device. */
				if (this.#keys.size > 0) {
					this.#silent = withKind("소리 장치를 열지 못했습니다", error);
					this.#tell();
				}
			}
		}
		return this.#ctx;
	}
	/**
	 * 같이 보기 (#2543): the reference's sound is the one heard. The mix goes on without a sound, so turning it back on
	 * is heard at once and in its place.
	 */
	setQuiet(quiet: boolean): void {
		this.#quiet = quiet;
		if (this.#out) this.#out.gain.value = quiet ? 0 : 1;
	}

	/** Call from the tap itself: WebKit checks activation at resume(), before the first await. */
	async unlock(signal?: AbortSignal): Promise<void> {
		if (this.#disposed || typeof AudioContext === "undefined") return;
		if (this.#doc && !this.#keys.size) return;
		checkPreviewAbort(signal);
		try {
			const ctx = this.#context();
			if (!ctx) return;
			if (ctx.state !== "running")
				await waitForPreview(ctx.resume(), signal, AUDIO_START_WAIT_MS);
		} catch {
			checkPreviewAbort(signal);
		}
	}

	/** Wait for the sources needed at this playhead. Unreadable tracks settle as silence; a stalled transfer can be retried. */
	async readyAt(timeUs: number, signal: AbortSignal): Promise<void> {
		checkPreviewAbort(signal);
		if (!this.#ctx || !this.#plans) return;
		const rate = this.#ctx.sampleRate;
		const start = sampleAtOrAfterUs(Math.max(0, Math.round(timeUs)), rate);

		if (this.#doc && this.#retrySources.size) this.#decodeAll(this.#doc.assets);
		const voices = this.#plans.audioBlock(start, 1, rate).voices;
		const sources = new Set(voices.map((voice) => voice.source));
		// When currently audible music is normalized relative to narration, its
		// gain also depends on narration measurements, including later narration.
		const doc = this.#doc;
		const ducking = doc && audioDuckingForDocument(doc);
		if (
			doc &&
			ducking &&
			voices.some((voice) =>
				ducking.target_segment_ids.includes(voice.segment_id),
			)
		) {
			const refs = new Set(ducking.reference_segment_ids);
			for (const track of doc.tracks)
				for (const segment of track.segments)
					if (
						refs.has(segment.id) &&
						typeof segment.props.loudness_source_lufs !== "number"
					)
						sources.add(segment.asset_id);
		}
		const pending = new Map<string, Promise<void>>();
		if (this.#preload !== "all" && this.#doc) {
			const needed = this.#doc.assets.filter((m) => sources.has(m.id));
			this.#decodeAll(needed, new Map(needed.map((m) => [m.id, 0] as const)));
		}
		for (const source of sources) {
			const key = this.#keys.get(source);
			if (!key) continue;
			const load = this.#loading.get(key);
			if (load) pending.set(key, load);
		}
		if (!pending.size) return;
		try {
			await waitForPreview(Promise.all(pending.values()), signal, 12_000);
		} catch (error) {
			if (
				!signal.aborted &&
				error instanceof DOMException &&
				error.name === "TimeoutError"
			) {
				for (const [key, load] of pending) {
					if (this.#loading.get(key) !== load) continue;
					this.#dropLoad(key);
					this.#retrySources.add(key);
				}
			}
			throw error;
		}
	}

	/** Start sounding at timeline time `fromUs` (creates the AudioContext on the first call: a user gesture). */
	async play(fromUs: number, currentTimeUs?: () => number): Promise<void> {
		this.stop();
		const generation = this.#generation;
		const ctx = this.#ctx;
		if (!ctx || this.#disposed || !this.#plans || !this.#keys.size) return;
		this.#playing = true;
		this.#silent = null;
		const abort = new AbortController();
		this.#playAbort = abort;
		try {
			if (ctx.state !== "running") await this.unlock(abort.signal);
			await this.readyAt(fromUs, abort.signal);
		} catch (error) {
			// a stop or a newer start moved the generation on: nothing failed
			if (generation === this.#generation) {
				this.stop();
				this.#silent = withKind("소리 없이 재생합니다", error);
				this.#tell();
			}
			return;
		}
		if (generation !== this.#generation || this.#disposed) return;
		if (ctx.state !== "running") {
			this.stop();
			if (this.#keys.size > 0)
				this.#silent = "소리 장치가 열리지 않아 소리 없이 재생합니다";
			this.#tell();
			return;
		}
		this.#tell();
		const plans = this.#plans;
		const keys = this.#keys;

		const rate = ctx.sampleRate;
		const lookup = (id: string) => {
			const key = keys.get(id);
			return key ? this.#pcm.get(key) : undefined;
		};
		// 음량 맞춤: the same measurement the export takes before it plans the mix (one mix, one sound)
		const doc = this.#doc;
		const ducking = doc ? audioDuckingForDocument(doc) : undefined;
		let measuredCount = -1;
		let previewPlans = plans;
		// A late decode can change relative BGM gain and normalization. Replan future
		// blocks as PCM arrives; leave the mixer cursor, limiter and queued nodes intact.
		const measuredPlans: AudioPlanSource = {
			audioBlock: (start, length, sampleRate) => {
				if (doc && measuredCount !== this.#pcm.size) {
					measuredCount = this.#pcm.size;
					const relative = withRelativeLoudness(doc, lookup, ducking);
					const measured = withMeasuredLoudness(relative, lookup);
					previewPlans =
						measured !== doc || ducking
							? new Planner(measured, {
									sample_rate: rate,
									...(ducking ? { ducking } : {}),
								})
							: plans;
				}
				const block = previewPlans.audioBlock(start, length, sampleRate);
				if (this.#preload !== "all" && doc) {
					const needed = doc.assets.filter((m) =>
						block.voices.some((voice) => voice.source === m.id),
					);
					this.#decodeAll(
						needed,
						new Map(needed.map((m) => [m.id, 0] as const)),
					);
				}
				return block;
			},
		};
		this.#mixer = new AudioMixer(measuredPlans, lookup, {
			sample_rate: rate,
			channels: 2,
		});
		// Loading may finish well after playback moved. The caller owns the timeline clock; sample it only after awaits.
		const startUs = currentTimeUs ? currentTimeUs() : fromUs;
		this.#mixer.seek(sampleAtOrAfterUs(Math.max(0, Math.round(startUs)), rate));
		this.stats.scheduled = 0;
		this.stats.peak = 0;
		this.#playing = true;
		this.#nextAt = ctx.currentTime + 0.03;
		this.#fill();
		this.#timer = setInterval(() => this.#fill(), 50);
	}

	#fill(): void {
		const ctx = this.#ctx;
		const out = this.#out;
		const mixer = this.#mixer;
		if (!ctx || !out || !mixer || !this.#playing) return;
		while (this.#nextAt < ctx.currentTime + AHEAD_S) {
			const [l, r] = mixer.read(CHUNK);
			if (!l || !r) return;
			const buf = ctx.createBuffer(2, CHUNK, mixer.sample_rate);
			buf.copyToChannel(l as Float32Array<ArrayBuffer>, 0);
			buf.copyToChannel(r as Float32Array<ArrayBuffer>, 1);
			let pl = 0;
			let pr = 0;
			for (let i = 0; i < CHUNK; i++) {
				pl = Math.max(pl, Math.abs(l[i] ?? 0));
				pr = Math.max(pr, Math.abs(r[i] ?? 0));
			}
			this.stats.peak = Math.max(this.stats.peak, pl, pr);
			this.#peaks.push({
				at: this.#nextAt,
				end: this.#nextAt + CHUNK / mixer.sample_rate,
				l: pl,
				r: pr,
			});
			const node = ctx.createBufferSource();
			node.buffer = buf;
			node.connect(out);
			node.start(this.#nextAt);
			node.onended = () => {
				this.#nodes = this.#nodes.filter((n) => n !== node);
			};
			this.#nodes.push(node);
			this.#nextAt += CHUNK / mixer.sample_rate;
			this.stats.scheduled += CHUNK;
		}
		this.onStats?.(this.stats);
	}

	/**
	 * The 음량 막대's reading: the peak (0..1) of the chunk sounding now, per channel; 0 when nothing sounds. Chunks
	 * already played are dropped. A quiet timeline reads 0.
	 */
	level(): { l: number; r: number } {
		const now = this.#ctx?.currentTime ?? 0;
		while (this.#peaks.length > 0 && (this.#peaks[0]?.end ?? 0) <= now)
			this.#peaks.shift();
		const p = this.#playing ? this.#peaks[0] : undefined;
		return p && p.at <= now && !this.#quiet
			? { l: p.l, r: p.r }
			: { l: 0, r: 0 };
	}

	stop(): void {
		this.#generation++;
		this.#playAbort?.abort();
		this.#playing = false;
		this.#peaks = [];
		if (this.#timer !== undefined) clearInterval(this.#timer);
		this.#timer = undefined;
		for (const n of this.#nodes) {
			try {
				n.stop();
			} catch {}
		}
		this.#nodes = [];
		this.#mixer = undefined;
	}

	dispose(): void {
		this.#disposed = true;
		this.stop();
		for (const controller of this.#controllers.values()) controller.abort();
		this.#controllers.clear();
		this.#loading.clear();
		this.#retrySources.clear();
		this.#pcm.clear();
		this.#keys.clear();
		this.#activeKeys.clear();
		this.stats.decoded = 0;
		void this.#ctx?.close().catch(() => {});
		this.#ctx = undefined;
		this.#out = undefined;
	}
}
