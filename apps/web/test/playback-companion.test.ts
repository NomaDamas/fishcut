// Unit tests of what runs along with the timeline (같이 보기, #2543) in features/playback: the run goes on past the
// timeline's end to the companion's, an empty timeline runs for it, every pause stops the one run, and without a
// companion the playhead does what it did before. Fake clock; the browser run is reference-view.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import {
	type Clock,
	type Companion,
	Playback,
	runTime,
} from "../src/features/playback/index.ts";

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
	/** Lets `ms` pass and runs the frame that waits. */
	pass(ms: number) {
		this.ms += ms;
		const cb = this.#pending;
		this.#pending = undefined;
		cb?.();
	}
}

const S = 1_000_000;
const companion = (over: Partial<Companion> = {}): Companion => ({
	end_us: 30 * S,
	sounding: false,
	prepare: async () => {},
	...over,
});
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

function setup(duration_us: number) {
	const clock = new FakeClock();
	const playback = new Playback(clock);
	playback.setDuration(duration_us);
	return { clock, playback };
}

describe("the timeline alone", () => {
	test("stops on its end, starts again from 0 and keeps no time past it", () => {
		const { clock, playback } = setup(2 * S);
		expect(playback.state).toMatchObject({ end_us: 2 * S, past_us: 0 });
		playback.play();
		clock.pass(3000);
		expect(playback.state).toMatchObject({
			playing: false,
			time_us: 2 * S,
			past_us: 0,
		});
		playback.play();
		expect(playback.state).toMatchObject({ playing: true, time_us: 0 });
	});

	test("an empty timeline does not play", () => {
		const { playback } = setup(0);
		playback.play();
		expect(playback.state.playing).toBe(false);
	});
});

describe("with a companion", () => {
	test("the run goes on past the timeline's end and stops on the longer end", async () => {
		const { clock, playback } = setup(24 * S);
		playback.accompany(companion());
		playback.play();
		await settle();
		clock.pass(25_000);
		expect(playback.state).toMatchObject({
			playing: true,
			time_us: 24 * S,
			past_us: S,
		});
		expect(runTime(playback.state)).toBe(25 * S);
		clock.pass(9000);
		expect(playback.state).toMatchObject({
			playing: false,
			time_us: 24 * S,
			past_us: 6 * S,
		});
	});

	test("a companion that ends first leaves the timeline's end as it is", async () => {
		const { clock, playback } = setup(24 * S);
		playback.accompany(companion({ end_us: 10 * S }));
		playback.play();
		await settle();
		clock.pass(11_000);
		expect(playback.state).toMatchObject({ playing: true, time_us: 11 * S });
		clock.pass(20_000);
		expect(playback.state).toMatchObject({
			playing: false,
			time_us: 24 * S,
			past_us: 0,
		});
	});

	test("an empty timeline runs for the companion", async () => {
		const { clock, playback } = setup(0);
		playback.accompany(companion());
		expect(playback.state.end_us).toBe(30 * S);
		playback.play();
		await settle();
		clock.pass(700);
		expect(playback.state).toMatchObject({
			playing: true,
			time_us: 0,
			past_us: 700_000,
		});
	});

	test("a pause past the end keeps its place, and play goes on from there", async () => {
		const { clock, playback } = setup(24 * S);
		playback.accompany(companion());
		playback.play();
		await settle();
		clock.pass(26_000);
		playback.pause();
		expect(playback.state).toMatchObject({ playing: false, past_us: 2 * S });
		playback.play();
		await settle();
		clock.pass(1000);
		expect(runTime(playback.state)).toBe(27 * S);
	});

	test("play waits for the companion, and a pause meanwhile starts nothing", async () => {
		const { playback } = setup(24 * S);
		const gate = Promise.withResolvers<void>();
		let asked = -1;
		playback.accompany(
			companion({
				prepare: (us) => {
					asked = us;
					return gate.promise;
				},
			}),
		);
		playback.seek(3 * S);
		playback.play();
		expect(playback.state).toMatchObject({ preparing: true, playing: false });
		expect(asked).toBe(3 * S);
		playback.pause();
		gate.resolve();
		await settle();
		expect(playback.state).toMatchObject({ preparing: false, playing: false });
	});

	test("going away in the part past the end stops the run on the timeline's end", async () => {
		const { clock, playback } = setup(24 * S);
		playback.accompany(companion());
		playback.play();
		await settle();
		clock.pass(26_000);
		playback.accompany(null);
		expect(playback.state).toMatchObject({
			playing: false,
			time_us: 24 * S,
			past_us: 0,
			end_us: 24 * S,
		});
	});

	test("a timeline that grows or shrinks keeps the run's time", async () => {
		const { clock, playback } = setup(24 * S);
		playback.accompany(companion());
		playback.play();
		await settle();
		clock.pass(26_000);
		playback.pause();
		playback.setDuration(25 * S);
		expect(playback.state).toMatchObject({ time_us: 25 * S, past_us: S });
		playback.setDuration(0);
		expect(playback.state).toMatchObject({ time_us: 0, past_us: 26 * S });
	});

	test("a seek stays on the timeline and ends the part past it", async () => {
		const { clock, playback } = setup(24 * S);
		playback.accompany(companion());
		playback.play();
		await settle();
		clock.pass(26_000);
		playback.pause();
		playback.seek(40 * S);
		expect(playback.state).toMatchObject({ time_us: 24 * S, past_us: 0 });
	});

	test("the timeline is quiet while the companion is the one heard", () => {
		const { playback } = setup(24 * S);
		playback.accompany(companion({ sounding: true }));
		expect(playback.state.quiet).toBe(true);
		playback.accompany(companion());
		expect(playback.state.quiet).toBe(false);
		playback.accompany(companion({ sounding: true }));
		playback.accompany(null);
		expect(playback.state.quiet).toBe(false);
	});
});
