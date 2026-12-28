import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator } from "playwright";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { OPEN_DIALOG } from "../src/shared/lib/settings-nav.ts";

async function expectOnScreen(popup: Locator) {
	await popup.waitFor();
	expect(
		await popup.evaluate((el) => {
			const bounds = el.getBoundingClientRect();
			return (
				bounds.left >= 0 &&
				bounds.top >= 0 &&
				bounds.right <= innerWidth &&
				bounds.bottom <= innerHeight
			);
		}),
	).toBe(true);
}

browserTest(
	"toolbar popovers keep keyboard focus and distinguish panel scrolling from timeline scrolling",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcut-popover."));
		let browser: BrowserSession | undefined;
		let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
		try {
			const web = await buildWeb(join(tmp, "web"));
			daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				},
			});
			const created = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "Popover check" }),
			})) as { project: { id: string } };
			browser = await openBrowser({ outDir: join(tmp, "screens") });
			const { page } = browser;
			await page.goto(`${await daemon.launchUrl()}#/p/${created.project.id}`);

			const timeline = page.locator(".tl-scroll");
			const settings = page.getByTestId("track-settings");
			const panel = page.getByRole("dialog", { name: "트랙 설정" });
			const inside = () =>
				panel.evaluate((el) => el.contains(document.activeElement));
			await settings.click();
			await expectOnScreen(panel);
			// the settings screen's Esc and Cmd+W guard (#2110) finds an open Base UI popup by this selector
			expect(
				await panel.evaluate(
					(el, selector) => el.matches(selector),
					OPEN_DIALOG,
				),
			).toBe(true);
			expect(await settings.getAttribute("aria-controls")).toBe(
				await panel.getAttribute("id"),
			);
			expect(await inside()).toBe(true);
			await page.keyboard.press("Escape");
			await panel.waitFor({ state: "hidden" });
			expect(
				await settings.evaluate((el) => el === document.activeElement),
			).toBe(true);

			// a press outside closes it; the panel's own scroll does not, the timeline's does
			await settings.click();
			await panel.waitFor();
			await page.locator(".editor-identity h1").click();
			await panel.waitFor({ state: "hidden" });

			await settings.click();
			await expectOnScreen(panel);
			await panel.dispatchEvent("scroll");
			expect(await panel.isVisible()).toBe(true);
			await timeline.dispatchEvent("scroll");
			await panel.waitFor({ state: "hidden" });
			expect(
				await settings.evaluate((el) => el === document.activeElement),
			).toBe(true);

			// a control that takes the focus while the panel is still closing keeps it, on a slow machine too
			const slow = await page.context().newCDPSession(page);
			await slow.send("Emulation.setCPUThrottlingRate", { rate: 8 });
			await settings.click();
			await panel.waitFor();
			const elsewhere = page.getByTestId("canvas-size");
			await elsewhere.evaluate((el) => {
				document.activeElement?.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}),
				);
				(el as HTMLElement).focus();
			});
			await panel.waitFor({ state: "detached" });
			await page.evaluate(
				() => new Promise((next) => requestAnimationFrame(next)),
			);
			expect(
				await elsewhere.evaluate((el) => el === document.activeElement),
			).toBe(true);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	180_000,
);
