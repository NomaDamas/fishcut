// 미리듣기 addresses: a sample is read only from the provider's own sample hosts (or, in tests, its own fake service).
import { describe, expect, test } from "bun:test";
import { ModelCatalog } from "./catalog.ts";
import { ElevenLabsProvider } from "./remote/elevenlabs.ts";
import { TypecastProvider } from "./remote/typecast.ts";

/** An address that carries a name and a password, built here so no such literal sits in the source. */
const withCredentials = (address: string) => {
	const u = new URL(address);
	u.username = "name";
	u.password = "secret";
	return u.href;
};
const GOOD = "https://storage.googleapis.com/eleven-public-prod/premade/a.mp3";
const mp3 = new Uint8Array([
	0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
]);
const answer = (voices: unknown[]): typeof fetch =>
	Object.assign(
		async (input: Parameters<typeof fetch>[0]) =>
			String(input).includes("/v1/models")
				? Response.json([{ model_id: "m", can_do_text_to_speech: true }])
				: Response.json({ voices, has_more: false }),
		{ preconnect: fetch.preconnect },
	);
const ctx = {
	models: ModelCatalog.shipped()
		.list()
		.filter((m) => m.served_by === "elevenlabs"),
	config: { model_paths: {} },
	signal: AbortSignal.timeout(1000),
};

describe("voice preview addresses", () => {
	test("a real-base provider keeps only an allowed https address; loopback, http, other hosts and credentials are dropped", async () => {
		const bad = [
			"http://127.0.0.1:8080/a.mp3",
			"http://localhost/a.mp3",
			"https://localhost/a.mp3",
			"https://127.0.0.1/a.mp3",
			"http://storage.googleapis.com/eleven-x/a.mp3",
			"https://storage.googleapis.com/other-bucket/a.mp3",
			"https://evil.example/a.mp3",
			withCredentials("https://storage.googleapis.com/eleven-x/a.mp3"),
			"not a url",
		];
		const p = new ElevenLabsProvider({
			keys: () => "k",
			fetch: answer([
				{ voice_id: "good", name: "Good", preview_url: GOOD },
				...bad.map((u, i) => ({
					voice_id: `bad${i}`,
					name: `Bad ${i}`,
					preview_url: u,
				})),
			]),
		});
		const result = await p.discover(ctx);
		const values = result.models[0]?.options[0]?.values ?? [];
		expect(values.find((v) => v.id === "good")?.preview_url).toBe(GOOD);
		for (const v of values.filter((x) => x.id !== "good"))
			expect(v.preview_url).toBeUndefined();
	});

	test("fetching refuses a loopback address on a real-base provider without calling anything", async () => {
		const calls: string[] = [];
		const p = new ElevenLabsProvider({
			keys: () => "k",
			fetch: Object.assign(
				async (input: Parameters<typeof fetch>[0]) => {
					calls.push(String(input));
					return new Response(mp3);
				},
				{ preconnect: fetch.preconnect },
			),
		});
		for (const u of [
			"http://127.0.0.1:1234/a.mp3",
			"http://localhost/a.mp3",
			"http://[::1]/a.mp3",
			withCredentials("https://storage.googleapis.com/eleven-x/a.mp3"),
		])
			await expect(
				p.fetchVoicePreview(u, AbortSignal.timeout(1000)),
			).rejects.toMatchObject({ code: "bad_preview" });
		expect(calls).toEqual([]);
	});

	test("in a test run only the provider's own fake service origin is read: another port and a real host are refused", async () => {
		const calls: string[] = [];
		const p = new TypecastProvider({
			keys: () => "k",
			baseUrl: "http://127.0.0.1:4100",
			env: { FISHCUT_API_FAKE_ONLY: "1" },
			fetch: Object.assign(
				async (input: Parameters<typeof fetch>[0]) => {
					calls.push(String(input));
					return new Response(mp3);
				},
				{ preconnect: fetch.preconnect },
			),
		});
		const got = await p.fetchVoicePreview(
			"http://127.0.0.1:4100/c/a.mp3",
			AbortSignal.timeout(1000),
		);
		expect(got.type).toBe("audio/mpeg");
		for (const u of [
			"http://127.0.0.1:4101/c/a.mp3",
			"http://localhost:4100/c/a.mp3",
			"https://static2.typecast.ai/c/a.mp3",
		])
			await expect(
				p.fetchVoicePreview(u, AbortSignal.timeout(1000)),
			).rejects.toMatchObject({ code: "bad_preview" });
		expect(calls).toEqual(["http://127.0.0.1:4100/c/a.mp3"]);
	});
});
