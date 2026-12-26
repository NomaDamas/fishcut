// The timeline's cursors (#1633): one run of timeline-cursors-scenario.ts against a real daemon and headless Chromium,
// then one test per group that passes only when the steps that drive it passed. Skips (with a warning) when Chromium
// is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runTimelineCursorsScenario } from "./timeline-cursors-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcut-cursors."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runTimelineCursorsScenario({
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

// covers(ui): segment-move, segment-trim
describe("the pointer over the timeline says what a press does", () => {
	browserTest(
		"a clip shows move, its edges and the playhead's line ew-resize, the ruler pointer, the dividers row-resize, fade handles and keyframes grab, the volume line and graph points ns-resize, and a locked clip's edges not-allowed",
		() =>
			expectSteps(
				"setup",
				"cursors-at-rest",
				"trim-edge-shows",
				"cursors-on-selected",
				"cursors-on-locked-track",
				"grab-areas",
			),
	);
});

// covers(ui): segment-move, segment-trim
describe("a drag keeps its cursor", () => {
	browserTest(
		"over every other element until the pointer is let go or Escape drops the drag: a carried clip, a trimmed edge, a fade handle, the volume line, a keyframe, the playhead, the ruler, a row edge and the timeline's top edge",
		() => expectSteps("setup", "cursor-held-while-dragging"),
	);
});
