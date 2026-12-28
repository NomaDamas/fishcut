// 진행 중 / 완료 (#2083): 모든 영상 has two tabs. A project with a complete publish record is in 완료 with no step by the
// person; the card menu's 완료로 옮기기 and 진행 중으로 되돌리기 move a card between the tabs and the daemon keeps the
// choice; the sidebar's count and the home's 이어서 만들기 are the projects in progress; a search looks inside the tab and
// offers the other tab when that is where the match is.
// Real daemon, headless Chromium. Skips (with a warning) when Chromium is missing.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	runScenario,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

setDefaultTimeout(180_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

interface Listed {
	id: string;
	name: string;
	path: string;
	done?: { done: boolean; by: string | null; override: string | null };
}

const listed = async (ctx: StepContext) =>
	(
		(await ctx.daemon.json("/api/projects")) as {
			projects: Listed[];
		}
	).projects;

const make = async (ctx: StepContext, name: string): Promise<string> => {
	const r = (await ctx.daemon.json("/api/projects/open", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ create: true, name }),
	})) as { project: { id: string } };
	return r.project.id;
};

/** The names of the cards the page shows, in order. */
const shownNames = (page: StepContext["page"]) =>
	page.$$eval(".mac-wall-grid li strong", (els) =>
		els.map((e) => e.textContent ?? ""),
	);

/** A read of the list the way a window does when it gets the focus back (the toolbar has no 새로 고침 any more, #2186). */
const reread = (page: StepContext["page"]) =>
	page.evaluate(() => window.dispatchEvent(new Event("focus")));

const sameNames = (got: string[], want: string[], what: string) => {
	if ([...got].sort().join("|") !== [...want].sort().join("|"))
		throw new Error(`${what}: ${got.join(", ")}; want ${want.join(", ")}`);
};

