// proof: heavy browser
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Page, Request } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { openEditorPage } from "./edit-helpers.ts";

for (const transport of [
	"WebSocket",
	"fallback",
	"fallback without Web Locks",
] as const) {
	browserTest(
		`the dashboard retries a blocked window and preserves four live editors with ${transport}`,
		async () => {
			const root = mkdtempSync("/tmp/fishcut-window.");
			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					FISHCUT_WEB_DIR: await buildWeb(join(root, "web")),
				},
			});
			const browser = await openBrowser({ outDir: root });
			try {
				const presenceRequests = new Set<Request>();
				browser.context.on("request", (r) => {
					if (
						new URL(r.url()).pathname === "/api/presence" &&
						r.resourceType() === "eventsource"
					)
						presenceRequests.add(r);
				});
				browser.context.on("requestfinished", (r) =>
					presenceRequests.delete(r),
				);
				browser.context.on("requestfailed", (r) => presenceRequests.delete(r));
				let receivedSocketFrames = 0;
				const observeSocket = (page: Page) =>
					page.on("websocket", (socket) => {
						socket.on("framereceived", () => receivedSocketFrames++);
					});
				observeSocket(browser.page);
				browser.context.on("page", observeSocket);
				if (transport !== "WebSocket") {
					await browser.context.addInitScript((disableLocks) => {
						if (disableLocks)
							Object.defineProperty(navigator, "locks", { value: undefined });
						window.WebSocket = new Proxy(window.WebSocket, {
							construct() {
								document.documentElement.dataset.wsRejected = "yes";
								throw new DOMException(
									"WebSockets disabled by test",
									"SecurityError",
								);
							},
						});
					}, transport === "fallback without Web Locks");
				}
				const dashboard = browser.page;
				await dashboard.goto(await daemon.launchUrl());
				const create = dashboard.getByTestId("start-blank");
				await create.waitFor();
				const originalURL = dashboard.url();
				// Model a browser refusing the first open without replacing the browser on retry.
				await dashboard.evaluate(() => {
					const open = window.open;
					window.open = () => {
						window.open = open;
						return null;
					};
				});
				await create.click();
				const retry = dashboard.getByRole("button", {
					name: "편집기 열기",
					exact: true,
				});
				await retry.waitFor();
				const projects = async () =>
					(
						(await daemon.json("/api/projects")) as {
							projects: { id: string }[];
						}
					).projects;
				const [created] = await projects();
				if (!created) throw new Error("Missing project");
				const editor = await openEditorPage(dashboard, () => retry.click());
				await editor.getByTestId("editor").waitFor();
				expect(await projects()).toHaveLength(1);
				expect(
					await editor.getByTestId("editor").getAttribute("data-project-id"),
				).toBe(created.id);
				expect(dashboard.url()).toBe(originalURL);
				await editor.evaluate(() => {
					document.documentElement.dataset.sameEditor = "yes";
				});
				await editor.getByTestId("app-settings").click();
				await editor.getByTestId("settings-view").waitFor();
				await dashboard.reload();
				const card = dashboard
					.getByTestId("continue-row")
					.locator(`[data-project-id="${created.id}"]`);
				await card.click();
				expect(
					await editor.evaluate(
						() => document.documentElement.dataset.sameEditor,
					),
				).toBe("yes");
				expect(browser.context.pages()).toHaveLength(2);
				expect(await editor.getByTestId("settings-view").isVisible()).toBe(
					true,
				);
				await editor.getByTestId("settings-back").click();

				// Existing editors must stay usable when additional projects are opened.
				const editorIds = new Set([created.id]);
				for (let n = 0; n < 3; n++) {
					const next = await openEditorPage(dashboard, () => create.click());
					await next.getByTestId("project-details").waitFor();
					const nextId = await next
						.getByTestId("editor")
						.getAttribute("data-project-id");
					if (!nextId) throw new Error("New editor has no project ID");
					expect(editorIds.has(nextId)).toBe(false);
					editorIds.add(nextId);
				}
				expect(browser.context.pages()).toHaveLength(5);
				await daemon.json(`/api/projects/${created.id}/apply`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						commands: {
							type: "track.add",
							params: {
								id: "background-update",
								type: "visual",
								name: "다른 창에서 추가한 트랙",
							},
						},
						label: "background edit",
					}),
				});
				await card.click();
				await editor
					.locator('[data-track-id="background-update"]')
					.first()
					.waitFor();
				await editor.close();
				const reopened = await openEditorPage(dashboard, () => card.click());
				await reopened
					.locator('[data-track-id="background-update"]')
					.first()
					.waitFor();
				expect(
					await reopened.getByTestId("editor").getAttribute("data-project-id"),
				).toBe(created.id);
				expect(await reopened.getByTestId("project-details").isVisible()).toBe(
					true,
				);

				const mobile = await browser.browser.newContext({
					isMobile: true,
					hasTouch: true,
					viewport: { width: 390, height: 844 },
				});
				const phone = await mobile.newPage();
				await phone.goto(await daemon.launchUrl());
				await phone
					.getByTestId("continue-row")
					.locator(`[data-project-id="${created.id}"]`)
					.click();
				await phone.getByTestId("editor").waitFor();
				expect(mobile.pages()).toEqual([phone]);
				expect(new URL(phone.url()).hash).toBe(`#/p/${created.id}`);
				await mobile.close();
				if (transport !== "WebSocket") {
					expect(
						await dashboard.locator("html").getAttribute("data-ws-rejected"),
					).toBe("yes");
					expect(receivedSocketFrames).toBe(0);
					// A dashboard reload can transfer ownership to an editor before the dashboard closes.
					const unrelatedTab = await browser.context.newPage();
					await unrelatedTab.bringToFront();
					const owner = await until(
						async () =>
							[...presenceRequests]
								.reverse()
								.map((r) => r.frame().page())
								.find((p) => !p.isClosed()),
						"the fallback presence stream",
					);
					const replacement = browser.context.waitForEvent("request", {
						predicate: (r) =>
							r.resourceType() === "eventsource" &&
							new URL(r.url()).pathname === "/api/presence" &&
							r.frame().page() !== owner,
					});
					if (owner !== dashboard) await dashboard.close();
					const closedAt = performance.now();
					await owner.close();
					await replacement;
					expect(performance.now() - closedAt).toBeLessThan(1000);
					await until(async () => {
						const health = (await daemon.json("/health")) as {
							activity: { streams: number };
							idle: boolean;
						};
						return !health.idle && health.activity.streams > 0;
					}, "a remaining editor protects the daemon from idle shutdown");
				} else expect(receivedSocketFrames).toBeGreaterThan(0);
			} finally {
				await browser.close();
				await daemon.stop();
				rmSync(root, { recursive: true, force: true });
			}
		},
		60000,
	);
}
