// Launch the actual app main/preload and interact with real BrowserWindows. The
// socket, projects, Electron profile and test daemon belong only to this test.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright";
import { expect as playwrightExpect } from "playwright/test";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	electron,
	electronTest,
} from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../../web/build.ts";

const repo = resolve(import.meta.dir, "../../..");

async function nativeId(app: ElectronApplication, page: Page) {
	const win = await app.browserWindow(page);
	return win.evaluate((w) => w.id);
}

// The File menu's 창 닫기 (Cmd+W), clicked the way the menu calls it: with the focused window (#2105, #2110). A test window
// need not hold the OS focus, so the window is handed over instead of read from BrowserWindow.getFocusedWindow.
type MenuEntry = {
	label: string;
	submenu?: { items: MenuEntry[] };
	click(event: object, win: unknown, contents: unknown): void;
};
async function pressCloseWindow(app: ElectronApplication, page: Page) {
	const id = await nativeId(app, page);
	await app.evaluate(({ Menu, BrowserWindow }, windowId) => {
		const win = BrowserWindow.fromId(windowId);
		const menu = Menu.getApplicationMenu() as { items: MenuEntry[] } | null;
		const item = menu?.items
			.flatMap((entry) => entry.submenu?.items ?? [])
			.find((entry) => entry.label === "창 닫기");
		if (!item || !win) throw new Error("the 창 닫기 menu item is missing");
		item.click({}, win, win.webContents);
	}, id);
}

// A background test app on macOS need not own the user's foreground focus.
// Hide the real target and count actual native focus() calls forwarded to
// Electron, so merely finding the old renderer cannot satisfy the test.
async function expectNativeFocus(
	app: ElectronApplication,
	target: Page,
	trigger: () => Promise<void>,
) {
	const win = await app.browserWindow(target);
	await win.evaluate((w) => {
		w.hide();
		const focus = w.focus.bind(w);
		Reflect.set(w, "testWindowFocusCalls", 0);
		w.focus = () => {
			Reflect.set(
				w,
				"testWindowFocusCalls",
				Reflect.get(w, "testWindowFocusCalls") + 1,
			);
			focus();
		};
	});
	await trigger();
	await playwrightExpect
		.poll(() =>
			win.evaluate(
				(w) => w.isVisible() && Reflect.get(w, "testWindowFocusCalls") > 0,
			),
		)
		.toBe(true);
}

async function openNewEditor(
	app: ElectronApplication,
	dashboard: Page,
	id: string,
	name: string,
) {
	const card = dashboard.locator(`button[data-project-id="${id}"]`);
	const [editor] = await Promise.all([
		app.waitForEvent("window", { timeout: 10000 }).catch(async () => {
			const routes = app.windows().map((w) => new URL(w.url()).hash || "/");
			throw new Error(
				`Expected a separate editor window for ${name}; native windows: ${routes.join(", ")}`,
			);
		}),
		card.click(),
	]);
	await editor
		.locator(`[data-testid=editor][data-project-id="${id}"]`)
		.waitFor();
	const win = await app.browserWindow(editor);
	await playwrightExpect
		.poll(() => win.evaluate((w) => w.getTitle()))
		.toContain(name);
	return editor;
}

