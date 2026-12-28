// proof: heavy browser
// The AI dock as part of the start window (#1956, #2091): the first screen is the start window's 홈, which starts a video
// with its own prompt (the hero) and has no dock until the dock has a project; the other views have the dock beside
// them, open at first; the hero's draft is the dock's new conversation; the person's open or close is kept;
// `#/assistant/<id>` opens it on that project, on 홈 too; a narrow window gets a drawer that starts closed and keeps
// nothing; Cmd+\ is the dock's and only where a dock is. The conversation itself (prompts, models, IME, cancel) is
// ai-dock.e2e.test.ts.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

const KEY = "fishcut.ai-dock";
const kept = (page: Page) =>
	page.evaluate((key) => localStorage.getItem(key), KEY);
const hashOf = (page: Page) => new URL(page.url()).hash;
// A fresh load draws the 영상 select with one empty option first and fills the project id a frame or two later
// (#2312), so a single read right after the dock appears can see "". Poll until it holds the project id.
const videoSelectHolds = async (scope: Locator, projectId: string) => {
	const select = scope.getByRole("combobox", { name: "영상", exact: true });
	await until(
		async () => (await select.inputValue()) === projectId,
		`the 영상 select to hold ${projectId}`,
	);
	expect(await select.inputValue()).toBe(projectId);
};

