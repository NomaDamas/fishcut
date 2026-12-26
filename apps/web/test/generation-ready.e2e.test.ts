// The AI 이미지 tool lists only providers that can work and picks the first ready one (#1231), on a real editor, a real
// daemon and Chromium, with the discovery answers faked (no real provider, no paid call). ComfyUI is the server-type
// provider: down and without a folder it is hidden and OpenRouter is preselected; once it answers it is listed (not
// preselected: with no workflow folder it cannot generate); a saved choice stays even when its server stops answering;
// with nothing ready the panel shows one state line, a 키 없음 줄 for each cloud provider without a key and the way to
// the settings section. Screenshots: FISHCUT_E2E_OUT.
import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DiscoveredModel } from "@fishcut/core/providers";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

setDefaultTimeout(180000);

const model = (
	id: string,
	over: Partial<DiscoveredModel>,
): DiscoveredModel => ({
	id,
	provider_model_id: id,
	label: id,
	capability: "image_generation",
	languages: [],
	source: "catalog",
	supported: true,
	folder_configurable: false,
	availability: "unknown",
	reason: null,
	options: [],
	...over,
});
const base = {
	source: "catalog",
	checked_at: null,
	stale: false,
	complete: true,
	next_cursor: null,
	retry_after: null,
	error: null,
	config: { model_paths: {} },
};
const openrouter = (connected: boolean | "rejected") => ({
	...base,
	id: "openrouter",
	label: "OpenRouter",
	runs: "api",
	key_name: "OPENROUTER_API_KEY",
	capabilities: ["image_generation"],
	connection:
		connected === "rejected"
			? "rejected"
			: connected
				? "connected"
				: "key_missing",
	tools: "unknown",
	models: [model("openrouter-image", {})],
});
const comfyui = (state: "down" | "up") => ({
	...base,
	id: "comfyui",
	label: "ComfyUI",
	runs: "local",
	needs_server: true,
	capabilities: ["image_generation", "video_generation"],
	connection: state === "up" ? "connected" : "unreachable",
	tools: "available",
	error:
		state === "up"
			? null
			: { code: "unreachable", message: "ComfyUI 응답을 받지 못했습니다" },
	models: [
		model("comfyui-image", {
			source: "local",
			availability: "missing",
			folder_configurable: true,
			reason: "fishcut-workflow.json이 있는 워크플로 폴더를 선택하세요",
		}),
	],
});
// what the daemon's list says before the server was asked: ComfyUI unchecked
const listed = (rows: unknown[]) =>
	rows.map((r) => ({
		...(r as object),
		...((r as { id: string }).id === "comfyui"
			? { connection: "unchecked", error: null }
			: {}),
	}));

