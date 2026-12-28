// The one WebCodecs picture source (#1347): the export page and the preview both decode an MP4 track through this class,
// so a frame index means the same frame in both. It owns what both need: presentation order and decode order (B-frames),
// seeking from keyframes, feeding ahead of the decoder (sample bytes may arrive by range), flushing only at the end of
// the stream, and rejecting a waiting request when the decoder fails or the source closes. Browser objects come in
// through `WebCodecsDeps`, so this module needs no DOM types.
import { keyframeAtOrBefore, type Mp4Track } from "./mp4.ts";
import { type SampleReader, wholeReader } from "./range-reader.ts";
import { quarterTurns, type TurnableFrame, turnFrame } from "./turn.ts";

/** A sample is the one shown at source time t when it starts at most this much after t (rounding of µs times). */
export const SLOP_US = 1000;

export interface DecodedFrame extends TurnableFrame {
	readonly timestamp: number;
	close(): void;
}

interface DecoderLike {
	readonly state: string;
	/** Samples given to the decoder that it has not taken yet. */
	readonly decodeQueueSize?: number;
	configure(config: {
		codec: string;
		description: Uint8Array;
		codedWidth: number;
		codedHeight: number;
		hardwareAcceleration: "no-preference";
		optimizeForLatency: boolean;
	}): void;
	decode(chunk: never): void;
	flush(): Promise<void>;
	close(): void;
}

/** The browser objects the source uses. */
export interface WebCodecsDeps<Canvas> {
	createDecoder(init: {
		output: (frame: DecodedFrame) => void;
		error: (error: unknown) => void;
	}): DecoderLike;
	createChunk(init: {
		type: "key" | "delta";
		timestamp: number;
		duration: number;
		data: Uint8Array;
	}): unknown;
	/** A new canvas of this size (for the upright copy of a turned clip). */
	makeCanvas(
		width: number,
		height: number,
	): Canvas & {
		width: number;
		height: number;
		getContext(kind: "2d"): never;
	};
	/** Turns a decoded frame into what the compositor draws (default: the frame, or its upright copy). */
	present?(frame: DecodedFrame, turns: number): unknown;
}

/** Which file a source reads: what a failure names. A file name, never a path. */
export interface SourceName {
	readonly file?: string;
	readonly asset_id?: string;
}

/**
 * Why a frame did not come (#2222, #1506):
 * `decoder_error` the decoder reported an error or refused a sample (its name and message are in `error`);
 * `read_failed` the sample's bytes could not be read, so the decoder never got them;
 * `deadline_exceeded` the decoder reported nothing and did not deliver the frame in time;
 * `flushed_without_frame` the decoder finished the stream without an error and the frame was not in its output;
 * `frame_released` the frame came and was freed before the request could take it.
 */
export type FrameFailureReason =
	| "decoder_error"
	| "read_failed"
	| "deadline_exceeded"
	| "flushed_without_frame"
	| "frame_released";

/**
 * What the source knew when a frame did not come. `frame` is the frame that was asked for. A decoder that stops may
 * have stopped at a later sample, since samples are fed ahead: look between `last_output_frame` and `next_sample`.
 * Times in µs are source times; `*_ms` are waits.
 */
export interface FrameFailureDetails extends SourceName {
	readonly step: "decode";
	readonly reason: FrameFailureReason;
	readonly codec: string;
	readonly width: number;
	readonly height: number;
	/** Presentation index of the frame, its start, and the time that was asked for. */
	readonly frame: number;
	readonly frame_time_us: number;
	readonly requested_us: number;
	/** The frame's sample in decode order, the keyframe decoding starts from, and how many samples the file has. */
	readonly sample: number;
	readonly keyframe_sample: number;
	readonly samples: number;
	/** The next sample to feed: every sample from where decoding started up to this one was given to the decoder. */
	readonly next_sample: number;
	readonly decoder_state: string;
	readonly decode_queue_size: number | null;
	/** The highest presentation index that came out since the decoder started (null: nothing came). */
	readonly last_output_frame: number | null;
	/** Decoded frames the source still holds open. */
	readonly frames_held: number;
	readonly flushed: boolean;
	/** Reading and feeding samples before the first wait, and the wait after it. */
	readonly feed_ms: number;
	readonly wait_ms: number;
	/** What the decoder, or the read, reported. */
	readonly error?: { readonly name: string; readonly message: string };
}

