// What the preview's error line shows when a picture file cannot be read (#1681): Korean, with the status and the
// file address kept, and the error class that tells "the file is not in the project" from a failed read unchanged.
import { afterEach, describe, expect, test } from "bun:test";
import {
	ImageSource,
	MediaMissingError,
} from "../src/shared/lib/compositor/sources.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

const answer = (status: number) => {
	globalThis.fetch = (async () =>
		new Response("", { status })) as unknown as typeof fetch;
};
const URL_OF = "/api/projects/p1/media/asset_a";

describe("a picture file that cannot be read", () => {
	test("a failed read names the kind, the status and the address in Korean", async () => {
		answer(500);
		const error = await new ImageSource(URL_OF).picture().catch((e) => e);
		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(MediaMissingError);
		expect((error as Error).message).toBe(
			`이미지 파일을 받지 못했습니다 (500): ${URL_OF}`,
		);
	});

	test("a file the daemon does not have keeps its class and says so in Korean", async () => {
		answer(404);
		const error = await new ImageSource(URL_OF).picture().catch((e) => e);
		expect(error).toBeInstanceOf(MediaMissingError);
		expect((error as MediaMissingError).name).toBe("MediaMissingError");
		expect((error as MediaMissingError).url).toBe(URL_OF);
		expect((error as MediaMissingError).message).toBe(
			`파일이 프로젝트에 없습니다 (404): ${URL_OF}`,
		);
	});
});

// b760b2799, 36cf7db75: a missing asset is distinguishable from a retryable read, regardless of its address.
test("only 404 classifies the picture as missing and each failed read reports its own status and address", async () => {
	for (const status of [400, 403, 404, 408, 409, 429, 500, 502, 503, 504]) {
		for (const name of ["still", "한글 이름", "a+b"]) {
			answer(status);
			const url = `/api/projects/p1/media/${encodeURIComponent(name)}`;
			const error = await new ImageSource(url).picture().catch((e) => e);
			expect(error instanceof MediaMissingError, `${status} ${name}`).toBe(
				status === 404,
			);
			expect(error.message).toContain(String(status));
			expect(error.message).toContain(url);
			expect(error.message).toMatch(/[가-힣]/);
		}
	}
});
