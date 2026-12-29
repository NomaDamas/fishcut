import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
	clearPosterCache,
	loadPoster,
	requestPoster,
} from "../src/entities/project/model/poster-cache.ts";
import { daemon } from "../src/shared/api/index.ts";

const url = "/api/projects/p1/poster?base=instance%230";

afterEach(() => clearPosterCache());

describe("project poster cache", () => {
	test("shares an in-flight poll and reuses its ready picture", async () => {
		let calls = 0;
		const poster = spyOn(daemon, "poster").mockImplementation(async () => {
			calls += 1;
			if (calls === 1) return { state: "pending", retryMs: 1 };
			return {
				state: "ready",
				blob: new Blob(["poster"], { type: "image/jpeg" }),
			};
		});

		const [first, second] = await Promise.all([
			loadPoster(url),
			loadPoster(url),
		]);
		expect(calls).toBe(2);
		expect(first).toEqual(second);
		expect(first.state).toBe("ready");

		const third = await loadPoster(url);
		expect(third).toEqual(first);
		expect(calls).toBe(2);
		poster.mockRestore();
	});

	test("keeps a daemon none result without polling it again", async () => {
		const poster = spyOn(daemon, "poster").mockResolvedValue({
			state: "none",
		});

		expect(await loadPoster(url)).toEqual({ state: "none" });
		expect(await loadPoster(url)).toEqual({ state: "none" });
		expect(poster).toHaveBeenCalledTimes(1);
		poster.mockRestore();
	});

	test("cancels a pending poll after its last card leaves", async () => {
		let signal: AbortSignal | undefined;
		const poster = spyOn(daemon, "poster").mockImplementation(
			async (_url, requestSignal) => {
				signal = requestSignal;
				return await new Promise<never>((_, reject) => {
					requestSignal?.addEventListener(
						"abort",
						() => reject(new DOMException("Aborted", "AbortError")),
						{ once: true },
					);
				});
			},
		);

		const request = requestPoster(url);
		request.release();
		await expect(request.promise).rejects.toThrow("Aborted");
		expect(signal?.aborted).toBe(true);
		poster.mockRestore();
	});
});
