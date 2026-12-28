// proof: heavy browser
// The side panels' icon toggles (#2116): the start window's left sidebar and the right AI 작업실 column, in the start
// window and in the editor. Each opens and shuts by a slide (the column's width, the content's slide and fade, the
// glyph's cross-fade), is `inert` while shut, keeps the person's choice on this device, and does not move when less
// motion is asked for. The conversation itself is ai-dock.e2e.test.ts, the column's place in the start window
// ai-dock-layout.e2e.test.ts.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import chrome from "../../../packages/core/window-chrome.json" with {
	type: "json",
};
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

const SIDEBAR_KEY = "fishcut.start-sidebar";
const DOCK_KEY = "fishcut.ai-dock";
const EDITOR_DOCK_KEY = "fishcut.editor-ai-dock";
const kept = (page: Page, key: string) =>
	page.evaluate((k) => localStorage.getItem(k), key);

/** Runs `body` in a page of a fresh daemon with one project; everything is torn down after. */
async function withApp(
	viewport: { width: number; height: number },
	body: (app: {
		page: Page;
		browser: BrowserSession;
		base: string;
		projectId: string;
	}) => Promise<void>,
) {
	const root = mkdtempSync(join(tmpdir(), "fc-sidebar-toggle."));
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
			body: JSON.stringify({ create: true, name: "사이드바 시험 영상" }),
		})) as { project: { id: string } };
		browser = await openBrowser({ outDir: join(root, "screens"), viewport });
		await body({
			page: browser.page,
			browser,
			base: await daemon.launchUrl(),
			projectId: opened.project.id,
		});
		expect(browser.errors).toEqual([]);
	} finally {
		await browser?.close();
		await daemon?.stop();
		rmSync(root, { recursive: true, force: true });
	}
}

