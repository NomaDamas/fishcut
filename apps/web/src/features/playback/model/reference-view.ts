// 같이 보기 (glossary, #2543): a reference beside the preview, run together with the timeline. One run moves both
// (playback.ts `Companion`), so the play button, the keys and everything that pauses the timeline work on both as
// they are. The timeline is the clock and the reference's player is kept on it: putting the timeline on the player
// instead would restart the preview's preparation at every correction.
//   reference time = run time + offset
// The person sets the offset by moving the reference alone. All of it is view state: no document, no history, no export.
import { errorMessage, Store } from "@/shared/lib";
import { type Playback, runTime } from "./playback.ts";

/** The reference's player (a `<video>`, `videoMedia`). */
export interface ReferenceMedia {
	currentUs(): number;
	seekUs(us: number): void;
	play(): Promise<void>;
	pause(): void;
	isPlaying(): boolean;
	setRate(rate: number): void;
	setMuted(muted: boolean): void;
	/** Settles when the picture it was put on can play; rejects when the file does not open. */
	ready(signal: AbortSignal): Promise<void>;
}

export type HeardSide = "mine" | "reference";

export interface ReferenceViewState {
	/** The reference beside the preview, or null while 같이 보기 is closed. */
	readonly reference_id: string | null;
	readonly length_us: number;
	/** How much later in the reference than in the timeline the two meet. */
	readonly offset_us: number;
	/** The one of the two that is heard. */
	readonly sound: HeardSide;
	/** Why the reference does not play. */
	readonly problem: string | null;
}

const CLOSED: ReferenceViewState = {
	reference_id: null,
	length_us: 0,
	offset_us: 0,
	sound: "mine",
	problem: null,
};

/** A drift the eye does not see, one that a change of speed catches up, and past that a seek. */
const DRIFT_US = 30_000;
const JUMP_US = 300_000;
const CATCH_UP = 0.06;

const clamp = (us: number, length: number) => Math.max(0, Math.min(us, length));

export class ReferenceView {
	readonly store = new Store<ReferenceViewState>(CLOSED);
	#media: ReferenceMedia | undefined;
	#resting = false;
	/** The player refused in this run: it is asked again at the next one. */
	#refused = false;
	/** Where the player was last put while it stands still. */
	#put: number | undefined;
	/** The play that counts. One this class paused before it started is rejected by the browser: not a failure. */
	#asked = 0;

	constructor(private readonly playback: Playback) {
		playback.store.subscribe(() => this.#follow());
	}

	get state(): ReferenceViewState {
		return this.store.get();
	}

	/** Puts a reference beside the preview, its start at the video's. The one that is open stays where it was put. */
	open(reference_id: string, length_us: number): void {
		if (this.state.reference_id === reference_id) return;
		this.#put = undefined;
		this.#refused = false;
		this.#set({
			...CLOSED,
			reference_id,
			length_us,
			// nothing to hear on an empty timeline
			sound: this.playback.state.duration_us > 0 ? "mine" : "reference",
		});
	}

	close(): void {
		if (this.state.reference_id === null) return;
		if (this.#media) this.#halt(this.#media);
		this.#set(CLOSED);
	}

	/** Moves the reference alone: from here on the two meet where they stand now. */
	move(reference_us: number): void {
		const s = this.state;
		if (s.reference_id === null) return;
		const to = clamp(Math.round(reference_us), s.length_us);
		this.#set({ ...s, offset_us: to - runTime(this.playback.state) });
	}

	/** The two starts together again. */
	align(): void {
		this.#set({ ...this.state, offset_us: 0 });
	}

	listen(sound: HeardSide): void {
		if (this.state.reference_id === null) return;
		this.#set({ ...this.state, sound });
	}

	/** What the file itself says: the document may not have a length. */
	setLength(length_us: number): void {
		if (this.state.reference_id === null || !(length_us > 0)) return;
		this.#set({ ...this.state, length_us: Math.round(length_us) });
	}

	/** 전체 화면 shows the video alone: the reference stands still and is not heard until it ends. */
	rest(resting: boolean): void {
		if (resting === this.#resting) return;
		this.#resting = resting;
		this.#accompany();
		this.#follow();
	}

	/** The player on screen; the returned function lets it go. */
	attach(media: ReferenceMedia): () => void {
		this.#media = media;
		this.#put = undefined;
		this.#mute();
		this.#follow();
		return () => {
			if (this.#media !== media) return;
			this.#halt(media);
			this.#media = undefined;
		};
	}

	#set(next: ReferenceViewState): void {
		this.store.set(next);
		this.#mute();
		this.#accompany();
		this.#follow();
	}

	#mute(): void {
		this.#media?.setMuted(this.state.sound !== "reference");
	}

	#accompany(): void {
		const { reference_id, length_us, offset_us, sound } = this.state;
		this.playback.accompany(
			reference_id === null || this.#resting
				? null
				: {
						end_us: Math.max(0, length_us - offset_us),
						sounding: sound === "reference",
						prepare: (run_us, signal) => this.#prepare(run_us, signal),
					},
		);
	}

	async #prepare(run_us: number, signal: AbortSignal): Promise<void> {
		this.#refused = false;
		if (this.state.problem) this.store.set((s) => ({ ...s, problem: null }));
		const media = this.#media;
		if (!media) return;
		this.#stand(run_us);
		try {
			await media.ready(signal);
		} catch (error) {
			if (!signal.aborted) this.#refuse(error);
		}
	}

	#refuse(error: unknown): void {
		this.#refused = true;
		this.store.set((s) =>
			s.reference_id === null ? s : { ...s, problem: errorMessage(error) },
		);
	}

	/** Puts the reference on the picture of this run time and leaves it there. */
	#stand(run_us: number): void {
		const media = this.#media;
		if (!media) return;
		if (media.isPlaying()) {
			this.#halt(media);
			this.#put = undefined;
		}
		const to = clamp(run_us + this.state.offset_us, this.state.length_us);
		if (to === this.#put) return;
		this.#put = to;
		media.seekUs(to);
	}

	#halt(media: ReferenceMedia): void {
		this.#asked++;
		media.pause();
	}

	#follow(): void {
		const media = this.#media;
		const { reference_id, length_us, offset_us } = this.state;
		if (!media || reference_id === null) return;
		const p = this.playback.state;
		const want = runTime(p) + offset_us;
		if (this.#resting) {
			if (media.isPlaying()) this.#halt(media);
			this.#put = undefined;
			return;
		}
		if (!p.playing || this.#refused || want < 0 || want >= length_us) {
			this.#stand(p.scrub_us ?? runTime(p));
			return;
		}
		if (!media.isPlaying()) {
			if (Math.abs(media.currentUs() - want) > DRIFT_US) media.seekUs(want);
			this.#put = undefined;
			media.setRate(1);
			this.#asked++;
			const asked = this.#asked;
			media.play().catch((error) => {
				if (asked === this.#asked) this.#refuse(error);
			});
			return;
		}
		const ahead = media.currentUs() - want;
		if (Math.abs(ahead) > JUMP_US) {
			media.setRate(1);
			media.seekUs(want);
		} else if (Math.abs(ahead) > DRIFT_US)
			media.setRate(ahead > 0 ? 1 - CATCH_UP : 1 + CATCH_UP);
		else media.setRate(1);
	}
}
