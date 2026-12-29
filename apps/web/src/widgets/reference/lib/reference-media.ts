// The reference's `<video>` as 같이 보기 drives it (features/playback ReferenceMedia, #2543). A video takes one seek at a
// time: while it is on its way to a picture only the last place asked for is kept, so moving the bar or the 훑기 line
// never queues up pictures nobody waits for.
import type { ReferenceMedia } from "@/features/playback";
import { waitForPreview } from "@/shared/lib/compositor/preview-wait.ts";

/** How long play waits for the reference's picture before the video plays on alone. */
const READY_WAIT_MS = 8_000;
/** This close to its end a video never says it has more to play. */
const END_S = 0.25;

export interface VideoMedia extends ReferenceMedia {
	/** Lets the element go. */
	dispose(): void;
}

export function videoMedia(video: HTMLVideoElement): VideoMedia {
	let next: number | undefined;
	const put = (us: number) => {
		video.currentTime = us / 1e6;
	};
	const seeked = () => {
		if (next === undefined) return;
		const to = next;
		next = undefined;
		put(to);
	};
	video.addEventListener("seeked", seeked);
	const canPlay = () =>
		next === undefined &&
		!video.seeking &&
		(video.readyState >= video.HAVE_FUTURE_DATA ||
			(video.readyState >= video.HAVE_CURRENT_DATA &&
				video.duration - video.currentTime < END_S));
	return {
		currentUs: () => next ?? Math.round(video.currentTime * 1e6),
		seekUs: (us) => {
			if (video.seeking) next = us;
			else put(us);
		},
		// a video that has ended would start over from its beginning; the run ends a frame or two after it
		play: async () => {
			if (!video.ended) await video.play();
		},
		pause: () => video.pause(),
		isPlaying: () => !video.paused && !video.ended,
		isSeeking: () => video.seeking || next !== undefined,
		setRate: (rate) => {
			if (video.playbackRate !== rate) video.playbackRate = rate;
		},
		setMuted: (muted) => {
			video.muted = muted;
		},
		ready: (signal) => {
			const events = ["canplay", "seeked", "loadeddata", "error"] as const;
			let check = () => {};
			const work = new Promise<void>((resolve, reject) => {
				check = () => {
					if (video.error) reject(new Error(video.error.message));
					else if (canPlay()) resolve();
				};
				for (const e of events) video.addEventListener(e, check);
				check();
			});
			return waitForPreview(work, signal, READY_WAIT_MS).finally(() => {
				for (const e of events) video.removeEventListener(e, check);
			});
		},
		dispose: () => video.removeEventListener("seeked", seeked),
	};
}
