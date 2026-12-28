// #2222: a program that did not start and an answer that could not be read say which of the two it was, with the cause
// the runtime named and never its words (they can hold an address with a key).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerJson, connectionText, startFailure } from "./external.ts";
import { ProviderError } from "./provider.ts";

const thrown = async (run: () => unknown): Promise<ProviderError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof ProviderError) return error;
		throw error;
	}
	throw new Error("nothing was thrown");
};

describe("a program that did not start", () => {
	const started = (program: string) =>
		thrown(() => {
			try {
				Bun.spawn([program]);
			} catch (error) {
				throw startFailure(error, "tool");
			}
		});

	test("no such program: tool_missing", async () => {
		const error = await started("fishcut-no-such-program");
		expect(error.code).toBe("tool_missing");
		expect(error.message).toBe("tool is not on PATH");
	});

	test("a program that is there but may not run is not called missing", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fc-external."));
		try {
			const file = join(dir, "tool");
			writeFileSync(file, "#!/bin/sh\n", { mode: 0o644 });
			const error = await started(file);
			expect(error.code).toBe("tool_not_started");
			expect(error.message).toBe("tool could not be started (EACCES)");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("the caller's install words are used only for a missing program", () => {
		const missing = Object.assign(new Error("x"), { code: "ENOENT" });
		const full = Object.assign(new Error("x"), { code: "EMFILE" });
		expect(startFailure(missing, "yt-dlp", "install it").message).toBe(
			"install it",
		);
		expect(startFailure(full, "yt-dlp", "install it").message).toBe(
			"yt-dlp could not be started (EMFILE)",
		);
	});
});

describe("a connection that failed", () => {
	test("names the runtime's code, not its words", async () => {
		const address = "http://127.0.0.1:1/?api_key=SECRETVALUE";
		const error = await fetch(address).then(
			() => undefined,
			(e: unknown) => e,
		);
		const text = connectionText("서비스에 연결할 수 없습니다", error);
		expect(text).toMatch(
			/^서비스에 연결할 수 없습니다 \((ConnectionRefused|ECONNREFUSED)\)$/,
		);
	});

	test("says so when nothing is named", () => {
		expect(connectionText("연결 실패", new Error("key=SECRETVALUE"))).toBe(
			"연결 실패 (원인 미확인)",
		);
	});
});

describe("an answer read as JSON", () => {
	const lost = () =>
		new Response(
			new ReadableStream({
				start(c) {
					c.enqueue(new TextEncoder().encode('{"a":'));
					c.error(
						Object.assign(new Error("https://x/?key=SECRETVALUE"), {
							code: "ECONNRESET",
						}),
					);
				},
			}),
		);

	test("a connection lost half way is not called bad JSON", async () => {
		const error = await thrown(() =>
			answerJson(lost(), "bad_result", {
				bad: "답이 JSON이 아닙니다",
				lost: "답을 끝까지 받지 못했습니다",
			}),
		);
		expect(error.code).toBe("bad_result");
		expect(error.message).toBe("답을 끝까지 받지 못했습니다 (ECONNRESET)");
	});

	test("something that is not JSON: the status, the type and the size, never the body", async () => {
		const error = await thrown(() =>
			answerJson(
				new Response("<html>SECRETVALUE</html>", {
					status: 200,
					headers: { "content-type": "text/html; charset=utf-8" },
				}),
				"bad_response",
				{ bad: "답이 JSON이 아닙니다", lost: "x" },
			),
		);
		expect(error.code).toBe("bad_response");
		expect(error.message).toBe(
			"답이 JSON이 아닙니다 (HTTP 200, text/html, 24 bytes)",
		);
	});

	test("an answer that is JSON comes back as it is", async () => {
		expect(
			await answerJson(Response.json([1]), "x", { bad: "", lost: "" }),
		).toEqual([1]);
	});
});
