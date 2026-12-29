// References and their notes on the screen (#904, #2543; UI side of AC-5): one run of reference-scenario.ts against a
// real daemon (fake reference analysis provider) and headless Chromium, then one test per feature group that
// passes only when the steps that drive it passed. Skips (with a warning) when Chromium is missing, unless
// FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { REPO_ROOT } from "./edit-helpers.ts";
import { runReferenceScenario } from "./reference-scenario.ts";

setDefaultTimeout(300_000);

const FAKE = join(REPO_ROOT, "packages/core/providers/test/fake-reference.ts");

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutreference."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web, FISHCUT_PROVIDER_MODULES: FAKE },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runReferenceScenario({ daemon, outDir });
			console.log(reportLines(r, outDir).join("\n"));
			return r;
		} finally {
			await daemon.stop();
		}
	})();
	return running;
}

/** Passes when every named step passed (and the steps before them, which set them up). */
async function expectSteps(...ids: string[]): Promise<void> {
	const r = await report();
	for (const id of ids) {
		const step = r.steps.find((s) => s.id === id);
		expect(step, `step ${id} is in the scenario`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

// covers(ui): reference-add
describe("adding a reference on the screen", () => {
	browserTest(
		"the 레퍼런스 panel puts a video in as a reference asset (one entry, no track) and shows it as a card: no 분석 열기, no player and no note form of its own",
		() => expectSteps("setup", "reference-add"),
	);
	browserTest(
		"a file that does not open leaves the card with its words; a deleted reference leaves the panel and the preview; no analysis model is listed",
		() => expectSteps("picture-fails", "reference-gone"),
	);
});

// covers(ui): reference-analyze
describe("the notes of an analysed reference on the screen", () => {
	browserTest(
		"the panel lists the 편집점 and 전사 an analysis left in time order with their 노트 종류, as the CLI reads them",
		() => expectSteps("reference-notes"),
	);
	browserTest(
		"pressing a note's time opens 같이 보기 with the reference there, or moves it when it is open, and starts nothing",
		() => expectSteps("note-opens", "note-moves", "note-other-reference"),
	);
});

// covers(ui): reference-span
describe("span notes on a reference on the screen", () => {
	browserTest(
		"a 구간 노트 is listed with both its ends, follows a CLI edit, opens at its start and is deleted with the panel's trash button",
		() => expectSteps("span-note"),
	);
});
