import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

browserTest(
	"workspace launchers use stable routes and icons; only unavailable workspace navigations get an offline page",
	async () => {
		const tmp = mkdtempSync("/tmp/fishcut-web-app.");
		const daemon = await startDaemon({
			attach: false,
			cmd: "bun apps/web/test/phone-pairing-daemon.ts {data} {socket} {port}",
			env: {
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_PUBLIC_URL: "",
				FISHCUT_API_FAKE_ONLY: "1",
			},
		});
		const browser = await openBrowser({ outDir: tmp });
		try {
			const { page, context } = browser;
			await page.goto(await daemon.launchUrl());
			const rootOrigin = new URL(page.url()).origin;
			const invite = (await daemon.socketJson("/api/phone-pairing", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: "{}",
			})) as { url: string };
			const phoneOrigin = new URL(invite.url).origin;
			for (const [origin, base] of [
				[rootOrigin, "/"],
				[phoneOrigin, "/mobile/"],
			] as const) {
				if (base === "/mobile/") {
					await page.goto(invite.url);
					await page.getByLabel("휴대폰 이름").fill("홈 화면 시험");
					expect(await page.locator('link[rel="manifest"]').count()).toBe(0);
					await page.getByRole("button", { name: "이 휴대폰 연결" }).click();
					await page.waitForURL((u) => u.hash === "#/");
					await page.getByTestId("phone-home").waitFor();
				}
				const link = page.locator('link[rel="manifest"]');
				await link.waitFor({ state: "attached" });
				const manifestUrl = await link.getAttribute("href");
				expect(manifestUrl).toBe(`${base}workspace.webmanifest`);
				const reply = await context.request.get(origin + manifestUrl);
				expect(reply.headers()["content-type"]).toContain(
					"application/manifest+json",
				);
				const manifest = await reply.json();
				expect(manifest).toMatchObject({
					name: "Fishcut",
					id: base,
					scope: base,
					start_url: base,
					display: "standalone",
				});
				for (const size of [180, 192, 512]) {
					const path =
						size === 180
							? await page
									.locator('link[rel="apple-touch-icon"]')
									.getAttribute("href")
							: manifest.icons.find(
									(icon: { sizes: string }) => icon.sizes === `${size}x${size}`,
								).src;
					const response = await context.request.get(origin + path);
					expect(response.headers()["content-type"]).toBe("image/png");
					const png = await response.body();
					expect(png.subarray(1, 4).toString()).toBe("PNG");
					expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
						size,
						size,
					]);
				}
				// the browser tab's icon (#2108): in the page itself, not only the install manifest
				const tabIcon = await page
					.locator('link[rel="icon"]')
					.getAttribute("href");
				expect(tabIcon).toMatch(/^\/fishcut-192-[\w-]+\.png$/);
				const icon = await context.request.get(origin + (tabIcon ?? ""));
				expect(icon.headers()["content-type"]).toBe("image/png");
				expect((await icon.body()).readUInt32BE(16)).toBe(192);
				await page.waitForFunction(
					async (scope) =>
						(await navigator.serviceWorker.getRegistrations()).some(
							(r) => r.scope === scope && r.active?.state === "activated",
						),
					origin + base,
				);
				await page.goto(`${origin + base}#/`);
				await page.reload();
				await page.waitForFunction(
					(s) => navigator.serviceWorker.controller?.scriptURL === s,
					`${origin + base}fishcut-worker.js`,
				);
				const bookmark = "#/p/synthetic-project";
				await page.goto(origin + base + bookmark);
				if (base === "/") {
					// Intercept the network leg of the service worker request just as a
					// reachable reverse proxy would answer for an unavailable daemon.
					const shell = (url: URL) =>
						url.origin === origin && url.pathname === base;
					let status = 502;
					await context.route(shell, (route) =>
						route.fulfill({
							status,
							contentType: "text/plain",
							body: "upstream response",
						}),
					);
					try {
						const failure = await page.reload();
						expect(failure?.status()).toBe(502);
						await page.getByRole("button", { name: "다시 연결" }).waitFor();
						for (status of [401, 403]) {
							const denied = await page.reload();
							expect(denied?.status()).toBe(status);
							expect(await page.locator("body").innerText()).toBe(
								"upstream response",
							);
						}
						status = 504;
						await page.reload();
						await page.getByRole("button", { name: "다시 연결" }).waitFor();
					} finally {
						await context.unroute(shell);
					}
					await page.getByRole("button", { name: "다시 연결" }).click();
					await page.locator("#root").waitFor({ state: "attached" });
					expect(new URL(page.url()).hash).toBe(bookmark);
				}
				await context.setOffline(true);
				const offlineRequests = await page.evaluate(async () => {
					const results = await Promise.allSettled([
						fetch("/api/projects"),
						fetch("/api/projects", { method: "POST", body: "{}" }),
					]);
					return results.map((result) => result.status);
				});
				expect(offlineRequests).toEqual(["rejected", "rejected"]);
				await page.reload();
				await page
					.getByRole("heading", { name: "Fishcut에 연결할 수 없습니다" })
					.waitFor();
				expect(await page.evaluate(() => caches.keys())).toEqual([]);
				await context.setOffline(false);
				await page.getByRole("button", { name: "다시 연결" }).click();
				await page.locator("#root").waitFor({ state: "attached" });
				expect(new URL(page.url()).hash).toBe(bookmark);
			}
			await page.goto(`${phoneOrigin}/phone/`);
			expect(await page.locator('link[rel="manifest"]').count()).toBe(0);
			expect(
				await page.evaluate(() => navigator.serviceWorker.controller),
			).toBeNull();
			for (const path of [
				"/workspace.webmanifest",
				"/fishcut-worker.js",
				"/phone/workspace.webmanifest",
				"/phone/fishcut-worker.js",
			]) {
				expect((await context.request.get(phoneOrigin + path)).status()).toBe(
					404,
				);
			}
			await page.goto(`${rootOrigin}/export/`);
			expect(await page.locator('link[rel="manifest"]').count()).toBe(0);
			const native = await browser.browser.newContext();
			await native.addInitScript(() =>
				Object.defineProperty(window, "fishcutDesktop", { value: {} }),
			);
			const desktop = await native.newPage();
			await desktop.goto(await daemon.launchUrl());
			expect(await desktop.locator('link[rel="manifest"]').count()).toBe(0);
			expect(
				await desktop.evaluate(
					async () => (await navigator.serviceWorker.getRegistrations()).length,
				),
			).toBe(0);
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90000,
);
