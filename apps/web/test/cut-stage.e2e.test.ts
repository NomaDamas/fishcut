// The cut stage made CapCut식 (#1142), the screen side: one run of cut-stage-scenario.ts against a real daemon and
// headless Chromium, then one test per feature that passes only when its steps passed. The command side is
// cut-stage.test.ts. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runCutStageScenario } from "./cut-stage-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let report: ScenarioReport | undefined;

async function run(): Promise<void> {
	if (report) return;
	const tmp = mkdtempSync(join(tmpdir(), "fishcutcut."));
	temps.push(tmp);
	const web = await buildWeb(join(tmp, "dist"));
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	try {
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		report = await runCutStageScenario({
			daemon,
			workDir: join(tmp, "work"),
			outDir,
		});
		console.log(reportLines(report, outDir).join("\n"));
	} finally {
		await daemon.stop();
	}
}

async function expectSteps(...ids: string[]): Promise<void> {
	await run();
	if (!report) throw new Error("the scenario did not run");
	for (const id of ["setup", ...ids]) {
		const step = report.steps.find((s) => s.id === id);
		expect(step, `step ${id}`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

// covers(ui): inspector-tabs
describe("the inspector's tabs", () => {
	browserTest(
		"the kind's tab, 오디오 for a clip with sound, 기본 with 변형 and 혼합; 정렬 is one entry; 조각 정보 is folded",
		() => expectSteps("inspector-tabs"),
	);
});

// covers(ui): timeline-timecode
describe("시간 표시", () => {
	browserTest(
		"the playbar, the timeline corner and a clip's length read hh:mm:ss:ff",
		() => expectSteps("timeline-timecode"),
	);
});

// covers(ui): timeline-hover-scrub
describe("훑기", () => {
	browserTest(
		"a resting pointer shows a line and that time in the preview; the playhead and the document stay",
		() => expectSteps("timeline-hover-scrub"),
	);
});

// covers(ui): player-level-meter
describe("음량 막대", () => {
	browserTest("the meter rises while playing and falls when it stops", () =>
		expectSteps("player-level-meter"),
	);
});

// covers(ui): split-select-right
describe("split", () => {
	browserTest("after a split the right part is selected", () =>
		expectSteps("split-select-right"),
	);
});

// covers(ui): segment-delete-side
describe("왼쪽 지우기 / 오른쪽 지우기", () => {
	browserTest(
		"the button and W cut the selected clip at the playhead, one entry each, with no gap; off without a selection",
		() => expectSteps("split-select-right", "segment-delete-side"),
	);
});

// covers(ui): timeline-drag-guide
describe("dragging an edge", () => {
	browserTest(
		"round grips, a guide at the dragged edge, and a drag back to the start records nothing",
		() => expectSteps("timeline-drag-guide"),
	);
});

// covers(ui): undo-select-restored
describe("undo", () => {
	browserTest("Cmd+Z after a delete selects the clip it brought back", () =>
		expectSteps("undo-select-restored"),
	);
});

// covers(ui): timeline-zoom-playhead
describe("zoom", () => {
	browserTest("the zoom button keeps the playhead's place on screen", () =>
		expectSteps("timeline-zoom-playhead"),
	);
});

// covers(ui): overlay-row-frames
describe("a card dropped on the new-overlay strip", () => {
	browserTest(
		"lands at the dropped time on a new overlay row tall enough for frame previews",
		() => expectSteps("overlay-row-frames"),
	);
});
