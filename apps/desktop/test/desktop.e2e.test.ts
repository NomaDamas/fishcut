// The real desktop app (apps/desktop/main.cjs) under the H2 Electron smoke: it asks the CLI for the launch URL
// of a running daemon, opens the start window's 홈 with its start prompt (#2091; no AI dock column or toggle there),
// keeps the AI dock beside 모든 영상 (#1956), and keeps native settings and the folder button reachable.
// Skips (with a warning) when Electron is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startFakeKeyCheckServer } from "../../../packages/core/providers/test/fake-key-check-server.ts";
import windowChrome from "../../../packages/core/window-chrome.json" with {
	type: "json",
};
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { electronSmoke } from "../../../scripts/proof/e2e/electron-smoke.ts";
import { electronTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../../web/build.ts";
import desktopPackage from "../package.json" with { type: "json" };

// Bounds for waits on app state (the window loaded, the page holds what the script waits for) under load. Each wait
// returns as soon as its state holds; the smoke bound sits inside the test's own timeout, which also covers the web build.
const SMOKE_BOUND_MS = 90_000;
const PAGE_WAIT_TRIES = 120; // x 100 ms
setDefaultTimeout(150_000);

const ENTRY = join(import.meta.dir, "../main.cjs");
const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

const APP_MENU_PROBE = "fishcut desktop smoke request settings";
// F6 and Shift+F6 walk the editor's regions (#1739, apps/web). The page asks main to send both as real input events and
// to list the application menu's accelerators: the menu must not take them and the page must see them.
const F6_PROBE = "fishcut desktop smoke send F6";

function hiddenEntry(tmp: string): string {
	const entry = join(tmp, "desktop.cjs");
	writeFileSync(
		entry,
		`const { app, Menu, ipcMain, nativeTheme } = require("electron");
		void app.whenReady().then(() => app.dock?.hide());
		if (app.dock) {
			const setIcon = app.dock.setIcon.bind(app.dock);
			app.dock.setIcon = (image) => {
				require("node:fs").appendFileSync(${JSON.stringify(join(tmp, "dock-icons.jsonl"))}, JSON.stringify(image) + "\\n");
				return setIcon(image);
			};
		}
		app.on("browser-window-created", (_event, win) => {
			win.show = () => {};
			// main registers its handler before creating any windows. Capture the resulting state in the same IPC turn.
			ipcMain.on("fishcut:theme", (event, requested) => {
				if (event.sender !== win.webContents) return;
				const receipt = { requested, applied: nativeTheme.themeSource };
				void win.webContents.executeJavaScript(
					"(window.__observedNativeThemes ??= []).push(" + JSON.stringify(receipt) + ")",
				);
			});
			win.webContents.on("console-message", (event) => {
				if (event.message === ${JSON.stringify(F6_PROBE)}) {
					const accelerators = [];
					const walk = (items) => {
						for (const item of items) {
							if (item.accelerator) accelerators.push(String(item.accelerator));
							if (item.submenu) walk(item.submenu.items);
						}
					};
					walk(Menu.getApplicationMenu()?.items ?? []);
					void win.webContents.executeJavaScript(
						"window.__menuAccelerators = " + JSON.stringify(accelerators),
					);
					for (const modifiers of [[], ["shift"]]) {
						win.webContents.sendInputEvent({ type: "keyDown", keyCode: "F6", modifiers });
						win.webContents.sendInputEvent({ type: "keyUp", keyCode: "F6", modifiers });
					}
					return;
				}
				if (event.message !== ${JSON.stringify(APP_MENU_PROBE)}) return;
				const item = Menu.getApplicationMenu()?.items
					.flatMap((parent) => parent.submenu?.items ?? [])
					.find((child) => child.label === "설정…");
				if (!item) throw new Error("native settings menu item not found");
				item.click();
			});
		});
		require(${JSON.stringify(ENTRY)});`,
	);
	return entry;
}

const WAIT_IN_PAGE = `
	const wait = async (fn, what) => {
		for (let i = 0; i < ${PAGE_WAIT_TRIES}; i++) {
			const value = fn();
			if (value) return value;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		throw new Error("timeout: " + what);
	};
`;

describe("desktop app", () => {
	electronTest(
		"opens the start home with the AI dock, its toggle and key, settings and the native folder entry",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutdesk."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: web },
			});
			const nativeMenu = process.platform === "darwin";
			try {
				const result = await electronSmoke({
					entry: hiddenEntry(tmp),
					outDir: process.env.FISHCUT_E2E_OUT ?? join(tmp, "out"),
					expectSelector: '[data-testid="ai-hero"] textarea',
					timeoutMs: SMOKE_BOUND_MS,
					script: `
					${WAIT_IN_PAGE}
					const HERO = '[data-testid="ai-hero"] textarea';
					const DOCK = '[data-testid="ai-dock"] textarea';
					const prompt = document.querySelector(HERO);
					const homeHash = location.hash || "#/";
					const promptVisible = Boolean(prompt.getClientRects().length);
					// the home starts a video from its prompt: no AI dock column and no toggle beside it (#2091)
					const homeWithoutDock = !document.querySelector('[data-testid="ai-dock"]')
						&& !document.querySelector('[data-testid="ai-dock-toggle"]');
					location.hash = "#/videos";
					const toggle = await wait(
						() => document.querySelector('[data-testid="ai-dock-toggle"]'),
						"AI dock button",
					);
					const dockAt = (open) => toggle.getAttribute("aria-expanded") === String(open)
						&& Boolean(document.querySelector('[data-testid="ai-dock"]')) === open;
					await wait(() => dockAt(true), "the dock is open at the start");
					if (!toggle.getClientRects().length) throw new Error("AI dock button is hidden");
					toggle.click();
					await wait(() => dockAt(false), "click closes the dock");
					toggle.click();
					await wait(() => dockAt(true), "click opens the dock");
					await wait(() => document.querySelector(DOCK), "the prompt again");
					const focusOnPrompt = document.activeElement === document.querySelector(DOCK);
					document.querySelector(DOCK).dispatchEvent(new KeyboardEvent("keydown", {
						code: "Backslash", ctrlKey: true, bubbles: true, cancelable: true,
					}));
					await wait(() => dockAt(false), "keyboard shortcut closes the dock");
					const focusReturned = document.activeElement === toggle;
					toggle.click();
					await wait(() => dockAt(true), "click opens the dock again");
					const videosHash = location.hash;
					const dockPrompt = document.querySelector(DOCK);

					// the sidebar's toggle (#2116, #2166): where the page's content starts after the window buttons on a Mac
					// (packages/core/window-chrome.json: the buttons end at x ${windowChrome.lights.x + windowChrome.lights.width}, the lead is
					// ${windowChrome.lead}), its middle on the head's middle, and in the same spot with the sidebar shut, where the title
					// starts after it
					const sidebarToggle = await wait(
						() => document.querySelector('[data-testid="sidebar-toggle"]'),
						"sidebar button",
					);
					const onMac = document.documentElement.dataset.desktop === "mac";
					const spot = sidebarToggle.getBoundingClientRect();
					sidebarToggle.click();
					await wait(
						() => sidebarToggle.getAttribute("aria-expanded") === "false"
							&& document.querySelector(".mac-card").getBoundingClientRect().left === 0,
						"the sidebar shuts",
					);
					const shut = sidebarToggle.getBoundingClientRect();
					const sidebar = {
						onMac,
						clearsWindowButtons: !onMac || spot.left === ${windowChrome.lead},
						centered: Math.abs(spot.top + spot.height / 2 - ${windowChrome.head_height / 2}) < 0.5,
						sameSpot: shut.left === spot.left && shut.top === spot.top,
						titleAfter: document.querySelector(".mac-title").getBoundingClientRect().left >= shut.right,
						inertWhenShut: document.querySelector(".mac-sidebar").inert,
					};
					sidebarToggle.click();
					await wait(
						() => sidebarToggle.getAttribute("aria-expanded") === "true"
							&& document.querySelector(".mac-card").getBoundingClientRect().left > 0,
						"the sidebar opens",
					);

					window.__f6 = [];
					addEventListener("keydown", (e) => {
						if (e.key === "F6" && !e.metaKey && !e.ctrlKey && !e.altKey)
							window.__f6.push(e.shiftKey ? "shift" : "plain");
					});
					console.info(${JSON.stringify(F6_PROBE)});
					await wait(
						() => window.__menuAccelerators && window.__f6.length >= 2,
						"F6 and Shift+F6 reach the page",
					);
					const f6 = {
						menuTakesIt: window.__menuAccelerators.some((a) => /(^|\\+)F6$/i.test(a)),
						menuItems: window.__menuAccelerators.length > 0,
						pageSaw: window.__f6,
					};

					const bridge = window.fishcutDesktop;
					const preload = typeof bridge?.pickFolder === "function"
						&& typeof bridge?.onOpenSettings === "function"
						&& typeof bridge?.setSettingsOpen === "function"
						&& typeof bridge?.onCloseSettings === "function";
					if (${nativeMenu}) console.info(${JSON.stringify(APP_MENU_PROBE)});
					else document.querySelector('[data-testid="app-settings"]').click();
					const settings = await wait(
						() => document.querySelector('[data-testid="settings-view"]'),
						"settings screen",
					);
					const back = document.querySelector('[data-testid="settings-back"]');
					if (
						document.activeElement !== back ||
						document.querySelector("dialog:modal") ||
						document.querySelector('[role="tab"]')
					)
						throw new Error("macOS Settings must be a screen with no tabs, focused on 돌아가기");
					// 4150c538f: selecting a preference updates both the renderer store and the native app.
					const select = await wait(() => settings.querySelector('[data-testid="theme-select"]'), "appearance select");
					async function chooseTheme(mode) {
						if (select.value !== mode) {
							const before = window.__observedNativeThemes?.length ?? 0;
							select.value = mode;
							select.dispatchEvent(new Event("change", { bubbles: true }));
							await wait(() => window.__observedNativeThemes?.slice(before).some(
								r => r.requested === mode && r.applied === mode
							), "native receipt for " + mode);
						}
						await wait(() => select.value === mode &&
							window.__observedNativeThemes?.at(-1)?.applied === mode, "active appearance " + mode);
					}
					for (const from of ["light", "dark", "system"]) {
						for (const to of ["light", "dark", "system"]) {
							await chooseTheme(from);
							await chooseTheme(to);
						}
					}
					document.querySelector('[data-testid="settings-back"]').click();
					await wait(
						() => !document.querySelector('[data-testid="settings-view"]'),
						"settings close",
					);
					const settingsKeptPage = document.querySelector(DOCK) === dockPrompt
						&& location.hash === videosHash;
					location.hash = homeHash;

					// the first screen is the library home: its folder entry is the desktop's native picker
					const nativeFolderEntry = Boolean(await wait(
						() => document.querySelector('[data-testid="open-existing"][data-picker="native"]'),
						"home native folder entry",
					));
					return { homeHash, promptVisible, homeWithoutDock, focusOnPrompt, focusReturned, sidebar, preload, settingsKeptPage, nativeFolderEntry, f6 };
				`,
					env: {
						FISHCUT_SOCKET: daemon.socket,
						FISHCUT_DATA_DIR: join(dirname(daemon.socket), "data"),
					},
				});
				console.log(result.detail);
				expect(
					result.ok,
					`${result.detail}\n${result.stderr.slice(-2000)}`,
				).toBe(true);
				expect(result.ready?.url).toStartWith(`${daemon.url}/`);
				expect(result.ready?.pageTitle).toBe("fishcut");
				expect(result.ready?.selector).toBe(true);
				expect(result.ready?.visible).toBe(false);
				if (process.platform === "darwin") {
					const record = join(tmp, "dock-icons.jsonl");
					const icons = existsSync(record)
						? readFileSync(record, "utf8")
								.trim()
								.split("\n")
								.map((line) => JSON.parse(line))
						: [];
					expect(icons).toEqual([
						join(dirname(ENTRY), desktopPackage.build.mac.icon),
					]);
				}
				expect(result.ready?.screenshotBytes ?? 0).toBeGreaterThan(1000);
				expect(
					(result.ready?.script as { error?: string } | undefined)?.error,
				).toBeUndefined();
				expect(result.ready?.script).toEqual({
					homeHash: "#/",
					promptVisible: true,
					homeWithoutDock: true,
					focusOnPrompt: true,
					focusReturned: true,
					sidebar: {
						onMac: process.platform === "darwin",
						clearsWindowButtons: true,
						centered: true,
						sameSpot: true,
						titleAfter: true,
						inertWhenShut: true,
					},
					preload: true,
					settingsKeptPage: true,
					nativeFolderEntry: true,
					f6: {
						menuTakesIt: false,
						menuItems: true,
						pageSaw: ["plain", "shift"],
					},
				});
			} finally {
				await daemon.stop();
			}
		},
	);
});