browserTest(
	"left sidebar: an icon toggle beside the window buttons slides it shut and open, inert while shut, kept, one key, the same on the 지표 page, a row on a phone, no slide under reduced motion",
	async () => {
		await withApp({ width: 1280, height: 800 }, async ({ page, base }) => {
			const sidebar = page.locator(".mac-sidebar");
			const toggle = page.getByTestId("sidebar-toggle");
			const card = page.locator(".mac-card");
			const cardX = async () => (await card.boundingBox())?.x ?? Number.NaN;
			const expanded = () => toggle.getAttribute("aria-expanded");

			// 1. open at first, with the toggle in the sidebar's head row
			await page.goto(`${base}#/videos`);
			await page.getByTestId("projects-page").waitFor();
			expect(await toggle.getAttribute("aria-label")).toBe("사이드바");
			expect(await expanded()).toBe("true");
			expect(await toggle.getAttribute("aria-controls")).toBe(
				await sidebar.getAttribute("id"),
			);
			expect(await toggle.getAttribute("title")).toContain("⌥⌘S");
			expect(await toggle.getAttribute("aria-keyshortcuts")).toContain("Alt+S");
			// two glyphs in one button: the outline for shut, the filled column for open, cross-faded
			expect(await toggle.locator("svg").count()).toBe(2);
			expect(await sidebar.getAttribute("inert")).toBeNull();
			expect(await cardX()).toBe(248);
			const spot = await toggle.boundingBox();
			expect(spot?.y).toBeLessThan(52);
			// its middle is the head's middle, the line the window buttons and the title are on (#2166)
			expect((spot?.y ?? 0) + (spot?.height ?? 0) / 2).toBe(
				chrome.head_height / 2,
			);
			expect((spot?.x ?? 0) + (spot?.width ?? 0)).toBeLessThanOrEqual(248);
			expect(await kept(page, SIDEBAR_KEY)).toBeNull();

			// 2. the button shuts it: the card slides over it, the sidebar is inert and hidden, the toggle stays where it was,
			// and the title makes room for it
			await toggle.click();
			await until(async () => (await cardX()) === 0, "the card at the edge");
			expect(await expanded()).toBe("false");
			expect(await sidebar.getAttribute("inert")).toBe("");
			await sidebar.waitFor({ state: "hidden" });
			expect(await kept(page, SIDEBAR_KEY)).toBe("closed");
			expect(await toggle.boundingBox()).toEqual(spot);
			const title = await page.getByRole("heading", { level: 1 }).boundingBox();
			expect(title?.x).toBeGreaterThanOrEqual(
				(spot?.x ?? 0) + (spot?.width ?? 0),
			);
			expect(
				await card.evaluate((el) => getComputedStyle(el).borderTopLeftRadius),
			).toBe("0px");
			// nothing in a shut sidebar takes the focus
			for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
			expect(
				await page.evaluate(() =>
					document.activeElement?.closest(".mac-sidebar"),
				),
			).toBeNull();

			// 3. the choice is kept: a reload starts shut, with no slide on the way in
			await page.reload();
			await page.getByTestId("projects-page").waitFor();
			expect(await expanded()).toBe("false");
			expect(await cardX()).toBe(0);
			expect(await sidebar.getAttribute("inert")).toBe("");

			// 4. the key opens it again, by the physical key; no other chord does
			await page.evaluate(() =>
				(document.activeElement as HTMLElement)?.blur(),
			);
			await page.keyboard.press("Shift+Alt+Meta+KeyS");
			await page.keyboard.press("Meta+KeyS");
			await page.keyboard.press("Alt+KeyS");
			await page.keyboard.press("Alt+Meta+KeyA");
			expect(await expanded()).toBe("false");
			await page.keyboard.press("Alt+Meta+KeyS");
			await until(async () => (await cardX()) === 248, "the card back at 248");
			expect(await expanded()).toBe("true");
			expect(await sidebar.getAttribute("inert")).toBeNull();
			expect(await kept(page, SIDEBAR_KEY)).toBe("open");
			// Alt+Ctrl+S off a Mac
			await page.keyboard.press("Alt+Control+KeyS");
			await until(async () => (await cardX()) === 0, "shut by the other chord");
			await page.keyboard.press("Alt+Control+KeyS");
			await until(
				async () => (await cardX()) === 248,
				"open by the other chord",
			);

			// 5. a sidebar that shuts takes the focus it held: it goes to the toggle, not to the page's top
			await page.getByTestId("nav-home").focus();
			await page.keyboard.press("Alt+Meta+KeyS");
			await until(
				() => toggle.evaluate((el) => el === document.activeElement),
				"the focus on the toggle",
			);
			await toggle.click();
			await until(async () => (await cardX()) === 248, "open again");

			// 6. the settings screen covers the whole window (#2110): the toggle is under it, not beside it, and its keys are
			// the screen's, so the sidebar's key does nothing there
			await page.keyboard.press("Control+Comma");
			await page.getByTestId("settings-view").waitFor();
			expect(await toggle.isVisible()).toBe(false);
			await page.keyboard.press("Alt+Meta+KeyS");
			await page.getByTestId("settings-back").click();
			await page.getByTestId("projects-page").waitFor();
			expect(await toggle.isVisible()).toBe(true);
			expect(await expanded()).toBe("true");
			expect(await cardX()).toBe(248);

			// 7. the 지표 page has the same sidebar and the same choice
			await toggle.click();
			await until(async () => (await cardX()) === 0, "shut before 지표");
			await page.getByTestId("sidebar-toggle").waitFor();
			await page.evaluate(() => {
				location.hash = "#/metrics";
			});
			await page.getByTestId("metrics-page").waitFor();
			expect(await expanded()).toBe("false");
			expect(await cardX()).toBe(0);
			await toggle.click();
			await until(async () => (await cardX()) === 248, "open on 지표");
			expect(await page.getByTestId("nav-references").isVisible()).toBe(true);
			expect(await kept(page, SIDEBAR_KEY)).toBe("open");
			await toggle.click();
			await until(async () => (await cardX()) === 0, "shut on 지표");

			// 8. a phone's width has no column to shut: the views are a row on top, whatever was kept
			await page.setViewportSize({ width: 700, height: 800 });
			await page.goto(`${base}#/videos`);
			await page.getByTestId("projects-page").waitFor();
			expect(await kept(page, SIDEBAR_KEY)).toBe("closed");
			expect(await toggle.count()).toBe(0);
			expect(await sidebar.getAttribute("inert")).toBeNull();
			expect(await sidebar.isVisible()).toBe(true);
			await page.keyboard.press("Alt+Meta+KeyS");
			expect(await sidebar.isVisible()).toBe(true);
			expect(await kept(page, SIDEBAR_KEY)).toBe("closed");
			await page.setViewportSize({ width: 1280, height: 800 });
			await page.getByTestId("sidebar-toggle").waitFor();
			expect(await expanded()).toBe("false");
			// the row on top counts as open, so widening slides the card shut: step 9 clicks after that slide, not in it
			await until(async () => (await cardX()) === 0, "shut as a column again");

			// 9. the motion: the slide takes time, and none under either reduced-motion switch (the system's, the page's own)
			const slide = () =>
				page.evaluate(async () => {
					(
						document.querySelector(
							'[data-testid="sidebar-toggle"]',
						) as HTMLElement
					).click();
					// React flushes a click's update in the microtask after it; the edge is read in that same turn: a slide has
					// not reached its end yet, a cut is already there
					await Promise.resolve();
					return document.querySelector(".mac-card")?.getBoundingClientRect()
						.left;
				});
			expect(
				await card.evaluate((el) => getComputedStyle(el).transitionDuration),
			).toBe("0.1s, 0.1s");
			expect(await slide()).toBeLessThan(248); // opening: on its way, not there
			await until(async () => (await cardX()) === 248, "slid open");
			expect(await slide()).toBeGreaterThan(0); // shutting: on its way, not there
			await until(async () => (await cardX()) === 0, "slid shut");
			await page.emulateMedia({ reducedMotion: "reduce" });
			expect(
				await card.evaluate((el) => getComputedStyle(el).transitionDuration),
			).toBe("0s, 0s");
			expect(await slide()).toBe(248); // a cut: the edge is already there
			await page.emulateMedia({ reducedMotion: "no-preference" });
			await page.evaluate(() => {
				document.documentElement.dataset.motion = "reduced";
			});
			expect(
				await card.evaluate((el) => getComputedStyle(el).transitionDuration),
			).toBe("0s, 0s");
			expect(await slide()).toBe(0);
			await page.evaluate(() => {
				delete document.documentElement.dataset.motion;
			});
		});
	},
	120_000,
);

