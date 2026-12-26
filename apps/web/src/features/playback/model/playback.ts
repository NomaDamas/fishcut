// The playhead: where the timeline is and whether it runs. Pure view state (the document never stores it).
// While playing, a frame loop moves the time from a wall-clock anchor, so the playhead keeps real time even when
// the preview drops frames. Reaching the end pauses on the end. 훑기 (CapCut식 hover scrub): while the pointer rests
// over the timeline, `scrub_us` is the time under it and the preview shows that frame; the playhead stays.
// Something else may run along with the timeline (같이 보기, #2543: a reference beside the preview). There is still one
// run: play, pause and every seek below move both. A companion longer than the timeline makes the run go on past the
// timeline's end; the playhead then rests on that end and `past_us` counts on.
import { Store } from "@/shared/lib";

export interface PlaybackState {
	playing: boolean;
	preparing: boolean;
	/** Timeline time, µs (integer). */
	time_us: number;
	duration_us: number;
	/** 훑기: the time under the pointer over the timeline (the preview shows it), or null. Never while playing. */
	scrub_us: number | null;
	/** Where the run ends: the timeline's end, or a companion's later one. 0 has nothing to play. */
	end_us: number;
	/** How far the run is past the timeline's end. Always 0 without a companion. */
	past_us: number;
	/** The companion's sound is the one heard: the timeline makes none. */
	quiet: boolean;
}

/** What runs along with the timeline. A change of it is a new `accompany`. */
export interface Companion {
	/** The run time it ends at. */
	readonly end_us: number;
	/** Its sound is heard in place of the timeline's. */
	readonly sounding: boolean;
	/** Ready to run from this run time. It settles when it cannot be: the timeline does not wait for a broken one. */
	prepare(run_us: number, signal: AbortSignal): Promise<void>;
}

/** The time since the run's start: the playhead, and past the timeline's end what comes after it. */
export const runTime = (s: PlaybackState): number => s.time_us + s.past_us;

/** The two parts of a run time, on a timeline this long. */
const split = (run_us: number, duration_us: number) => ({
	time_us: Math.min(run_us, duration_us),
	past_us: Math.max(0, run_us - duration_us),
});

/** The time the preview shows: the scrub time while the pointer rests on the timeline, else the playhead. */
export const shownTime = (s: PlaybackState): number => s.scrub_us ?? s.time_us;

export interface Clock {
	now(): number;
	frame(callback: () => void): number;
	cancel(handle: number): void;
}

const browserClock: Clock = {
	now: () => performance.now(),
	frame: (cb) => requestAnimationFrame(cb),
	cancel: (h) => cancelAnimationFrame(h),
};

/** The 음량 막대 (CapCut식 level meter beside the player): the sound playing now, per channel, peak 0..1. */
export interface Levels {
	l: number;
	r: number;
}

export class Playback {
	/** Written by the preview's sound while playing (silence when stopped); read by the 음량 막대. */
	readonly levels = new Store<Levels>({ l: 0, r: 0 });
	readonly store = new Store<PlaybackState>({
		playing: false,
		preparing: false,
		time_us: 0,
		duration_us: 0,
		scrub_us: null,
		end_us: 0,
		past_us: 0,
		quiet: false,
	});
	#anchorMs = 0;
	#anchorUs = 0;
	#handle: number | undefined;
	#prepare:
		| ((timeUs: number, signal: AbortSignal) => Promise<void>)
		| undefined;
	#pending: AbortController | undefined;
	#companion: Companion | null = null;

	/** Attach the actual preview resources. Calling prepare from play preserves the user's gesture. */
	setPreparation(
		prepare: (timeUs: number, signal: AbortSignal) => Promise<void>,
	): () => void {
		this.#prepare = prepare;
		return () => {
			if (this.#prepare === prepare) {
				this.pause();
				this.#prepare = undefined;
			}
		};
	}

	constructor(private readonly clock: Clock = browserClock) {}

	/** Runs `companion` along with the timeline from now on (null: the timeline alone again). */
	accompany(companion: Companion | null): void {
		this.#companion = companion;
		this.#fit(this.state.duration_us);
	}

