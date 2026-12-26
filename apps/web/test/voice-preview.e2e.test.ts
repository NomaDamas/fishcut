// 미리듣기: real daemon preview route and cache, real Chromium. Only the service's network is a fixture, and it has
// no synthesis route at all: a request to one would fail the test.
import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	ElevenLabsProvider,
	listModels,
	ModelCatalog,
	ProviderRegistry,
	TypecastProvider,
} from "@fishcut/core/providers";
import { pcm16ToWav } from "../../../packages/core/providers/remote/wav.ts";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { ProviderDiscoveryService } from "../../server/src/provider-discovery.ts";
import { providerRoute } from "../../server/src/provider-routes.ts";
import {
	VoicePreviewService,
	voicePreviewRoute,
} from "../../server/src/speech/voice-previews.ts";

setDefaultTimeout(60000);
const tone = (seconds: number) => {
	const n = 24_000 * seconds;
	const pcm = Buffer.alloc(n * 2);
	for (let i = 0; i < n; i++)
		pcm.writeInt16LE(
			Math.round(6000 * Math.sin((2 * Math.PI * 440 * i) / 24_000)),
			i * 2,
		);
	return pcm16ToWav(pcm, 24_000);
};
browserTest(
	"a voice with a free sample plays and stops from the picker, one at a time; a voice without one has no control",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-voice-preview-ui.");
		const urls: string[] = [];
		const fake: typeof fetch = Object.assign(
			async (input: RequestInfo | URL) => {
				const url = String(input);
				urls.push(url);
				if (url.includes("/models"))
					return Response.json([
						{
							model_id: "eleven_multilingual_v2",
							name: "최신 음성",
							can_do_text_to_speech: true,
							languages: [{ language_id: "ko" }],
						},
					]);
				if (url.includes("/v2/voices"))
					return Response.json({
						voices: [
							{
								voice_id: "voice-a",
								name: "민지",
								labels: { language: "ko" },
								preview_url:
									"https://storage.googleapis.com/eleven-public-prod/a.wav",
							},
							{
								voice_id: "voice-b",
								name: "서준",
								labels: { language: "ko" },
								preview_url:
									"https://storage.googleapis.com/eleven-public-prod/b.wav",
							},
							{
								voice_id: "voice-c",
								name: "소리 없음",
								labels: { language: "ko" },
							},
						],
						has_more: false,
					});
				if (url.startsWith("https://storage.googleapis.com/eleven-"))
					return new Response(new Blob([tone(3) as Uint8Array<ArrayBuffer>]), {
						headers: { "content-type": "audio/wav" },
					});
				throw new Error(`unexpected request ${url}`);
			},
			{ preconnect: fetch.preconnect },
		);
		const set = {
			registry: new ProviderRegistry()
				.register(
					new ElevenLabsProvider({ keys: () => "fixture-key", fetch: fake }),
				)
				.register(new TypecastProvider({ keys: () => undefined })),
			catalog: ModelCatalog.shipped(),
		};
		const service = new ProviderDiscoveryService(set, tmp);
		const previews = new VoicePreviewService(service, tmp);
		const build = await Bun.build({
			entrypoints: [
				join(import.meta.dir, "voice-catalog-fixture.tsx"),
				join(import.meta.dir, "../src/app/styles.css"),
				join(import.meta.dir, "../src/shared/ui/tokens.css"),
			],
			outdir: join(tmp, "dist"),
			target: "browser",
			tsconfig: join(import.meta.dir, "../tsconfig.json"),
		});
		expect(build.success).toBe(true);
		const js = build.outputs.find((f) => f.path.endsWith(".js"));
		if (!js) throw new Error("missing JS");
		const sampleRequests: string[] = [];
		const server = Bun.serve({
			port: 0,
			async fetch(req) {
				const path = new URL(req.url).pathname;
				if (path === "/fixture.js") return new Response(Bun.file(js.path));
				if (path === "/fixture.css")
					return new Response(
						(
							await Promise.all(
								build.outputs
									.filter((f) => f.path.endsWith(".css"))
									.map((f) => f.text()),
							)
						).join("\n"),
						{ headers: { "content-type": "text/css" } },
					);
				if (path === "/api/models")
					return Response.json({ models: listModels(set) });
				if (path.startsWith("/api/providers")) {
					const parts = path.split("/").filter(Boolean);
					try {
						const sample = await voicePreviewRoute(req, parts, previews);
						if (sample) {
							sampleRequests.push(path);
							return sample;
						}
						return Response.json(
							await providerRoute(
								req.method,
								parts,
								async () => (await req.json()) as Record<string, unknown>,
								service,
							),
						);
					} catch (e) {
						return Response.json(
							{ ok: false, error: { code: "error", message: String(e) } },
							{ status: 400 },
						);
					}
				}
				return new Response(
					'<div id="root"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>',
					{ headers: { "content-type": "text/html" } },
				);
			},
		});
		const browser = await openBrowser({
			outDir: "/tmp/fishcut-1267-voice-preview",
			viewport: { width: 1280, height: 900 },
		});
		try {
			const { page } = browser;
			await page.goto(server.url.toString());
			await page
				.getByTestId("generation-audio-provider")
				.selectOption("elevenlabs");
			const input = page.getByTestId("generation-audio-voice");
			await input.waitFor();
			await input.click();
			const list = page.getByRole("listbox", {
				name: "목소리 목록",
				exact: true,
			});
			await list.getByRole("option").first().waitFor();
			const play = (name: string) =>
				list.getByRole("button", { name: `${name} 미리듣기`, exact: true });
			expect(await play("민지").count()).toBe(1);
			expect(await play("서준").count()).toBe(1);
			expect(
				await list
					.getByRole("option", { name: /소리 없음/ })
					.getByRole("button")
					.count(),
			).toBe(0);
			await browser.shot("voice-preview-list.png");

			await play("민지").click();
			await page
				.locator('[data-testid="voice-preview"][data-state="playing"]')
				.waitFor();
			// the click played the sample; it did not pick the voice
			expect(await input.inputValue()).toBe("");
			expect(sampleRequests).toEqual([
				"/api/providers/elevenlabs/voices/voice-a/preview",
			]);
			// another sample stops the first one
			await play("서준").click();
			await page
				.locator('[data-testid="voice-preview"][data-state="playing"]')
				.waitFor();
			expect(
				await page
					.locator('[data-testid="voice-preview"][data-state="playing"]')
					.count(),
			).toBe(1);
			expect(await play("서준 미리듣기 멈춤").count()).toBe(0);
			await list
				.getByRole("button", { name: "서준 미리듣기 멈춤", exact: true })
				.click();
			await page
				.locator('[data-testid="voice-preview"][data-state="idle"]')
				.first()
				.waitFor();
			expect(
				await page
					.locator('[data-testid="voice-preview"][data-state="playing"]')
					.count(),
			).toBe(0);
			// the second play of a sample comes from the daemon's cache: the service saw each sample once
			await play("민지").click();
			await page
				.locator('[data-testid="voice-preview"][data-state="playing"]')
				.waitFor();
			expect(
				urls.filter((u) => u.includes("storage.googleapis.com")).sort(),
			).toEqual([
				"https://storage.googleapis.com/eleven-public-prod/a.wav",
				"https://storage.googleapis.com/eleven-public-prod/b.wav",
			]);
			expect(
				readdirSync(join(tmp, "voice-previews", "elevenlabs")).sort(),
			).toEqual(["voice-a.json", "voice-a.wav", "voice-b.json", "voice-b.wav"]);
			// a chosen voice keeps its control beside the field
			await list
				.getByRole("option", { name: /민지/ })
				.getByText("민지")
				.click();
			await page
				.getByRole("button", { name: /^민지 미리듣기/ })
				.first()
				.waitFor();
			await browser.shot("voice-preview-selected.png");
		} finally {
			await browser.close();
			server.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);