// covers(ui): project-done
describe("모든 영상의 진행 중 / 완료 탭", () => {
	browserTest(
		"a publish record makes a project 완료, the menu moves a card both ways, search stays in the tab",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutdone."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				},
			});
			try {
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const data = join(daemon.socket, "..", "data");
				const ids: Record<string, string> = {};
				const tab = (ctx: StepContext, which: "active" | "done") =>
					ctx.page.getByTestId(`videos-tab-${which}`);
				const goVideos = async (ctx: StepContext) => {
					await ctx.page.goto(await ctx.daemon.launchUrl());
					await ctx.page.evaluate(() => {
						location.hash = "#/videos";
					});
					await ctx.page.getByTestId("videos-tabs").waitFor();
				};
				const report = await runScenario({
					name: "videos-done",
					url: await daemon.launchUrl(),
					daemon,
					outDir,
					viewport: { width: 1400, height: 900 },
					steps: [
						{
							id: "published-project-is-done-without-a-step",
							async run(ctx) {
								ids.first = await make(ctx, "첫번째 영상");
								ids.second = await make(ctx, "두번째 영상");
								ids.posted = await make(ctx, "게시한 영상");
								const path = (await listed(ctx)).find(
									(p) => p.id === ids.posted,
								)?.path;
								// a 게시 기록 as the publisher wrote it, status complete
								const records = join(data, "publishing", "records");
								mkdirSync(records, { recursive: true });
								writeFileSync(
									join(records, "pub-done-1.json"),
									JSON.stringify({
										id: "pub-done-1",
										project: path,
										channelId: "c1",
										platform: "youtube",
										filename: "out.mp4",
										sha256: "00",
										bytes: 1,
										title: "t",
										privacy: "private",
										status: "complete",
										approval: "a",
										createdAt: new Date().toISOString(),
									}),
								);
								await goVideos(ctx);
								await ctx.page.locator(".mac-wall-grid").waitFor();
								// opens on 진행 중
								if (
									(await tab(ctx, "active").getAttribute("aria-selected")) !==
									"true"
								)
									throw new Error("the page does not open on 진행 중");
								sameNames(
									await shownNames(ctx.page),
									["첫번째 영상", "두번째 영상"],
									"진행 중",
								);
								const labels = [
									await tab(ctx, "active").innerText(),
									await tab(ctx, "done").innerText(),
								];
								if (
									!labels[0]?.startsWith("진행 중 2") ||
									!labels[1]?.startsWith("완료 1")
								)
									throw new Error(`tab labels ${labels.join(" | ")}`);
								await tab(ctx, "done").click();
								await ctx.page
									.locator(`[data-project-id="${ids.posted}"]`)
									.waitFor();
								sameNames(await shownNames(ctx.page), ["게시한 영상"], "완료");
								return "the page opens on 진행 중 (2); the published project is in 완료 (1) with no step by the person";
							},
						},
						{
							id: "sidebar-count-and-continue-row-are-in-progress",
							async run(ctx) {
								const count = await ctx.page
									.getByTestId("nav-videos")
									.locator(".mac-count")
									.innerText();
								if (count !== "2") throw new Error(`sidebar count ${count}`);
								await ctx.page.evaluate(() => {
									location.hash = "#/library";
								});
								const row = ctx.page.getByTestId("continue-row");
								await row.waitFor();
								const names = await row
									.locator(".project-item strong")
									.allInnerTexts();
								sameNames(
									names,
									["첫번째 영상", "두번째 영상"],
									"이어서 만들기",
								);
								return "the sidebar says 2 and 이어서 만들기 lists the two in progress, not the published one";
							},
						},
						{
							id: "menu-moves-a-card-to-done-and-back",
							async run(ctx) {
								await ctx.page.evaluate(() => {
									location.hash = "#/videos";
								});
								await ctx.page.locator(".mac-wall-grid").waitFor();
								const first = ctx.page.locator(
									`[data-project-id="${ids.first}"]`,
								);
								await first.click({ button: "right" });
								const labels = await ctx.page
									.getByTestId("project-menu")
									.locator("[role=menuitem]")
									.allInnerTexts();
								if (!labels.includes("완료로 옮기기"))
									throw new Error(`menu ${labels.join(" | ")}`);
								await ctx.page.getByTestId("menu-item-done").click();
								await first.waitFor({ state: "detached" });
								const notice = await ctx.page
									.getByTestId("wall-notice")
									.innerText();
								if (notice !== "완료로 옮겼습니다: 첫번째 영상")
									throw new Error(`notice ${notice}`);
								const row = (await listed(ctx)).find((p) => p.id === ids.first);
								if (
									row?.done?.done !== true ||
									row.done.by !== "person" ||
									row.done.override !== "done"
								)
									throw new Error(
										`done of the project ${JSON.stringify(row?.done)}`,
									);
								// the card is gone: the focus goes to the sort, not to the page and not to a tab
								const at = await ctx.page.evaluate(
									() =>
										document.activeElement?.getAttribute("data-testid") ??
										document.activeElement?.tagName,
								);
								if (at !== "videos-sort")
									throw new Error(`the focus is on ${at}, not on the sort`);
								const count = await ctx.page
									.getByTestId("nav-videos")
									.locator(".mac-count")
									.innerText();
								if (count !== "1") throw new Error(`sidebar count ${count}`);
								await tab(ctx, "done").click();
								await first.waitFor();
								sameNames(
									await shownNames(ctx.page),
									["게시한 영상", "첫번째 영상"],
									"완료",
								);
								// back: the card in 완료 offers 진행 중으로 되돌리기
								await first.click({ button: "right" });
								if (
									(await ctx.page
										.getByTestId("menu-item-reopen")
										.innerText()) !== "진행 중으로 되돌리기"
								)
									throw new Error("no 진행 중으로 되돌리기");
								await ctx.page.getByTestId("menu-item-reopen").click();
								await first.waitFor({ state: "detached" });
								await tab(ctx, "active").click();
								await first.waitFor();
								return "완료로 옮기기 moves the card to 완료 (the daemon says by person), the sidebar drops to 1, 진행 중으로 되돌리기 brings it back";
							},
						},
						{
							id: "revert-of-a-published-project-holds",
							async run(ctx) {
								await tab(ctx, "done").click();
								const posted = ctx.page.locator(
									`[data-project-id="${ids.posted}"]`,
								);
								await posted.click({ button: "right" });
								await ctx.page.getByTestId("menu-item-reopen").click();
								await posted.waitFor({ state: "detached" });
								// the record is still there; the revert wins until a later publish completes
								await reread(ctx.page);
								await tab(ctx, "active").click();
								await posted.waitFor();
								await ctx.page.reload();
								await ctx.page.getByTestId("videos-tabs").waitFor();
								await ctx.page.locator(".mac-wall-grid").waitFor();
								sameNames(
									await shownNames(ctx.page),
									["첫번째 영상", "두번째 영상", "게시한 영상"],
									"진행 중 after a reload",
								);
								const row = (await listed(ctx)).find(
									(p) => p.id === ids.posted,
								);
								if (row?.done?.done !== false || row.done.override !== "active")
									throw new Error(
										`done of the project ${JSON.stringify(row?.done)}`,
									);
								return "a published project reverted to 진행 중 stays there after a re-read and a reload";
							},
						},
						{
							id: "search-stays-in-the-tab",
							async run(ctx) {
								// put one project in 완료 again, then look for it from 진행 중
								await ctx.daemon.json(`/api/projects/${ids.second}/done`, {
									method: "POST",
									headers: { "content-type": "application/json" },
									body: JSON.stringify({ state: "done" }),
								});
								// the daemon tells the window: no click, no focus (#2186)
								await until(
									async () =>
										(await tab(ctx, "done").innerText()).startsWith("완료 1"),
									"the 완료 tab to count the project the daemon moved",
								);
								await tab(ctx, "active").click();
								await ctx.page
									.getByRole("searchbox", { name: "영상 검색" })
									.fill("두번째");
								await ctx.page.getByTestId("videos-tab-empty").waitFor();
								const text = await ctx.page
									.getByTestId("videos-tab-empty")
									.innerText();
								if (text !== "찾는 영상이 없습니다.")
									throw new Error(`empty text ${text}`);
								const other = ctx.page.getByTestId("videos-other-tab");
								if ((await other.innerText()) !== "완료에서 1개 보기")
									throw new Error(
										`other tab button ${await other.innerText()}`,
									);
								await other.click();
								await ctx.page
									.locator(`[data-project-id="${ids.second}"]`)
									.waitFor();
								sameNames(
									await shownNames(ctx.page),
									["두번째 영상"],
									"완료 search",
								);
								// the tab counts follow the search
								const labels = [
									await tab(ctx, "active").innerText(),
									await tab(ctx, "done").innerText(),
								];
								if (
									!labels[0]?.startsWith("진행 중 0") ||
									!labels[1]?.startsWith("완료 1")
								)
									throw new Error(`tab labels ${labels.join(" | ")}`);
								return "a search matches inside the tab; 진행 중 offers the 완료 match and the button switches to it";
							},
						},
					],
				});
				const lines = reportLines(report, outDir);
				console.log(lines.join("\n"));
				expect(report.status, lines.at(-1)).toBe("pass");
			} finally {
				await daemon.stop();
			}
		},
	);
});
