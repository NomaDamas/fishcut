import { expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import stableRules from "../../../packages/core/providers/audio/stable-audio-runtime.json" with {
	type: "json",
};
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { snapshot, untilDaemon } from "./edit-helpers.ts";

setDefaultTimeout(120000);
browserTest(
	"music and sound effects use real jobs, preserve library/pending state and insert measured audio explicitly",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-audio-gen-ui.");
		const stableHome = join(tmp, "stable-audio");
		for (const rel of [
			".venv/bin/python",
			...stableRules.scripts,
			...stableRules.weights,
		]) {
			const file = join(stableHome, rel);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, "metadata fixture only; never executed or loaded");
		}
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_PROVIDER_MODULES: join(
					import.meta.dir,
					"audio-generation-provider.ts",
				),
				FISHCUT_UI_AUDIO_KEY: "test",
				FISHCUT_STABLE_AUDIO_HOME: stableHome,
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
			},
		});
		const browser = await openBrowser({
			outDir: "/tmp/fishcut-1203-editor-ui",
			viewport: { width: 1440, height: 900 },
		});
		try {
			const { page } = browser;
			const requests: { type: string; params: Record<string, unknown> }[] = [];
			const selections: Record<string, unknown>[] = [];
			const mcpRequests: string[] = [];
			page.on("request", (req) => {
				if (req.url().includes("/mcp")) mcpRequests.push(req.url());
				if (req.method() === "POST" && req.url().endsWith("/jobs"))
					requests.push(req.postDataJSON());
				if (req.method() === "POST" && req.url().endsWith("/models/select"))
					selections.push(req.postDataJSON());
			});
			await page.route("**/api/library/audio", (r) =>
				r.fulfill({
					json: {
						sounds: [
							{
								id: "bgm_missing",
								kind: "bgm",
								name: "없는 음악",
								artist: "",
								duration_us: 1000000,
								use_for: [],
								tier: "free",
								available: false,
							},
							{
								id: "sfx_missing",
								kind: "sfx",
								name: "없는 효과음",
								artist: "",
								duration_us: 600000,
								use_for: [],
								tier: "free",
								available: false,
							},
						],
						install: { command: "fishcut library install", menu: null },
					},
				}),
			);
			const opened = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true }),
			})) as { project: { id: string } };
			const id = opened.project.id;
			await page.goto(await daemon.launchUrl());
			await page.goto(`${daemon.url}/#/p/${id}`);
			await page.getByTestId("editor").waitFor();
			await page.getByTestId("rail-audio").click();
			for (const kind of ["music", "sfx"] as const) {
				await page.getByTestId(`category-audio-${kind}`).click();
				const library = page.getByTestId(
					kind === "music" ? "library-music" : "library-sfx",
				);
				await library.waitFor();
				expect(
					await library
						.getByTestId(
							`library-row-${kind === "music" ? "bgm_missing" : "sfx_missing"}`,
						)
						.getAttribute("data-available"),
				).toBe("false");
				const libraryTab = page.getByTestId(`audio-${kind}-library`);
				await libraryTab.focus();
				// three views (라이브러리, AI, 받는 곳 #1224): ArrowRight reaches the AI tab, End the last, Home the first
				await libraryTab.press("ArrowRight");
				expect(
					await page
						.getByTestId(`audio-${kind}-generate`)
						.getAttribute("aria-selected"),
				).toBe("true");
				await page.getByTestId(`audio-${kind}-generate`).press("End");
				expect(
					await page
						.getByTestId(`audio-${kind}-sources`)
						.getAttribute("aria-selected"),
				).toBe("true");
				await page.getByTestId(`audio-${kind}-sources`).press("Home");
				expect(await libraryTab.getAttribute("aria-selected")).toBe("true");
				const search = library.getByRole("searchbox");
				await search.fill("없는");
				await page.getByTestId(`audio-${kind}-generate`).click();
				const panel = page.getByTestId(`generation-${kind}`);
				await panel
					.getByTestId(`generation-${kind}-provider`)
					.selectOption("ui-audio");
				await panel
					.getByTestId(`generation-${kind}-model`)
					.selectOption(kind === "music" ? "ui-music" : "ui-sfx");
				await panel
					.getByTestId(`generation-${kind}-prompt`)
					.fill(kind === "music" ? "잔잔한 피아노 음악" : "작은 알림 소리");
				expect(
					await panel
						.getByRole("combobox", { name: "목소리", exact: true })
						.count(),
				).toBe(0);
				await panel.getByText("추가 설정", { exact: true }).click();
				await panel
					.getByLabel("길이 (초)")
					.fill(kind === "music" ? "3.2" : "0.7");
				await panel
					.getByLabel(kind === "music" ? "연주곡" : "반복 재생용")
					.check();
				expect(
					await panel.getByTestId(`generation-${kind}-start`).isDisabled(),
				).toBe(true);
				await panel.getByLabel("유료 생성 1회 확인").check();
				await panel.getByTestId(`generation-${kind}-start`).click();
				await panel.getByTestId(`generation-${kind}-cancel`).waitFor();
				await page.getByTestId(`audio-${kind}-library`).click();
				expect(await library.getByRole("searchbox").inputValue()).toBe("없는");
				await page
					.getByTestId(
						kind === "music" ? "category-audio-sfx" : "category-audio-music",
					)
					.click();
				await page.getByTestId(`category-audio-${kind}`).click();
				await page.getByTestId(`audio-${kind}-generate`).click();
				await panel.getByTestId(`generation-${kind}-result`).waitFor();
				const state = await snapshot(daemon, id);
				const generated = state.doc.assets.filter(
					(a) => a.provenance?.provider === "ui-audio",
				);
				expect(generated).toHaveLength(kind === "music" ? 1 : 2);
				expect(state.doc.tracks.flatMap((t) => t.segments)).toHaveLength(0);
				const asset = generated.at(-1);
				if (!asset) throw new Error("missing audio asset");
				expect(asset.kind).toBe("audio");
				expect(Number(asset.props.duration_us)).toBeGreaterThan(500000);
				await panel.getByTestId("generation-audio-preview").waitFor();
				await page.waitForFunction(
					(kind) =>
						document
							.querySelector(
								`[data-testid="generation-${kind}"] [data-testid="generation-audio-preview"]`,
							)
							?.getAttribute("data-ready") === "true",
					kind,
				);
				expect(
					await panel.getByTestId("generation-audio-preview").textContent(),
				).toContain(kind === "music" ? "3.2초" : "0.7초");
				expect(
					await panel.getByTestId(`generation-${kind}-start`).isDisabled(),
				).toBe(true);
				expect(
					await panel.getByTestId(`generation-${kind}-insert`).isDisabled(),
				).toBe(false);
				expect(requests.at(-1)).toMatchObject({
					type: kind === "music" ? "music.generate" : "sound_effect.generate",
					params: {
						confirm_paid: true,
						prompt: kind === "music" ? "잔잔한 피아노 음악" : "작은 알림 소리",
					},
				});
				expect(requests.at(-1)?.params).not.toHaveProperty("voice");
				expect(requests.at(-1)?.params).not.toHaveProperty("text");
				expect(selections.at(-1)).toMatchObject({
					options:
						kind === "music"
							? { duration_seconds: 3.2, force_instrumental: true }
							: { duration_seconds: 0.7, loop: true },
				});
				await page.evaluate(() => {
					document.documentElement.dataset.theme = "dark";
				});
				await browser.shot(`audio-${kind}-result.png`);
				await panel.getByTestId(`generation-${kind}-insert`).click();
				await untilDaemon(
					daemon,
					id,
					(s) =>
						s.doc.tracks
							.flatMap((t) => t.segments)
							.some((segment) => segment.asset_id === asset.id),
					"explicit generated audio insertion",
				);
				await page.getByTestId("undo").click();
				await untilDaemon(
					daemon,
					id,
					(s) => s.doc.tracks.flatMap((t) => t.segments).length === 0,
					"undo generated audio insertion",
				);
			}
			for (const kind of ["music", "sfx"] as const) {
				await page.getByTestId(`category-audio-${kind}`).click();
				await page.getByTestId(`audio-${kind}-generate`).click();
				const panel = page.getByTestId(`generation-${kind}`);
				await panel
					.getByTestId(`generation-${kind}-provider`)
					.selectOption("stable-audio-3");
				await panel
					.getByTestId(`generation-${kind}-model`)
					.selectOption(
						kind === "music"
							? "stable-audio-3-medium-music"
							: "stable-audio-3-medium-sfx",
					);
				expect(
					await panel
						.getByTestId(`generation-${kind}-model`)
						.locator("option:checked")
						.textContent(),
				).toContain(
					kind === "music"
						? "Stable Audio 3 Medium 음악"
						: "Stable Audio 3 Medium 효과음",
				);
				await panel
					.getByTestId(`generation-${kind}-prompt`)
					.fill(kind === "music" ? "가벼운 로컬 피아노" : "짧은 로컬 알림");
				await panel.getByText("추가 설정", { exact: true }).click();
				const length = panel.getByLabel("길이 (초)");
				await length.fill("0.7");
				const seed = panel.getByLabel("시드");
				await seed.fill("7");
				expect(await panel.getByLabel("유료 생성 1회 확인").count()).toBe(0);
				expect(
					await panel.getByTestId(`generation-${kind}-start`).isDisabled(),
				).toBe(false);
				await panel.getByTestId(`generation-${kind}-start`).click();
				await panel.getByTestId(`generation-${kind}-result`).waitFor();
				expect(requests.at(-1)?.params).not.toHaveProperty("confirm_paid");
				expect(selections.at(-1)).toMatchObject({
					options: { duration_seconds: 0.7, seed: 7 },
				});
				const state = await snapshot(daemon, id);
				const asset = state.doc.assets
					.filter((a) => a.provenance?.provider === "stable-audio-3")
					.at(-1);
				if (!asset) throw new Error("missing stable audio result");
				expect(asset.kind).toBe("audio");
				await panel.getByTestId(`generation-${kind}-insert`).click();
				await untilDaemon(
					daemon,
					id,
					(s) =>
						s.doc.tracks
							.flatMap((t) => t.segments)
							.some((segment) => segment.asset_id === asset.id),
					"local stable audio insertion",
				);
				await page.getByTestId("undo").click();
				await untilDaemon(
					daemon,
					id,
					(s) => s.doc.tracks.flatMap((t) => t.segments).length === 0,
					"local audio insertion undo",
				);
				await panel.locator(".generation-scroll").evaluate((el) => {
					el.scrollTop = 0;
				});
				await browser.shot(`stable-audio-${kind}-result.png`);
			}
			expect(mcpRequests).toEqual([]);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);
