import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { openEditorPage } from "./edit-helpers.ts";

// #1141/#1143, #2092. With no clip selected, the project-settings button sits in the details head, so it stays in reach on short editor windows.
browserTest(
	"the empty inspector keeps its settings button in reach on short editor windows",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcut-inspector-foot-"));
		try {
			const web = await buildWeb(join(tmp, "web"));
			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				},
			});
			try {
				const browser = await openBrowser({ outDir: join(tmp, "out") });
				try {
					let { page } = browser;
					// A user can save this preferred timeline height by dragging its top edge.
					await page.addInitScript(() =>
						localStorage.setItem("fishcut.timeline-height", "400"),
					);
					await page.goto(await daemon.launchUrl());
					page = await openEditorPage(page, () =>
						page.getByTestId("start-blank").click(),
					);
					const details = page.getByTestId("project-details");
					const button = details.getByRole("button", { name: "수정하기" });
					await details.waitFor();
					for (const [width, height] of [
						[900, 480],
						[1280, 520],
						[1000, 560],
					] as const) {
						await page.setViewportSize({ width, height });
						// the panes slide to the new window size: measure and click only once the button holds still
						await button.evaluate(
							(el) =>
								new Promise<void>((done, fail) => {
									const t0 = performance.now();
									let last = "",
										still = 0;
									const tick = () => {
										const r = el.getBoundingClientRect(),
											at = `${r.left},${r.top},${r.width},${r.height}`;
										still = at === last ? still + 1 : 0;
										last = at;
										if (still >= 10) return done();
										if (performance.now() - t0 > 5000)
											return fail(new Error("the button never held still"));
										requestAnimationFrame(tick);
									};
									requestAnimationFrame(tick);
								}),
						);
						const panel = await details.boundingBox(),
							head = await details
								.locator(".project-details-head")
								.boundingBox(),
							spot = await button.boundingBox();
						if (!panel || !head || !spot)
							throw Error(
								"project details, its head or its button has no bounds",
							);
						// the action sits in the head, beside the facts: it is in reach with no scrolling (#2092)
						expect(spot.y).toBeGreaterThanOrEqual(head.y);
						expect(spot.y + spot.height).toBeLessThanOrEqual(
							head.y + head.height,
						);
						expect(spot.y + spot.height).toBeLessThanOrEqual(
							panel.y + panel.height,
						);
						const hit = await button.evaluate((el) => {
							const r = el.getBoundingClientRect(),
								x = r.left + r.width / 2,
								y = r.top + r.height / 2;
							return {
								x,
								y,
								button: el.contains(document.elementFromPoint(x, y)),
								pageScroll: window.scrollY,
							};
						});
						expect(hit.button).toBe(true);
						expect(hit.pageScroll).toBe(0);
						await page.mouse.click(hit.x, hit.y);
						await page.getByTestId("project-settings").waitFor();
						await page.keyboard.press("Escape");
						await page
							.getByTestId("project-settings")
							.waitFor({ state: "hidden" });
					}
				} finally {
					await browser.close();
				}
			} finally {
				await daemon.stop();
			}
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90_000,
);
