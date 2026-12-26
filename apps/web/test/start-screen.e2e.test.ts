// The start screen's template cards (#774, UI side of start-template-card): the home screen shows one card per
// template with its example poster, a card starts a project in one step (no 만들기 button) and records its style, and the continue row lists the projects opened before. Real daemon, headless Chromium.
// The page also has the saved theme on <html> before the first paint (#1682).
// Skips (with a warning) when Chromium is missing.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	runScenario,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import {
	homeTemplateGroups,
	skillTemplateGroups,
} from "../src/entities/template-card/index.ts";
import { settingsHash } from "../src/shared/lib/settings-nav.ts";
import { openEditorPage, snapshot } from "./edit-helpers.ts";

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

// covers(ui): start-template-card, style-poster
describe("the start screen's template cards", () => {
	browserTest(
		"cards with example posters, one-step start recording the style, continue row",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutstart."));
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
				let first = "";
				let firstEditor: StepContext["page"];
				const report = await runScenario({
					name: "start-screen",
					url: `${await daemon.launchUrl()}#/library`,
					daemon,
					outDir,
					viewport: { width: 1500, height: 1000 },
					steps: [
						{
							id: "cards-with-posters",
							async run(ctx) {
								await ctx.page.getByTestId("new-project").waitFor();
								const cards = ctx.page.getByTestId("template-card");
								// one card per installed frame skill and the blank document, each with its example poster
								const n = await cards.count();
								const expectedGroups = skillTemplateGroups(
									(
										(await daemon.json("/api/skills/manage")) as {
											skills: {
												name: string;
												frame?: string;
												styles: string[];
												enabled: boolean;
											}[];
										}
									).skills,
								);
								if (n !== expectedGroups.length + 1)
									throw new Error(
										`${n} cards, expected ${expectedGroups.length + 1}`,
									);
								const posters = await ctx.page
									.locator("[data-testid=template-card] .mac-poster")
									.count();
								if (posters !== n)
									throw new Error(`${posters} posters for ${n} cards`);
								// a card on its style's own frame shows the style's real poster (a loaded image)
								await ctx.page.waitForFunction(() =>
									Array.from(
										document.querySelectorAll<HTMLImageElement>(
											"[data-default=true] .style-poster img",
										),
									).every((image) => image.complete),
								);
								const real = await ctx.page.$$eval(
									"[data-default=true] .style-poster img",
									(imgs) =>
										imgs.map((i) => (i as HTMLImageElement).naturalWidth),
								);
								if (real.length === 0 || real.some((w) => w === 0))
									throw new Error(
										`style posters did not load: ${real.join(",")}`,
									);
								for (const id of ["top-list--list-card", "diagram--manim-dark"])
									if (!(await ctx.page.locator(`[data-card="${id}"]`).count()))
										throw new Error(`no card ${id}`);
								// no 만들기 button and no continue row before any project was opened
								if (await ctx.page.getByTestId("project-new").count())
									throw new Error("the start screen still has a 만들기 step");
								if (await ctx.page.getByTestId("continue-row").count())
									throw new Error("a continue row without projects");
								return `${n} skill template cards and blank, each with a poster`;
							},
						},
						{
							// #1732: a card shows the style's name (and the frame's after a comma on another frame), the card line
							// and nothing else; the long rule sentence is the tooltip. The big tile it lined up with is gone (#2091:
							// the home starts with a prompt)
							id: "card-text",
							async run(ctx) {
								const rows = await ctx.page.$$eval(
									"[data-testid=template-card][data-card]:not([data-card=''])",
									(els) =>
										els.map((e) => ({
											id: e.getAttribute("data-card") ?? "",
											name: e.querySelector(".mac-start-name")?.textContent,
											line: e.querySelector(".mac-start-summary")?.textContent,
											tip: e.getAttribute("title"),
											slot: e.querySelector(".frame-poster-screen")
												?.textContent,
										})),
								);
								const expected = skillTemplateGroups(
									(
										(await ctx.daemon.json("/api/skills/manage")) as {
											skills: {
												name: string;
												frame?: string;
												styles: string[];
												enabled: boolean;
											}[];
										}
									).skills,
								);
								if (rows.length !== expected.length)
									throw new Error(`${rows.length} skill template cards`);
								for (const group of expected) {
									const row = rows.find((r) => r.id === group.defaultCard.id);
									if (!row) throw new Error(`no card ${group.skill.name}`);
									if (!row.name?.includes(group.frame.label))
										throw new Error(`${group.skill.name} frame ${row.name}`);
								}
								const multi = ctx.page.locator(
									'[data-testid="skill-template-card"] [data-testid="skill-style-choice"]',
								);
								if ((await multi.count()) > 1) {
									const first = multi.first();
									const second = multi.nth(1);
									await second.click();
									if ((await second.getAttribute("aria-pressed")) !== "true")
										throw new Error("style choice did not update");
									await first.click();
								}
								return `${rows.length} skill template cards group existing style/frame choices`;
							},
						},
						{
							id: "card-starts-in-one-step",
							async run(ctx) {
								firstEditor = await openEditorPage(ctx.page, () =>
									ctx.page.locator('[data-card="dev-demo--letterbox"]').click(),
								);
								first = await editorId(firstEditor);
								expect(new URL(ctx.page.url()).hash).toBe("#/library");
								const s = await snapshot(ctx.daemon, first);
								if (s.doc.frame !== "letterbox")
									throw new Error(`frame ${s.doc.frame}`);
								if (s.doc.style !== "dev-demo")
									throw new Error(`style ${s.doc.style}`);
								const listed = (await ctx.daemon.json("/api/projects")) as {
									projects: { id: string; style?: string | null }[];
								};
								if (
									listed.projects.find((p) => p.id === first)?.style !==
									"dev-demo"
								)
									throw new Error("the project list does not carry the style");
								if (s.project.undo.length !== 1)
									throw new Error(`${s.project.undo.length} history entries`);
								return "one click: the letterbox project is open with style dev-demo, one history entry";
							},
						},
						{
							id: "continue-row",
							async run(ctx) {
								const row = ctx.page.getByTestId("continue-row");
								await row.waitFor();
								const item = row.locator(`[data-project-id="${first}"]`);
								if (!(await item.count()))
									throw new Error(
										"the opened project is not in the continue row",
									);
								const count = ctx.page.context().pages().length;
								await item.click();
								const id = await editorId(firstEditor);
								expect(ctx.page.context().pages()).toHaveLength(count);
								expect(await row.isVisible()).toBe(true);
								await firstEditor.close();
								if (id !== first) throw new Error(`opened ${id}, not ${first}`);
								return "the continue row opens the project again";
							},
						},
						{
							// #1682: the early script puts the saved theme on <html> before the first paint. The main module
							// is held back, so the page is checked as it stands styled before the app has run.
							id: "theme-before-first-paint",
							async run(ctx) {
								const page = ctx.page;
								const seen: string[] = [];
								for (const stored of ["system", "light", "dark"] as const) {
									await page.emulateMedia({ colorScheme: "light" });
									await page.goto(`${await ctx.daemon.launchUrl()}#/library`);
									await page.evaluate(
										(hash) => {
											location.hash = hash;
										},
										settingsHash("#/", "appearance"),
									);
									await page.getByTestId("theme-select").selectOption(stored);
									for (const scheme of ["light", "dark"] as const) {
										await page.emulateMedia({ colorScheme: scheme });
										let release = () => {};
										const held = new Promise<void>((r) => {
											release = r;
										});
										const hold = async (route: {
											continue(): Promise<void>;
										}) => {
											await held;
											await route.continue();
										};
										const mainModule = /\/index-[a-z0-9]+\.js$/;
										await page.route(mainModule, hold);
										// the module is asked for and held before anything is read
										const asked = page.waitForRequest(mainModule);
										await page.goto(
											`${await ctx.daemon.launchUrl()}#/library`,
											{
												waitUntil: "commit",
											},
										);
										await asked;
										await page.waitForFunction(
											() =>
												!!document.body &&
												getComputedStyle(document.body).backgroundColor !==
													"rgba(0, 0, 0, 0)",
										);
										const early = await page.evaluate(() => ({
											theme: document.documentElement.dataset.theme,
											scheme: getComputedStyle(document.documentElement)
												.colorScheme,
											app: !!document.querySelector(
												"[data-testid=new-project]",
											),
										}));
										release();
										await page.getByTestId("new-project").waitFor();
										await page.unroute(mainModule, hold);
										const after = await page.evaluate(
											() => document.documentElement.dataset.theme,
										);
										// 02442de95: a translucent selection uses this theme's accent, even when the saved preference overrides the system.
										const colors = await page
											.locator(".mac-window")
											.evaluate((el) => {
												const ctx = document
													.createElement("canvas")
													.getContext("2d", { willReadFrequently: true });
												if (!ctx) throw new Error("canvas unavailable");
												const sample = (name: string) => {
													ctx.clearRect(0, 0, 1, 1);
													ctx.fillStyle = getComputedStyle(el)
														.getPropertyValue(name)
														.trim();
													ctx.fillRect(0, 0, 1, 1);
													return Array.from(ctx.getImageData(0, 0, 1, 1).data);
												};
												return {
													accent: sample("--accent"),
													selection: sample("--accent-soft"),
												};
											});
										for (let channel = 0; channel < 3; channel++) {
											// Quantization when premultiplying so little alpha costs several sRGB levels.
											expect(
												Math.abs(
													(colors.accent[channel] ?? 0) -
														(colors.selection[channel] ?? 0),
												),
												`${stored}/${scheme}`,
											).toBeLessThan(6);
										}
										expect(colors.selection[3]).toBeLessThan(255);
										expect(colors.selection[3]).toBeGreaterThan(0);
										// V1 #634, 7f575a22e: sidebar actions keep their visible names and usable hit targets in each appearance.
										const nav = page.locator(".mac-source-list");
										const buttons = await nav.locator("button").all();
										expect(buttons.length).toBeGreaterThan(0);
										for (const button of buttons) {
											const label = (
												await button.locator(".mac-label").innerText()
											).trim();
											expect(label.length).toBeGreaterThan(0);
											expect(
												await button
													.and(nav.getByRole("button", { name: label }))
													.count(),
											).toBe(1);
											const bounds = await button.boundingBox();
											expect(bounds?.width).toBeGreaterThanOrEqual(24);
											expect(bounds?.height).toBeGreaterThanOrEqual(24);
										}
										const want = stored === "system" ? scheme : stored;
										if (early.app)
											throw new Error("the app ran before the early check");
										if (
											early.theme !== want ||
											early.scheme !== want ||
											after !== want
										)
											throw new Error(
												`saved ${stored}, system ${scheme}: before the app ${early.theme} (color-scheme ${early.scheme}), after ${after}; want ${want}`,
											);
										seen.push(`${stored}/${scheme}=${want}`);
									}
								}
								await page.emulateMedia({ colorScheme: "light" });
								await page.evaluate(
									(hash) => {
										location.hash = hash;
									},
									settingsHash("#/", "appearance"),
								);
								await page.getByTestId("theme-select").selectOption("system");
								return `the saved theme is on <html> before the app runs and stays after it: ${seen.join(", ")}`;
							},
						},
						{
							id: "list-error",
							async run(ctx) {
								// the daemon cannot give the project list: 홈 and 모든 영상 both show its sentence alone (#1681)
								const sentence = "프로젝트 목록을 읽지 못했습니다.";
								ctx.expectErrors((e) => e.includes("/api/projects"));
								await ctx.page.route("**/api/projects", (route) =>
									route.fulfill({
										status: 500,
										contentType: "application/json",
										body: JSON.stringify({
											ok: false,
											error: {
												code: "project_list_failed",
												message: sentence,
												retryable: true,
												next_command: null,
												next_argv: null,
											},
										}),
									}),
								);
								try {
									await ctx.page.goto(
										`${await ctx.daemon.launchUrl()}#/library`,
									);
									for (const hash of ["#/library", "#/videos"]) {
										await ctx.page.evaluate((h) => {
											location.hash = h;
										}, hash);
										await ctx.page.reload();
										const line = ctx.page.getByTestId("list-error");
										await line.waitFor();
										const text = (await line.textContent())?.trim();
										if (text !== sentence)
											throw new Error(`${hash} shows ${JSON.stringify(text)}`);
									}
								} finally {
									await ctx.page.unroute("**/api/projects");
								}
								return "홈 and 모든 영상 show the daemon's sentence in list-error, with no class name in front";
							},
						},
						{
							// #2365: this window reads the daemon's skill list for its tiles; when that read fails the home still
							// shows one tile per frame of the template data, without skill names, and a tile still starts a project
							id: "skill-list-failed",
							async run(ctx) {
								ctx.expectErrors((e) => e.includes("/api/skills/manage"));
								const expected = homeTemplateGroups(null).groups;
								await ctx.page.route("**/api/skills/manage*", (route) =>
									route.fulfill({
										status: 500,
										contentType: "application/json",
										body: JSON.stringify({
											ok: false,
											error: {
												code: "skills_failed",
												message: "스킬 목록을 읽지 못했습니다.",
												retryable: true,
												next_command: null,
												next_argv: null,
											},
										}),
									}),
								);
								try {
									await ctx.page.goto(
										`${await ctx.daemon.launchUrl()}#/library`,
									);
									await ctx.page.getByTestId("new-project").waitFor();
									const tiles = ctx.page.getByTestId("skill-template-card");
									await ctx.page.waitForFunction(
										(n) =>
											document.querySelectorAll(
												"[data-testid=skill-template-card]",
											).length === n,
										expected.length,
									);
									const frames = await tiles.evaluateAll((els) =>
										els.map(
											(e) =>
												e
													.querySelector("[data-testid=template-card]")
													?.getAttribute("data-frame") ?? "",
										),
									);
									if (
										frames.join(",") !==
										expected.map((g) => g.frame.id).join(",")
									)
										throw new Error(`tiles ${frames.join(",")}`);
									const handles = await ctx.page
										.locator("[data-testid=skill-template-card] code")
										.count();
									if (handles)
										throw new Error(`${handles} skill names without a list`);
									const heading = (
										await ctx.page.locator("#cards-heading").textContent()
									)?.replace(/\s+/g, " ");
									if (!heading?.includes(`${expected.length}개`))
										throw new Error(`heading ${heading}`);
								} finally {
									await ctx.page.unroute("**/api/skills/manage*");
								}
								return `${expected.length} tiles from the template data while the skill list fails`;
							},
						},
						{
							// #1732: the toolbar's "새 영상" makes an empty document, on every view but 홈 (#2091: 홈 starts with its
							// prompt, and its "빈 문서로 바로 편집" is the blank document there)
							id: "toolbar-new-video",
							async run(ctx) {
								const count = async () =>
									(
										(await ctx.daemon.json("/api/projects")) as {
											projects: unknown[];
										}
									).projects.length;
								const before = await count();
								const made: string[] = [];
								for (const hash of ["#/videos", "#/references"]) {
									await ctx.page.evaluate((h) => {
										location.hash = h;
									}, hash);
									await ctx.page.reload();
									const editor = await openEditorPage(ctx.page, () =>
										ctx.page.getByTestId("toolbar-new-project").click(),
									);
									const id = await editorId(editor);
									expect(new URL(ctx.page.url()).hash).toBe(hash);
									await editor.close();
									const s = await snapshot(ctx.daemon, id);
									if (s.doc.frame || s.project.undo.length !== 0)
										throw new Error(`${hash}: not an empty document`);
									made.push(id);
								}
								if ((await count()) !== before + 2)
									throw new Error("the toolbar did not make two projects");
								await ctx.page.goto(`${await ctx.daemon.launchUrl()}#/library`);
								await ctx.page.getByTestId("start-blank").waitFor();
								if (await ctx.page.getByTestId("toolbar-new-project").count())
									throw new Error("홈 still has the toolbar's 새 영상");
								return `the toolbar button opened two empty documents (${made.length}) from 모든 영상 and 레퍼런스 찾기; 홈 has the prompt and 빈 문서로 바로 편집 instead`;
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
