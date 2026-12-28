// The review list, notes and the review loop on the screen (#766, #680, #778; UI side of AC-5): one run of
// review-scenario.ts against a real daemon and headless Chromium, then one test per feature group that passes
// only when the steps that drive it passed. Skips (with a warning) when Chromium is missing, unless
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
import { runReviewScenario } from "./review-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutreview."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runReviewScenario({ daemon, outDir });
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

// covers(ui): review-list
describe("review list", () => {
	browserTest(
		"keys only: the list is reached with Tab, Down/Up/End/Home move the active line, seek the playhead and select its caption, and nothing is edited",
		() => expectSteps("setup", "list-keyboard"),
	);
});

// covers(ui): note-add
describe("notes on the screen", () => {
	browserTest(
		"a note typed at the playhead is one entry anchored to the selected caption, shown in the list and on the ruler",
		() => expectSteps("note-ui"),
	);
});

// covers(ui): note-resolve
describe("notes between the screen and the CLI", () => {
	browserTest(
		"the CLI reads the screen's note, fixes and resolves it with the entry, and the screen shows it resolved",
		() => expectSteps("note-cli"),
	);
});

// covers(ui): review-loop
describe("the review loop seen from the screen", () => {
	browserTest(
		"the CLI review loop fixes the noted caption in at most 3 rounds, the screen shows the note resolved, and one undo takes the loop back",
		() => expectSteps("review-loop-ui"),
	);
});
