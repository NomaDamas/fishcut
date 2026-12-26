// proof: heavy browser
// The AI dock stays mounted while the start window changes view, so its list of videos is the page's list (#1956
// review): a rename, a 목록에서 빼기 and a project made behind the page (the daemon tells the window, #2186) reach the dock's select without a click in the dock,
// and a project the dock was on that the list took out is dropped instead of being asked about. Cmd+\ is ignored while
// another modal layer (the rename dialog, a project's menu) is open over the window.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

browserTest(
	"AI dock: its project list follows the page's list; a modal layer keeps Cmd+\\ to itself",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-ai-dock-list."));
		let browser: BrowserSession | undefined;
		let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
		try {
			const web = await buildWeb(join(root, "web"));
			daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					PI_CODING_AGENT_DIR: join(root, "pi"),
				},
			});
			const make = async (name: string) => {
				const made = (await daemon?.json("/api/projects/open", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ create: true, name }),
				})) as { project: { id: string } };
				return made.project.id;
			};
			const antId = await make("개미");
			const catId = await make("고양이");
			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1280, height: 800 },
			});
			const { page } = browser;
			await page.goto(`${await daemon.launchUrl()}#/videos`);
			const dock = page.getByTestId("ai-dock");
			const dockMenu = page.getByRole("dialog", {
				name: "AI 작업실 메뉴",
				exact: true,
			});
			await dock.waitFor();
			await page.locator(".mac-wall-grid").waitFor();
			const toggle = page.getByTestId("ai-dock-toggle");
			const projectSelection = dock.getByRole("combobox", {
				name: "영상",
				exact: true,
			});
			const option = (name: string) =>
				dock.getByRole("option", { name, exact: true });
			await option("개미").waitFor({ state: "attached" });
			await option("고양이").waitFor({ state: "attached" });
			await projectSelection.selectOption(catId);
			await until(
				async () => (await projectSelection.inputValue()) === catId,
				"the dock on the cat project",
			);

			// Cmd+\ is not the dock's while a project's menu is open ...
			const ant = page.locator(`[data-project-id="${antId}"]`);
			const menu = page.getByTestId("project-menu");
			await ant.click({ button: "right" });
			await menu.waitFor();
			await page.keyboard.press("Control+Backslash");
			expect(await dock.count()).toBe(1);
			expect(await menu.count()).toBe(1);
			await page.keyboard.press("Escape");
			await menu.waitFor({ state: "detached" });
			// ... or the rename dialog is
			await ant.click({ button: "right" });
			await page.getByTestId("menu-item-rename").click();
			const dialog = page.getByTestId("rename-dialog");
			await dialog.waitFor();
			await page.keyboard.press("Control+Backslash");
			await page.keyboard.press("Meta+Backslash");
			expect(await dock.count()).toBe(1);
			expect(await dialog.count()).toBe(1);

			// the rename reaches the dock's select, and the dock was not asked to read anything
			await page.getByTestId("rename-name").fill("병정개미");
			await page.keyboard.press("Enter");
			await dialog.waitFor({ state: "detached" });
			await option("병정개미").waitFor({ state: "attached" });
			expect(await option("개미").count()).toBe(0);

			// with the layers gone the key is the dock's again
			await page.keyboard.press("Control+Backslash");
			await dock.waitFor({ state: "detached" });
			await page.keyboard.press("Control+Backslash");
			await dock.waitFor();

			// a project made behind the page (the CLI) reaches the dock without a click: the daemon tells the window (#2186)
			const squirrelId = await make("다람쥐");
			await option("다람쥐").waitFor({ state: "attached" });
			expect(await option("다람쥐").getAttribute("value")).toBe(squirrelId);

			// a project the list takes out is dropped by the dock that was on it: a new conversation, no error
			await until(
				async () => (await projectSelection.inputValue()) === catId,
				"the dock still on the cat project",
			);
			await page.locator(`[data-project-id="${catId}"]`).click({
				button: "right",
			});
			await page.getByTestId("menu-item-remove").click();
			await page.locator(`[data-project-id="${catId}"]`).waitFor({
				state: "detached",
			});
			await until(
				async () => (await option("고양이").count()) === 0,
				"the taken-out project to leave the dock's select",
			);
			await until(
				async () => (await projectSelection.inputValue()) === "",
				"the dock to leave the taken-out project",
			);
			// the dock does not keep asking about it
			await page.waitForTimeout(500);
			expect(await dock.getByRole("alert").count()).toBe(0);
			// the menu has no editor link without a project
			await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
			await dockMenu
				.getByRole("button", { name: "AI 상태 새로 고침" })
				.waitFor();
			expect(
				await dockMenu.getByRole("link", { name: "캔버스와 타임라인" }).count(),
			).toBe(0);
			await page.keyboard.press("Escape");
			expect(await toggle.getAttribute("aria-expanded")).toBe("true");
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	90_000,
);
