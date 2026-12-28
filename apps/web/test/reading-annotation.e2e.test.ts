// 덧붙인 읽기 in the 만들기 panel's 대본 step (#2168; glossary 읽는 글, 읽기, 이 영상의 읽기, 내 읽기 사전): a real daemon and
// headless Chromium. The caption text stays as written; a word whose reading differs is underlined with the spoken form
// above it; clicking it opens a small editor that sets the reading for this video only (`script.set_reading` in the
// document) or adds it to 내 읽기 사전 (`<data>/readings.json`). A Latin-letter word that no reading covers is marked
// "읽기 없음" and takes its reading the same way (#2193). Skips (with a warning) when Chromium is missing,
// unless FISHCUT_E2E_REQUIRE=1.

import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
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
import { cli, createProject, openStep, untilDaemon } from "./edit-helpers.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

const LINES = [
	{ id: "l1", text: "Strategy 2~3배 빨라요" },
	{ id: "l2", text: "Nvidia 24시간을 돌려요" },
];

/** The spoken forms shown above the script's words, in order. */
const shownReadings = (page: Page): Promise<string[]> =>
	page
		.getByTestId("reading-lines")
		.locator("rt")
		.evaluateAll((els) => els.map((el) => el.textContent ?? ""));

/** Click the annotated word `written` (a button under the script, read differently or marked 읽기 없음) and wait for its editor. */
async function openWord(page: Page, written: string): Promise<void> {
	await page
		.getByTestId("reading-lines")
		.locator('[data-testid^="reading-word"]')
		.filter({ hasText: written })
		.first()
		.click();
	await page.getByTestId("reading-editor").waitFor();
}

/** The script's texts as the document should hold them (the edit step adds a line). */
let texts = LINES.map((l) => l.text);

