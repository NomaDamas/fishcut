// proof: heavy browser
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Route } from "playwright";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import type { ProjectSummary } from "../src/shared/api/daemon.ts";

// fc56292b5: a stale list response must not replace a newer refresh/rename result in the start window or the AI workspace.
// A read starts from the daemon's `projects_changed` (the toolbar's 새로 고침 is gone, #2186) or from a rename; the daemon's
// own `projects_changed` after the rename's edit is one more read, which this test answers with what the page shows.
browserTest(
	"overlapping video list reads only update the wall and AI dock from the latest request",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-ai-dock-order."));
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
			const seed: ProjectSummary[] = [];
			for (const name of ["Source A", "Source B", "Source C"]) {
				const reply = (await daemon.json("/api/projects/open", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ create: true, name }),
				})) as { project: ProjectSummary };
				seed.push(reply.project);
			}
			const [anchor, second, third] = seed;
			if (!anchor || !second || !third) throw Error("missing fixture projects");
			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1280, height: 800 },
			});
			const { page } = browser;
			await page.goto(`${await daemon.launchUrl()}#/videos`);
			const select = page
				.getByTestId("ai-dock")
				.getByRole("combobox", { name: "영상", exact: true });
			await select
				.locator(`option[value="${anchor.id}"]`)
				.waitFor({ state: "attached" });
			const wall = page.locator(".mac-wall-grid [data-project-id]");
			const verify = async (expected: ProjectSummary[]) => {
				const wanted = expected.map((p) => [p.id, p.name]).sort();
				const cards = await wall.evaluateAll((nodes) =>
					nodes
						.map((el) => [
							el.getAttribute("data-project-id"),
							el.querySelector("strong")?.textContent,
						])
						.sort(),
				);
				const choices = await select
					.locator('option:not([value=""])')
					.evaluateAll((nodes) =>
						nodes
							.map((el) => [el.getAttribute("value"), el.textContent])
							.sort(),
					);
				expect(cards).toEqual(wanted);
				expect(choices).toEqual(wanted);
			};
			let displayed = seed;
			await verify(displayed);
			// the window's own presence stream is open and its `hello` read is done: no read but the test's own is left to come
			await until(async () => {
				const health = (await daemon?.json("/health")) as {
					activity?: { streams?: number };
				};
				return (health.activity?.streams ?? 0) >= 1;
			}, "the window's presence stream");
			await page.waitForLoadState("networkidle");
			const pending: Route[] = [];
			await page.route("**/api/projects", (route) => {
				pending.push(route);
			});
			// A read the daemon asks for: a writer outside the window moves a project to 완료 and back, and the daemon's
			// `projects_changed` makes the window read the list (a window that gets the focus reads twice, the page's and
			// the AI dock's, so the focus is not the trigger here).
			let flip = false;
			const refresh = () => {
				flip = !flip;
				return daemon?.json(`/api/projects/${third.id}/done`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ state: flip ? "done" : "auto" }),
				});
			};
			for (const action of ["refresh", "rename"] as const)
				for (const lastFirst of [false, true]) {
					const turn = pending.length;
					await refresh();
					const earlier = await until(
						() => Promise.resolve(pending[turn]),
						"the earlier list request",
					);
					const name = `Updated ${turn}`;
					if (action === "refresh") await refresh();
					else {
						await wall
							.and(page.locator(`[data-project-id="${anchor.id}"]`))
							.click({ button: "right" });
						await page.getByTestId("menu-item-rename").click();
						const field = page.getByTestId("rename-name");
						await field.fill(name);
						await field.press("Enter");
					}
					const latest = await until(
						() => Promise.resolve(pending[turn + 1]),
						"the latest list request",
					);
					const current = [{ ...anchor, name }, lastFirst ? second : third];
					const stale = [
						{ ...anchor, name: `Old ${turn}` },
						lastFirst ? third : second,
					];
					for (const request of lastFirst
						? [latest, earlier]
						: [earlier, latest]) {
						const finished = page.waitForEvent("requestfinished", {
							predicate: (r) => r === request.request(),
						});
						await request.fulfill({
							json: {
								ok: true,
								projects: request === latest ? current : stale,
							},
						});
						await finished;
						// Let the fetch continuation, React commit and the dock's onProjects effect paint any accepted response.
						await page.evaluate(
							() =>
								new Promise<void>((resolve) =>
									requestAnimationFrame(() =>
										requestAnimationFrame(() => resolve()),
									),
								),
						);
						if (request === latest) displayed = current;
						await verify(displayed);
					}
					if (action === "rename") {
						// the rename is an edit: the daemon tells the window about it a moment later, and the window reads
						const pushed = await until(
							() => Promise.resolve(pending[turn + 2]),
							"the list read the daemon's projects_changed asks for",
						);
						await pushed.fulfill({ json: { ok: true, projects: displayed } });
						await verify(displayed);
					}
				}
			expect(pending).toHaveLength(10);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	60_000,
);
