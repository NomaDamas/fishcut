// Inworld samples through the same cache as the others (#1276): an authenticated call, asked once per voice, never a synthesis.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	InworldProvider,
	ModelCatalog,
	ProviderRegistry,
	type ProviderSet,
} from "@fishcut/core/providers";
import { ProviderDiscoveryService } from "../src/provider-discovery.ts";
import { VoicePreviewService } from "../src/speech/voice-previews.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const mp3 = Buffer.from([
	0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
]);

function setup(key = "test-inworld-key") {
	const calls: { url: string; auth: string | null }[] = [];
	const fetcher: typeof fetch = Object.assign(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			calls.push({
				url: url.pathname,
				auth: new Headers(init?.headers).get("authorization"),
			});
			if (url.pathname === "/voices/v1/voices")
				return Response.json({
					voices: [
						{ voiceId: "Hana", displayName: "Hana", languageCode: "ko-KR" },
					],
				});
			if (url.pathname === "/tts/v1/voice:preview")
				return Response.json({ audioContent: mp3.toString("base64") });
			return new Response("no", { status: 404 });
		},
		{ preconnect: fetch.preconnect },
	);
	const provider = new InworldProvider({
		keys: () => key || undefined,
		fetch: fetcher,
		baseUrl: "http://127.0.0.1:9",
	});
	const set: ProviderSet = {
		registry: new ProviderRegistry().register(provider),
		catalog: new ModelCatalog(
			ModelCatalog.shipped()
				.list()
				.filter((m) => m.served_by === "inworld"),
		),
	};
	const dataDir = mkdtempSync("/tmp/fc-voice-preview-inworld.");
	dirs.push(dataDir);
	const discovery = new ProviderDiscoveryService(set, dataDir);
	return {
		calls,
		dataDir,
		discovery,
		service: new VoicePreviewService(discovery, dataDir),
	};
}

describe("Inworld 미리듣기", () => {
	test("the page sees preview: true only, the first play asks once and the next reads the cache", async () => {
		const t = setup();
		const row = await t.discovery.ensure("inworld");
		expect(JSON.stringify(row)).not.toContain("voice:preview");
		expect(row.models[0]?.options[0]?.values?.[0]).toMatchObject({
			id: "Hana",
			preview: true,
		});
		const a = await t.service.get("inworld", "Hana");
		expect(a.type).toBe("audio/mpeg");
		expect([...a.bytes]).toEqual([...mp3]);
		await t.service.get("inworld", "Hana");
		const previews = t.calls.filter((c) => c.url === "/tts/v1/voice:preview");
		expect(previews).toHaveLength(1);
		expect(previews[0]?.auth).toBe("Basic test-inworld-key");
		expect(t.calls.some((c) => c.url === "/tts/v1/voice")).toBe(false);
		expect(
			readdirSync(join(t.dataDir, "voice-previews", "inworld")).sort(),
		).toEqual(["Hana.json", "Hana.mp3"]);
	});

	test("no key: no list and no sample", async () => {
		const t = setup("");
		await expect(t.service.get("inworld", "Hana")).rejects.toMatchObject({
			status: 403,
		});
		expect(t.calls).toHaveLength(0);
	});
});
