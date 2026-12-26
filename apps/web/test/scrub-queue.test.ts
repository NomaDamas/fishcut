import { describe, expect, test } from "bun:test";
import {
	createLatestScrubQueue,
	type ScrubFrameClock,
} from "../src/widgets/timeline/lib/scrub-queue.ts";

class ManualClock implements ScrubFrameClock {
	#next = 0;
	#callbacks = new Map<number, () => void>();
	request(callback: () => void): number {
		const handle = ++this.#next;
		this.#callbacks.set(handle, callback);
		return handle;
	}
	cancel(handle: number): void {
		this.#callbacks.delete(handle);
	}
	flush(): void {
		const callbacks = [...this.#callbacks.values()];
		this.#callbacks.clear();
		for (const callback of callbacks) callback();
	}
	get pending(): number {
		return this.#callbacks.size;
	}
}

describe("timeline scrub queue", () => {
	test("publishes only the latest pointer position per frame", () => {
		const clock = new ManualClock();
		const seen: (number | null)[] = [];
		const queue = createLatestScrubQueue((time) => seen.push(time), clock);
		queue.enqueue(100);
		queue.enqueue(200);
		queue.enqueue(300);
		expect(clock.pending).toBe(1);
		clock.flush();
		expect(seen).toEqual([300]);
		queue.enqueue(null);
		clock.flush();
		expect(seen).toEqual([300, null]);
	});

	test("cancel drops a pending hover update", () => {
		const clock = new ManualClock();
		const seen: (number | null)[] = [];
		const queue = createLatestScrubQueue((time) => seen.push(time), clock);
		queue.enqueue(100);
		queue.cancel();
		clock.flush();
		expect(seen).toEqual([]);
	});
});
