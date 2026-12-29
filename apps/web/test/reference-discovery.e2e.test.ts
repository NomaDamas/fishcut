import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { runScenario } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { cli } from "./edit-helpers.ts";

setDefaultTimeout(180_000);

// A fake YouTube Data API v3 on this machine; the daemon, its key store, the persisted discovery store, the CLI and
// the UI are real. `q` picks the answer: "slow" never answers in time, "failure" is a rejected key, "quota" is the
// daily quota refusal.
const KEY = "fixture-key-value";
const calls: URL[] = [];
const fakeApi = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	async fetch(req) {
		const url = new URL(req.url);
		calls.push(url);
		if (url.searchParams.get("key") !== KEY)
			return Response.json(
				{ error: { code: 400, errors: [{ reason: "badRequest" }] } },
				{ status: 400 },
			);
		const q = url.searchParams.get("q") ?? "";
		if (url.pathname.endsWith("/search")) {
			if (q === "slow") await Bun.sleep(30_000);
			if (q === "failure")
				return Response.json(
					{ error: { code: 403, errors: [{ reason: "forbidden" }] } },
					{ status: 403 },
				);
			if (q === "quota")
				return Response.json(
					{ error: { code: 403, errors: [{ reason: "quotaExceeded" }] } },
					{ status: 403 },
				);
			return Response.json({
				items: [{ id: { kind: "youtube#video", videoId: "abcdefghijk" } }],
			});
		}
		// videos.list (search details and the key check)
		return Response.json({
			items: [
				{
					id: "abcdefghijk",
					snippet: {
						title: "Fixture reference",
						channelTitle: "Fixture channel",
						publishedAt: new Date().toISOString(),
					},
					statistics: { viewCount: "12345" },
					contentDetails: { duration: "PT25S" },
				},
			],
		});
	},
});
const API = `http://127.0.0.1:${fakeApi.port}/youtube/v3`;
/** The daemon keeps 5 s between two YouTube searches (YOUTUBE_SEARCH_INTERVAL_MS). */
const GAP_MS = 5_200;

