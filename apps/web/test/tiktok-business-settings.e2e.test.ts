// proof: heavy browser
// Simulate the browser handoff, service answers and desktop IPC. No OAuth call,
// persisted grant, platform token or advertiser mutation is needed.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

browserTest(
	"TikTok Business connects insights and Discovery independently, confirms advertiser, and disconnects only via the desktop bridge",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-business-settings."));
		let browser: BrowserSession | undefined;
		let session: DaemonSession | undefined;
		try {
			session = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: await buildWeb(join(root, "web")),
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					PI_CODING_AGENT_DIR: join(root, "pi"),
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_KEYCHAIN_SERVICE: `fishcut-test-business-${crypto.randomUUID()}`,
				},
			});
			browser = await openBrowser({
				outDir: process.env.FISHCUT_E2E_OUT ?? root,
			});
			const { page } = browser;
			const channels = [
				{
					id: "ch_123",
					platform: "tiktok",
					name: "Video channel",
					connected: true,
				},
				{
					id: "ch_456",
					platform: "tiktok",
					name: "Other channel",
					connected: true,
				},
				{
					id: "ch_789",
					platform: "youtube",
					name: "Unrelated channel",
					connected: true,
				},
			];
			const advertiser = "9999900000000000123";
			const base = "/api/publishing/tiktok-business";
			const starts: unknown[] = [];
			const chosen: unknown[] = [];
			const blocked: string[] = [];
			const state = {
				available: false,
				accounts: [{ channel_id: "ch_123", connected: false }],
				discovery: {
					connected: false,
					advertiser_id: undefined as string | undefined,
				},
			};
			let denied = true;
			let noAdvertiser = true;
			let polls = 0;
			await page.route("**/api/keys", (route) =>
				route.fulfill({ json: { ok: true, keys: [] } }),
			);
			await page.route("**/api/publishing**", async (route) => {
				const req = route.request();
				const path = new URL(req.url()).pathname;
				const reply = (value: object) =>
					route.fulfill({ json: { ok: true, ...value } });
				if (path === "/api/publishing" && req.method() === "GET")
					return reply({
						apps: [],
						channels,
						records: [],
						metrics: {},
						drive: { connected: false, configured: false, folder: "" },
					});
				if (path === base && req.method() === "GET") return reply(state);
				if (path === `${base}/connect` && req.method() === "POST") {
					const input = req.postDataJSON();
					starts.push(input);
					return reply({
						opened: true,
						connection: {
							id: input.mode,
							mode: input.mode,
							channel_id: input.channel,
							status: "waiting",
						},
					});
				}
				if (path === `${base}/connections/accounts` && req.method() === "GET") {
					polls++;
					const c = { id: "accounts", mode: "accounts", channel_id: "ch_123" };
					if (denied)
						return reply({
							connection: {
								...c,
								status: "failed",
								error: {
									code: "scope_missing",
									message: "HIDDEN_FAKE_RESPONSE",
								},
							},
						});
					state.accounts = [{ channel_id: "ch_123", connected: true }];
					return reply({ connection: { ...c, status: "connected" } });
				}
				if (
					path === `${base}/connections/discovery` &&
					req.method() === "GET"
				) {
					if (noAdvertiser)
						return reply({
							connection: {
								id: "discovery",
								mode: "discovery",
								status: "failed",
								error: {
									code: "no_advertiser",
									message: "HIDDEN_FAKE_RESPONSE",
								},
							},
						});
					return reply({
						connection: {
							id: "discovery",
							mode: "discovery",
							status: "choose",
							advertiser_ids: [advertiser],
						},
					});
				}
				if (
					path === `${base}/connections/discovery/choose` &&
					req.method() === "POST"
				) {
					chosen.push(req.postDataJSON());
					state.discovery = { connected: true, advertiser_id: advertiser };
					return reply({
						connection: {
							id: "discovery",
							mode: "discovery",
							status: "connected",
							advertiser_id: advertiser,
						},
					});
				}
				blocked.push(path);
				return route.abort();
			});
			await page.goto(`${await session.launchUrl()}#/?settings=publishing`);
			const card = page.getByTestId("business-settings");
			const refresh = card.getByTestId("business-refresh");
			const accounts = card.getByTestId("business-accounts");
			const discovery = card.getByTestId("business-discovery");
			const start = accounts.getByTestId("business-accounts-connect");
			const search = discovery.getByTestId("business-discovery-connect");
			const select = accounts.getByTestId("business-accounts-channel");
			await select.waitFor();
			expect(await select.locator("option").count()).toBe(3);
			await select.selectOption("ch_123");
			expect(await start.isDisabled()).toBe(true);
			expect(await search.isDisabled()).toBe(true);
			expect(starts.length).toBe(0);
			state.available = true;
			await refresh.click();
			await start.click();
			await accounts.getByRole("status").waitFor();
			expect(await select.isDisabled()).toBe(true);
			await accounts.getByRole("alert").waitFor();
			expect(await accounts.textContent()).not.toContain(
				"HIDDEN_FAKE_RESPONSE",
			);
			expect(polls).toBe(1);
			denied = false;
			await start.click();
			await accounts.getByTestId("business-accounts-menu").waitFor();
			await page
				.getByTestId("publishing-channel-ch_123-business-required")
				.waitFor();
			expect(
				await page
					.getByTestId("publishing-channel-ch_456-disconnect")
					.isVisible(),
			).toBe(true);
			await search.click();
			await discovery.getByText(/기존 광고 계정에 대한 접근 권한/).waitFor();
			expect(await discovery.innerText()).not.toContain("HIDDEN_FAKE_RESPONSE");
			expect(chosen).toEqual([]);
			noAdvertiser = false;
			await search.click();
			const pick = discovery.getByTestId("business-discovery-advertiser");
			await pick.waitFor();
			expect(await pick.inputValue()).toBe("");
			const choose = discovery.getByTestId("business-discovery-choose");
			expect(await choose.isDisabled()).toBe(true);
			expect(chosen).toEqual([]);
			await pick.selectOption(advertiser);
			await choose.click();
			await discovery
				.getByText(`광고주 ID ${advertiser}`, { exact: true })
				.waitFor();
			expect(chosen).toEqual([{ advertiser_id: advertiser }]);
			expect(starts).toEqual([
				{ mode: "accounts", channel: "ch_123" },
				{ mode: "accounts", channel: "ch_123" },
				{ mode: "discovery" },
				{ mode: "discovery" },
			]);
			if (process.env.FISHCUT_E2E_OUT)
				await browser.shot("tiktok-business-grants.png");
			/** One item of a grant's `…` menu. */
			const pickFrom = async (
				mode: "accounts" | "discovery",
				item: "revoke" | "local",
			) => {
				await card.getByTestId(`business-${mode}-menu`).click();
				await page.getByTestId(`menu-item-${item}`).click();
			};
			await pickFrom("discovery", "revoke");
			expect(await discovery.locator("code").innerText()).toBe(
				"./fishcut publish tiktok-business disconnect discovery",
			);
			await discovery.getByTestId("business-discovery-cancel").click();
			const calls: unknown[][] = [];
			await page.exposeFunction(
				"mockDisconnect",
				(mode: string, id?: string, local?: boolean) => {
					calls.push([mode, id, local]);
					if (mode === "accounts")
						return { ok: false, error: "HIDDEN_FAKE_RESPONSE" };
					state.discovery = { connected: false, advertiser_id: undefined };
					return { ok: true };
				},
			);
			await page.evaluate(() => {
				const w = window as Window & {
					mockDisconnect?: NonNullable<
						NonNullable<Window["fishcutDesktop"]>["disconnectTikTokBusiness"]
					>;
				};
				if (!w.mockDisconnect) throw new Error("Missing test bridge");
				w.fishcutDesktop = { disconnectTikTokBusiness: w.mockDisconnect };
			});
			await pickFrom("accounts", "revoke");
			expect(calls).toEqual([]);
			await accounts.getByTestId("business-accounts-confirm").click();
			await accounts.getByRole("alert").waitFor();
			expect(await accounts.textContent()).not.toContain(
				"HIDDEN_FAKE_RESPONSE",
			);
			expect(calls).toEqual([["accounts", "ch_123", false]]);
			state.available = false;
			await refresh.click();
			await card.getByText(/이 기기에서는/).waitFor();
			await pickFrom("discovery", "local");
			await discovery.getByText(/TikTok에는 권한이 남습니다/).waitFor();
			await discovery.getByTestId("business-discovery-confirm").click();
			await discovery.getByText(/이 기기에서 지웠습니다/).waitFor();
			expect(calls).toEqual([
				["accounts", "ch_123", false],
				["discovery", undefined, true],
			]);
			expect(blocked).toEqual([]);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await session?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	60_000,
);