electronTest(
	"the dashboard stays open with its search and AI draft while projects use independent native editor windows",
	async () => {
		if (!electron.ok) throw new Error(electron.reason);
		const tmp = mkdtempSync("/tmp/fc-editor-win.");
		const projects = join(tmp, "projects");
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
				FISHCUT_PROJECTS_DIR: projects,
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
			},
		});
		let app: ElectronApplication | undefined;
		try {
			const fixtures = await Promise.all(
				["Amber", "Blue"].map(async (label) => {
					const name = `Window fixture ${label}`;
					const result = (await daemon.socketJson("/api/projects/open", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ create: true, name }),
					})) as { project: { id: string; name: string; path: string } };
					return result.project;
				}),
			);
			const [amber, blue] = fixtures;
			if (!amber || !blue) throw new Error("window fixtures missing");
			// a length, so that an editor has seconds to open at (#2865)
			await daemon.socketJson(`/api/projects/${amber.id}/apply`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					commands: [
						{ type: "track.add", params: { id: "t", type: "visual" } },
						{
							type: "segment.add",
							params: {
								track_id: "t",
								asset: { id: "a", kind: "text", props: { text: "sample" } },
								at_us: 0,
								duration_us: 20_000_000,
							},
						},
					],
					label: "window fixture content",
				}),
			});
			app = await _electron.launch({
				executablePath: electron.path,
				args: [
					`--user-data-dir=${join(tmp, "electron")}`,
					join(repo, "apps/desktop/main.cjs"),
				],
				cwd: repo,
				env: {
					...process.env,
					FISHCUT_SOCKET: daemon.socket,
					FISHCUT_DATA_DIR: join(dirname(daemon.socket), "data"),
					FISHCUT_PUBLIC_URL: "",
				},
				timeout: 30000,
			});
			const desktop = app;
			desktop.context().setDefaultTimeout(10000);
			const dashboard = await desktop.firstWindow();
			await dashboard.getByTestId("projects-page").waitFor();
			const search = dashboard.getByRole("searchbox", { name: "영상 검색" });
			// the home's start prompt, then the AI dock beside 모든 영상: one draft (#2091)
			const draft = dashboard.getByRole("textbox", { name: "프롬프트" });
			await draft.fill("Unsent dashboard note");
			// 모든 영상's filter is in its toolbar (the sidebar has none): go there, then filter
			await dashboard.getByTestId("nav-videos").click();
			await dashboard.waitForURL((url) => url.hash === "#/videos");
			await search.fill("Window fixture");
			const dashboardId = await nativeId(desktop, dashboard);
			const dashboardUrl = dashboard.url();
			const dashboardIntact = async () => {
				expect(dashboard.url()).toBe(dashboardUrl);
				expect(await search.inputValue()).toBe("Window fixture");
				expect(await draft.inputValue()).toBe("Unsent dashboard note");
			};

			const first = await openNewEditor(
				desktop,
				dashboard,
				amber.id,
				amber.name,
			);
			const firstId = await nativeId(desktop, first);
			expect(firstId).not.toBe(dashboardId);
			await dashboardIntact();
			await expectNativeFocus(desktop, first, () =>
				dashboard.locator(`button[data-project-id="${amber.id}"]`).click(),
			);
			expect(desktop.windows()).toHaveLength(2);

			const second = await openNewEditor(
				desktop,
				dashboard,
				blue.id,
				blue.name,
			);
			const secondId = await nativeId(desktop, second);
			expect(secondId).not.toBe(firstId);
			expect(desktop.windows()).toHaveLength(3);
			console.log(
				`DESKTOP_EDITORS dashboard=${dashboardId} first=${firstId} second=${secondId} count=3`,
			);
			await dashboardIntact();
			await second.getByTestId("app-settings").click();
			await second.getByTestId("settings-view").waitFor();
			expect(await first.getByTestId("settings-view").count()).toBe(0);
			expect(await dashboard.getByTestId("settings-view").count()).toBe(0);
			if (process.platform === "darwin") {
				// the page draws the title bar (#634): the window buttons sit at x 20..80, so 돌아가기 starts to their right,
				// and the screen's header is a drag region with the button itself clickable
				// (a string: this test's tsconfig has no DOM types)
				const chrome = (await second.evaluate(`(() => {
					const region = (el) => (el ? getComputedStyle(el).getPropertyValue("-webkit-app-region") : "");
					const bar = document.querySelector(".settings-topbar");
					const back = document.querySelector('[data-testid="settings-back"]');
					return {
						desktop: document.documentElement.dataset.desktop,
						backLeft: back?.getBoundingClientRect().left ?? 0,
						barTop: bar?.getBoundingClientRect().top ?? -1,
						barHeight: bar?.getBoundingClientRect().height ?? 0,
						barRegion: region(bar),
						backRegion: region(back),
					};
				})()`)) as {
					desktop: string;
					backLeft: number;
					barTop: number;
					barHeight: number;
					barRegion: string;
					backRegion: string;
				};
				expect(chrome).toMatchObject({
					desktop: "mac",
					barTop: 0,
					barHeight: 52,
					barRegion: "drag",
					backRegion: "no-drag",
				});
				expect(chrome.backLeft).toBeGreaterThanOrEqual(92);
				// A modal open on the screen takes Cmd+W first, as it takes Esc, and the screen under it stays (#2110).
				// Put two on the screen (a string: no DOM types): the first ignores Escape and must
				// be left alone, the second closes on Escape like the shared Dialog and must be the only thing Cmd+W closes.
				const modal = (id: string, closes: boolean) =>
					second.evaluate(`(() => {
						const dialog = document.createElement("dialog");
						dialog.setAttribute("aria-modal", "true");
						dialog.dataset.testid = ${JSON.stringify(id)};
						dialog.addEventListener("keydown", (event) => {
							if (event.key !== "Escape") return;
							window.__escapes = (window.__escapes ?? 0) + 1;
							if (${closes}) { event.preventDefault(); dialog.close(); dialog.remove(); }
						});
						document.querySelector('[data-testid="settings-view"]').append(dialog);
						dialog.showModal();
						window.__escapes = 0;
					})()`);
				const screenAfterCloseKey = async (escapes: number) => {
					await pressCloseWindow(desktop, second);
					await second.waitForFunction(`window.__escapes === ${escapes}`);
					return second.getByTestId("settings-view").count();
				};
				await modal("test-modal-ignores-escape", false);
				expect(await screenAfterCloseKey(1)).toBe(1);
				expect(
					await second.getByTestId("test-modal-ignores-escape").count(),
				).toBe(1);
				await second.evaluate(
					`document.querySelector('[data-testid="test-modal-ignores-escape"]').remove()`,
				);
				await modal("test-modal-closes-on-escape", true);
				expect(await screenAfterCloseKey(1)).toBe(1);
				expect(
					await second.getByTestId("test-modal-closes-on-escape").count(),
				).toBe(0);
				// the menu of a row is such a layer too (#2589)
				await second.getByTestId("settings-section-keys").click();
				await second.getByTestId("api-keys-add").click();
				await second.getByRole("menu").waitFor();
				await pressCloseWindow(desktop, second);
				await second.getByRole("menu").waitFor({ state: "detached" });
				expect(await second.getByTestId("settings-view").count()).toBe(1);
				expect(desktop.windows()).toHaveLength(3);
				// Cmd+W with the settings screen open closes the screen, never the window or the app (#2110)
				await pressCloseWindow(desktop, second);
				await second
					.getByTestId("settings-view")
					.waitFor({ state: "detached" });
				expect(second.isClosed()).toBe(false);
				expect(desktop.windows()).toHaveLength(3);
				await second.getByTestId("app-settings").click();
				await second.getByTestId("settings-view").waitFor();
			}
			await second.getByTestId("settings-back").click();
			// an editor window opens no other video and carries no project menu or logo (#2166): the dashboard is its
			// own window, and the card there is the way to the next video
			for (const gone of ["project-menu", "back-to-projects"])
				expect(await second.getByTestId(gone).count()).toBe(0);
			expect(await second.locator(".editor-logo, .fishcut-logo").count()).toBe(
				0,
			);
			await dashboardIntact();
			console.log(
				"DESKTOP_EDITORS editor settings remained isolated and the editor head has no way to another video",
			);

			if (process.platform === "darwin") {
				// control: with the settings screen closed the same menu item still closes the editor's window (#2105)
				const closed = first.waitForEvent("close");
				await pressCloseWindow(desktop, first);
				await closed;
			} else await first.close();
			expect(dashboard.isClosed()).toBe(false);
			const reopened = await openNewEditor(
				desktop,
				dashboard,
				amber.id,
				amber.name,
			);
			expect(await nativeId(desktop, reopened)).not.toBe(firstId);
			await dashboardIntact();
			// A daemon close does not destroy the already open editor window.
			// After re-opening the saved folder the editor must use its new event
			// stream. A subsequent rename proves it receives fresh document data.
			await dashboard.locator(`[data-menu-for="${amber.id}"]`).click();
			await dashboard.getByRole("menuitem", { name: "목록에서 빼기" }).click();
			await reopened
				.getByText("데몬에서 프로젝트가 닫혔습니다.", { exact: false })
				.waitFor();
			await daemon.socketJson("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ path: amber.path }),
			});
			// The start window receives projects_changed without a refresh button (#2186).
			await dashboard
				.locator(`button[data-project-id="${amber.id}"]`)
				.waitFor();
			await expectNativeFocus(desktop, reopened, () =>
				dashboard.locator(`button[data-project-id="${amber.id}"]`).click(),
			);
			await reopened
				.getByText("데몬에서 프로젝트가 닫혔습니다.", { exact: false })
				.waitFor({ state: "detached" });
			const renamed = `${amber.name} Reopened`;
			await daemon.socketJson(`/api/projects/${amber.id}/apply`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					commands: [{ type: "document.set_name", params: { name: renamed } }],
					label: "window fixture rename",
				}),
			});
			await reopened
				.getByRole("heading", { name: renamed, exact: true })
				.waitFor();
			await dashboardIntact();

			// #2865: the real preload, main and window registry carry the second to an open window and to a new one
			// (a string: this test's tsconfig has no DOM types)
			const openAt = (seconds?: number) =>
				dashboard.evaluate(
					`window.fishcutDesktop.openEditor(${JSON.stringify(amber.id)}${seconds === undefined ? "" : `, ${seconds}`})`,
				);
			const playhead = (editor: Page) => () =>
				editor.getByTestId("timecode").getAttribute("data-time-us");
			await openAt(3);
			await playwrightExpect.poll(playhead(reopened)).toBe("3000000");
			await openAt();
			expect(await playhead(reopened)()).toBe("3000000");
			const closedForTime = reopened.waitForEvent("close");
			await reopened.close();
			await closedForTime;
			const [timed] = await Promise.all([
				desktop.waitForEvent("window"),
				openAt(5),
			]);
			await playwrightExpect.poll(playhead(timed)).toBe("5000000");
			await playwrightExpect
				.poll(() => new URL(timed.url()).hash)
				.toBe(`#/p/${amber.id}`);
			expect(desktop.windows()).toHaveLength(3);
			console.log(
				"DESKTOP_EDITORS a second reached an open editor window and a new one",
			);
			const saved = (await daemon.socketJson("/api/projects")) as {
				projects: { id: string }[];
			};
			expect(saved.projects.map((p) => p.id).sort()).toEqual(
				fixtures.map((p) => p.id).sort(),
			);
		} finally {
			await app?.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90000,
);