	/** Puts the state on a timeline this long and the run's end; a run that is past the new end stops there. */
	#fit(duration_us: number): void {
		const s = this.state;
		const end_us = Math.max(duration_us, this.#companion?.end_us ?? 0);
		const run = runTime(s);
		if (run >= end_us && (s.preparing || (s.playing && run > end_us)))
			this.pause();
		this.store.set((now) => ({
			...now,
			...split(Math.min(runTime(now), end_us), duration_us),
			duration_us,
			end_us,
			quiet: this.#companion?.sounding ?? false,
			scrub_us:
				now.scrub_us === null ? null : Math.min(now.scrub_us, duration_us),
		}));
	}

	get state(): PlaybackState {
		return this.store.get();
	}

	setDuration(duration_us: number): void {
		this.#fit(duration_us);
	}

	play(): void {
		const s = this.state;
		if (s.playing || s.preparing || s.end_us <= 0) return;
		const run = runTime(s);
		const from = run >= s.end_us ? 0 : run;
		const at = split(from, s.duration_us);
		const prepare = this.#prepare;
		const companion = this.#companion;
		if (!prepare && !companion) {
			this.#start(from);
			return;
		}
		const request = new AbortController();
		this.#pending = request;
		this.store.set({
			...s,
			playing: false,
			preparing: true,
			...at,
			scrub_us: null,
		});
		// the timeline alone waits for its own picture and nothing else
		const ready = companion
			? Promise.all([
					prepare?.(at.time_us, request.signal),
					companion.prepare(from, request.signal),
				])
			: prepare?.(at.time_us, request.signal);
		void Promise.resolve(ready).then(
			() => {
				if (request.signal.aborted) return;
				this.#pending = undefined;
				this.#start(runTime(this.state));
			},
			() => {
				if (!request.signal.aborted) this.pause();
			},
		);
	}

	#start(from: number): void {
		this.#anchor(from);
		this.store.set({
			...this.state,
			playing: true,
			preparing: false,
			...split(from, this.state.duration_us),
			scrub_us: null,
		});
		this.#loop();
	}

	pause(): void {
		this.#pending?.abort();
		this.#pending = undefined;
		if (this.state.preparing) {
			this.store.set({ ...this.state, preparing: false });
			return;
		}
		if (this.#handle !== undefined) this.clock.cancel(this.#handle);
		this.#handle = undefined;
		if (!this.state.playing) return;
		this.store.set((s) => ({
			...s,
			playing: false,
			...split(this.#current(s), s.duration_us),
		}));
	}

	toggle(): void {
		if (this.state.playing || this.state.preparing) this.pause();
		else this.play();
	}

	seek(time_us: number): void {
		const t = Math.round(
			Math.max(0, Math.min(time_us, this.state.duration_us)),
		);
		const restart =
			!!(this.#prepare ?? this.#companion) &&
			(this.state.preparing || this.state.playing);
		if (restart) this.pause();
		this.#anchor(t);
		// a seek shows the playhead again until the pointer moves over the timeline once more
		this.store.set((s) => ({ ...s, time_us: t, past_us: 0, scrub_us: null }));
		if (restart && t < this.state.end_us) this.play();
	}

	/** 훑기: show `time_us` in the preview without moving the playhead (null ends it). Ignored while playing. */
	scrub(time_us: number | null): void {
		const s = this.state;
		const t =
			time_us === null || s.playing || s.preparing
				? null
				: Math.round(Math.max(0, Math.min(time_us, s.duration_us)));
		if (t !== s.scrub_us) this.store.set({ ...s, scrub_us: t });
	}

	dispose(): void {
		this.pause();
	}

	#anchor(run_us: number): void {
		this.#anchorMs = this.clock.now();
		this.#anchorUs = run_us;
	}

	#current(s: PlaybackState): number {
		const t =
			this.#anchorUs + Math.round((this.clock.now() - this.#anchorMs) * 1000);
		return Math.min(t, s.end_us);
	}

	#loop = (): void => {
		this.#handle = this.clock.frame(() => {
			const s = this.state;
			if (!s.playing) return;
			const t = this.#current(s);
			const at = split(t, s.duration_us);
			if (t >= s.end_us) {
				this.#handle = undefined;
				this.store.set({ ...s, playing: false, ...at });
				return;
			}
			this.store.set({ ...s, ...at });
			this.#loop();
		});
	};
}
