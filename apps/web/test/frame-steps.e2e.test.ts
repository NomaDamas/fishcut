import { openEditorPage } from "./edit-helpers.ts";
// The 만들기 panel follows the document's frame (#947 row 53, glossary 만들기 단계; UI side of AC-5): a real daemon
// with fake speech and fake Manim providers and headless Chromium. A manim-dark project from the start screen shows
// no title step and its steps in frameSteps order (script, narration, Manim diagram, subtitles, music); the Manim
// step waits for the narration, then draws the project's manim/scene.py onto the frame's screen track in one job
// (the same manim.render the CLI sends); drawing again replaces the clip and keeps a sound placed on it (#1626).
// A letterbox project still shows its six steps. Skips (with a warning) when
// Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.

import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import {
	cli,
	createProject,
	fillOpenExisting,
	openStep,
	REPO_ROOT,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

/** The step ids the panel shows, top to bottom, with their numbers. */
async function shownSteps(page: Page): Promise<string[]> {
	return page
		.locator('[data-testid="short-steps"] section.step')
		.evaluateAll((els) =>
			els.map(
				(el) =>
					`${(el.getAttribute("data-testid") ?? "").replace(/^step-/, "")}:${el.querySelector(".step-n")?.textContent ?? ""}`,
			),
		);
}

let running: Promise<ScenarioReport> | undefined;
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutframesteps."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_PROVIDER_MODULES: [
					join(REPO_ROOT, "packages/core/providers/test/fake-speech.ts"),
					join(REPO_ROOT, "packages/core/providers/test/fake-manim.ts"),
				].join(":"),
				FISHCUT_FAKE_MANIM_CALLS: join(tmp, "manim-calls.jsonl"),
			},
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const workDir = join(tmp, "work");
			mkdirSync(workDir, { recursive: true });
			let id = "";
			let path = "";
			const run = (args: string[]) =>
				cli(daemon, ["--project", path, ...args, "--json"]);
			const r = await runScenario({
				name: "frame-steps",
				url: await daemon.launchUrl(),
				daemon,
				outDir,
				viewport: { width: 1600, height: 1000 },
				steps: [
					{
						id: "manim-dark-steps",
						async run(ctx) {
							({ id, path } = await createProject(ctx, "manim-dark"));
							const panel = ctx.page.getByTestId("short-steps");
							await panel.waitFor();
							assert.equal(
								await panel.getAttribute("data-frame"),
								"manim-dark",
							);
							const steps = await shownSteps(ctx.page);
							assert.deepEqual(
								steps.map((s) => s.split(":")[0]),
								["script", "narration", "manim", "subtitles", "bgm"],
								`manim-dark steps: ${steps.join(", ")}`,
							);
							assert.equal(await ctx.page.getByTestId("step-title").count(), 0);
							assert.equal(
								await ctx.page.getByTestId("step-screen").count(),
								0,
							);
							// only the script step (the current one) is open; the Manim step is one line that says what it waits for
							assert.equal(
								await ctx.page
									.getByTestId("step-manim")
									.getAttribute("data-open"),
								"0",
							);
							assert.equal(
								await ctx.page.getByTestId("step-manim-summary").innerText(),
								"나레이션 뒤",
							);
							await openStep(ctx.page, "manim");
							assert.ok(
								await ctx.page.getByTestId("manim-run").isDisabled(),
								"the Manim step waits for the narration",
							);
							return `steps ${steps.join(", ")}; no title step, Manim waits for the narration`;
						},
					},
					{
						id: "manim-dark-draw",
						async run(ctx) {
							// script and narration through the CLI (the narration step itself is covered by steps.e2e)
							const script = await run([
								"apply",
								JSON.stringify({
									type: "script.set",
									params: {
										lines: [
											{ id: "l1", text: "기억의 99%는 사라진다" },
											{ id: "l2", text: "남는 것은 37%다" },
										],
									},
								}),
							]);
							assert.equal(script.code, 0, script.stderr);
							const synth = await run([
								"speech",
								"synthesize",
								"--skip-stage-check",
								"--params",
								JSON.stringify({ model: "fake-tts-model", voice: "x" }),
								"--wait",
							]);
							const segmentId = (
								synth.json as { job: { result: { segment_id: string } } }
							).job.result.segment_id;
							const align = await run([
								"speech",
								"align",
								"--params",
								JSON.stringify({
									segment_id: segmentId,
									model: "fake-align-model",
								}),
								"--wait",
							]);
							assert.equal(align.code, 0, align.stderr);
							mkdirSync(join(path, "manim"));
							writeFileSync(
								join(path, "manim", "scene.py"),
								"from kit import *\n",
							);
							await settledScreen(ctx.page, daemon, id);
							// the Manim step is the current one once the narration is there
							await openStep(ctx.page, "manim");
							const runButton = ctx.page.getByTestId("manim-run");
							await until(
								async () => !(await runButton.isDisabled()),
								"the Manim step to open after the narration",
							);
							await ctx.page
								.getByTestId("manim-model")
								.selectOption("fake-manimgl-model");
							const before = (await snapshot(daemon, id)).project.undo.length;
							await runButton.click();
							const s = await untilDaemon(
								daemon,
								id,
								(x) =>
									(
										x.doc.tracks.find((t) => t.id === "trk_screen")?.segments ??
										[]
									).some(
										(g) =>
											x.doc.assets.find((m) => m.id === g.asset_id)?.kind ===
											"video",
									),
								"the Manim clip on the frame's screen track",
								60_000,
							);
							const clips = s.doc.tracks.find(
								(t) => t.id === "trk_screen",
							)?.segments;
							assert.equal(clips?.length, 1, "one diagram clip");
							const clip = s.doc.assets.find(
								(m) => m.id === clips?.[0]?.asset_id,
							);
							assert.equal(clip?.provenance?.params?.manim_dir, "manim");
							assert.equal(
								s.project.undo.length,
								before + 1,
								"one entry: the job's placeholder, filled in place",
							);
							await until(
								async () =>
									(await ctx.page
										.getByTestId("step-manim")
										.getAttribute("data-done")) === "1",
								"the Manim step done",
							);
							return `manim.render from the panel: ${clips?.[0]?.id} (${clip?.provenance?.provider}) on trk_screen`;
						},
					},
					{
						id: "manim-dark-redraw",
						async run(ctx) {
							// #1626: drawing again replaces only the diagram clip; a sound placed on it (a 딸린 조각 of the
							// main segment) stays, where a person's delete of that clip would take it along
							const s0 = await snapshot(daemon, id);
							const old = s0.doc.tracks.find((t) => t.id === "trk_screen")
								?.segments[0];
							const voice = s0.doc.tracks.find((t) => t.id === "trk_narration")
								?.segments[0];
							assert.ok(old && voice, "the diagram clip and the narration");
							// 8de0a1b56: redrawing preserves independent dependents at the beginning, middle, and end of the old clip.
							const duration = Math.min(
								150_000,
								Math.floor(old.duration_us / 20),
							);
							assert.ok(duration > 0);
							const attached = [0.1, 0.4, 0.8].map((fraction, i) => ({
								id: `seg_redraw_sfx_${i}`,
								asset_id: voice.asset_id,
								to: "trk_sfx",
								at_us: old.at_us + Math.floor(old.duration_us * fraction),
								duration_us: duration,
								source: { in_us: 0, out_us: duration },
							}));
							for (const params of attached) {
								const sound = await run([
									"apply",
									JSON.stringify({ type: "segment.insert", params }),
								]);
								assert.equal(sound.code, 0, sound.stderr);
							}
							await settledScreen(ctx.page, daemon, id);
							await openStep(ctx.page, "manim");
							const runButton = ctx.page.getByTestId("manim-run");
							await until(
								async () => !(await runButton.isDisabled()),
								"the Manim step to open again",
							);
							await runButton.click();
							const s = await untilDaemon(
								daemon,
								id,
								(x) =>
									(
										x.doc.tracks.find((t) => t.id === "trk_screen")?.segments ??
										[]
									).some(
										(g) =>
											g.id !== old.id &&
											x.doc.assets.find((m) => m.id === g.asset_id)?.kind ===
												"video",
									),
								"the new Manim clip on the frame's screen track",
								60_000,
							);
							const clips = s.doc.tracks.find(
								(t) => t.id === "trk_screen",
							)?.segments;
							assert.equal(clips?.length, 1, "the old clip replaced");
							for (const initial of attached) {
								const copy = s.doc.tracks
									.find((t) => t.id === "trk_sfx")
									?.segments.find((seg) => seg.id === initial.id);
								assert.ok(copy, initial.id);
								assert.deepEqual(
									[copy.asset_id, copy.at_us, copy.duration_us, copy.source],
									[
										initial.asset_id,
										initial.at_us,
										initial.duration_us,
										initial.source,
									],
								);
							}
							return `redraw: ${old.id} -> ${clips?.[0]?.id}; seg_redraw_sfx kept on trk_sfx`;
						},
					},
					{
						id: "style-card",
						async run(ctx) {
							// #947 row 59: a non-default style card's style carries into the steps
							ctx.page = ctx.dashboard;
							await ctx.page.goto(await ctx.daemon.launchUrl());
							const made = await createProject(ctx, "letterbox", "twist-tale");
							const s = await snapshot(daemon, made.id);
							assert.equal(s.doc.style, "twist-tale");
							const panel = ctx.page.getByTestId("short-steps");
							await panel.waitFor();
							assert.equal(
								await panel.getAttribute("data-style"),
								"twist-tale",
							);
							assert.ok(
								(await panel.locator("h2").textContent())?.includes("반전 썰"),
								"the panel names the card's style",
							);
							await ctx.page.getByTestId("style-check").click();
							await ctx.page.getByTestId("style-toggle").click();
							const duration = ctx.page.locator(
								'[data-testid="style-report"] [data-check="duration"]',
							);
							await duration.waitFor();
							const text = (await duration.textContent()) ?? "";
							assert.ok(
								text.includes("25.00초~40.00초"),
								`the check uses twist-tale's length: ${text}`,
							);
							return `card letterbox + twist-tale: panel style twist-tale (반전 썰), length check 25.00초~40.00초`;
						},
					},
					{
						id: "no-style",
						async run(ctx) {
							// a document without a style (CLI create --frame, no --style) keeps the frame default
							const dir = join(workDir, "no-style");
							const created = await cli(daemon, [
								"create",
								dir,
								"--frame",
								"letterbox",
								"--json",
							]);
							assert.equal(created.code, 0, created.stderr);
							ctx.page = ctx.dashboard;
							await ctx.page.goto(await ctx.daemon.launchUrl());
							await fillOpenExisting(ctx, dir);
							ctx.page = await openEditorPage(ctx.page, () =>
								ctx.page.getByTestId("project-open").click(),
							);
							const panel = ctx.page.getByTestId("short-steps");
							await panel.waitFor();
							const pid = await ctx.page
								.getByTestId("editor")
								.getAttribute("data-project-id");
							const s = await snapshot(daemon, pid ?? "");
							assert.equal(s.doc.style, undefined, "no style recorded");
							assert.equal(await panel.getAttribute("data-style"), "dev-demo");
							return "no doc.style: panel keeps letterbox's default dev-demo";
						},
					},
					{
						id: "letterbox-steps",
						async run(ctx) {
							ctx.page = ctx.dashboard;
							await ctx.page.goto(await ctx.daemon.launchUrl());
							await createProject(ctx, "letterbox");
							await ctx.page.getByTestId("short-steps").waitFor();
							const steps = await shownSteps(ctx.page);
							assert.deepEqual(steps, [
								"script:1",
								"title:2",
								"screen:3",
								"narration:4",
								"subtitles:5",
								"bgm:6",
							]);
							assert.equal(
								await ctx.page
									.getByTestId("step-title")
									.locator(".step-title")
									.textContent(),
								"제목과 제목 카드",
							);
							assert.equal(await ctx.page.getByTestId("step-manim").count(), 0);
							return `letterbox steps unchanged: ${steps.join(", ")}`;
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

const expectSteps = async (...ids: string[]) => {
	const r = await report();
	for (const id of ids) {
		const step = r.steps.find((s) => s.id === id);
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
};

// covers(ui): frame-steps
describe("the 만들기 panel follows the frame", () => {
	browserTest(
		"manim-dark shows no title step and draws its Manim diagram after the narration; letterbox keeps its six steps",
		() =>
			expectSteps(
				"manim-dark-steps",
				"manim-dark-draw",
				"manim-dark-redraw",
				"style-card",
				"no-style",
				"letterbox-steps",
			),
	);
});
