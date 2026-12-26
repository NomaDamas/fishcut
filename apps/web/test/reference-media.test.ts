// The reference's `<video>` as 같이 보기 drives it (widgets/reference/lib/reference-media.ts, #2543), against a stand-in
// element. The browser run is reference-view.e2e.test.ts.
import { expect, test } from "bun:test";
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
