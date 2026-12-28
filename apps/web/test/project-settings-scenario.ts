// Project details and the project settings window through the screen (CapCut-style, #1141): a real daemon serves
// the built app and a real headless Chromium starts a blank video. With nothing picked the 속성 area shows the
// project's details (name, folder, screen ratio, size, frame rate) and 수정하기; the window lists the ratios (wide,
// tall, square, with separators) and saves the name, ratio and frame rate as one history entry (canvas.set,
// document.set_name) that one undo takes back; the toolbar's canvas size opens the same window. An AI changes the
// same canvas through the CLI and the screen follows. A frame project keeps its frame's size: its ratio is off with
// the reason. Judgements read the daemon's document. project-settings.e2e.test.ts maps the steps to the feature.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { serializeDocument } from "@fishcut/core/document";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	cli,
	createProject,
	fillOpenExisting,
	openEditorPage,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";
import { writeFixtureProject } from "./fixture-project.ts";

export interface ProjectSettingsScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
	legacyDir: string;
}

export async function runProjectSettingsScenario(
	o: ProjectSettingsScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	let dir = "";
	const snap = () => snapshot(o.daemon, id);
	const text = async (ctx: StepContext, testId: string) =>
		(await ctx.page.getByTestId(testId).textContent())?.trim() ?? "";

	return runScenario({
		name: "project-settings",
		url: `${await o.daemon.launchUrl()}#/library`,
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "project-details",
				async run(ctx) {
					// the home's big new-video tile opens a blank video at once (CapCut's New project)
					ctx.page = await openEditorPage(ctx.dashboard, () =>
						ctx.dashboard.getByTestId("start-blank").click(),
					);
					await ctx.page.getByTestId("editor").waitFor();
					id =
						(await ctx.page
							.getByTestId("editor")
							.getAttribute("data-project-id")) ?? "";
					const s = await snap();
					dir = ((s.project as unknown as { path?: string }).path ??
						"") as string;
					assert.equal(s.doc.frame, undefined, "a blank document");
					await ctx.page.getByTestId("project-details").waitFor();
					assert.equal(await text(ctx, "project-details-name"), s.doc.name);
					assert.equal(await text(ctx, "project-details-ratio"), "9:16");
					assert.equal(await text(ctx, "project-details-size"), "1080 × 1920");
					assert.equal(await text(ctx, "project-details-fps"), "30 fps");
					return `the new-video tile opened ${s.doc.name}; with nothing picked the 속성 area shows 9:16, 1080 × 1920, 30 fps and 수정하기`;
				},
			},
			{
				id: "project-settings-save",
				async run(ctx) {
					const s0 = await snap();
					await ctx.page.getByTestId("project-settings-open").click();
					const dialog = ctx.page.getByTestId("project-settings");
					await dialog.waitFor();
					await ctx.page.getByTestId("project-settings-ratio").click();
					const list = ctx.page.getByTestId("project-settings-ratio-list");
					const ids = await list
						.locator('[role="option"]')
						.evaluateAll((els) =>
							els.map((e) => (e as HTMLElement).dataset.testid ?? ""),
						);
					assert.deepEqual(ids, [
						"project-ratio-16:9",
						"project-ratio-4:3",
						"project-ratio-2.35:1",
						"project-ratio-2:1",
						"project-ratio-1.85:1",
						"project-ratio-9:16",
						"project-ratio-3:4",
						"project-ratio-1:1",
					]);
					// the groups of the listbox (#1701), a line between them
					assert.equal(
						await list.locator('[role="group"]').count(),
						3,
						"wide | tall | square",
					);
					assert.equal(
						await ctx.page
							.getByTestId("project-ratio-9:16")
							.getAttribute("aria-selected"),
						"true",
					);
					await ctx.shot("02-ratio-list.png");
					await ctx.page.getByTestId("project-ratio-16:9").click();
					assert.equal(await text(ctx, "project-settings-size"), "1920 × 1080");
					await ctx.page
						.getByTestId("project-settings-fps")
						.selectOption("25/1");
					await ctx.page.getByTestId("project-settings-name").fill("가로 영상");
					await ctx.page.getByTestId("project-settings-save").click();
					const s1 = await untilDaemon(
						ctx.daemon,
						id,
						(s) => s.doc.canvas.width === 1920,
						"the canvas changed",
					);
					assert.deepEqual(s1.doc.canvas, {
						width: 1920,
						height: 1080,
						fps: { num: 25, den: 1 },
					});
					assert.equal(s1.doc.name, "가로 영상");
					assert.equal(
						s1.project.undo.length,
						s0.project.undo.length + 1,
						"one entry",
					);
					assert.equal(s1.project.undo.at(-1)?.label, "프로젝트 설정");
					await dialog.waitFor({ state: "hidden", timeout: 5000 });
					await ctx.page.waitForFunction(
						() =>
							document.querySelector("[data-testid=project-details-ratio]")
								?.textContent === "16:9",
					);
					assert.equal(await text(ctx, "canvas-size"), "1920 × 1080 / 25fps");
					// one undo takes the whole change back
					await ctx.page.getByTestId("undo").click();
					const s2 = await untilDaemon(
						ctx.daemon,
						id,
						(s) => s.doc.canvas.width === 1080,
						"undo restored the canvas",
					);
					assert.equal(s2.doc.name, s0.doc.name);
					assert.deepEqual(s2.doc.canvas, s0.doc.canvas);
					return "16:9, 25 fps and a new name saved as one entry (프로젝트 설정); the details and the toolbar followed; one undo restored 9:16";
				},
			},
			{
				id: "project-settings-cli",
				async run(ctx) {
					// the toolbar's canvas size opens the same window; 취소 changes nothing
					const s0 = await snap();
					await ctx.page.getByTestId("canvas-size").click();
					await ctx.page.getByTestId("project-settings").waitFor();
					await ctx.page.getByTestId("project-settings-cancel").click();
					assert.equal(
						await ctx.page.getByTestId("project-settings").isVisible(),
						false,
					);
					assert.equal((await snap()).hash, s0.hash, "cancel changed nothing");
					// an AI sends the same command through the CLI: the screen follows
					const r = await cli(ctx.daemon, [
						"--project",
						dir,
						"apply",
						JSON.stringify({
							type: "canvas.set",
							params: { width: 1080, height: 1080 },
						}),
						"--json",
					]);
					assert.equal(r.code, 0, r.stderr);
					await ctx.page.waitForFunction(
						() =>
							document.querySelector("[data-testid=project-details-ratio]")
								?.textContent === "1:1",
					);
					return "the canvas size button opened the window and 취소 kept the document; the CLI's canvas.set 1:1 showed on the screen";
				},
			},
			{
				id: "project-settings-frame",
				async run(ctx) {
					// a frame project keeps its frame's size
					// the editor has no way back to the dashboard (#2166): it is its own window
					await ctx.dashboard.bringToFront();
					ctx.page = ctx.dashboard;
					await createProject(ctx, "letterbox");
					await ctx.page.getByTestId("canvas-size").click();
					await ctx.page.getByTestId("project-settings").waitFor();
					assert.equal(
						await ctx.page.getByTestId("project-settings-ratio").isDisabled(),
						true,
					);
					assert.match(
						await text(ctx, "project-settings-framed"),
						/틀의 크기\(1080 × 1920\)/,
					);
					await ctx.page.getByTestId("project-settings-cancel").click();
					return "a letterbox project's ratio is off with the reason; its frame rate stays editable";
				},
			},
			{
				id: "recover-legacy-frame-rate",
				async run(ctx) {
					const doc = writeFixtureProject(o.legacyDir);
					const fps = { num: 1_000_001, den: 1 };
					writeFileSync(
						join(o.legacyDir, "document.json"),
						serializeDocument({
							...doc,
							canvas: { ...doc.canvas, fps },
						}),
					);
					// the editor has no way back to the dashboard (#2166): it is its own window
					await ctx.dashboard.bringToFront();
					ctx.page = ctx.dashboard;
					await fillOpenExisting(ctx, o.legacyDir);
					ctx.page = await openEditorPage(ctx.page, () =>
						ctx.page.getByTestId("project-open").click(),
					);
					const recovery = ctx.page.getByTestId("unsupported-frame-rate");
					await recovery.waitFor();
					assert.match(await recovery.innerText(), /1000001\/1 fps/);
					assert.match(await recovery.innerText(), /내보내기/);
					const original = await snapshot(ctx.daemon, doc.id);
					assert.deepEqual(original.doc.canvas.fps, fps);
					assert.equal(await ctx.page.getByTestId("export").count(), 0);
					await recovery.getByRole("button", { name: "홈으로" }).click();
					await ctx.dashboard.getByTestId("start-blank").waitFor();
					await ctx.dashboard.locator(`[data-project-id="${doc.id}"]`).click();
					await recovery.waitFor();
					await ctx.page.keyboard.press("ArrowRight");
					await recovery.getByRole("button", { name: "프로젝트 설정" }).click();
					await ctx.page
						.getByTestId("project-settings-fps")
						.selectOption("25/1");
					await ctx.page.getByTestId("project-settings-cancel").click();
					assert.equal(
						(await snapshot(ctx.daemon, doc.id)).hash,
						original.hash,
					);
					await recovery.getByRole("button", { name: "프로젝트 설정" }).click();
					await ctx.page
						.getByTestId("project-settings-fps")
						.selectOption("25/1");
					await ctx.page.getByTestId("project-settings-save").click();
					await ctx.page.getByTestId("timecode").waitFor();
					const corrected = await snapshot(ctx.daemon, doc.id);
					assert.deepEqual(corrected.doc, {
						...original.doc,
						canvas: { ...original.doc.canvas, fps: { num: 25, den: 1 } },
					});
					assert.equal(
						corrected.project.undo.length,
						original.project.undo.length + 1,
					);
					assert.equal(await ctx.page.getByTestId("export").isEnabled(), true);
					return "opened a stored 1000001 fps project with text, returned home and back, canceled settings without an edit, then saved 25 fps in one edit and reopened the transport and export";
				},
			},
		],
	});
}
