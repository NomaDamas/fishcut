// Unit tests of 같이 보기 (#2543, #2991, features/playback): each reference follows the one run of features/playback at
// the offset the person set for it, on both sides of its own ends, and the sound of one of them takes the timeline's
// place. Fake clock and players; the browser run is reference-view.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import {
	type Clock,
	MAX_BESIDE,
	Playback,
	placedReference,
	type ReferenceMedia,
	ReferenceView,
} from "../src/features/playback/index.ts";

const S = 1_000_000;

class FakeClock implements Clock {
	ms = 0;
	#pending: (() => void) | undefined;
	now = () => this.ms;
	frame = (cb: () => void) => {
		this.#pending = cb;
		return 1;
	};
	cancel = () => {
		this.#pending = undefined;
	};
	pass(ms: number) {
		this.ms += ms;
		const cb = this.#pending;
		this.#pending = undefined;
		cb?.();
	}
}

class FakeMedia implements ReferenceMedia {
	us = 0;
	playing = false;
	rate = 1;
	muted = true;
	fails = false;
	seeks: number[] = [];
	plays = 0;
	gate: Promise<void> = Promise.resolve();
	/** A player that is still starting: a pause before it started rejects its play, as a browser's does. */
	starting = false;
	#interrupt: ((error: Error) => void) | undefined;
	currentUs = () => this.us;
	seekUs = (us: number) => {
		this.us = us;
		this.seeks.push(us);
	};
	play = async () => {
		if (this.fails) throw new Error("NotSupportedError");
		this.plays++;
		this.playing = true;
		if (this.starting)
			await new Promise<void>((_, reject) => {
				this.#interrupt = reject;
			});
	};
	pause = () => {
		this.playing = false;
		this.#interrupt?.(
			new Error("The play() request was interrupted by a call to pause()"),
		);
		this.#interrupt = undefined;
	};
	isPlaying = () => this.playing;
	isSeeking = () => false;
	setRate = (rate: number) => {
		this.rate = rate;
	};
	setMuted = (muted: boolean) => {
		this.muted = muted;
	};
	/** Waits for the gate, or until nobody waits any more. */
	ready = (signal: AbortSignal) =>
		new Promise<void>((resolve, reject) => {
			signal.addEventListener("abort", () => reject(signal.reason));
			this.gate.then(resolve, reject);
		});
}

const settle = () => new Promise<void>((r) => setTimeout(r, 0));

function setup(duration_us = 24 * S) {
	const clock = new FakeClock();
	const playback = new Playback(clock);
	playback.setDuration(duration_us);
	const view = new ReferenceView(playback);
	const players = new Map<string, FakeMedia>();
	/** A reference's player, on screen from the first time it is asked for. */
	const player = (id: string): FakeMedia => {
		const known = players.get(id);
		if (known) return known;
		const made = new FakeMedia();
		players.set(id, made);
		view.attach(id, made);
		return made;
	};
	/** Puts a reference beside the preview with a player of its own. */
	const put = (id: string, length_us: number): FakeMedia => {
		view.open(id, length_us);
		return player(id);
	};
	/** Lets time pass for the playhead and, as a real player does, for the references that play. */
	const pass = (ms: number) => {
		for (const media of players.values())
			if (media.playing) media.us += ms * 1000 * media.rate;
		clock.pass(ms);
	};
	const offset = (id: string) => placedReference(view.state, id).offset_us;
	const problem = (id: string) => placedReference(view.state, id).problem;
	return {
		playback,
		view,
		media: player("asset_a"),
		player,
		put,
		pass,
		offset,
		problem,
	};
}

describe("같이 보기 is closed", () => {
	test("the reference neither moves nor plays, and the run is the timeline's own", () => {
		const { playback, media, pass } = setup();
		playback.play();
		pass(500);
		expect(media.plays).toBe(0);
		expect(playback.state).toMatchObject({ end_us: 24 * S, quiet: false });
	});
});

