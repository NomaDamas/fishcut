// The dialog that takes an API key, in the app window (#2589): one save for one press, a value that is gone from the page at
// once, a person who leaves while it saves, and the way to the issuing page when the keys cannot be read.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect as see } from "playwright/test";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

const KEY = "FREESOUND_API_KEY";

browserTest(
	"a key is sent once and leaves the page at once; leaving the settings while it saves does not bring them back",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-key-dialog."));
		let browser: BrowserSession | undefined;
		let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
		try {
			daemon = await startDaemon({
				attach: false,
				env: {
					HOME: root,
					FISHCUT_WEB_DIR: await buildWeb(join(root, "web")),
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					PI_CODING_AGENT_DIR: join(root, "pi"),
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_KEY_STORE: "memory",
					[KEY]: "",
				},
			});
			browser = await openBrowser({ outDir: join(root, "screens") });
			const { context, page } = browser;
			// the app's main process: it answers when the test says so
			const sent: { value: string; answer(result: unknown): void }[] = [];
			await context.exposeFunction(
				"mainSaveKey",
				(_name: string, value: string) =>
					new Promise((answer) => sent.push({ value, answer })),
			);
			await context.addInitScript(() => {
				const save = Reflect.get(window, "mainSaveKey");
				Reflect.set(window, "fishcutDesktop", {
					platform: "darwin",
					saveKey: save,
					removeKey: save,
				});
			});
			await page.goto(await daemon.launchUrl());
			await page.getByTestId("projects-page").waitFor();
			const address = () => new URL(page.url()).hash;
			const settings = page.getByTestId("settings-view");
			const field = page.getByTestId(`api-key-${KEY}-input`);
			const openOnKey = () =>
				page.evaluate((key) => {
					location.hash = `#/?settings=keys&key=${key}`;
				}, KEY);

			await openOnKey();
			await field.fill("first-value");
			await field.press("Enter");
			await see(field).toHaveValue("");
			await field.fill("second-value");
			await field.press("Enter");
			expect(sent.map((s) => s.value)).toEqual(["first-value"]);

			// the person goes back to work before the answer
			await field.press("Escape");
			await field.waitFor({ state: "detached" });
			expect(address()).toBe("#/?settings=keys");
			await page.getByTestId("settings-back").click();
			await settings.waitFor({ state: "detached" });
			const reread = page.waitForResponse("**/api/keys");
			sent[0]?.answer({ ok: true });
			await (await reread).finished();
			await page.waitForTimeout(200);
			expect(await settings.count()).toBe(0);
			expect(address()).toBe("#/");

			// a refused key: the dialog says why and takes another
			await openOnKey();
			await field.fill("third-value");
			await field.press("Enter");
			await see.poll(() => sent.length).toBe(2);
			sent[1]?.answer({ ok: false, error: "키체인이 잠겨 있습니다" });
			await see(page.getByRole("alert")).toHaveText("키체인이 잠겨 있습니다");
			await see(field).toHaveValue("");
			await field.press("Escape");
			expect(browser.errors).toEqual([]);

			// no list of keys, so no dialog to find the issuing page in
			await context.route("**/api/keys", (route) =>
				route.fulfill({
					status: 500,
					json: { ok: false, error: { code: "x", message: "읽지 못했습니다" } },
				}),
			);
			await page.getByTestId("settings-section-sounds").click();
			await see(page.getByTestId("sound-source-freesound-signup")).toHaveText(
				"키 발급 페이지",
			);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	60_000,
);
