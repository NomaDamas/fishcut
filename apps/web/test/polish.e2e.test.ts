// Inspector sliders, waveforms and the playhead line (#1005, UI side of AC-5): one run of polish-scenario.ts
// against a real daemon and headless Chromium, then one test per feature group that passes only when the steps
// that drive it passed. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runPolishScenario } from "./polish-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutpolish."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runPolishScenario({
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

// covers(ui): insert-audio
describe("waveforms", () => {
	browserTest(
		"an imported sound shows its waveform once the daemon has the peaks, only where it sounds, and only near the view when zoomed in",
		() => expectSteps("import", "waveform"),
	);
});

// covers(ui): transform-opacity, undo-drag-one-entry, undo-redo
describe("inspector sliders", () => {
	browserTest(
		"dragging the opacity slider is one entry and one undo restores the hash",
		() => expectSteps("slider-opacity"),
	);
});

// covers(ui): transform-scale
describe("scale with the aspect lock", () => {
	browserTest(
		"the locked scale slider keeps both axes equal (one entry); a typed percent is one entry; unlocked moves one axis",
		() => expectSteps("slider-scale"),
	);
});

// covers(ui): transform-rotation
describe("slider keys", () => {
	browserTest("a run of arrow keys on a slider is one entry", () =>
		expectSteps("slider-keys"),
	);
});

// covers(ui): keyframes
describe("sliders with keyframes", () => {
	browserTest(
		"with a keyframe, a slider drag sets a keyframe at the playhead",
		() => expectSteps("slider-keyframe"),
	);
});

// covers(ui): preview-seek
describe("the playhead line", () => {
	browserTest(
		"is grabbed over a clip in the lanes (ew-resize) and dragged to seek; the document and the selection stay",
		() => expectSteps("playhead-drag"),
	);
});
