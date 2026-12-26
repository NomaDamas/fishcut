// proof: heavy browser
// The start window's toolbar has no 새로 고침 (2026-12-09, #2186): the daemon tells every open window
// when what it lists changed (`projects_changed` on the presence stream), and the window reads the list again. A writer
// outside the window (the CLI over the Unix socket, an agent, a phone, another window) adds, renames, moves to 완료,
// takes out and reopens a project while the page stays open and focused, and the sidebar's count and the 모든 영상
// cards follow with no click and no focus event. The page counts its own focus events to prove it.
// Real daemon, headless Chromium. Skips (with a warning) when Chromium is missing.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

type Daemon = Awaited<ReturnType<typeof startDaemon>>;

/** The names of the cards 모든 영상 shows, sorted. */
const cardNames = (page: Page) =>
	page
		.locator(".mac-wall-grid li strong")
		.evaluateAll((els) => els.map((e) => e.textContent ?? "").sort());

const sidebarCount = (page: Page) =>
	page.getByTestId("nav-videos").locator(".mac-count").innerText();

browserTest(
	"a project the CLI adds, renames, moves to 완료, takes out and reopens reaches the open window with no click and no focus",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-list-push."));
		let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
		let daemon: Daemon | undefined;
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
			// the way the CLI reaches the daemon: the Unix socket, not the window's port
			const cli = (path: string, body: unknown) => {
				if (!daemon) throw new Error("no daemon");
				return daemon.socketJson(path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
			};
			const open = async (name: string) =>
				(
					(await cli("/api/projects/open", { create: true, name })) as {
						project: { id: string; path: string };
					}
				).project;
			await open("첫번째");
			await open("두번째");

			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1280, height: 800 },
			});
			const { page } = browser;
			// every focus event the page gets is one a re-read could be blamed on
			await page.addInitScript(() => {
				const w = window as unknown as { focusEvents: number };
				w.focusEvents = 0;
				window.addEventListener("focus", () => {
					w.focusEvents++;
				});
			});
			await page.goto(`${await daemon.launchUrl()}#/videos`);
			await page.locator(".mac-wall-grid").waitFor();
			await until(
				async () => (await cardNames(page)).length === 2,
				"the two cards the window opened with",
			);
			expect(await sidebarCount(page)).toBe("2");
			// the window's own stream is open and its first reads (the page's, the stream's `hello`) are done: a change from
			// here on reaches it by `projects_changed` alone
			await until(async () => {
				const health = (await daemon?.json("/health")) as {
					activity?: { streams?: number };
				};
				return (health.activity?.streams ?? 0) >= 1;
			}, "the window's presence stream");
			await page.waitForLoadState("networkidle");
			// the toolbar has no 새로 고침 (the 레퍼런스 찾기 toolbar is the same one)
			expect(
				await page
					.getByRole("button", { name: "새로 고침", exact: true })
					.count(),
			).toBe(0);

			// 1. added behind the window: a card and the sidebar's count
			const added = await open("세번째");
			await until(
				async () => (await cardNames(page)).includes("세번째"),
				"the project the CLI added to show as a card",
			);
			await until(
				async () => (await sidebarCount(page)) === "3",
				"the sidebar count to follow the added project",
			);

			// 2. renamed behind the window (an edit: it takes up to a couple of seconds)
			await cli(`/api/projects/${added.id}/apply`, {
				commands: { type: "document.set_name", params: { name: "새 이름" } },
				actor: "ai",
				label: "이름 바꾸기",
			});
			await until(
				async () => {
					const names = await cardNames(page);
					return names.includes("새 이름") && !names.includes("세번째");
				},
				"the renamed project to show its new name",
				10_000,
			);

			// 3. moved to 완료 behind the window: it leaves 진행 중 and the sidebar counts only what is in progress
			await cli(`/api/projects/${added.id}/done`, { state: "done" });
			await until(
				async () => !(await cardNames(page)).includes("새 이름"),
				"the project moved to 완료 to leave the 진행 중 tab",
			);
			await until(
				async () => (await sidebarCount(page)) === "2",
				"the sidebar count to drop with the 완료 project",
			);
			await cli(`/api/projects/${added.id}/done`, { state: "auto" });
			await until(
				async () => (await cardNames(page)).includes("새 이름"),
				"the project moved back to 진행 중 to show again",
			);

			// 4. taken out of the list behind the window
			await cli(`/api/projects/${added.id}/close`, {});
			await until(
				async () => !(await cardNames(page)).includes("새 이름"),
				"the closed project to leave the wall",
			);
			await until(
				async () => (await sidebarCount(page)) === "2",
				"the sidebar count to drop with the closed project",
			);

			// 5. reopened behind the window
			await cli("/api/projects/open", { path: added.path });
			await until(
				async () => (await cardNames(page)).includes("새 이름"),
				"the reopened project to show again",
			);
			await until(
				async () => (await sidebarCount(page)) === "3",
				"the sidebar count to follow the reopened project",
			);

			// the window got there by the daemon's word alone
			expect(
				await page.evaluate(
					() => (window as unknown as { focusEvents: number }).focusEvents,
				),
			).toBe(0);
			// a card may ask for its poster just as the daemon closes the project behind it (step 4): that 404 is the only
			// error this test can cause
			expect(browser.errors.filter((e) => !e.includes("/poster"))).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	120_000,
);
