// proof: heavy browser
// The start window's one sidebar and its 찾기 창 (2026-12-09): the app draws the sidebar once for 홈, 모든 영상,
// 레퍼런스 찾기, 영상 분석 and 지표, so it is the same element with the same rows on the five; 모든 영상's filter and the
// list stay through a visit to 지표; ⌘K and the head's magnifier open the 찾기 창 on every view, its rows go to a video, a
// view or a thing to do, and Esc shuts it. The sidebar's toggle and the window head are sidebar-toggle.e2e.test.ts's.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { openEditorPage } from "./edit-helpers.ts";

const NAMES = ["제품 소개 쇼츠", "AI 뉴스 요약", "인터뷰 하이라이트"];

/** The sidebar as markup, with what tells the views apart (the row on screen) taken out. */
const sidebarMarkup = (page: Page) =>
	page.evaluate(() => {
		const copy = document.querySelector(".mac-sidebar")?.cloneNode(true) as
			| HTMLElement
			| undefined;
		for (const el of copy?.querySelectorAll("[aria-current]") ?? [])
			el.removeAttribute("aria-current");
		return copy?.outerHTML ?? "";
	});

const hash = (page: Page) => page.evaluate(() => location.hash);

browserTest(
	"one sidebar on the five views: the same rows, the five testids, one click rule; 모든 영상's filter survives 지표; ⌘K and the magnifier open the 찾기 창, its rows go to a video, a view, a filter, and Esc shuts it",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-sidebar-find."));
		let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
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
			const ids: string[] = [];
			for (const name of NAMES) {
				const opened = (await daemon.json("/api/projects/open", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ create: true, name }),
				})) as { project: { id: string } };
				ids.push(opened.project.id);
			}
			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1280, height: 800 },
			});
			const { page } = browser;
			const base = await daemon.launchUrl();

			// 1. the same sidebar on the five views, the five testids and the count on each; no video is in it (#2656)
			const views = [
				["#/", "projects-page", "nav-home"],
				["#/videos", "projects-page", "nav-videos"],
				["#/references", "projects-page", "nav-references"],
				["#/analysis", "analysis-page", "nav-analysis"],
				["#/metrics", "metrics-page", "nav-metrics"],
			] as const;
			const markups: string[] = [];
			for (const [at, testId, current] of views) {
				await page.goto(`${base}${at}`);
				await page.getByTestId(testId).waitFor();
				await until(
					async () =>
						(await page.getByTestId("nav-videos").innerText()).includes("3"),
					`the count on ${at}`,
				);
				for (const id of [
					"nav-home",
					"nav-videos",
					"nav-references",
					"nav-analysis",
					"nav-metrics",
				])
					expect(await page.getByTestId(id).count()).toBe(1);
				expect(
					await page.getByTestId(current).getAttribute("aria-current"),
				).toBe("page");
				expect(
					await page.locator('.mac-sidebar [aria-current="page"]').count(),
				).toBe(1);
				// no search field and no section word in the sidebar; one line glyph per view, no tiles
				expect(await page.locator(".mac-sidebar input").count()).toBe(0);
				expect(await page.locator(".mac-tile").count()).toBe(0);
				expect(
					await page.getByRole("navigation", { name: "보기 목록" }).count(),
				).toBe(1);
				expect(await page.locator(".mac-sidebar li button").count()).toBe(5);
				expect(
					await page.locator(".mac-sidebar :is(h2, section)").count(),
				).toBe(0);
				const words = await page.locator(".mac-sidebar").innerText();
				for (const name of NAMES) expect(words).not.toContain(name);
				expect(await page.getByTestId("app-settings").isVisible()).toBe(true);
				markups.push(await sidebarMarkup(page));
			}
			for (const markup of markups.slice(1))
				expect(markup).toBe(markups[0] ?? "");

			// 2. the view on screen takes no second go on any of the five; another view's row goes there
			await page.getByTestId("nav-metrics").click();
			expect(await hash(page)).toBe("#/metrics");
			await page.getByTestId("nav-videos").click();
			await page.getByTestId("projects-page").waitFor();
			expect(await hash(page)).toBe("#/videos");

			// 3. 모든 영상's filter is in its toolbar and stays through a visit to 지표 (it was cleared before)
			const filter = page.getByRole("searchbox", { name: "영상 검색" });
			await filter.fill("AI");
			await until(
				async () =>
					(await page.locator(".mac-page button[data-project-id]").count()) ===
					1,
				"one card left",
			);
			await page.getByTestId("nav-metrics").click();
			await page.getByTestId("metrics-page").waitFor();
			expect(
				await page.getByRole("searchbox", { name: "영상 검색" }).count(),
			).toBe(0);
			await page.getByTestId("nav-videos").click();
			await page.getByTestId("projects-page").waitFor();
			expect(await filter.inputValue()).toBe("AI");
			await filter.fill("");

			// 4. ⌘K opens the 찾기 창 on 지표; typing changes nothing until a row is chosen; Esc shuts it and the focus comes back
			await page.goto(`${base}#/metrics`);
			await page.getByTestId("metrics-page").waitFor();
			await page.getByTestId("nav-metrics").focus();
			await page.keyboard.press("Meta+KeyK");
			const find = page.getByTestId("find-window");
			await find.waitFor();
			const field = page.getByRole("combobox", { name: "찾기" });
			expect(await field.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			// with no text: the projects in progress, the views and 설정, the things to do
			expect(await find.getByTestId("find-view-references").count()).toBe(1);
			expect(await find.getByTestId("find-settings").count()).toBe(1);
			expect(await find.getByTestId("find-new-video").count()).toBe(1);
			await page.keyboard.type("제품");
			await find.getByTestId(`find-project-${ids[0]}`).waitFor();
			expect(await find.getByTestId(`find-project-${ids[1]}`).count()).toBe(0);
			expect(await hash(page)).toBe("#/metrics");
			await page.keyboard.press("Escape");
			await find.waitFor({ state: "detached" });
			expect(await hash(page)).toBe("#/metrics");
			await until(
				() =>
					page
						.getByTestId("nav-metrics")
						.evaluate((el) => el === document.activeElement),
				"the focus back where it was",
			);

			// 5. a view row, by the keys: the text is new each time, the arrows move the row, Enter goes
			await page.keyboard.press("Control+KeyK");
			await find.waitFor();
			expect(await field.inputValue()).toBe("");
			await page.keyboard.type("레퍼런스");
			// the first row of the new list is the active one
			await until(
				async () =>
					(await find
						.getByTestId("find-view-references")
						.getAttribute("aria-selected")) === "true",
				"the view row active",
			);
			await page.keyboard.press("Enter");
			await find.waitFor({ state: "detached" });
			await until(async () => (await hash(page)) === "#/references", "went");

			// 6. the head's magnifier opens it too; ⌘K again shuts it; the filter row sets 모든 영상's filter
			await page.getByTestId("find-button").click();
			await find.waitFor();
			await page.keyboard.press("Meta+KeyK");
			await find.waitFor({ state: "detached" });
			await page.getByTestId("find-button").click();
			await find.waitFor();
			await until(
				() => field.evaluate((el) => el === document.activeElement),
				"the field takes the focus after a click too",
			);
			await page.keyboard.type("인터뷰");
			await find.getByTestId("find-filter-videos").click();
			await find.waitFor({ state: "detached" });
			await until(async () => (await hash(page)) === "#/videos", "filtered");
			expect(
				await page.getByRole("searchbox", { name: "영상 검색" }).inputValue(),
			).toBe("인터뷰");
			await page.getByRole("searchbox", { name: "영상 검색" }).fill("");

			// ⌘F (Ctrl+F off a Mac): 모든 영상's own field with its text selected, the 찾기 창 on 홈, which stays open on a second press
			const pageFind =
				process.platform === "darwin" ? "Meta+KeyF" : "Control+KeyF";
			const filterField = page.getByRole("searchbox", { name: "영상 검색" });
			await filterField.fill("AI");
			await page.getByTestId("nav-videos").focus();
			await page.keyboard.press(pageFind);
			expect(
				await filterField.evaluate((el) => el === document.activeElement),
			).toBe(true);
			expect(await find.count()).toBe(0);
			await page.keyboard.type("제품");
			expect(await filterField.inputValue()).toBe("제품");
			await filterField.fill("");
			await page.getByTestId("nav-home").click();
			await filterField.waitFor({ state: "detached" });
			await page.keyboard.press(pageFind);
			await find.waitFor();
			await page.keyboard.press(pageFind);
			expect(await find.count()).toBe(1);
			await page.keyboard.press("Escape");
			await find.waitFor({ state: "detached" });

			// 7. a video row opens it in the editor, as a card does
			await page.keyboard.press("Meta+KeyK");
			await find.waitFor();
			await page.keyboard.type("AI 뉴스");
			const editor = await openEditorPage(page, () =>
				page.keyboard.press("Enter"),
			);
			await editor.getByTestId("editor").waitFor();
			expect(
				await editor.getByTestId("editor").getAttribute("data-project-id"),
			).toBe(ids[1] ?? "");
			await editor.close();

			// 8. the settings screen covers the window: ⌘K does nothing under it
			await page.getByTestId("app-settings").click();
			await page.getByTestId("settings-view").waitFor();
			await page.keyboard.press("Meta+KeyK");
			expect(await find.count()).toBe(0);
			await page.getByTestId("settings-back").click();
			await page.getByTestId("projects-page").waitFor();
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	120_000,
);