type DecoderNow = Pick<
	FrameFailureDetails,
	"decoder_state" | "decode_queue_size" | "frames_held"
>;

const REASON_TEXT: Record<FrameFailureReason, string> = {
	decoder_error: "the decoder reported an error",
	read_failed: "its data could not be read",
	deadline_exceeded:
		"the decoder did not deliver it in time and reported no error",
	flushed_without_frame:
		"the decoder finished the stream without it and reported no error",
	frame_released: "it was decoded but freed before it could be drawn",
};

/** A frame that could not be shown, with the reason and the decoder's state. `cause` is the original error, if any. */
export class FrameDecodeError extends Error {
	readonly code = "frame_not_decoded";
	/** The next request starts a fresh decoder. An output the decoder finished without a frame is not known to change. */
	readonly retryable: boolean;
	constructor(
		readonly details: FrameFailureDetails,
		cause?: unknown,
	) {
		const d = details;
		const where = [
			d.file,
			d.codec,
			`${d.width}x${d.height}`,
			`at ${(d.frame_time_us / 1e6).toFixed(3)} s`,
			`${d.next_sample} of ${d.samples} samples fed`,
			...(d.decode_queue_size === null
				? []
				: [`${d.decode_queue_size} waiting in the decoder`]),
			d.last_output_frame === null
				? "no frame came out"
				: `last frame out ${d.last_output_frame}`,
			`decoder ${d.decoder_state}`,
			...(d.reason === "deadline_exceeded"
				? [`waited ${(d.wait_ms / 1000).toFixed(1)} s`]
				: []),
		].filter(Boolean);
		const said = d.error
			? `: ${[d.error.name, d.error.message].filter(Boolean).join(": ")}`
			: "";
		super(
			`frame ${d.frame} was not decoded: ${REASON_TEXT[d.reason]}${said} (${where.join(", ")})${d.reason === "decoder_error" ? "; a retry does not help if the file is damaged" : ""}`,
			cause === undefined ? undefined : { cause },
		);
		this.name = "FrameDecodeError";
		this.retryable = d.reason !== "flushed_without_frame";
	}
}

/** An error's name and message as text, taken when it happens: a DOMException loses both when it is copied. */
function errorWords(error: unknown): { name: string; message: string } {
	const e = error as { name?: unknown; message?: unknown } | null | undefined;
	return {
		name: typeof e?.name === "string" ? e.name : "",
		message: typeof e?.message === "string" ? e.message : String(error),
	};
}

/** The request no longer matters: a seek, or the source closed. Not a failure of the file or the decoder. */
class SupersededError extends Error {}

/** The sample bytes could not be read. */
class ReadError extends Error {}

interface Waiter {
	resolve(): void;
	reject(error: unknown): void;
	rejectFlush?: (error: unknown) => void;
}

/** How long a request waits for the decoder before it feeds more samples (a hardware decoder may hold a frame). */
const WAIT_MS = 20;
/** How long a request waits for its frame in all, after its first samples were fed. */
const DEADLINE_MS = 5000;

export class WebCodecsFrameSource<Picture> {
	readonly decoder = "webcodecs";
	readonly reader: SampleReader;
	#dec: DecoderLike | undefined;
	readonly #frames = new Map<number, DecodedFrame>();
	readonly #shown = new Map<number, Picture | Promise<Picture>>();
	readonly #waiters = new Map<number, Set<Waiter>>();
	/** Presentation start of each sample in µs, by presentation index; decode index of each; and the inverse. */
	readonly #ptsUs: number[];
	readonly #decodeIndex: number[];
	#nextFeed = 0;
	#outputMax = -1;
	#flushed = false;
	#error: unknown;
	/** The decoder's state when it reported `#error`: closing it afterwards empties its queue. */
	#atError: DecoderNow | undefined;
	#keepFrom = 0;
	#generation = 0;
	#closed = false;

