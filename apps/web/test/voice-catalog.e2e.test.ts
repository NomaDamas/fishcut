// Real discovery service/cache/routes and real Chromium. Only provider metadata transport is fixture.
import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	ElevenLabsProvider,
	listModels,
	ModelCatalog,
	ProviderRegistry,
	TypecastProvider,
} from "@fishcut/core/providers";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { ProviderDiscoveryService } from "../../server/src/provider-discovery.ts";
import { providerRoute } from "../../server/src/provider-routes.ts";

setDefaultTimeout(60000);
browserTest(
	"chosen provider hydrates real cached named voices, language filters, missing key and retry without raw IDs",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-voice-ui.");
		let key = "fixture-key";
		let calls = 0;
		let fail = false;
		let delay = false;
		let release: () => void = () => {};
		let announce: () => void = () => {};
		let started = Promise.resolve();
		let gate = Promise.resolve();
		const fake: typeof fetch = Object.assign(
			async (input: RequestInfo | URL) => {
				calls++;
				const account = key;
				if (delay && String(input).includes("/models")) {
					announce();
					await gate;
				}
				if (fail) return new Response("temporary", { status: 503 });
				return String(input).includes("/models")
					? Response.json([
							{
								model_id: "eleven_multilingual_v2",
								name: "최신 음성",
								can_do_text_to_speech: true,
								languages: [{ language_id: "ko" }, { language_id: "en" }],
							},
						])
					: Response.json({
							voices: [
								{
									voice_id: "voice-ko",
									name: account === "account-b" ? "새 계정 민지" : "민지",
									labels: { language: "ko" },
								},
								{
									voice_id: "voice-en",
									name: "Alice",
									labels: { language: "en" },
								},
							],
							has_more: false,
						});
			},
			{ preconnect: fetch.preconnect },
		);
		const provider = new ElevenLabsProvider({
			keys: () => key || undefined,
			fetch: fake,
		});
		const set = {
			registry: new ProviderRegistry()
				.register(provider)
				.register(new TypecastProvider({ keys: () => undefined })),
			catalog: ModelCatalog.shipped(),
		};
		const service = new ProviderDiscoveryService(set, tmp);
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
		let selected: unknown;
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
					try {
						if (path.endsWith("/models/select"))
							selected = await req.clone().json();
						const answer = await providerRoute(
							req.method,
							path.split("/").filter(Boolean),
							async () => (await req.json()) as Record<string, unknown>,
							service,
						);
						return Response.json(answer);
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
			outDir: "/tmp/fishcut-1190-voice-ui",
			viewport: { width: 1280, height: 900 },
		});
		try {
			const { page } = browser;
			const voiceOptions = async () => {
				const input = page.getByTestId("generation-audio-voice");
				await input.click();
				const labels = await page
					.getByRole("listbox", { name: "목소리 목록", exact: true })
					.getByRole("option")
					.allTextContents();
				await input.press("Escape");
				return labels;
			};
			await page.goto(server.url.toString());
			await page
				.getByTestId("generation-audio-provider")
				.selectOption("elevenlabs");
			await page.getByTestId("generation-audio-voice").waitFor();
			expect(await voiceOptions()).toEqual(["민지"]);
			expect(calls).toBe(2);
			expect(await page.locator('input[placeholder*="ID"]').count()).toBe(0);
			await page.getByTestId("generation-audio-voice").fill("민");
			await page.getByTestId("generation-audio-voice").press("Enter");
			await page.getByTestId("generation-audio-prompt").fill("안녕하세요");
			await page.getByLabel("유료 생성 1회 확인").check();
			expect(
				await page.getByTestId("generation-audio-start").isDisabled(),
			).toBe(false);
			await page.getByText("추가 설정", { exact: true }).click();
			await page.getByLabel("언어", { exact: true }).selectOption("en");
			expect(
				await page.getByTestId("generation-audio-voice").inputValue(),
			).toBe("");
			expect(
				await page.getByTestId("generation-audio-start").isDisabled(),
			).toBe(true);
			await page.getByTestId("generation-audio-voice").fill("");
			await page.getByTestId("generation-audio-voice").press("Escape");
			expect(await voiceOptions()).toEqual(["Alice"]);
			await browser.shot("named-voices.png");
			await page.reload();
			await page
				.getByTestId("generation-audio-provider")
				.selectOption("elevenlabs");
			await page.getByTestId("generation-audio-voice").waitFor();
			expect(calls).toBe(2);
			key = "";
			await page.reload();
			await page
				.getByTestId("generation-audio-provider")
				.selectOption("elevenlabs");
			await page
				.getByRole("button", { name: "API 키 연결", exact: true })
				.waitFor();
			expect(await page.getByTestId("generation-audio-voice").count()).toBe(0);
			expect(await page.getByTestId("generation-audio-prompt").count()).toBe(0);
			expect(calls).toBe(2);
			// the 키 없음 줄 (#1735): the provider's name, 키 없음 and the button, no key name
			expect(
				await page.getByTestId("generation-audio-key-missing").textContent(),
			).toBe("ElevenLabs 키 없음API 키 연결");
			// 새로고침 asks the service again: the answer for a missing key carries the key's name, which stays off the
			// screen; the line stays and nothing else says the key is missing
			await page.getByRole("button", { name: "새로고침", exact: true }).click();
			await page.waitForTimeout(600);
			// 7ca65b6da: provider-specific diagnostic text from a keyless refresh stays off the screen for any key name.
			const refreshButton = page.getByRole("button", {
				name: "새로고침",
				exact: true,
			});
			for (const detail of [
				"PROVIDER_API_KEY is not set",
				"SAMPLE_TOKEN is not set",
				"가짜 키 이름 FIXTURE_KEY",
			]) {
				const endpoint = "**/api/providers/elevenlabs/refresh";
				await page.route(
					endpoint,
					async (route) => {
						const base = await route.fetch();
						const answer = await base.json();
						await route.fulfill({
							json: {
								...answer,
								provider: {
									...answer.provider,
									error: { code: "key_missing", message: detail },
								},
							},
						});
					},
					{ times: 1 },
				);
				const refreshAnswer = page.waitForResponse((r) =>
					r.url().endsWith("/api/providers/elevenlabs/refresh"),
				);
				await refreshButton.click();
				await refreshAnswer;
				await until(
					() => refreshButton.isEnabled(),
					"keyless refresh has settled",
				);
				expect(
					await page.getByTestId("generation-audio").textContent(),
				).not.toContain(detail);
				expect(
					await page.getByTestId("generation-audio-key-missing").textContent(),
				).toContain("ElevenLabs 키 없음");
			}
			const panel = page.getByTestId("generation-audio");
			expect(await panel.textContent()).not.toMatch(/_API_KEY|is not set/);
			expect(await panel.locator(".warn").count()).toBe(0);
			expect(
				await page.getByTestId("generation-audio-key-missing").textContent(),
			).toBe("ElevenLabs 키 없음API 키 연결");
			expect(await panel.locator(".generation-status").textContent()).toBe(
				"클라우드 · 유료",
			);
			expect(calls).toBe(2);
			await browser.shot("missing-key.png");
			await page
				.getByRole("button", { name: "API 키 연결", exact: true })
				.click();
			await page.getByTestId("settings-state").getByText("keys").waitFor();
			key = "fixture-key";
			await page.evaluate(() => {
				location.hash = "#/";
			});
			await page.getByTestId("generation-audio-voice").waitFor();
			expect(calls).toBe(4);
			expect(await voiceOptions()).toContain("민지");
			expect(selected).toBeUndefined();
			// every word the pickers draw from here on: a raw ID must not pass even for a moment (#2951)
			await page.addInitScript(() => {
				const drawn = new Set<string>();
				Object.assign(window, { drawn });
				new MutationObserver(() => {
					for (const face of document.querySelectorAll(".select-face"))
						drawn.add(face.textContent ?? "");
				}).observe(document, { childList: true, subtree: true });
			});
			await page.goto(`${server.url}?narration`);
			await page.locator('[data-testid="voice-settings"] > summary').click();
			const narration = page.getByTestId("voice-settings");
			await narration
				.getByTestId("tts-voice")
				.locator('option[value="voice-ko"]')
				.waitFor({ state: "attached" });
			expect(
				await narration
					.getByTestId("tts-model")
					.locator('option[value="typecast-ssfm-v21"]')
					.count(),
			).toBe(0);
			expect(
				await narration
					.getByTestId("tts-model")
					.locator('option[value="typecast-ssfm-v31"]')
					.count(),
			).toBe(1);
			await narration.getByTestId("tts-voice").selectOption("voice-ko");
			// fa5ebad3b, 189856146: a voice-preset save error shows the supplied sentence on screen, without the exception class.
			for (const [status, message] of [
				[400, "저장 형식을 확인하세요"],
				[409, "프리셋 이름이 겹칩니다"],
				[503, "다시 시도하세요"],
			] as const) {
				await page.route(
					"**/api/voice-presets",
					(route) =>
						route.fulfill({
							status,
							json: { ok: false, error: { code: "fixture_save", message } },
						}),
					{ times: 1 },
				);
				await narration.getByTestId("voice-preset-save").click();
				const alert = narration.getByRole("alert").filter({ hasText: message });
				await alert.waitFor();
				expect(await alert.textContent()).toBe(message);
			}
			await narration
				.getByText("음성 모델 찾아보기", { exact: true })
				.first()
				.click();
			const browserPanel = narration.getByTestId("provider-browser").first();
			await browserPanel
				.getByTestId("provider-elevenlabs")
				.locator(".provider-open")
				.click();
			await browserPanel
				.getByTestId("provider-elevenlabs")
				.locator(".provider-model-choice")
				.first()
				.click();
			await browserPanel
				.getByTestId("provider-selection")
				.getByLabel("목소리", { exact: true })
				.selectOption("voice-ko");
			await browserPanel
				.getByRole("button", { name: "이 작업에 사용", exact: true })
				.click();
			await page.waitForFunction(() =>
				document
					.querySelector('[data-testid="narration-choice"]')
					?.textContent?.includes("selected-"),
			);
			expect(
				await narration
					.getByTestId("tts-voice")
					.locator("option")
					.allTextContents(),
			).toContain("민지");
			expect(await narration.getByTestId("tts-voice").inputValue()).toBe(
				"voice-ko",
			);
			fail = true;
			await narration
				.getByRole("button", { name: "목록 다시 확인", exact: true })
				.click();
			await narration.getByText("이전 목소리 목록", { exact: true }).waitFor();
			expect(
				await page.getByTestId("narration-choice").textContent(),
			).toContain('"voice":"voice-ko"');
			const before = calls;
			fail = false;
			await narration
				.getByRole("button", { name: "목록 다시 확인", exact: true })
				.click();
			await narration
				.getByText("이전 목소리 목록", { exact: true })
				.waitFor({ state: "detached" });
			expect(calls).toBeGreaterThan(before);
			await browser.shot("narration-named-voices.png");
			const drawn = await page.evaluate(() => [
				...(window as unknown as { drawn: Set<string> }).drawn,
			]);
			expect(drawn).toContain("민지");
			expect(drawn.filter((words) => words.startsWith("voice-"))).toEqual([]);
			key = "account-a";
			delay = true;
			started = new Promise<void>((resolve) => {
				announce = resolve;
			});
			gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			await page.goto(server.url.toString());
			await page
				.getByTestId("generation-audio-provider")
				.selectOption("elevenlabs");
			await started;
			await page.evaluate(() => {
				location.hash = "#/?settings=keys";
			});
			await page.getByTestId("settings-state").getByText("keys").waitFor();
			key = "account-b";
			delay = false;
			await page.evaluate(() => {
				location.hash = "#/";
			});
			await page.getByTestId("generation-audio-voice").click();
			await page
				.getByRole("listbox", { name: "목소리 목록" })
				.getByRole("option", { name: "새 계정 민지", exact: true })
				.waitFor();
			await page.getByTestId("generation-audio-voice").press("Escape");
			release();
			await page.waitForFunction(
				() =>
					!document
						.querySelector('[data-testid="generation-audio"] fieldset')
						?.hasAttribute("disabled"),
			);
			expect(await voiceOptions()).toContain("새 계정 민지");
			expect(
				await page.getByTestId("generation-audio-voice").inputValue(),
			).toBe("");
			const expectedFailures = [400, 409, 503];
			for (const status of expectedFailures)
				expect(browser.errors).toContain(`http ${status}: /api/voice-presets`);
			expect(
				browser.errors.filter(
					(message) =>
						!expectedFailures.some(
							(status) =>
								message === `http ${status}: /api/voice-presets` ||
								(message.startsWith(
									`console: Failed to load resource: the server responded with a status of ${status} (`,
								) &&
									message.endsWith(" at /api/voice-presets")),
						),
				),
			).toEqual([]);
		} finally {
			await browser.shot("last-state.png");
			await browser.close();
			server.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);
