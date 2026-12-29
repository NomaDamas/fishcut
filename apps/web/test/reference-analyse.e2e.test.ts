// proof: heavy browser
// 「영상 분석에서 열기」 and the source of the template in the 레퍼런스 panel (#2543), on a real daemon and headless Chromium.
// The daemon's own Pi answers with a fake model behind it, and a fake 내려받기 provider hands over a generated video:
// nothing asks a site or a model for anything.
import { describe, expect } from "bun:test";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import type { VideoDocument } from "@fishcut/core/document";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { analysisSetup, FACTS, REEL } from "./analysis-scenario.ts";
import { openEditorPage, REPO_ROOT } from "./edit-helpers.ts";

const ANSWER = "컷을 모두 봤습니다.";
const SHORTS = "https://www.youtube.com/shorts/BBBBBBBBBBB";
const HOSTILE = '<img src=x onerror="document.title=1">\u202E예시 제목';
const VIEWPORT = { width: 1440, height: 900 };

type Setup = Awaited<ReturnType<typeof analysisSetup>>;
const analyses = async ({ daemon }: Setup) =>
	(
		(await daemon.socketJson("/api/projects")) as {
			projects: { id: string; analysis?: { url: string } }[];
		}
	).projects.filter((project) => project.analysis);
/** What the person's side of an analysis's conversation says. */
const asked = async ({ daemon }: Setup, id: string) =>
	(
		(await daemon.socketJson(`/api/projects/${id}/agent`)) as {
			agent: PiAgentState;
		}
	).agent.messages
		.filter((message) => message.role === "user")
		.map((message) => message.text);
const hashOf = (page: Page) => page.evaluate(() => location.hash);

// covers(ui): reference-open-in-analysis
describe("영상 분석에서 열기 in the 레퍼런스 panel", () => {
	browserTest(
		"영상 분석에서 열기: a reference's link is analysed in the start window, once; what fails is said at the button; it is off with why for no link and another site's",
		async () => {
			const t = await analysisSetup(VIEWPORT, () => ANSWER);
			const { page: dashboard, daemon, browser } = t;
			try {
				const id = await t.add("레퍼런스가 있는 영상");
				const reel = await t.addReference(id, FACTS);
				const shorts = await t.addReference(id, { url: `${SHORTS}?si=x` });
				const other = await t.addReference(id, {
					url: "https://example.com/watch?v=abc",
				});
				const file = await t.addReference(id, {});
				await dashboard.goto(await daemon.launchUrl());
				const editor = await openEditorPage(dashboard, () =>
					dashboard
						.getByTestId("continue-row")
						.locator(`[data-project-id="${id}"]`)
						.click(),
				);
				await editor.getByTestId("rail-reference").click();
				const button = editor.getByTestId("reference-analyse");
				const pick = (reference: string) =>
					editor.getByTestId(`reference-${reference}`).click();
				const start = await hashOf(dashboard);

				// 1. nothing 영상 분석 could open: off, with one line of why
				for (const [reference, why] of [
					[other, "YouTube, Instagram, TikTok 링크만 받습니다"],
					[file, "링크가 없는 영상입니다"],
				] as const) {
					await pick(reference);
					await editor
						.getByTestId("reference-analyse-off")
						.getByText(why, { exact: false })
						.waitFor();
					expect(await button.isDisabled()).toBe(true);
				}

				// 2. a new analysis: the start window shows it, and the link is its first request
				await pick(reel);
				expect(await button.isEnabled()).toBe(true);
				expect(await editor.getByTestId("reference-analyse-off").count()).toBe(
					0,
				);
				expect(await analyses(t)).toEqual([]);
				await button.click();
				await until(
					async () => (await hashOf(dashboard)).startsWith("#/analysis/"),
					"the start window on the analysis",
				);
				const [made, ...more] = await analyses(t);
				if (!made) throw new Error("no analysis was made");
				expect([made.analysis?.url, more]).toEqual([REEL, []]);
				expect(await hashOf(dashboard)).toBe(`#/analysis/${made.id}`);
				await dashboard
					.getByTestId("ai-view")
					.getByRole("log")
					.getByText(ANSWER)
					.waitFor();
				expect(await asked(t, made.id)).toEqual([REEL]);
				// the editor stays where it was
				expect(await hashOf(editor)).toBe(`#/p/${id}`);

				// 3. the analysis is there: opened, and nothing is said in it again
				await dashboard.evaluate((hash) => {
					location.hash = hash;
				}, start || "#/");
				await until(
					async () => !(await hashOf(dashboard)).startsWith("#/analysis/"),
					"the start window away from the analysis",
				);
				await button.click();
				await until(
					async () => (await hashOf(dashboard)) === `#/analysis/${made.id}`,
					"the same analysis again",
				);
				await until(async () => button.isEnabled(), "the button again");
				expect(await analyses(t)).toHaveLength(1);
				expect(await asked(t, made.id)).toEqual([REEL]);

				// 4. a first request that is refused: said at the button, and the next press sends it
				await pick(shorts);
				const refusal = "**/agent/prompt*";
				await browser.context.route(refusal, (route) =>
					route.fulfill({
						status: 500,
						json: {
							ok: false,
							error: { code: "fixture", message: "보내지 못함" },
						},
					}),
				);
				await button.click();
				await editor
					.getByTestId("reference-analyse-error")
					.getByText("보내지 못함")
					.waitFor();
				expect(await hashOf(dashboard)).toBe(`#/analysis/${made.id}`);
				await browser.context.unroute(refusal);
				await button.click();
				await until(
					async () => (await hashOf(dashboard)) !== `#/analysis/${made.id}`,
					"the second analysis",
				);
				expect(
					await editor.getByTestId("reference-analyse-error").count(),
				).toBe(0);
				const second = (await analyses(t)).filter((one) => one.id !== made.id);
				expect(second.map((one) => one.analysis?.url)).toEqual([SHORTS]);
				expect(await asked(t, second[0]?.id ?? "")).toEqual([SHORTS]);
			} finally {
				await t.close();
			}
		},
		120_000,
	);
});