browserTest(
	"reference discovery: key state, search, keeping, CLI import, cancellation, quota and a memo written outside the screen",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "discovery-ui."));
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				YOUTUBE_DATA_API_KEY: "",
				FISHCUT_TIKTOK_ADVERTISER_ID: "",
				TIKTOK_DISCOVERY_API_KEY: "",
				FISHCUT_API_BASE_YOUTUBE_DATA_API: API,
				FISHCUT_API_CHECK_URL_YOUTUBE_DATA_API_KEY: `${API}/videos?part=id&id=abcdefghijk`,
			},
		});
		let lastSearch = 0;
		const waitGap = async () => {
			const wait = lastSearch + GAP_MS - Date.now();
			if (wait > 0) await Bun.sleep(wait);
		};
		const send = (path: string, body: unknown) =>
			daemon.socketJson(path, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		const found = "search-found-youtube";
		try {
			const report = await runScenario({
				name: "reference-discovery",
				url: `${await daemon.launchUrl()}#/library`,
				daemon,
				outDir: process.env.FISHCUT_E2E_OUT ?? join(tmp, "shots"),
				viewport: { width: 1440, height: 960 },
				steps: [
					{
						id: "no-key",
						async run({ page, expectErrors }) {
							// the search without a key is refused by the daemon
							expectErrors((e) => e.includes("/api/discover/search"));
							await page.getByTestId("nav-references").click();
							const input = page.getByTestId("references-input");
							await input.fill("fixture");
							await input.press("Enter");
							await page.getByText("YouTube 키가 없습니다.").waitFor();
							// TikTok is not connected: the way to connect it is on the same page
							await page
								.getByTestId("references-connect")
								.getByRole("button", { name: "게시 설정" })
								.waitFor();
							await page.getByTestId("references-key-setting").click();
							await page.getByTestId("settings-view").waitFor();
							// the dialog that takes this key is open over the settings: Escape closes it, then the settings
							const keyDialog = page.getByTestId(
								"api-key-YOUTUBE_DATA_API_KEY-dialog",
							);
							await keyDialog.waitFor();
							await page.keyboard.press("Escape");
							await keyDialog.waitFor({ state: "detached" });
							await page.keyboard.press("Escape");
							// the person registers the key (the CLI path: the socket); the daemon checks it at once
							const saved = (await daemon.socketJson(
								"/api/keys/YOUTUBE_DATA_API_KEY",
								{
									method: "PUT",
									headers: { "content-type": "application/json" },
									body: JSON.stringify({ value: KEY }),
								},
							)) as { key: { last: { state: string } | null } };
							expect(saved.key.last?.state).toBe("connected");
							expect(
								calls.some(
									(u) =>
										u.pathname.endsWith("/videos") &&
										u.searchParams.get("part") === "id",
								),
							).toBe(true);
							await until(
								async () =>
									(
										(await daemon.json("/api/discover/providers")) as {
											providers: { state: string }[];
										}
									).providers[0]?.state === "ready",
								"the provider is ready once the key is checked",
								15_000,
							);
							await page.getByTestId("references-clear-search").click();
							return "No key: the search says so with a way to the key setting; the key check used videos.list";
						},
					},
					{
						id: "search",
						async run({ page }) {
							const input = page.getByTestId("references-input");
							await page.getByTestId("period-7").click();
							await input.fill("fixture");
							// Enter while a syllable is being composed ends the syllable only
							await input.dispatchEvent("compositionstart");
							await input.dispatchEvent("keydown", {
								key: "Enter",
								keyCode: 229,
								isComposing: true,
							});
							await page.waitForTimeout(300);
							expect(await page.getByTestId(found).count()).toBe(0);
							await input.dispatchEvent("compositionend");
							await input.press("Enter");
							lastSearch = Date.now();
							const card = page.getByTestId(found).getByTestId("post-card");
							await card.waitFor();
							const search = calls.find((u) => u.pathname.endsWith("/search"));
							expect(search?.searchParams.get("type")).toBe("video");
							expect(search?.searchParams.has("publishedAfter")).toBe(true);
							// the card says the short count; the exact number and who saw it are in its hint
							const words = (await card.textContent()) ?? "";
							expect(words).toContain("Fixture reference");
							expect(words).toContain("1.2만회");
							expect(words).not.toContain("외부 관측");
							expect(words).not.toContain("확인 안 됨");
							const hint = await card.locator("strong").getAttribute("title");
							expect(hint).toContain("12,345");
							expect(hint).toContain("YouTube");
							await page
								.getByTestId(found)
								.getByText("담지 않은 영상은 7일 뒤 사라집니다.")
								.waitFor();
							const searches = (await daemon.json(
								"/api/discover/searches",
							)) as { searches: { period: string }[] };
							expect(searches.searches.at(-1)?.period).toBe("week");
							// a search that was taken is not offered again over the same period
							expect(await page.getByTestId("search-again").count()).toBe(0);
							// pressed again over another period: the daemon takes it, and the part says the new one
							await waitGap();
							await page.getByTestId("period-30").click();
							await page.getByTestId("search-again").click();
							lastSearch = Date.now();
							await until(
								async () =>
									(
										await page.getByTestId(found).locator("h2").innerText()
									).includes("최근 30일"),
								"searched again",
							);
							await card.waitFor();
							return "YouTube Data API fixture: search.list then videos.list in the screen's period; no external access";
						},
					},
					{
						id: "keep",
						async run({ page }) {
							const keep = page.getByTestId(found).getByTestId("card-keep");
							await keep.click();
							await until(
								async () =>
									(await keep.getAttribute("aria-label")) === "보관함에서 빼기",
								"kept",
							);
							// the settings leave this page as it is
							const before = await page
								.getByTestId("references-page")
								.elementHandle();
							await page.keyboard.press("Meta+,");
							await page.getByTestId("settings-view").waitFor();
							await page.keyboard.press("Escape");
							expect(await before?.evaluate((el) => el.isConnected)).toBe(true);
							await page.reload();
							await page.getByTestId("references-shelf").click();
							const card = page.getByTestId("shelf-card");
							await card.waitFor();
							expect((await card.textContent()) ?? "").toContain(
								"Fixture reference",
							);
							await card.getByTestId("card-keep").click();
							await page.getByTestId("shelf-empty").waitFor();
							const saved = (await daemon.json("/api/discover/saved")) as {
								candidates: unknown[];
							};
							expect(saved.candidates.length).toBe(0);
							await page.getByTestId("references-browse").click();
							return "kept from a search, still there after a reload, taken out again from 보관함";
						},
					},
					{
						id: "cli-import",
						async run({ page }) {
							// an imported link has no publish day: only the whole period holds it
							await page.getByTestId("period-all").click();
							const r = await cli(daemon, [
								"discover",
								"import",
								"https://www.instagram.com/reel/Fixture123/",
								"--params",
								JSON.stringify({ title: "CLI fixture" }),
								"--json",
							]);
							expect(r.code, r.stderr || r.stdout).toBe(0);
							const cards = page.getByTestId("post-card");
							await until(
								async () =>
									(await cards.filter({ hasText: "CLI fixture" }).count()) ===
									1,
								"the imported link with nothing pressed",
								30_000,
							);
							// an agent's own numbers for a YouTube result never take the service's place
							const agent = await cli(daemon, [
								"discover",
								"import",
								"https://www.youtube.com/watch?v=abcdefghijk",
								"--params",
								JSON.stringify({
									metrics: { views: 777, observed_at: "2026-11-14T00:00:00Z" },
									evidence: {
										source: "agent research",
										observed_at: "2026-11-14T00:00:00Z",
									},
								}),
								"--json",
							]);
							expect(agent.code, agent.stderr || agent.stdout).toBe(0);
							await page.reload();
							await page.getByTestId("period-all").click();
							const card = cards.filter({ hasText: "Fixture reference" });
							await card.waitFor();
							expect((await card.textContent()) ?? "").toContain("1.2만회");
							expect((await card.textContent()) ?? "").not.toContain("777");
							return "CLI import appeared with no reload; an agent observation of a YouTube result does not replace the API's number";
						},
					},
					{
						id: "memo-on-the-shelf",
						async run({ page }) {
							await send(
								"/api/discover/candidates/youtube%3Aabcdefghijk/save",
								{
									user_notes: "Keep this opening",
								},
							);
							await page.getByTestId("references-shelf").click();
							// saved outside the screen: it is read when the window is shown again
							await page.evaluate(() => {
								document.dispatchEvent(new Event("visibilitychange"));
							});
							await page
								.getByTestId("shelf-memo")
								.getByText("내 메모: Keep this opening")
								.waitFor();
							return "the 내 메모 saved outside the screen is on the kept card once the window is shown again";
						},
					},
					{
						id: "validation-cancel",
						async run({ page, expectErrors }) {
							expectErrors(
								(e) =>
									e.includes("discover") ||
									e.includes("429") ||
									e.includes("Failed to load resource"),
							);
							const input = page.getByTestId("references-input");
							const button = page.getByTestId("references-send");
							expect(await button.isDisabled()).toBe(true);
							const search = async (words: string) => {
								await input.fill(words);
								await input.press("Enter");
								await page.getByTestId(found).waitFor();
							};
							await waitGap();
							await search("slow");
							lastSearch = Date.now();
							// while it runs, its part shows the shape of the cards
							await page.getByTestId(found).getByTestId("skeleton").waitFor();
							await page.getByTestId("search-stop").click();
							await page.getByTestId(found).getByText("검색 멈춤").waitFor();
							// the daemon keeps a gap between two searches
							await search("failure");
							await page
								.getByTestId(found)
								.getByRole("alert")
								.filter({ hasText: "초 뒤 다시 검색" })
								.waitFor();
							await waitGap();
							await search("failure");
							lastSearch = Date.now();
							await page
								.getByTestId(found)
								.getByRole("alert")
								.filter({ hasText: "검색 실패" })
								.waitFor();
							// a quota refusal stops every search until the reset and says until when
							await waitGap();
							await search("quota");
							await page
								.getByTestId("references-youtube")
								.getByText(/검색 한도를 넘었습니다/)
								.waitFor();
							// and the search itself ends with its reason, not with shapes still waiting
							await page.getByTestId(found).getByRole("alert").waitFor();
							expect(await page.getByTestId("search-stop").count()).toBe(0);
							const providers = (await daemon.json(
								"/api/discover/providers",
							)) as { providers: { state: string; retry_at: string }[] };
							expect(providers.providers[0]?.state).toBe("cooldown");
							expect(
								Date.parse(providers.providers[0]?.retry_at ?? ""),
							).toBeGreaterThan(Date.now());
							return "Nothing to send is off, a running search stops, the search gap is said, a key refusal and the quota cooldown show";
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
			fakeApi.stop(true);
		}
	},
);