	constructor(
		private readonly track: Mp4Track,
		data: Uint8Array | SampleReader,
		private readonly lookahead: number,
		private readonly deps: WebCodecsDeps<unknown>,
		private readonly name: SourceName = {},
	) {
		this.reader = data instanceof Uint8Array ? wholeReader(data) : data;
		const ts = track.timescale;
		const order = track.samples
			.map((s, i) => ({ i, cts: s.cts }))
			.sort((a, b) => a.cts - b.cts);
		this.#ptsUs = order.map((o) => (o.cts * 1e6) / ts);
		this.#decodeIndex = order.map((o) => o.i);
	}

	/** Presentation index of the sample shown at source time `sourceUs`. */
	indexAt(sourceUs: number): number {
		let lo = 0;
		let hi = this.#ptsUs.length - 1;
		let best = 0;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if ((this.#ptsUs[mid] as number) <= sourceUs + SLOP_US) {
				best = mid;
				lo = mid + 1;
			} else hi = mid - 1;
		}
		return best;
	}

	#rejectPending(error: unknown): void {
		for (const waiters of this.#waiters.values())
			for (const w of waiters) {
				w.reject(error);
				w.rejectFlush?.(error);
			}
		this.#waiters.clear();
	}

	#closeDecoder(): void {
		if (this.#dec && this.#dec.state !== "closed") this.#dec.close();
	}

	/** Throws when a seek or `close` came after this generation of the decoder. */
	#requireCurrent(generation: number): void {
		if (generation !== this.#generation || this.#closed)
			throw new SupersededError("the pending video frame was superseded");
	}

	#dropFrames(): void {
		for (const f of this.#frames.values()) f.close();
		this.#frames.clear();
		this.#shown.clear();
	}

