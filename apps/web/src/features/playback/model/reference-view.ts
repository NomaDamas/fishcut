// 같이 보기 (glossary, #2543, #2991): references beside the preview, run together with the timeline. One run moves all of
// them (playback.ts `Companion`), so the play button, the keys and everything that pauses the timeline work on them as
// they are. The timeline is the clock and each reference's player is kept on it: putting the timeline on a player
// instead would restart the preview's preparation at every correction.
//   a reference's time = run time + its own offset
// The person sets an offset by moving that reference alone. All of it is view state: no document, no history, no export.
import { errorMessage, Store } from "@/shared/lib";
import { type Playback, runTime } from "./playback.ts";

/** A reference's player (a `<video>`, `videoMedia`). */
export interface ReferenceMedia {
	currentUs(): number;
	seekUs(us: number): void;
	play(): Promise<void>;
	pause(): void;
	isPlaying(): boolean;
	/** On its way to a picture: it stands still, also while it plays. */
	isSeeking(): boolean;
	setRate(rate: number): void;
	setMuted(muted: boolean): void;
	/** Settles when the picture it was put on can play; rejects when the file does not open. */
	ready(signal: AbortSignal): Promise<void>;
}

/** How many references stand beside the preview at most. Provisional: what was measured is in docs/decisions.md (#2991). */
export const MAX_BESIDE = 3;

export interface PlacedReference {
	readonly length_us: number;
	/** How much later in the reference than in the timeline the two meet. */
	readonly offset_us: number;
	/** Why the reference does not play. */
	readonly problem: string | null;
}

export interface ReferenceViewState {
	/** The references beside the preview in the order they were put there; none while 같이 보기 is closed. The same
	 *  array until one comes or goes. */
	readonly placed: readonly string[];
	/** Every reference that stood there since the editor opened: taken away, it keeps where it was put. */
	readonly known: { readonly [reference_id: string]: PlacedReference };
	/** The reference the 레퍼런스 panel is about, and its notes move. While any stands beside the preview it is always one
	 *  of them. */
	readonly chosen_id: string | null;
	/** The reference that is heard; null: the video is. */
	readonly heard_id: string | null;
}

const UNKNOWN: PlacedReference = { length_us: 0, offset_us: 0, problem: null };

/** What is known of a reference in this state. */
export const placedReference = (
	state: ReferenceViewState,
	reference_id: string,
): PlacedReference => state.known[reference_id] ?? UNKNOWN;

/** A drift the eye does not see, one that a change of speed catches up, and past that a seek. */
const DRIFT_US = 30_000;
const JUMP_US = 300_000;
const CATCH_UP = 0.06;

const clamp = (us: number, length: number) => Math.max(0, Math.min(us, length));

/** One reference's player, on the run or standing on a picture. All its times are the reference's own. */
class Player {
	/** It refused in this run: it is asked again at the next one. */
	#refused = false;
	/** Where it was last put while it stands still. */
	#put: number | undefined;
	/** The run time it was last sent to a picture at while it plays, until it is there; and how long the last one took. */
	#sent: number | undefined;
	#takes = 0;
	/** The play that counts. One this class paused before it started is rejected by the browser: not a failure. */
	#asked = 0;
	readonly #gone = new AbortController();

	constructor(
		readonly media: ReferenceMedia,
		private readonly onRefuse: (error: unknown) => void,
	) {}

	get refused(): boolean {
		return this.#refused;
	}

