// 영상 버전 (#2205): on 모든 영상 a video is one card (#2250) and one with CapCut drafts has a 버전 N button that unfolds them under the
// cards of its row, one video at a time, and folds them again with the focus back on the button; a version's picture is
// the draft's cover; a click opens that draft in the editor (#2216), and a draft that cannot be read says so in the row.
// Real daemon, headless Chromium. Skips (with a warning) when Chromium is missing.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { createDocument, serializeDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	runScenario,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { openEditorPage } from "./edit-helpers.ts";

setDefaultTimeout(180_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

const COLOURS = ["red", "green", "blue", "orange", "purple"];

const button = (ctx: StepContext, name: string) =>
	ctx.page
		.locator("li", {
			has: ctx.page.locator(`.project-item[title$="/${name}"]`),
		})
		.getByTestId("project-versions-button");
const versions = (ctx: StepContext) => ctx.page.getByTestId("project-version");
const same = (got: unknown, want: unknown, what: string) => {
	if (JSON.stringify(got) !== JSON.stringify(want))
		throw new Error(
			`${what}: ${JSON.stringify(got)}; want ${JSON.stringify(want)}`,
		);
};

// covers(ui): video-versions
describe("모든 영상의 영상 버전", () => {
	browserTest(
		"버전 N unfolds the drafts of one video; a click opens one in the editor",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutversions."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const projects = join(tmp, "projects");
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: web, FISHCUT_PROJECTS_DIR: projects },
			});
			try {
				const video = async (name: string, count: number) => {
					const links = Array.from({ length: count }, (_, i) => {
						const path = join(tmp, "com.lveditor.draft", `${name}-v${i + 1}`);
						mkdirSync(path, { recursive: true });
						const info = join(path, "draft_info.json");
						writeFileSync(info, "{}");
						utimesSync(info, 1_700_000_000 + i, 1_700_000_000 + i);
						const r = Bun.spawnSync([
							FFMPEG,
							"-v",
							"error",
							"-y",
							"-f",
							"lavfi",
							"-i",
							`color=${COLOURS[i]}:size=${270 + name.length * 2}x480`,
							"-frames:v",
							"1",
							join(path, "draft_cover.jpg"),
						]);
						expect(r.exitCode).toBe(0);
						return {
							path,
							name,
							linked_at: "2026-12-16T00:00:00.000Z",
							sounds: [],
						};
					});
					const path = join(projects, name);
					mkdirSync(path, { recursive: true });
					writeFileSync(
						join(path, "document.json"),
						serializeDocument({
							...createDocument({ name }),
							draft_links: links,
						}),
					);
					await daemon.json("/api/projects/open", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ path }),
					});
				};
				await video("solo", 1);
				await video("after", 2);
				await video("many", 3);
				// the first version of `many` as `capcut import` leaves it: a project of its own that is no card of its own
				const copy = join(projects, "many-copy");
				mkdirSync(join(copy, "capcut-source"), { recursive: true });
				writeFileSync(
					join(copy, "document.json"),
					serializeDocument(createDocument({ name: "many-v1" })),
				);
				writeFileSync(
					join(copy, "capcut-source", "draft_meta_info.json"),
					JSON.stringify({
						draft_fold_path: join(tmp, "com.lveditor.draft", "many-v1"),
					}),
				);
				await daemon.json("/api/projects/open", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ path: copy }),
				});
				// the last version of `after` is a whole draft: the others are empty timelines no editor can open
				const whole = join(tmp, "com.lveditor.draft", "after-v2");
				for (const [rel, text] of Object.entries(syntheticDrafts())) {
					if (!rel.startsWith("synthetic-basic/")) continue;
					const file = join(whole, rel.slice("synthetic-basic/".length));
					mkdirSync(dirname(file), { recursive: true });
					writeFileSync(file, text);
				}
				const timeline = () =>
					readFileSync(join(whole, "draft_info.json"), "utf8");
				const before = timeline();
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const report = await runScenario({
					name: "videos-versions",
					url: await daemon.launchUrl(),
					daemon,
					outDir,
					viewport: { width: 1400, height: 1000 },
					steps: [
						{
							id: "unfolds-under-the-row",
							async run(ctx) {
								await ctx.page.evaluate(() => {
									location.hash = "#/videos";
								});
								await button(ctx, "many").waitFor();
								same(
									await ctx.page.locator("[data-project-id]").count(),
									3,
									"one card for one video",
								);
								same(
									await button(ctx, "solo").innerText(),
									"버전 1",
									"button of one version",
								);
								same(await button(ctx, "many").innerText(), "버전 3", "label");
								await button(ctx, "many").click();
								await versions(ctx).nth(2).locator("img").waitFor();
								same(
									await versions(ctx).locator("strong").allInnerTexts(),
									["many-v3", "many-v2", "many-v1"],
									"versions",
								);
								// the version that is open as a project has the project menu here, the others have none
								const menus = ctx.page
									.getByTestId("project-versions")
									.getByTestId("project-menu-button");
								same(await menus.count(), 1, "menus of open versions");
								await menus.first().click();
								await ctx.page.getByTestId("project-menu").waitFor();
								await ctx.page.keyboard.press("Escape");
								// the cards that follow stay in the card's own row, above the unfolded versions
								const top = async (name: string) =>
									(
										await ctx.page
											.locator(`.project-item[title$="/${name}"]`)
											.boundingBox()
									)?.y;
								same(
									await top("solo"),
									await top("many"),
									"row of the last card",
								);
								const row = await ctx.page
									.getByTestId("project-versions")
									.boundingBox();
								if (!row || row.y <= ((await top("solo")) ?? 0))
									throw new Error("the versions are not under the row");
								return "버전 3 unfolds three drafts, the last changed first, under the whole row";
							},
						},
						{
							id: "an-unreadable-draft-says-so",
							async run(ctx) {
								ctx.expectErrors(
									(e) => e.includes("422") && e.includes("/versions/"),
								);
								await versions(ctx).first().click();
								const alert = ctx.page
									.getByTestId("project-versions")
									.getByRole("alert");
								await alert.waitFor();
								if (!(await alert.innerText()).startsWith("many-v3: "))
									throw new Error(`alert: ${await alert.innerText()}`);
								same(await versions(ctx).count(), 3, "versions stay");
								return "a draft that cannot be read names itself and the versions stay";
							},
						},
						{
							id: "one-video-at-a-time-and-folds",
							async run(ctx) {
								await button(ctx, "after").click();
								await ctx.page.waitForFunction(
									() =>
										document.querySelectorAll("[data-testid=project-version]")
											.length === 2,
								);
								same(
									await button(ctx, "many").getAttribute("aria-expanded"),
									"false",
									"the other folds",
								);
								await ctx.page.getByTestId("project-versions-close").click();
								await ctx.page
									.getByTestId("project-versions")
									.waitFor({ state: "detached" });
								same(
									await button(ctx, "after").evaluate(
										(b) => b === document.activeElement,
									),
									true,
									"focus back on the button",
								);
								return "opening another video folds the first; 접기 folds and gives the focus back";
							},
						},
						{
							id: "a-version-opens-in-the-editor",
							async run(ctx) {
								await button(ctx, "after").click();
								const last = versions(ctx).first();
								same(
									await last.locator("strong").innerText(),
									"after-v2",
									"last changed",
								);
								// the editor opens in a window of its own, as a card's does
								const popup = ctx.page.waitForEvent("popup");
								await last.click();
								const editor = await popup;
								await editor.waitForURL(/#\/p\//);
								await editor.locator("[data-segment-id]").first().waitFor();
								await editor.close();
								// the opened draft is under its video, not a card more
								await ctx.page.waitForTimeout(500);
								same(
									await ctx.page.locator("[data-project-id]").count(),
									3,
									"cards",
								);
								same(
									await ctx.page.locator(".mac-count").innerText(),
									"3",
									"count of 모든 영상",
								);
								// the card shows that newest version, and opens it too
								const again = ctx.page.waitForEvent("popup");
								await ctx.page
									.locator('.project-item[title$="/after"]')
									.click();
								const newest = await again;
								await newest.waitForURL(/#\/p\//);
								await newest.locator("[data-segment-id]").first().waitFor();
								same(
									await newest.locator("h1").innerText(),
									"synthetic-basic",
									"the card's editor",
								);
								await newest.close();
								same(timeline() === before, true, "the draft is not written");
								return "after-v2 opens in the editor with its 조각; the draft file is unchanged";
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

// #2726: 「캔버스와 타임라인」 of the AI 작업실 menu opens a video as its card does: the daemon counts it as opened in the app,
// a video that lives in its newest CapCut version opens that version, and a version counts for its video.
describe("AI 작업실의 캔버스와 타임라인", () => {
	browserTest(
		"counts the open, with a version's video, in a desktop browser and in a touch browser's own tab",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutdock."));
			temps.push(tmp);
			const projects = join(tmp, "projects");
			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: await buildWeb(join(tmp, "dist")),
					FISHCUT_PROJECTS_DIR: projects,
				},
			});
			const browser = await openBrowser({
				outDir: join(tmp, "out"),
				viewport: { width: 1400, height: 1000 },
			});
			try {
				const draftsDir = join(tmp, "com.lveditor.draft");
				/** A draft an editor can open. */
				const draft = (name: string) => {
					const path = join(draftsDir, name);
					for (const [rel, text] of Object.entries(syntheticDrafts())) {
						if (!rel.startsWith("synthetic-basic/")) continue;
						const file = join(path, rel.slice("synthetic-basic/".length));
						mkdirSync(dirname(file), { recursive: true });
						writeFileSync(file, text);
					}
					return path;
				};
				/** A project opened by a program with the daemon token, which counts as nobody's open. */
				const open = async (name: string, more: object = {}, meta?: string) => {
					const path = join(projects, name);
					mkdirSync(path, { recursive: true });
					writeFileSync(
						join(path, "document.json"),
						serializeDocument({ ...createDocument({ name }), ...more }),
					);
					if (meta) {
						mkdirSync(join(path, "capcut-source"));
						writeFileSync(
							join(path, "capcut-source", "draft_meta_info.json"),
							JSON.stringify({ draft_fold_path: meta }),
						);
					}
					const r = (await daemon.json("/api/projects/open", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ path }),
					})) as { project: { id: string } };
					return r.project.id;
				};
				const linked = (path: string) => ({
					draft_links: [
						{
							path,
							name: "linked",
							linked_at: "2026-12-16T00:00:00.000Z",
							sounds: [],
						},
					],
				});
				const counted = async () => {
					const r = (await daemon.json("/api/projects")) as {
						projects: { id: string; app_opened_at?: string }[];
					};
					return r.projects
						.filter((p) => p.app_opened_at)
						.map((p) => p.id)
						.sort();
				};
				const plain = await open("plain");
				const tablet = await open("tablet");
				// a video made in CapCut: its document is empty and its card shows its draft
				const inCapcut = await open("in-capcut", linked(draft("capcut-v1")));
				// a video whose version is a project imported from its draft
				const edited = draft("edited-v1");
				const video = await open("edited", linked(edited));
				const copy = await open("edited-v1", {}, edited);

				const { page } = browser;
				await page.goto(`${await daemon.launchUrl()}#/videos`);
				const dock = page.getByTestId("ai-dock");
				const fromMenu = async (id: string) => {
					await dock
						.getByRole("combobox", { name: "영상", exact: true })
						.selectOption(id);
					await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
					const editor = await openEditorPage(page, () =>
						page.getByRole("link", { name: "캔버스와 타임라인" }).click(),
					);
					await editor.getByTestId("editor").waitFor();
					const shown = new URL(editor.url()).hash.slice("#/p/".length);
					await editor.close();
					return shown;
				};
				const becomes = (ids: string[], what: string) =>
					until(
						async () => (await counted()).join() === [...ids].sort().join(),
						what,
					);

				expect(await fromMenu(plain)).toBe(plain);
				await becomes([plain], "the plain video");

				const version = await fromMenu(inCapcut);
				expect(version).not.toBe(inCapcut);
				await becomes([plain, inCapcut, version], "the video and its version");

				expect(await fromMenu(copy)).toBe(copy);
				await becomes(
					[plain, inCapcut, version, video, copy],
					"the version's video",
				);

				// a tablet's browser has no editor window: the menu's link changes this tab, and still tells the daemon
				const touch = await browser.browser.newContext({
					viewport: { width: 900, height: 1100 },
					hasTouch: true,
					isMobile: true,
					locale: "ko-KR",
				});
				const tab = await touch.newPage();
				await tab.goto(`${await daemon.launchUrl()}#/assistant/${tablet}`);
				await tab.getByRole("button", { name: "AI 작업실 메뉴" }).click();
				await tab.getByRole("link", { name: "캔버스와 타임라인" }).click();
				await tab.getByTestId("editor").waitFor();
				expect(new URL(tab.url()).hash).toBe(`#/p/${tablet}`);
				await becomes(
					[plain, inCapcut, version, video, copy, tablet],
					"the open from a tab",
				);
			} finally {
				await browser.close();
				await daemon.stop();
			}
		},
	);
});
