// The rea-video reference scenario (#1220) on a real daemon (a stand-in rea-video,
// packages/core/providers/test/fake-rea-video.sh) and a real headless Chromium. A blank project and a generated
// 3-second video put in as a reference; no key is stored, so 폰트 식별 shows its missing key. Everything runs on the
// 분석 작업면, the one place a reference is analysed (#2198); its rea-video choices are in the folded 분석 옵션.
//   rea-options: 폰트 식별 and 전체 분석 appear only with the rea-video model; 폰트 식별 is off and says 키 없음 (no key name);
//     전체 분석 asks for the paid confirmation; changing 전체 분석 or the model clears a given confirmation
//   rea-analyze: 분석 실행 with 전사 and 전체 분석 (no paid confirmation) leaves 편집점 and 전사 notes and shows the
//     rea-video summary (제작 방식 from summary.production_mix with the verdict sentence as its tooltip, 전사 줄 수, VLM off
//     for want of the confirmation); the 분석 묶음 is in the project
//   rea-paid-once: a run with the paid confirmation sends it (VLM allowed, the stand-in reports it off) and leaves the
//     confirmation off; the next run without checking it again runs without it
//   rea-remember: after a reload the 분석 작업면 starts on the rea-video model and 전사 picked before, but 전체 분석 and the
//     paid confirmation are asked again; a run without 전사 says so in the summary
//   rea-reset: picking another reference clears the summary and a given paid confirmation
// Judgements read the daemon's document and the project folder. reference-rea.e2e.test.ts maps the steps to feature ids.

import assert from "node:assert/strict";
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES } from "@fishcut/core/providers/capabilities";
import type { Page } from "playwright";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	type Snapshot,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface ReferenceReaScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

const REA_MODEL = "rea-video-analysis";

/** Opens the 분석 작업면 from the panel and unfolds its 분석 옵션 (the rea-video choices). */
async function openWorkspace(page: Page): Promise<void> {
	await page.getByTestId("reference-open-analysis").click();
	await page.getByTestId("reference-workspace").waitFor();
	const options = page.getByTestId("analysis-options");
	if ((await options.getAttribute("open")) === null)
		await options.locator(":scope > summary").click();
}