browserTest(
	"right column: the AI 작업실 toggle at the toolbar's right end slides the column, in the start window and in the editor; it leaves after its slide, is inert meanwhile, takes the focus back, and a drag on its edge is not slowed",
	async () => {
		await withApp(
			{ width: 1280, height: 800 },
			async ({ page, base, projectId }) => {
				const dock = page.getByTestId("ai-dock");
				const toggle = page.getByTestId("ai-dock-toggle");
				/** The column round the dock (dock > clip > column): how it is drawn, or null when it is not in the page. */
				const columnState = () =>
					page.evaluate(() => {
						const column =
							document.getElementById("ai-dock")?.parentElement?.parentElement;
						return column
							? {
									open: column.dataset.open,
									moving: column.dataset.moving,
									inert: column.inert,
								}
							: null;
					});
				/** What the column is like right after clicks on the toggle, in the turn they were handled in. */
				const clickState = (times = 1) =>
					page.evaluate(async (times) => {
						const button = document.querySelector(
							'[data-testid="ai-dock-toggle"]',
						) as HTMLElement;
						for (let i = 0; i < times; i++) {
							button.click();
							// React flushes a click's update in the microtask after it
							await Promise.resolve();
						}
						const column =
							document.getElementById("ai-dock")?.parentElement?.parentElement;
						return {
							column: !!column,
							open: column?.dataset.open,
							moving: column?.dataset.moving,
							inert: column?.inert,
							expanded: button.getAttribute("aria-expanded"),
						};
					}, times);

				// 1. the start window: open at first, and the toggle is the last tool of the toolbar
				await page.goto(`${base}#/videos`);
				await dock.waitFor();
				expect(await toggle.getAttribute("aria-label")).toBe("AI 작업실");
				expect(await toggle.getAttribute("aria-expanded")).toBe("true");
				expect(await toggle.getAttribute("aria-controls")).toBe("ai-dock");
				expect(await toggle.getAttribute("title")).toContain("⌘\\");
				expect(await toggle.getAttribute("data-side")).toBe("right");
				expect(await toggle.locator("svg").count()).toBe(2);
				const gear = await page.getByTestId("app-settings").boundingBox();
				const spot = await toggle.boundingBox();
				expect(spot?.x).toBeGreaterThan(gear?.x ?? Number.POSITIVE_INFINITY);
				expect(
					await toggle.evaluate(
						(el) => el.parentElement?.lastElementChild === el,
					),
				).toBe(true);
				expect((await columnState())?.moving).toBe("false");

				// 2. shutting slides: for the length of the slide the column is still in the page, hidden to the keyboard
				expect(await clickState()).toEqual({
					column: true,
					open: "false",
					moving: "true",
					inert: true,
					expanded: "false",
				});
				await dock.waitFor({ state: "detached" });
				expect(await kept(page, DOCK_KEY)).toBe("closed");
				// the page has the width back, and a closed dock reads nothing
				const main = await page.locator(".mac-main").boundingBox();
				expect(main?.width).toBeGreaterThan(1280 - 248 - 1);

				// 3. opening slides in: the person's cursor is in the prompt, the column settles at its width
				await toggle.click();
				await dock.waitFor();
				await until(
					async () => (await columnState())?.moving === "false",
					"the slide to end",
				);
				const width = (await dock.boundingBox())?.width ?? 0;
				expect(width).toBeGreaterThanOrEqual(320);
				expect(width).toBeLessThanOrEqual(400);
				expect(
					await page
						.getByRole("textbox", { name: "프롬프트" })
						.evaluate((el) => el === document.activeElement),
				).toBe(true);

				// 4. a person who changes their mind before the slide ends gets the column back, and the choice they ended on
				expect(await clickState(2)).toMatchObject({
					column: true,
					open: "true",
					expanded: "true",
				});
				await page.waitForTimeout(300);
				expect(await dock.count()).toBe(1);
				expect(await kept(page, DOCK_KEY)).toBe("open");
				expect((await columnState())?.open).toBe("true");

				// 5. the key shuts it with the cursor in the prompt: the focus goes to the toggle, not to the page's top
				await page.getByRole("textbox", { name: "프롬프트" }).focus();
				await page.keyboard.press("Control+Backslash");
				await until(
					() => toggle.evaluate((el) => el === document.activeElement),
					"the focus on the toggle",
				);
				await dock.waitFor({ state: "detached" });
				await page.keyboard.press("Control+Backslash");
				await dock.waitFor();

				// 6. no slide under reduced motion: the column is gone with the click
				await page.emulateMedia({ reducedMotion: "reduce" });
				await toggle.click();
				await dock.waitFor({ state: "detached", timeout: 100 });
				await toggle.click();
				await dock.waitFor();
				await page.emulateMedia({ reducedMotion: "no-preference" });
				await page.evaluate(() => {
					document.documentElement.dataset.motion = "reduced";
				});
				await toggle.click();
				await dock.waitFor({ state: "detached", timeout: 100 });
				await toggle.click();
				await dock.waitFor();
				await page.evaluate(() => {
					delete document.documentElement.dataset.motion;
				});

				// 7. the editor: the same toggle, named, in the toolbar; the column at the window's right edge slides as well
				await page.goto(`${base}#/p/${projectId}`);
				await page.getByTestId("project-details").waitFor();
				await dock.waitFor();
				const column = page.locator(".editor-ai-column");
				const columnWidth = async () =>
					(await column.boundingBox())?.width ?? 0;
				expect(await toggle.getAttribute("aria-expanded")).toBe("true");
				expect(await toggle.locator("svg").count()).toBe(2);
				expect(await toggle.innerText()).toBe("AI 작업실");
				await until(
					async () => (await column.getAttribute("data-moving")) === "false",
					"no slide under way",
				);
				const full = await columnWidth();
				expect(full).toBeGreaterThanOrEqual(300);
				const panels = (await page.locator(".editor-panels").boundingBox())
					?.width;
				expect(await clickState()).toMatchObject({
					column: true,
					open: "false",
					moving: "true",
					inert: true,
				});
				await dock.waitFor({ state: "detached" });
				expect(await column.count()).toBe(0);
				expect(
					(await page.locator(".editor-panels").boundingBox())?.width,
				).toBeGreaterThan((panels ?? 0) + full - 2);
				expect(await kept(page, EDITOR_DOCK_KEY)).toBe("closed");
				expect(await kept(page, DOCK_KEY)).toBe("open");
				await toggle.click();
				await dock.waitFor();
				await until(
					async () => (await column.getAttribute("data-moving")) === "false",
					"the editor's slide to end",
				);
				expect(await columnWidth()).toBe(full);
				// a drag on the column's edge is not a slide: its width follows the key at once
				const resizer = page.getByTestId("editor-ai-resizer");
				await resizer.focus();
				await page.keyboard.press("ArrowLeft");
				const next = await page.evaluate(
					() =>
						new Promise<number>((done) =>
							requestAnimationFrame(() =>
								done(
									document
										.querySelector(".editor-ai-column")
										?.getBoundingClientRect().width ?? 0,
								),
							),
						),
				);
				expect(next).toBe(full + 24);
			},
		);
	},
	120_000,
);
