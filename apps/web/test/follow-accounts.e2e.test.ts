import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { runScenario } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

setDefaultTimeout(180_000);

// Followed accounts (#1650) in a real window: a fake YouTube channel feed on this machine, a real daemon, its store and
// the page. Instagram is not connected in this daemon, so no Instagram call can happen; TikTok is never read.
const CHANNEL = "UCFixtureChannel00000001";
const ACCOUNT = `youtube:${CHANNEL}`;
const feedCalls: URL[] = [];
// days before now: the feed's videos are inside the period 둘러보기 starts with
const ago = (days: number) =>
	new Date(Date.now() - days * 86_400_000).toISOString();
const entries = Array.from({ length: 3 }, (_, i) => {
	const id = `feedvideo${String(i).padStart(2, "0")}`
		.slice(0, 11)
		.padEnd(11, "x");
	return `<entry><yt:videoId>${id}</yt:videoId><title>Fixture feed video ${i}</title><link rel="alternate" href="https://www.youtube.com/shorts/${id}"/><author><name>Fixture channel</name></author><published>${ago(3 - i)}</published><media:group><media:community><media:statistics views="${1000 + i}"/></media:community></media:group></entry>`;
}).join("");
let feedFails = false;
const fakeFeed = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(req) {
		const url = new URL(req.url);
		feedCalls.push(url);
		if (feedFails) return new Response("down", { status: 503 });
		return new Response(
			`<feed xmlns:yt="y" xmlns:media="m" xmlns="a"><yt:channelId>${CHANNEL.slice(2)}</yt:channelId><title>Fixture channel</title>${entries}</feed>`,
		);
	},
});

