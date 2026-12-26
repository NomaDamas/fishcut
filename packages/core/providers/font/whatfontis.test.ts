import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderError } from "../provider.ts";
import { readCandidates, WhatFontIsProvider } from "./whatfontis.ts";

const KEY = "wfi-test-key-0000";
const dirs: string[] = [];
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => {
	server?.stop(true);
	server = undefined;
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function still(): string {
	const d = mkdtempSync(join(tmpdir(), "wfi-"));
	dirs.push(d);
	const p = join(d, "shot_002_first.jpg");
	writeFileSync(p, "jpeg-bytes");
	return p;
}
const model = { id: "whatfontis-identify", params: { mode: "fast" } } as never;

/** A local stand-in for whatfontis.com/api2/: records the form, answers with `status` and `body`. */
function fake(status: number, body: string) {
	const seen: URLSearchParams[] = [];
	server = Bun.serve({
		port: 0,
		async fetch(req) {
			seen.push(new URLSearchParams(await req.text()));
			return new Response(body, { status });
		},
	});
	const provider = new WhatFontIsProvider({
		baseUrl: `http://127.0.0.1:${server.port}`,
		keys: (name) => (name === "WHATFONTIS_API_KEY" ? KEY : undefined),
		env: { FISHCUT_API_FAKE_ONLY: "1" },
	});
	return { provider, seen };
}

describe("WhatFontIs provider", () => {
	test("sends the still as base64 with the key in the form and reads ranked candidates", async () => {
		const { provider, seen } = fake(
			200,
			JSON.stringify([
				{ title: "Demo Sans", type: "Free", url: "https://example.test/f" },
				{ title: "Pro Serif", type: "Commercial" },
				{ title: "" },
			]),
		);
		const r = await provider.identify(
			{ model, image: still() },
			{ workDir: tmpdir(), allowPaid: true },
		);
		expect(r.candidates).toEqual([
			{ name: "Demo Sans", license: "free", url: "https://example.test/f" },
			{ name: "Pro Serif", license: "commercial", url: null },
		]);
		const form = seen[0];
		expect(form?.get("API_KEY")).toBe(KEY);
		expect(form?.get("IMAGEBASE64")).toBe("1");
		expect(form?.get("urlimagebase64")).toBe(
			Buffer.from("jpeg-bytes").toString("base64"),
		);
		expect(form?.get("limit")).toBe("5");
	});

	test("a job that did not allow a paid call is refused before any request", async () => {
		const { provider, seen } = fake(200, "[]");
		const err = await provider
			.identify({ model, image: still() }, { workDir: tmpdir() })
			.catch((e) => e);
		expect((err as ProviderError).code).toBe("paid_call_not_allowed");
		expect(seen).toHaveLength(0);
	});

	test("429 is rate_limited and retryable; the key never shows in the error", async () => {
		const { provider } = fake(429, `API rate limit exceeded ${KEY}`);
		const err = (await provider
			.identify(
				{ model, image: still() },
				{ workDir: tmpdir(), allowPaid: true },
			)
			.catch((e) => e)) as ProviderError;
		expect(err.code).toBe("rate_limited");
		expect(err.retryable).toBe(true);
		expect(err.message).not.toContain(KEY);
	});

	test("FISHCUT_API_FAKE_ONLY refuses the real service", async () => {
		const provider = new WhatFontIsProvider({
			keys: () => KEY,
			env: { FISHCUT_API_FAKE_ONLY: "1" },
		});
		const err = await provider
			.identify(
				{ model, image: still() },
				{ workDir: tmpdir(), allowPaid: true },
			)
			.catch((e) => e);
		expect((err as ProviderError).code).toBe("real_call_blocked");
	});

	test("FISHCUT_API_BASE_WHATFONTIS replaces the address", () => {
		const provider = new WhatFontIsProvider({
			env: { FISHCUT_API_BASE_WHATFONTIS: "http://127.0.0.1:9/" },
		});
		expect(provider.baseUrl).toBe("http://127.0.0.1:9");
	});

	test("an answer that is not a list is bad_result", () => {
		expect(() => readCandidates({ error: 1 })).toThrow(ProviderError);
	});
});
