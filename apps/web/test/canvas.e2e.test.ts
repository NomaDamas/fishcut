// The preview's pick/move/scale/rotate and the track heads' layer buttons driven through the screen (#997, UI side of
// AC-5): one run of canvas-scenario.ts against a real daemon and headless Chromium, then one test per feature
// group that passes only when the steps that drive it passed. Skips (with a warning) when Chromium is missing,
// unless FISHCUT_E2E_REQUIRE=1.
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
import { runCanvasScenario } from "./canvas-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutcanvas."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runCanvasScenario({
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

describe("pick on the preview", () => {
	browserTest(
		"a click selects the top drawn segment; a locked layer is passed through",
		() => expectSteps("empty-project", "canvas-pick", "locked-pass-through"),
	);
});

// covers(ui): transform-position, undo-drag-one-entry
describe("move on the preview", () => {
	browserTest(
		"dragging the selected segment moves it as one history entry, at any canvas size; Escape drops the drag",
		() => expectSteps("canvas-move", "canvas-escape", "canvas-fit"),
	);
});

// covers(ui): transform-scale
describe("scale on the preview", () => {
	browserTest(
		"a corner handle scales keeping the ratio (CapCut), with Shift each axis on its own",
		() => expectSteps("canvas-scale"),
	);
});

// covers(ui): transform-rotation
describe("rotate on the preview", () => {
	browserTest("the handle above the box rotates the segment", () =>
		expectSteps("canvas-rotate"),
	);
});

// covers(ui): keyframes
describe("drag a keyframed field", () => {
	browserTest(
		"a drag on a segment with x keyframes sets a keyframe at the playhead",
		() => expectSteps("canvas-keyframe"),
	);
});

// covers(ui): layer-order
describe("layer order on the timeline track heads", () => {
	browserTest(
		"the up and down buttons of a track head change the drawing order in one entry each",
		() => expectSteps("layer-buttons"),
	);
});

// covers(ui): text-add
describe("text in a frame project", () => {
	browserTest(
		"the 글자 button puts the text on its own front track, not on a frame track",
		() => expectSteps("letterbox-text"),
	);
});
