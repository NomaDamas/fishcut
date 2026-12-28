import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { researchRoot } from "@fishcut/core/research-root";
import type { Locator } from "playwright";
import { createDefaultProviders } from "../../../packages/core/providers/setup.ts";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { openEditorPage } from "./edit-helpers.ts";
import { provider } from "./provider-discovery.test.ts";

setDefaultTimeout(60_000);

/** The settings fold the providers into two lines (#2590): opens both, and gives how many each said it has. */
async function unfold(settings: Locator): Promise<number> {
	let said = 0;
	for (const runs of ["local", "api"]) {
		const group = settings.getByTestId(`providers-group-${runs}`);
		await settings
			.getByTestId("provider-browser")
			.locator(".provider-group-open")
			.first()
			.waitFor();
		if ((await group.count()) === 0) continue;
		expect(await group.getAttribute("aria-expanded")).toBe("false");
		said += Number(/공급자 (\d+)개/.exec(await group.innerText())?.[1]);
		await group.click();
	}
	return said;
}

browserTest(
	"discovery renders settings states, preserves cached selection and passes selected voice/model into task",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "provider-ui."));
		const build = await Bun.build({
			entrypoints: [
				join(import.meta.dir, "provider-discovery-fixture.tsx"),
				join(import.meta.dir, "../src/app/styles.css"),
				join(import.meta.dir, "../src/shared/ui/tokens.css"),
			],
			outdir: tmp,
			target: "browser",
			tsconfig: join(import.meta.dir, "../tsconfig.json"),
		});
		expect(build.success).toBe(true);
		const file = build.outputs.find((o) => o.path.endsWith(".js"));
		if (!file) throw new Error("Missing fixture bundle");
		const css = build.outputs.filter((o) => o.path.endsWith(".css"));
		const server = Bun.serve({
			port: 0,
			async fetch(req) {
				const path = new URL(req.url).pathname;
				if (path === "/fixture.js") return new Response(Bun.file(file.path));
				if (path === "/fixture.css")
					return new Response(
						await Promise.all(css.map((o) => Bun.file(o.path).text())).then(
							(s) => s.join("\n"),
						),
						{ headers: { "content-type": "text/css" } },
					);
				return new Response(
					'<div id="root"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>',
					{ headers: { "content-type": "text/html" } },
				);
			},
		});
		const browser = await openBrowser({
			outDir: join(researchRoot(), "provider-discovery/ui-shots"),
			viewport: { width: 1200, height: 850 },
		});
		const requests: unknown[] = [];
		const first = provider.models[0];
		if (!first) throw new Error("Missing model fixture");
		const fixture = {
			...provider,
			models: [
				...provider.models,
				{ ...first, id: "voice-b", label: "Voice B" },
			],
		};
		let refusal = { code: "offline", message: "接続できません" };
		let releaseRefresh: (() => void) | undefined;
		let refreshGate: Promise<void> | undefined;
		try {
			await browser.page.route("**/api/providers**", async (route) => {
				const req = route.request();
				if (req.url().endsWith("/refresh")) {
					if (refreshGate) await refreshGate;
					return route.fulfill({
						json: {
							provider: {
								...fixture,
								error: refusal,
							},
						},
					});
				}
				if (req.url().endsWith("/select")) {
					requests.push(req.postDataJSON());
					return route.fulfill({
						json: {
							model: {
								id: "picked-model",
								capability: "text_to_speech",
								label: "Selected",
								languages: ["en"],
								voices: [],
								default_voice: {},
								default_for: [],
								voice_mode: "preset",
							},
						},
					});
				}
				return route.fulfill({
					json:
						new URL(req.url()).pathname === "/api/providers"
							? { providers: [fixture] }
							: { provider: fixture },
				});
			});
			await browser.page.addInitScript(() => {
				const choices: Array<string | null> = [null, "/fixture/models"];
				const purposes: Array<string | undefined> = [];
				Object.assign(window, { fixturePickerPurposes: purposes });
				window.fishcutDesktop = {
					pickFolder: async (purpose) => {
						purposes.push(purpose);
						return choices.shift() ?? null;
					},
				};
			});

			await browser.page.goto(`${server.url}#/?settings=providers`);
			const settings = browser.page.getByTestId("settings-content");
			expect(await unfold(settings)).toBe(1);
			await settings.getByTestId("provider-fake").waitFor();
			await settings.locator(".provider-open").click();
			expect(
				await settings.getByTestId("provider-fake").textContent(),
			).toContain("오래된 목록");
			await browser.page.waitForFunction(() =>
				document.getAnimations().every((a) => a.playState !== "running"),
			);
			await browser.shot("settings-cache.png");
			await settings.getByPlaceholder("공급자, 모델, 기능").fill("no-results");
			await settings.getByTestId("providers-empty").waitFor();
			await browser.shot("settings-empty.png");
			await settings.getByPlaceholder("공급자, 모델, 기능").fill("");
			// the box is as wide as its longest choice, so another one moves nothing beside it (#2951)
			const task = settings.getByLabel("기능", { exact: true });
			const wide = (await task.boundingBox())?.width;
			await task.selectOption({ index: 1 });
			expect((await task.boundingBox())?.width).toBe(wide);
			await task.selectOption("");
			await settings.getByRole("button", { name: /Voice A/ }).click();
			await settings.getByRole("button", { name: "목록 새로고침" }).click();
			await settings
				.getByText("목록을 확인하지 못했습니다.", { exact: false })
				.waitFor();
			expect(
				await settings
					.getByRole("button", { name: /Voice A/ })
					.getAttribute("aria-pressed"),
			).toBe("true");
			refreshGate = new Promise<void>((resolve) => {
				releaseRefresh = resolve;
			});
			await settings.getByRole("button", { name: "목록 새로고침" }).click();
			await settings.getByRole("button", { name: /Voice B/ }).click();
			releaseRefresh?.();
			await settings.getByRole("button", { name: "목록 새로고침" }).waitFor();
			expect(
				await settings
					.getByRole("button", { name: /Voice B/ })
					.getAttribute("aria-pressed"),
			).toBe("true");
			refreshGate = undefined;
			await settings.getByRole("button", { name: /Voice A/ }).click();

			await browser.shot("settings-error.png");
			// a keychain that gives no answer (#2900): looking again does not help, so the row says why
			refusal = {
				code: "keychain_unavailable",
				message: "the macOS keychain could not be read",
			};
			await settings.getByRole("button", { name: "목록 새로고침" }).click();
			await settings
				.getByText("macOS 키체인을 읽지 못했습니다.", { exact: false })
				.waitFor();
			expect(
				await settings
					.getByText("목록을 확인하지 못했습니다.", { exact: false })
					.count(),
			).toBe(0);
			await browser.page
				.getByRole("button", { name: "돌아가기", exact: true })
				.focus();
			await browser.page.keyboard.press("Escape");
			await browser.page
				.getByTestId("settings-view")
				.waitFor({ state: "detached" });
			await browser.page
				.locator('[data-testid="voice-settings"] > summary')
				.click();
			await browser.page
				.getByText("음성 모델 찾아보기", { exact: true })
				.first()
				.click();
			await browser.page.locator(".provider-open:visible").click();
			await browser.page.getByRole("button", { name: /Voice A/ }).click();
			await browser.page
				.getByTestId("provider-selection")
				.getByRole("combobox", { name: /^목소리/ })
				.selectOption("voice-a");
			const selection = browser.page.getByTestId("provider-selection");
			await selection.getByLabel("목소리 검색").fill("ko");
			expect(
				await selection
					.getByRole("combobox", { name: "목소리", exact: true })
					.inputValue(),
			).toBe("voice-a");
			expect(
				await selection
					.getByRole("option", { name: "목소리 1", exact: true })
					.count(),
			).toBe(1);
			expect(
				await selection
					.getByRole("option", { name: "목소리 0", exact: true })
					.count(),
			).toBe(0);
			await selection.getByLabel("목소리 검색").fill("en");
			expect(
				await selection
					.getByRole("option", { name: "목소리 0", exact: true })
					.count(),
			).toBe(1);
			await selection.getByLabel("속도", { exact: true }).fill("1.1");
			await browser.shot("task-options.png");
			await browser.page
				.getByRole("button", { name: "이 작업에 사용" })
				.click();
			await browser.page.waitForFunction(() =>
				document
					.querySelector('[data-testid="job-choice"]')
					?.textContent?.includes("picked-model"),
			);
			expect(
				JSON.parse(
					(await browser.page.getByTestId("job-choice").textContent()) ?? "{}",
				),
			).toEqual({ model: "picked-model", voice: "voice-a" });
			expect(requests).toEqual([{ id: "voice-a", options: { speed: 1.1 } }]);
			expect(
				await browser.page
					.locator("details.step-more")
					.nth(1)
					.getAttribute("open"),
			).toBeNull();
			expect(
				await browser.page.evaluate(() => document.activeElement?.tagName),
			).toBe("SUMMARY");
			await browser.shot("task-selected.png");
			const shipped = createDefaultProviders();
			const real = shipped.registry.list().map((p) => ({
				...provider,
				id: p.id,
				label: p.label,
				runs: p.runs,
				capabilities: p.capabilities,
				connection: "unchecked",
				source: "catalog",
				stale: false,
				models: shipped.catalog
					.list()
					.filter((m) => m.served_by === p.id)
					.map((m) => {
						const { entry, ...publicModel } = p.inspectModel(m);
						void entry;
						return publicModel;
					}),
			}));
			await browser.page.unroute("**/api/providers**");
			await browser.page.route("**/api/providers**", (route) =>
				route.fulfill({
					json:
						new URL(route.request().url()).pathname === "/api/providers"
							? { providers: real }
							: {
									provider: real.find((p) =>
										new URL(route.request().url()).pathname.endsWith(
											`/${p.id}`,
										),
									),
								},
				}),
			);
			await browser.page.goto(`${server.url}#/?settings=providers`);
			// nothing but the two lines until one is opened; a search opens what it finds
			const shipping = browser.page.getByTestId("settings-content");
			await shipping.getByTestId("providers-group-api").waitFor();
			expect(await shipping.locator(".provider-card").count()).toBe(0);
			await shipping.getByPlaceholder("공급자, 모델, 기능").fill("supertonic");
			await shipping.getByTestId("provider-supertonic").waitFor();
			await shipping.getByPlaceholder("공급자, 모델, 기능").fill("");
			expect(await shipping.locator(".provider-card").count()).toBe(0);
			expect(await unfold(shipping)).toBe(real.length);
			expect(
				await browser.page
					.getByTestId("settings-content")
					.locator(".provider-card")
					.count(),
			).toBe(real.length);
			await browser.page.waitForFunction(() =>
				document.getAnimations().every((a) => a.playState !== "running"),
			);
			await browser.shot("settings-shipped.png");

			const localRequests: string[] = [];
			const configRequests: unknown[] = [];
			let releaseLocal: (() => void) | undefined;
			const localGate = new Promise<void>((resolve) => {
				releaseLocal = resolve;
			});
			await browser.page.unroute("**/api/providers**");
			await browser.page.route("**/api/providers**", async (route) => {
				const req = route.request();
				if (req.method() === "PUT") {
					const id = req.url().split("/").at(-2);
					const body = req.postDataJSON();
					configRequests.push(body);
					return route.fulfill({
						json: {
							provider: { ...real.find((p) => p.id === id), config: body },
						},
					});
				}

				if (req.url().endsWith("/refresh")) {
					const id = req.url().split("/").at(-2) ?? "";
					localRequests.push(id);
					if (localRequests.length === 1) await localGate;
					const row = real.find((p) => p.id === id);
					return route.fulfill({
						json: {
							provider: {
								...row,
								checked_at: "2026-11-14T00:00:00Z",
								error:
									localRequests.length === 1
										? { code: "missing", message: "모델 파일 필요" }
										: null,
							},
						},
					});
				}
				return route.fulfill({
					json:
						new URL(req.url()).pathname === "/api/providers"
							? { providers: real }
							: {
									provider: real.find((p) =>
										new URL(req.url()).pathname.endsWith(`/${p.id}`),
									),
								},
				});
			});
			await browser.page
				.getByTestId("settings-content")
				.getByTestId("providers-scan-local")
				.click();
			await browser.page
				.getByTestId("settings-content")
				.getByPlaceholder("공급자, 모델, 기능")
				.fill("qwen");
			expect(
				await browser.page
					.getByTestId("settings-content")
					.getByPlaceholder("공급자, 모델, 기능")
					.inputValue(),
			).toBe("qwen");
			releaseLocal?.();
			await browser.page.waitForFunction(() => {
				const b = document.querySelector(
					'[data-testid="settings-content"] [data-testid="providers-scan-local"]',
				);
				return b instanceof HTMLButtonElement && !b.disabled;
			});
			expect(localRequests).toEqual(
				real.filter((p) => p.runs === "local").map((p) => p.id),
			);
			expect(
				localRequests.some(
					(id) => real.find((p) => p.id === id)?.runs === "api",
				),
			).toBe(false);

			await browser.page
				.getByTestId("settings-content")
				.getByPlaceholder("공급자, 모델, 기능")
				.fill("");
			const localRow = browser.page
				.getByTestId("settings-content")
				.getByTestId("provider-supertonic");
			const noFolder = browser.page
				.getByTestId("settings-content")
				.getByTestId("provider-whispermlx");
			await noFolder.locator(".provider-open").click();
			expect(
				await noFolder.getByText("모델 폴더 설정", { exact: true }).count(),
			).toBe(0);
			expect(
				await noFolder
					.getByRole("button", { name: "폴더 선택", exact: true })
					.count(),
			).toBe(0);

			await localRow.locator(".provider-open").click();
			await localRow.getByText("모델 폴더 설정", { exact: true }).click();
			await localRow
				.getByRole("button", { name: "폴더 선택", exact: true })
				.click();
			expect(configRequests).toEqual([]);
			await localRow
				.getByRole("button", { name: "폴더 선택", exact: true })
				.click();
			await browser.page.waitForFunction(
				() =>
					document.querySelector<HTMLInputElement>(
						'[aria-label="Supertonic 3 모델 폴더"]',
					)?.value === "/fixture/models",
			);
			expect(configRequests).toEqual([
				{
					model_paths: {
						[real.find((p) => p.id === "supertonic")?.models[0]?.id ?? ""]:
							"/fixture/models",
					},
				},
			]);
			expect(
				await browser.page.evaluate(() =>
					Reflect.get(window, "fixturePickerPurposes"),
				),
			).toEqual(["model", "model"]);

			await browser.shot("settings-native-folder-fixture.png");
			expect(browser.errors).toEqual([]);
		} finally {
			await browser.close();
			server.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);

