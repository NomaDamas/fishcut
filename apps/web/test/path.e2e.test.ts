// The home screen's folders. A new video asks for no folder (#1017): the frame card (one step, #774), and the daemon makes
// <projects-dir>/<yymmdd>-<hhmm> (a temp folder here) and the editor opens on it. Opening an existing project is the
// secondary 기존 폴더 열기 (#1008): `~/x` opens under the home folder (a temporary HOME here, so nothing lands in
// the real one), and a relative path is refused with the table's Korean sentence (#1743) shown under the field, with nothing
// created. Real daemon, headless Chromium. Skips (with a warning) when Chromium is missing.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	runScenario,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { ERROR_SENTENCES } from "../src/shared/lib/error-sentences.ts";
import {
	createProject,
	fillOpenExisting,
	openEditorPage,
} from "./edit-helpers.ts";
import { writeFixtureProject } from "./fixture-project.ts";

setDefaultTimeout(180_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

describe("the project folder field", () => {
	browserTest(
		"a new video needs no folder; 기존 폴더 열기 opens ~/x under the home folder and refuses a relative path",
		async () => {
			const tmp = realpathSync(mkdtempSync(join(tmpdir(), "fishcutpath.")));
			temps.push(tmp);
			const home = join(tmp, "home");
			mkdirSync(home);
			const web = await buildWeb(join(tmp, "dist"));
			const projects = join(tmp, "projects");
			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					HOME: home,
					FISHCUT_PROJECTS_DIR: projects,
				},
			});
			try {
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const report = await runScenario({
					name: "path",
					url: await daemon.launchUrl(),
					daemon,
					outDir,
					viewport: { width: 1400, height: 900 },
					steps: [
						{
							id: "new-without-folder",
							async run(ctx) {
								const made = await createProject(ctx, "letterbox");
								if (!made.path.startsWith(`${projects}/`))
									throw new Error(`made ${made.path}, not under ${projects}`);
								if (!existsSync(join(made.path, "document.json")))
									throw new Error(`${made.path} has no document.json`);
								// 모든 영상 lists it, and the card's tooltip says its folder, so the person finds it again (#1733: the
								// line under the card is the last-opened time, not the path)
								ctx.page = ctx.dashboard;
								await ctx.page.goto(`${await ctx.daemon.launchUrl()}#/library`);
								await ctx.page.getByTestId("nav-videos").click();
								const card = ctx.page.locator(`[data-project-id="${made.id}"]`);
								const shown = await card.getAttribute("title");
								if (shown !== made.path)
									throw new Error(`the card shows ${shown}`);
								return made.path;
							},
						},
						{
							id: "relative-rejected",
							async run(ctx) {
								ctx.page = ctx.dashboard;
								await ctx.page.goto(await ctx.daemon.launchUrl());
								await fillOpenExisting(ctx, "Movies/Fishcut/asda");
								const before = ctx.errors.length;
								const hint = await ctx.page
									.getByTestId("project-path-hint")
									.innerText();
								if (!hint.includes("~/")) throw new Error(`hint: ${hint}`);
								await ctx.page.getByTestId("project-open").click();
								const error = ctx.page.getByTestId("open-error");
								await error.waitFor();
								const text = await error.innerText();
								// the table's sentence (#1743): not the daemon's English one, and not its code
								if (text !== ERROR_SENTENCES.path_not_absolute)
									throw new Error(`error: ${text}`);
								// the refusal is the point of this step: only the 400 and its console line are expected
								const extra = ctx.errors.splice(before);
								if (
									extra.some(
										(e) =>
											!e.startsWith("http 400: /api/projects/open") &&
											!e.includes("status of 400"),
									)
								)
									throw new Error(`browser errors: ${extra.join(" | ")}`);
								return text;
							},
						},
						{
							id: "tilde-opens-in-home",
							async run(ctx) {
								// an existing project (made on disk, not through the daemon) opens by its ~/ path
								writeFixtureProject(join(home, "Movies/Fishcut/asda"));
								const made = join(home, "Movies/Fishcut/asda/document.json");
								await ctx.page
									.getByTestId("project-path")
									.fill("~/Movies/Fishcut/asda");
								ctx.page = await openEditorPage(ctx.page, () =>
									ctx.page.getByTestId("project-open").click(),
								);
								await ctx.page.getByTestId("editor").waitFor();
								// #1012: the toolbar shows the home folder as ~ and keeps the folder's own name in view
								const shown = ctx.page.getByTestId("editor-path");
								const path = await shown.getAttribute("data-path");
								if (path !== "~/Movies/Fishcut/asda")
									throw new Error(`toolbar path ${path}`);
								const tail = shown.locator(".path-tail");
								if (
									(await tail.innerText()) !== "asda" ||
									!(await tail.isVisible())
								)
									throw new Error("the folder name is not in view");
								return `${made}; toolbar ${path}`;
							},
						},
					],
				});
				const lines = reportLines(report, outDir);
				console.log(lines.join("\n"));
				expect(report.status, lines.at(-1)).toBe("pass");
				expect(existsSync(join(process.cwd(), "Movies"))).toBe(false);
				expect(existsSync(join(process.cwd(), "~"))).toBe(false);
			} finally {
				await daemon.stop();
			}
		},
	);
});