	/** Settles when it can play from here, when it cannot at all, and when it is let go of. */
	async prepare(to_us: number, signal: AbortSignal): Promise<void> {
		this.#refused = false;
		this.stand(to_us);
		const stop = AbortSignal.any([signal, this.#gone.signal]);
		try {
			await this.media.ready(stop);
		} catch (error) {
			if (!stop.aborted) this.#refuse(error);
		}
	}

	/** Puts it on a picture and leaves it there. */
	stand(to_us: number): void {
		if (this.media.isPlaying()) {
			this.halt();
			this.#put = undefined;
		}
		if (to_us === this.#put) return;
		this.#put = to_us;
		this.media.seekUs(to_us);
	}

	/** Keeps it playing at the time the run is at: `want_us` of its own at `run_us` of the run. */
	run(want_us: number, run_us: number, length_us: number): void {
		const { media } = this;
		/** The run goes on meanwhile, so it is sent to where that will be if this takes as long as the last time. */
		const send = () => {
			const there = want_us + this.#takes;
			this.#sent = run_us;
			media.seekUs(there < length_us ? there : want_us);
		};
		if (!media.isPlaying()) {
			this.#sent = undefined;
			if (Math.abs(media.currentUs() - want_us) > DRIFT_US) send();
			this.#put = undefined;
			media.setRate(1);
			this.#asked++;
			const asked = this.#asked;
			media.play().catch((error) => {
				if (asked === this.#asked) this.#refuse(error);
			});
			return;
		}
		// It arrives before it is judged again. Sent anew on the way it would set out as soon as it is there, and where
		// that takes longer than JUMP_US it would never play.
		if (media.isSeeking()) return;
		if (this.#sent !== undefined) {
			this.#takes = run_us - this.#sent;
			this.#sent = undefined;
		}
		const ahead = media.currentUs() - want_us;
		if (Math.abs(ahead) > JUMP_US) {
			media.setRate(1);
			send();
		} else if (Math.abs(ahead) > DRIFT_US)
			media.setRate(ahead > 0 ? 1 - CATCH_UP : 1 + CATCH_UP);
		else media.setRate(1);
	}

	/** Stops it where it is; the next picture is sought again. */
	rest(): void {
		if (this.media.isPlaying()) this.halt();
		this.#put = undefined;
	}

	halt(): void {
		this.#asked++;
		this.media.pause();
	}

	letGo(): void {
		this.halt();
		this.#gone.abort();
	}

	#refuse(error: unknown): void {
		this.#refused = true;
		this.onRefuse(error);
	}
}

export class ReferenceView {
	readonly store = new Store<ReferenceViewState>({
		placed: [],
		known: {},
		chosen_id: null,
		heard_id: null,
	});
	readonly #players = new Map<string, Player>();
	#resting = false;

	constructor(private readonly playback: Playback) {
		playback.store.subscribe(() => this.#follow());
	}

	get state(): ReferenceViewState {
		return this.store.get();
	}

	/**
	 * Puts a reference beside the preview, after those that are there, and chooses it. It meets the video where it was
	 * last put, or start to start. One that is there already is only chosen. False when there is no room for it.
	 */
	open(reference_id: string, length_us: number): boolean {
		const { placed, heard_id } = this.state;
		if (placed.includes(reference_id)) {
			this.choose(reference_id);
			return true;
		}
		if (placed.length >= MAX_BESIDE) return false;
		const next = [...placed, reference_id];
		this.#arrive(reference_id, length_us, next, heard_id ?? this.#own(next));
		return true;
	}

	/**
	 * A press on a reference in the list: the chosen one's place goes to it. One that stands beside the preview, or any
	 * while none does, is only chosen.
	 */
	pick(reference_id: string, length_us: number): void {
		const { placed, chosen_id, heard_id } = this.state;
		if (
			chosen_id === null ||
			placed.length === 0 ||
			placed.includes(reference_id)
		) {
			this.choose(reference_id);
			return;
		}
		this.#players.get(chosen_id)?.halt();
		this.#arrive(
			reference_id,
			length_us,
			placed.map((id) => (id === chosen_id ? reference_id : id)),
			heard_id === chosen_id ? reference_id : heard_id,
		);
	}

	/** Makes a reference the one the panel is about; nothing comes or goes beside the preview. While any stands there, one
	 *  that does not (just added to the document) is not chosen. */
	choose(reference_id: string): void {
		const { placed, chosen_id } = this.state;
		if (reference_id === chosen_id) return;
		if (placed.length > 0 && !placed.includes(reference_id)) return;
		this.store.set((s) => ({ ...s, chosen_id: reference_id }));
	}

	/** Takes a reference away. The last of the others is chosen in its place. */
	close(reference_id: string): void {
		const { placed, chosen_id, heard_id } = this.state;
		if (!placed.includes(reference_id)) return;
		this.#players.get(reference_id)?.halt();
		const next = placed.filter((id) => id !== reference_id);
		this.#set({
			placed: next,
			chosen_id:
				chosen_id === reference_id ? (next.at(-1) ?? chosen_id) : chosen_id,
			heard_id: heard_id === reference_id ? this.#own(next) : heard_id,
		});
	}

	/** Moves one reference alone: from here on it and the video meet where they stand now. */
	move(reference_id: string, reference_us: number): void {
		if (!this.state.placed.includes(reference_id)) return;
		const { length_us } = placedReference(this.state, reference_id);
		const to = clamp(Math.round(reference_us), length_us);
		this.#know(reference_id, { offset_us: to - runTime(this.playback.state) });
	}

	/** Its start and the video's together again. */
	align(reference_id: string): void {
		this.#know(reference_id, { offset_us: 0 });
	}

	/** The one that is heard: a reference beside the preview, or null for the video. */
	listen(reference_id: string | null): void {
		if (reference_id !== null && !this.state.placed.includes(reference_id))
			return;
		this.#set({ heard_id: reference_id });
	}

	/** What the file itself says: the document may not have a length. */
	setLength(reference_id: string, length_us: number): void {
		if (!(length_us > 0)) return;
		this.#know(reference_id, { length_us: Math.round(length_us) });
	}

	/** 전체 화면 shows the video alone: the references stand still and are not heard until it ends. */
	rest(resting: boolean): void {
		if (resting === this.#resting) return;
		this.#resting = resting;
		this.#accompany();
		this.#follow();
	}

	/** A reference's player on screen; the returned function lets it go. */
	attach(reference_id: string, media: ReferenceMedia): () => void {
		const player = new Player(media, (error) =>
			this.#know(reference_id, { problem: errorMessage(error) }),
		);
		this.#players.set(reference_id, player);
		this.#mute();
		this.#follow();
		return () => {
			player.letGo();
			if (this.#players.get(reference_id) === player)
				this.#players.delete(reference_id);
		};
	}

	/** Who is heard when nobody was asked for: the video, or a reference while the timeline has nothing to hear. */
	#own(placed: readonly string[]): string | null {
		return this.playback.state.duration_us > 0 ? null : (placed.at(-1) ?? null);
	}

	#arrive(
		reference_id: string,
		length_us: number,
		placed: readonly string[],
		heard_id: string | null,
	): void {
		const before = placedReference(this.state, reference_id);
		this.#set({
			placed,
			known: {
				...this.state.known,
				[reference_id]: {
					length_us: before.length_us || length_us,
					offset_us: before.offset_us,
					problem: null,
				},
			},
			chosen_id: reference_id,
			heard_id,
		});
	}

	#know(reference_id: string, what: Partial<PlacedReference>): void {
		this.#set({
			known: {
				...this.state.known,
				[reference_id]: {
					...placedReference(this.state, reference_id),
					...what,
				},
			},
		});
	}

	#set(next: Partial<ReferenceViewState>): void {
		this.store.set((s) => ({ ...s, ...next }));
		this.#mute();
		this.#accompany();
		this.#follow();
	}

	#mute(): void {
		for (const [id, player] of this.#players)
			player.media.setMuted(this.state.heard_id !== id);
	}

	#accompany(): void {
		const { placed, heard_id } = this.state;
		if (placed.length === 0 || this.#resting) {
			this.playback.accompany(null);
			return;
		}
		const ends = placed.map((id) => {
			const { length_us, offset_us } = placedReference(this.state, id);
			return length_us - offset_us;
		});
		this.playback.accompany({
			end_us: Math.max(0, ...ends),
			sounding: heard_id !== null,
			prepare: (run_us, signal) => this.#prepare(run_us, signal),
		});
	}

	/** All at once, so the slowest is what is waited for; one that cannot play says so in its place and holds up none. */
	async #prepare(run_us: number, signal: AbortSignal): Promise<void> {
		const { placed } = this.state;
		for (const id of placed)
			if (placedReference(this.state, id).problem)
				this.#know(id, { problem: null });
		await Promise.all(
			placed.map((id) =>
				this.#players.get(id)?.prepare(this.#timeOf(id, run_us), signal),
			),
		);
	}

	/** The picture a reference shows at this run time: its own first or last one outside its length. */
	#timeOf(reference_id: string, run_us: number): number {
		const { length_us, offset_us } = placedReference(this.state, reference_id);
		return clamp(run_us + offset_us, length_us);
	}

	#follow(): void {
		const p = this.playback.state;
		for (const id of this.state.placed) {
			const player = this.#players.get(id);
			if (!player) continue;
			if (this.#resting) {
				player.rest();
				continue;
			}
			const { length_us, offset_us } = placedReference(this.state, id);
			const run = runTime(p);
			const want = run + offset_us;
			if (p.playing && !player.refused && want >= 0 && want < length_us)
				player.run(want, run, length_us);
			else player.stand(this.#timeOf(id, p.scrub_us ?? run));
		}
	}
}
