// The first narration on a machine that has no voice model (#1666): the 나레이션 step names the model that is not here and
// fetches it in place. A real daemon and headless Chromium; the downloader is packages/core/providers/test/fake-hf.ts and
// the model cache is a folder of this test's own, so what the machine has does not matter.
import { afterAll, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	installFakeHf,
	writeModel,
} from "../../../packages/core/providers/test/fake-hf.ts";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { narrationOutcome, openStep, REPO_ROOT } from "./edit-helpers.ts";

setDefaultTimeout(180_000);
const root = mkdtempSync("/tmp/fc-first-narration.");
afterAll(() => rmSync(root, { recursive: true, force: true }));

browserTest(
	"the narration step names what is not here (uv, the voice model), fetches the model, and keeps what the person picked",
	async () => {
		const hub = join(root, "hub");
		const hold = join(root, "hold");
		const bin = join(root, "bin");
		const PATH = installFakeHf(bin);
		for (const tool of ["uv", "uvx"]) rmSync(join(bin, tool));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: await buildWeb(join(root, "dist")),
				FISHCUT_PROVIDER_MODULES: join(
					REPO_ROOT,
					"packages/core/providers/test/fake-speech.ts",
				),
				PATH,
				HF_HUB_CACHE: hub,
				FISHCUT_FAKE_HF_HOLD: hold,
			},
		});
		const { page, close } = await openBrowser({
			outDir: process.env.FISHCUT_E2E_OUT ?? join(root, "out"),
			viewport: { width: 1440, height: 1000 },
		});
		const post = (path: string, body: object) =>
			daemon.json(path, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		const open = async (frame: string, style: string, speaker?: string) => {
			const { project } = (await post("/api/projects/open", {
				create: true,
			})) as { project: { id: string } };
			await post(`/api/projects/${project.id}/apply`, {
				commands: [
					{ type: "frame.apply", params: { frame, style } },
					{
						type: "script.set",
						params: {
							lines: [
								{
									id: "l1",
									text: "처음 만드는 나레이션",
									...(speaker ? { speaker } : {}),
								},
							],
						},
					},
				],
				label: "대본",
			});
			await page.goto(`${daemon.url}/#/p/${project.id}`);
			await openStep(page, "narration");
			return async () =>
				(
					(await daemon.json(`/api/projects/${project.id}`)) as {
						project: { revision: number };
					}
				).project.revision;
		};
		const row = (id: string) => page.getByTestId(`model-missing-${id}`);
		const make = page.getByTestId("narration-run");
		const status = page.getByTestId("narration-status");
		const gone = (id: string) =>
			until(async () => (await row(id).count()) === 0, `${id} to be here`);
		const says = (text: string | RegExp) =>
			status.getByText(text).waitFor({ timeout: 8000 });
		const comeBack = () =>
			page.evaluate(() => window.dispatchEvent(new Event("focus")));
		try {
			await page.goto(await daemon.launchUrl());
			const revision = await open("letterbox", "dev-demo");
			// before anything is pressed: the model's name, what it lacks and the way to it
			await row("supertonic-3").waitFor();
			expect(await row("supertonic-3").innerText()).toMatch(
				/^Supertonic 3\s모델 없음\s모델 받기$/,
			);

			// the app alone brings no uv: the step says so and how to get it, and goes on once it is installed
			const needsUv = /^uv가 없습니다.*brew install uv/;
			await says(needsUv);
			expect(await make.isDisabled()).toBe(true);
			await row("supertonic-3").getByText("모델 받기").click();
			await row("supertonic-3").getByText(needsUv).waitFor();
			installFakeHf(bin);
			await comeBack();
			await says("아직 없음");
			await until(() => make.isEnabled(), "the narration button");
			expect(await row("supertonic-3").getByText(needsUv).count()).toBe(0);

			// pressed all the same: a sentence, no file paths, and the video as it was
			const before = await revision();
			await make.click();
			await until(
				async () => (await status.getAttribute("data-state")) === "failed",
				"the refusal",
			);
			expect(await status.innerText()).toBe(
				"Supertonic 3 모델이 이 기기에 없습니다. 모델을 받은 뒤 다시 시도하세요",
			);
			expect(await revision()).toBe(before);

			// a download is followed, stopped and taken up again in the row
			writeFileSync(hold, "");
			await row("supertonic-3").getByText("모델 받기").click();
			const bar = row("supertonic-3").locator("progress");
			await until(
				async () => Number(await bar.getAttribute("value")) > 0,
				"the download to move",
			);
			await row("supertonic-3").getByText("멈추기").click();
			rmSync(hold);
			await row("supertonic-3").getByText("다시 받기").click();
			await gone("supertonic-3");
			// the refusal went with the reason for it
			expect(await status.getAttribute("data-state")).toBe("none");
			await make.waitFor();

			// a narration made with one model, then another one picked that is not here: the pick outlives its download
			const picked = page.getByTestId("tts-model");
			const pickFake = async () => {
				await page.locator("[data-testid=voice-settings] > summary").click();
				await picked.selectOption("fake-tts-model");
				await page.getByTestId("align-model").selectOption("fake-align-model");
			};
			await pickFake();
			await make.click();
			expect((await narrationOutcome(page)).state).toBe("aligned");
			await openStep(page, "narration");
			await picked.selectOption("qwen3-tts-base-1.7b");
			await row("qwen3-tts-base-1.7b").getByText("모델 받기").click();
			await gone("qwen3-tts-base-1.7b");
			expect(await picked.inputValue()).toBe("qwen3-tts-base-1.7b");

			// a speaker of the style reads with a model of its own, which the settings do not name: the row is the one the
			// daemon asked for, and a model that came from elsewhere (a terminal) takes it away with the focus
			await open("fullscreen", "hey-claude", "aiden");
			await pickFake();
			await until(() => make.isEnabled(), "the narration button");
			expect(await row("qwen3-tts-customvoice-1.7b").count()).toBe(0);
			await make.click();
			await row("qwen3-tts-customvoice-1.7b").waitFor();
			await writeModel(hub, "qwen3-tts-customvoice-1.7b");
			await comeBack();
			await gone("qwen3-tts-customvoice-1.7b");
			expect(await status.getAttribute("data-state")).toBe("none");
		} finally {
			await close();
			await daemon.stop();
		}
	},
);