describe("one run", () => {
	test("play, pause and a seek of the timeline move both, the starts together", async () => {
		const { playback, view, media, pass } = setup();
		playback.seek(3 * S);
		view.open("asset_a", 30 * S);
		expect(media.us).toBe(3 * S);
		playback.play();
		await settle();
		expect(media.playing).toBe(true);
		pass(1000);
		expect(media.us).toBe(4 * S);
		playback.pause();
		expect(media.playing).toBe(false);
		playback.seek(10 * S);
		expect(media.us).toBe(10 * S);
	});

	test("moving the reference sets where they meet; the timeline then takes it along by that much", () => {
		const { playback, view, media, offset } = setup();
		view.open("asset_a", 30 * S);
		playback.seek(5 * S);
		view.move("asset_a", 9 * S);
		expect(playback.state.time_us).toBe(5 * S);
		expect(offset("asset_a")).toBe(4 * S);
		expect(media.us).toBe(9 * S);
		playback.seek(6 * S);
		expect(media.us).toBe(10 * S);
		view.align("asset_a");
		expect(offset("asset_a")).toBe(0);
		expect(media.us).toBe(6 * S);
	});

	test("훑기 shows the reference's picture of the time under the pointer, and gives the playhead's back", () => {
		const { playback, view, media } = setup();
		view.open("asset_a", 30 * S);
		playback.seek(2 * S);
		playback.scrub(8 * S);
		expect(media.us).toBe(8 * S);
		playback.scrub(null);
		expect(media.us).toBe(2 * S);
	});

	test("play waits until the reference can play from there", async () => {
		const { playback, view, media } = setup();
		const gate = Promise.withResolvers<void>();
		media.gate = gate.promise;
		view.open("asset_a", 30 * S);
		playback.play();
		await settle();
		expect(playback.state).toMatchObject({ preparing: true, playing: false });
		expect(media.playing).toBe(false);
		gate.resolve();
		await settle();
		expect(playback.state.playing).toBe(true);
		expect(media.playing).toBe(true);
	});

	test("a seek while both play goes on playing both from there", async () => {
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 30 * S);
		playback.play();
		await settle();
		pass(1000);
		playback.seek(12 * S);
		await settle();
		expect(playback.state.playing).toBe(true);
		expect(media.playing).toBe(true);
		expect(media.us).toBe(12 * S);
	});
});

describe("the ends", () => {
	test("a reference longer than the video plays to its end, then both stop", async () => {
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 30 * S);
		playback.play();
		await settle();
		pass(26_000);
		expect(playback.state).toMatchObject({ playing: true, past_us: 2 * S });
		expect(media.playing).toBe(true);
		pass(5000);
		expect(playback.state.playing).toBe(false);
		expect(media.playing).toBe(false);
	});

	test("a reference that ends first rests on its last picture while the video goes on", async () => {
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 10 * S);
		playback.play();
		await settle();
		pass(11_000);
		expect(playback.state.playing).toBe(true);
		expect(media.playing).toBe(false);
		expect(media.us).toBe(10 * S);
	});

	test("a reference set to start later rests on its first picture until then", async () => {
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 30 * S);
		playback.seek(5 * S);
		view.move("asset_a", 2 * S);
		playback.seek(0);
		expect(media.us).toBe(0);
		playback.play();
		await settle();
		pass(1000);
		expect(media.playing).toBe(false);
		pass(2500);
		expect(media.playing).toBe(true);
		expect(media.us).toBe(500_000);
	});

	test("an empty timeline plays the reference alone, with its own sound", async () => {
		const { playback, view, media, pass } = setup(0);
		view.open("asset_a", 30 * S);
		expect(view.state.heard_id).toBe("asset_a");
		playback.play();
		await settle();
		pass(700);
		expect(media.playing).toBe(true);
		expect(media.us).toBe(700_000);
	});
});

describe("staying together", () => {
	test("a small drift is caught up by speed, a large one by a seek", async () => {
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 30 * S);
		playback.play();
		await settle();
		pass(1000);
		const seeks = media.seeks.length;
		media.us -= 80_000;
		pass(0);
		expect(media.rate).toBeGreaterThan(1);
		expect(media.seeks.length).toBe(seeks);
		media.us = playback.state.time_us + 80_000;
		pass(0);
		expect(media.rate).toBeLessThan(1);
		media.us = playback.state.time_us;
		pass(0);
		expect(media.rate).toBe(1);
		media.us -= 900_000;
		pass(0);
		expect(media.seeks.length).toBe(seeks + 1);
		expect(media.us).toBe(playback.state.time_us);
	});
});

describe("the sound", () => {
	test("one of the two is heard, also when it is turned while they play", async () => {
		const { playback, view, media } = setup();
		view.open("asset_a", 30 * S);
		expect(media.muted).toBe(true);
		expect(playback.state.quiet).toBe(false);
		playback.play();
		await settle();
		view.listen("asset_a");
		expect(media.muted).toBe(false);
		expect(playback.state).toMatchObject({ quiet: true, playing: true });
		view.listen(null);
		expect(media.muted).toBe(true);
		expect(playback.state.quiet).toBe(false);
	});
});