// covers(ui): reference-download
describe("the source of the template in the 레퍼런스 panel", () => {
	browserTest(
		"a video started with another person's template shows the template's source, asks for nothing until 내려받기 is pressed, and then has the reference",
		async () => {
			const t = await analysisSetup(
				VIEWPORT,
				() => ANSWER,
				(video) => ({
					FISHCUT_PROVIDER_MODULES: join(
						REPO_ROOT,
						"packages/core/providers/test/fake-download.ts",
					),
					FISHCUT_FAKE_DOWNLOAD_FILE: video,
				}),
			);
			const { page, daemon } = t;
			try {
				await t.installTemplate("received-cut", { ...FACTS, title: HOSTILE });
				const id = await t.add("받은 템플릿의 영상");
				await t.applyTemplate(id, "received-cut");
				const jobs: unknown[] = [];
				const outside: string[] = [];
				page.on("request", (request) => {
					const url = new URL(request.url());
					if (request.method() === "POST" && url.pathname.endsWith("/jobs"))
						jobs.push(request.postDataJSON());
					if (/instagram|youtube|tiktok/.test(url.hostname))
						outside.push(request.url());
				});
				const references = async () =>
					(
						(await daemon.socketJson(`/api/projects/${id}`)) as {
							doc: VideoDocument;
						}
					).doc.assets.filter((asset) => asset.kind === "reference");

				// an editor with no start window of its own: the analysis opens in its place
				await page.goto(await daemon.launchUrl());
				await page.getByTestId("continue-row").waitFor();
				const openPanel = async () => {
					await page.evaluate((hash) => {
						location.hash = hash;
					}, `#/p/${id}`);
					await page.getByTestId("rail-reference").click();
					await page.getByTestId("template-source").waitFor();
				};
				await openPanel();
				const card = page.getByTestId("template-source");
				const title = await page.title();

				// 1. the facts as the text they are: a stranger wrote them
				const text = await card.innerText();
				expect(text).toContain(
					'<img src=x onerror="document.title=1">예시 제목',
				);
				expect(text).toContain("@example_channel");
				expect(await card.locator("img").count()).toBe(0);
				expect(await card.getByRole("link").getAttribute("href")).toBe(REEL);
				expect(await page.title()).toBe(title);

				// 2. its analysis can be opened without the video
				await card.getByTestId("reference-analyse").click();
				await until(
					async () => (await hashOf(page)).startsWith("#/analysis/"),
					"the analysis in this window",
				);
				await page
					.getByTestId("ai-view")
					.getByRole("log")
					.getByText(ANSWER)
					.waitFor();
				expect((await analyses(t)).map((one) => one.analysis?.url)).toEqual([
					REEL,
				]);

				// 3. nothing was fetched by looking at it; the press fetches that one link
				await openPanel();
				expect([jobs, outside, await references()]).toEqual([[], [], []]);
				await card.getByTestId("template-source-download").click();
				await card.waitFor({ state: "detached" });
				const [reference, ...more] = await references();
				expect([reference?.props.source_url, more]).toEqual([REEL, []]);
				expect(jobs).toEqual([
					{ type: "reference.download", params: { url: REEL } },
				]);
				await page.getByTestId(`reference-${reference?.id}`).waitFor();
				expect(outside).toEqual([]);
			} finally {
				await t.close();
			}
		},
		120_000,
	);
});
