// Unit tests of the span compare player (glossary 구간 비교, #904): both players start at their range starts, the
// timeline is put back on the reference clock when it drifts, both stop on their range ends, and a reference
// player that cannot play leaves both stopped. Fake players and frames; the browser run is reference-scenario.ts.
import { describe, expect, test } from "bun:test";
import {
	SPAN_DRIFT_US,
	type SpanFrames,
	type SpanMedia,
	SpanPlay,
	type SpanTimeline,
} from "../src/widgets/reference/lib/span-play.ts";

class FakeMedia implements SpanMedia {
	us = 0;
	isPlaying = false;
	fails = false;
	seeks: number[] = [];
	currentUs = () => this.us;
	seekUs = (us: number) => {
		this.us = us;
		this.seeks.push(us);
	};
	play = async () => {
		if (this.fails) throw new Error("NotAllowedError");
		this.isPlaying = true;
	};
	pause = () => {
		this.isPlaying = false;
	};
	ended = () => false;
}

class FakeTimeline implements SpanTimeline {
	state = { playing: false, time_us: 0, duration_us: 4_000_000 };
	seeks: number[] = [];
	seek(us: number) {
		this.state = { ...this.state, time_us: us };
		this.seeks.push(us);
	}
	play() {
		this.state = { ...this.state, playing: true };
	}
	pause() {
		this.state = { ...this.state, playing: false };
	}
}

class FakeFrames implements SpanFrames {
	pending: (() => void) | undefined;
	frame(cb: () => void) {
		this.pending = cb;
		return 1;
	}
	cancel() {
		this.pending = undefined;
	}
	run() {
		const cb = this.pending;
		this.pending = undefined;
		cb?.();
	}
}

const RANGES = {
	referenceStartUs: 500_000,
	referenceEndUs: 2_000_000,
	timelineStartUs: 1_000_000,
};

function setup() {
	const media = new FakeMedia();
	const timeline = new FakeTimeline();
	const frames = new FakeFrames();
	const play = new SpanPlay(media, timeline, frames);
	const seen: boolean[] = [];
	play.subscribe((p) => seen.push(p));
	return { media, timeline, frames, play, seen };
}

describe("span compare player (#904)", () => {
	test("both players start at their range starts and play together", async () => {
		const { media, timeline, frames, play, seen } = setup();
		await play.start(RANGES);
		expect(media.us).toBe(500_000);
		expect(timeline.state.time_us).toBe(1_000_000);
		expect(media.isPlaying).toBe(true);
		expect(timeline.state.playing).toBe(true);
		expect(play.playing).toBe(true);
		expect(seen).toEqual([true]);
		expect(frames.pending).toBeDefined();
	});

	test("the timeline follows the reference clock when it drifts, not before", async () => {
		const { media, timeline, frames, play } = setup();
		await play.start(RANGES);
		const before = timeline.seeks.length;
		media.us = 900_000;
		timeline.state = { ...timeline.state, time_us: 1_400_000 - SPAN_DRIFT_US };
		frames.run();
		expect(timeline.seeks.length).toBe(before);
		timeline.state = { ...timeline.state, time_us: 1_200_000 };
		frames.run();
		expect(timeline.seeks.at(-1)).toBe(1_400_000);
		expect(play.playing).toBe(true);
	});

	test("both stop on their range ends when the reference reaches the span's end", async () => {
		const { media, timeline, frames, play, seen } = setup();
		await play.start(RANGES);
		media.us = 2_010_000;
		frames.run();
		expect(media.isPlaying).toBe(false);
		expect(timeline.state.playing).toBe(false);
		expect(media.us).toBe(2_000_000);
		expect(timeline.state.time_us).toBe(2_500_000);
		expect(play.playing).toBe(false);
		expect(seen).toEqual([true, false]);
		expect(frames.pending).toBeUndefined();
	});

	test("stop pauses both where they are", async () => {
		const { media, timeline, frames, play } = setup();
		await play.start(RANGES);
		media.us = 1_000_000;
		play.stop();
		expect(media.isPlaying).toBe(false);
		expect(timeline.state.playing).toBe(false);
		expect(media.us).toBe(1_000_000);
		expect(frames.pending).toBeUndefined();
	});

	test("a timeline that ends before the range start is not started (it would restart from 0)", async () => {
		const { media, timeline, play } = setup();
		await play.start({ ...RANGES, timelineStartUs: 5_000_000 });
		expect(media.isPlaying).toBe(true);
		expect(timeline.state.playing).toBe(false);
	});

	test("a reference player that cannot play leaves both stopped and rejects", async () => {
		const { media, timeline, play } = setup();
		media.fails = true;
		await expect(play.start(RANGES)).rejects.toThrow("NotAllowedError");
		expect(play.playing).toBe(false);
		expect(timeline.state.playing).toBe(false);
	});
});
