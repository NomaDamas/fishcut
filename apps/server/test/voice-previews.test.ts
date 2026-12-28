import { afterAll, describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	ElevenLabsProvider,
	ModelCatalog,
	ProviderRegistry,
	type ProviderSet,
	TypecastProvider,
} from "@fishcut/core/providers";
import { ProviderDiscoveryService } from "../src/provider-discovery.ts";
import {
	PREVIEW_TTL_MS,
	VoicePreviewService,
	voicePreviewRoute,
} from "../src/speech/voice-previews.ts";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync("/tmp/fc-voice-preview-test.");
	dirs.push(d);
	return d;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const SAMPLE =
	"https://storage.googleapis.com/eleven-public-prod/premade/v1.mp3";
const mp3 = new Uint8Array([
	0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
]);

/** An ElevenLabs whose network is this function: the list, the sample hosts and a log of every address. */
function setup(
	behave: (url: string, calls: string[]) => Response | undefined = () =>
		undefined,
	options: { key?: string; voices?: () => unknown[] } = {},
) {
	const calls: string[] = [];
	const sampleInits: (RequestInit | undefined)[] = [];
	let voices =
		options.voices ??
		(() => [{ voice_id: "v1", name: "One", preview_url: SAMPLE }]);
	const fetcher: typeof fetch = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			calls.push(url);
			if (url.includes("storage.googleapis.com")) sampleInits.push(init);
			const custom = behave(url, calls);
			if (custom) return custom;
			if (url.includes("/v1/models"))
				return Response.json([
					{ model_id: "m1", name: "M1", can_do_text_to_speech: true },
				]);
			if (url.includes("/v2/voices"))
				return Response.json({ voices: voices(), has_more: false });
			if (url.startsWith("https://storage.googleapis.com/eleven-"))
				return new Response(mp3, { headers: { "content-type": "audio/mpeg" } });
			return new Response("no", { status: 404 });
		},
		{ preconnect: fetch.preconnect },
	);
	const key = options.key ?? "test-key";
	const provider = new ElevenLabsProvider({
		keys: () => key || undefined,
		fetch: fetcher,
	});
	const set: ProviderSet = {
		registry: new ProviderRegistry().register(provider),
		catalog: new ModelCatalog(
			ModelCatalog.shipped()
				.list()
				.filter((m) => m.served_by === "elevenlabs"),
		),
	};
	let now = 1_000_000;
	const dataDir = tmp();
	const discovery = new ProviderDiscoveryService(set, dataDir, () => now);
	const service = new VoicePreviewService(discovery, dataDir, () => now);
	return {
		calls,
		sampleInits,
		discovery,
		service,
		dataDir,
		setVoices: (v: () => unknown[]) => (voices = v),
		advance: (ms: number) => {
			now += ms;
		},
	};
}
const samples = (calls: string[]) =>
	calls.filter((u) => u.includes("storage.googleapis.com"));

