// The window head at any page zoom (#2166): macOS draws the window buttons at packages/core/window-chrome.json's place and
// they do not zoom with the page, so the page's head keeps its height and its content's start in window points when the
// person zooms out or in (View > 축소/확대). The sidebar's toggle also keeps its own no-drag area last in the page's drag
// map, so a shut sidebar's toolbar (a drag area) does not take its clicks for window moves; so does the open sidebar's
// magnifier (the 찾기 창).
// Skips (with a warning) when Electron is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import windowChrome from "../../../packages/core/window-chrome.json" with {
	type: "json",
};
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { electronSmoke } from "../../../scripts/proof/e2e/electron-smoke.ts";
import { electronTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../../web/build.ts";

setDefaultTimeout(150_000);
const ENTRY = join(import.meta.dir, "../main.cjs");
const ZOOM_PROBE = "fishcut window zoom";
const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

describe("desktop window head under page zoom", () => {
	electronTest(
		"the head keeps the window buttons' numbers in window points zoomed out and in, and the toggle and the magnifier keep their no-drag areas",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutzoom."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: web },
			});
			// the page asks main for a zoom level the way the View menu sets one
			const entry = join(tmp, "desktop.cjs");
			writeFileSync(
				entry,
				`const { app } = require("electron");
				app.on("browser-window-created", (_event, win) => {
					win.show = () => {};
					win.webContents.on("console-message", (event) => {
						const m = /^${ZOOM_PROBE} (-?[0-9.]+)$/.exec(event.message);
						if (m) win.webContents.setZoomLevel(Number(m[1]));
					});
				});
				require(${JSON.stringify(ENTRY)});`,
			);
			try {
				const result = await electronSmoke({
					entry,
					outDir: join(tmp, "out"),
					expectSelector: '[data-testid="sidebar-toggle"]',
					timeoutMs: 90_000,
					script: `
					const wait = async (fn, what) => {
						for (let i = 0; i < 120; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
						throw new Error("timeout: " + what);
					};
					const toggle = document.querySelector('[data-testid="sidebar-toggle"]');
					if (toggle.getAttribute("aria-expanded") === "true") toggle.click();
					await wait(() => document.querySelector(".mac-window").dataset.sidebar === "closed", "the sidebar shuts");
					// in window points: CSS px times the zoom factor
					const measure = (level) => {
						const zoom = Number(getComputedStyle(document.documentElement).getPropertyValue("--win-zoom"));
						const t = toggle.getBoundingClientRect();
						const head = document.querySelector(".mac-toolbar").getBoundingClientRect();
						const title = document.querySelector(".mac-title").getBoundingClientRect();
						return { level, zoom, toggleLeft: t.left * zoom, toggleMiddle: (t.top + t.height / 2) * zoom,
							head: head.height * zoom, titleAfter: title.left >= t.right };
					};
					const out = [];
					for (const level of [0, -0.5, 1.5]) {
						console.log(${JSON.stringify(ZOOM_PROBE)} + " " + level);
						const factor = Math.pow(1.2, level);
						await wait(() => Math.abs(Number(getComputedStyle(document.documentElement).getPropertyValue("--win-zoom")) - factor) < 0.01, "zoom " + level);
						await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
						out.push(measure(level));
					}
					// the page's drag map in document order: the last area over a button's middle is no-drag
					const lastRegionOver = (button) => {
						const t = button.getBoundingClientRect();
						const x = t.left + t.width / 2, y = t.top + t.height / 2;
						let last = null;
						for (const el of document.querySelectorAll("body *")) {
							const region = getComputedStyle(el).getPropertyValue("-webkit-app-region") || getComputedStyle(el).getPropertyValue("app-region");
							if (region !== "drag" && region !== "no-drag") continue;
							const r = el.getBoundingClientRect();
							if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) last = region;
						}
						return last;
					};
					const lastRegionOverToggle = lastRegionOver(toggle);
					// the open sidebar's magnifier (the 찾기 창) at the head's right end keeps its no-drag area last too
					toggle.click();
					await wait(() => document.querySelector(".mac-window").dataset.sidebar === "open", "the sidebar opens");
					await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
					const lastRegionOverFind = lastRegionOver(document.querySelector('[data-testid="find-button"]'));
					return { out, lastRegionOverToggle, lastRegionOverFind };
				`,
					env: {
						FISHCUT_SOCKET: daemon.socket,
						FISHCUT_DATA_DIR: join(dirname(daemon.socket), "data"),
					},
				});
				expect(
					result.ok,
					`${result.detail}\n${result.stderr.slice(-2000)}`,
				).toBe(true);
				const script = result.ready?.script as {
					out: {
						level: number;
						zoom: number;
						toggleLeft: number;
						toggleMiddle: number;
						head: number;
						titleAfter: boolean;
					}[];
					lastRegionOverToggle: string | null;
					lastRegionOverFind: string | null;
				};
				expect(script.out.map((m) => m.level)).toEqual([0, -0.5, 1.5]);
				for (const m of script.out) {
					expect(m.toggleLeft).toBeCloseTo(windowChrome.lead, 0);
					expect(m.toggleMiddle).toBeCloseTo(windowChrome.head_height / 2, 0);
					expect(m.head).toBeCloseTo(windowChrome.head_height, 0);
					expect(m.titleAfter).toBe(true);
				}
				expect(script.lastRegionOverToggle).toBe("no-drag");
				expect(script.lastRegionOverFind).toBe("no-drag");
			} finally {
				await daemon.stop();
			}
		},
	);
});