// covers(ui): api-key-connect
describe("desktop app API keys", () => {
	electronTest(
		"registers, checks and removes an API key in the real window (preload -> main -> CLI stdin -> daemon socket)",
		async () => {
			const GOOD = "gi-FAKE-desktop-good-0001";
			const tmp = mkdtempSync(join(tmpdir(), "fishcutdeskkeys."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const fake = startFakeKeyCheckServer(
				{ "/gi": GOOD },
				{ "/gi": { query: "api_key" } },
			);
			// the daemon keeps keys in memory (never the user's keychain) and checks against the fake GIPHY only
			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_API_CHECK_URL_GIPHY_API_KEY: `${fake.url}/gi?limit=1&q=ok`,
					GIPHY_API_KEY: "",
				},
			});
			const name = "GIPHY_API_KEY";
			const script = `
				const GOOD = ${JSON.stringify(GOOD)};
				const name = ${JSON.stringify(name)};
				const q = (id) => document.querySelector('[data-testid="' + id + '"]');
				${WAIT_IN_PAGE}
				const badge = () => (q("api-key-" + name + "-badge") || {}).textContent;
				// a service has a row only while its key is registered
				const row = () => (q("api-key-" + name) ? badge() : "no row");
				const press = async (id, what) => (await wait(() => q(id), what)).click();
				const seen = [];
				q("app-settings").click();
				await press("settings-section-keys", "settings page");
				await press("api-keys-add", "the card's last line");
				seen.push(row());
				await press("menu-item-" + name, "the service in the menu");
				const input = await wait(() => q("api-key-" + name + "-input"), "password field");
				const type = input.type;
				input.value = GOOD;
				q("api-key-" + name + "-save").click();
				// saving checks the key at once (no click on 연결 확인)
				await wait(() => badge() === "연결됨", "saved and connected");
				await wait(() => !q("api-key-" + name + "-dialog"), "the dialog goes with the saved key");
				seen.push(row());
				// the bridge refuses a name that is not in api-keys.json and a value with a space
				const unknown = await window.fishcutDesktop.saveKey("NOT_A_KEY", "x");
				const spaced = await window.fishcutDesktop.saveKey(name, "a b");
				await press("api-key-" + name + "-menu", "the row's menu");
				await press("menu-item-remove", "지우기 in the menu");
				await press("api-key-" + name + "-remove", "the question before it is removed");
				await wait(() => row() === "no row", "removed");
				seen.push(row());
				return { seen, type, unknown, spaced, noCommandBox: !q("api-key-" + name + "-command-box"), leaked: document.documentElement.outerHTML.includes(GOOD) };
			`;
			try {
				const result = await electronSmoke({
					entry: hiddenEntry(tmp),
					outDir: process.env.FISHCUT_E2E_OUT ?? join(tmp, "out"),
					expectSelector: '[data-testid="projects-page"]',
					script,
					timeoutMs: SMOKE_BOUND_MS,
					env: {
						FISHCUT_SOCKET: daemon.socket,
						FISHCUT_DATA_DIR: join(dirname(daemon.socket), "data"),
					},
				});
				console.log(result.detail);
				expect(
					result.ok,
					`${result.detail}\n${result.stderr.slice(-2000)}`,
				).toBe(true);
				expect(result.ready?.script).toEqual({
					seen: ["no row", "연결됨", "no row"],
					type: "password",
					unknown: { ok: false, error: "unknown key name" },
					spaced: {
						ok: false,
						error:
							"a key must be visible characters without spaces, quotes or backslashes",
					},
					noCommandBox: true,
					leaked: false,
				});
				// the daemon ended with no key, and the fake provider saw exactly one GET (the check run by saving)
				const after = (await daemon.json("/api/keys")) as {
					keys: { name: string; present: boolean }[];
				};
				expect(after.keys.find((k) => k.name === name)?.present).toBe(false);
				expect(fake.requests).toEqual([
					{ path: "/gi", method: "GET", authorized: true },
				]);
			} finally {
				await daemon.stop();
				fake.stop();
			}
		},
	);
});
