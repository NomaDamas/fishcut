// The reference's `<video>` as 같이 보기 drives it (widgets/reference/lib/reference-media.ts, #2543), against a stand-in
// element. The browser run is reference-view.e2e.test.ts.
import { expect, test } from "bun:test";
import { Playback, ReferenceView } from "../src/features/playback/index.ts";
import { videoMedia } from "../src/widgets/reference/lib/reference-media.ts";

class StandIn extends EventTarget {
	currentTime = 0;
	duration = 5;
	seeking = false;
	paused = true;
	ended = false;
	playbackRate = 1;
	muted = true;
	plays = 0;
	/** A browser starts a video that has ended over from its beginning. */
	play = async () => {
		if (this.ended) this.currentTime = 0;
		this.ended = false;
		this.paused = false;
		this.plays++;
	};
	pause = () => {
		this.paused = true;
	};
}

const media = (video: StandIn) =>
	videoMedia(video as unknown as HTMLVideoElement);

test("a video that reached its end is not started over from its beginning", async () => {
	const video = new StandIn();
	video.currentTime = 5;
	video.ended = true;
	await media(video).play();
	expect(video).toMatchObject({ currentTime: 5, plays: 0 });
	video.ended = false;
	await media(video).play();
	expect(video.plays).toBe(1);
});

test("while it is on its way to a picture, only the last place asked for is kept", () => {
	const video = new StandIn();
	const driven = media(video);
	driven.seekUs(1_000_000);
	expect(video.currentTime).toBe(1);
	video.seeking = true;
	driven.seekUs(2_000_000);
	driven.seekUs(3_000_000);
	expect(video.currentTime).toBe(1);
	expect(driven.currentUs()).toBe(3_000_000);
	video.seeking = false;
	video.dispatchEvent(new Event("seeked"));
	expect(video.currentTime).toBe(3);
});

/** A video on a clock of its own, in a browser that takes this long for a seek: it stands on its new picture meanwhile. */
class SlowVideo extends EventTarget {
	readonly HAVE_CURRENT_DATA = 2;
	readonly HAVE_FUTURE_DATA = 3;
	readonly readyState = 4;
	readonly error = null;
	readonly duration = 60;
	readonly ended = false;
	seeking = false;
	paused = true;
	playbackRate = 1;
	muted = true;
	seeks = 0;
	#at = 0;
	#left = 0;
	constructor(private readonly takes: number) {
		super();
	}
	get currentTime(): number {
		return this.#at;
	}
	set currentTime(at: number) {
		this.#at = at;
		this.#left = this.takes;
		this.seeking = true;
		this.seeks++;
	}
	play = async () => {
		this.paused = false;
	};
	pause = () => {
		this.paused = true;
	};
	pass(ms: number): void {
		if (this.seeking) {
			this.#left -= ms;
			if (this.#left > 0) return;
			this.seeking = false;
			this.dispatchEvent(new Event("seeked"));
		} else if (!this.paused) this.#at += (ms / 1000) * this.playbackRate;
	}
}

/** Puts it beside a timeline that plays already, a second in, and lets so many seconds pass. How far it is from the
 *  playhead after each of them, ms. */
function join(video: SlowVideo, seconds: number): number[] {
	let ms = 0;
	let next: (() => void) | undefined;
	const playback = new Playback({
		now: () => ms,
		frame: (callback) => {
			next = callback;
			return 1;
		},
		cancel: () => {
			next = undefined;
		},
	});
	const pass = (frames: number) => {
		for (let i = 0; i < frames; i++) {
			ms += 20;
			video.pass(20);
			const callback = next;
			next = undefined;
			callback?.();
		}
	};
	playback.setDuration(60_000_000);
	playback.play();
	pass(50);
	const view = new ReferenceView(playback);
	view.open("asset_a", 60_000_000);
	view.attach("asset_a", videoMedia(video as unknown as HTMLVideoElement));
	return Array.from({ length: seconds }, () => {
		pass(50);
		return Math.round(video.currentTime * 1000 - playback.state.time_us / 1000);
	});
}

test.each([
	["quick", 60],
	["slower than the drift that asks for one", 400],
	["very slow", 1200],
])(
	"a reference whose seeks are %s plays with the timeline after a few of them",
	(_, takes) => {
		const video = new SlowVideo(takes);
		const drifts = join(video, 10);
		const said = `drifts after each second: ${drifts}, ${video.seeks} seeks`;
		expect(video.seeks, said).toBeLessThanOrEqual(3);
		for (const drift of drifts.slice(6))
			expect(Math.abs(drift), said).toBeLessThan(100);
	},
);