browserTest(
	"AI dock: 홈 is the first screen with its prompt, the other views have the dock open, the choice is kept, the address opens it, a narrow window gets a drawer",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-ai-dock-layout."));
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
			const opened = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "도크 시험 영상" }),
			})) as { project: { id: string } };
			const projectId = opened.project.id;
			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1280, height: 800 },
			});
			const { page } = browser;
			const base = await daemon.launchUrl();
			const dock = page.getByTestId("ai-dock");
			const menu = page.getByRole("dialog", {
				name: "AI 작업실 메뉴",
				exact: true,
			});
			const hero = page.getByTestId("ai-hero");
			const toggle = page.getByTestId("ai-dock-toggle");
			const prompt = dock.getByRole("textbox", { name: "프롬프트" });
			const heroPrompt = hero.getByRole("textbox", { name: "프롬프트" });

			// 1. the first screen is the start window's 홈: the prompt that starts a video is the page's hero, and the
			// dock waits for a project (a dock with none would be a second prompt for a new video beside it)
			await page.goto(base);
			await page.getByTestId("projects-page").waitFor();
			await hero.waitFor();
			expect(await page.getByRole("heading", { level: 1 }).innerText()).toBe(
				"홈",
			);
			expect(await page.getByTestId("template-card").count()).toBeGreaterThan(
				0,
			);
			expect(await page.getByTestId("agent-workspace").count()).toBe(0);
			expect(await dock.count()).toBe(0);
			expect(await toggle.count()).toBe(0);
			expect(await hero.getAttribute("data-started")).toBe("false");
			expect(
				await page
					.getByText("주제, 참고할 영상, 원하는 길이를 편하게 적어 주세요.")
					.count(),
			).toBe(1);
			expect(await page.getByTestId("toolbar-new-project").count()).toBe(0);
			expect(await page.getByTestId("start-blank").count()).toBe(1);
			expect(
				await hero
					.getByRole("button", { name: "대화 기록", exact: true })
					.count(),
			).toBe(1);
			expect(
				await hero
					.getByRole("button", { name: "새 대화", exact: true })
					.count(),
			).toBe(0);
			expect(await kept(page)).toBeNull();
			// Cmd+\ has no dock to open on 홈 without a project
			await page.keyboard.press("Control+Backslash");
			expect(await dock.count()).toBe(0);
			expect(await kept(page)).toBeNull();

			// 2. 모든 영상 has the dock open beside the page, and the hero's draft is the dock's new conversation
			await heroPrompt.fill("보기를 바꿔도 남는 초안");
			await page.getByTestId("nav-videos").click();
			await page.waitForURL("**/#/videos");
			await dock.waitFor();
			expect(await prompt.inputValue()).toBe("보기를 바꿔도 남는 초안");
			expect(await toggle.getAttribute("aria-expanded")).toBe("true");
			expect(await toggle.getAttribute("aria-controls")).toBe("ai-dock");
			const box = await dock.boundingBox();
			const main = await page.locator(".mac-main").boundingBox();
			expect(box?.width).toBeGreaterThanOrEqual(320);
			expect(box?.width).toBeLessThanOrEqual(400);
			expect((box?.x ?? 0) + (box?.width ?? 0)).toBe(1280);
			// the page keeps room: the dock does not crush it
			expect(main?.width).toBeGreaterThanOrEqual(456);
			// Esc belongs to whatever else is open: a column is not closed by it
			await prompt.focus();
			await page.keyboard.press("Escape");
			expect(await dock.count()).toBe(1);
			expect(await kept(page)).toBeNull();

			// the prompt has no edge in either theme (a dark field is marked by its fill, AGENTS.md): 14px in a column,
			// 15px in the hero; a phone's 16px (the size iOS Safari does not zoom a focused field for) is step 6
			for (const scheme of ["dark", "light"] as const) {
				await page.emulateMedia({ colorScheme: scheme });
				await page.evaluate((theme) => {
					document.documentElement.dataset.theme = theme;
				}, scheme);
				const look = await prompt.evaluate((el) => {
					const style = getComputedStyle(el);
					return {
						edges: [
							style.borderTopWidth,
							style.borderRightWidth,
							style.borderBottomWidth,
							style.borderLeftWidth,
						],
						size: style.fontSize,
					};
				});
				expect(look, scheme).toEqual({
					edges: ["0px", "0px", "0px", "0px"],
					size: "14px",
				});
			}
			await page.getByTestId("nav-references").click();
			await page.waitForURL("**/#/references");
			expect(await dock.count()).toBe(1);
			expect(await prompt.inputValue()).toBe("보기를 바꿔도 남는 초안");
			// 홈 by its other address, in the same window (a new page load would start with no draft)
			await page.evaluate(() => {
				location.hash = "#/library";
			});
			await page.getByTestId("template-card").first().waitFor();
			expect(await dock.count()).toBe(0);
			expect(await heroPrompt.inputValue()).toBe("보기를 바꿔도 남는 초안");
			expect(
				await heroPrompt.evaluate((el) => getComputedStyle(el).fontSize),
			).toBe("15px");
			expect(await page.getByRole("heading", { level: 1 }).innerText()).toBe(
				"홈",
			);

			// 3. a person closes it: kept on this device, and a reload keeps it closed; opening puts the cursor in the prompt
			await page.goto(`${base}#/videos`);
			await dock.waitFor();
			await toggle.click();
			await dock.waitFor({ state: "detached" });
			expect(await toggle.getAttribute("aria-expanded")).toBe("false");
			expect(await kept(page)).toBe("closed");
			await page.reload();
			await page.getByTestId("projects-page").waitFor();
			expect(await dock.count()).toBe(0);
			expect(await toggle.getAttribute("aria-expanded")).toBe("false");
			await page.evaluate(() => {
				(document.activeElement as HTMLElement | null)?.blur();
			});
			await page.keyboard.press("Control+Backslash");
			await dock.waitFor();
			expect(await kept(page)).toBe("open");
			expect(await prompt.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			// the key closes it again and the focus is not lost to the page's top: it goes to the toolbar's button
			await page.keyboard.press("Control+Backslash");
			await dock.waitFor({ state: "detached" });
			expect(await kept(page)).toBe("closed");
			expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			// Cmd works too (the Mac's key), and the dock's own close button closes it
			await page.keyboard.press("Meta+Backslash");
			await dock.waitFor();
			await dock.getByRole("button", { name: "AI 작업실 닫기" }).click();
			await dock.waitFor({ state: "detached" });
			expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			// no other chord does it
			await page.keyboard.press("Shift+Control+Backslash");
			await page.keyboard.press("Alt+Control+Backslash");
			await page.keyboard.press("Backslash");
			expect(await dock.count()).toBe(0);

			// 4. the address opens the dock on that project, on 홈 too and even when the person had closed it; that open is
			// not kept
			expect(await kept(page)).toBe("closed");
			await page.goto(`${base}#/assistant/${projectId}`);
			await dock.waitFor();
			await videoSelectHolds(dock, projectId);
			expect(await page.getByRole("heading", { level: 1 }).innerText()).toBe(
				"홈",
			);
			expect(await hero.count()).toBe(1);
			expect(await kept(page)).toBe("closed");
			await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
			expect(
				await menu.getByRole("link", { name: "캔버스와 타임라인" }).count(),
			).toBe(1);
			await page.keyboard.press("Escape");
			// the address asked for it; once the address asks for another page the column is what the person kept
			await page.getByTestId("nav-videos").click();
			await page.waitForURL("**/#/videos");
			await dock.waitFor({ state: "detached" });
			expect(await toggle.getAttribute("aria-expanded")).toBe("false");
			expect(await kept(page)).toBe("closed");
			// a person who closes it at the address keeps it closed
			await page.goto(`${base}#/assistant/${projectId}`);
			await dock.waitFor();
			await toggle.click();
			await dock.waitFor({ state: "detached" });
			expect(await kept(page)).toBe("closed");
			await page.goto(`${base}#/videos`);
			await page.reload();
			await page.getByTestId("projects-page").waitFor();
			expect(await dock.count()).toBe(0);
			await toggle.click();
			await dock.waitFor();

			// 5. 지표 keeps its own choice and starts shut (#2658); the editor has its own separately remembered panel.
			const keptOnMetrics = () =>
				page.evaluate(() => localStorage.getItem("fishcut.metrics-ai-dock"));
			await page.getByTestId("nav-metrics").click();
			await page.getByTestId("metrics-page").waitFor();
			expect(hashOf(page)).toBe("#/metrics");
			expect(await dock.count()).toBe(0);
			expect(await toggle.getAttribute("aria-expanded")).toBe("false");
			await page.keyboard.press("Control+Backslash");
			await dock.waitFor();
			expect(await keptOnMetrics()).toBe("open");
			await page.keyboard.press("Control+Backslash");
			await dock.waitFor({ state: "detached" });
			expect(await keptOnMetrics()).toBe("closed");
			// the dock's own close button, with nothing picked, shuts 지표's column and no other
			await toggle.click();
			await dock.waitFor();
			expect(await keptOnMetrics()).toBe("open");
			await dock.getByRole("button", { name: "AI 작업실 닫기" }).click();
			await dock.waitFor({ state: "detached" });
			expect(await keptOnMetrics()).toBe("closed");
			expect(hashOf(page)).toBe("#/metrics");
			// the column of the other views is as it was
			expect(await kept(page)).toBe("open");
			await page.getByTestId("nav-videos").click();
			await dock.waitFor();
			await page.goto(`${base}#/p/${projectId}`);
			await page.getByTestId("project-details").waitFor();
			await dock.waitFor();
			expect(await toggle.getAttribute("aria-expanded")).toBe("true");
			await page.keyboard.press("Control+Backslash");
			await dock.waitFor({ state: "detached" });
			expect(await toggle.getAttribute("aria-expanded")).toBe("false");
			expect(await kept(page)).toBe("open");

			// 6. a narrow window: the dock is a drawer that starts closed, keeps nothing and leaves the page its room
			for (const size of [
				{ width: 1024, height: 700 },
				{ width: 960, height: 600 },
				{ width: 390, height: 844 },
			]) {
				await page.setViewportSize(size);
				await page.goto(`${base}#/videos`);
				await page.reload();
				await page.getByTestId("projects-page").waitFor();
				expect(await dock.count()).toBe(0);
				expect(await toggle.getAttribute("aria-expanded")).toBe("false");
				const room = await page.locator(".mac-main").boundingBox();
				await toggle.click();
				const drawer = page.getByRole("dialog", { name: "AI 작업실" });
				await drawer.waitFor();
				expect(await toggle.getAttribute("aria-expanded")).toBe("true");
				expect(await page.locator(".mac-main").boundingBox()).toEqual(room);
				const edge = await drawer.getByTestId("ai-dock").boundingBox();
				expect((edge?.x ?? 0) + (edge?.width ?? 0)).toBe(size.width);
				expect(edge?.height).toBe(size.height);
				if (size.width === 390)
					expect(
						await drawer
							.getByRole("textbox", { name: "프롬프트" })
							.evaluate((el) => getComputedStyle(el).fontSize),
					).toBe("16px");
				// the stored choice of the column is the person's and the drawer does not touch it
				expect(await kept(page)).toBe("open");
				await page.keyboard.press("Escape");
				await drawer.waitFor({ state: "detached" });
				expect(await kept(page)).toBe("open");
				expect(
					await toggle.evaluate((el) => el === document.activeElement),
				).toBe(true);
				// the key closes the drawer too: a drawer is a modal dialog, but it is the dock's own, not "another" modal layer
				await toggle.click();
				await drawer.waitFor();
				await page.keyboard.press("Control+Backslash");
				await drawer.waitFor({ state: "detached" });
				expect(await kept(page)).toBe("open");
				// the drawer is for one visit: it is not open again after the person was in the editor
				await toggle.click();
				await drawer.waitFor();
				await page.goto(`${base}#/p/${projectId}`);
				await page.getByTestId("editor").waitFor();
				await page.goto(`${base}#/videos`);
				await page.getByTestId("nav-videos").waitFor();
				expect(await page.getByRole("dialog").count()).toBe(0);
				// but the address that names a project opens it, narrow or not
				await page.goto(`${base}#/assistant/${projectId}`);
				await page.reload();
				await drawer.waitFor();
				await videoSelectHolds(drawer, projectId);
				await page.keyboard.press("Escape");
				await drawer.waitFor({ state: "detached" });
			}

			// 7. back to a wide window: the column is there again as the person left it
			await page.setViewportSize({ width: 1280, height: 800 });
			await page.goto(`${base}#/videos`);
			await page.reload();
			await dock.waitFor();
			await until(async () => (await kept(page)) === "open", "the kept choice");
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	120_000,
);
