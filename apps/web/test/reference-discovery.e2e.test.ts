import { expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { createDocument, serializeDocument } from "@fishcut/core/document";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { runScenario } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { cli, openEditorPage, REPO_ROOT } from "./edit-helpers.ts";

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
	"reference discovery: key state, search, persistence, CLI import, project connection, cancellation and quota",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "discovery-ui."));
		const web = await buildWeb(join(tmp, "dist"));
		// 가져가 분석 downloads the video: the fake download provider copies this clip instead of running yt-dlp
		const clip = join(tmp, "remote.webm");
		await makeReferenceFixture(clip);
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_PROVIDER_MODULES: join(
					REPO_ROOT,
					"packages/core/providers/test/fake-download.ts",
				),
				FISHCUT_FAKE_DOWNLOAD_FILE: clip,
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
						async run({ page }) {
							await page.getByTestId("nav-references").click();
							await page.getByText("YouTube Data API 키 없음").waitFor();
							const platform = page.locator('[aria-label="검색 플랫폼"]');
							await platform.selectOption("tiktok");
							await page.getByTestId("discovery-business-settings").waitFor();
							expect(
								await page.locator('[aria-label="인기 기간"]').inputValue(),
							).toBe("week");
							expect(
								await page
									.locator('[aria-label="인기 영상 국가 코드"]')
									.inputValue(),
							).toBe("US");
							expect(
								await page
									.getByRole("button", { name: "검색", exact: true })
									.isDisabled(),
							).toBe(true);
							await page.locator(".discovery-import summary").click();
							const urlInput = page.locator('[aria-label="가져올 영상 링크"]');
							await urlInput.fill(
								"https://www.tiktok.com/@fixture/video/12345",
							);
							await page.getByTestId("discovery-tiktok-oembed").waitFor();
							await urlInput.fill("https://vm.tiktok.com/example");
							expect(
								await page.getByTestId("discovery-tiktok-oembed").count(),
							).toBe(0);
							await urlInput.fill("");
							await page.locator(".discovery-import summary").click();
							await platform.selectOption("youtube");
							await page
								.locator('[aria-label="게시 기간"]')
								.selectOption("all");
							expect(
								await page
									.getByRole("button", { name: "검색", exact: true })
									.isDisabled(),
							).toBe(true);
							// #1734: the tabs are the top of the page; the search field, the key line and the link
							// import belong to the 찾은 후보 tab only; an empty page says its state in one line
							const top = async (sel: string) =>
								await page
									.locator(sel)
									.first()
									.evaluate((el) => Math.round(el.getBoundingClientRect().top));
							// the tabs are the first thing in the page, not something placed after the search field
							expect(
								await page
									.locator('[data-testid="discovery-page"] > :first-child')
									.evaluate(
										(el) =>
											!!el.querySelector('[data-testid="discovery-tabs"]'),
									),
							).toBe(true);
							expect(await top('[data-testid="discovery-tabs"]')).toBeLessThan(
								await top(".discovery-controls"),
							);
							expect(await top(".discovery-controls")).toBeLessThan(
								await top(".discovery-provider"),
							);
							const tabs = page.getByRole("tab");
							// #2196: three tabs; 찾은 후보 holds what the 검색 결과 and 임시 후보 tabs held
							expect(await tabs.count()).toBe(3);
							expect(
								await page
									.getByTestId("discovery-tab-found")
									.getAttribute("aria-selected"),
							).toBe("true");
							expect(await page.getByText("검색 기록 없음").count()).toBe(1);
							expect(await page.getByText("검색 결과 없음").count()).toBe(0);
							for (const id of ["saved", "accounts"]) {
								await page.getByTestId(`discovery-tab-${id}`).click();
								expect(
									await page.getByLabel("레퍼런스 검색어").count(),
									`${id}: no search field`,
								).toBe(0);
								expect(
									await page.getByTestId("discovery-key-setting").count(),
									`${id}: no key line`,
								).toBe(0);
								expect(
									await page.locator(".discovery-import").count(),
									`${id}: no link import`,
								).toBe(0);
								expect(await page.getByText("검색 기록 없음").count()).toBe(0);
							}
							// no followed account: the accounts tab says it once
							expect(await page.getByText("팔로우한 계정 없음").count()).toBe(
								1,
							);
							expect(await page.getByText("계정을 고르면").count()).toBe(0);
							// arrow keys move between the tabs: one tab stop, the arrow picks the next tab
							await page.getByTestId("discovery-tab-found").click();
							await page.keyboard.press("ArrowRight");
							expect(
								await page
									.getByTestId("discovery-tab-saved")
									.getAttribute("aria-selected"),
							).toBe("true");
							await page.keyboard.press("ArrowLeft");
							await page.getByLabel("레퍼런스 검색어").waitFor();
							expect(
								await page
									.getByTestId("discovery-tab-found")
									.getAttribute("aria-selected"),
							).toBe("true");
							await page.getByTestId("discovery-key-setting").click();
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
									!(await page
										.getByRole("button", { name: "검색", exact: true })
										.isDisabled()),
								"search turns on once the key is saved",
								15_000,
							);
							expect(await page.getByText("키 없음").count()).toBe(0);
							return "No key: search off with a status line and a link to the key setting; the key check used videos.list";
						},
					},
					{
						id: "search",
						async run({ page }) {
							const input = page.getByLabel("레퍼런스 검색어");
							await input.fill("fixture");
							await input.dispatchEvent("compositionstart");
							await input.press("Enter");
							const empty = (await daemon.json("/api/discover/searches")) as {
								searches: unknown[];
							};
							expect(empty.searches.length).toBe(0);
							await input.dispatchEvent("compositionend");
							await page.getByLabel("게시 기간").selectOption("week");
							await page
								.getByRole("button", { name: "검색", exact: true })
								.click();
							lastSearch = Date.now();
							await page
								.getByRole("button", { name: /Fixture reference/ })
								.waitFor();
							const search = calls.find((u) => u.pathname.endsWith("/search"));
							expect(search?.searchParams.get("type")).toBe("video");
							expect(search?.searchParams.has("publishedAfter")).toBe(true);
							// #2196: the card is its picture with the short count on it; the exact number and whose it is
							// are in its title and the detail
							const views = page.locator(".discovery-card .discovery-views");
							expect(await views.textContent()).toContain("1.2만");
							expect(await views.getAttribute("title")).toContain("12,345");
							expect(
								await page.locator(".discovery-card").textContent(),
							).toContain("YouTube");
							expect(
								await page.locator(".discovery-card").textContent(),
							).not.toContain("확인 안 됨");
							// a search just sent shows its own candidates
							expect(
								await page
									.getByTestId("discovery-scope-last")
									.getAttribute("aria-pressed"),
							).toBe("true");
							const searches = (await daemon.json(
								"/api/discover/searches",
							)) as { searches: { period: string }[] };
							expect(searches.searches[0]?.period).toBe("week");
							return "YouTube Data API fixture: search.list then videos.list; views shown, outlier unknown, no external access";
						},
					},
					{
						id: "save-settings",
						async run({ page }) {
							await page.locator(".discovery-card").click();
							// the agent's 해석 is read-only on the screen; the person writes only 내 메모 (#2196, R4)
							expect(await page.getByLabel("후보 해석").count()).toBe(0);
							await page.getByTestId("discovery-interpretation").waitFor();
							// the memo is saved by its button only (#2420): leaving the field saves nothing and keeps the text
							await page.getByLabel("후보 메모").fill("Keep this opening");
							await page.getByLabel("후보 메모").blur();
							await page.getByTestId("discovery-memo-unsaved").waitFor();
							await page.waitForTimeout(400);
							expect(
								(
									(await daemon.json("/api/discover/saved")) as {
										candidates: unknown[];
									}
								).candidates.length,
							).toBe(0);
							// closing the sheet and choosing the candidate again keeps the unsaved text
							await page.getByLabel("상세 닫기").click();
							await page.locator(".discovery-card").click();
							expect(await page.getByLabel("후보 메모").inputValue()).toBe(
								"Keep this opening",
							);
							// so does a reload (the window closed and opened again): the draft is kept on this device
							await page.reload();
							await page.locator(".discovery-card").first().waitFor();
							await page.locator(".discovery-card").first().click();
							expect(await page.getByLabel("후보 메모").inputValue()).toBe(
								"Keep this opening",
							);
							expect(
								await page.getByTestId("discovery-memo-unsaved").count(),
							).toBe(1);
							// the button saves the memo, and with it the candidate
							await page
								.getByRole("button", { name: "메모와 후보 저장", exact: true })
								.click();
							await page.getByText("메모 저장함", { exact: true }).waitFor();
							expect(
								await page.getByTestId("discovery-memo-unsaved").count(),
							).toBe(0);
							// saved: the draft is taken away from this device
							expect(
								await page.evaluate(() =>
									localStorage.getItem("fishcut.discovery-memo-drafts"),
								),
							).toBeNull();
							await until(
								async () =>
									(
										(await daemon.json("/api/discover/saved")) as {
											candidates: unknown[];
										}
									).candidates.length === 1,
								"a memo saves the candidate",
							);
							await page
								.getByLabel("후보 메모")
								.fill("Keep this opening and new draft");
							await page.getByTestId("discovery-save").click();
							await page.getByText("저장 해제함", { exact: true }).waitFor();
							const unsaved = (await daemon.json("/api/discover/saved")) as {
								candidates: unknown[];
							};
							expect(unsaved.candidates.length).toBe(0);
							await page.reload();
							await page.locator(".discovery-card").click();
							expect(await page.getByLabel("후보 메모").inputValue()).toBe(
								"Keep this opening and new draft",
							);
							await page.getByTestId("discovery-save").click();
							await page.getByText("저장함", { exact: true }).waitFor();
							expect(
								await page
									.getByTestId("discovery-save")
									.getAttribute("aria-pressed"),
							).toBe("true");

							const before = await page
								.getByTestId("discovery-page")
								.elementHandle();
							await page.keyboard.press("Meta+,");
							await page.getByTestId("settings-view").waitFor();
							await page.keyboard.press("Escape");
							expect(await before?.evaluate((el) => el.isConnected)).toBe(true);
							await page.reload();
							// the one result is saved now: 찾은 후보 (unsaved) is empty, its last search still has it
							await page.getByTestId("discovery-scope-last").click();
							await page.locator(".discovery-card").waitFor();
							expect(
								await page.getByLabel("레퍼런스 검색어").inputValue(),
							).toBe("fixture");
							await page.locator(".discovery-card").click();
							expect(await page.getByLabel("후보 메모").inputValue()).toBe(
								"Keep this opening and new draft",
							);
							return "Saved draft persisted after reload; settings retained mounted discovery page";
						},
					},
					{
						id: "cli-import",
						async run({ page }) {
							const r = await cli(daemon, [
								"discover",
								"import",
								"https://www.instagram.com/reel/Fixture123/",
								"--params",
								JSON.stringify({ title: "CLI fixture" }),
								"--json",
							]);
							expect(r.code, r.stderr || r.stdout).toBe(0);
							// an imported link is a 임시 후보, not a search result (#2150): it comes to 찾은 후보 through
							// polling, and the last search keeps its box, its status line and its results
							await page.getByTestId("discovery-tab-found").click();
							await until(
								async () =>
									((await page
										.getByTestId("discovery-tab-found")
										.textContent()) ?? "") === "찾은 후보 1",
								"the imported link in the 찾은 후보 count",
							);
							await page.getByTestId("discovery-scope-all").click();
							await page.getByRole("button", { name: /CLI fixture/ }).waitFor();
							await page.getByTestId("discovery-scope-last").click();
							expect(
								await page.getByLabel("레퍼런스 검색어").inputValue(),
							).toBe("fixture");
							expect(
								(await page.getByTestId("discovery-page").textContent()) ?? "",
							).toContain("fixture · 검색 완료");
							expect(
								await page.getByRole("button", { name: /CLI fixture/ }).count(),
							).toBe(0);
							await page.locator(".discovery-card").first().waitFor();
							// an agent's own numbers for a YouTube result stay apart and labelled, never mixed in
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
							// #2196: the card keeps the API's number; the agent's own observation is in the detail
							await page
								.locator(".discovery-card")
								.filter({ hasText: "Fixture reference" })
								.click();
							await page
								.getByTestId("discovery-external")
								.filter({ hasText: "777" })
								.waitFor();
							const card = page
								.locator(".discovery-card")
								.filter({ hasText: "Fixture reference" });
							expect(
								await card.locator(".discovery-views").getAttribute("title"),
							).toContain("12,345");
							expect(await card.textContent()).not.toContain("777");
							expect(
								await page.getByTestId("discovery-external").textContent(),
							).toContain("외부 관측 · 조회수 777");
							await page.getByRole("button", { name: "상세 닫기" }).click();
							return "CLI import appeared through polling without page reload; an agent observation of a YouTube result shows apart, labelled";
						},
					},
					{
						id: "handoff",
						async run({ page }) {
							await page.getByRole("tab", { name: /저장한 후보/ }).click();
							await page
								.getByRole("button", { name: /Fixture reference/ })
								.click();
							// one press for connect, download and open (#2196, X1); the rights notice is right above it
							await page.getByTestId("discovery-rights").waitFor();
							expect(
								await page.getByLabel("가져갈 프로젝트").inputValue(),
							).toBe("");
							expect(
								await page
									.getByRole("button", { name: "프로젝트에 연결", exact: true })
									.count(),
							).toBe(0);
							// the editor opens (a tab of its own in a wide browser window) on the 분석 작업면 of the
							// downloaded video (#2198), with the candidate's 내 메모 on top; no analysis runs
							const editor = await openEditorPage(page, () =>
								page.getByTestId("discovery-take").click(),
							);
							await editor.getByTestId("editor").waitFor();
							const workspace = editor.getByTestId("reference-workspace");
							await workspace.waitFor();
							const opened = await workspace.getAttribute("data-reference-id");
							const memo = editor.getByTestId("analysis-candidate-memo");
							await memo.waitFor();
							expect(await memo.locator("p").textContent()).toBe(
								"Keep this opening and new draft",
							);
							await editor.close();
							const data = (await daemon.json("/api/projects")) as {
								projects: { id: string }[];
							};
							expect(data.projects.length).toBe(1);
							const project = (await daemon.json(
								`/api/projects/${data.projects[0]?.id}`,
							)) as {
								doc: {
									notes: { text: string }[];
									assets: { id: string; kind?: string }[];
								};
							};
							expect(opened).toBe(project.doc.assets[0]?.id ?? "");
							expect(
								project.doc.notes.some((n) =>
									n.text.includes("Keep this opening"),
								),
							).toBe(true);
							// the source note and the download's own record; no analysis note
							expect(
								project.doc.notes.filter((n) =>
									n.text.startsWith("레퍼런스 후보"),
								),
							).toHaveLength(1);
							expect(project.doc.assets.length).toBe(1);
							// the note is kept for good, so it holds no YouTube API data
							expect(
								project.doc.notes.some((n) =>
									n.text.includes("Fixture reference"),
								),
							).toBe(false);
							// pressing it again (the way back to the analysis) takes it to the same project and opens the
							// editor, but the project already has this video as a reference: no second download (#2199 review)
							expect(
								await page.getByLabel("가져갈 프로젝트").inputValue(),
							).toBe(data.projects[0]?.id ?? "");
							const again = await openEditorPage(page, () =>
								page.getByTestId("discovery-take").click(),
							);
							await again.getByTestId("editor").waitFor();
							await again.getByTestId("reference-workspace").waitFor();
							expect(
								await again
									.getByTestId("reference-workspace")
									.getAttribute("data-reference-id"),
							).toBe(opened);
							await page
								.getByText("이미 이 프로젝트의 레퍼런스라 내려받지 않음", {
									exact: true,
								})
								.waitFor();
							// the memo on the 분석 작업면 is the candidate's own (X2): changed in 레퍼런스 찾기, it shows
							// when the editor's window comes back to the front
							await page
								.getByLabel("후보 메모")
								.fill("Live: the first cut is 0.8 s");
							await page
								.getByRole("button", { name: "메모와 후보 저장", exact: true })
								.click();
							await page.getByText("메모 저장함", { exact: true }).waitFor();
							await again.evaluate(() =>
								window.dispatchEvent(new Event("focus")),
							);
							await until(
								async () =>
									(await again
										.getByTestId("analysis-candidate-memo")
										.locator("p")
										.textContent()) === "Live: the first cut is 0.8 s",
								"the changed 내 메모 on the 분석 작업면",
							);
							await again.close();
							const after = (await daemon.json(
								`/api/projects/${data.projects[0]?.id}`,
							)) as {
								doc: { notes: { text: string }[]; assets: { kind?: string }[] };
							};
							expect(
								after.doc.assets.filter((a) => a.kind === "reference"),
							).toHaveLength(1);
							expect(
								after.doc.notes.filter((n) =>
									n.text.startsWith("레퍼런스 후보"),
								),
							).toHaveLength(1);
							const jobs = (await daemon.json(
								`/api/projects/${data.projects[0]?.id}/jobs`,
							)) as { jobs: { type: string }[] };
							expect(
								jobs.jobs.filter((j) => j.type === "reference.download"),
							).toHaveLength(1);
							expect(
								jobs.jobs.filter((j) => j.type === "reference.analyze"),
								"가져가 분석 never runs an analysis",
							).toHaveLength(0);
							expect(
								(
									(await daemon.json("/api/projects")) as {
										projects: unknown[];
									}
								).projects.length,
							).toBe(1);
							return "가져가 분석: saved, one project made and attached with the memo, the video downloaded (fake provider), the editor opened on the 분석 작업면 of that reference with the candidate's 내 메모; no API data in the note, no analysis. Pressed again: same project, the same reference's 분석 작업면, one reference, one download job; a memo changed in 레퍼런스 찾기 shows there";
						},
					},
					{
						id: "validation-cancel",
						async run({ page, expectErrors }) {
							// the search field is in the 찾은 후보 tab
							await page.getByRole("tab", { name: /찾은 후보/ }).click();
							await page.getByLabel("레퍼런스 검색어").fill("");
							await page
								.getByRole("button", { name: "검색", exact: true })
								.click();
							await page
								.getByRole("alert")
								.filter({ hasText: "검색어를 입력" })
								.waitFor();
							const searchButton = page.getByRole("button", {
								name: "검색",
								exact: true,
							});
							expectErrors(
								(e) =>
									e.includes("discover") ||
									e.includes("429") ||
									e.includes("Failed to load resource"),
							);
							await waitGap();
							await page.getByLabel("레퍼런스 검색어").fill("slow");
							await searchButton.click();
							lastSearch = Date.now();
							await page.getByRole("button", { name: "검색 멈추기" }).click();
							await until(
								async () =>
									(
										(await page.getByTestId("discovery-page").textContent()) ??
										""
									).includes("검색 멈춤"),
								"canceled state",
							);
							// the daemon keeps a gap between two searches
							await page.getByLabel("레퍼런스 검색어").fill("failure");
							await searchButton.click();
							await page
								.getByRole("alert")
								.filter({ hasText: "초 뒤 다시 검색" })
								.waitFor();
							await waitGap();
							await searchButton.click();
							lastSearch = Date.now();
							await page.getByText(/검색 실패/).waitFor();
							// a quota refusal stops every search until the reset and says until when
							await waitGap();
							await page.getByLabel("레퍼런스 검색어").fill("quota");
							await searchButton.click();
							await page.getByText(/검색 한도 초과/).waitFor();
							await until(
								async () => await searchButton.isDisabled(),
								"search off during the quota cooldown",
							);
							const providers = (await daemon.json(
								"/api/discover/providers",
							)) as { providers: { state: string; retry_at: string }[] };
							expect(providers.providers[0]?.state).toBe("cooldown");
							expect(
								Date.parse(providers.providers[0]?.retry_at ?? ""),
							).toBeGreaterThan(Date.now());
							return "Empty query rejected locally, running search canceled, search gap enforced, key refusal shown, quota cooldown daemon-wide";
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

// #2726: 가져가 분석 into a project that is there takes the person into that very project, so it is an open in the app
browserTest(
	"가져가 분석 into a chosen project opens that project and counts it as opened in the app",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "discovery-take."));
		const clip = join(tmp, "remote.webm");
		await makeReferenceFixture(clip);
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "dist")),
				FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				FISHCUT_PROVIDER_MODULES: join(
					REPO_ROOT,
					"packages/core/providers/test/fake-download.ts",
				),
				FISHCUT_FAKE_DOWNLOAD_FILE: clip,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				YOUTUBE_DATA_API_KEY: "",
			},
		});
		const browser = await openBrowser({
			outDir: join(tmp, "shots"),
			viewport: { width: 1440, height: 960 },
		});
		try {
			const post = (path: string, body: unknown) =>
				daemon.json(path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
			// a video made in CapCut: its card opens its draft, but the reference goes into the project itself
			const draft = join(tmp, "com.lveditor.draft", "take-v1");
			for (const [rel, text] of Object.entries(syntheticDrafts())) {
				if (!rel.startsWith("synthetic-basic/")) continue;
				const file = join(draft, rel.slice("synthetic-basic/".length));
				mkdirSync(dirname(file), { recursive: true });
				writeFileSync(file, text);
			}
			const folder = join(tmp, "projects", "there");
			mkdirSync(folder, { recursive: true });
			writeFileSync(
				join(folder, "document.json"),
				serializeDocument({
					...createDocument({ name: "있던 영상" }),
					draft_links: [
						{
							path: draft,
							name: "linked",
							linked_at: "2026-12-16T00:00:00.000Z",
							sounds: [],
						},
					],
				}),
			);
			// opened by a program with the daemon token, which counts as nobody's open
			const { project } = (await post("/api/projects/open", {
				path: folder,
			})) as { project: { id: string } };
			const { candidate } = (await post("/api/discover/import", {
				url: "https://www.youtube.com/shorts/abcdefghijk",
			})) as { candidate: { id: string } };
			await post(`/api/discover/candidates/${candidate.id}/save`, {});
			const opened = async () =>
				(
					(await daemon.json("/api/projects")) as {
						projects: { id: string; app_opened_at?: string }[];
					}
				).projects
					.filter((p) => p.app_opened_at)
					.map((p) => p.id);

			const { page } = browser;
			await page.goto(`${await daemon.launchUrl()}#/references`);
			await page.getByRole("tab", { name: /저장한 후보/ }).click();
			await page.locator(".discovery-card").first().click();
			await page.getByLabel("가져갈 프로젝트").selectOption(project.id);
			expect(await opened()).toEqual([]);
			const editor = await openEditorPage(page, () =>
				page.getByTestId("discovery-take").click(),
			);
			await editor.getByTestId("reference-workspace").waitFor();
			expect(new URL(editor.url()).hash).toBe(`#/p/${project.id}`);
			await until(
				async () => (await opened()).join() === project.id,
				"the open of the chosen project alone",
			);
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90_000,
);
