// The publishing scenario (#947 row 38; glossary 게시) on a real daemon and a real headless Chromium. The daemon runs against
// a fake platform server only (FISHCUT_API_FAKE_ONLY=1), with fake app clients and a throwaway keychain service. Before the
// browser opens, the run connects a YouTube channel, uploads a fixture file once (through the daemon's own routes, the way the
// CLI does), then the settings are read:
//   publish-connect:    the settings list the connected channel and the apps' state; no token or secret is on the page
//   publish-upload:     the publish record of the upload is listed as finished, with its link
//   publish-built-in-app: YouTube says it uses the built-in app client (no own app in this daemon) while TikTok uses its
//                       own, the advanced setting shows the own-app command, and 연결 in the settings opens the sign-in
//                       with the built-in client id and connects (#1120)
//   publish-auth-relay: Instagram (no own app here) says it uses the built-in app client through the auth relay, and 연결
//                       opens the relay's address; the sign-in comes back to the daemon with no paste field (#1121)
//   publish-tiktok-profile: TikTok (own app here) connects from the settings with the profile permission; its channel line shows
//                       the bio, the 인증 배지 and a profile link that opens tiktok.com in a new tab, view only (#1871)
//   publish-disconnect: in a browser tab 연결 해제 on a channel shows the CLI command (the daemon disconnects on its socket
//                       only); once the person ran it, 다시 읽기 drops the channel (#1126). The settings dialog's 게시
//                       section is captured light and dark here, with channels and records in it
// The normal view of the 게시 section shows no developer text (no key NAME, no terminal command): those are under 고급 설정.
// Judgements read the page. publishing.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import type { RecordingBrowser } from "../../../packages/core/publishing/test/recording-browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";

export interface PublishingScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
	/** Token and secret values anywhere in this run; none may appear on the page. */
	secrets: readonly string[];
	/** The project folder with an exports/short.mp4 in it. */
	projectFolder: string;
	/** The fake service's sign-in address follows (the "browser" of the person who says yes). */
	browse: (authorizeUrl: string) => Promise<void>;
	/** The addresses the daemon opened in the "browser" (FISHCUT_BROWSER). */
	opened: RecordingBrowser;
	/** The client id of the daemon's built-in YouTube app client. */
	builtInClientId: string;
}

// biome-ignore lint/suspicious/noExplicitAny: answers of the daemon, read by the test
type Json = { [key: string]: any };

const post = (d: DaemonSession, path: string, body: object): Promise<Json> =>
	d.socketJson(path, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	}) as Promise<Json>;

async function finished(d: DaemonSession, id: string): Promise<Json> {
	for (let i = 0; i < 120; i++) {
		const a = (await d.socketJson(`/api/jobs/${id}?wait=5`)) as Json;
		if (["done", "failed", "canceled"].includes(a.job.status)) return a.job;
	}
	throw new Error(`job ${id} did not finish`);
}

/** Everything the page shows is made here: a connection and an upload over the daemon's socket. */
export async function preparePublishing(
	o: PublishingScenarioOptions,
): Promise<void> {
	const d = o.daemon;
	const c = await post(d, "/api/publishing/connect", {
		platform: "youtube",
		name: "Main",
	});
	await o.browse(c.connection.authorizeUrl);
	for (let i = 0; i < 100; i++) {
		const s = (await d.socketJson(
			`/api/publishing/connections/${c.connection.id}`,
		)) as Json;
		if (s.connection.status === "connected") break;
		assert.notEqual(s.connection.status, "failed", "the connection failed");
		await Bun.sleep(50);
	}
	const opened = await post(d, "/api/projects/open", {
		path: o.projectFolder,
		create: true,
		name: "Publish",
	});
	const params = {
		channel: "Main",
		title: "UI short",
		description: "Words.",
		tags: ["a"],
	};
	const review = await post(d, `/api/projects/${opened.project.id}/jobs`, {
		type: "publish.review",
		params,
	});
	const reviewed = await finished(d, review.job.id);
	assert.equal(reviewed.status, "done", String(reviewed.error));
	const upload = await post(d, `/api/projects/${opened.project.id}/jobs`, {
		type: "publish.upload",
		params: { ...params, approval: reviewed.result.approval },
	});
	const sent = await finished(d, upload.job.id);
	assert.equal(sent.status, "done", String(sent.error));
}

