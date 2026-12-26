// Unit tests of 같이 보기 (#2543, features/playback): the reference follows the one run of features/playback at
// the offset the person set, on both sides of its own ends, and its sound takes the timeline's place. Fake clock and
// player; the browser run is reference-view.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import {
	type Clock,
	Playback,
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
	setRate = (rate: number) => {
		this.rate = rate;
	};
	setMuted = (muted: boolean) => {
		this.muted = muted;
	};
	ready = () => this.gate;
}

const settle = () => new Promise<void>((r) => setTimeout(r, 0));

function setup(duration_us = 24 * S) {
	const clock = new FakeClock();
	const playback = new Playback(clock);
	playback.setDuration(duration_us);
	const view = new ReferenceView(playback);
	const media = new FakeMedia();
	view.attach(media);
	/** Lets time pass for the playhead and, as a real player does, for the reference that plays. */
	const pass = (ms: number) => {
		if (media.playing) media.us += ms * 1000 * media.rate;
		clock.pass(ms);
	};
	return { playback, view, media, pass };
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
		const { playback, view, media } = setup();
		view.open("asset_a", 30 * S);
		playback.seek(5 * S);
		view.move(9 * S);
		expect(playback.state.time_us).toBe(5 * S);
		expect(view.state.offset_us).toBe(4 * S);
		expect(media.us).toBe(9 * S);
		playback.seek(6 * S);
		expect(media.us).toBe(10 * S);
		view.align();
		expect(view.state.offset_us).toBe(0);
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
		view.move(2 * S);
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
		expect(view.state.sound).toBe("reference");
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
		view.listen("reference");
		expect(media.muted).toBe(false);
		expect(playback.state).toMatchObject({ quiet: true, playing: true });
		view.listen("mine");
		expect(media.muted).toBe(true);
		expect(playback.state.quiet).toBe(false);
	});
});

describe("opening, closing and trouble", () => {
	test("closing stops the reference and gives the timeline its sound and its end back", async () => {
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 30 * S);
		view.listen("reference");
		playback.play();
		await settle();
		pass(1000);
		view.close();
		expect(media.playing).toBe(false);
		expect(view.state.reference_id).toBeNull();
		expect(playback.state).toMatchObject({
			playing: true,
			quiet: false,
			end_us: 24 * S,
		});
	});

	test("another reference starts with its start at the video's; the same one keeps where it was put", () => {
		const { view } = setup();
		view.open("asset_a", 30 * S);
		view.move(4 * S);
		view.open("asset_a", 30 * S);
		expect(view.state.offset_us).toBe(4 * S);
		view.open("asset_b", 12 * S);
		expect(view.state).toMatchObject({
			reference_id: "asset_b",
			length_us: 12 * S,
			offset_us: 0,
		});
	});

	test("a reference that does not play is told, and the video plays on alone", async () => {
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 30 * S);
		media.fails = true;
		playback.play();
		await settle();
		pass(100);
		await settle();
		expect(playback.state.playing).toBe(true);
		expect(view.state.problem).toContain("NotSupportedError");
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
		expect(view.state.problem).toBeNull();
	});

	test("전체 화면 shows the video alone: the reference waits and comes back in its place", async () => {
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 30 * S);
		view.move(4 * S);
		view.listen("reference");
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
		const { playback, view, media, pass } = setup();
		view.open("asset_a", 30 * S);
		media.starting = true;
		playback.play();
		await settle();
		expect(media.playing).toBe(true);
		view.rest(true);
		await settle();
		expect(view.state.problem).toBeNull();
		media.starting = false;
		view.rest(false);
		pass(16);
		expect(media.playing).toBe(true);
	});

	test("the length its file says replaces the one the document had", () => {
		const { playback, view } = setup();
		view.open("asset_a", 0);
		expect(playback.state.end_us).toBe(24 * S);
		view.setLength(40 * S);
		expect(playback.state.end_us).toBe(40 * S);
	});

	test("a player that goes away is let go, and the next one takes its place", () => {
		const { playback, view, media } = setup();
		view.open("asset_a", 30 * S);
		playback.seek(3 * S);
		const next = new FakeMedia();
		view.attach(next);
		playback.seek(7 * S);
		expect(media.us).toBe(3 * S);
		expect(next.us).toBe(7 * S);
	});
});
