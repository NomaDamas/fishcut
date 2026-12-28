// The rea-video reference model on the screen (#1220; UI side of AC-5 `reference-rea-video`): one run of
// reference-rea-scenario.ts against a real daemon (a stand-in rea-video, keys in memory) and headless Chromium,
// then one test that passes only when the steps that drive it passed. Skips (with a warning) when Chromium is
// missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runReferenceReaScenario } from "./reference-rea-scenario.ts";

setDefaultTimeout(300_000);

const FAKE_REA = join(
	REPO_ROOT,
	"packages/core/providers/test/fake-rea-video.sh",
);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutrea."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_REA_VIDEO_BIN: FAKE_REA,
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
			},
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runReferenceReaScenario({ daemon, outDir });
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

// covers(ui): reference-rea-video
describe("the rea-video model on the screen", () => {
	browserTest(
		"on the 분석 작업면, 폰트 식별 and 전체 분석 show with the rea-video model only (missing key named, paid confirmation asked for one run and cleared by a change); 분석 실행 leaves 편집점 and 전사 notes, keeps the 분석 묶음 and shows the summary; the model and 전사 are remembered, the paid confirmation is not; another reference clears it",
		() =>
			expectSteps(
				"setup",
				"rea-options",
				"rea-analyze",
				"rea-paid-once",
				"rea-remember",
				"rea-reset",
			),
	);
});
