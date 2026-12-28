// References and their analysis on the screen (#904; UI side of AC-5): one run of reference-scenario.ts against a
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
		"the 레퍼런스 panel puts a video in as a reference asset (one entry, no track) and plays it in its own player",
		() => expectSteps("setup", "reference-add"),
	);
});

// covers(ui): reference-analyze
describe("analysing a reference on the screen", () => {
	browserTest(
		"분석 실행 on the 분석 작업면 leaves 편집점 and 전사 notes on the reference's time, listed in time order with their 노트 종류 chips; the list follows the player; pressing a note seeks; the CLI reads the same notes",
		() => expectSteps("reference-analyze", "reference-seek", "reference-cli"),
	);
});

// covers(ui): reference-span
describe("span notes on a reference on the screen", () => {
	browserTest(
		"the 분석 작업면 leaves a span with a hypothesis and 노트 고치기 changes its text and range (or makes it a plain note), on a note an analysis left too (#2420); the panel's trash button deletes one; CLI edits show",
		() =>
			expectSteps("span-add", "system-note-edit", "span-edit", "span-remove"),
	);
});

// covers(ui): reference-span-compare
describe("comparing a span with the timeline on the screen", () => {
	browserTest(
		"구간 비교 shows the hypothesis and plays the reference span and the same length of the timeline together, stopping both on their ends; the CLI gives the same ranges",
		() => expectSteps("span-compare", "span-cli"),
	);
});

describe("reference analysis workspace", () => {
	browserTest(
		"isolates source analysis and human feedback while retaining production editing state",
		() => expectSteps("analysis-workspace"),
	);
	browserTest(
		"lists no analysis model until 분석 열기 and remembers the model and 전사 per project",
		() => expectSteps("analysis-remembers"),
	);
	browserTest(
		"shows recoverable media failures and returns from a removed reference",
		() => expectSteps("analysis-missing-source"),
	);
});