browserTest(
	"real editor keeps its task while compact provider settings render in light/dark and 800px",
	async () => {
		const { buildWeb } = await import("../build.ts");
		const { startDaemon } = await import(
			"../../../scripts/proof/e2e/daemon.ts"
		);
		const tmp = mkdtempSync(join(tmpdir(), "provider-real-ui."));
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
				OPENROUTER_API_KEY: "",
				ELEVENLABS_API_KEY: "",
				TYPECAST_API_KEY: "",
			},
		});
		const browser = await openBrowser({
			outDir: join(researchRoot(), "provider-discovery/ui-shots"),
			viewport: { width: 1400, height: 950 },
		});
		try {
			await browser.page.goto(`${await daemon.launchUrl()}#/library`);
			await browser.page.getByTestId("new-project").waitFor();
			const dashboard = browser.page;
			const editor = await openEditorPage(dashboard, () =>
				dashboard
					.locator(
						'.mac-start-card[data-frame="letterbox"][data-default="true"]',
					)
					.click(),
			);
			await editor.getByTestId("editor").waitFor();
			const project = await editor
				.getByTestId("editor")
				.getAttribute("data-project-id");
			await editor.getByTestId("app-settings").click();
			await editor.getByTestId("settings-section-providers").click();
			await unfold(editor.getByTestId("settings-content"));
			await editor
				.getByTestId("settings-content")
				.getByTestId("provider-supertonic")
				.waitFor();
			expect(
				await editor
					.getByTestId("settings-content")
					.locator(".provider-card")
					.count(),
			).toBe(createDefaultProviders().registry.list().length);
			await editor.waitForFunction(() =>
				document.getAnimations().every((a) => a.playState !== "running"),
			);
			await browser.shot("real-editor-settings-light.png", editor);
			await editor.emulateMedia({ colorScheme: "dark" });
			await editor.waitForFunction(
				() => document.documentElement.dataset.theme === "dark",
			);
			await browser.shot("real-editor-settings-dark.png", editor);
			await editor.setViewportSize({ width: 800, height: 850 });
			expect(
				await editor
					.getByTestId("settings-view")
					.evaluate((el) => el.scrollWidth <= el.clientWidth),
			).toBe(true);
			expect(
				await editor
					.getByTestId("settings-content")
					.evaluate((el) => el.scrollWidth <= el.clientWidth),
			).toBe(true);
			await browser.shot("real-editor-settings-dark-800.png", editor);
			await editor
				.getByRole("button", { name: "돌아가기", exact: true })
				.focus();
			await editor.keyboard.press("Escape");
			await editor.getByTestId("settings-view").waitFor({ state: "detached" });
			expect(
				await editor.getByTestId("editor").getAttribute("data-project-id"),
			).toBe(project);
			await editor.setViewportSize({ width: 1400, height: 950 });
			await browser.shot("real-editor-task-return.png", editor);
			// only the current step (the script) is open by itself: the narration step opens from its head (#1736)
			await editor.getByTestId("step-narration-toggle").click();
			await editor.locator('[data-testid="voice-settings"] > summary').click();
			await editor
				.getByTestId("voice-settings")
				.getByText("음성 모델 찾아보기", { exact: true })
				.first()
				.click();
			const picker = editor
				.getByTestId("voice-settings")
				.getByTestId("provider-supertonic");
			await picker.locator(".provider-open").click();
			await picker.locator(".provider-model-choice").first().click();
			const apply = editor.getByRole("button", {
				name: "이 작업에 사용",
				exact: true,
			});
			const cancel = editor.getByRole("button", {
				name: "취소",
				exact: true,
			});
			expect(
				await apply.evaluate((el) => getComputedStyle(el).backgroundColor),
			).not.toBe(
				await cancel.evaluate((el) => getComputedStyle(el).backgroundColor),
			);
			await browser.shot("real-editor-task-picker-dark.png", editor);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);
