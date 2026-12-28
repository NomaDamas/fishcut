// The editor's preview keeps the document's ratio at every window size (#1642): the picture is the largest box of the
// canvas's own shape inside the preview area, so a 16:9 document in a narrow column stands as wide as the column with
// room above and below, never squeezed. The full-screen fit is fullscreen.e2e.test.ts's.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { writeFixtureProject } from "./fixture-project.ts";

const CANVASES = [
	[1920, 1080],
	[1080, 1920],
	[1080, 1080],
] as const;
/** The app's first window, a common laptop, the desktop window's smallest, and a tall narrow one (the issue's). */
const WINDOWS = [
	[1440, 900],
	[1280, 800],
	[960, 600],
	[1000, 1100],
] as const;

browserTest(
	"the editor's preview is the largest box of the document's ratio inside its area, whatever the window",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcut-preview-fit-"));
		try {
			const dir = join(tmp, "fixture");
			writeFixtureProject(dir);
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: await buildWeb(join(tmp, "dist")) },
			});
			try {
				const post = (path: string, body: unknown) =>
					daemon.json(path, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					});
				const { project } = (await post("/api/projects/open", {
					path: dir,
				})) as { project: { id: string } };
				const browser = await openBrowser({ outDir: join(tmp, "out") });
				try {
					const { page } = browser;
					await page.goto(await daemon.launchUrl());
					await page.getByTestId("projects-page").waitFor();
					await page.goto(`${new URL(page.url()).origin}/#/p/${project.id}`);
					const canvas = page.getByTestId("preview-canvas");
					await canvas.waitFor();
					for (const [width, height] of CANVASES) {
						await post(`/api/projects/${project.id}/apply`, {
							commands: [{ type: "canvas.set", params: { width, height } }],
							actor: "human",
							label: "화면 비율",
						});
						await until(
							async () =>
								(await canvas.getAttribute("width")) === String(width) &&
								(await canvas.getAttribute("height")) === String(height),
							`the preview to take ${width}x${height}`,
						);
						for (const [w, h] of WINDOWS) {
							await page.setViewportSize({ width: w, height: h });
							const at = `${width}x${height} in a ${w}x${h} window`;
							const fit = await page.evaluate(async () => {
								// the panels follow the window's size within a frame or two
								for (let i = 0; i < 3; i++)
									await new Promise((done) => requestAnimationFrame(done));
								const box = (id: string) => {
									const el = document.querySelector(`[data-testid="${id}"]`);
									if (!el) throw new Error(`no ${id}`);
									return el;
								};
								const area = box("preview-area");
								const style = getComputedStyle(area);
								const outer = area.getBoundingClientRect();
								const picture = box("preview-canvas").getBoundingClientRect();
								const pad = (side: string) =>
									Number.parseFloat(style.getPropertyValue(`padding-${side}`));
								return {
									room: {
										width: outer.width - pad("left") - pad("right"),
										height: outer.height - pad("top") - pad("bottom"),
									},
									picture: { width: picture.width, height: picture.height },
								};
							});
							const scale = Math.min(
								fit.room.width / width,
								fit.room.height / height,
							);
							expect(scale, at).toBeGreaterThan(0);
							expect(
								Math.abs(fit.picture.width - width * scale),
								`${at}: ${JSON.stringify(fit)}`,
							).toBeLessThan(1.5);
							expect(
								Math.abs(fit.picture.height - height * scale),
								`${at}: ${JSON.stringify(fit)}`,
							).toBeLessThan(1.5);
						}
					}
					expect(browser.errors).toEqual([]);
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
	60_000,
);
