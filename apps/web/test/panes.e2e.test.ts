// The editor's resizable panes (#1663): one run of panes-scenario.ts against a real daemon and headless Chromium, then
// one test per claim that passes only when the steps that drive it passed. Skips (with a warning) when Chromium is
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
import { runPanesScenario } from "./panes-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcut-panes."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runPanesScenario({
				daemon,
				workDir: join(tmp, "work"),
				outDir,
			});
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

describe("the left panel and the inspector are as wide as a person drags them", () => {
	browserTest(
		"each has a splitter on its inner edge with a role, orientation, name and value, and no width is kept until one is picked",
		() => expectSteps("setup", "defaults-and-names"),
	);
	browserTest(
		"dragging the left panel's right edge or the inspector's left edge sets that width, the canvas takes the rest, and col-resize is held for the drag",
		() => expectSteps("setup", "drag-both-edges"),
	);
	browserTest(
		"each stops at its minimum and at its largest, and the canvas never gets below its minimum",
		() => expectSteps("setup", "limits"),
	);
	browserTest(
		"a double click puts the default width back and forgets the picked one",
		() => expectSteps("setup", "double-click-resets"),
	);
	browserTest("the picked widths are there after the window is reloaded", () =>
		expectSteps("setup", "kept-after-reload"),
	);
	browserTest(
		"the arrow keys move the edge by a step and stop at the limits, without nudging the selected clip or stepping the playhead",
		() => expectSteps("setup", "keyboard"),
	);
	browserTest(
		"folding a panel with the layout buttons and unfolding it gives its last width back",
		() => expectSteps("setup", "fold-and-unfold"),
	);
	browserTest(
		"a smaller window shrinks a wide panel into range and keeps the canvas, a wide one gives the picked width back, and the defaults still fit 960 with the inspector's default narrower than in a wide window",
		() => expectSteps("setup", "window-shrinks"),
	);
	browserTest("the timeline's top edge still sets its height", () =>
		expectSteps("setup", "timeline-edge-still-works"),
	);
	browserTest(
		"a saved timeline height follows smaller windows and returns when the window grows",
		() => expectSteps("saved-timeline-height"),
	);
});
