// A HyperFrames frame on the start screen (row 13; UI side of AC-5): a real daemon and headless Chromium. The canvas
// frame card (one step, #774): the new project has the frame's tracks (one history entry, frame.apply) and its starter
// composition in hf/ (job composition.start, the same as `create --frame canvas`). Skips (with a warning) when
// Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.

import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { createProject, REPO_ROOT, snapshot } from "./edit-helpers.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		// composition.start copies the GSAP file of the pinned HyperFrames
		Bun.spawnSync(["bun", "install", "--frozen-lockfile", "--silent"], {
			cwd: join(REPO_ROOT, "packages/core/providers/visual/hyperframes"),
		});
		const tmp = mkdtempSync(join(tmpdir(), "fishcuthfframe."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runScenario({
				name: "hyperframes-frame",
				url: await daemon.launchUrl(),
				daemon,
				outDir,
				viewport: { width: 1600, height: 1000 },
				steps: [
					{
						id: "frame-composition-start",
						async run(ctx) {
							const { id, path } = await createProject(ctx, "canvas");
							const s = await snapshot(daemon, id);
							assert.ok(
								s.doc.frame === "canvas" &&
									s.doc.tracks.some((t) => t.id === "trk_screen"),
								"the document records frame canvas and has its screen track",
							);
							assert.equal(s.project.undo.length, 1, "one entry: frame.apply");
							const entry = join(path, "hf/index.html");
							await until(
								async () => existsSync(entry),
								"the starter composition in hf/",
								15_000,
							);
							const html = readFileSync(entry, "utf8");
							assert.ok(html.includes('data-composition-id="main"'));
							assert.ok(!html.includes("{{"), "the title marks are filled");
							for (const f of [
								"assets/vendor/gsap.min.js",
								"assets/fonts/Pretendard-ExtraBold.otf",
							])
								assert.ok(existsSync(join(path, "hf", f)), f);
							return `${path}: frame canvas, hf/index.html with fonts and GSAP`;
						},
					},
					{
						id: "frame-fullscreen-styles",
						async run(ctx) {
							ctx.page = ctx.dashboard;
							await ctx.page.goto(`${await daemon.launchUrl()}#/library`);
							// fullscreen is one template tile (#2327): explainer is its default card and what-if and
							// hey-claude are styles picked inside the tile
							const tile = ctx.page.getByTestId("skill-template-card").filter({
								has: ctx.page.locator(
									'.mac-start-card[data-frame="fullscreen"]',
								),
							});
							assert.equal(
								await tile.count(),
								1,
								"one fullscreen template tile",
							);
							const card = tile.locator(".mac-start-card");
							assert.equal(await card.getAttribute("data-style"), "explainer");
							assert.equal(await card.getAttribute("data-default"), "true");
							const choices = await tile
								.getByTestId("skill-style-choice")
								.evaluateAll((els) =>
									els.map((el) => el.getAttribute("data-style-choice")),
								);
							for (const style of ["explainer", "what-if", "hey-claude"])
								assert.ok(
									choices.includes(style),
									`the fullscreen tile offers ${style}, has ${choices.join(", ")}`,
								);
							await tile.locator('[data-style-choice="what-if"]').click();
							await ctx.page
								.locator(
									'.mac-start-card[data-frame="fullscreen"][data-style="what-if"]',
								)
								.waitFor();
							assert.equal(await card.getAttribute("data-default"), "false");
							const { id, path } = await createProject(
								ctx,
								"fullscreen",
								"what-if",
							);
							const s = await snapshot(daemon, id);
							assert.ok(
								s.doc.frame === "fullscreen" &&
									s.doc.style === "what-if" &&
									s.doc.tracks.some((t) => t.id === "trk_screen"),
								"the document records frame fullscreen, style what-if and has its screen track",
							);
							assert.ok(
								!existsSync(join(path, "hf")),
								"fullscreen starts no composition",
							);
							return `${path}: the fullscreen what-if card made frame fullscreen, style what-if`;
						},
					},
				],
			});
			console.log(reportLines(r, outDir).join("\n"));
			return r;
		} finally {
			await daemon.stop();
		}
	})();
	return running;
}

// covers(ui): frame-composition-start
describe("a HyperFrames frame from the start screen", () => {
	browserTest(
		"the canvas card makes a project with the frame's tracks and its starter composition in hf/",
		async () => {
			const r = await report();
			const step = r.steps.find((s) => s.id === "frame-composition-start");
			expect(step?.status, step?.detail).toBe("passed");
		},
	);
});

// covers(ui): frame-fullscreen-styles
describe("the fullscreen frame from the start screen", () => {
	browserTest(
		"the fullscreen frame offers explainer, what-if and hey-claude cards; the what-if card makes a what-if project",
		async () => {
			const r = await report();
			const step = r.steps.find((s) => s.id === "frame-fullscreen-styles");
			expect(step?.status, step?.detail).toBe("passed");
		},
	);
});