export async function runReferenceReaScenario(
	o: ReferenceReaScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	let dir = "";
	let ref = "";
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const video = join(o.outDir, "reference.webm");
	const second = join(o.outDir, "second.webm");

	return runScenario({
		name: "reference-rea",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					await makeReferenceFixture(video);
					copyFileSync(video, second);
					({ id, path: dir } = await createProject(ctx, ""));
					const { page } = ctx;
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("rail-reference").click();
					await page.getByTestId("references").waitFor();
					await page.getByTestId("reference-file").setInputFiles(video);
					const s = await wait(
						(x) => x.doc.assets.some((m) => m.kind === "reference"),
						"a reference asset in the document",
					);
					ref = s.doc.assets.find((m) => m.kind === "reference")?.id ?? "";
					await settledScreen(page, o.daemon, id);
					await openWorkspace(page);
					return `blank project ${dir}; reference ${ref}; 분석 작업면 open with 분석 옵션 unfolded`;
				},
			},
			{
				id: "rea-options",
				async run(ctx) {
					const { page } = ctx;
					assert.equal(await page.getByTestId("analysis-font").count(), 0);
					assert.equal(await page.getByTestId("analysis-full").count(), 0);
					await page.getByTestId("analysis-model").selectOption(REA_MODEL);
					const font = page.getByTestId("analysis-font");
					await font.waitFor();
					// the 폰트 식별 models load once the rea-video model is chosen
					const label = await until(async () => {
						const t = String(
							await page.locator("label", { has: font }).textContent(),
						);
						return /폰트 식별 - 키 없음$/.test(t.trim()) ? t : undefined;
					}, "폰트 식별 to say its key is missing");
					assert.ok(!/_API_KEY/.test(label), "the key's name is shown (#1735)");
					assert.equal(await font.isDisabled(), true, "no key, no 폰트 식별");
					assert.equal(
						await page.getByTestId("analysis-confirm-paid").count(),
						0,
					);
					const full = page.getByTestId("analysis-full");
					const confirm = page.getByTestId("analysis-confirm-paid");
					await full.check();
					await confirm.waitFor();
					// changing 전체 분석 clears a given confirmation
					await confirm.check();
					await full.uncheck();
					assert.equal(await confirm.count(), 0);
					await full.check();
					assert.equal(
						await confirm.isChecked(),
						false,
						"전체 분석 changed: the confirmation is asked again",
					);
					// so does changing the model
					await confirm.check();
					await page.getByTestId("analysis-model").selectOption("");
					assert.equal(await full.count(), 0);
					await page.getByTestId("analysis-model").selectOption(REA_MODEL);
					await confirm.waitFor();
					assert.equal(
						await confirm.isChecked(),
						false,
						"model changed: the confirmation is asked again",
					);

					// 061077f44, ba83d497b, 9ddae45f0: for every alternative model the paid controls disappear and no font
					// catalogue is fetched. Switching back to rea-video fetches once and forgets the previous approval.
					const picker = page.getByTestId("analysis-model");
					const alternatives = await picker
						.locator("option")
						.evaluateAll((opts) =>
							opts.map((o) => (o as HTMLOptionElement).value),
						);
					assert.ok(
						alternatives.includes("") && alternatives.includes(REA_MODEL),
					);
					let fontRequests = 0;
					const countFonts = (request: { url(): string }) => {
						const url = new URL(request.url());
						if (
							url.pathname === "/api/models" &&
							url.searchParams.get("capability") ===
								CAPABILITIES.fontRecognition
						)
							fontRequests++;
					};
					page.on("request", countFonts);
					try {
						for (const model of alternatives.filter((m) => m !== REA_MODEL)) {
							const before = fontRequests;
							await confirm.check();
							await picker.selectOption(model);
							assert.equal(await full.count(), 0, model);
							assert.equal(await font.count(), 0, model);
							assert.equal(await confirm.count(), 0, model);
							assert.equal(fontRequests, before, model);
							await picker.selectOption(REA_MODEL);
							await until(
								async () => fontRequests === before + 1,
								"font catalogue requested exactly once on return to rea-video",
							);
							await confirm.waitFor();
							assert.equal(await confirm.isChecked(), false, model);
						}
					} finally {
						page.off("request", countFonts);
					}
					return `rea-video options shown for ${REA_MODEL} only; 폰트 식별: ${String(label).trim()}; the confirmation clears when 전체 분석 or the model changes`;
				},
			},
			{
				id: "rea-analyze",
				async run(ctx) {
					const { page } = ctx;
					const full = page.getByTestId("analysis-full");
					if (!(await full.isChecked())) await full.check();
					await page.getByTestId("analysis-transcript").check();
					await page.getByTestId("analysis-run").click();
					const s = await wait(
						(x) =>
							(x.doc.notes ?? []).filter((n) => n.reference_id === ref)
								.length === 4,
						"two 편집점 and two 전사 notes on the reference",
						30_000,
					);
					const texts = (s.doc.notes ?? [])
						.filter((n) => n.reference_id === ref)
						.map((n) => n.text);
					assert.equal(texts.filter((t) => t.startsWith("편집점:")).length, 2);
					assert.ok(texts.includes("전사: 첫 줄"), texts.join(" / "));
					const summary = page.getByTestId("reference-rea-summary");
					await summary.waitFor();
					const verdict = page.getByTestId("reference-rea-verdict");
					await until(
						async () =>
							((await verdict.textContent()) ?? "").includes("live_action"),
						"the 제작 방식 in the summary",
					);
					assert.match(
						String(await verdict.getAttribute("title")),
						/cuts land on the music beat/,
						"the verdict sentence is the tooltip",
					);
					assert.doesNotMatch(String(await verdict.textContent()), /beat/);
					const transcript = String(
						await page.getByTestId("reference-rea-transcript").textContent(),
					);
					assert.match(transcript, /전사 완료 2줄/);
					assert.match(transcript, /VLM 유료 확인 없음/);
					const bundle = join(
						dir,
						"analysis",
						"references",
						ref,
						"rea-video",
						"breakdown.json",
					);
					assert.ok(existsSync(bundle), bundle);
					return `${texts.length} notes; ${transcript.trim()}`;
				},
			},
			{
				id: "rea-paid-once",
				async run(ctx) {
					const { page } = ctx;
					const confirm = page.getByTestId("analysis-confirm-paid");
					const transcript = page.getByTestId("reference-rea-transcript");
					// each run's VLM state differs from the one before, so the wait cannot read the previous summary
					const run = async (vlm: RegExp, what: string) => {
						await page.getByTestId("analysis-run").click();
						await until(
							async () =>
								(await transcript.count()) === 1 &&
								vlm.test(String(await transcript.textContent())),
							what,
							30_000,
						);
						return String(await transcript.textContent());
					};
					await confirm.check();
					const paid = await run(
						/VLM 끔/,
						"the confirmed run to allow the VLM",
					);
					assert.equal(
						await confirm.isChecked(),
						false,
						"the run consumed the confirmation",
					);
					const next = await run(
						/VLM 유료 확인 없음/,
						"the next run to go without the confirmation",
					);
					return `confirmed run: ${paid.trim()}; then the box is off and the next run: ${next.trim()}`;
				},
			},
			{
				id: "rea-remember",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("analysis-full").check();
					await page.getByTestId("analysis-confirm-paid").check();
					await page.reload();
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("rail-reference").click();
					await openWorkspace(page);
					const workspace = page.getByTestId("reference-workspace");
					await until(
						async () =>
							(await workspace.getByTestId("analysis-model").inputValue()) ===
							REA_MODEL,
						"the rea-video model picked before in this project",
					);
					assert.equal(
						await workspace.getByTestId("analysis-transcript").isChecked(),
						true,
						"전사 as picked before",
					);
					const full = workspace.getByTestId("analysis-full");
					await full.waitFor();
					assert.equal(
						await full.isChecked(),
						false,
						"전체 분석 is asked again",
					);
					assert.equal(
						await workspace.getByTestId("analysis-confirm-paid").count(),
						0,
					);
					await full.check();
					assert.equal(
						await workspace.getByTestId("analysis-confirm-paid").isChecked(),
						false,
						"the paid confirmation is never remembered",
					);
					await full.uncheck();
					await workspace.getByTestId("analysis-transcript").uncheck();
					await workspace.getByTestId("analysis-run").click();
					const summary = workspace.getByTestId("reference-rea-summary");
					await summary.waitFor({ timeout: 30_000 });
					const transcript = workspace.getByTestId("reference-rea-transcript");
					await until(
						async () =>
							/전사 안 함/.test(String(await transcript.textContent())),
						"the run without 전사",
						30_000,
					);
					const verdict = String(
						await workspace.getByTestId("reference-rea-verdict").textContent(),
					);
					assert.match(verdict, /live_action/);
					return `after a reload: ${REA_MODEL} and 전사 as before, 전체 분석 and the paid confirmation asked again; ${verdict.trim()}; ${String(await transcript.textContent()).trim()}`;
				},
			},
			{
				id: "rea-reset",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("analysis-full").check();
					const confirm = page.getByTestId("analysis-confirm-paid");
					await confirm.check();
					// the panel's file input is under the 분석 작업면; the new reference appears in its picker
					await page.getByTestId("reference-file").setInputFiles(second);
					const s = await wait(
						(x) =>
							x.doc.assets.filter((m) => m.kind === "reference").length === 2,
						"a second reference",
					);
					const other =
						s.doc.assets.find((m) => m.kind === "reference" && m.id !== ref)
							?.id ?? "";
					await page
						.getByTestId("analysis-reference-select")
						.selectOption(other);
					await until(
						async () =>
							(await page.getByTestId("reference-rea-summary").count()) === 0,
						"the summary to leave with the other reference",
					);
					assert.equal(
						await confirm.isChecked(),
						false,
						"reference changed: the confirmation is asked again",
					);
					const s1 = await snap();
					return `picked ${other}; summary and paid confirmation cleared (revision ${s1.project.revision ?? "?"})`;
				},
			},
		],
	});
}