describe("opening, closing and trouble", () => {
	test("closing stops the reference and gives the timeline its sound and its end back", async () => {
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 30 * S);
		view.listen("asset_a");
		playback.play();
		await settle();
		pass(1000);
		view.close("asset_a");
		expect(media.playing).toBe(false);
		expect(view.state.placed).toEqual([]);
		expect(playback.state).toMatchObject({
			playing: true,
			quiet: false,
			end_us: 24 * S,
		});
	});

	test("another reference starts with its start at the video's; the same one keeps where it was put", () => {
		const { view, put, offset } = setup();
		view.open("asset_a", 30 * S);
		view.move("asset_a", 4 * S);
		view.open("asset_a", 30 * S);
		expect(offset("asset_a")).toBe(4 * S);
		put("asset_b", 12 * S);
		expect(view.state.known.asset_b).toEqual({
			length_us: 12 * S,
			offset_us: 0,
			problem: null,
		});
	});

	test("a reference that does not play is told, and the video plays on alone", async () => {
		const { playback, view, media, pass, problem } = setup();
		view.open("asset_a", 30 * S);
		media.fails = true;
		playback.play();
		await settle();
		pass(100);
		await settle();
		expect(playback.state.playing).toBe(true);
		expect(problem("asset_a")).toContain("NotSupportedError");
		// it is not asked again on every frame
		media.fails = false;
		const { plays } = media;
		pass(100);
		expect(media.plays).toBe(plays);
		// a new play asks again
		playback.pause();
		playback.play();
		await settle();
		expect(media.playing).toBe(true);
		expect(problem("asset_a")).toBeNull();
	});

	test("전체 화면 shows the video alone: the reference waits and comes back in its place", async () => {
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 30 * S);
		view.move("asset_a", 4 * S);
		view.listen("asset_a");
		view.rest(true);
		expect(playback.state).toMatchObject({ quiet: false, end_us: 24 * S });
		playback.play();
		await settle();
		pass(2000);
		expect(media.playing).toBe(false);
		playback.pause();
		view.rest(false);
		expect(playback.state.quiet).toBe(true);
		expect(media.us).toBe(6 * S);
	});

	test("전체 화면 that comes while the reference is still starting is not a failure of it", async () => {
		const { playback, view, media, pass, problem } = setup();
		view.open("asset_a", 30 * S);
		media.starting = true;
		playback.play();
		await settle();
		expect(media.playing).toBe(true);
		view.rest(true);
		await settle();
		expect(problem("asset_a")).toBeNull();
		media.starting = false;
		view.rest(false);
		pass(16);
		expect(media.playing).toBe(true);
	});

	test("the length its file says replaces the one the document had", () => {
		const { playback, view } = setup();
		view.open("asset_a", 0);
		expect(playback.state.end_us).toBe(24 * S);
		view.setLength("asset_a", 40 * S);
		expect(playback.state.end_us).toBe(40 * S);
	});

	test("a player that goes away is let go, and the next one takes its place", () => {
		const { playback, view, media } = setup();
		view.open("asset_a", 30 * S);
		playback.seek(3 * S);
		const next = new FakeMedia();
		view.attach("asset_a", next);
		playback.seek(7 * S);
		expect(media.us).toBe(3 * S);
		expect(next.us).toBe(7 * S);
	});
});

