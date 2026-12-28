/** Keeps only the latest timeline hover position and publishes it once per animation frame. */
export interface ScrubFrameClock {
	request(callback: () => void): number;
	cancel(handle: number): void;
}

const browserClock: ScrubFrameClock = {
	request: (callback) => requestAnimationFrame(callback),
	cancel: (handle) => cancelAnimationFrame(handle),
};

export function createLatestScrubQueue(
	publish: (timeUs: number | null) => void,
	clock: ScrubFrameClock = browserClock,
): { enqueue(timeUs: number | null): void; cancel(): void } {
	let pending: number | null = null;
	let handle: number | undefined;
	const enqueue = (timeUs: number | null) => {
		pending = timeUs;
		if (handle !== undefined) return;
		handle = clock.request(() => {
			handle = undefined;
			publish(pending);
		});
	};
	return {
		enqueue,
		cancel: () => {
			if (handle !== undefined) clock.cancel(handle);
			handle = undefined;
		},
	};
}