browserTest(
	"followed accounts: follow YouTube, Instagram and TikTok, read the feed, no Instagram call, unfollow",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "follow-ui."));
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				YOUTUBE_DATA_API_KEY: "",
				FISHCUT_API_BASE_YOUTUBE_CHANNEL_FEED: `http://127.0.0.1:${fakeFeed.port}`,
			},
		});
		try {
			const report = await runScenario({
				name: "follow-accounts",
				url: `${await daemon.launchUrl()}#/library`,
				daemon,
				outDir: process.env.FISHCUT_E2E_OUT ?? join(tmp, "shots"),
				viewport: { width: 1440, height: 960 },
				steps: [
					{
						id: "follow-youtube",
						async run({ page }) {
							// the cards ask i.ytimg.com for thumbnails of fixture ids: answer them here, never from the real CDN
							await page.route("https://i.ytimg.com/**", (route) =>
								route.fulfill({
									status: 200,
									contentType: "image/png",
									body: Buffer.from(
										"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
										"base64",
									),
								}),
							);
							await page.getByTestId("nav-references").click();
							await page.getByTestId("group-follow").click();
							await page.getByTestId("references-no-account").waitFor();
							const input = page.getByTestId("references-input");
							await input.fill(`https://www.youtube.com/channel/${CHANNEL}`);
							const send = page.getByTestId("references-send");
							expect(await send.textContent()).toBe("팔로우");
							await send.click();
							await page.getByTestId(`follow-account-${ACCOUNT}`).waitFor();
							expect(feedCalls).toHaveLength(1);
							expect(feedCalls[0]?.searchParams.get("channel_id")).toBe(
								CHANNEL,
							);
							// the account is picked and its three videos are cards, the most played first
							const cards = page.getByTestId("post-card");
							await until(
								async () => (await cards.count()) === 3,
								"three feed videos as cards",
								15_000,
							);
							const first = (await cards.first().textContent()) ?? "";
							expect(first).toContain("Fixture feed video 2");
							expect(first).toContain("1,002회");
							expect(first).not.toContain("외부 관측");
							const hint = await cards
								.first()
								.locator("strong")
								.getAttribute("title");
							expect(hint).toContain("1,002");
							expect(hint).toContain("YouTube 피드");
							expect(
								await page.getByTestId(`follow-read-${ACCOUNT}`).textContent(),
							).toContain("새 영상 3개");
							expect(
								await page
									.getByTestId(`follow-open-${ACCOUNT}`)
									.getAttribute("href"),
							).toBe(`https://www.youtube.com/channel/${CHANNEL}`);
							return "YouTube account registered by its channel link: the feed was read once, three Shorts arrived with the feed's name on their number";
						},
					},
					{
						id: "refresh-youtube",
						async run({ page }) {
							await page.getByTestId(`follow-refresh-${ACCOUNT}`).click();
							await page
								.getByTestId("references-notice")
								.getByText("새로 고쳤습니다. 새 영상 0개")
								.waitFor();
							expect(feedCalls).toHaveLength(2);
							expect(await page.getByTestId("post-card").count()).toBe(3);
							return "Refresh reads the feed again and announces nothing new";
						},
					},
					{
						id: "instagram-and-tiktok",
						async run({ page }) {
							const input = page.getByTestId("references-input");
							const send = page.getByTestId("references-send");
							await input.fill("https://www.instagram.com/fixture_channel/");
							await send.click();
							const line = page.getByTestId("references-account");
							const refresh = page.getByTestId(
								"follow-refresh-instagram:fixture_channel",
							);
							await refresh.waitFor();
							expect(await refresh.textContent()).toContain(
								"Instagram 1회 호출",
							);
							// no Instagram connection in this daemon: the button is off and says why
							expect(await refresh.isDisabled()).toBe(true);
							await page
								.getByText("Instagram 연결이 필요합니다", { exact: false })
								.first()
								.waitFor();
							await input.fill("https://www.tiktok.com/@fixture_channel");
							await send.click();
							await page
								.getByTestId("follow-refresh-tiktok:fixture_channel")
								.waitFor();
							expect(await line.textContent()).toContain("아직 확인하지 않음");
							expect(
								await page
									.getByTestId("follow-open-tiktok:fixture_channel")
									.getAttribute("href"),
							).toBe("https://www.tiktok.com/@fixture_channel");
							await page
								.getByTestId("follow-refresh-tiktok:fixture_channel")
								.click();
							await until(
								async () =>
									(await line.textContent())?.includes(
										"마지막으로 직접 확인함",
									) ?? false,
								"TikTok marked checked",
								15_000,
							);
							// still only the two feed reads: nothing else went out
							expect(feedCalls).toHaveLength(2);
							const accounts = (await daemon.json(
								"/api/discover/accounts",
							)) as {
								accounts: { id: string; checked_at: string | null }[];
							};
							expect(accounts.accounts.map((a) => a.id).sort()).toEqual(
								[
									ACCOUNT,
									"instagram:fixture_channel",
									"tiktok:fixture_channel",
								].sort(),
							);
							expect(
								accounts.accounts.find((a) => a.id.startsWith("instagram"))
									?.checked_at,
							).toBeNull();
							return "Instagram is registered without a call and its refresh is off without a connection; TikTok shows its open link and takes a hand-made check";
						},
					},
					{
						id: "bad-link-and-reload",
						async run({ page }) {
							await page
								.getByTestId("references-input")
								.fill("https://www.youtube.com/c/fixture");
							await page.getByTestId("references-send").click();
							await page
								.getByTestId("references-refused")
								.getByText(/채널 링크/)
								.waitFor();
							await page.reload();
							await page.getByTestId("group-follow").click();
							await page.getByTestId(`follow-account-${ACCOUNT}`).waitFor();
							return "A link that cannot be followed says why; the accounts survive a reload";
						},
					},
					{
						id: "read-error-color",
						async run({ page, expectErrors }) {
							// the daemon answers a failed read with a 502: the account's line must show it in the error color
							expectErrors(
								(e) =>
									e.startsWith("http 502: /api/discover/accounts/") ||
									e.startsWith(
										"console: Failed to load resource: the server responded with a status of 502",
									),
							);
							feedFails = true;
							await page.getByTestId(`follow-account-${ACCOUNT}`).click();
							await page.getByTestId(`follow-refresh-${ACCOUNT}`).click();
							await page
								.getByTestId("references-account")
								.getByRole("alert")
								.waitFor();
							const colors = await page.evaluate((account) => {
								const color = (el: Element) => getComputedStyle(el).color;
								const probe = document.createElement("i");
								probe.style.color = "var(--err)";
								document.body.append(probe);
								const err = color(probe);
								probe.remove();
								const line = document.querySelector(
									`[data-testid="references-account"]`,
								);
								return {
									err,
									alert: color(
										line?.querySelector('[role="alert"]') as Element,
									),
									read: color(
										line?.querySelector(
											`[data-testid="follow-read-${account}"]`,
										) as Element,
									),
								};
							}, ACCOUNT);
							feedFails = false;
							expect(colors.alert).toBe(colors.err);
							expect(colors.alert).not.toBe(colors.read);
							return "A failed read shows its reason in the account's line in the error color, not the muted one";
						},
					},
					{
						id: "unfollow",
						async run({ page }) {
							await page.getByTestId(`follow-remove-${ACCOUNT}`).click();
							await until(
								async () =>
									(await page
										.getByTestId(`follow-account-${ACCOUNT}`)
										.count()) === 0,
								"the YouTube account is gone",
								15_000,
							);
							await until(
								async () => (await page.getByTestId("post-card").count()) === 0,
								"its videos are gone",
								15_000,
							);
							return "Unfollow removes the account and its unsaved candidates";
						},
					},
					{
						id: "responsive",
						async run({ page }) {
							await page.setViewportSize({ width: 800, height: 800 });
							expect(
								await page.evaluate(
									() => document.documentElement.scrollWidth <= innerWidth,
								),
							).toBe(true);
							await page.evaluate(
								() => (document.documentElement.dataset.theme = "dark"),
							);
							return "800px layout has no document overflow; dark theme rendered";
						},
					},
				],
			});
			console.log(JSON.stringify(report));
			expect(report.status, JSON.stringify(report)).toBe("pass");
		} finally {
			await daemon.stop();
			fakeFeed.stop(true);
		}
	},
);
