// 모든 영상 (#1733): the line under a card is when the project was last opened (the folder is the tooltip), the empty page
// offers 새 영상 만들기, the sort (최근 연 순, 이름 순) is kept on the device, opening a project from a card makes it
// the newest, and each card's project menu (right click, ContextMenu key, the "..." button) renames the project
// (`document.set_name`, one history entry), takes it out of the list without touching its folder, and keeps
// "Finder에서 보기" off in a browser tab. The default name of a project made from here is the date and the time.
// A project with a picture shows its 프로젝트 포스터, one real frame the daemon drew (#1957; the blueprint cover stays
// when no Electron binary is installed), and an empty document keeps the blueprint cover. A project on a frame names it in
// the line under its poster, not over the picture (#2021).
// Real daemon, headless Chromium. Skips (with a warning) when Chromium is missing.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	runScenario,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	browserTest,
	electron,
} from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { openEditorPage, snapshot } from "./edit-helpers.ts";
import { writeFixtureProject } from "./fixture-project.ts";
import {
	checkFrameNameBelowPoster,
	checkFrameNameContrast,
	showFresh,
	stubPosters,
} from "./frame-name-helpers.ts";
import { contrastSamples } from "./text-contrast-helpers.ts";

setDefaultTimeout(180_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

const editorId = async (page: StepContext["page"]) => {
	await page.getByTestId("editor").waitFor();
	const id = await page.getByTestId("editor").getAttribute("data-project-id");
	if (!id) throw new Error("the editor shows no project id");
	return id;
};

interface Listed {
	id: string;
	name: string;
	path: string;
	opened_at?: string;
	app_opened_at?: string;
}

const listed = async (ctx: StepContext) =>
	(
		(await ctx.daemon.json("/api/projects")) as {
			projects: Listed[];
		}
	).projects;

/** A project made through the daemon's open, as the CLI does. */
const make = async (ctx: StepContext, name: string): Promise<string> => {
	const r = (await ctx.daemon.json("/api/projects/open", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ create: true, name }),
	})) as { project: { id: string } };
	return r.project.id;
};

/** The names of the cards in the order the page shows them. */
const shownNames = (page: StepContext["page"]) =>
	page.$$eval(".mac-wall-grid li strong", (els) =>
		els.map((e) => e.textContent ?? ""),
	);

const later = (ms = 15) => new Promise((r) => setTimeout(r, ms));

// 4ef925655: the search hint and selected sidebar count are small text on
// tinted surfaces; both must stay readable when the system theme changes.
async function checkSidebarContrast(page: StepContext["page"]) {
	const hint = page.getByRole("searchbox", { name: "영상 검색" });
	const selected = page.locator(
		'[data-testid="nav-videos"][aria-current="page"] .mac-count',
	);
	expect(
		await hint.evaluate((input) => input.matches(":placeholder-shown")),
	).toBe(true);
	expect(await selected.innerText()).toMatch(/^\d+$/);
	try {
		for (const colorScheme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
			await page.waitForFunction(
				(theme) => document.documentElement.dataset.theme === theme,
				colorScheme,
			);
			const counts = await selected.evaluateAll(contrastSamples);
			expect(counts).toHaveLength(1);
			expect(counts[0]?.ratio, colorScheme).toBeGreaterThanOrEqual(4.5);
			for (const hovered of [false, true]) {
				if (hovered) await hint.hover();
				else await selected.hover();
				const hints = await hint.evaluateAll(
					contrastSamples,
					"::placeholder" as const,
				);
				expect(hints).toHaveLength(1);
				expect(
					hints[0]?.ratio,
					`${colorScheme} hover=${hovered}`,
				).toBeGreaterThanOrEqual(4.5);
			}
		}
	} finally {
		await page.emulateMedia({ colorScheme: null, reducedMotion: null });
	}
}

const DEFAULT_NAME = /^20\d\d-\d\d-\d\d \d\d\.\d\d$/;