describe("several references", () => {
	test("each keeps to the one run at its own place, and one is moved without the others", async () => {
		const { playback, view, media: a, put, pass } = setup();
		view.open("asset_a", 30 * S);
		const b = put("asset_b", 22 * S);
		playback.seek(5 * S);
		view.move("asset_b", 9 * S);
		expect([playback.state.time_us, a.us, b.us]).toEqual([5 * S, 5 * S, 9 * S]);
		playback.play();
		await settle();
		pass(1000);
		expect([a.us, b.us]).toEqual([6 * S, 10 * S]);
		playback.seek(2 * S);
		await settle();
		expect([a.us, b.us]).toEqual([2 * S, 6 * S]);
		view.align("asset_b");
		expect(b.us).toBe(2 * S);
	});

	test("the run ends with the one that ends last on it, wherever each was put", async () => {
		const { playback, view, media: a, put, pass } = setup(10 * S);
		view.open("asset_a", 30 * S);
		const b = put("asset_b", 28 * S);
		const c = put("asset_c", 12 * S);
		expect(playback.state.end_us).toBe(30 * S);
		// 6 s into it at the video's start: it is over after 24 s, before the shorter one
		view.move("asset_a", 6 * S);
		expect(playback.state.end_us).toBe(28 * S);
		playback.play();
		await settle();
		pass(25_000);
		expect(playback.state).toMatchObject({ playing: true, past_us: 15 * S });
		expect([a.playing, b.playing, c.playing]).toEqual([false, true, false]);
		// those that are over rest on their last pictures
		expect([a.us, c.us]).toEqual([30 * S, 12 * S]);
		pass(4000);
		expect(playback.state.playing).toBe(false);
		expect(b.playing).toBe(false);
		// without the longest the run ends sooner
		view.close("asset_b");
		expect(playback.state.end_us).toBe(24 * S);
	});

	test("one that does not open says so in its own place, and the others play", async () => {
		const { playback, view, media: a, put, problem, pass } = setup();
		view.open("asset_a", 30 * S);
		const b = put("asset_b", 30 * S);
		b.gate = Promise.reject(new Error("no such file"));
		playback.play();
		await settle();
		pass(100);
		expect(playback.state.playing).toBe(true);
		expect([a.playing, b.playing]).toEqual([true, false]);
		expect(problem("asset_a")).toBeNull();
		expect(problem("asset_b")).toContain("no such file");
	});

	test("play waits for the slowest, and no longer once that one is taken away", async () => {
		const { playback, view, media: a, put, problem } = setup();
		view.open("asset_a", 30 * S);
		view.open("asset_b", 30 * S);
		const b = new FakeMedia();
		const letGo = view.attach("asset_b", b);
		put("asset_c", 30 * S);
		b.gate = new Promise(() => {});
		playback.play();
		await settle();
		expect(playback.state).toMatchObject({ preparing: true, playing: false });
		expect(a.playing).toBe(false);
		view.close("asset_b");
		letGo();
		await settle();
		expect(playback.state.playing).toBe(true);
		expect(a.playing).toBe(true);
		expect(problem("asset_b")).toBeNull();
	});

	test("one is heard at a time; the video again when that one is taken away", () => {
		const { playback, view, media: a, put } = setup();
		view.open("asset_a", 30 * S);
		const b = put("asset_b", 30 * S);
		const c = put("asset_c", 30 * S);
		const heard = () => [a, b, c].map((m) => !m.muted);
		expect(heard()).toEqual([false, false, false]);
		view.listen("asset_b");
		expect(heard()).toEqual([false, true, false]);
		view.listen("asset_c");
		expect(heard()).toEqual([false, false, true]);
		expect(playback.state.quiet).toBe(true);
		view.close("asset_a");
		expect(view.state.heard_id).toBe("asset_c");
		view.close("asset_c");
		expect(view.state.heard_id).toBeNull();
		expect(playback.state.quiet).toBe(false);
		// one that is not beside the preview is not heard
		view.listen("asset_a");
		expect(view.state.heard_id).toBeNull();
	});

	test("on an empty timeline the first is heard, another one when it goes, and the video when none is left", () => {
		const { view, put } = setup(0);
		view.open("asset_a", 30 * S);
		put("asset_b", 30 * S);
		expect(view.state.heard_id).toBe("asset_a");
		view.close("asset_a");
		expect(view.state.heard_id).toBe("asset_b");
		view.close("asset_b");
		expect(view.state.heard_id).toBeNull();
	});

	test("they stand in the order they were put there, no more than fit", () => {
		const { view, playback } = setup();
		const ids = Array.from({ length: MAX_BESIDE }, (_, i) => `asset_${i}`);
		for (const id of ids) expect(view.open(id, 5 * S)).toBe(true);
		expect(view.open("asset_long", 90 * S)).toBe(false);
		expect(view.state).toMatchObject({ placed: ids, chosen_id: ids.at(-1) });
		expect(playback.state.end_us).toBe(24 * S);
		// one that is there already is chosen, and stays where it is
		expect(view.open("asset_0", 5 * S)).toBe(true);
		expect(view.state).toMatchObject({ placed: ids, chosen_id: "asset_0" });
		view.close("asset_0");
		expect(view.open("asset_long", 90 * S)).toBe(true);
		expect(view.state.placed).toEqual([...ids.slice(1), "asset_long"]);
	});
});

