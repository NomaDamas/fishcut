// Playing a span compare (glossary 구간 비교, #904): the reference player plays the span note's range and the
// timeline playhead plays the same length from the chosen timeline start, together. The reference player is the
// clock: on every frame the timeline is put back on it when it drifts, and when the reference reaches the span's
// end both stop on their range ends. Nothing here edits the document; it only drives two players.

/** The reference player (an HTMLVideoElement in the panel). */
export interface SpanMedia {
	currentUs(): number;
	seekUs(us: number): void;
	play(): Promise<void>;
	pause(): void;
	ended(): boolean;
}

/** The timeline's playhead (features/playback Playback). */
export interface SpanTimeline {
	readonly state: {
		readonly playing: boolean;
		readonly time_us: number;
		readonly duration_us: number;
	};
	seek(us: number): void;
	play(): void;
	pause(): void;
}

export interface SpanFrames {
	frame(callback: () => void): number;
	cancel(handle: number): void;
}

export interface SpanRanges {
	/** The span note's range on the reference. */
	readonly referenceStartUs: number;
	readonly referenceEndUs: number;
	/** Where the same length starts on the timeline. */
	readonly timelineStartUs: number;
}

/** How far the timeline may drift from the reference clock before it is put back, µs. */
export const SPAN_DRIFT_US = 50_000;

const browserFrames: SpanFrames = {
	frame: (cb) => requestAnimationFrame(cb),
	cancel: (h) => cancelAnimationFrame(h),
};

export class SpanPlay {
	#handle: number | undefined;
	#ranges: SpanRanges | undefined;
	#playing = false;
	readonly #listeners = new Set<(playing: boolean) => void>();

	constructor(
		private readonly media: SpanMedia,
		private readonly timeline: SpanTimeline,
		private readonly frames: SpanFrames = browserFrames,
	) {}

	get playing(): boolean {
		return this.#playing;
	}

	/** Called with `playing` whenever playing starts or stops. */
	subscribe(listener: (playing: boolean) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Both players to their range starts, then both play. Rejects when the reference player cannot play. */
	async start(ranges: SpanRanges): Promise<void> {
		this.#cancel();
		this.#ranges = ranges;
		this.media.pause();
		this.timeline.pause();
		this.media.seekUs(ranges.referenceStartUs);
		this.timeline.seek(ranges.timelineStartUs);
		this.#set(true);
		try {
			await this.media.play();
		} catch (error) {
			this.stop();
			throw error;
		}
		if (!this.#playing) return;
		// a timeline that ends before the range start has nothing to play there (Playback would restart from 0)
		if (ranges.timelineStartUs < this.timeline.state.duration_us)
			this.timeline.play();
		this.#loop();
	}

	/** Both players stop where they are. One that is not running leaves the timeline to whoever plays it. */
	stop(): void {
		if (!this.#playing) return;
		this.#cancel();
		this.media.pause();
		this.timeline.pause();
		this.#set(false);
	}

	dispose(): void {
		this.#cancel();
		this.#listeners.clear();
	}

	/** One frame of the clock; exposed for tests (the browser calls it through requestAnimationFrame). */
	tick(): void {
		const r = this.#ranges;
		if (!r || !this.#playing) return;
		const refUs = this.media.currentUs();
		const length = r.referenceEndUs - r.referenceStartUs;
		if (refUs >= r.referenceEndUs || this.media.ended()) {
			this.#cancel();
			this.media.pause();
			this.timeline.pause();
			this.media.seekUs(r.referenceEndUs);
			this.timeline.seek(r.timelineStartUs + length);
			this.#set(false);
			return;
		}
		const expected =
			r.timelineStartUs + Math.max(0, refUs - r.referenceStartUs);
		const s = this.timeline.state;
		if (
			s.playing &&
			expected < s.duration_us &&
			Math.abs(s.time_us - expected) > SPAN_DRIFT_US
		)
			this.timeline.seek(expected);
		this.#loop();
	}

	#loop(): void {
		this.#handle = this.frames.frame(() => {
			this.#handle = undefined;
			this.tick();
		});
	}

	#cancel(): void {
		if (this.#handle !== undefined) this.frames.cancel(this.#handle);
		this.#handle = undefined;
	}

	#set(playing: boolean): void {
		if (this.#playing === playing) return;
		this.#playing = playing;
		for (const l of this.#listeners) l(playing);
	}
}

/** The reference player of a `<video>` element, in µs. */
export function videoMedia(video: HTMLVideoElement): SpanMedia {
	return {
		currentUs: () => Math.round(video.currentTime * 1e6),
		seekUs: (us) => {
			video.currentTime = us / 1e6;
		},
		play: () => video.play(),
		pause: () => video.pause(),
		ended: () => video.ended,
	};
}