	#reset(): void {
		this.#rejectPending(
			new SupersededError("the pending video frame was superseded by a seek"),
		);
		const generation = ++this.#generation;
		this.#error = undefined;
		this.#atError = undefined;
		this.#closeDecoder();
		this.#dropFrames();
		this.#dec = this.deps.createDecoder({
			output: (frame) => {
				if (generation !== this.#generation || this.#closed) {
					frame.close();
					return;
				}
				const p = this.indexAt(frame.timestamp);
				this.#outputMax = Math.max(this.#outputMax, p);
				if (p < this.#keepFrom && !this.#waiters.has(p)) {
					frame.close();
					return;
				}
				this.#frames.get(p)?.close();
				this.#shown.delete(p);
				this.#frames.set(p, frame);
				for (const w of this.#waiters.get(p) ?? []) w.resolve();
			},
			error: (e) => {
				if (generation !== this.#generation) return;
				this.#error = e;
				this.#atError = this.#decoderNow();
				this.#rejectPending(e);
			},
		});
		this.#dec.configure({
			codec: this.track.codec,
			description: this.track.description,
			codedWidth: this.track.width,
			codedHeight: this.track.height,
			hardwareAcceleration: "no-preference",
			optimizeForLatency: true,
		});
		this.#nextFeed = 0;
		this.#outputMax = -1;
		this.#flushed = false;
	}

	/** Decodes samples up to `upTo` (decode order). Sample bytes may come by range, so this can wait for them. */
	async #feed(upTo: number): Promise<void> {
		const s = this.track.samples;
		const end = Math.min(upTo, s.length - 1);
		const ts = this.track.timescale;
		const generation = this.#generation;
		while (this.#nextFeed <= end) {
			const at = this.#nextFeed;
			const x = s[at];
			const dec = this.#dec;
			if (!x || !dec) break;
			const last = s[Math.min(s.length - 1, at + this.lookahead + 1)] ?? x;
			this.reader.prefetch?.(x.offset, last.offset + last.size - x.offset);
			let data: Uint8Array;
			try {
				const got = this.reader.read(x.offset, x.size);
				data = got instanceof Uint8Array ? got : await got;
			} catch (error) {
				throw new ReadError(errorWords(error).message, { cause: error });
			}
			// a seek or close while the bytes were coming: this feed belongs to a decoder that is gone
			if (
				generation !== this.#generation ||
				this.#closed ||
				this.#nextFeed !== at
			)
				return;
			dec.decode(
				this.deps.createChunk({
					type: x.key ? "key" : "delta",
					timestamp: Math.round((x.cts * 1e6) / ts),
					duration: Math.round((x.duration * 1e6) / ts),
					data,
				}) as never,
			);
			this.#nextFeed = at + 1;
		}
	}

	/** The frame as the person sees it: turned by the track's display matrix when it has one. */
	#present(p: number, frame: DecodedFrame): Picture | Promise<Picture> {
		const turns = quarterTurns(this.track.rotation);
		const known = this.#shown.get(p);
		if (known !== undefined) return known;
		const generation = this.#generation;
		const present = this.deps.present
			? this.deps.present(frame, turns)
			: turns === 0
				? frame
				: turnFrame(
						frame,
						turns,
						(w, h) => this.deps.makeCanvas(w, h) as never,
					);
		if (!(present instanceof Promise)) {
			if (present !== (frame as unknown))
				this.#shown.set(p, present as Picture);
			return present as Picture;
		}
		let pending: Promise<Picture>;
		pending = present
			.then((picture) => {
				if (
					this.#closed ||
					generation !== this.#generation ||
					this.#frames.get(p) !== frame
				)
					throw new SupersededError("the pending video frame was superseded");
				this.#shown.set(p, picture as Picture);
				return picture as Picture;
			})
			.catch((error: unknown) => {
				if (this.#shown.get(p) === pending) this.#shown.delete(p);
				throw error;
			});
		this.#shown.set(p, pending);
		return pending;
	}

	/**
	 * Reported once for the frame that met it; the next request starts a fresh decoder, because an error such as a GPU
	 * process restart or a reclaimed codec is often gone by then (#1305).
	 */
	#failWithDecoderError(): never {
		const error = this.#error;
		this.#error = undefined;
		this.#closeDecoder();
		this.#dec = undefined;
		this.#dropFrames();
		throw error;
	}

	/**
	 * The frame shown at `sourceUs`. Rejects with `FrameDecodeError` when it cannot be had, and with a plain error when
	 * a seek or `close` made the request pointless.
	 */
	async picture(sourceUs: number): Promise<Picture> {
		const timing = { start: performance.now(), fed: 0 };
		let found: { shown: Picture | Promise<Picture> };
		try {
			found = await this.#find(sourceUs, timing);
		} catch (error) {
			if (error instanceof SupersededError || error instanceof FrameDecodeError)
				throw error;
			const read = error instanceof ReadError;
			// the reader was told to stop: nothing failed
			if (read && errorWords(error.cause).name === "AbortError")
				throw error.cause;
			throw this.#failure(
				read ? "read_failed" : "decoder_error",
				sourceUs,
				timing,
				read ? error.cause : error,
			);
		}
		return found.shown;
	}

	/** The frame's picture in a box, so that a failure to turn or copy the frame is not taken for a decode failure. */
	#shownOf(
		p: number,
		frame: DecodedFrame,
	): { shown: Picture | Promise<Picture> } {
		try {
			return { shown: this.#present(p, frame) };
		} catch (error) {
			return { shown: Promise.reject(error) };
		}
	}

	#failure(
		reason: FrameFailureReason,
		sourceUs: number,
		timing: { readonly start: number; readonly fed: number },
		cause?: unknown,
	): FrameDecodeError {
		const now = performance.now();
		const frame = this.indexAt(sourceUs);
		const sample = this.#decodeIndex[frame] ?? 0;
		return new FrameDecodeError(
			{
				step: "decode",
				reason,
				...this.name,
				codec: this.track.codec,
				width: this.track.width,
				height: this.track.height,
				frame,
				frame_time_us: Math.round(this.#ptsUs[frame] ?? 0),
				requested_us: Math.round(sourceUs),
				sample,
				keyframe_sample: keyframeAtOrBefore(this.track.samples, sample),
				samples: this.track.samples.length,
				next_sample: this.#nextFeed,
				...((reason === "decoder_error" ? this.#atError : undefined) ??
					this.#decoderNow()),
				last_output_frame: this.#outputMax < 0 ? null : this.#outputMax,
				flushed: this.#flushed,
				feed_ms: Math.round((timing.fed || now) - timing.start),
				wait_ms: timing.fed ? Math.round(now - timing.fed) : 0,
				...(cause === undefined ? {} : { error: errorWords(cause) }),
			},
			cause,
		);
	}

	#decoderNow(): DecoderNow {
		return {
			decoder_state: this.#dec?.state ?? "none",
			decode_queue_size: this.#dec?.decodeQueueSize ?? null,
			frames_held: this.#frames.size,
		};
	}

	async #find(
		sourceUs: number,
		timing: { readonly start: number; fed: number },
	): Promise<{ shown: Picture | Promise<Picture> }> {
		if (this.#closed) throw new SupersededError("the video source was closed");
		if (this.#error) this.#failWithDecoderError();
		const p = this.indexAt(sourceUs);
		const have = this.#frames.get(p);
		if (have) return this.#shownOf(p, have);
		const d = this.#decodeIndex[p] as number;
		const key = keyframeAtOrBefore(this.track.samples, d);
		const passed = p <= this.#outputMax; // decoded already and released
		const jump = key > this.#nextFeed; // a later keyframe is closer than decoding forward
		if (!this.#dec || passed || jump || this.#flushed) {
			this.#reset();
			this.#nextFeed = key;
			// nothing before the requested frame is wanted: an old release point (after a seek back) would close the
			// frames after it as they come and force another decode from the keyframe (#1305)
			this.#keepFrom = p;
		}
		const generation = this.#generation;
		const decoder = this.#dec as DecoderLike;
		let waiter: Waiter | undefined;
		const ready = new Promise<void>((resolve, reject) => {
			waiter = { resolve, reject };
			const set = this.#waiters.get(p) ?? new Set();
			this.#waiters.set(p, set.add(waiter));
		});
		// the feed below may wait for bytes: a rejection that arrives meanwhile is handled when the race starts
		ready.catch(() => {});
		const check = () => {
			if (this.#error) this.#failWithDecoderError();
			this.#requireCurrent(generation);
		};
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await this.#feed(d + this.lookahead);
			timing.fed = performance.now();
			check();
			const last = this.track.samples.length - 1;
			const deadline = timing.fed + DEADLINE_MS;
			let ended: FrameFailureReason = "frame_released";
			for (;;) {
				const timeout = new Promise<"timeout">((resolve) => {
					timer = setTimeout(() => resolve("timeout"), WAIT_MS);
				});
				if ((await Promise.race([ready, timeout])) !== "timeout") break;
				check();
				if (performance.now() > deadline) {
					ended = "deadline_exceeded";
					break;
				}
				// A hardware decoder can hold a frame until more input arrives. While samples remain, feed more instead
				// of flushing: a flush ends the stream, so the next frame would decode again from the keyframe (#1145).
				if (this.#nextFeed <= last) {
					await this.#feed(this.#nextFeed + this.lookahead);
					continue;
				}
				const failure = new Promise<never>((_, reject) => {
					if (waiter) waiter.rejectFlush = reject;
				});
				await Promise.race([decoder.flush(), failure]);
				this.#requireCurrent(generation);
				// flush has delivered all decoder output; awaiting a missing event here would block every later request
				this.#flushed = true;
				ended = "flushed_without_frame";
				break;
			}
			check();
			const f = this.#frames.get(p);
			if (!f) throw this.#failure(ended, sourceUs, timing);
			return this.#shownOf(p, f);
		} finally {
			if (timer !== undefined) clearTimeout(timer);
			const set = this.#waiters.get(p);
			if (waiter) set?.delete(waiter);
			if (set?.size === 0) this.#waiters.delete(p);
		}
	}

	/** Frees the frames before `keepFromUs` (called after a frame is drawn). */
	release(keepFromUs: number): void {
		this.#keepFrom = this.indexAt(keepFromUs);
		for (const [k, f] of this.#frames)
			if (k < this.#keepFrom) {
				f.close();
				this.#frames.delete(k);
				this.#shown.delete(k);
			}
	}

	close(): void {
		this.#closed = true;
		this.#generation++;
		this.#rejectPending(new SupersededError("the video source was closed"));
		this.#closeDecoder();
		this.#dropFrames();
		this.#waiters.clear();
	}
}
