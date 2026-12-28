// proof: heavy browser
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KeyRow } from "@fishcut/core/providers";
import type { Locator } from "playwright";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

const platforms = ["youtube", "instagram", "tiktok"] as const;
const columns = ["http", "unsupported", "sign_in"] as const;
const sources = ["own", "built-in", null] as const;

function keyRows(mask: number): KeyRow[] {
	return columns.map((kind, i) => {
		const present = Boolean(mask & (1 << i));
		return {
			name: `FIXTURE_${kind.toUpperCase()}_KEY`,
			label: `Fixture ${i + 1}`,
			use: { ko: `연결 설명 ${i + 1}`, en: "Test description" },
			url: "https://example.invalid/help",
			present,
			source: present ? "keychain" : null,
			removable: present,
			check: { kind, note: "확인 정보" },
			last: null,
		};
	});
}

// d38175f73: service keys belong in API 키, sign-in keys under 고급 설정; the normal publishing rows expose only available user actions.
// #2589: a service with a key is a row whose menu holds what that key allows; one without is only in 키 등록's menu.
browserTest(
	"key roles and client availability determine which controls a person sees in settings",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-key-disclosure."));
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
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_KEY_STORE: "memory",
				},
			});
			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1280, height: 800 },
			});
			const { page } = browser;
			let mask = 0;
			await page.route("**/api/keys", (r) =>
				r.fulfill({ json: { ok: true, keys: keyRows(mask) } }),
			);
			await page.route("**/api/publishing", (route) => {
				const apps = platforms.map((platform, i) => {
					const source = sources[(mask + i) % sources.length] ?? null;
					return {
						platform,
						source,
						configured: source !== null,
						builtIn: source === "built-in",
						own: source === "own",
						relay: null,
						settings: [],
						secret: {
							name: `FIXTURE_${platform.toUpperCase()}_APP`,
							present: source === "own",
							source: null,
						},
					};
				});
				return route.fulfill({
					json: {
						ok: true,
						apps,
						channels: [],
						records: [],
						metrics: {},
						drive: { connected: false },
					},
				});
			});
			await page.goto(`${await daemon.launchUrl()}#/?settings=appearance`);
			const settings = page.getByTestId("settings-view");
			await settings.waitFor();
			const menu = page.getByRole("menu");
			/** What the menu under `opener` offers, as test ids and as text; it is closed again. */
			const offered = async (opener: Locator) => {
				await opener.click();
				await menu.waitFor();
				const items = await menu.getByRole("menuitem").evaluateAll((els) =>
					els.map((el) => ({
						id: el.getAttribute("data-testid")?.replace("menu-item-", ""),
						text: el.textContent ?? "",
					})),
				);
				await page.keyboard.press("Escape");
				await menu.waitFor({ state: "detached" });
				return items;
			};
			for (mask = 0; mask < 8; mask++) {
				const keys = keyRows(mask);
				const service = keys.filter((key) => key.check.kind !== "sign_in");
				const missing = service.filter((key) => !key.present);
				await settings.getByTestId("settings-section-keys").click();
				const api = settings.getByTestId("api-keys");
				await api.locator(".setting-card").waitFor();
				expect(await api.locator("[data-present]").count()).toBe(
					service.length - missing.length,
				);
				for (const key of service.filter((k) => k.present)) {
					const row = api.getByTestId(`api-key-${key.name}`);
					const text = await row.innerText();
					expect(text).toContain(key.label);
					expect(text).toContain(key.use.ko);
					expect(text).not.toContain(key.name);
					const items = await offered(
						row.getByTestId(`api-key-${key.name}-menu`),
					);
					expect(items.map((item) => item.id)).toEqual([
						...(key.check.kind === "http" ? ["check"] : []),
						"replace",
						"remove",
					]);
				}
				const add = api.getByTestId("api-keys-add");
				expect(await add.count()).toBe(missing.length ? 1 : 0);
				if (missing.length)
					expect(await offered(add)).toEqual(
						missing.map((key) => ({
							id: key.name,
							text: `${key.label}${key.use.ko}`,
						})),
					);
				expect(await api.getByTestId("api-keys-check-all").count()).toBe(
					mask & 1,
				);
				await settings.getByTestId("settings-section-publishing").click();
				const panel = settings.getByTestId("publishing");
				const advanced = panel.getByTestId("publishing-advanced");
				await advanced.waitFor();
				for (const [i, platform] of platforms.entries()) {
					const source = sources[(mask + i) % sources.length] ?? null;
					expect(
						await panel.getByTestId(`publish-connect-${platform}`).isEnabled(),
					).toBe(source !== null);
					expect(await panel.innerText()).not.toContain(
						`FIXTURE_${platform.toUpperCase()}_APP`,
					);
				}
				expect(
					await advanced.evaluate((el) => (el as HTMLDetailsElement).open),
				).toBe(false);
				expect(await panel.innerText()).not.toContain("./fishcut");
				await advanced.locator("summary").click();
				const secret = keys.find((key) => key.check.kind === "sign_in");
				if (!secret) throw Error("fixture missing sign-in key");
				const secretRow = advanced.getByTestId(`api-key-${secret.name}`);
				await secretRow.waitFor();
				expect(await advanced.locator("[data-present]").count()).toBe(1);
				expect(await secretRow.innerText()).toContain(secret.label);
				const register = secretRow.getByTestId(
					`api-key-${secret.name}-register`,
				);
				expect(await register.count()).toBe(secret.present ? 0 : 1);
				if (secret.present)
					expect(
						(
							await offered(
								secretRow.getByTestId(`api-key-${secret.name}-menu`),
							)
						).map((item) => item.id),
					).toEqual(["replace", "remove"]);
				for (const platform of platforms)
					expect(
						await advanced
							.getByTestId(`publishing-own-${platform}-command`)
							.innerText(),
					).toContain("./fishcut publish app");
			}

			// The browser tells of a scroll a frame later: one from just before the press leaves the menu open, and one that
			// moves the button closes it.
			mask = 7; // what the page shows
			const content = settings.getByTestId("settings-content");
			const scrolled = await content.evaluate(async (el) => {
				const from = el.scrollTop;
				el.scrollTop -= 40;
				el.querySelector<HTMLElement>(
					'[data-testid="publishing-advanced"] [aria-haspopup="menu"]',
				)?.click();
				for (let i = 0; i < 3; i++)
					await new Promise((next) => requestAnimationFrame(next));
				return from - el.scrollTop;
			});
			expect(scrolled).toBe(40);
			expect(await menu.count()).toBe(1);
			await content.evaluate((el) => {
				el.scrollTop += 40;
			});
			await menu.waitFor({ state: "detached" });
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	60_000,
);