let running: Promise<ScenarioReport> | undefined;
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutreadings."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			mkdirSync(join(tmp, "work"), { recursive: true });
			let id = "";
			let path = "";
			const r = await runScenario({
				name: "reading-annotation",
				url: await daemon.launchUrl(),
				daemon,
				outDir,
				viewport: { width: 1600, height: 1000 },
				steps: [
					{
						id: "annotated",
						async run(ctx) {
							({ id, path } = await createProject(ctx, "letterbox"));
							const run = await cli(daemon, [
								"--project",
								path,
								"apply",
								JSON.stringify({
									type: "script.set",
									params: { lines: LINES },
								}),
								"--json",
							]);
							assert.equal(run.code, 0, run.stderr);
							// the saved script finishes the step, which folds; open it again once it has
							await until(
								async () =>
									(await ctx.page
										.getByTestId("step-script")
										.getAttribute("data-done")) === "1",
								"the script step to finish",
							);
							await openStep(ctx.page, "script");
							const lines = ctx.page.getByTestId("reading-lines");
							await lines.waitFor();
							// the number rules read "2~3배" (두세 배) and "24시간" (이십사 시간) differently from how they are written;
							// Strategy and Nvidia are names no reading covers: they are marked 읽기 없음, and the panel says why the narration waits
							const shown = await until(async () => {
								const all = await shownReadings(ctx.page);
								return all.length >= 4 ? all : undefined;
							}, "the readings above the script words");
							assert.ok(shown.includes("두세 배"), shown.join(", "));
							assert.ok(shown.includes("이십사 시간"), shown.join(", "));
							assert.equal(
								shown.filter((r) => r === "읽기 없음").length,
								2,
								shown.join(", "),
							);
							await ctx.page.getByTestId("reading-unread-hint").waitFor();
							// the caption text is untouched: the document's lines are what was written
							const snap = await untilDaemon(
								daemon,
								id,
								(s) => s.doc.script.lines.length === 2,
								"the script lines",
							);
							assert.deepEqual(
								snap.doc.script.lines.map((l) => l.text),
								texts,
							);
							assert.equal(snap.doc.script.readings, undefined);
							return `readings shown: ${shown.join(", ")}`;
						},
					},
					{
						id: "read-view-and-edit",
						async run(ctx) {
							const { page } = ctx;
							const view = page.getByTestId("reading-lines");
							// the saved script is the read view; the box is not there until it is edited
							assert.equal(await page.getByTestId("script-text").count(), 0);
							// a click on a marked word opens its reading, not the box
							await openWord(page, "Strategy");
							assert.equal(
								await page.getByTestId("script-text").count(),
								0,
								"a word click does not edit the script",
							);
							await page.keyboard.press("Escape");
							await page
								.getByTestId("reading-editor")
								.waitFor({ state: "detached" });
							// a click elsewhere in the block edits the script, with the lines as written
							const box = await view.boundingBox();
							assert.ok(box, "the read view has a box");
							await view.click({
								position: { x: box.width - 12, y: box.height - 12 },
							});
							const area = page.getByTestId("script-text");
							await area.waitFor();
							assert.equal(
								await area.inputValue(),
								LINES.map((l) => l.text).join("\n"),
							);
							assert.equal(await page.getByTestId("reading-lines").count(), 0);
							// 취소 returns to the read view
							await page.getByTestId("script-cancel").click();
							await view.waitFor();
							assert.equal(await page.getByTestId("script-text").count(), 0);
							// the keyboard: Enter on the focused block edits, Esc (nothing unsaved) returns
							await view.focus();
							await page.keyboard.press("Enter");
							await area.waitFor();
							await page.keyboard.press("Escape");
							await view.waitFor();
							// 대본 고치기, a new line, 대본 저장: back on the read view with the new line marked
							await page.getByTestId("script-edit").click();
							await area.waitFor();
							assert.ok(
								await area.evaluate((el) => el === document.activeElement),
							);
							texts = [...LINES.map((l) => l.text), "끝 24시간"];
							await area.fill(texts.join("\n"));
							await page.getByTestId("script-save").click();
							await view.waitFor();
							await untilDaemon(
								daemon,
								id,
								(snap) => snap.doc.script.lines.length === 3,
								"the saved third line",
							);
							assert.equal(await page.getByTestId("script-text").count(), 0);
							return "read view by default; a word opens its reading, the text or Enter edits, 취소 and 저장 return";
						},
					},
					{
						id: "this-video-only",
						async run(ctx) {
							await openWord(ctx.page, "Strategy");
							// Strategy has no reading: the editor starts empty on 이 영상에만 and says what to write
							assert.equal(
								await ctx.page.getByTestId("reading-input").inputValue(),
								"",
							);
							assert.equal(
								await ctx.page.getByTestId("reading-save").isDisabled(),
								true,
								"an empty reading cannot be saved",
							);
							await ctx.page.getByTestId("reading-input").fill("스트래티지");
							await ctx.page.getByTestId("reading-save").click();
							const snap = await untilDaemon(
								daemon,
								id,
								(s) =>
									s.doc.script.readings?.some(
										(r) =>
											r.written === "Strategy" && r.spoken === "스트래티지",
									) === true,
								"the video's reading of Strategy",
							);
							// the caption text is still as written; only the reading was added
							assert.deepEqual(
								snap.doc.script.lines.map((l) => l.text),
								texts,
							);
							await until(
								async () =>
									(await shownReadings(ctx.page)).includes("스트래티지"),
								"the new reading above Strategy",
							);
							// it is a reading now, so it opens with its spoken form and can be changed
							await openWord(ctx.page, "Strategy");
							assert.equal(
								await ctx.page.getByTestId("reading-input").inputValue(),
								"스트래티지",
							);
							await ctx.page.getByTestId("reading-input").fill("스트래 티지");
							await ctx.page.getByTestId("reading-save").click();
							await until(
								async () =>
									(await shownReadings(ctx.page)).includes("스트래 티지"),
								"the changed reading above Strategy",
							);
							const user = (await daemon.json("/api/readings")) as {
								entries: unknown[];
							};
							assert.equal(
								user.entries.length,
								0,
								"this video only leaves 내 읽기 사전 alone",
							);
							return "Strategy took 스트래티지, then 스트래 티지 in the document, dictionary untouched";
						},
					},
					{
						id: "dictionary",
						async run(ctx) {
							await openWord(ctx.page, "24시간");
							await ctx.page.getByTestId("reading-scope-user").click();
							await ctx.page.getByTestId("reading-input").fill("스물네 시간");
							await ctx.page.getByTestId("reading-save").click();
							const user = await until(async () => {
								const r = (await daemon.json("/api/readings")) as {
									entries: { written: string; spoken: string }[];
								};
								return r.entries.length > 0 ? r.entries : undefined;
							}, "the entry in 내 읽기 사전");
							assert.ok(
								user.some((e) => e.spoken === "스물네 시간"),
								JSON.stringify(user),
							);
							await until(
								async () =>
									(await shownReadings(ctx.page)).includes("스물네 시간"),
								"the dictionary reading above 24시간",
							);
							// not in the video's own readings: another video reads it the same way
							const snap = await untilDaemon(
								daemon,
								id,
								() => true,
								"the document",
							);
							assert.equal(
								snap.doc.script.readings?.some((r) => r.written === "24시간"),
								false,
							);
							return `내 읽기 사전: ${user.map((e) => `${e.written} -> ${e.spoken}`).join(", ")}`;
						},
					},
					{
						id: "remove",
						async run(ctx) {
							// remove this video's reading of Strategy: nothing else reads it, so it is marked 읽기 없음 again
							await openWord(ctx.page, "Strategy");
							await ctx.page.getByTestId("reading-remove").click();
							await untilDaemon(
								daemon,
								id,
								(s) =>
									(s.doc.script.readings ?? []).every(
										(r) => r.written !== "Strategy",
									),
								"the video's reading of Strategy removed",
							);
							await until(
								async () =>
									(await ctx.page
										.getByTestId("reading-lines")
										.getByTestId("reading-word-unread")
										.filter({ hasText: "Strategy" })
										.count()) === 1,
								"Strategy marked 읽기 없음 again",
							);
							return "removing this video's reading marks Strategy 읽기 없음 again";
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

// covers(ui): script-reading
describe("the 대본 step shows and edits what the voice reads (#2168)", () => {
	browserTest(
		"readings sit above the words that are read differently; a click sets one for this video or for the dictionary",
		async () => {
			const r = await report();
			for (const id of [
				"annotated",
				"this-video-only",
				"dictionary",
				"remove",
			]) {
				const step = r.steps.find((s) => s.id === id);
				expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
			}
		},
	);
});
