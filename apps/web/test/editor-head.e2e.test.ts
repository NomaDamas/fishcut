// proof: heavy browser
// The editor's head (#2166): no logo and no 프로젝트 메뉴, so no way from an editor to another video. The dashboard is its own
// window or tab; only an editor with no dashboard of its own to go back to (a tab opened on the address, the remote address, a
// small screen, or an editor tab whose dashboard tab was closed) keeps one quiet "모든 영상" button. The head has the window head's height and its content is centred on
// the same line as the start window's (--win-head-h, packages/core/window-chrome.json).
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import chrome from "../../../packages/core/window-chrome.json" with {
	type: "json",
};
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

browserTest(
	"the editor head has no logo or project menu; only an editor without a dashboard of its own keeps a back button",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcut-editor-head."));
		let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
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
				body: JSON.stringify({ create: true, name: "Head check" }),
			})) as { project: { id: string } };
			const id = created.project.id;
			browser = await openBrowser({ outDir: join(tmp, "screens") });
			const { page } = browser;
			const base = await daemon.launchUrl();
			const head = (p: typeof page) =>
				p.evaluate(() => {
					const bar = document.querySelector(".editor-topbar");
					const identity = document.querySelector(".editor-identity");
					const box = (el: Element | null) => el?.getBoundingClientRect();
					return {
						variable: getComputedStyle(document.documentElement)
							.getPropertyValue("--win-head-h")
							.trim(),
						lead: getComputedStyle(document.documentElement)
							.getPropertyValue("--win-lead")
							.trim(),
						barHeight: box(bar)?.height,
						identityMiddle:
							(box(identity)?.top ?? 0) + (box(identity)?.height ?? 0) / 2,
					};
				});

			// 1. a tab opened on the editor's address has no dashboard to go back to: the one quiet button
			await page.goto(`${base}#/p/${id}`);
			await page.getByTestId("editor").waitFor();
			const alone = await head(page);
			// window points divided by the page's zoom (#2166); a tab has no zoom mark, so they are the file's numbers
			expect(alone.variable).toContain(`${chrome.head_height}px`);
			expect(alone.lead).toContain(`${chrome.lead}px`);
			expect(alone.barHeight).toBe(chrome.head_height);
			expect(
				Math.abs(alone.identityMiddle - chrome.head_height / 2),
			).toBeLessThan(0.51);
			expect(await page.getByTestId("project-menu").count()).toBe(0);
			expect(await page.locator(".editor-logo, .fishcut-logo").count()).toBe(0);
			expect(await page.getByTestId("back-to-projects").count()).toBe(1);
			await page.getByTestId("back-to-projects").click();
			await page.waitForURL((u) => u.hash === "#/videos");
			await page.getByTestId("projects-page").waitFor();

			// 2. an editor opened from the dashboard has the dashboard tab: no back button, and still no menu or logo
			const [editor] = await Promise.all([
				page.waitForEvent("popup"),
				page.locator(`[data-project-id="${id}"]`).click(),
			]);
			await editor.getByTestId("editor").waitFor();
			expect(await editor.getByTestId("back-to-projects").count()).toBe(0);
			expect(await editor.getByTestId("project-menu").count()).toBe(0);
			expect(await editor.locator(".editor-logo, .fishcut-logo").count()).toBe(
				0,
			);
			expect((await head(editor)).barHeight).toBe(chrome.head_height);

			// 3. the dashboard tab is closed while the editor stays: the editor is no longer stranded, the button appears
			await page.close();
			await editor.getByTestId("back-to-projects").waitFor({ timeout: 8000 });
			await editor.getByTestId("back-to-projects").click();
			await editor.waitForURL((u) => u.hash === "#/videos");
			await editor.getByTestId("projects-page").waitFor();
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	180_000,
);