// 48cd3f917: signing in and selecting a channel are separate user actions. Only the explicit choice completes the flow.
async function checkInstagramChoices(page: import("playwright").Page) {
	const row = page.getByTestId("publishing-platform-instagram");
	const startPath = "**/api/publishing/connect";
	const finishPath = "**/api/publishing/connections/fixture-choice/complete";
	const pasted = "https://example.invalid/completed-sign-in";
	const publications: string[] = [];
	let refreshes = 0;
	const observe = (request: import("playwright").Request) => {
		if (
			request.method() === "GET" &&
			new URL(request.url()).pathname === "/api/publishing"
		)
			refreshes++;
		if (
			request.method() === "POST" &&
			/\/jobs$/.test(new URL(request.url()).pathname)
		)
			publications.push(request.url());
	};
	page.on("request", observe);
	try {
		for (const [count, chosen] of [
			[2, 0],
			[3, 1],
			[3, 2],
		] as const) {
			const choices = Array.from({ length: count }, (_, i) => ({
				igUserId: `account-${count}-${i}`,
				username: `Studio ${i + 1}`,
				pageName: `Page ${i + 1}`,
			}));
			const connection = {
				id: "fixture-choice",
				platform: "instagram",
				paste: true,
			};
			const priorRefreshes = refreshes;
			const starts: object[] = [];
			const finishes: object[] = [];
			await page.route(startPath, (route) => {
				starts.push(route.request().postDataJSON());
				return route.fulfill({
					json: { ok: true, connection: { ...connection, status: "waiting" } },
				});
			});
			await page.route(finishPath, (route) => {
				const body = route.request().postDataJSON();
				finishes.push(body);
				const response = body.ig_user_id
					? { ...connection, status: "connected" }
					: { ...connection, status: "choose", choices };
				return route.fulfill({ json: { ok: true, connection: response } });
			});
			try {
				await row.getByTestId("publish-connect-instagram").click();
				const complete = row.getByTestId("publish-ig-complete");
				await complete.waitFor();
				assert.deepEqual(starts, [{ platform: "instagram" }]);
				assert.equal(await complete.isDisabled(), true);
				assert.equal(
					await row.locator("[data-testid^=publish-ig-pick-]").count(),
					0,
				);
				await row.getByTestId("publish-ig-paste").fill(pasted);
				assert.deepEqual(finishes, []);
				await complete.click();
				const picks = row.locator("[data-testid^=publish-ig-pick-]");
				await picks.first().waitFor();
				assert.deepEqual(
					await picks.allTextContents(),
					choices.map((choice) => choice.username),
				);
				assert.deepEqual(finishes, [{ pasted }]);
				assert.equal(
					refreshes,
					priorRefreshes,
					"account choice still awaits the person",
				);
				const id = choices[chosen]?.igUserId;
				assert.ok(id);
				const refreshed = page.waitForResponse(
					(response) =>
						new URL(response.url()).pathname === "/api/publishing" &&
						response.request().method() === "GET",
				);
				await row.getByTestId(`publish-ig-pick-${id}`).click();
				await refreshed;
				assert.equal(
					refreshes,
					priorRefreshes + 1,
					"the saved account list refreshes once",
				);
				await picks.first().waitFor({ state: "detached" });
				assert.deepEqual(finishes, [{ pasted }, { pasted, ig_user_id: id }]);
				assert.equal(await row.getByTestId("publish-connect-error").count(), 0);
			} finally {
				await page.unroute(startPath);
				await page.unroute(finishPath);
			}
		}
		assert.deepEqual(publications, []);
	} finally {
		page.off("request", observe);
	}
}

