import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fillerRows,
	SYNTHETIC_ID,
	syntheticRows,
	writeSyntheticDataset,
} from "../../../packages/core/test/fixtures/reference-dataset.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { runScenario } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

setDefaultTimeout(240_000);

// The 데이터셋 tab of 레퍼런스 찾기 (glossary 레퍼런스 데이터셋, #2215) in a real window: a real daemon with an empty data folder,
// a synthetic dataset installed over the socket (what `fishcut discover dataset install` does), Chromium. The page may
// ask for no picture but the YouTube address of a YouTube row; every request to another host is counted and must be none.
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
	"base64",
);
const ID = "tiktok:7000000000000000001";
const FILLER = 30;
const TOTAL = syntheticRows().length + FILLER;

browserTest(
	"datasets: no tab without one, then browse, filter, read a row, save it as a candidate; nothing leaves this Mac but the YouTube picture",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "dataset-ui."));
		const web = await buildWeb(join(tmp, "dist"));
		const source = writeSyntheticDataset(join(tmp, "posts"), {
			rows: [...syntheticRows(), ...fillerRows(FILLER)],
		});
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				YOUTUBE_DATA_API_KEY: "",
			},
		});
		/** Every address the page asked for that is not this daemon's. */
		const outside: string[] = [];
		const datasetCalls: string[] = [];
		try {
			const report = await runScenario({
				name: "reference-datasets",
				url: `${await daemon.launchUrl()}#/library`,
				daemon,
				outDir: process.env.FISHCUT_E2E_OUT ?? join(tmp, "shots"),
				viewport: { width: 1440, height: 1000 },
				steps: [
					{
						id: "no-dataset-no-tab",
						async run({ page }) {
							page.on("request", (r) => {
								const url = new URL(r.url());
								if (
									/^https?:$/.test(url.protocol) &&
									!["127.0.0.1", "localhost"].includes(url.hostname)
								)
									outside.push(r.url());
								if (url.pathname.startsWith("/api/discover/datasets"))
									datasetCalls.push(`${r.method()} ${url.pathname}`);
							});
							// the picture of a YouTube row, from the one origin the app allows: answered here, never from the real CDN
							await page.route("https://i.ytimg.com/**", (route) =>
								route.fulfill({
									status: 200,
									contentType: "image/png",
									body: PNG,
								}),
							);
							await page.getByTestId("nav-references").click();
							await page.getByTestId("discovery-page").waitFor();
							for (const id of ["found", "saved", "accounts"])
								await page.getByTestId(`discovery-tab-${id}`).waitFor();
							// the page has looked for datasets (the list) by now
							await until(
								async () => datasetCalls.includes("GET /api/discover/datasets"),
								"the page asked which datasets are installed",
								10_000,
							);
							expect(
								await page.getByTestId("discovery-tab-datasets").count(),
							).toBe(0);
							expect(await page.getByTestId("dataset-panel").count()).toBe(0);
							expect(
								datasetCalls.every((c) => c === "GET /api/discover/datasets"),
							).toBe(true);
							return "no dataset installed: the three tabs, none for datasets, and only the list was asked";
						},
					},
					{
						id: "install-shows-the-tab",
						async run({ page }) {
							const installed = (await daemon.socketJson(
								"/api/discover/datasets",
								{
									method: "POST",
									headers: { "content-type": "application/json" },
									body: JSON.stringify({ path: source }),
								},
							)) as { dataset: { id: string; count: number } };
							expect(installed.dataset).toMatchObject({
								id: SYNTHETIC_ID,
								count: TOTAL,
							});
							// the page notices an install within its look interval (5 s)
							const tab = page.getByTestId("discovery-tab-datasets");
							await tab.waitFor({ timeout: 20_000 });
							expect(await tab.textContent()).toBe("데이터셋 1");
							// the fourth tab, after the page's own three (#2196)
							expect(
								await page
									.locator('[data-testid^="discovery-tab-"]')
									.evaluateAll((els) =>
										els.map((e) => e.getAttribute("data-testid")),
									),
							).toEqual([
								"discovery-tab-found",
								"discovery-tab-saved",
								"discovery-tab-accounts",
								"discovery-tab-datasets",
							]);
							return "a dataset installed from the CLI side shows its tab, the fourth, without a reload";
						},
					},
					{
						id: "browse",
						async run({ page, shot }) {
							await page.getByTestId("discovery-tab-datasets").click();
							await page.getByTestId("dataset-panel").waitFor();
							// the dataset's own page is shown and the search page is not
							expect(await page.locator("#discovery-panel").isVisible()).toBe(
								false,
							);
							const count = page.getByTestId("dataset-count");
							await until(
								async () =>
									(await count.textContent())?.startsWith(
										`${TOTAL}개 중 24개 보는 중`,
									) ?? false,
								"the first page: 24 of all rows",
							);
							expect(await page.locator(".dataset-card").count()).toBe(24);
							expect(
								await page.getByTestId("dataset-source").textContent(),
							).toContain("출처 Fixture Source");
							expect(
								await page.getByTestId("dataset-source").textContent(),
							).toContain(`줄 ${TOTAL}개`);
							await page.getByTestId("dataset-more").click();
							await until(
								async () =>
									(await page.locator(".dataset-card").count()) === TOTAL,
								"the rest of the rows",
							);
							expect(await page.getByTestId("dataset-more").count()).toBe(0);
							// only a YouTube row has a picture; its address is built from the row's own id
							const pictures = page.locator(".dataset-card img");
							expect(await pictures.count()).toBe(2);
							expect(
								(
									await pictures.evaluateAll((els) =>
										els.map((e) => (e as HTMLImageElement).src),
									)
								).sort(),
							).toEqual([
								"https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg",
								"https://i.ytimg.com/vi/bbbbbbbbbbb/hqdefault.jpg",
							]);
							await until(
								async () =>
									await pictures.evaluateAll((els) =>
										els.every((e) => (e as HTMLImageElement).naturalWidth > 0),
									),
								"the picture was decoded",
							);
							// the other platforms are text cards with their platform's name
							for (const [id, name] of [
								["x:1700000000000000001", "X"],
								["reddit:abc123", "Reddit · r/fixture"],
								["linkedin:fixture-post-1", "LinkedIn"],
								["instagram:FixtureAAA1", "Instagram"],
								[ID, "TikTok"],
							] as const) {
								const card = page.getByTestId(`dataset-card-${id}`);
								expect(await card.locator("img").count()).toBe(0);
								expect(
									await card.locator(".dataset-platform").textContent(),
								).toBe(name);
							}
							// the source's labels are named as the source's
							const first = await page
								.getByTestId(`dataset-card-${ID}`)
								.textContent();
							expect(first).toContain("출처의 훅 라벨 story");
							expect(first).toContain("출처의 업종 라벨 beauty");
							expect(first).toContain("출처 순위 0.99");
							// the picture is of the top: the tab strip, the dataset's header and the filters, then the first cards
							await page.evaluate(() => {
								window.scrollTo(0, 0);
								for (const el of document.querySelectorAll("*"))
									if (el.scrollTop > 0) el.scrollTop = 0;
							});
							await shot("dataset-tab.png");
							return `${TOTAL} rows over two pages; two YouTube pictures and text cards for the rest`;
						},
					},
					{
						id: "filter",
						async run({ page }) {
							const count = page.getByTestId("dataset-count");
							const says = (text: string) =>
								until(
									async () =>
										((await count.textContent()) ?? "").startsWith(text),
									`the count says ${text}`,
								);
							const cards = async () =>
								(await page
									.locator(".dataset-card")
									.evaluateAll((els) =>
										els.map((e) =>
											e
												.getAttribute("data-testid")
												?.replace("dataset-card-", ""),
										),
									)) as string[];
							// two filters can leave the same count, so the cards themselves say the answer arrived
							const cardsAre = (ids: string[]) =>
								until(
									async () =>
										JSON.stringify((await cards()).sort()) ===
										JSON.stringify([...ids].sort()),
									`the cards are ${ids.join(", ")}`,
								);
							const clear = async () => {
								await page.getByTestId("dataset-clear").click();
								await says(`${TOTAL}개 중 24개 보는 중`);
								expect(await page.getByTestId("dataset-clear").count()).toBe(0);
							};
							await page
								.getByTestId("dataset-filter-platform")
								.selectOption("tiktok");
							await says(`${2 + FILLER}개 중 24개 보는 중 (거른 결과)`);
							// the choices of the others follow the platform (counted under it)
							expect(
								await page
									.getByTestId("dataset-filter-niche")
									.locator("option")
									.allTextContents(),
							).toContain("beauty (1)");
							await page
								.getByTestId("dataset-filter-niche")
								.selectOption("beauty");
							await cardsAre([ID]);
							await says("1개 중 1개 보는 중");
							await clear();

							await page
								.getByTestId("dataset-filter-hook")
								.selectOption("question");
							await cardsAre([
								"tiktok:7000000000000000002",
								"youtube:bbbbbbbbbbb",
								"reddit:abc123",
							]);
							await page
								.getByTestId("dataset-filter-period")
								.selectOption("month");
							await cardsAre(["reddit:abc123", "tiktok:7000000000000000002"]);
							await says("2개 중 2개 보는 중 (거른 결과)");
							await page
								.getByTestId("dataset-filter-sort")
								.selectOption("views");
							await until(
								async () => (await cards())[0] === "tiktok:7000000000000000002",
								"views first",
							);
							await clear();

							await page.getByTestId("dataset-filter-role").selectOption("cta");
							await cardsAre([ID]);
							await clear();
							await page
								.getByTestId("dataset-filter-device")
								.selectOption("twist");
							await cardsAre(["youtube:aaaaaaaaaaa"]);
							await clear();

							await page.getByTestId("dataset-search").fill("적금");
							await page.getByTestId("dataset-search").press("Enter");
							await cardsAre(["tiktok:7000000000000000002"]);
							await says("1개 중 1개 보는 중 (거른 결과)");
							await page.getByTestId("dataset-search").fill("없는말없는말");
							await page.getByTestId("dataset-search-go").click();
							await says("0개 중 0개 보는 중");
							await page.getByText("조건에 맞는 줄이 없습니다").waitFor();
							await clear();
							// back to the source's order for the steps that follow
							await page
								.getByTestId("dataset-filter-sort")
								.selectOption("rank");
							await until(async () => (await cards())[0] === ID, "rank first");
							return "platform, the source's niche and hook labels, role, device, period from the collection day, sort, text search, and clearing";
						},
					},
					{
						id: "detail",
						async run({ page, shot }) {
							await page.getByTestId(`dataset-card-${ID}`).click();
							const detail = page.getByTestId("dataset-detail");
							await detail.waitFor();
							await detail.getByTestId("dataset-reading").waitFor();
							// numbers: whose and when
							const metrics = await detail
								.getByTestId("dataset-metrics")
								.textContent();
							expect(metrics).toContain("조회수1,000,000");
							expect(metrics).toContain("좋아요50,000");
							expect(await detail.textContent()).toContain(
								"출처(Fixture Source)가",
							);
							expect(await detail.textContent()).toContain(
								"Fishcut이 확인하지 않았습니다",
							);
							// the source's reading, as the source's
							const reading = await detail
								.getByTestId("dataset-reading")
								.textContent();
							expect(reading).toContain("출처(Fixture Source)가 붙인 해석");
							expect(reading).toContain("첫 문장이 질문이라 멈춘다");
							expect(reading).toContain("출처의 훅 라벨: story");
							expect(reading).toContain("출처의 업종 라벨: beauty");
							// the beats, with the rule mapping chips
							const beats = detail.getByTestId("dataset-beat");
							expect(await beats.count()).toBe(3);
							expect(await beats.nth(0).textContent()).toContain("0:00-0:05");
							expect(await beats.nth(0).textContent()).toContain("Hook");
							expect(
								await beats.nth(0).locator(".dataset-chip").allTextContents(),
							).toEqual(["역할 주제 제시", "장치 훅"]);
							expect(
								await beats.nth(2).locator(".dataset-chip").allTextContents(),
							).toEqual(["역할 CTA", "장치 루프"]);
							expect(
								await detail.getByTestId("dataset-beats").textContent(),
							).toContain("규칙 대응");
							// the text, with the note that the source may have cut it
							expect(
								await detail.getByTestId("dataset-text").textContent(),
							).toBe("합성 틱톡 글 하나. 화장품 이야기\n둘째 줄");
							expect(await detail.textContent()).toContain(
								"출처가 본문을 잘라 둔 값일 수 있습니다",
							);
							// the link: the checked address, a new tab, no opener
							const open = detail.getByTestId("dataset-open");
							expect(await open.getAttribute("href")).toBe(
								"https://www.tiktok.com/@fixture_one/video/7000000000000000001",
							);
							expect(await open.getAttribute("target")).toBe("_blank");
							expect(await open.getAttribute("rel")).toContain("noopener");
							await shot("dataset-detail.png");
							return "numbers with whose and when, the source's reading, beats with rule-mapping chips, text, and the checked link";
						},
					},
					{
						id: "save-as-candidate",
						async run({ page }) {
							const before = (await daemon.json("/api/discover/saved")) as {
								candidates: unknown[];
							};
							expect(before.candidates).toEqual([]);
							await page.getByTestId("dataset-save").click();
							await page.getByTestId("dataset-message").waitFor();
							// the candidate is in the usual store: saved, an external observation with the source's name and day
							const saved = (await daemon.json("/api/discover/saved")) as {
								candidates: {
									id: string;
									saved: boolean;
									metrics: { views: number; observed_at: string };
									evidence: {
										source: string;
										observed_at: string;
										limitations: string[];
									};
								}[];
							};
							expect(saved.candidates.map((c) => c.id)).toEqual([ID]);
							const candidate = saved.candidates[0];
							expect(candidate?.saved).toBe(true);
							expect(candidate?.metrics).toMatchObject({
								views: 1_000_000,
								observed_at: "2026-12-08T13:50:00.000Z",
							});
							expect(candidate?.evidence.source).toContain("Fixture Source");
							expect(candidate?.evidence.observed_at).toBe(
								"2026-12-08T13:50:00.000Z",
							);
							expect(candidate?.evidence.limitations).toContain(
								"Fishcut이 확인하지 않은 값",
							);
							// the button leads to the saved tab, where the card's views say whose numbers they are (the
							// picture card's tooltip since #2196; the exact number and its owner, never on the card's face)
							await page.getByTestId("dataset-open-saved").click();
							await page.getByTestId("discovery-tab-saved").waitFor();
							const card = page
								.locator(".discovery-card")
								.filter({ hasText: "합성 틱톡 글 하나" });
							await card.waitFor();
							expect(
								await card.locator(".discovery-views").getAttribute("title"),
							).toBe("조회수 1,000,000 · 외부 관측");
							await card.click();
							expect(
								await page.locator(".discovery-detail").textContent(),
							).toContain("Fixture Source");
							// the dataset tab is back where it was
							await page.getByTestId("discovery-tab-datasets").click();
							await page.getByTestId("dataset-panel").waitFor();
							return "후보로 저장 made one saved candidate through the usual import: the source's name, the collection day, the unverified note";
						},
					},
					{
						id: "rows-without-a-video-link",
						async run({ page }) {
							const rowsToLook = [
								[
									"x:1700000000000000001",
									"https://x.com/fixture_x/status/1700000000000000001",
									false,
								],
								[
									"reddit:abc123",
									"https://www.reddit.com/r/fixture/comments/abc123/a_made_up_post/",
									false,
								],
								[
									"linkedin:fixture-post-1",
									"https://www.linkedin.com/posts/fixture-post-1",
									false,
								],
								[
									"instagram:FixtureBBB2",
									"https://www.instagram.com/p/FixtureBBB2/",
									true,
								],
							] as const;
							// the whole list (the last of the source's order is on the second page)
							await page.getByTestId("dataset-more").click();
							await until(
								async () =>
									(await page.locator(".dataset-card").count()) === TOTAL,
								"every row",
							);
							for (const [id, href, note] of rowsToLook) {
								await page.getByTestId(`dataset-card-${id}`).click();
								const detail = page.getByTestId("dataset-detail");
								await until(
									async () =>
										(await detail
											.getByTestId("dataset-open")
											.getAttribute("href")) === href,
									`the link of ${id}`,
								);
								// only "원본 열기": no way to save, and a video platform's row says why
								expect(await detail.getByTestId("dataset-save").count()).toBe(
									0,
								);
								expect(
									await detail.getByTestId("dataset-not-saveable").count(),
								).toBe(note ? 1 : 0);
							}
							expect(
								(
									(await daemon.json("/api/discover/saved")) as {
										candidates: unknown[];
									}
								).candidates.length,
							).toBe(1);
							return "X, Reddit, LinkedIn rows and an Instagram post link only open; nothing was saved";
						},
					},
					{
						id: "nothing-else-leaves",
						async run() {
							// every request that was not to this daemon went to the YouTube picture address of a YouTube row
							expect(outside.length).toBeGreaterThan(0);
							expect(
								outside.every((u) =>
									/^https:\/\/i\.ytimg\.com\/vi\/(?:aaaaaaaaaaa|bbbbbbbbbbb)\/hqdefault\.jpg$/.test(
										u,
									),
								),
							).toBe(true);
							// no embed, no frame, no preview video: the page has none
							return `the only outside requests: ${[...new Set(outside)].sort().join(", ")}`;
						},
					},
					{
						id: "removed-while-open",
						async run({ page }) {
							await daemon.socketJson(
								`/api/discover/datasets/${SYNTHETIC_ID}/remove`,
								{
									method: "POST",
									headers: { "content-type": "application/json" },
									body: "{}",
								},
							);
							// the tab goes within the look interval and the page falls back to the 찾은 후보 tab
							await page
								.getByTestId("discovery-tab-datasets")
								.waitFor({ state: "detached", timeout: 20_000 });
							await page.getByTestId("discovery-tab-found").waitFor();
							expect(await page.locator("#discovery-panel").isVisible()).toBe(
								true,
							);
							expect(await page.getByTestId("dataset-panel").count()).toBe(0);
							return "removing the dataset on the CLI side takes the tab away and returns to the first tab";
						},
					},
				],
			});
			for (const step of report.steps)
				expect(step.status, `${step.id}: ${step.detail}`).toBe("passed");
			expect(report.status).toBe("pass");
		} finally {
			await daemon.stop();
		}
	},
	300_000,
);