describe("미리듣기 (voice previews)", () => {
	test("the page sees preview: true and never the sample address", async () => {
		const t = setup();
		const row = await t.discovery.ensure("elevenlabs");
		const json = JSON.stringify(row);
		expect(json).not.toContain("storage.googleapis.com");
		expect(json).not.toContain("preview_url");
		const voice = row.models[0]?.options[0]?.values?.[0];
		expect(voice).toEqual({ id: "v1", label: "One", preview: true });
	});

	test("the first play fetches once, writes the user cache, and the next play reads it", async () => {
		const t = setup();
		const a = await t.service.get("elevenlabs", "v1");
		expect(a.type).toBe("audio/mpeg");
		expect([...a.bytes]).toEqual([...mp3]);
		expect(samples(t.calls)).toHaveLength(1);
		const folder = join(t.dataDir, "voice-previews", "elevenlabs");
		expect(readdirSync(folder).sort()).toEqual(["v1.json", "v1.mp3"]);
		const b = await t.service.get("elevenlabs", "v1");
		expect([...b.bytes]).toEqual([...mp3]);
		expect(samples(t.calls)).toHaveLength(1);
	});

	test("the sample request carries no key and no redirect, and a synthesis path is never called", async () => {
		const t = setup();
		await t.service.get("elevenlabs", "v1");
		expect(t.sampleInits).toHaveLength(1);
		expect(t.sampleInits[0]?.headers).toBeUndefined();
		expect(t.sampleInits[0]?.method).toBe("GET");
		expect(t.sampleInits[0]?.redirect).toBe("error");
		expect(t.calls.some((u) => u.includes("text-to-speech"))).toBe(false);
	});

	test("a sample is fetched again after 30 days, and when its address (not only its signature) changes", async () => {
		let address = SAMPLE;
		const t = setup(undefined, {
			voices: () => [{ voice_id: "v1", name: "One", preview_url: address }],
		});
		await t.service.get("elevenlabs", "v1");
		t.advance(PREVIEW_TTL_MS + 1);
		await t.service.get("elevenlabs", "v1");
		expect(samples(t.calls)).toHaveLength(2);
		// the list is read again after its 5 minute cache; a new signature on the same file is the same sample
		t.advance(6 * 60 * 1000);
		address = `${SAMPLE}?payload=new-signature`;
		await t.service.get("elevenlabs", "v1");
		expect(samples(t.calls)).toHaveLength(2);
		t.advance(6 * 60 * 1000);
		address =
			"https://storage.googleapis.com/eleven-public-prod/premade/v1-new.mp3";
		await t.service.get("elevenlabs", "v1");
		expect(samples(t.calls)).toHaveLength(3);
	});

	test("an expired sample address makes one list read and one more try; the same address fails with 502", async () => {
		let lists = 0;
		const t = setup(
			(url) =>
				url.includes("stale")
					? new Response("gone", { status: 403 })
					: undefined,
			{
				voices: () => [
					{
						voice_id: "v1",
						name: "One",
						preview_url: `https://storage.googleapis.com/eleven-public-prod/${++lists === 1 ? "stale" : "fresh"}.mp3`,
					},
				],
			},
		);
		const got = await t.service.get("elevenlabs", "v1");
		expect([...got.bytes]).toEqual([...mp3]);
		// the stale address was tried first, then the refreshed list gave the new address
		expect(samples(t.calls).map((u) => u.split("/").pop())).toEqual([
			"stale.mp3",
			"fresh.mp3",
		]);

		const same = setup((url) =>
			url.includes("storage.googleapis.com")
				? new Response("gone", { status: 404 })
				: undefined,
		);
		await expect(same.service.get("elevenlabs", "v1")).rejects.toMatchObject({
			status: 502,
		});
		expect(samples(same.calls)).toHaveLength(1);
	});

	test("no key, unknown voice, a voice without a sample, a bad id and a provider without samples are refused", async () => {
		const noKey = setup(undefined, { key: "" });
		await expect(noKey.service.get("elevenlabs", "v1")).rejects.toMatchObject({
			status: 403,
		});
		expect(noKey.calls).toHaveLength(0);

		const t = setup(undefined, {
			voices: () => [
				{ voice_id: "v1", name: "One", preview_url: SAMPLE },
				{ voice_id: "plain", name: "Plain" },
			],
		});
		await expect(t.service.get("elevenlabs", "nope")).rejects.toMatchObject({
			status: 404,
		});
		await expect(t.service.get("elevenlabs", "plain")).rejects.toMatchObject({
			status: 404,
		});
		await expect(
			t.service.get("elevenlabs", "../../etc/passwd"),
		).rejects.toMatchObject({ status: 400 });
		await expect(t.service.get("elevenlabs", "a.b")).rejects.toMatchObject({
			status: 400,
		});
		await expect(t.service.get("nope", "v1")).rejects.toMatchObject({
			status: 404,
		});
		expect(samples(t.calls)).toHaveLength(0);
	});

	test("only the provider's own sample hosts are fetched, only audio, only a bounded size", async () => {
		const evil = setup(undefined, {
			voices: () => [
				{
					voice_id: "v1",
					name: "One",
					preview_url: "https://evil.example/a.mp3",
				},
				{
					voice_id: "v2",
					name: "Two",
					preview_url: "http://storage.googleapis.com/eleven-x/a.mp3",
				},
				{
					voice_id: "v3",
					name: "Three",
					preview_url: "https://storage.googleapis.com/other-bucket/a.mp3",
				},
			],
		});
		// an address the provider does not allow is dropped when the list is read: the page sees no sample
		const row = await evil.discovery.ensure("elevenlabs");
		expect(row.models[0]?.options[0]?.values?.some((v) => v.preview)).toBe(
			false,
		);
		for (const id of ["v1", "v2", "v3"])
			await expect(evil.service.get("elevenlabs", id)).rejects.toMatchObject({
				status: 404,
			});
		expect(
			evil.calls.some((u) => /evil|other-bucket|http:\/\/storage/.test(u)),
		).toBe(false);

		// the bytes decide, not the header: a bucket that says text/plain for MP3 plays, a page that says audio/mpeg does not
		const plain = setup((url) =>
			url.includes("storage.googleapis.com")
				? new Response(mp3, { headers: { "content-type": "text/plain" } })
				: undefined,
		);
		expect((await plain.service.get("elevenlabs", "v1")).type).toBe(
			"audio/mpeg",
		);
		const html = setup((url) =>
			url.includes("storage.googleapis.com")
				? new Response("<html><body>not audio</body></html>", {
						headers: { "content-type": "audio/mpeg" },
					})
				: undefined,
		);
		await expect(html.service.get("elevenlabs", "v1")).rejects.toMatchObject({
			status: 502,
		});
		const big = setup((url) =>
			url.includes("storage.googleapis.com")
				? new Response(new Uint8Array(6 * 1024 * 1024), {
						headers: { "content-type": "audio/mpeg" },
					})
				: undefined,
		);
		await expect(big.service.get("elevenlabs", "v1")).rejects.toMatchObject({
			status: 502,
		});
		expect(
			existsSync(join(big.dataDir, "voice-previews", "elevenlabs", "v1.mp3")),
		).toBe(false);
	});

	test("the route serves the audio with Range, and the cache is per user data folder", async () => {
		const t = setup();
		const req = (range?: string) =>
			new Request("http://x/api/providers/elevenlabs/voices/v1/preview", {
				headers: range ? { range } : {},
			});
		const parts = ["api", "providers", "elevenlabs", "voices", "v1", "preview"];
		const full = await voicePreviewRoute(req(), parts, t.service);
		expect(full?.status).toBe(200);
		expect(full?.headers.get("content-type")).toBe("audio/mpeg");
		const part = await voicePreviewRoute(req("bytes=0-3"), parts, t.service);
		assert.ok(part);
		expect(part.status).toBe(206);
		expect(new Uint8Array(await part.arrayBuffer())).toEqual(mp3.slice(0, 4));
		expect(
			await voicePreviewRoute(
				req(),
				["api", "providers", "elevenlabs"],
				t.service,
			),
		).toBeUndefined();
	});

	test("Typecast: its own static host is allowed", async () => {
		const calls: string[] = [];
		const fetcher: typeof fetch = Object.assign(
			async (input: RequestInfo | URL) => {
				const url = String(input);
				calls.push(url);
				if (url.includes("/v3/voices"))
					return Response.json([
						{
							voice_id: "tc_1",
							voice_name: { kor: "알더" },
							models: [{ version: "ssfm-v31" }],
							preview_url: "https://static2.typecast.ai/c/alder.mp3",
						},
					]);
				return new Response(mp3, { headers: { "content-type": "audio/mpeg" } });
			},
			{ preconnect: fetch.preconnect },
		);
		const p = new TypecastProvider({ keys: () => "k", fetch: fetcher });
		const set: ProviderSet = {
			registry: new ProviderRegistry().register(p),
			catalog: new ModelCatalog(
				ModelCatalog.shipped()
					.list()
					.filter((m) => m.served_by === "typecast"),
			),
		};
		const dataDir = tmp();
		const discovery = new ProviderDiscoveryService(set, dataDir);
		const service = new VoicePreviewService(discovery, dataDir);
		const got = await service.get("typecast", "tc_1");
		expect(got.type).toBe("audio/mpeg");
		expect(calls.some((u) => u.includes("static2.typecast.ai"))).toBe(true);
	});
});