describe("a press on a name in the list", () => {
	test("gives the chosen one's place to the pressed one, with the sound that was heard there", () => {
		const { playback, view, media: a, put, player } = setup();
		view.open("asset_a", 30 * S);
		put("asset_b", 30 * S);
		view.choose("asset_a");
		view.listen("asset_a");
		playback.seek(3 * S);
		view.pick("asset_c", 40 * S);
		expect(view.state).toMatchObject({
			placed: ["asset_c", "asset_b"],
			chosen_id: "asset_c",
			heard_id: "asset_c",
		});
		expect(player("asset_c")).toMatchObject({ us: 3 * S, muted: false });
		playback.seek(8 * S);
		expect(a.us).toBe(3 * S);
	});

	test("chooses one that stands there already, and only chooses while none does", () => {
		const { view } = setup();
		view.pick("asset_a", 30 * S);
		expect(view.state).toMatchObject({ placed: [], chosen_id: "asset_a" });
		view.pick("asset_b", 30 * S);
		expect(view.state).toMatchObject({ placed: [], chosen_id: "asset_b" });
		view.open("asset_a", 30 * S);
		view.open("asset_b", 30 * S);
		view.pick("asset_a", 30 * S);
		expect(view.state).toMatchObject({
			placed: ["asset_a", "asset_b"],
			chosen_id: "asset_a",
		});
	});

	test("one just added to the document is chosen while none stands there, and otherwise waits for a press", () => {
		const { view } = setup();
		view.choose("asset_new");
		expect(view.state.chosen_id).toBe("asset_new");
		view.open("asset_a", 30 * S);
		view.choose("asset_newer");
		expect(view.state).toMatchObject({
			placed: ["asset_a"],
			chosen_id: "asset_a",
		});
		view.pick("asset_newer", 30 * S);
		expect(view.state).toMatchObject({
			placed: ["asset_newer"],
			chosen_id: "asset_newer",
		});
	});
});

// The notes the panel lists are the chosen one's, and a press on one opens and moves it (References.tsx): that must never
// find the places full, so while any reference stands there the chosen one is among them.
test("whatever is put there, pressed, added and taken away (also by the document), the chosen one stands there or none does", () => {
	const ids = ["a", "b", "c", "d", "e"].slice(0, MAX_BESIDE + 2);
	const steps = ids.flatMap((id) => [
		(view: ReferenceView) => void view.open(id, 5 * S),
		(view: ReferenceView) => view.pick(id, 5 * S),
		(view: ReferenceView) => view.choose(id),
		// 「빼기」, and what EditorPage does for one that is gone from the document
		(view: ReferenceView) => view.close(id),
	]);
	// every state that can be reached, once
	const seen = new Set<string>();
	const visit = (path: readonly ((view: ReferenceView) => void)[]) => {
		const { view } = setup();
		for (const step of path) step(view);
		const { placed, chosen_id } = view.state;
		const state = JSON.stringify([placed, chosen_id]);
		if (seen.has(state)) return;
		seen.add(state);
		if (placed.length > 0) expect(placed, state).toContain(chosen_id ?? "none");
		if (chosen_id !== null) {
			expect(view.open(chosen_id, 5 * S), state).toBe(true);
			view.move(chosen_id, 2 * S);
			expect(placedReference(view.state, chosen_id).offset_us).toBe(2 * S);
			if (placed.length > 0) expect(view.state.placed).toEqual(placed);
		}
		for (const step of steps) visit([...path, step]);
	};
	visit([]);
	expect(seen.size).toBeGreaterThan(100);
});

describe("where each was put", () => {
	test("is kept when it is taken away or gives its place to another", () => {
		const { playback, view, put, offset } = setup();
		view.open("asset_a", 30 * S);
		put("asset_b", 30 * S);
		view.move("asset_a", 4 * S);
		view.move("asset_b", 7 * S);
		view.pick("asset_c", 30 * S);
		expect(offset("asset_c")).toBe(0);
		view.close("asset_a");
		playback.seek(2 * S);
		view.pick("asset_b", 30 * S);
		expect(offset("asset_b")).toBe(7 * S);
		view.open("asset_a", 30 * S);
		expect(offset("asset_a")).toBe(4 * S);
	});

	test("the last of the others is chosen when the chosen one is taken away; the last to go stays chosen", () => {
		const { view } = setup();
		for (const id of ["asset_a", "asset_b", "asset_c"]) view.open(id, 5 * S);
		view.close("asset_b");
		expect(view.state.chosen_id).toBe("asset_c");
		view.close("asset_c");
		expect(view.state.chosen_id).toBe("asset_a");
		view.close("asset_a");
		expect(view.state.chosen_id).toBe("asset_a");
	});
});
