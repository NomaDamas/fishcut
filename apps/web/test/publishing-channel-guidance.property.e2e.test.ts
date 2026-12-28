// proof: heavy browser
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import type { daemon as webApi } from "../src/shared/api/daemon.ts";
import { openEditorPage, pickChannel } from "./edit-helpers.ts";

// 88e332093: the command shown to a person belongs to the selected channel, even when labels repeat.
browserTest(
	"the editor selection and the settings row show the same disconnect command for each channel",
	async () => {
		const service = `fishcut-test-channel-guidance-${crypto.randomUUID()}`;
		const root = mkdtempSync(join(tmpdir(), "fc-channel-command."));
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
					FISHCUT_KEYCHAIN_SERVICE: service,
				},
			});
			const platforms = ["youtube", "instagram", "tiktok"] as const;
			const channels = platforms.flatMap((platform, p) =>
				[0, 1].map((i) => ({
					id: `ch_${(p * 2 + i + 10).toString(16).padStart(12, "0")}`,
					platform,
					name: "공방 Studio",
					account: { id: `account-${p}-${i}`, title: `공방 ${i + 1}` },
					connected: true,
				})),
			);
			const state: Awaited<ReturnType<typeof webApi.publishing>> = {
				channels,
				apps: platforms.map((platform) => ({
					platform,
					configured: false,
					source: null,
					builtIn: false,
					own: false,
					relay: null,
					settings: [],
					secret: { name: "", present: false, source: null },
				})),
				drive: { connected: false, configured: false, folder: "" },
				records: [],
				metrics: {},
				keychain_service: service,
			};
			browser = await openBrowser({ outDir: join(root, "screens") });
			const { page } = browser;
			await browser.context.route("**/api/publishing", (route) =>
				route.fulfill({ json: { ...state, ok: true } }),
			);
			let picked: string | null = null;
			await browser.context.route(
				"**/api/projects/*/publishing/channel",
				(route) => {
					const body = route.request().postDataJSON() as {
						channel: string | null;
					} | null;
					if (body) picked = body.channel;
					return route.fulfill({
						json: {
							ok: true,
							picked: picked !== null,
							channel: picked,
							suggested: null,
							channels: channels.map(({ id, platform, name }) => ({
								id,
								platform,
								name,
								description: null,
								voice_preset: null,
							})),
						},
					});
				},
			);
			await page.addInitScript(() => {
				let copied = "";
				Object.defineProperty(navigator, "clipboard", {
					value: {
						writeText: async (text: string) => {
							copied = text;
						},
						readText: async () => copied,
					},
				});
			});
			await page.goto(await daemon.launchUrl());
			const editor = await openEditorPage(page, () =>
				page
					.locator(
						'.mac-start-card[data-frame="letterbox"][data-default="true"]',
					)
					.click(),
			);
			await editor.getByTestId("rail-publish").click();
			const guidance = editor
				.getByTestId("publish-disconnect-command")
				.locator("code");
			// Every pair includes switching within a platform (same label) and across platforms.
			for (const previous of channels) {
				for (const channel of channels) {
					await pickChannel(editor, previous.id);
					await pickChannel(editor, channel.id);
					expect(await guidance.innerText()).toBe(
						`./fishcut publish disconnect ${channel.id}`,
					);
				}
			}

			await page.goto(`${await daemon.launchUrl()}#/?settings=publishing`);
			for (const channel of channels) {
				const row = page
					.getByTestId(`publishing-platform-${channel.platform}`)
					.getByRole("listitem")
					.filter({ hasText: channel.account.title });
				await row
					.getByRole("button", { name: "연결 해제", exact: true })
					.click();
				const command = `./fishcut publish disconnect ${channel.id}`;
				expect(await row.locator("code").innerText()).toBe(command);
				await row.getByRole("button", { name: "복사", exact: true }).click();
				expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
					command,
				);
			}
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	60_000,
);
