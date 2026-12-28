// Real editor/daemon/Chromium; generation provider boundary is mocked (no paid calls).

import { expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { DiscoveredModel } from "@fishcut/core/providers";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { snapshot, untilDaemon } from "./edit-helpers.ts";

setDefaultTimeout(120000);
browserTest(
	"generation categories, explicit paid choice, library preview, explicit insertion and undo",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "generation-ui-"));
		const web = await buildWeb(join(tmp, "dist"));
		// a `codex` on the daemon's PATH, so the Codex 이미지 panel is ready without the real CLI (the job itself is mocked below)
		const fakeBin = join(tmp, "bin");
		mkdirSync(fakeBin);
		writeFileSync(join(fakeBin, "codex"), "#!/bin/sh\n", { mode: 0o755 });
		// and a `grok` for the Grok 이미지 panel: only its place on PATH is read, nothing here runs it
		writeFileSync(join(fakeBin, "grok"), "#!/bin/sh\n", { mode: 0o755 });
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web, PATH: `${fakeBin}:${process.env.PATH}` },
		});
		const browser = await openBrowser({
			outDir: process.env.FISHCUT_E2E_OUT ?? join(tmp, "out"),
			viewport: { width: 1440, height: 900 },
		});
		try {
			const { page } = browser;
			const models: DiscoveredModel[] = [
				{
					id: "fixture-image",
					provider_model_id: "fixture",
					label: "Fixture image",
					capability: "image_generation",
					languages: [],
					source: "catalog",
					supported: true,
					folder_configurable: false,
					availability: "unknown",
					reason: null,
					options: [
						{
							id: "quality",
							label: "품질",
							type: "enum",
							values: [{ id: "high", label: "높음" }],
							executable: true,
						},
					],
				},
			];
			const imageModel = models[0];
			if (!imageModel) throw new Error("missing image fixture");
			models.push({
				...imageModel,
				id: "fixture-audio",
				label: "음성 모델",
				provider_model_id: "audio",
				capability: "text_to_speech",
				languages: ["ko"],
				options: [
					{
						id: "voice",
						label: "목소리",
						type: "enum",
						values: [{ id: "test-voice", label: "테스트 목소리" }],
						executable: true,
					},
				],
			});
			const providers = [
				{
					id: "fixture",
					label: "테스트 클라우드",
					runs: "api",
					capabilities: [
						"image_generation",
						"video_generation",
						"text_to_speech",
					],
					connection: "connected",
					tools: "available",
					source: "catalog",
					checked_at: null,
					stale: false,
					complete: true,
					next_cursor: null,
					retry_after: null,
					error: null,
					config: { model_paths: {} },
					models,
				},
			];
			await page.route("**/api/providers", (r) =>
				r.fulfill({ json: { providers } }),
			);
			await page.route("**/api/providers/fixture", (r) =>
				r.fulfill({ json: { provider: providers[0] } }),
			);
			let selected: unknown;
			await page.route("**/api/providers/fixture/models/select", async (r) => {
				selected = r.request().postDataJSON();
				await r.fulfill({
					json: {
						model: {
							id: (selected as { id: string }).id,
							label: "Fixture",
							voice_mode: null,
							voices: [],
							default_voice: {},
							languages: [],
							default_for: [],
							capability: "image_generation",
						},
					},
				});
			});
			const opened = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true }),
			})) as { project: { id: string } };
			const id = opened.project.id;
			// The fixture result enters through the same asset.add command as the production job.
			const image = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=c=blue:s=64x64",
				"-frames:v",
				"1",
				"-y",
				join(tmp, "result.png"),
			]);
			expect(image.exitCode).toBe(0);
			const imported = (await daemon.json(
				`/api/projects/${id}/import?name=result.png`,
				{
					method: "POST",
					headers: { "content-type": "application/octet-stream" },
					body: await Bun.file(join(tmp, "result.png")).arrayBuffer(),
				},
			)) as { asset: { id: string } };
			const wav = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"sine=f=440:d=0.691",
				"-ar",
				"48000",
				"-ac",
				"1",
				"-y",
				join(tmp, "voice.wav"),
			]);
			expect(wav.exitCode).toBe(0);
			const importedAudio = (await daemon.json(
				`/api/projects/${id}/import?name=voice.wav`,
				{
					method: "POST",
					headers: { "content-type": "application/octet-stream" },
					body: await Bun.file(join(tmp, "voice.wav")).arrayBuffer(),
				},
			)) as { asset: Record<string, unknown> };
			let submitted: Record<string, unknown> | undefined;
			let outcome = "done";
			let canceled = false;
			let imageResultNumber = 0;
			await page.route(`**/api/projects/${id}/jobs`, async (r) => {
				submitted = r.request().postDataJSON();
				if (outcome !== "done") {
					await r.fulfill({
						json: {
							job: {
								id: "fixture-job",
								type: "image.generate",
								project_id: id,
								status: outcome,
								progress: 0.2,
								message: null,
								error: outcome === "failed" ? "Fixture provider failed" : null,
								result: null,
							},
						},
					});
					return;
				}
				const resultId =
					submitted?.type === "speech.generate"
						? "fixture-audio-result"
						: `fixture-result-${++imageResultNumber}`;
				await daemon.json(`/api/projects/${id}/apply`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						commands: {
							type: "asset.add",
							params:
								submitted?.type === "speech.generate"
									? {
											...importedAudio.asset,
											id: "fixture-audio-result",
											name: "안녕하세요",
										}
									: { ...imported.asset, id: resultId },
						},
						label: "Fixture generation",
					}),
				});
				await r.fulfill({
					json: {
						job: {
							id: "fixture-job",
							type: "image.generate",
							project_id: id,
							status: "done",
							progress: 1,
							message: null,
							error: null,
							result: {
								asset_id: resultId,
							},
						},
					},
				});
			});
			await page.route("**/api/jobs/fixture-job**", async (r) => {
				if (r.request().url().endsWith("/cancel")) canceled = true;
				await r.fulfill({
					json: {
						job: {
							id: "fixture-job",
							type: "image.generate",
							project_id: id,
							status: canceled ? "canceled" : "running",
							progress: 0.2,
							message: null,
							error: null,
							result: null,
						},
					},
				});
			});
			await page.goto(await daemon.launchUrl());
			await page.goto(`${daemon.url}/#/p/${id}`);
			await page.getByTestId("editor").waitFor();
			await page.getByTestId("category-media-image-generation").click();
			await page.getByTestId("generation-image-codex-mode").click();
			const codexPanel = page.getByTestId("generation-image-codex");
			// 5079eb0cf, bd9a9b9ee: the style label and adjacent prompt, ratio and name fields occupy separate rows.
			for (const width of [960, 1200, 1440]) {
				await page.setViewportSize({ width, height: 900 });
				await codexPanel.getByTestId("generation-image-codex-prompt").waitFor();
				const fields = await codexPanel
					.locator(".generation-fields > *")
					.evaluateAll((nodes) =>
						nodes.map((el) => {
							const r = el.getBoundingClientRect();
							return { top: r.top, bottom: r.bottom };
						}),
					);
				expect(fields.length).toBeGreaterThanOrEqual(4);
				for (const [i, field] of fields.entries()) {
					if (i > 0)
						expect(field.top, `${width}px field ${i}`).toBeGreaterThan(
							fields[i - 1]?.bottom ?? Infinity,
						);
				}
			}
			// Codex 이미지 works in the browser too (#1616): the daemon runs `codex` (a stand-in on the daemon's PATH here)
			await codexPanel
				.getByTestId("generation-image-codex-style-hand-drawn")
				.click();
			await codexPanel
				.getByTestId("generation-image-codex-prompt")
				.fill("a fish on a bike");
			expect(
				await codexPanel
					.getByTestId("generation-image-codex-start")
					.isDisabled(),
			).toBe(false);
			await browser.shot("generation-image-codex-web.png");
			outcome = "failed";
			await codexPanel.getByTestId("generation-image-codex-start").click();
			await codexPanel.getByTestId("generation-image-codex-error").waitFor();
			expect(submitted).toMatchObject({
				type: "image.generate",
				params: {
					model: "codex-image",
					image_style: "hand-drawn",
					prompt:
						"a fish on a bike\n\nCompose the image for a 9:16 canvas. Use an opaque background.",
				},
			});
			outcome = "done";
			await codexPanel.getByTestId("generation-image-codex-start").click();
			await codexPanel.getByTestId("generation-image-codex-result").waitFor();
			expect(
				(await snapshot(daemon, id)).doc.tracks.flatMap((t) => t.segments),
			).toHaveLength(0);
			await codexPanel
				.getByTestId("generation-image-codex-insert")
				.scrollIntoViewIfNeeded();
			await codexPanel.getByTestId("generation-image-codex-insert").click();
			await untilDaemon(
				daemon,
				id,
				(s) => s.doc.tracks.flatMap((t) => t.segments).length === 1,
				"explicit Codex image insert",
			);
			await page.getByTestId("undo").click();
			await untilDaemon(
				daemon,
				id,
				(s) => s.doc.tracks.flatMap((t) => t.segments).length === 0,
				"undo Codex image insert",
			);
			await codexPanel.getByText("공급자 이미지", { exact: true }).click();
			// Grok 이미지 (#1929) is the same panel on the same job with its own model: no 투명 배경 box (its file is a JPEG)
			await page.getByTestId("generation-image-grok-mode").click();
			const grokPanel = page.getByTestId("generation-image-grok");
			await grokPanel.getByTestId("generation-image-grok-style-clay").click();
			await grokPanel
				.getByTestId("generation-image-grok-prompt")
				.fill("a fish on a bike");
			await grokPanel.getByLabel("화면 비율").selectOption("1:1");
			expect(await grokPanel.getByText("투명 배경 요청").count()).toBe(0);
			expect(
				await grokPanel
					.getByTestId("generation-image-grok-start")
					.textContent(),
			).toBe("Grok으로 생성");
			expect(
				await grokPanel.evaluate((el) => el.scrollWidth <= el.clientWidth),
			).toBe(true);
			await browser.shot("generation-image-grok-web.png");
			outcome = "done";
			await grokPanel.getByTestId("generation-image-grok-start").click();
			await grokPanel.getByTestId("generation-image-grok-result").waitFor();
			expect(submitted).toMatchObject({
				type: "image.generate",
				params: {
					model: "grok-image",
					name: "Grok 이미지",
					image_style: "clay",
					prompt:
						"a fish on a bike\n\nCompose the image for a 1:1 canvas. Use an opaque background.",
				},
			});
			expect(
				(await snapshot(daemon, id)).doc.tracks.flatMap((t) => t.segments),
			).toHaveLength(0);
			await grokPanel.getByText("공급자 이미지", { exact: true }).click();
			await page
				.getByTestId("generation-image-provider")
				.selectOption("fixture");
			await page
				.getByTestId("generation-image-model")
				.selectOption("fixture-image");
			await page
				.getByTestId("generation-image-prompt")
				.fill("A small blue shape");
			const panel = page.getByTestId("generation-image");
			// 그림체 (#1616): 자동 is the default; a preset is picked from the daemon's list and rides along as image_style
			const picker = panel.getByTestId("generation-image-style");
			await picker.waitFor();
			expect(
				await picker
					.getByTestId("generation-image-style-auto")
					.getAttribute("aria-checked"),
			).toBe("true");
			await picker.getByTestId("generation-image-style-clay").click();
			expect(
				await picker
					.getByTestId("generation-image-style-clay")
					.getAttribute("aria-checked"),
			).toBe("true");
			await browser.shot("generation-image-style-picker.png");
			await panel.getByText("추가 설정", { exact: true }).click();
			await panel.getByLabel("품질").selectOption("high");
			await panel.getByLabel("품질").selectOption("");
			await panel.getByLabel("품질").selectOption("high");
			expect(
				await page.getByTestId("generation-image-start").isDisabled(),
			).toBe(true);
			await panel.getByLabel("유료 생성 1회 확인").check();
			await panel.getByText("추가 설정", { exact: true }).click();
			await browser.shot("generation-image-form-light.png");
			await page.evaluate(() => {
				document.documentElement.dataset.theme = "dark";
			});
			await browser.shot("generation-image-form-dark.png");
			await page.evaluate(() => {
				document.documentElement.dataset.theme = "light";
			});
			for (const width of [1280, 1440]) {
				await page.setViewportSize({ width, height: 900 });
				expect(
					await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
				).toBe(true);
			}
			await page.getByTestId("generation-image-start").click();
			await page.getByTestId("generation-image-result").waitFor();
			expect(selected).toEqual({
				id: "fixture-image",
				options: { quality: "high" },
			});
			expect(submitted).toMatchObject({
				type: "image.generate",
				params: {
					model: "fixture-image",

					prompt: "A small blue shape",
					image_style: "clay",
				},
			});
			expect(
				(await snapshot(daemon, id)).doc.tracks.flatMap((t) => t.segments),
			).toHaveLength(0);
			await page
				.getByTestId("generation-image-insert")
				.scrollIntoViewIfNeeded();
			await browser.shot("generation-image.png");
			await page.getByTestId("generation-image-insert").click();
			await untilDaemon(
				daemon,
				id,
				(s) => s.doc.tracks.flatMap((t) => t.segments).length === 1,
				"explicit generation insert",
			);
			await page.getByTestId("undo").click();
			await untilDaemon(
				daemon,
				id,
				(s) => s.doc.tracks.flatMap((t) => t.segments).length === 0,
				"undo generation insert",
			);
			await page.getByTestId("generation-image-model").selectOption("");
			expect(await page.getByTestId("generation-image-result").count()).toBe(0);
			await page
				.getByTestId("generation-image-model")
				.selectOption("fixture-image");
			expect(await panel.getByLabel("유료 생성 1회 확인").isChecked()).toBe(
				false,
			);
			await panel.getByLabel("유료 생성 1회 확인").check();
			await page.getByTestId("generation-image-prompt").fill("Changed prompt");
			expect(await panel.getByLabel("유료 생성 1회 확인").isChecked()).toBe(
				false,
			);
			await panel.getByLabel("유료 생성 1회 확인").check();
			outcome = "failed";
			await page.getByTestId("generation-image-start").click();
			await page.getByTestId("generation-image-error").waitFor();
			expect(
				await page.getByTestId("generation-image-error").textContent(),
			).toContain("Fixture provider failed");
			expect(await page.getByTestId("generation-image-result").count()).toBe(0);
			outcome = "running";
			await panel.getByLabel("유료 생성 1회 확인").check();
			await page.getByTestId("generation-image-start").click();
			await page.getByTestId("generation-image-cancel").waitFor();
			await page.getByTestId("category-media-video-generation").click();
			await page.getByTestId("category-media-image-generation").click();
			await page.getByTestId("generation-image-cancel").click();
			await page
				.getByTestId("generation-image-status")
				.getByText("취소됨")
				.waitFor();
			expect(await page.getByTestId("generation-image-result").count()).toBe(0);
			await page.getByTestId("category-media-video-generation").click();
			await page
				.getByTestId("generation-video-provider")
				.selectOption("fixture");
			expect(
				await page.getByTestId("generation-video-start").isDisabled(),
			).toBe(true);
			expect(
				await page.getByTestId("generation-video").textContent(),
			).toContain("사용 가능한 모델 없음");
			await page.getByTestId("rail-audio").click();
			await page.getByTestId("category-audio-generation").click();
			await page.getByTestId("generation-audio").waitFor();
			outcome = "failed";
			const audio = page.getByTestId("generation-audio");
			await page
				.getByTestId("generation-audio-provider")
				.selectOption("fixture");
			await page
				.getByTestId("generation-audio-model")
				.selectOption("fixture-audio");
			await page.getByTestId("generation-audio-prompt").fill("안녕하세요");
			await audio
				.getByRole("combobox", { name: "목소리", exact: true })
				.fill("테스트");
			await audio
				.getByRole("combobox", { name: "목소리", exact: true })
				.press("Enter");
			await audio.getByLabel("유료 생성 1회 확인").check();
			for (const width of [1440, 1280]) {
				await page.setViewportSize({ width, height: 900 });
				for (const theme of ["light", "dark"]) {
					await page.evaluate((theme) => {
						document.documentElement.dataset.theme = theme;
					}, theme);
					await browser.shot(`generation-audio-form-${theme}-${width}.png`);
				}
			}
			await page.getByTestId("generation-audio-start").click();
			await page.getByTestId("generation-audio-error").waitFor();
			expect(selected).toEqual({ id: "fixture-audio", options: {} });
			expect(submitted).toMatchObject({
				type: "speech.generate",
				params: {
					model: "fixture-audio",
					voice: "test-voice",
					text: "안녕하세요",
					language: "ko",
					confirm_paid: true,
				},
			});

			outcome = "done";
			await audio.getByLabel("유료 생성 1회 확인").check();
			await page.getByTestId("generation-audio-start").click();
			await page.getByTestId("generation-audio-result").waitFor();
			const preview = page.getByTestId("generation-audio-preview");
			expect(
				await audio.getByLabel("다시 생성 1회 비용 확인").isChecked(),
			).toBe(false);
			expect(
				await page.getByTestId("generation-audio-insert").isDisabled(),
			).toBe(false);
			await page.waitForFunction(
				() =>
					document
						.querySelector('[data-testid="generation-audio-preview"]')
						?.getAttribute("data-ready") === "true",
			);
			expect(await preview.textContent()).toContain("0.7초");
			expect(await page.getByTestId("generation-audio-status").count()).toBe(0);
			expect(
				await page.getByTestId("generation-audio-start").isDisabled(),
			).toBe(true);
			await preview
				.getByRole("button", { name: "미리듣기 재생", exact: true })
				.click();
			await preview
				.getByRole("button", { name: "미리듣기 일시 정지", exact: true })
				.click();
			await preview
				.getByRole("slider", { name: "미리듣기 재생 위치" })
				.fill("0.2");
			expect(await preview.getByRole("slider").inputValue()).toBe("0.2");
			for (const width of [1440, 1280]) {
				await page.setViewportSize({ width, height: 900 });
				for (const theme of ["light", "dark"]) {
					await page.evaluate((theme) => {
						document.documentElement.dataset.theme = theme;
					}, theme);
					await browser.shot(`generation-audio-${theme}-${width}.png`);
					expect(
						await audio.evaluate((el) => el.scrollWidth <= el.clientWidth),
					).toBe(true);
				}
			}
			await page.getByTestId("generation-audio-insert").click();
			await untilDaemon(
				daemon,
				id,
				(s) =>
					s.doc.tracks
						.flatMap((t) => t.segments)
						.some((segment) => segment.asset_id === "fixture-audio-result"),
				"audio explicit insert",
			);
			await page.getByTestId("undo").click();
			await untilDaemon(
				daemon,
				id,
				(s) =>
					!s.doc.tracks
						.flatMap((t) => t.segments)
						.some((segment) => segment.asset_id === "fixture-audio-result"),
				"audio insert undo",
			);
			await preview
				.getByRole("button", { name: "미리듣기 재생", exact: true })
				.click();
			await page.waitForFunction(
				() =>
					document
						.querySelector('[data-testid="generation-audio-preview"]')
						?.getAttribute("data-playing") === "false",
			);
			await page.evaluate(() => {
				Reflect.set(
					window,
					"fixtureAudio",
					document.querySelector(
						'[data-testid="generation-audio-preview"] audio',
					),
				);
			});
			await preview
				.getByRole("button", { name: "미리듣기 재생", exact: true })
				.click();
			await page.getByTestId("generation-audio-model").selectOption("");
			expect(
				await page.evaluate(() =>
					Boolean(
						(Reflect.get(window, "fixtureAudio") as HTMLAudioElement)?.paused,
					),
				),
			).toBe(true);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);