export async function runPublishingScenario(
	o: PublishingScenarioOptions,
): Promise<ScenarioReport> {
	const open = async (page: import("playwright").Page) => {
		await page.getByTestId("projects-page").waitFor();
		await page.getByTestId("app-settings").click();
		await page.getByTestId("settings-section-publishing").click();
		await page.getByTestId("publishing").waitFor();
	};
	/** Connected accounts on a service's row of the 게시 section. */
	const connectedOn = (page: import("playwright").Page, platform: string) =>
		page
			.getByTestId(`publishing-platform-${platform}`)
			.locator("[data-testid^=publishing-channel-][data-connected=true]")
			.count();
	/** Waits until the sign-in finished: the row says nothing more (the account line is the answer) and lists it connected. */
	const signedIn = async (
		page: import("playwright").Page,
		platform: string,
	) => {
		const row = page.getByTestId(`publishing-platform-${platform}`);
		await row
			.getByTestId("publish-connect-opened")
			.waitFor({ state: "detached" });
		assert.equal(await row.getByTestId("publish-connect-error").count(), 0);
		for (let i = 0; i < 50 && (await connectedOn(page, platform)) === 0; i++)
			await page.waitForTimeout(100);
		assert.ok((await connectedOn(page, platform)) > 0, "no connected account");
	};
	const clean = async (page: import("playwright").Page) => {
		const html = await page.content();
		for (const s of o.secrets)
			assert.ok(!html.includes(s), "the page holds a token or a secret");
	};
	return runScenario({
		name: "publishing",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "publish-connect",
				async run(ctx) {
					const { page } = ctx;
					await open(page);
					const youtube = page.getByTestId("publishing-platform-youtube");
					const main = youtube
						.locator("[data-testid^=publishing-channel-]")
						.filter({ hasText: "Main" });
					await main.first().waitFor();
					assert.equal(
						await main.first().getAttribute("data-connected"),
						"true",
					);
					assert.match(
						(await main.first().textContent()) ?? "",
						/Fake Channel.*Main.*연결됨/,
					);
					assert.equal(await youtube.getAttribute("data-connected"), "true");
					// the normal view says nothing for developers: no key name, no terminal command, no app client
					const shown = await page.getByTestId("publishing").innerText();
					for (const dev of [
						"FISHCUT_",
						"./fishcut",
						"터미널",
						"앱 클라이언트로 연결",
					])
						assert.ok(!shown.includes(dev), `the normal view shows "${dev}"`);
					assert.equal(
						await page
							.getByTestId("publishing-app-youtube")
							.getAttribute("data-configured"),
						"true",
					);
					// the YouTube terms (#1243): the ToS and the Google privacy links beside 연결, then the privacy policy
					const terms = page.getByTestId("publishing-youtube-terms");
					assert.equal(
						await terms
							.getByRole("link", { name: "YouTube 서비스 약관" })
							.getAttribute("href"),
						"https://www.youtube.com/t/terms",
					);
					assert.equal(
						await terms
							.getByRole("link", { name: "Google 개인정보처리방침" })
							.getAttribute("href"),
						"https://policies.google.com/privacy",
					);
					assert.equal(
						await page
							.getByTestId("publishing-platform-instagram")
							.getByTestId("publishing-youtube-terms")
							.count(),
						0,
					);
					for (const theme of ["light", "dark"] as const) {
						await page.emulateMedia({ colorScheme: theme });
						await page.waitForTimeout(300);
						await terms.scrollIntoViewIfNeeded();
						await ctx.shot(`youtube-terms-publishing-${theme}.png`);
					}
					await terms
						.getByRole("button", { name: "Fishcut 개인정보 처리방침" })
						.click();
					const policy = page.getByTestId("privacy-policy");
					await policy.waitFor();
					assert.equal(
						await policy
							.getByRole("link", { name: "Google 계정의 앱 권한 페이지" })
							.getAttribute("href"),
						"https://security.google.com/settings/security/permissions",
					);
					assert.match(await policy.innerText(), /YouTube API Services/);
					assert.equal(
						await policy
							.getByRole("link", { name: "Google 개인정보처리방침" })
							.getAttribute("href"),
						"https://policies.google.com/privacy",
					);
					for (const theme of ["light", "dark"] as const) {
						await page.emulateMedia({ colorScheme: theme });
						await page.waitForTimeout(300);
						await ctx.shot(`privacy-policy-${theme}.png`);
					}
					// the YouTube Data API key: the dialog that takes it shows the terms
					await page.getByTestId("settings-section-keys").click();
					await page.getByTestId("api-keys-add").click();
					await page.getByTestId("menu-item-YOUTUBE_DATA_API_KEY").click();
					const keyTerms = page.getByTestId(
						"api-key-YOUTUBE_DATA_API_KEY-youtube-terms",
					);
					await keyTerms.waitFor();
					assert.match(
						await keyTerms.innerText(),
						/YouTube 서비스 약관과 Fishcut 개인정보 처리방침에 동의하는 것입니다\./,
					);
					assert.equal(
						await keyTerms
							.getByRole("link", { name: "YouTube 서비스 약관" })
							.getAttribute("href"),
						"https://www.youtube.com/t/terms",
					);
					for (const theme of ["light", "dark"] as const) {
						await page.emulateMedia({ colorScheme: theme });
						await page.waitForTimeout(300);
						await keyTerms.scrollIntoViewIfNeeded();
						await ctx.shot(`youtube-terms-key-${theme}.png`);
					}
					await page.emulateMedia({ colorScheme: "light" });
					await page.keyboard.press("Escape");
					await page
						.getByTestId("api-key-YOUTUBE_DATA_API_KEY-dialog")
						.waitFor({ state: "detached" });
					await page.getByTestId("settings-section-publishing").click();
					await page.getByTestId("publishing").waitFor();
					await clean(page);
					return "the 게시 section shows the YouTube terms and Google privacy links beside YouTube's 연결 (not on Instagram), the link opens the privacy policy with the Google permissions link, the dialog of the YouTube Data API key shows the terms; light and dark captured. The 게시 section lists YouTube with its connected account Fake Channel (channel Main, 연결됨) on the service's row, the apps' state sits under 고급 설정, the normal view shows no key name or terminal command; no token or secret on the page";
				},
			},
			{
				id: "publish-upload",
				async run(ctx) {
					const { page } = ctx;
					const record = page
						.locator("[data-testid^=publishing-record-]")
						.filter({ hasText: "UI short" });
					await record.first().waitFor();
					assert.equal(
						await record.first().getAttribute("data-status"),
						"complete",
					);
					assert.match((await record.first().textContent()) ?? "", /끝남/);
					assert.equal(
						await record.first().locator("a").getAttribute("href"),
						"https://www.youtube.com/watch?v=vid123456789",
					);
					await clean(page);
					return "the settings list the upload as a finished publish record with its link";
				},
			},
			{
				id: "publish-built-in-app",
				async run(ctx) {
					const { page } = ctx;
					await page
						.getByTestId("publishing-advanced")
						.locator("summary")
						.click();
					const youtube = page.getByTestId("publishing-app-youtube");
					assert.equal(await youtube.getAttribute("data-source"), "built-in");
					assert.match(
						(await youtube.textContent()) ?? "",
						/내장 앱 클라이언트/,
					);
					assert.equal(
						await page
							.getByTestId("publishing-app-tiktok")
							.getAttribute("data-source"),
						"own",
					);
					// the app secrets moved here from the API 키 section
					await page
						.getByTestId("publishing-advanced")
						.getByTestId("api-key-FISHCUT_YOUTUBE_CLIENT_SECRET")
						.waitFor();
					assert.match(
						(await page
							.getByTestId("publishing-own-youtube-command")
							.textContent()) ?? "",
						/publish app import-google --file/,
					);
					const before = o.opened.opened().length;
					await page
						.getByTestId("publishing")
						.getByTestId("publish-connect-youtube")
						.click();
					await page.getByTestId("publish-connect-opened").waitFor();
					const href = await o.opened.next(before);
					assert.equal(
						new URL(href).searchParams.get("client_id"),
						o.builtInClientId,
					);
					await o.browse(href);
					await signedIn(page, "youtube");
					await clean(page);
					return "YouTube uses the built-in app client (TikTok its own), the advanced setting shows the own-app command, and 연결 in the settings opened the sign-in with the built-in client id and connected; no token or secret on the page";
				},
			},
			{
				id: "publish-auth-relay",
				async run(ctx) {
					const { page } = ctx;
					const instagram = page.getByTestId("publishing-app-instagram");
					assert.equal(await instagram.getAttribute("data-source"), "built-in");
					assert.match((await instagram.textContent()) ?? "", /인증 중계 서버/);
					const before = o.opened.opened().length;
					const had = await connectedOn(page, "instagram");
					await page
						.getByTestId("publishing")
						.getByTestId("publish-connect-instagram")
						.click();
					await page.getByTestId("publish-connect-opened").waitFor();
					assert.equal(await page.getByTestId("publish-ig-paste").count(), 0);
					const href = await o.opened.next(before);
					assert.match(new URL(href).pathname, /^\/v1\/instagram\/authorize$/);
					// the person's browser follows the relay, the consent and the relay's callback to the daemon
					await fetch(href);
					await signedIn(page, "instagram");
					assert.equal(await connectedOn(page, "instagram"), had + 1);
					await checkInstagramChoices(page);
					await clean(page);
					return "Instagram uses the built-in app client through the auth relay; 연결 opened the relay's address and the sign-in came back by itself (no paste field). For own-app choices the settings wait for the selected account before refreshing, with no publish job";
				},
			},
			{
				id: "publish-tiktok-profile",
				async run(ctx) {
					const { page } = ctx;
					const before = o.opened.opened().length;
					const had = await connectedOn(page, "tiktok");
					await page
						.getByTestId("publishing")
						.getByTestId("publish-connect-tiktok")
						.click();
					await page.getByTestId("publish-connect-opened").waitFor();
					const href = await o.opened.next(before);
					assert.match(
						new URL(href).searchParams.get("scope") ?? "",
						/(^|,)user\.info\.profile(,|$)/,
					);
					await o.browse(href);
					await signedIn(page, "tiktok");
					assert.equal(await connectedOn(page, "tiktok"), had + 1);
					const line = page
						.getByTestId("publishing-platform-tiktok")
						.locator("[data-testid^=publishing-channel-][data-connected=true]")
						.first();
					const id = (await line.getAttribute("data-testid")) ?? "";
					assert.match(
						(await page.getByTestId(`${id}-bio`).textContent()) ?? "",
						/한국어 숏폼 해커하우스 TikTok/,
					);
					assert.equal(await page.getByTestId(`${id}-verified`).count(), 1);
					const link = page.getByTestId(`${id}-link`);
					assert.equal(
						await link.getAttribute("href"),
						"https://www.tiktok.com/@fakehacker",
					);
					assert.equal(await link.getAttribute("target"), "_blank");
					assert.match((await link.getAttribute("rel")) ?? "", /noopener/);
					// view only: nothing in the profile block takes input, and the custom-scheme deep link is nowhere on the page
					assert.equal(
						await page
							.getByTestId(`${id}-profile`)
							.locator("input,textarea,button")
							.count(),
						0,
					);
					assert.ok(!(await page.content()).includes("snssdk"));
					await clean(page);
					await line.scrollIntoViewIfNeeded();
					for (const theme of ["light", "dark"] as const) {
						await page.emulateMedia({ colorScheme: theme });
						await page.waitForTimeout(300);
						await ctx.shot(`settings-publishing-tiktok-profile-${theme}.png`);
					}
					await page.emulateMedia({ colorScheme: "light" });
					return "TikTok connected from the settings with user.info.profile in the sign-in; its channel line shows the bio, the 인증 배지 and a profile link that opens tiktok.com in a new tab, with no input in the block and no deep link on the page";
				},
			},
			{
				id: "publish-exposure-check",
				async run(ctx) {
					const { page } = ctx;
					const line = page
						.getByTestId("publishing-platform-instagram")
						.locator("[data-testid^=publishing-channel-][data-connected=true]")
						.first();
					const id = await line.getAttribute("data-testid");
					const check = page.getByTestId(`${id}-exposure`);
					const date = page.getByTestId(`${id}-exposure-date`);
					const done = page.getByTestId(`${id}-exposure-done`);
					assert.equal(await date.textContent(), "확인한 적 없음");
					assert.equal(await done.isVisible(), false);
					await check.locator("summary").click();
					assert.match((await check.textContent()) ?? "", /Website embeds/);
					await done.click();
					await page.waitForFunction(
						(t) =>
							document
								.querySelector(`[data-testid="${t}"]`)
								?.textContent?.endsWith("에 확인함"),
						`${id}-exposure-date`,
					);
					// only Instagram has items
					for (const p of ["youtube", "tiktok"])
						assert.equal(
							await page
								.getByTestId(`publishing-platform-${p}`)
								.locator(".channel-exposure")
								.count(),
							0,
						);
					await clean(page);
					await line.scrollIntoViewIfNeeded();
					for (const theme of ["light", "dark"] as const) {
						await page.emulateMedia({ colorScheme: theme });
						await page.waitForTimeout(300);
						await ctx.shot(`settings-publishing-exposure-${theme}.png`);
					}
					await page.emulateMedia({ colorScheme: "light" });
					return "the Instagram channel's 노출 점검 opens to the settings and their paths, 확인함 keeps the day on the line, and YouTube and TikTok have none";
				},
			},
			{
				id: "publish-disconnect",
				async run(ctx) {
					const { page } = ctx;
					const { channels } = (await o.daemon.socketJson(
						"/api/publishing",
					)) as {
						channels: {
							id: string;
							name: string;
							platform: string;
							connected: boolean;
						}[];
					};
					const channel = channels.find(
						(item) =>
							item.platform === "youtube" &&
							item.name === "Main" &&
							item.connected,
					);
					assert.ok(channel, "the synthetic Main channel is connected");
					const testId = `publishing-channel-${channel.id}`;
					const command = `./fishcut publish disconnect ${channel.id}`;
					const path = `/api/publishing/channels/${encodeURIComponent(channel.id)}/disconnect`;
					const row = page.getByTestId(testId);
					await row.waitFor();
					// a browser tab cannot disconnect: 연결 해제 shows the command (the daemon refuses it on the port)
					await page.getByTestId(`${testId}-disconnect`).click();
					assert.equal(
						await page.getByTestId(`${testId}-command`).textContent(),
						command,
					);
					await assert.rejects(
						o.daemon.json(path, {
							method: "POST",
						}),
						/403/,
					);
					// the person runs it: the CLI disconnects over the socket; 다시 읽기 drops the channel
					await o.daemon.socketJson(path, { method: "POST" });
					await page.getByTestId(`${testId}-refresh`).click();
					await row.waitFor({ state: "detached" });
					await clean(page);
					// the section as the person sees it, light and dark (고급 설정 closed)
					const advanced = page.getByTestId("publishing-advanced");
					if (await advanced.evaluate((d) => (d as HTMLDetailsElement).open))
						await advanced.locator("summary").click();
					await page.getByTestId("settings-content").evaluate((el) => {
						el.scrollTop = 0;
					});
					for (const theme of ["light", "dark"] as const) {
						await page.emulateMedia({ colorScheme: theme });
						await page.waitForTimeout(300);
						await ctx.shot(`settings-publishing-${theme}.png`);
					}
					await advanced.locator("summary").click();
					for (const theme of ["light", "dark"] as const) {
						await page.emulateMedia({ colorScheme: theme });
						await page.waitForTimeout(300);
						await advanced.evaluate((el) => el.scrollIntoView());
						await ctx.shot(`settings-publishing-advanced-${theme}.png`);
					}
					await page.emulateMedia({ colorScheme: "light" });
					return `browser tab: 연결 해제 on YouTube's Main shows ${command} and the port refuses it (403); after the socket disconnect 다시 읽기 drops the channel; no token or secret on the page`;
				},
			},
		],
	});
}