// covers(ui): start-template-card
describe("모든 영상", () => {
	browserTest(
		"last-opened time, empty page, sort, project menu (rename, take out of the list)",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutvideos."));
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
				const ids: Record<string, string> = {};
				const report = await runScenario({
					name: "videos",
					url: await daemon.launchUrl(),
					daemon,
					outDir,
					viewport: { width: 1400, height: 900 },
					steps: [
						{
							id: "empty-page-offers-new",
							async run(ctx) {
								await ctx.page.evaluate(() => {
									location.hash = "#/videos";
								});
								const button = ctx.page.getByTestId("videos-empty-new");
								await button.waitFor();
								if (await ctx.page.getByTestId("videos-sort").count())
									throw new Error("a sort control over no projects");
								const text = await ctx.page.locator(".mac-empty").innerText();
								if (text !== "아직 연 영상이 없습니다.")
									throw new Error(`empty text: ${text}`);
								const editor = await openEditorPage(ctx.page, () =>
									button.click(),
								);
								const id = await editorId(editor);
								expect(new URL(ctx.page.url()).hash).toBe("#/videos");
								await editor.close();
								const s = await snapshot(ctx.daemon, id);
								if (s.doc.frame || s.project.undo.length !== 0)
									throw new Error("not an empty document");
								// the default name is the date and the time, and the daemon's folder is its day and minute
								if (!DEFAULT_NAME.test(s.doc.name))
									throw new Error(`default name ${s.doc.name}`);
								const folder = (await listed(ctx)).find(
									(p) => p.id === id,
								)?.path;
								if (!/\/\d{6}-\d{4}(-\d+)?$/.test(folder ?? ""))
									throw new Error(`folder ${folder}`);
								ids.blank = id;
								return `the empty page's button made an empty document named ${s.doc.name} in ${folder}`;
							},
						},
						{
							id: "cards-show-time-not-path",
							async run(ctx) {
								ids.cat = await make(ctx, "고양이 2");
								await later();
								ids.dog = await make(ctx, "고양이 10");
								await later();
								ids.ant = await make(ctx, "개미");
								await ctx.page.goto(await ctx.daemon.launchUrl());
								await ctx.page.evaluate(() => {
									location.hash = "#/videos";
								});
								await ctx.page.locator(".mac-wall-grid").waitFor();
								await checkSidebarContrast(ctx.page);
								const projects = await listed(ctx);
								for (const id of Object.values(ids)) {
									const card = ctx.page.locator(`[data-project-id="${id}"]`);
									const line = await card
										.getByTestId("project-opened")
										.innerText();
									if (!/^오늘 \d\d:\d\d$/.test(line))
										throw new Error(`${id} line ${line}`);
									if (
										(await card.getAttribute("title")) !==
										projects.find((p) => p.id === id)?.path
									)
										throw new Error(`${id} tooltip is not its folder`);
									if (await card.locator(".path-text").count())
										throw new Error("the path is still on the card");
									const stamp = await card
										.getByTestId("project-opened")
										.getAttribute("datetime");
									if (stamp !== projects.find((p) => p.id === id)?.opened_at)
										throw new Error(`${id} datetime ${stamp}`);
								}
								return "every card shows 오늘 hh:mm, its tooltip is the folder, no path line";
							},
						},
						{
							id: "sort-recent-then-name-kept",
							async run(ctx) {
								const sort = ctx.page.getByTestId("videos-sort");
								// default: the project opened last is first
								const projects = await listed(ctx);
								const recent = [...projects]
									.sort(
										(a, b) =>
											Date.parse(b.opened_at ?? "") -
											Date.parse(a.opened_at ?? ""),
									)
									.map((p) => p.name);
								const first = await shownNames(ctx.page);
								if (first.join("|") !== recent.join("|"))
									throw new Error(
										`recent: ${first.join("|")}, want ${recent.join("|")}`,
									);
								if (first[0] !== "개미") throw new Error(`first ${first[0]}`);
								await sort.selectOption({ label: "이름 순" });
								const byName = await shownNames(ctx.page);
								const want = [...first].sort((a, b) =>
									a.localeCompare(b, "ko", {
										numeric: true,
										sensitivity: "base",
									}),
								);
								if (byName.join("|") !== want.join("|"))
									throw new Error(`name: ${byName.join("|")}`);
								// numbers count by value: "고양이 2" before "고양이 10"
								if (byName.indexOf("고양이 2") > byName.indexOf("고양이 10"))
									throw new Error("고양이 10 sorted before 고양이 2");
								// kept on this device
								await ctx.page.reload();
								await ctx.page.locator(".mac-wall-grid").waitFor();
								const kept = await ctx.page
									.getByTestId("videos-sort")
									.inputValue();
								if (kept !== "name")
									throw new Error(`sort after reload ${kept}`);
								await ctx.page
									.getByTestId("videos-sort")
									.selectOption({ label: "최근 연 순" });
								return `recent: ${first.join(", ")}; name: ${byName.join(", ")}; the choice survives a reload`;
							},
						},
						{
							id: "opening-from-a-card-makes-it-newest",
							async run(ctx) {
								const before = await listed(ctx);
								const oldest = [...before].sort(
									(a, b) =>
										Date.parse(a.opened_at ?? "") -
										Date.parse(b.opened_at ?? ""),
								)[0];
								if (!oldest) throw new Error("no projects");
								await later(20);
								const editor = await openEditorPage(ctx.page, () =>
									ctx.page.locator(`[data-project-id="${oldest.id}"]`).click(),
								);
								const id = await editorId(editor);
								expect(new URL(ctx.page.url()).hash).toBe("#/videos");
								// a window that loads its video again is no second open by the person (#2656)
								const inApp = async () =>
									(await listed(ctx)).find((p) => p.id === id)?.app_opened_at;
								await until(
									async () => (await inApp()) !== undefined,
									"the card's open counted as one in the app",
								);
								const openedInApp = await inApp();
								await later(20);
								await editor.reload();
								await editor.getByTestId("editor").waitFor();
								if ((await inApp()) !== openedInApp)
									throw new Error("a reload moved app_opened_at");
								await editor.close();
								if (id !== oldest.id) throw new Error(`opened ${id}`);
								const after = await listed(ctx);
								const stamp = after.find((p) => p.id === oldest.id)?.opened_at;
								if (
									Date.parse(stamp ?? "") <= Date.parse(oldest.opened_at ?? "")
								)
									throw new Error(
										`opened_at did not move: ${oldest.opened_at} -> ${stamp}`,
									);
								await ctx.page.locator(".mac-wall-grid").waitFor();
								const names = await shownNames(ctx.page);
								if (names[0] !== oldest.name)
									throw new Error(`first ${names[0]}, not ${oldest.name}`);
								// another client opens another video later, as an agent does: first on 모든 영상, not in the row
								const other = after.find((p) => p.id !== oldest.id);
								if (!other) throw new Error("only one project");
								await later(20);
								await ctx.daemon.socketJson("/api/projects/open", {
									method: "POST",
									headers: { "content-type": "application/json" },
									body: JSON.stringify({ path: other.path }),
								});
								await ctx.page.reload();
								await ctx.page.locator(".mac-wall-grid").waitFor();
								const reread = await shownNames(ctx.page);
								if (reread[0] !== other.name)
									throw new Error(`모든 영상 starts with ${reread[0]}`);
								await ctx.page.evaluate(() => {
									location.hash = "#/library";
								});
								const row = ctx.page.getByTestId("continue-row");
								await row.waitFor();
								const rowNames = await row
									.locator(".project-item strong")
									.allInnerTexts();
								if (rowNames[0] !== oldest.name || rowNames[1] !== other.name)
									throw new Error(`continue row is ${rowNames.join(", ")}`);
								return `${oldest.name}, opened from its card, stays first in 이어서 만들기 after ${other.name} was opened over the socket, which is first on 모든 영상`;
							},
						},
						{
							id: "menu-ways-and-focus",
							async run(ctx) {
								await ctx.page.evaluate(() => {
									location.hash = "#/videos";
								});
								await ctx.page.locator(".mac-wall-grid").waitFor();
								const card = ctx.page.locator(`[data-project-id="${ids.ant}"]`);
								const menu = ctx.page.getByTestId("project-menu");
								const focused = () =>
									ctx.page.evaluate(
										() =>
											document.activeElement?.getAttribute("data-project-id") ??
											document.activeElement?.getAttribute("data-menu-for"),
									);
								// right click
								await card.click({ button: "right" });
								await menu.waitFor();
								const items = await menu
									.locator("[role=menuitem]")
									.evaluateAll((els) =>
										els.map((e) => [
											e.getAttribute("data-testid"),
											e.getAttribute("aria-disabled"),
											e.getAttribute("title"),
										]),
									);
								const ids3 = items.map((i) => i[0]).join(",");
								if (
									ids3 !==
									"menu-item-rename,menu-item-reveal,menu-item-done,menu-item-remove"
								)
									throw new Error(`items ${ids3}`);
								// no delete anywhere in the menu
								const text = await menu.innerText();
								if (/삭제|지우기/.test(text))
									throw new Error(`a delete item: ${text}`);
								// a browser tab cannot show Finder: the item is off and says why
								const reveal = items.find((i) => i[0] === "menu-item-reveal");
								if (reveal?.[1] !== "true" || !reveal[2])
									throw new Error(`reveal ${JSON.stringify(reveal)}`);
								await ctx.page.keyboard.press("Escape");
								await menu.waitFor({ state: "detached" });
								if ((await focused()) !== ids.ant)
									throw new Error(`focus after Escape: ${await focused()}`);
								// the ContextMenu key and Shift+F10 on the focused card
								for (const key of ["ContextMenu", "Shift+F10"]) {
									await card.focus();
									await ctx.page.keyboard.press(key);
									await menu.waitFor();
									await ctx.page.keyboard.press("Escape");
									await menu.waitFor({ state: "detached" });
								}
								// the "..." button of the card opens the same menu and gives the focus back
								await card.hover();
								const more = ctx.page.locator(`[data-menu-for="${ids.ant}"]`);
								await more.click();
								await menu.waitFor();
								if ((await more.getAttribute("aria-expanded")) !== "true")
									throw new Error("the button does not say its menu is open");
								await ctx.page.keyboard.press("Escape");
								await menu.waitFor({ state: "detached" });
								if ((await focused()) !== ids.ant)
									throw new Error(`focus after the button: ${await focused()}`);
								return "right click, ContextMenu key, Shift+F10 and the button open one menu of rename, Finder (off in a tab), 완료로 옮기기, take out; no delete; Escape returns the focus";
							},
						},
						{
							id: "rename",
							async run(ctx) {
								const card = ctx.page.locator(`[data-project-id="${ids.ant}"]`);
								await card.click({ button: "right" });
								await ctx.page.getByTestId("menu-item-rename").click();
								const dialog = ctx.page.getByTestId("rename-dialog");
								await dialog.waitFor();
								// d0027efff: dialog motion follows the theme duration, including a zero-duration preference.
								for (const ms of [0, 37, 250, 519]) {
									const duration = await dialog.evaluate((el, ms) => {
										(el as HTMLElement).style.setProperty("--dur", `${ms}ms`);
										const form = el.querySelector("form");
										if (!form) throw new Error("missing rename form");
										return (
											parseFloat(getComputedStyle(form).animationDuration) *
											1000
										);
									}, ms);
									expect(duration).toBeCloseTo(ms, 3);
								}
								await dialog.evaluate((el) =>
									(el as HTMLElement).style.removeProperty("--dur"),
								);
								const field = ctx.page.getByTestId("rename-name");
								if ((await field.inputValue()) !== "개미")
									throw new Error("the field does not start with the name");
								if (
									!(await field.evaluate((e) => e === document.activeElement))
								)
									throw new Error("the name field has no focus");
								// an empty name cannot be saved
								await field.fill("  ");
								if (!(await ctx.page.getByTestId("rename-save").isDisabled()))
									throw new Error("save is on for an empty name");
								// Escape in the field closes the dialog and changes nothing
								await ctx.page.keyboard.press("Escape");
								await dialog.waitFor({ state: "detached" });
								if (
									(await snapshot(ctx.daemon, ids.ant ?? "")).doc.name !==
									"개미"
								)
									throw new Error("a cancelled rename changed the name");
								await card.click({ button: "right" });
								await ctx.page.getByTestId("menu-item-rename").click();
								await ctx.page.getByTestId("rename-name").fill("  병정개미 ");
								await ctx.page.keyboard.press("Enter");
								await dialog.waitFor({ state: "detached" });
								await card.locator("strong", { hasText: "병정개미" }).waitFor();
								const s = await snapshot(ctx.daemon, ids.ant ?? "");
								if (s.doc.name !== "병정개미")
									throw new Error(`daemon name ${s.doc.name}`);
								const last = s.project.undo.at(-1);
								if (
									s.project.undo.length !== 1 ||
									last?.label !== "이름 바꾸기"
								)
									throw new Error(`history ${JSON.stringify(s.project.undo)}`);
								if ((await card.locator("strong").innerText()) !== "병정개미")
									throw new Error("the card shows the old name");
								return "rename: Escape cancels, an empty name cannot be saved, Enter saves the trimmed name as one history entry 이름 바꾸기";
							},
						},
						{
							id: "take-out-of-the-list",
							async run(ctx) {
								const target = ids.cat ?? "";
								const folder = (await listed(ctx)).find(
									(p) => p.id === target,
								)?.path;
								if (!folder) throw new Error("no folder for the project");
								const card = ctx.page.locator(`[data-project-id="${target}"]`);
								await card.click({ button: "right" });
								await ctx.page.getByTestId("menu-item-remove").click();
								await card.waitFor({ state: "detached" });
								if ((await listed(ctx)).some((p) => p.id === target))
									throw new Error("the daemon still lists the project");
								// nothing was deleted: the folder and its document are on disk
								if (!existsSync(join(folder, "document.json")))
									throw new Error("the project's document is gone");
								// the sidebar count follows, and the keyboard is not lost on <body>
								const count = await ctx.page
									.getByTestId("nav-videos")
									.locator(".mac-count")
									.innerText();
								if (Number(count) !== (await listed(ctx)).length)
									throw new Error(`sidebar count ${count}`);
								const at = await ctx.page.evaluate(
									() => document.activeElement?.tagName,
								);
								if (at === "BODY")
									throw new Error("the focus fell back to the page");
								// opening the folder again brings it back
								await ctx.daemon.json("/api/projects/open", {
									method: "POST",
									headers: { "content-type": "application/json" },
									body: JSON.stringify({ path: folder }),
								});
								// the daemon tells the window that the list changed: no click, no focus (#2186)
								await card.waitFor();
								return "목록에서 빼기 closed the project, left its folder, and the folder opens again";
							},
						},
						{
							id: "rendered-poster",
							async run(ctx) {
								// 프로젝트 포스터 (#1957): a project with a picture gets one real frame drawn by the daemon; the
								// empty documents keep their blueprint cover
								const dir = join(tmp, "with-clip");
								writeFixtureProject(dir);
								const opened = (await ctx.daemon.json("/api/projects/open", {
									method: "POST",
									headers: { "content-type": "application/json" },
									body: JSON.stringify({ path: dir }),
								})) as { project: { id: string; poster_url?: string } };
								if (!opened.project.poster_url)
									throw new Error("the summary has no poster_url");
								const card = ctx.page.locator(
									`[data-project-id="${opened.project.id}"]`,
								);
								await card.waitFor();
								if (!electron.ok) {
									if ((await card.locator(".blueprint-poster").count()) !== 1)
										throw new Error(
											"no blueprint cover while nothing can be drawn",
										);
									return "no Electron binary here: the card keeps its blueprint cover";
								}
								await card
									.locator(".rendered-poster img")
									.waitFor({ timeout: 60_000 });
								await until(
									() =>
										card
											.locator(".rendered-poster img")
											.evaluate(
												(i) =>
													(i as HTMLImageElement).complete &&
													(i as HTMLImageElement).naturalWidth > 0,
											),
									"the rendered poster to load",
								);
								const blank = ctx.page.locator(
									`[data-project-id="${ids.ant}"] .blueprint-poster`,
								);
								if ((await blank.count()) !== 1)
									throw new Error("an empty document lost its blueprint cover");
								return "a project with a clip shows its rendered poster; an empty document keeps the blueprint cover";
							},
						},
						{
							id: "frame-name-below-poster",
							async run(ctx) {
								// #2021: a project made on a frame names it in the line under the poster, never over the picture,
								// on 모든 영상 and on the home's continue row, before its picture arrives and after, in one place
								const id = await make(ctx, "틀 이름 영상");
								await ctx.daemon.json(`/api/projects/${id}/apply`, {
									method: "POST",
									headers: { "content-type": "application/json" },
									body: JSON.stringify({
										actor: "ai",
										label: "Put the project on a frame",
										commands: [
											{ type: "frame.apply", params: { frame: "letterbox" } },
										],
									}),
								});
								const seen: string[] = [];
								for (const view of ["#/videos", "#/library"]) {
									const places = [];
									for (const picture of [false, true]) {
										const posters = await stubPosters(
											ctx.page,
											picture ? "picture" : "pending",
										);
										try {
											await showFresh(ctx.page, view);
											places.push(
												await checkFrameNameBelowPoster(ctx.page, {
													id,
													label: "레터박스",
													framed: [id],
													picture,
													asked: posters.asked,
												}),
											);
										} finally {
											await posters.stop();
										}
									}
									const [waiting, drawn] = places;
									if (
										!waiting ||
										!drawn ||
										Math.abs(waiting.x - drawn.x) > 0.5 ||
										Math.abs(waiting.y - drawn.y) > 0.5
									)
										throw new Error(
											`${view}: the 틀 이름 moved when the picture came: ${JSON.stringify(places)}`,
										);
									seen.push(
										`${view} at ${Math.round(drawn.x)},${Math.round(drawn.y)}`,
									);
								}
								await checkFrameNameContrast(ctx.page, id);
								return `the frame's name is under the poster before and after its picture, unmoved (${seen.join("; ")}), the card's name is the project's, 4.5:1 in both appearances`;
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