browserTest(
	"AI 이미지: a down ComfyUI is hidden and OpenRouter is preselected; an answering one is listed; a saved choice stays; nothing ready shows one line and the settings link; closing the settings re-reads",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "generation-ready-"));
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			// no real key anywhere: the model list's "configured" state must not make a provider ready by itself
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				OPENROUTER_API_KEY: "",
				FAL_KEY: "",
			},
		});
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		const browser = await openBrowser({
			outDir,
			viewport: { width: 1440, height: 900 },
		});
		try {
			const { page } = browser;
			let rows: { id: string }[] = [];
			await page.route("**/api/providers", (r) =>
				r.fulfill({ json: { providers: listed(rows) } }),
			);
			await page.route("**/api/providers/*/refresh", (r) => {
				const id = decodeURIComponent(
					new URL(r.request().url()).pathname.split("/")[3] ?? "",
				);
				const found = rows.find((p) => p.id === id);
				return found
					? r.fulfill({ json: { provider: found } })
					: r.fulfill({ status: 404, json: { error: { code: "unknown" } } });
			});
			await page.route("**/api/providers/*", (r) => {
				const id = decodeURIComponent(
					new URL(r.request().url()).pathname.split("/")[3] ?? "",
				);
				const found = rows.find((p) => p.id === id);
				return found
					? r.fulfill({ json: { provider: found } })
					: r.fulfill({ status: 404, json: { error: { code: "unknown" } } });
			});
			const opened = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true }),
			})) as { project: { id: string } };
			const url = `${daemon.url}/#/p/${opened.project.id}`;
			const options = async () =>
				page
					.getByTestId("generation-image-provider")
					.locator("option")
					.evaluateAll((os) =>
						os.map((o) => (o as HTMLOptionElement).value).filter(Boolean),
					);
			const open = async () => {
				await page.goto(await daemon.launchUrl());
				await page.goto(url);
				await page.reload();
				await page.getByTestId("editor").waitFor();
				await page.getByTestId("category-media-image-generation").click();
			};
			const selected = () =>
				page.getByTestId("generation-image-provider").inputValue();
			const settle = async (value: string) => {
				for (let i = 0; i < 50 && (await selected()) !== value; i++)
					await page.waitForTimeout(100);
				return selected();
			};

			// 1. ComfyUI is down and has no folder: hidden; OpenRouter is ready and preselected
			rows = [openrouter(true), comfyui("down")];
			await open();
			expect(await settle("openrouter")).toBe("openrouter");
			expect(await options()).toEqual(["openrouter"]);
			await browser.shot("ready-1-comfyui-down.png");

			// 2. ComfyUI answers: listed, and still not preselected (no workflow folder, it cannot generate)
			rows = [openrouter(true), comfyui("up")];
			await page.evaluate(() => localStorage.clear());
			await open();
			expect(await settle("openrouter")).toBe("openrouter");
			expect(await options()).toEqual(["openrouter", "comfyui"]);
			await browser.shot("ready-2-comfyui-up.png");

			// 3. a saved choice stays when its server stops answering: still selected and listed, with its state
			await page.evaluate(() =>
				localStorage.setItem("fishcut.generation-provider.image", "comfyui"),
			);
			rows = [openrouter(true), comfyui("down")];
			await open();
			expect(await settle("comfyui")).toBe("comfyui");
			expect(await options()).toEqual(["openrouter", "comfyui"]);
			await page
				.getByTestId("generation-image")
				.getByText("ComfyUI 응답을 받지 못했습니다")
				.waitFor();
			await browser.shot("ready-3-saved-choice-down.png");

			// 4. the person's own pick of a provider that is not first is saved and kept after a reload
			rows = [openrouter(true), comfyui("up")];
			await page.evaluate(() => localStorage.clear());
			await open();
			expect(await settle("openrouter")).toBe("openrouter");
			await page
				.getByTestId("generation-image-provider")
				.selectOption("comfyui");
			expect(
				await page.evaluate(() =>
					localStorage.getItem("fishcut.generation-provider.image"),
				),
			).toBe("comfyui");
			await page.reload();
			await page.getByTestId("editor").waitFor();
			await page.getByTestId("category-media-image-generation").click();
			expect(await settle("comfyui")).toBe("comfyui");
			// only the image tool keeps a choice: the sound tools start empty as before
			expect(
				await page.evaluate(() =>
					Object.keys(localStorage).filter((k) =>
						k.startsWith("fishcut.generation-provider."),
					),
				),
			).toEqual(["fishcut.generation-provider.image"]);

			// 5. an automatic pick whose own check says rejected moves to the next ready provider
			rows = [
				openrouter("rejected"),
				{ ...openrouter(true), id: "fal-video", label: "fal" },
			];
			await page.evaluate(() => localStorage.clear());
			await open();
			expect(await settle("fal-video")).toBe("fal-video");

			// 6. nothing ready: one state line and the way to the settings section, no fields
			rows = [openrouter(false), comfyui("down")];
			await page.evaluate(() => localStorage.clear());
			await open();
			await page.getByTestId("generation-image-none-ready").waitFor();
			expect(
				await page.getByTestId("generation-image-provider").isVisible(),
			).toBe(false);
			// the cloud provider without a key is named with the one 키 없음 줄 (no key name) and its button opens the
			// dialog of that key over the API 키 section (#1735, #2589); the line and the way to 모델과 연결 stay
			const keyless = page.getByTestId(
				"generation-image-key-missing-openrouter",
			);
			expect(await keyless.textContent()).toBe("OpenRouter 키 없음API 키 연결");
			expect(
				await page.getByTestId("generation-image-none-ready").textContent(),
			).not.toMatch(/_API_KEY/);
			await browser.shot("ready-6-none-ready.png");
			await keyless.getByRole("button", { name: "API 키 연결" }).click();
			await page.getByTestId("settings-view").waitFor();
			expect(page.url()).toMatch(/\?settings=keys&key=OPENROUTER_API_KEY$/);
			const keyDialog = page.getByTestId("api-key-OPENROUTER_API_KEY-dialog");
			await keyDialog.waitFor();
			await page.keyboard.press("Escape");
			await keyDialog.waitFor({ state: "detached" });
			await page.keyboard.press("Escape");
			await page.getByTestId("settings-view").waitFor({ state: "detached" });
			await page.getByTestId("generation-image-open-settings").click();
			await page.getByTestId("settings-view").waitFor();
			expect(page.url()).toMatch(/\?settings=providers$/);

			// 7. a key added in the settings: closing the dialog (same page, no reload, no focus event) re-reads the
			// providers and the panel picks the provider that is ready now
			rows = [openrouter(true), comfyui("down")];
			await page.keyboard.press("Escape");
			await page.getByTestId("settings-view").waitFor({ state: "detached" });
			expect(await settle("openrouter")).toBe("openrouter");
			expect(
				await page.getByTestId("generation-image-none-ready").count(),
			).toBe(0);
			await browser.shot("ready-7-after-settings.png");
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);
